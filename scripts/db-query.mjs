import pg from 'pg'
const { Pool } = pg
const pool = new Pool({ connectionString: process.env.DATABASE_URL })

// Services
const svcs = await pool.query(`
  SELECT s.id, s.name, s.category, s.status, s.scheduled_start_at,
         extract(dow from s.scheduled_start_at AT TIME ZONE 'Africa/Lagos')::int as dow,
         to_char(s.scheduled_start_at AT TIME ZONE 'Africa/Lagos','Dy YYYY-MM-DD HH24:MI') as pretty,
         (SELECT count(*)::int FROM attendance_records a WHERE a.service_id = s.id) as attendance_count
  FROM services s
  ORDER BY s.scheduled_start_at DESC
  LIMIT 50
`)
console.log('=== SERVICES ===')
console.table(svcs.rows.map(r => ({ date: r.pretty, status: r.status, dow: r.dow, att: r.attendance_count, name: r.name?.slice(0,30), id: r.id })))

// People by stage
const stages = await pool.query(`SELECT lifecycle_stage, count(*)::int as cnt FROM people WHERE deleted_at IS NULL GROUP BY lifecycle_stage ORDER BY cnt DESC`)
console.log('\n=== PEOPLE BY STAGE ===')
console.table(stages.rows)

// Sheet uploads already done
const uploads = await pool.query(`SELECT filename, service_date, total_rows, matched_count, added_count, skipped_count FROM sheet_uploads ORDER BY service_date`)
console.log('\n=== EXISTING SHEET UPLOADS ===')
console.table(uploads.rows)

pool.end()
