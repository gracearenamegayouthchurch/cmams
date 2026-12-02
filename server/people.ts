import { z } from 'zod'
import type pg from 'pg'
import { maskPhone, type StaffRole } from './rbac.js'
import { queueWelcome } from './sms.js'
import { normalizePhone } from './phone.js'
import { isValidHostelName } from './hostel-locations.js'
import {
  compoundRegion,
  normalizeCompoundName,
  regionLabel,
  type CompoundRegion,
} from './compound-regions.js'

export class DuplicatePersonError extends Error {
  constructor(readonly matches: unknown[]) {
    super('Possible duplicate. Review existing profiles before registering.')
  }
}

const registration = z.object({
  firstName: z.string().trim().min(1).max(100),
  lastName: z.string().trim().min(1).max(100),
  middleName: z.string().trim().max(100).optional(),
  email: z.string().trim().toLowerCase().pipe(z.email().max(254)),
  region: compoundRegion,
  compoundName: z.string().trim().min(1).max(100),
  room: z.string().trim().max(100).optional(),
  departmentId: z.uuid().optional(),
  cellId: z.uuid().optional(),
  birthMonth: z.number().int().min(1).max(12),
  birthDay: z.number().int().min(1).max(31),
  birthYear: z.number().int().min(1900).max(new Date().getFullYear()).optional(),
  phone: z
    .union([
      z
        .string()
        .transform((value) => normalizePhone(value))
        .pipe(z.string().regex(/^\+[1-9]\d{7,14}$/)),
      z.null(),
    ])
    .optional(),
  householdId: z.uuid().optional(),
  lifecycleStage: z.enum(['FIRST_TIMER', 'MEMBER']).optional().default('FIRST_TIMER'),
  consent: z.literal(true),
  confirmDistinct: z.boolean().optional(),
}).refine((data) => data.region !== 'HOSTEL' || isValidHostelName(data.compoundName), {
  path: ['compoundName'], message: 'Choose a listed boys or girls hostel and building'
}).refine((data) => {
  // A yearless February 29 is possible; use a known leap year to validate it.
  const year = data.birthYear ?? 2000
  const date = new Date(Date.UTC(year, data.birthMonth - 1, data.birthDay))
  return date.getUTCFullYear() === year &&
    date.getUTCMonth() === data.birthMonth - 1 &&
    date.getUTCDate() === data.birthDay
}, { path: ['birthDay'], message: 'Enter a valid calendar date' })
export type Registration = z.infer<typeof registration>
export function validateRegistration(input: unknown) {
  const data = registration.parse(input)
  return { ...data, phone: data.phone ?? null }
}

export class InvalidCatalogSelection extends Error {
  constructor() {
    super('Choose an active department or cell group')
  }
}

export class CompoundRegionConflict extends Error {
  constructor(readonly region: CompoundRegion) {
    super(
      `This compound is already saved under ${regionLabel(region)}. Choose that region or use the existing compound.`
    )
  }
}
export function reversedName(fullName: string) {
  return fullName.trim().split(/\s+/).reverse().join(' ')
}

type Db = Pick<pg.Pool, 'query' | 'connect'>

export async function resolveCompound(
  db: Pick<pg.Pool, 'query'>,
  input: { name: string; region: CompoundRegion },
  staffId: string
) {
  const normalized = normalizeCompoundName(input.name)
  const displayName = input.name.trim().replace(/\s+/g, ' ')
  const existing = await db.query(
    'SELECT id,region,is_active FROM compounds WHERE normalized_name=$1',
    [normalized]
  )
  if (existing.rows.length) {
    const row = existing.rows[0]
    if (row.region !== input.region)
      throw new CompoundRegionConflict(row.region)
    if (!row.is_active) {
      await db.query(
        'UPDATE compounds SET is_active=true,updated_at=now() WHERE id=$1',
        [row.id]
      )
      await db.query(
        `INSERT INTO audit_logs(actor_staff_id,action_type,target_entity,target_id)
         VALUES($1,'COMPOUND_REACTIVATED','compound',$2)`,
        [staffId, row.id]
      )
    }
    return row.id as string
  }
  const inserted = await db.query(
    `INSERT INTO compounds(name,region) VALUES($1,$2)
     ON CONFLICT (normalized_name) DO NOTHING RETURNING id`,
    [displayName, input.region]
  )
  if (inserted.rows.length) {
    await db.query(
      `INSERT INTO audit_logs(actor_staff_id,action_type,target_entity,target_id)
       VALUES($1,'COMPOUND_CREATED','compound',$2)`,
      [staffId, inserted.rows[0].id]
    )
    return inserted.rows[0].id as string
  }
  const raced = await db.query(
    'SELECT id,region FROM compounds WHERE normalized_name=$1',
    [normalized]
  )
  if (!raced.rows.length) throw new Error('Compound could not be saved')
  if (raced.rows[0].region !== input.region)
    throw new CompoundRegionConflict(raced.rows[0].region)
  return raced.rows[0].id as string
}

export async function findDuplicates(
  db: Db,
  fullName: string,
  phone: string | null,
  email: string | null = null
) {
  const name = fullName.trim().toLowerCase()
  const result = await db.query(
    `SELECT id,member_code,first_name,last_name,household_id,
      greatest(similarity(full_name_normalized,$1),similarity(full_name_normalized,$2)) AS score,
       (phone_e164=$3 AND $3 IS NOT NULL) AS shared_phone
    FROM people WHERE deleted_at IS NULL AND (
       phone_e164=$3 AND $3 IS NOT NULL OR
       lower(email)=lower($4) AND $4 IS NOT NULL OR
       similarity(full_name_normalized,$1)>0.5 OR similarity(full_name_normalized,$2)>0.5)
     ORDER BY (phone_e164=$3 AND $3 IS NOT NULL) DESC,
       (lower(email)=lower($4) AND $4 IS NOT NULL) DESC, score DESC LIMIT 5`,
    [name, reversedName(name), phone, email]
  )
  return result.rows
}

export async function registerPerson(db: Db, input: unknown, staffId: string) {
  const data = validateRegistration(input)
  const matches = await findDuplicates(
    db,
    `${data.firstName} ${data.lastName}`,
    data.phone,
    data.email
  )
  if (matches.length && !data.confirmDistinct)
    throw new DuplicatePersonError(matches)
  const client = await db.connect()
  try {
    await client.query('BEGIN')
    const compoundId = await resolveCompound(
      client,
      { name: data.compoundName, region: data.region },
      staffId
    )
    if (data.departmentId) {
      const department = await client.query(
        'SELECT id FROM departments WHERE id=$1 AND is_active=true FOR SHARE',
        [data.departmentId]
      )
      if (!department.rows.length) throw new InvalidCatalogSelection()
    }
    if (data.cellId) {
      const cell = await client.query(
        'SELECT id FROM cells WHERE id=$1 AND is_active=true FOR SHARE',
        [data.cellId]
      )
      if (!cell.rows.length) throw new InvalidCatalogSelection()
    }
    const created = await client.query(
      `INSERT INTO people(first_name,middle_name,last_name,phone_e164,household_id,privacy_consent_at,registered_by_staff_id,
        email,compound_id,room,birth_month,birth_day,birth_year,lifecycle_stage)
       VALUES($1,$2,$3,$4,$5,now(),$6,$7,$8,$9,$10,$11,$12,$13)
       RETURNING id,member_code,first_name,last_name,lifecycle_stage`,
      [
        data.firstName,
        data.middleName ?? null,
        data.lastName,
        data.phone,
        data.householdId ?? null,
        staffId,
        data.email,
        compoundId,
        data.room || null,
        data.birthMonth,
        data.birthDay,
        data.birthYear ?? null,
        data.lifecycleStage,
      ]
    )
    const person = created.rows[0]
    if (data.departmentId) {
      await client.query(
        `INSERT INTO person_departments(person_id,department_id,assigned_by_staff_id)
         VALUES($1,$2,$3)`,
        [person.id, data.departmentId, staffId]
      )
    }
    if (data.cellId) {
      await client.query(
        `INSERT INTO cell_memberships(cell_id,person_id,assigned_by_staff_id)
         VALUES($1,$2,$3)`,
        [data.cellId, person.id, staffId]
      )
    }
    await client.query(
      `INSERT INTO person_stage_history(person_id,new_stage,changed_by_staff_id,reason)
      VALUES($1,$2,$3,$4)`,
      [
        person.id,
        data.lifecycleStage,
        staffId,
        data.lifecycleStage === 'MEMBER'
          ? 'Registered as existing church member'
          : 'Registered at front desk',
      ]
    )
    if (data.lifecycleStage === 'FIRST_TIMER') {
      await queueWelcome(client, person.id, data.phone, data.firstName)
    }
    await client.query('COMMIT')
    return person
  } catch (error) {
    await client.query('ROLLBACK')
    throw error
  } finally {
    client.release()
  }
}

export type PeopleListOptions = {
  stage?: string
  page?: number
  pageSize?: number
}

export async function listPeoplePaginated(
  db: Db,
  _role: StaffRole,
  search: string,
  options: PeopleListOptions = {}
) {
  const page = Math.max(1, Math.min(1000, Math.trunc(options.page ?? 1)))
  const pageSize = Math.max(
    1,
    Math.min(100, Math.trunc(options.pageSize ?? 20))
  )
  const stage = (options.stage ?? '').trim().toUpperCase()
  const validStage = [
    'FIRST_TIMER',
    'RETURNING_VISITOR',
    'REGULAR_ATTENDEE',
    'MEMBER',
    'INACTIVE',
    'ARCHIVED',
  ].includes(stage)
    ? stage
    : ''
  const offset = (page - 1) * pageSize
  const trimmedSearch = search.trim().slice(0, 80)
  const digits = /^[+\d\s()-]+$/.test(trimmedSearch)
    ? trimmedSearch.replace(/\D/g, '')
    : ''
  const phoneSearch =
    digits.length >= 7
      ? digits.replace(/^0(?=\d{10}$)/, '234')
      : ''

  const result = await db.query(
    `SELECT p.id,p.member_code,p.first_name,p.last_name,p.phone_e164,p.lifecycle_stage,p.registered_at,
      coalesce(att.attended_dates, ARRAY[]::text[]) AS attended_dates,
      coalesce(array_length(att.attended_dates, 1), 0)::int AS attendance_count,
      GREATEST(
        (SELECT max(a.checked_in_at) FROM attendance_records a WHERE a.person_id=p.id),
        (SELECT max(u.service_date::timestamptz) FROM sheet_upload_entries e JOIN sheet_uploads u ON u.id=e.upload_id WHERE e.person_id=p.id AND e.match_status IN ('MATCHED_EXISTING','ADDED_NEW'))
      ) AS last_attended_at,
      count(*) OVER()::int AS total_count
    FROM people p
    LEFT JOIN LATERAL (
      SELECT array_agg(DISTINCT dt ORDER BY dt DESC) AS attended_dates
      FROM (
        SELECT to_char((s.scheduled_start_at AT TIME ZONE 'Africa/Lagos')::date, 'YYYY-MM-DD') AS dt
        FROM attendance_records a
        JOIN services s ON s.id = a.service_id
        WHERE a.person_id = p.id
        UNION ALL
        SELECT to_char(u.service_date, 'YYYY-MM-DD') AS dt
        FROM sheet_upload_entries e
        JOIN sheet_uploads u ON u.id = e.upload_id
        WHERE e.person_id = p.id
          AND e.match_status IN ('MATCHED_EXISTING','ADDED_NEW')
      ) dates
    ) att ON true
    WHERE p.deleted_at IS NULL
       AND ($1 = '' OR p.full_name_normalized ILIKE '%' || lower($1) || '%' OR p.member_code ILIKE '%' || $1 || '%'
         OR ($5 <> '' AND regexp_replace(coalesce(p.phone_e164, ''), '[^0-9]', '', 'g') LIKE '%' || $5 || '%')
         OR EXISTS (
           SELECT 1 FROM qr_cards qc
           WHERE qc.person_id = p.id
             AND (qc.short_code ILIKE '%' || $1 || '%' OR replace(qc.short_code, '-', '') ILIKE '%' || replace($1, '-', '') || '%')
         ))
      AND ($2 = '' OR p.lifecycle_stage::text = $2)
    ORDER BY p.registered_at DESC
    LIMIT $3 OFFSET $4`,
    [trimmedSearch, validStage, pageSize, offset, phoneSearch]
  )

  const total = result.rows.length > 0
    ? Number((result.rows[0] as { total_count: number }).total_count)
    : Number((await db.query(
        `SELECT count(*)::int AS total_count FROM people p
         WHERE p.deleted_at IS NULL
            AND ($1 = '' OR p.full_name_normalized ILIKE '%' || lower($1) || '%' OR p.member_code ILIKE '%' || $1 || '%'
              OR ($3 <> '' AND regexp_replace(coalesce(p.phone_e164, ''), '[^0-9]', '', 'g') LIKE '%' || $3 || '%')
              OR EXISTS (
                SELECT 1 FROM qr_cards qc
                WHERE qc.person_id = p.id
                  AND (qc.short_code ILIKE '%' || $1 || '%' OR replace(qc.short_code, '-', '') ILIKE '%' || replace($1, '-', '') || '%')
              ))
           AND ($2 = '' OR p.lifecycle_stage::text = $2)`,
        [trimmedSearch, validStage, phoneSearch]
      )).rows[0].total_count)
  const people = result.rows.map(
    ({
      phone_e164,
      total_count: _total,
      ...row
    }: Record<string, unknown> & { phone_e164: string | null }) => ({
      ...row,
      phone: maskPhone(phone_e164),
    })
  )

  return {
    people,
    total,
    page,
    pageSize,
    totalPages: Math.max(1, Math.ceil(total / pageSize)),
  }
}

export async function listPeople(db: Db, role: StaffRole, search: string) {
  const { people } = await listPeoplePaginated(db, role, search, {
    page: 1,
    pageSize: 100,
  })
  return people
}

export async function getPersonAttendanceHistory(
  db: Db,
  _role: StaffRole,
  personId: string
) {
  const personResult = await db.query(
    `SELECT p.id,p.member_code,p.first_name,p.last_name,p.phone_e164,p.lifecycle_stage,p.registered_at,
      (SELECT count(*)::int FROM attendance_records a WHERE a.person_id=p.id)
      + (SELECT count(DISTINCT u.service_date)::int FROM sheet_upload_entries e JOIN sheet_uploads u ON u.id=e.upload_id WHERE e.person_id=p.id AND e.match_status IN ('MATCHED_EXISTING','ADDED_NEW')) AS attendance_count
    FROM people p WHERE p.id=$1 AND p.deleted_at IS NULL`,
    [personId]
  )
  const row = personResult.rows[0] as
    | {
        id: string
        member_code: string
        first_name: string
        last_name: string
        phone_e164: string | null
        attendance_count: number
        lifecycle_stage: string
        registered_at: string
      }
    | undefined
  if (!row) return null

  const historyResult = await db.query(
    `SELECT * FROM (
       SELECT a.id, a.service_id, a.checked_in_at, a.checkin_method::text AS checkin_method,
              a.snapshot_stage::text AS snapshot_stage,
              s.name AS service_name, s.category::text AS service_category, s.scheduled_start_at
       FROM attendance_records a
       JOIN services s ON s.id = a.service_id
       WHERE a.person_id = $1
       UNION ALL
       SELECT e.id, u.id AS service_id, u.service_date::timestamptz AS checked_in_at,
              CASE WHEN u.sheet_type = 'FIRST_TIMER' THEN 'SHEET_FIRST_TIMER' ELSE 'SHEET_ATTENDANCE' END AS checkin_method,
              p.lifecycle_stage::text AS snapshot_stage,
              'Sunday Sheet (' || u.filename || ')' AS service_name,
              'SUNDAY_SERVICE' AS service_category,
              u.service_date::timestamptz AS scheduled_start_at
       FROM sheet_upload_entries e
       JOIN sheet_uploads u ON u.id = e.upload_id
       JOIN people p ON p.id = e.person_id
       WHERE e.person_id = $1 AND e.match_status IN ('MATCHED_EXISTING','ADDED_NEW')
     ) combined
     ORDER BY checked_in_at DESC
     LIMIT 100`,
    [personId]
  )

  const { phone_e164, ...rest } = row
  return {
    person: {
      ...rest,
      phone: maskPhone(phone_e164),
    },
    history: historyResult.rows,
  }
}


export type FirstTimersOptions = {
  filter?: string
  serviceId?: string
  page?: number
  pageSize?: number
}

export async function listFirstTimers(
  db: Pick<pg.Pool, 'query'>,
  _role: StaffRole,
  search: string,
  options: FirstTimersOptions = {}
) {
  const page = Math.max(1, Math.min(1000, Math.trunc(options.page ?? 1)))
  const pageSize = Math.max(
    1,
    Math.min(100, Math.trunc(options.pageSize ?? 15))
  )
  const rawFilter = (options.filter ?? '').trim().toLowerCase()
  const validFilter = [
    'first_timer',
    'promoted',
    'unassigned_cell',
    'all',
  ].includes(rawFilter)
    ? rawFilter
    : 'all'
  const rawServiceId = (options.serviceId ?? '').trim()
  const validServiceId = z.uuid().safeParse(rawServiceId).success
    ? rawServiceId
    : ''
  const offset = (page - 1) * pageSize
  const trimmedSearch = search.trim().slice(0, 80)
  const digits = /^[+\d\s()-]+$/.test(trimmedSearch)
    ? trimmedSearch.replace(/\D/g, '')
    : ''
  const phoneSearch =
    digits.length >= 7 ? digits.replace(/^0(?=\d{10}$)/, '234') : ''

  const [summaryResult, rowsResult] = await Promise.all([
    db.query(
      `SELECT
        count(*) FILTER (WHERE p.lifecycle_stage = 'FIRST_TIMER')::int AS active_first_timers,
        count(*) FILTER (WHERE p.registered_at >= now() - interval '30 days')::int AS new_this_month,
        count(*) FILTER (
          WHERE p.lifecycle_stage <> 'FIRST_TIMER'
            AND (SELECT count(*) FROM attendance_records a WHERE a.person_id = p.id) >= 2
        )::int AS promoted_count,
        count(*) FILTER (
          WHERE p.lifecycle_stage = 'FIRST_TIMER'
            AND NOT EXISTS (
              SELECT 1 FROM cell_memberships cm WHERE cm.person_id = p.id AND cm.valid_to IS NULL
            )
        )::int AS unassigned_cell_count,
        count(*)::int AS total_tracked
      FROM people p
      WHERE p.deleted_at IS NULL`
    ),
    db.query(
      `SELECT
        p.id,
        p.member_code,
        p.first_name,
        p.middle_name,
        p.last_name,
        p.phone_e164,
        p.email,
        p.lifecycle_stage,
        p.registered_at,
        p.room,
        p.birth_month,
        p.birth_day,
        p.birth_year,
        cp.name AS compound_name,
        cp.region AS compound_region,
        cell_info.cell_id,
        cell_info.cell_name,
        cell_info.cell_region,
        coalesce(dept_info.departments, ARRAY[]::text[]) AS departments,
        coalesce(att_info.attendance_count, 0)::int AS attendance_count,
        att_info.first_attended_at,
        att_info.last_attended_at,
        att_info.first_service_name,
        count(*) OVER()::int AS total_count
      FROM people p
      LEFT JOIN compounds cp ON cp.id = p.compound_id
      LEFT JOIN LATERAL (
        SELECT c.id AS cell_id, c.name AS cell_name, c.region AS cell_region
        FROM cell_memberships cm
        JOIN cells c ON c.id = cm.cell_id
        WHERE cm.person_id = p.id AND cm.valid_to IS NULL AND c.is_active = true
        ORDER BY cm.valid_from DESC
        LIMIT 1
      ) cell_info ON true
      LEFT JOIN LATERAL (
        SELECT array_agg(d.name ORDER BY d.name) AS departments
        FROM person_departments pd
        JOIN departments d ON d.id = pd.department_id
        WHERE pd.person_id = p.id AND pd.valid_to IS NULL AND d.is_active = true
      ) dept_info ON true
      LEFT JOIN LATERAL (
        SELECT
          count(*)::int AS attendance_count,
          min(a.checked_in_at) AS first_attended_at,
          max(a.checked_in_at) AS last_attended_at,
          (
            SELECT s.name
            FROM attendance_records a2
            JOIN services s ON s.id = a2.service_id
            WHERE a2.person_id = p.id
            ORDER BY a2.checked_in_at ASC
            LIMIT 1
          ) AS first_service_name
        FROM attendance_records a
        WHERE a.person_id = p.id
      ) att_info ON true
      WHERE p.deleted_at IS NULL
        AND (
          $1 = ''
          OR p.full_name_normalized ILIKE '%' || lower($1) || '%'
          OR p.member_code ILIKE '%' || $1 || '%'
          OR coalesce(p.email, '') ILIKE '%' || $1 || '%'
          OR coalesce(cp.name, '') ILIKE '%' || $1 || '%'
          OR ($2 <> '' AND regexp_replace(coalesce(p.phone_e164, ''), '[^0-9]', '', 'g') LIKE '%' || $2 || '%')
        )
        AND (
          ($3 = 'first_timer' AND p.lifecycle_stage = 'FIRST_TIMER')
          OR ($3 = 'promoted' AND p.lifecycle_stage <> 'FIRST_TIMER' AND coalesce(att_info.attendance_count, 0) >= 2)
          OR ($3 = 'unassigned_cell' AND p.lifecycle_stage = 'FIRST_TIMER' AND cell_info.cell_id IS NULL)
          OR ($3 = 'all')
        )
        AND (
          $4 = ''
          OR EXISTS (
            SELECT 1 FROM attendance_records af
            WHERE af.person_id = p.id
              AND af.service_id = $4::uuid
              AND af.snapshot_stage = 'FIRST_TIMER'
          )
        )
      ORDER BY p.registered_at DESC
      LIMIT $5 OFFSET $6`,
      [
        trimmedSearch,
        phoneSearch,
        validFilter,
        validServiceId,
        pageSize,
        offset,
      ]
    ),
  ])

  const summaryRow = (summaryResult.rows[0] ?? {}) as Record<string, unknown>
  const total =
    rowsResult.rows.length > 0
      ? Number((rowsResult.rows[0] as { total_count: number }).total_count)
      : 0

  const people = rowsResult.rows.map(
    ({
      phone_e164,
      total_count: _total,
      ...row
    }: Record<string, unknown> & { phone_e164: string | null }) => ({
      ...row,
      phone: maskPhone(phone_e164),
    })
  )

  return {
    summary: {
      activeFirstTimers: Number(summaryRow.active_first_timers ?? 0),
      newThisMonth: Number(summaryRow.new_this_month ?? 0),
      promotedCount: Number(summaryRow.promoted_count ?? 0),
      unassignedCellCount: Number(summaryRow.unassigned_cell_count ?? 0),
      totalTracked: Number(summaryRow.total_tracked ?? 0),
    },
    people,
    total,
    page,
    pageSize,
    totalPages: Math.max(1, Math.ceil(total / pageSize)),
  }
}

const personUpdateSchema = z
  .object({
    firstName: z.string().trim().min(1).max(100),
    middleName: z.string().trim().max(100).nullable().optional(),
    lastName: z.string().trim().min(1).max(100),
    email: z
      .union([
        z.string().trim().toLowerCase().pipe(z.email().max(254)),
        z.literal(''),
        z.null(),
      ])
      .optional(),
    phone: z
      .union([
        z
          .string()
          .trim()
          .transform((value) => (value ? normalizePhone(value) : ''))
          .refine((val) => val === '' || /^\+[1-9]\d{7,14}$/.test(val), {
            message: 'Enter a valid phone number with country code',
          }),
        z.null(),
      ])
      .optional(),
    region: compoundRegion.nullable().optional(),
    compoundName: z.string().trim().max(100).nullable().optional(),
    room: z.string().trim().max(100).nullable().optional(),
    departmentId: z.uuid().nullable().optional(),
    cellId: z.uuid().nullable().optional(),
    birthMonth: z.number().int().min(1).max(12).nullable().optional(),
    birthDay: z.number().int().min(1).max(31).nullable().optional(),
    birthYear: z
      .number()
      .int()
      .min(1900)
      .max(new Date().getFullYear())
      .nullable()
      .optional(),
    academicLevel: z.string().trim().max(50).nullable().optional(),
    lifecycleStage: z.enum([
      'FIRST_TIMER',
      'RETURNING_VISITOR',
      'REGULAR_ATTENDEE',
      'MEMBER',
      'INACTIVE',
      'ARCHIVED',
    ]),
  })
  .refine(
    (data) =>
      data.region !== 'HOSTEL' ||
      !data.compoundName?.trim() ||
      isValidHostelName(data.compoundName),
    {
      path: ['compoundName'],
      message: 'Choose a listed boys or girls hostel and building',
    }
  )

export async function getPersonDetail(
  db: Pick<pg.Pool, 'query'>,
  personId: string
) {
  const result = await db.query(
    `SELECT
       p.id, p.member_code, p.first_name, p.middle_name, p.last_name,
       p.phone_e164, p.email, p.lifecycle_stage, p.registered_at,
       p.room, p.birth_month, p.birth_day, p.birth_year, p.academic_level,
       cp.name AS compound_name, cp.region AS compound_region,
       pd.department_id, d.name AS department_name,
       cm.cell_id, c.name AS cell_name
     FROM people p
     LEFT JOIN compounds cp ON cp.id = p.compound_id
     LEFT JOIN person_departments pd ON pd.person_id = p.id AND pd.valid_to IS NULL
     LEFT JOIN departments d ON d.id = pd.department_id AND d.is_active = true
     LEFT JOIN cell_memberships cm ON cm.person_id = p.id AND cm.valid_to IS NULL
     LEFT JOIN cells c ON c.id = cm.cell_id AND c.is_active = true
     WHERE p.id = $1 AND p.deleted_at IS NULL
     LIMIT 1`,
    [personId]
  )
  const row = result.rows[0] as
    | (Record<string, unknown> & { phone_e164: string | null })
    | undefined
  if (!row) return null
  return {
    ...row,
    phone: maskPhone(row.phone_e164),
  }
}

export async function updatePersonProfile(
  db: Db,
  personId: string,
  input: unknown,
  staffId: string
) {
  const data = personUpdateSchema.parse(input)
  const client = await db.connect()
  try {
    await client.query('BEGIN')
    const existing = (
      await client.query(
        'SELECT id, lifecycle_stage, compound_id FROM people WHERE id=$1 AND deleted_at IS NULL FOR UPDATE',
        [personId]
      )
    ).rows[0] as
      | { id: string; lifecycle_stage: string; compound_id: string | null }
      | undefined
    if (!existing) throw new Error('Member not found')

    let compoundId: string | null = existing.compound_id
    if (data.compoundName?.trim() && data.region) {
      compoundId = await resolveCompound(
        client,
        { name: data.compoundName.trim(), region: data.region },
        staffId
      )
    } else if (data.compoundName === '' || data.compoundName === null) {
      compoundId = null
    }

    if (data.departmentId) {
      const dept = await client.query(
        'SELECT id FROM departments WHERE id=$1 AND is_active=true FOR SHARE',
        [data.departmentId]
      )
      if (!dept.rows.length) throw new InvalidCatalogSelection()
    }
    if (data.cellId) {
      const cell = await client.query(
        'SELECT id FROM cells WHERE id=$1 AND is_active=true FOR SHARE',
        [data.cellId]
      )
      if (!cell.rows.length) throw new InvalidCatalogSelection()
    }

    const cleanEmail = data.email ? data.email.trim().toLowerCase() : null
    const cleanPhone = data.phone ? data.phone : null

    await client.query(
      `UPDATE people
       SET first_name = $1,
           middle_name = $2,
           last_name = $3,
           email = $4,
           phone_e164 = $5,
           compound_id = $6,
           room = $7,
           birth_month = $8,
           birth_day = $9,
           birth_year = $10,
           academic_level = $11,
           lifecycle_stage = $12,
           updated_at = now()
       WHERE id = $13`,
      [
        data.firstName,
        data.middleName?.trim() || null,
        data.lastName,
        cleanEmail,
        cleanPhone,
        compoundId,
        data.room?.trim() || null,
        data.birthMonth ?? null,
        data.birthDay ?? null,
        data.birthYear ?? null,
        data.academicLevel?.trim() || null,
        data.lifecycleStage,
        personId,
      ]
    )

    if (data.departmentId !== undefined) {
      await client.query(
        'UPDATE person_departments SET valid_to = now() WHERE person_id = $1 AND valid_to IS NULL',
        [personId]
      )
      if (data.departmentId) {
        await client.query(
          'INSERT INTO person_departments(person_id, department_id, assigned_by_staff_id) VALUES ($1, $2, $3)',
          [personId, data.departmentId, staffId]
        )
      }
    }

    if (data.cellId !== undefined) {
      await client.query(
        'UPDATE cell_memberships SET valid_to = clock_timestamp() WHERE person_id = $1 AND valid_to IS NULL',
        [personId]
      )
      if (data.cellId) {
        await client.query(
          'INSERT INTO cell_memberships(cell_id, person_id, assigned_by_staff_id) VALUES ($1, $2, $3)',
          [data.cellId, personId, staffId]
        )
      }
    }

    if (existing.lifecycle_stage !== data.lifecycleStage) {
      await client.query(
        `INSERT INTO person_stage_history(person_id, previous_stage, new_stage, changed_by_staff_id, reason)
         VALUES($1, $2, $3, $4, 'Updated by administrator')`,
        [personId, existing.lifecycle_stage, data.lifecycleStage, staffId]
      )
    }

    await client.query(
      `INSERT INTO audit_logs(actor_staff_id, action_type, target_entity, target_id, new_state)
       VALUES($1, 'PERSON_UPDATED', 'person', $2, jsonb_build_object('stage', $3::text))`,
      [staffId, personId, data.lifecycleStage]
    )

    await client.query('COMMIT')
    return getPersonDetail(client as unknown as Pick<pg.Pool, 'query'>, personId)
  } catch (error) {
    await client.query('ROLLBACK')
    throw error
  } finally {
    client.release()
  }
}

export type ExportPeopleFilters = {
  stage?: string
  attendance?: string
  missing?: string
  departmentId?: string
  compoundId?: string
  q?: string
}

export async function exportPeopleForSheet(
  db: Pick<pg.Pool, 'query'>,
  filtersOrStage?: string | ExportPeopleFilters
) {
  const filters: ExportPeopleFilters =
    typeof filtersOrStage === 'string'
      ? { stage: filtersOrStage }
      : (filtersOrStage ?? {})

  const validStage = [
    'FIRST_TIMER',
    'RETURNING_VISITOR',
    'REGULAR_ATTENDEE',
    'MEMBER',
  ].includes(filters.stage ?? '')
    ? filters.stage!
    : ''

  const validAttendance = ['2plus', 'once', 'zero'].includes(
    filters.attendance ?? ''
  )
    ? filters.attendance!
    : 'all'

  const validMissing = [
    'incomplete',
    'no_phone',
    'no_compound',
    'no_department',
  ].includes(filters.missing ?? '')
    ? filters.missing!
    : 'all'

  const validDeptId = z.uuid().safeParse(filters.departmentId ?? '').success
    ? filters.departmentId!
    : ''
  const validCompoundId = z.uuid().safeParse(filters.compoundId ?? '').success
    ? filters.compoundId!
    : ''
  const trimmedSearch = (filters.q ?? '').trim().slice(0, 80)

  const result = await db.query<{
    member_code: string
    first_name: string
    middle_name: string | null
    last_name: string
    phone_e164: string | null
    email: string | null
    lifecycle_stage: string
    compound_name: string | null
    room: string | null
    academic_level: string | null
    department_name: string | null
    cell_name: string | null
    attended_dates: string[]
    attendance_count: number
  }>(
    `SELECT * FROM (
       SELECT
         p.member_code,
         p.first_name,
         p.middle_name,
         p.last_name,
         p.phone_e164,
         p.email,
         p.lifecycle_stage::text AS lifecycle_stage,
         p.compound_id,
         c.name AS compound_name,
         p.room,
         p.academic_level,
         dept.department_id,
         dept.department_name,
         (SELECT cl.name FROM cell_memberships cm JOIN cells cl ON cl.id = cm.cell_id
          WHERE cm.person_id = p.id AND cm.valid_to IS NULL LIMIT 1) AS cell_name,
         coalesce(att.attended_dates, ARRAY[]::text[]) AS attended_dates,
         coalesce(array_length(att.attended_dates, 1), 0)::int AS attendance_count
       FROM people p
       LEFT JOIN compounds c ON c.id = p.compound_id
       LEFT JOIN LATERAL (
         SELECT pd.department_id, d.name AS department_name
         FROM person_departments pd
         JOIN departments d ON d.id = pd.department_id
         WHERE pd.person_id = p.id AND pd.valid_to IS NULL AND d.is_active = true
         LIMIT 1
       ) dept ON true
       LEFT JOIN LATERAL (
         SELECT array_agg(DISTINCT dt ORDER BY dt DESC) AS attended_dates
         FROM (
           SELECT to_char((s.scheduled_start_at AT TIME ZONE 'Africa/Lagos')::date, 'YYYY-MM-DD') AS dt
           FROM attendance_records a
           JOIN services s ON s.id = a.service_id
           WHERE a.person_id = p.id
           UNION ALL
           SELECT to_char(u.service_date, 'YYYY-MM-DD') AS dt
           FROM sheet_upload_entries e
           JOIN sheet_uploads u ON u.id = e.upload_id
           WHERE e.person_id = p.id AND e.match_status IN ('MATCHED_EXISTING','ADDED_NEW')
         ) d
       ) att ON true
       WHERE p.deleted_at IS NULL
         AND ($1 = '' OR p.lifecycle_stage::text = $1)
         AND ($2 = '' OR p.full_name_normalized ILIKE '%' || lower($2) || '%' OR p.member_code ILIKE '%' || $2 || '%')
         AND ($3 = '' OR p.compound_id = $3::uuid)
         AND ($4 = '' OR dept.department_id = $4::uuid)
     ) sub
     WHERE (
       $5 = 'all'
       OR ($5 = '2plus' AND sub.attendance_count >= 2)
       OR ($5 = 'once' AND sub.attendance_count = 1)
       OR ($5 = 'zero' AND sub.attendance_count = 0)
     )
     AND (
       $6 = 'all'
       OR ($6 = 'no_phone' AND sub.phone_e164 IS NULL)
       OR ($6 = 'no_compound' AND sub.compound_id IS NULL)
       OR ($6 = 'no_department' AND sub.department_id IS NULL)
       OR ($6 = 'incomplete' AND (sub.phone_e164 IS NULL OR sub.compound_id IS NULL OR sub.department_id IS NULL OR sub.academic_level IS NULL))
     )
     ORDER BY sub.attendance_count DESC, sub.first_name ASC, sub.last_name ASC`,
    [
      validStage,
      trimmedSearch,
      validCompoundId,
      validDeptId,
      validAttendance,
      validMissing,
    ]
  )

  return result.rows.map(({ phone_e164, ...r }) => ({
    ...r,
    phone: maskPhone(phone_e164) ?? '',
  }))
}
