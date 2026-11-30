import pg from 'pg'
const { Pool } = pg
const pool = new Pool({ connectionString: process.env.DATABASE_URL })

const client = await pool.connect()
try {
  await client.query('BEGIN')

  // 1. Delete attendance_records for Saturday services, then delete Saturday services
  const satIdsRes = await client.query(`
    SELECT id, name, to_char(scheduled_start_at AT TIME ZONE 'Africa/Lagos', 'YYYY-MM-DD HH24:MI') AS dt
    FROM services
    WHERE extract(dow from scheduled_start_at AT TIME ZONE 'Africa/Lagos')::int = 6
  `)
  const satIds = satIdsRes.rows.map((r) => r.id)
  if (satIds.length > 0) {
    const delAtt = await client.query(
      `DELETE FROM attendance_records WHERE service_id = ANY($1::uuid[])`,
      [satIds]
    )
    const delSvc = await client.query(
      `DELETE FROM services WHERE id = ANY($1::uuid[]) RETURNING id, name`,
      [satIds]
    )
    console.log(`Deleted ${delAtt.rowCount} attendance records from Saturday services.`)
    console.log(`Deleted ${delSvc.rowCount} Saturday services:`, satIdsRes.rows)
  } else {
    console.log('No Saturday services found.')
  }

  // 2. Convert all current FIRST_TIMER people to MEMBER
  const ftRes = await client.query(`
    UPDATE people
    SET lifecycle_stage = 'MEMBER', updated_at = now()
    WHERE deleted_at IS NULL AND lifecycle_stage = 'FIRST_TIMER'
    RETURNING id, member_code, first_name, last_name
  `)
  for (const p of ftRes.rows) {
    await client.query(
      `INSERT INTO person_stage_history (person_id, previous_stage, new_stage, reason)
       VALUES ($1, 'FIRST_TIMER', 'MEMBER', 'Converted existing first-timers to members')`,
      [p.id]
    )
  }
  console.log(`Converted ${ftRes.rowCount} FIRST_TIMER people to MEMBER:`, ftRes.rows.map((r) => `${r.member_code} ${r.first_name} ${r.last_name}`))

  await client.query('COMMIT')
} catch (err) {
  await client.query('ROLLBACK')
  throw err
} finally {
  client.release()
  await pool.end()
}
