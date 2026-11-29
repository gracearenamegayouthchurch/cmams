import { z } from 'zod'
import type pg from 'pg'
import { normalizePhone } from './phone.js'
import { maskPhone } from './rbac.js'
import { normalizeCompoundName } from './compound-regions.js'

type Db = Pick<pg.Pool, 'query' | 'connect'>

const ACADEMIC_LEVELS: Record<string, string> = {
  '100': '100 Level',
  '100l': '100 Level',
  '100 level': '100 Level',
  '200': '200 Level',
  '200l': '200 Level',
  '200 level': '200 Level',
  '300': '300 Level',
  '300l': '300 Level',
  '300 level': '300 Level',
  '400': '400 Level',
  '400l': '400 Level',
  '400 level': '400 Level',
  '500': '500 Level',
  '500l': '500 Level',
  '500 level': '500 Level',
  '600': '600 Level',
  '600l': '600 Level',
  '600 level': '600 Level',
  pg: 'Postgraduate',
  postgraduate: 'Postgraduate',
  graduate: 'Graduate',
  'pre-degree': 'Pre-degree',
  predegree: 'Pre-degree',
}

export function normalizeAcademicLevel(raw: string | undefined): string | null {
  if (!raw?.trim()) return null
  const key = raw.trim().toLowerCase().replace(/\s+/g, ' ')
  return ACADEMIC_LEVELS[key] ?? null
}

function splitName(rawName: string) {
  const parts = rawName.trim().replace(/\s+/g, ' ').split(' ')
  if (parts.length === 1) {
    return { firstName: parts[0], middleName: null, lastName: 'Member' }
  }
  if (parts.length === 2) {
    return { firstName: parts[0], middleName: null, lastName: parts[1] }
  }
  return {
    firstName: parts[0],
    middleName: parts.slice(1, -1).join(' '),
    lastName: parts[parts.length - 1],
  }
}

const rowInputSchema = z.object({
  rowNumber: z.number().int().min(1),
  name: z.string().trim().min(1).max(200),
  phone: z.string().trim().max(50).optional().default(''),
  compoundName: z.string().trim().max(120).optional().default(''),
  room: z.string().trim().max(100).optional().default(''),
  departmentName: z.string().trim().max(120).optional().default(''),
  academicLevel: z.string().trim().max(50).optional().default(''),
})

const previewSchema = z.object({
  serviceDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  filename: z.string().trim().min(1).max(255),
  rows: z.array(rowInputSchema).min(1).max(2000),
})

export type PreviewEntry = {
  rowNumber: number
  rawName: string
  normalizedName: string
  phone: string | null
  maskedPhone: string | null
  compoundName: string | null
  room: string | null
  departmentId: string | null
  departmentName: string | null
  academicLevel: string | null
  status: 'MATCHED_EXISTING' | 'SUGGESTED_NEW' | 'SKIPPED_NO_PHONE'
  matchedPerson: {
    id: string
    member_code: string
    full_name: string
    lifecycle_stage: string
  } | null
  warnings: string[]
}

export async function previewSheetUpload(db: Db, input: unknown) {
  const data = previewSchema.parse(input)
  const depts = (
    await db.query<{ id: string; name: string }>(
      'SELECT id, name FROM departments WHERE is_active = true'
    )
  ).rows
  const deptByName = new Map(
    depts.map((d) => [d.name.trim().toLowerCase(), d])
  )

  const seenPhones = new Set<string>()
  const entries: PreviewEntry[] = []

  for (const row of data.rows) {
    const warnings: string[] = []
    const rawName = row.name.trim().replace(/\s+/g, ' ')
    const normalizedName = rawName.toLowerCase()

    // Department check
    let departmentId: string | null = null
    let departmentName: string | null = null
    if (row.departmentName.trim()) {
      const foundDept = deptByName.get(row.departmentName.trim().toLowerCase())
      if (foundDept) {
        departmentId = foundDept.id
        departmentName = foundDept.name
      } else {
        warnings.push(`Department "${row.departmentName.trim()}" not found — left blank`)
      }
    }

    // Academic level check
    let academicLevel: string | null = null
    if (row.academicLevel.trim()) {
      const normalizedLvl = normalizeAcademicLevel(row.academicLevel)
      if (normalizedLvl) {
        academicLevel = normalizedLvl
      } else {
        warnings.push(`Level "${row.academicLevel.trim()}" not recognized — left blank`)
      }
    }

    // Phone validation
    const rawPhone = row.phone.trim()
    if (!rawPhone) {
      entries.push({
        rowNumber: row.rowNumber,
        rawName,
        normalizedName,
        phone: null,
        maskedPhone: null,
        compoundName: row.compoundName.trim() || null,
        room: row.room.trim() || null,
        departmentId,
        departmentName,
        academicLevel,
        status: 'SKIPPED_NO_PHONE',
        matchedPerson: null,
        warnings: ['Missing phone number — skipped', ...warnings],
      })
      continue
    }

    const candidatePhone = normalizePhone(rawPhone)
    if (!/^\+[1-9]\d{7,14}$/.test(candidatePhone)) {
      entries.push({
        rowNumber: row.rowNumber,
        rawName,
        normalizedName,
        phone: null,
        maskedPhone: null,
        compoundName: row.compoundName.trim() || null,
        room: row.room.trim() || null,
        departmentId,
        departmentName,
        academicLevel,
        status: 'SKIPPED_NO_PHONE',
        matchedPerson: null,
        warnings: [`Invalid phone "${rawPhone}" — skipped`, ...warnings],
      })
      continue
    }

    if (seenPhones.has(candidatePhone)) {
      entries.push({
        rowNumber: row.rowNumber,
        rawName,
        normalizedName,
        phone: candidatePhone,
        maskedPhone: maskPhone(candidatePhone),
        compoundName: row.compoundName.trim() || null,
        room: row.room.trim() || null,
        departmentId,
        departmentName,
        academicLevel,
        status: 'SKIPPED_NO_PHONE',
        matchedPerson: null,
        warnings: ['Duplicate phone in this sheet — skipped', ...warnings],
      })
      continue
    }
    seenPhones.add(candidatePhone)
    const normalizedPhone = candidatePhone

    // Match existing person: 1) phone first, 2) exact normalized name fallback
    let matchedPerson: PreviewEntry['matchedPerson'] = null
    const byPhone = (
      await db.query<{
        id: string
        member_code: string
        full_name: string
        lifecycle_stage: string
      }>(
        `SELECT id, member_code, (first_name || ' ' || last_name) AS full_name, lifecycle_stage
         FROM people
         WHERE phone_e164 = $1 AND deleted_at IS NULL AND lifecycle_stage NOT IN ('ARCHIVED','INACTIVE')
         LIMIT 1`,
        [normalizedPhone]
      )
    ).rows[0]

    if (byPhone) {
      matchedPerson = byPhone
    } else {
      const byName = (
        await db.query<{
          id: string
          member_code: string
          full_name: string
          lifecycle_stage: string
        }>(
          `SELECT id, member_code, (first_name || ' ' || last_name) AS full_name, lifecycle_stage
           FROM people
           WHERE full_name_normalized = $1 AND deleted_at IS NULL AND lifecycle_stage NOT IN ('ARCHIVED','INACTIVE')
           LIMIT 1`,
          [normalizedName]
        )
      ).rows[0]
      if (byName) matchedPerson = byName
    }

    entries.push({
      rowNumber: row.rowNumber,
      rawName,
      normalizedName,
      phone: normalizedPhone,
      maskedPhone: maskPhone(normalizedPhone),
      compoundName: row.compoundName.trim() || null,
      room: row.room.trim() || null,
      departmentId,
      departmentName,
      academicLevel,
      status: matchedPerson ? 'MATCHED_EXISTING' : 'SUGGESTED_NEW',
      matchedPerson,
      warnings,
    })
  }

  return {
    serviceDate: data.serviceDate,
    filename: data.filename,
    summary: {
      total: entries.length,
      matched: entries.filter((e) => e.status === 'MATCHED_EXISTING').length,
      suggestedNew: entries.filter((e) => e.status === 'SUGGESTED_NEW').length,
      skipped: entries.filter((e) => e.status === 'SKIPPED_NO_PHONE').length,
    },
    entries,
  }
}

const commitEntrySchema = z.object({
  rowNumber: z.number().int().min(1),
  rawName: z.string().trim().min(1).max(200),
  normalizedName: z.string().trim().min(1).max(200),
  phone: z.string().nullable(),
  compoundName: z.string().nullable(),
  room: z.string().nullable(),
  departmentId: z.string().uuid().nullable(),
  departmentName: z.string().nullable(),
  academicLevel: z.string().nullable(),
  status: z.enum(['MATCHED_EXISTING', 'SUGGESTED_NEW', 'SKIPPED_NO_PHONE']),
  matchedPersonId: z.string().uuid().nullable(),
  warnings: z.array(z.string()).optional().default([]),
})

const commitSchema = z.object({
  serviceDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  filename: z.string().trim().min(1).max(255),
  entries: z.array(commitEntrySchema).min(1).max(2000),
  addNewRowNumbers: z.array(z.number().int()).optional().default([]),
})

export async function commitSheetUpload(
  db: Db,
  input: unknown,
  staffId: string
) {
  const data = commitSchema.parse(input)
  const addSet = new Set(data.addNewRowNumbers)
  const client = await db.connect()

  try {
    await client.query('BEGIN')
    const uploadRow = (
      await client.query<{ id: string }>(
        `INSERT INTO sheet_uploads (service_date, filename, uploaded_by_staff_id, total_rows)
         VALUES ($1::date, $2, $3, $4)
         RETURNING id`,
        [data.serviceDate, data.filename, staffId, data.entries.length]
      )
    ).rows[0]

    let matchedCount = 0
    let addedCount = 0
    let skippedCount = 0

    for (const entry of data.entries) {
      if (entry.status === 'SKIPPED_NO_PHONE') {
        skippedCount++
        await client.query(
          `INSERT INTO sheet_upload_entries (
             upload_id, person_id, raw_name, normalized_name, phone_e164,
             compound_name, room, department_name, academic_level, match_status, warning
           ) VALUES ($1, NULL, $2, $3, NULL, $4, $5, $6, $7, 'SKIPPED_NO_PHONE', $8)`,
          [
            uploadRow.id,
            entry.rawName,
            entry.normalizedName,
            entry.compoundName,
            entry.room,
            entry.departmentName,
            entry.academicLevel,
            entry.warnings.join('; ') || null,
          ]
        )
        continue
      }

      if (entry.status === 'MATCHED_EXISTING' && entry.matchedPersonId) {
        matchedCount++
        await client.query(
          `INSERT INTO sheet_upload_entries (
             upload_id, person_id, raw_name, normalized_name, phone_e164,
             compound_name, room, department_name, academic_level, match_status, warning
           ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, 'MATCHED_EXISTING', $10)`,
          [
            uploadRow.id,
            entry.matchedPersonId,
            entry.rawName,
            entry.normalizedName,
            entry.phone,
            entry.compoundName,
            entry.room,
            entry.departmentName,
            entry.academicLevel,
            entry.warnings.join('; ') || null,
          ]
        )
        continue
      }

      // SUGGESTED_NEW
      if (addSet.has(entry.rowNumber)) {
        const { firstName, middleName, lastName } = splitName(entry.rawName)
        let compoundId: string | null = null
        if (entry.compoundName?.trim()) {
          const foundCompound = (
            await client.query<{ id: string }>(
              'SELECT id FROM compounds WHERE normalized_name = $1 AND is_active = true LIMIT 1',
              [normalizeCompoundName(entry.compoundName)]
            )
          ).rows[0]
          if (foundCompound) compoundId = foundCompound.id
        }

        const insertedPerson = (
          await client.query<{ id: string }>(
            `INSERT INTO people (
               first_name, middle_name, last_name, phone_e164,
               compound_id, room, academic_level, lifecycle_stage,
               privacy_consent_at, registered_by_staff_id
             ) VALUES ($1, $2, $3, $4, $5, $6, $7, 'MEMBER', now(), $8)
             RETURNING id`,
            [
              firstName,
              middleName,
              lastName,
              entry.phone,
              compoundId,
              entry.room,
              entry.academicLevel,
              staffId,
            ]
          )
        ).rows[0]

        await client.query(
          `INSERT INTO person_stage_history (person_id, new_stage, changed_by_staff_id, reason)
           VALUES ($1, 'MEMBER', $2, 'Added from Sunday attendance sheet upload')`,
          [insertedPerson.id, staffId]
        )

        if (entry.departmentId) {
          await client.query(
            `INSERT INTO person_departments (person_id, department_id, assigned_by_staff_id)
             VALUES ($1, $2, $3)`,
            [insertedPerson.id, entry.departmentId, staffId]
          )
        }

        addedCount++
        await client.query(
          `INSERT INTO sheet_upload_entries (
             upload_id, person_id, raw_name, normalized_name, phone_e164,
             compound_name, room, department_name, academic_level, match_status, warning
           ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, 'ADDED_NEW', $10)`,
          [
            uploadRow.id,
            insertedPerson.id,
            entry.rawName,
            entry.normalizedName,
            entry.phone,
            entry.compoundName,
            entry.room,
            entry.departmentName,
            entry.academicLevel,
            entry.warnings.join('; ') || null,
          ]
        )
      } else {
        await client.query(
          `INSERT INTO sheet_upload_entries (
             upload_id, person_id, raw_name, normalized_name, phone_e164,
             compound_name, room, department_name, academic_level, match_status, warning
           ) VALUES ($1, NULL, $2, $3, $4, $5, $6, $7, $8, 'SUGGESTED_NEW', $9)`,
          [
            uploadRow.id,
            entry.rawName,
            entry.normalizedName,
            entry.phone,
            entry.compoundName,
            entry.room,
            entry.departmentName,
            entry.academicLevel,
            entry.warnings.join('; ') || null,
          ]
        )
      }
    }

    await client.query(
      `UPDATE sheet_uploads
       SET matched_count = $2, added_count = $3, skipped_count = $4
       WHERE id = $1`,
      [uploadRow.id, matchedCount, addedCount, skippedCount]
    )

    await client.query(
      `INSERT INTO audit_logs (actor_staff_id, action_type, target_entity, target_id, new_state)
       VALUES ($1, 'SHEET_UPLOADED', 'sheet_upload', $2, jsonb_build_object('service_date', $3::text, 'matched', $4::int, 'added', $5::int))`,
      [staffId, uploadRow.id, data.serviceDate, matchedCount, addedCount]
    )

    await client.query('COMMIT')
    return {
      uploadId: uploadRow.id,
      matchedCount,
      addedCount,
      skippedCount,
    }
  } catch (error) {
    await client.query('ROLLBACK')
    throw error
  } finally {
    client.release()
  }
}

export async function getSheetRetentionReport(db: Pick<pg.Pool, 'query'>) {
  const ruleRow = (
    await db.query<{ min_appearances: number; window_days: number | null }>(
      'SELECT min_appearances, window_days FROM sheet_retention_rules WHERE id = 1'
    )
  ).rows[0] ?? { min_appearances: 2, window_days: null }

  const uploads = (
    await db.query<{
      id: string
      service_date: string
      filename: string
      total_rows: number
      matched_count: number
      added_count: number
      skipped_count: number
      created_at: string
      uploaded_by_name: string | null
    }>(
      `SELECT u.id, to_char(u.service_date, 'YYYY-MM-DD') AS service_date, u.filename,
              u.total_rows, u.matched_count, u.added_count, u.skipped_count, u.created_at,
              s.full_name AS uploaded_by_name
       FROM sheet_uploads u
       LEFT JOIN staff_users s ON s.id = u.uploaded_by_staff_id
       ORDER BY u.service_date DESC, u.created_at DESC
       LIMIT 50`
    )
  ).rows

  const regulars = (
    await db.query<{
      person_id: string | null
      member_code: string | null
      display_name: string
      phone_e164: string | null
      lifecycle_stage: string | null
      appearances: number
      dates: string[]
    }>(
      `SELECT
         max(e.person_id::text)::uuid AS person_id,
         max(p.member_code) AS member_code,
         max(coalesce(p.first_name || ' ' || p.last_name, e.raw_name)) AS display_name,
         max(e.phone_e164) AS phone_e164,
         max(p.lifecycle_stage::text) AS lifecycle_stage,
         count(DISTINCT u.service_date)::int AS appearances,
         array_agg(DISTINCT to_char(u.service_date, 'YYYY-MM-DD') ORDER BY to_char(u.service_date, 'YYYY-MM-DD')) AS dates
       FROM sheet_upload_entries e
       JOIN sheet_uploads u ON u.id = e.upload_id
       LEFT JOIN people p ON p.id = e.person_id AND p.deleted_at IS NULL
       WHERE e.match_status IN ('MATCHED_EXISTING', 'ADDED_NEW', 'SUGGESTED_NEW')
         AND ($1::int IS NULL OR u.service_date >= current_date - ($1::int * interval '1 day'))
       GROUP BY coalesce(e.person_id::text, e.phone_e164, e.normalized_name)
       HAVING count(DISTINCT u.service_date) >= $2::int
       ORDER BY count(DISTINCT u.service_date) DESC, max(coalesce(p.first_name || ' ' || p.last_name, e.raw_name)) ASC`,
      [ruleRow.window_days, ruleRow.min_appearances]
    )
  ).rows.map(({ phone_e164, ...r }) => ({
    ...r,
    phone: maskPhone(phone_e164),
  }))

  return {
    rule: ruleRow,
    uploads,
    regulars,
  }
}

const ruleUpdateSchema = z.object({
  minAppearances: z.number().int().min(1).max(52),
  windowDays: z.number().int().min(1).max(365).nullable(),
})

export async function updateRetentionRule(
  db: Pick<pg.Pool, 'query'>,
  input: unknown,
  staffId: string
) {
  const data = ruleUpdateSchema.parse(input)
  const updated = (
    await db.query<{ min_appearances: number; window_days: number | null }>(
      `UPDATE sheet_retention_rules
       SET min_appearances = $1, window_days = $2, updated_by_staff_id = $3, updated_at = now()
       WHERE id = 1
       RETURNING min_appearances, window_days`,
      [data.minAppearances, data.windowDays, staffId]
    )
  ).rows[0]
  return updated
}
