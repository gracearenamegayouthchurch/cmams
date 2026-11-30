import fs from 'node:fs'
import pg from 'pg'

const sql = fs.readFileSync('supabase/migrations/016_sheet_type.sql', 'utf8')
const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL })
await pool.query(sql)
console.log('Applied 016_sheet_type.sql successfully')
await pool.end()
