import pg from 'pg'
const { Pool } = pg
const pool = new Pool({ connectionString: process.env.DATABASE_URL })

const fks = await pool.query(`
  SELECT tc.table_name, kcu.column_name
  FROM information_schema.table_constraints tc
  JOIN information_schema.key_column_usage kcu ON tc.constraint_name = kcu.constraint_name
  JOIN information_schema.constraint_column_usage ccu ON ccu.constraint_name = tc.constraint_name
  WHERE tc.constraint_type = 'FOREIGN KEY' AND ccu.table_name = 'services'
`)
console.log('FKs referencing services:', fks.rows)

const sat = await pool.query(`
  SELECT id, name, scheduled_start_at, status
  FROM services
  WHERE extract(dow from scheduled_start_at AT TIME ZONE 'Africa/Lagos')::int = 6
`)
console.log('Saturday services:', sat.rows)

const ft = await pool.query(`
  SELECT id, member_code, first_name, last_name, lifecycle_stage
  FROM people
  WHERE deleted_at IS NULL AND lifecycle_stage = 'FIRST_TIMER'
`)
console.log('Current FIRST_TIMER people:', ft.rows)

pool.end()
