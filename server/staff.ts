import { randomBytes } from 'node:crypto'
import { z } from 'zod'
import type pg from 'pg'
import { hashPassword, verifyPassword } from './auth.js'
import { roles, type StaffRole } from './rbac.js'

type Db = Pick<pg.Pool, 'query' | 'connect'>

export class StaffError extends Error {
  constructor(message: string, readonly status: number) { super(message) }
}

const role = z.enum(roles)
const newStaff = z.object({ email: z.email().max(254), fullName: z.string().trim().min(2).max(150), role }).strict()
const staffUpdate = z.object({ role: role.optional(), isActive: z.boolean().optional() })
  .strict().refine((value) => value.role !== undefined || value.isActive !== undefined)

export function validateNewStaff(input: unknown) { return newStaff.parse(input) }
export function validateStaffUpdate(input: unknown) { return staffUpdate.parse(input) }

function temporaryPassword() { return randomBytes(24).toString('base64url') }

export async function listStaff(db: Db) {
  const result = await db.query(`SELECT s.id, s.email, s.full_name, s.role, s.is_active, s.created_at, s.last_login_at,
    s.must_change_password, s.must_complete_profile, s.person_id,
    p.member_code, p.phone_e164, p.academic_level,
    d.name AS department_name
    FROM staff_users s
    LEFT JOIN people p ON p.id = s.person_id AND p.deleted_at IS NULL
    LEFT JOIN person_departments pd ON pd.person_id = p.id AND pd.valid_to IS NULL
    LEFT JOIN departments d ON d.id = pd.department_id
    ORDER BY s.created_at DESC`)
  return result.rows
}

export type PersonCandidate = {
  id: string
  member_code: string
  full_name: string
  phone: string | null
  lifecycle_stage: string
}

/** Search people by normalised full-name similarity (handles middle names / token overlap). */
async function findPersonCandidates(
  client: Pick<pg.PoolClient, 'query'>,
  fullName: string
): Promise<PersonCandidate[]> {
  const tokens = fullName
    .trim()
    .toLowerCase()
    .split(/\s+/)
    .filter((t) => t.length >= 2)
  if (!tokens.length) return []
  const normalised = tokens.join(' ')
  const firstToken = tokens[0]
  const lastToken = tokens[tokens.length - 1]
  const result = await client.query<PersonCandidate & { phone_e164: string | null }>(
    `SELECT p.id,
            p.member_code,
            (p.first_name || ' ' || p.last_name) AS full_name,
            p.phone_e164,
            p.lifecycle_stage
     FROM people p
     WHERE p.deleted_at IS NULL
       AND p.lifecycle_stage NOT IN ('ARCHIVED','INACTIVE')
       AND (
         lower(p.first_name || ' ' || p.last_name) ILIKE '%' || $1 || '%'
         OR (
           $2 <> $3
           AND (
             (lower(p.first_name) ILIKE '%' || $2 || '%' AND lower(p.last_name) ILIKE '%' || $3 || '%')
             OR (lower(p.first_name) ILIKE '%' || $3 || '%' AND lower(p.last_name) ILIKE '%' || $2 || '%')
           )
         )
       )
     ORDER BY
       (lower(p.first_name || ' ' || p.last_name) = $1) DESC,
       p.registered_at DESC
     LIMIT 10`,
    [normalised, firstToken, lastToken]
  )
  return result.rows.map(({ phone_e164, ...row }) => ({
    ...row,
    phone: phone_e164 ? phone_e164.replace(/(\+\d{3})\d+(\d{2})/, '$1*****$2') : null,
  }))
}

export async function createStaff(db: Db, input: unknown, actorId: string) {
  const data = validateNewStaff(input)
  const password = temporaryPassword()
  const hash = await hashPassword(password)
  const client = await db.connect()
  try {
    await client.query('BEGIN')
    // 1. Exact email match
    const existingPerson = (
      await client.query(
        'SELECT id FROM people WHERE lower(email)=lower($1) AND deleted_at IS NULL LIMIT 1',
        [data.email]
      )
    ).rows[0] as { id: string } | undefined

    let personId: string | null = existingPerson?.id ?? null
    let mustCompleteProfile = !existingPerson
    let candidates: PersonCandidate[] = []

    // 2. No email match — look for name candidates so the admin can link
    if (!personId) {
      candidates = await findPersonCandidates(client, data.fullName)
      // Auto-link only when there is exactly one strong (exact) name match
      if (candidates.length === 1) {
        const normalised = data.fullName.trim().toLowerCase().replace(/\s+/g, ' ')
        if (candidates[0].full_name.toLowerCase() === normalised) {
          personId = candidates[0].id
          mustCompleteProfile = false
          candidates = []
          await client.query(
            `UPDATE people
             SET email = coalesce(nullif(email, ''), lower($2)),
                 updated_at = now()
             WHERE id = $1 AND (email IS NULL OR email = '')`,
            [personId, data.email]
          )
        }
      }
    }

    const created = await client.query(
      `INSERT INTO staff_users(email,full_name,password_hash,role,must_change_password,person_id,must_complete_profile)
       VALUES(lower($1),$2,$3,$4,true,$5,$6)
       RETURNING id,email,full_name,role,is_active,created_at,last_login_at,must_change_password,must_complete_profile,person_id`,
      [data.email, data.fullName, hash, data.role, personId, mustCompleteProfile]
    )
    const staff = created.rows[0]
    await client.query(
      `INSERT INTO audit_logs(actor_staff_id,action_type,target_entity,target_id,new_state)
        VALUES($1,'STAFF_CREATED','staff',$2,jsonb_build_object('role',$3::text))`,
      [actorId, staff.id, data.role]
    )
    await client.query('COMMIT')
    return { staff, temporaryPassword: password, ...(candidates.length ? { candidates } : {}) }
  } catch (error) {
    await client.query('ROLLBACK')
    if (isUniqueViolation(error)) throw new StaffError('A staff account with this email already exists', 409)
    throw error
  } finally { client.release() }
}

/** Link (or unlink) a staff account to an existing person profile. */
export async function linkStaffPerson(db: Db, staffId: string, personId: string | null, actorId: string) {
  const client = await db.connect()
  try {
    await client.query('BEGIN')
    // Verify person exists (if linking)
    if (personId) {
      const person = (await client.query(
        'SELECT id FROM people WHERE id=$1 AND deleted_at IS NULL AND lifecycle_stage NOT IN (\'ARCHIVED\',\'INACTIVE\')',
        [personId]
      )).rows[0] as { id: string } | undefined
      if (!person) throw new StaffError('Person profile not found or inactive', 404)
      // Ensure person not already linked to another active staff
      const conflict = (await client.query(
        'SELECT id FROM staff_users WHERE person_id=$1 AND id<>$2 AND is_active=true',
        [personId, staffId]
      )).rows[0]
      if (conflict) throw new StaffError('This member profile is already linked to another active staff account', 409)
    }
    const updated = (await client.query(
      `UPDATE staff_users SET person_id=$1, must_complete_profile=CASE WHEN $1::uuid IS NULL THEN true ELSE false END
       WHERE id=$2 AND is_active=true
       RETURNING id,email,full_name,role,is_active,must_complete_profile,person_id`,
      [personId, staffId]
    )).rows[0] as
      | {
          id: string
          email: string
          full_name: string
          role: StaffRole
          is_active: boolean
          must_complete_profile: boolean
          person_id: string | null
        }
      | undefined
    if (!updated) throw new StaffError('Active staff account not found', 404)
    // Auto-complete missing email on the linked person profile if empty
    if (personId) {
      await client.query(
        `UPDATE people
         SET email = coalesce(nullif(email, ''), lower($2)),
             updated_at = now()
         WHERE id = $1 AND (email IS NULL OR email = '')`,
        [personId, updated.email]
      )
    }
    await client.query(
      `INSERT INTO audit_logs(actor_staff_id,action_type,target_entity,target_id,new_state)
       VALUES($1,'STAFF_PERSON_LINKED','staff',$2,jsonb_build_object('person_id',$3::text))`,
      [actorId, staffId, personId]
    )
    await client.query('COMMIT')
    return updated
  } catch (error) {
    await client.query('ROLLBACK')
    throw error
  } finally { client.release() }
}

export async function updateStaff(db: Db, id: string, input: unknown, actorId: string) {
  const data = validateStaffUpdate(input)
  const client = await db.connect()
  try {
    await client.query('BEGIN')
    // Serialize all administrator role/activity changes across concurrent requests.
    await client.query('SELECT pg_advisory_xact_lock(47635520)')
    const existing = (await client.query('SELECT id,role,is_active FROM staff_users WHERE id=$1 FOR UPDATE', [id])).rows[0] as
      | { id: string; role: StaffRole; is_active: boolean } | undefined
    if (!existing) throw new StaffError('Staff account not found', 404)
    const nextRole = data.role ?? existing.role
    const nextActive = data.isActive ?? existing.is_active
    if (existing.role === 'ADMIN' && existing.is_active && (nextRole !== 'ADMIN' || !nextActive)) {
      const count = await client.query("SELECT count(*)::int AS count FROM staff_users WHERE role='ADMIN' AND is_active")
      if (Number(count.rows[0].count) <= 1) throw new StaffError('The last active administrator cannot be removed', 409)
    }
    const updated = await client.query(`UPDATE staff_users SET role=$2,is_active=$3,session_version=session_version+1
      WHERE id=$1 RETURNING id,email,full_name,role,is_active,created_at,last_login_at,must_change_password,must_complete_profile,person_id`, [id, nextRole, nextActive])
    await client.query(`INSERT INTO audit_logs(actor_staff_id,action_type,target_entity,target_id,previous_state,new_state)
       VALUES($1,'STAFF_UPDATED','staff',$2,jsonb_build_object('role',$3::text,'active',$4::boolean),jsonb_build_object('role',$5::text,'active',$6::boolean))`,
      [actorId, id, existing.role, existing.is_active, nextRole, nextActive])
    await client.query('COMMIT')
    return updated.rows[0]
  } catch (error) {
    await client.query('ROLLBACK')
    throw error
  } finally { client.release() }
}

export async function resetStaffPassword(db: Db, id: string, actorId: string) {
  const password = temporaryPassword()
  const hash = await hashPassword(password)
  const client = await db.connect()
  try {
    await client.query('BEGIN')
    const result = await client.query(`UPDATE staff_users SET password_hash=$2,must_change_password=true,session_version=session_version+1
      WHERE id=$1 AND is_active RETURNING id`, [id, hash])
    if (!result.rows.length) throw new StaffError('Active staff account not found', 404)
    await client.query(`INSERT INTO audit_logs(actor_staff_id,action_type,target_entity,target_id)
      VALUES($1,'STAFF_PASSWORD_RESET','staff',$2)`, [actorId, id])
    await client.query('COMMIT')
    return { temporaryPassword: password }
  } catch (error) {
    await client.query('ROLLBACK')
    throw error
  } finally { client.release() }
}

export async function changeOwnPassword(db: Db, id: string, oldPassword: string, nextPassword: string) {
  const client = await db.connect()
  try {
    await client.query('BEGIN')
    const result = await client.query('SELECT password_hash,session_version FROM staff_users WHERE id=$1 AND is_active FOR UPDATE', [id])
    if (!result.rows.length || !(await verifyPassword(oldPassword, result.rows[0].password_hash)))
      throw new StaffError('Current password is incorrect', 403)
    if (oldPassword === nextPassword) throw new StaffError('Choose a different new password', 400)
    const hash = await hashPassword(nextPassword)
    const updated = await client.query(`UPDATE staff_users SET password_hash=$2,must_change_password=false,session_version=session_version+1
      WHERE id=$1 RETURNING session_version`, [id, hash])
    await client.query(`INSERT INTO audit_logs(actor_staff_id,action_type,target_entity,target_id)
      VALUES($1,'STAFF_PASSWORD_CHANGED','staff',$1)`, [id])
    await client.query('COMMIT')
    return Number(updated.rows[0].session_version)
  } catch (error) {
    await client.query('ROLLBACK')
    throw error
  } finally { client.release() }
}

function isUniqueViolation(error: unknown): boolean {
  return typeof error === 'object' && error !== null && 'code' in error && error.code === '23505'
}
