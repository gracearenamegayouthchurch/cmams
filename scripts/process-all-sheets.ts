import path from 'node:path'
import XLSX from 'xlsx'
import pg from 'pg'
import {
  previewSheetUpload,
  commitSheetUpload,
  getSheetRetentionReport,
} from '../server/sheets.js'

const { Pool } = pg
const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
  ssl: { rejectUnauthorized: false },
  keepAlive: true,
})
pool.on('error', (err) => console.warn('Pool idle error:', err.message))

function parseWorkbookRows(filePath: string) {
  const wb = XLSX.readFile(filePath)
  const firstSheet = wb.SheetNames[0]
  if (!firstSheet) return []
  const ws = wb.Sheets[firstSheet]
  const matrix = XLSX.utils.sheet_to_json<string[]>(ws, {
    header: 1,
    raw: false,
    defval: '',
  })
  if (matrix.length === 0) return []

  const headerIndex = matrix.findIndex((row) =>
    row.some((cell) => String(cell).trim().toLowerCase() === 'name')
  )
  const hasHeader = headerIndex >= 0
  const headers = hasHeader
    ? matrix[headerIndex].map((h) => String(h).trim().toLowerCase())
    : []

  const col = (keywords: string[], fallback: number) => {
    const idx = headers.findIndex((h) => keywords.some((k) => h.includes(k)))
    return idx >= 0 ? idx : fallback
  }

  const nameIdx = col(['name'], 0)
  const phoneIdx = col(['phone'], 1)
  const compoundIdx = col(['hostel', 'compound'], 2)
  const roomIdx = col(['room'], 3)
  const deptIdx = col(['department', 'dept'], 4)
  const levelIdx = col(['level'], 5)

  const rows = []
  for (let i = hasHeader ? headerIndex + 1 : 0; i < matrix.length; i++) {
    const r = matrix[i]
    const name = String(r[nameIdx] ?? '').trim()
    if (!name) continue
    rows.push({
      rowNumber: i + 1,
      name,
      phone: String(r[phoneIdx] ?? '').trim(),
      compoundName: String(r[compoundIdx] ?? '').trim(),
      room: String(r[roomIdx] ?? '').trim(),
      departmentName: String(r[deptIdx] ?? '').trim(),
      academicLevel: String(r[levelIdx] ?? '').trim(),
    })
  }
  return rows
}

const staffRes = await pool.query<{ id: string; full_name: string }>(
  `SELECT id, full_name FROM staff_users WHERE role = 'ADMIN' AND is_active = true LIMIT 1`
)
const adminStaff = staffRes.rows[0]
if (!adminStaff) throw new Error('No active ADMIN staff found')
console.log('Using ADMIN staff:', adminStaff.full_name)

const sheetsToProcess = [
  { file: 'GAMYC 1st November.xlsx', serviceDate: '2026-11-01', sheetType: 'ATTENDANCE' as const },
  { file: 'GAMYC 15th November.xlsx', serviceDate: '2026-11-15', sheetType: 'ATTENDANCE' as const },
  { file: 'GAMYC-22-11-26.xlsx', serviceDate: '2026-11-22', sheetType: 'ATTENDANCE' as const },
  { file: 'GAMYC-22-11-26(1).xlsx', serviceDate: '2026-11-22', sheetType: 'ATTENDANCE' as const },
  { file: 'GAMYC-29-11.xlsx', serviceDate: '2026-11-29', sheetType: 'ATTENDANCE' as const },
  { file: 'GAMYC-29-11(2).xlsx', serviceDate: '2026-11-29', sheetType: 'ATTENDANCE' as const },
  { file: 'First-timers-29-11.xlsx', serviceDate: '2026-11-29', sheetType: 'FIRST_TIMER' as const },
]

for (const item of sheetsToProcess) {
  const existing = await pool.query(
    `SELECT id FROM sheet_uploads WHERE filename = $1 AND service_date = $2::date LIMIT 1`,
    [item.file, item.serviceDate]
  )
  if (existing.rows.length > 0) {
    console.log(`Skipping already uploaded: ${item.file} (${item.serviceDate})`)
    continue
  }

  const filePath = path.join('Sheets', item.file)
  const rows = parseWorkbookRows(filePath)
  for (let attempt = 1; attempt <= 3; attempt++) {
    try {
      const preview = await previewSheetUpload(pool, {
        serviceDate: item.serviceDate,
        filename: item.file,
        sheetType: item.sheetType,
        rows,
      })
      const addNewRowNumbers = preview.entries
        .filter((e) => e.status === 'SUGGESTED_NEW')
        .map((e) => e.rowNumber)

      const committed = await commitSheetUpload(
        pool,
        {
          serviceDate: preview.serviceDate,
          filename: preview.filename,
          sheetType: preview.sheetType,
          entries: preview.entries.map((e) => ({
            rowNumber: e.rowNumber,
            rawName: e.rawName,
            normalizedName: e.normalizedName,
            phone: e.phone,
            compoundName: e.compoundName,
            room: e.room,
            departmentId: e.departmentId,
            departmentName: e.departmentName,
            academicLevel: e.academicLevel,
            status: e.status,
            matchedPersonId: e.matchedPerson?.id ?? null,
            warnings: e.warnings,
          })),
          addNewRowNumbers,
        },
        adminStaff.id
      )
      console.log(
        `${item.file} (${item.serviceDate}, ${item.sheetType}): total=${rows.length}, matched=${committed.matchedCount}, added=${committed.addedCount}, skipped=${committed.skippedCount}`
      )
      break
    } catch (err) {
      if (attempt === 3) throw err
      console.warn(`Attempt ${attempt} failed for ${item.file}, retrying...`, (err as Error).message)
      await new Promise((r) => setTimeout(r, 1500))
    }
  }
}

const report = await getSheetRetentionReport(pool)
console.log('\n=== RETENTION SUMMARY ===')
console.log('Rule:', report.rule)
console.log('Consistent (2+ appearances):', report.regulars.length)
console.log('Came once (1 appearance):', report.oneTimers.length)
console.log('\nTop 15 Consistent Members:')
console.table(
  report.regulars.slice(0, 15).map((r) => ({
    name: r.display_name,
    code: r.member_code,
    appearances: r.appearances,
    dates: r.dates.join(', '),
  }))
)

await pool.end()
