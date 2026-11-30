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

const sheetTypeSchema = z.enum(['ATTENDANCE', 'FIRST_TIMER']).optional().default('ATTENDANCE')

const previewSchema = z.object({
  serviceDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  filename: z.string().trim().min(1).max(255),
  sheetType: sheetTypeSchema,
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
  const [deptsRes, peopleRes] = await Promise.all([
    db.query<{ id: string; name: string }>(
      'SELECT id, name FROM departments WHERE is_active = true'
    ),
    db.query<{
      id: string
      member_code: string
      full_name: string
      phone_e164: string | null
      full_name_normalized: string | null
      lifecycle_stage: string
    }>(
      `SELECT id, member_code, (first_name || ' ' || last_name) AS full_name,
              phone_e164, full_name_normalized, lifecycle_stage
       FROM people
       WHERE deleted_at IS NULL AND lifecycle_stage NOT IN ('ARCHIVED','INACTIVE')`
    ),
  ])

  const deptByName = new Map(
    deptsRes.rows.map((d) => [d.name.trim().toLowerCase(), d])
  )
  const personByPhone = new Map<string, NonNullable<PreviewEntry['matchedPerson']>>()
  const personByName = new Map<string, NonNullable<PreviewEntry['matchedPerson']>>()
  for (const p of peopleRes.rows) {
    const personRef = {
      id: p.id,
      member_code: p.member_code,
      full_name: p.full_name,
      lifecycle_stage: p.lifecycle_stage,
    }
    if (p.phone_e164 && !personByPhone.has(p.phone_e164)) {
      personByPhone.set(p.phone_e164, personRef)
    }
    if (p.full_name_normalized && !personByName.has(p.full_name_normalized)) {
      personByName.set(p.full_name_normalized, personRef)
    }
  }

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
    const matchedPerson: PreviewEntry['matchedPerson'] =
      personByPhone.get(normalizedPhone) ??
      personByName.get(normalizedName) ??
      null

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
    sheetType: data.sheetType,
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
  sheetType: sheetTypeSchema,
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
  const targetStage = data.sheetType === 'FIRST_TIMER' ? 'FIRST_TIMER' : 'MEMBER'
  const client = await db.connect()

  try {
    await client.query('BEGIN')
    const [compoundsRes, existingPhonesRes] = await Promise.all([
      client.query<{ id: string; normalized_name: string }>(
        'SELECT id, normalized_name FROM compounds WHERE is_active = true'
      ),
      client.query<{ id: string; phone_e164: string }>(
        'SELECT id, phone_e164 FROM people WHERE deleted_at IS NULL AND phone_e164 IS NOT NULL'
      ),
    ])
    const compoundByNorm = new Map(
      compoundsRes.rows.map((c) => [c.normalized_name, c.id])
    )
    const existingByPhoneMap = new Map(
      existingPhonesRes.rows.map((p) => [p.phone_e164, p.id])
    )

    const uploadRow = (
      await client.query<{ id: string }>(
        `INSERT INTO sheet_uploads (service_date, filename, sheet_type, uploaded_by_staff_id, total_rows)
         VALUES ($1::date, $2, $3, $4, $5)
         RETURNING id`,
        [data.serviceDate, data.filename, data.sheetType, staffId, data.entries.length]
      )
    ).rows[0]

    let matchedCount = 0
    let addedCount = 0
    let skippedCount = 0

    type EntryRow = {
      personId: string | null
      rawName: string
      normalizedName: string
      phone: string | null
      compoundName: string | null
      room: string | null
      departmentName: string | null
      academicLevel: string | null
      matchStatus: 'MATCHED_EXISTING' | 'ADDED_NEW' | 'SUGGESTED_NEW' | 'SKIPPED_NO_PHONE'
      warning: string | null
    }
    const entryRows: EntryRow[] = []
    const matchedUpdates: Array<{
      id: string
      compoundId: string | null
      room: string | null
      academicLevel: string | null
    }> = []
    const pendingNew: Array<{
      entry: z.infer<typeof commitEntrySchema>
      firstName: string
      middleName: string | null
      lastName: string
      compoundId: string | null
    }> = []

    for (const entry of data.entries) {
      const warning = entry.warnings.join('; ') || null

      if (entry.status === 'SKIPPED_NO_PHONE') {
        skippedCount++
        entryRows.push({
          personId: null,
          rawName: entry.rawName,
          normalizedName: entry.normalizedName,
          phone: null,
          compoundName: entry.compoundName,
          room: entry.room,
          departmentName: entry.departmentName,
          academicLevel: entry.academicLevel,
          matchStatus: 'SKIPPED_NO_PHONE',
          warning,
        })
        continue
      }

      if (entry.status === 'MATCHED_EXISTING' && entry.matchedPersonId) {
        const compoundId = entry.compoundName?.trim()
          ? (compoundByNorm.get(normalizeCompoundName(entry.compoundName)) ?? null)
          : null
        if (compoundId || entry.room || entry.academicLevel) {
          matchedUpdates.push({
            id: entry.matchedPersonId,
            compoundId,
            room: entry.room,
            academicLevel: entry.academicLevel,
          })
        }
        matchedCount++
        entryRows.push({
          personId: entry.matchedPersonId,
          rawName: entry.rawName,
          normalizedName: entry.normalizedName,
          phone: entry.phone,
          compoundName: entry.compoundName,
          room: entry.room,
          departmentName: entry.departmentName,
          academicLevel: entry.academicLevel,
          matchStatus: 'MATCHED_EXISTING',
          warning,
        })
        continue
      }

      // SUGGESTED_NEW
      if (addSet.has(entry.rowNumber)) {
        const existingId = entry.phone ? existingByPhoneMap.get(entry.phone) : undefined
        if (existingId) {
          matchedCount++
          entryRows.push({
            personId: existingId,
            rawName: entry.rawName,
            normalizedName: entry.normalizedName,
            phone: entry.phone,
            compoundName: entry.compoundName,
            room: entry.room,
            departmentName: entry.departmentName,
            academicLevel: entry.academicLevel,
            matchStatus: 'MATCHED_EXISTING',
            warning,
          })
          continue
        }

        const { firstName, middleName, lastName } = splitName(entry.rawName)
        const compoundId = entry.compoundName?.trim()
          ? (compoundByNorm.get(normalizeCompoundName(entry.compoundName)) ?? null)
          : null
        pendingNew.push({
          entry,
          firstName,
          middleName,
          lastName,
          compoundId,
        })
      } else {
        entryRows.push({
          personId: null,
          rawName: entry.rawName,
          normalizedName: entry.normalizedName,
          phone: entry.phone,
          compoundName: entry.compoundName,
          room: entry.room,
          departmentName: entry.departmentName,
          academicLevel: entry.academicLevel,
          matchStatus: 'SUGGESTED_NEW',
          warning,
        })
      }
    }

    if (matchedUpdates.length > 0) {
      await client.query(
        `UPDATE people AS p
         SET compound_id = COALESCE(p.compound_id, v.compound_id),
             room = COALESCE(p.room, v.room),
             academic_level = COALESCE(p.academic_level, v.academic_level),
             updated_at = now()
         FROM unnest($1::uuid[], $2::uuid[], $3::text[], $4::text[]) AS v(id, compound_id, room, academic_level)
         WHERE p.id = v.id`,
        [
          matchedUpdates.map((u) => u.id),
          matchedUpdates.map((u) => u.compoundId),
          matchedUpdates.map((u) => u.room),
          matchedUpdates.map((u) => u.academicLevel),
        ]
      )
    }

    if (pendingNew.length > 0) {
      const insertedPeople = (
        await client.query<{ id: string }>(
          `INSERT INTO people (
             first_name, middle_name, last_name, phone_e164,
             compound_id, room, academic_level, lifecycle_stage,
             privacy_consent_at, registered_by_staff_id
           )
           SELECT v.first_name, v.middle_name, v.last_name, v.phone_e164,
                  v.compound_id, v.room, v.academic_level, $8::person_stage,
                  now(), $9::uuid
           FROM unnest($1::text[], $2::text[], $3::text[], $4::text[], $5::uuid[], $6::text[], $7::text[])
                AS v(first_name, middle_name, last_name, phone_e164, compound_id, room, academic_level)
           RETURNING id`,
          [
            pendingNew.map((n) => n.firstName),
            pendingNew.map((n) => n.middleName),
            pendingNew.map((n) => n.lastName),
            pendingNew.map((n) => n.entry.phone),
            pendingNew.map((n) => n.compoundId),
            pendingNew.map((n) => n.entry.room),
            pendingNew.map((n) => n.entry.academicLevel),
            targetStage,
            staffId,
          ]
        )
      ).rows

      const stageReason =
        data.sheetType === 'FIRST_TIMER'
          ? 'Added from Sunday first-timers sheet upload'
          : 'Added from Sunday attendance sheet upload'

      await client.query(
        `INSERT INTO person_stage_history (person_id, new_stage, changed_by_staff_id, reason)
         SELECT v.id, $2::person_stage, $3::uuid, $4
         FROM unnest($1::uuid[]) AS v(id)`,
        [insertedPeople.map((p) => p.id), targetStage, staffId, stageReason]
      )

      const deptPairs: Array<{ personId: string; departmentId: string }> = []
      insertedPeople.forEach((p, idx) => {
        const item = pendingNew[idx]
        if (item.entry.departmentId) {
          deptPairs.push({ personId: p.id, departmentId: item.entry.departmentId })
        }
        addedCount++
        entryRows.push({
          personId: p.id,
          rawName: item.entry.rawName,
          normalizedName: item.entry.normalizedName,
          phone: item.entry.phone,
          compoundName: item.entry.compoundName,
          room: item.entry.room,
          departmentName: item.entry.departmentName,
          academicLevel: item.entry.academicLevel,
          matchStatus: 'ADDED_NEW',
          warning: item.entry.warnings.join('; ') || null,
        })
      })

      if (deptPairs.length > 0) {
        await client.query(
          `INSERT INTO person_departments (person_id, department_id, assigned_by_staff_id)
           SELECT v.person_id, v.department_id, $3::uuid
           FROM unnest($1::uuid[], $2::uuid[]) AS v(person_id, department_id)`,
          [
            deptPairs.map((d) => d.personId),
            deptPairs.map((d) => d.departmentId),
            staffId,
          ]
        )
      }
    }

    if (entryRows.length > 0) {
      await client.query(
        `INSERT INTO sheet_upload_entries (
           upload_id, person_id, raw_name, normalized_name, phone_e164,
           compound_name, room, department_name, academic_level, match_status, warning
         )
         SELECT $1::uuid, v.person_id, v.raw_name, v.normalized_name, v.phone_e164,
                v.compound_name, v.room, v.department_name, v.academic_level, v.match_status, v.warning
         FROM unnest(
           $2::uuid[], $3::text[], $4::text[], $5::text[],
           $6::text[], $7::text[], $8::text[], $9::text[], $10::text[], $11::text[]
         ) AS v(person_id, raw_name, normalized_name, phone_e164,
                compound_name, room, department_name, academic_level, match_status, warning)`,
        [
          uploadRow.id,
          entryRows.map((r) => r.personId),
          entryRows.map((r) => r.rawName),
          entryRows.map((r) => r.normalizedName),
          entryRows.map((r) => r.phone),
          entryRows.map((r) => r.compoundName),
          entryRows.map((r) => r.room),
          entryRows.map((r) => r.departmentName),
          entryRows.map((r) => r.academicLevel),
          entryRows.map((r) => r.matchStatus),
          entryRows.map((r) => r.warning),
        ]
      )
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
      sheet_type: 'ATTENDANCE' | 'FIRST_TIMER'
      total_rows: number
      matched_count: number
      added_count: number
      skipped_count: number
      created_at: string
      uploaded_by_name: string | null
    }>(
      `SELECT u.id, to_char(u.service_date, 'YYYY-MM-DD') AS service_date, u.filename,
              u.sheet_type, u.total_rows, u.matched_count, u.added_count, u.skipped_count, u.created_at,
              s.full_name AS uploaded_by_name
       FROM sheet_uploads u
       LEFT JOIN staff_users s ON s.id = u.uploaded_by_staff_id
       ORDER BY u.service_date DESC, u.created_at DESC
       LIMIT 50`
    )
  ).rows

  const grouped = (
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
       ORDER BY count(DISTINCT u.service_date) DESC, max(coalesce(p.first_name || ' ' || p.last_name, e.raw_name)) ASC`,
      [ruleRow.window_days]
    )
  ).rows.map(({ phone_e164, ...r }) => ({
    ...r,
    phone: maskPhone(phone_e164),
  }))

  const regulars = grouped.filter((r) => r.appearances >= ruleRow.min_appearances)
  const oneTimers = grouped.filter((r) => r.appearances < ruleRow.min_appearances)

  const uniqueByServiceRes = await db.query<{
    service_date: string
    sheet_type: 'ATTENDANCE' | 'FIRST_TIMER'
    unique_people: number
  }>(
    `SELECT
       to_char(u.service_date, 'YYYY-MM-DD') AS service_date,
       u.sheet_type,
       count(DISTINCT coalesce(e.person_id::text, e.phone_e164, e.normalized_name))::int AS unique_people
     FROM sheet_upload_entries e
     JOIN sheet_uploads u ON u.id = e.upload_id
     WHERE e.match_status IN ('MATCHED_EXISTING', 'ADDED_NEW', 'SUGGESTED_NEW')
     GROUP BY u.service_date, u.sheet_type`
  )
  const uniqueMap = new Map(
    uniqueByServiceRes.rows.map((r) => [`${r.service_date}::${r.sheet_type}`, r.unique_people])
  )

  const serviceMap = new Map<
    string,
    {
      service_date: string
      sheet_type: 'ATTENDANCE' | 'FIRST_TIMER'
      filenames: string[]
      total_rows: number
      unique_people: number
      matched_count: number
      added_count: number
      skipped_count: number
    }
  >()
  for (const u of uploads) {
    const key = `${u.service_date}::${u.sheet_type}`
    const existing = serviceMap.get(key)
    if (existing) {
      existing.filenames.push(`${u.filename} (${u.total_rows})`)
      existing.total_rows += u.total_rows
      existing.matched_count += u.matched_count
      existing.added_count += u.added_count
      existing.skipped_count += u.skipped_count
    } else {
      serviceMap.set(key, {
        service_date: u.service_date,
        sheet_type: u.sheet_type,
        filenames: [`${u.filename} (${u.total_rows})`],
        total_rows: u.total_rows,
        unique_people: uniqueMap.get(key) ?? 0,
        matched_count: u.matched_count,
        added_count: u.added_count,
        skipped_count: u.skipped_count,
      })
    }
  }

  return {
    rule: ruleRow,
    uploads,
    serviceSummaries: [...serviceMap.values()],
    regulars,
    oneTimers,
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
