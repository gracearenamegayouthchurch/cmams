import { createHash } from 'node:crypto'
import { expect, it } from 'vitest'
import { credentialLookup, validateManualReason, manualCheckin, scanCard } from './checkins.js'

it('hashes an opaque QR token and never uses embedded identity data', () => {
  const raw = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ'.slice(0, 22)
  expect(credentialLookup(`cma://v1/${raw}`)).toEqual({ method: 'QR_SCAN', tokenHash: createHash('sha256').update(raw).digest('hex'), shortCode: null })
  expect(() => credentialLookup('https://external.example/qr')).toThrow('Invalid card format')
})

it('normalizes confusing shortcode characters', () => {
  expect(credentialLookup('o1l-m7x')).toEqual({ method: 'SHORTCODE_ENTRY', tokenHash: null, shortCode: '011-M7X' })
})

it('requires a logged reason for a manual check-in', () => {
  expect(() => validateManualReason('  ')).toThrow()
  expect(validateManualReason('Card lost')).toBe('Card lost')
})

it('does not disguise a reused event ID for a different person as a service outage', async () => {
  const statements: string[] = []
  const client = {
    query: async (sql: string) => {
      statements.push(sql)
      if (sql.includes('INSERT INTO attendance_records')) throw Object.assign(new Error('duplicate idempotency key'), { code: '23505', constraint: 'attendance_records_idempotency_key_key' })
      return { rows: [] }
    }, release: () => {},
  }
  await expect(manualCheckin({ connect: async () => client } as never, 'service', 'person', 'event', 'Card lost', 'staff'))
    .rejects.toThrow('Idempotency key already used')
  expect(statements).toContain('ROLLBACK')
})

it('records VISITOR_DESK_REGISTRATION when checking in a newly registered guest from the desk', async () => {
  const calls: { sql: string; values?: unknown[] }[] = []
  const client = {
    query: async (sql: string, values?: unknown[]) => {
      calls.push({ sql, values })
      if (sql.includes('INSERT INTO attendance_records'))
        return { rows: [{ id: 'att-1', checked_in_at: '2026-11-01T08:00:00Z' }] }
      return { rows: [] }
    },
    release: () => {},
  }
  const result = await manualCheckin(
    { connect: async () => client } as never,
    'service',
    'person',
    'event',
    'Registered at desk',
    'staff',
    'VISITOR_DESK_REGISTRATION'
  )
  expect(result).toMatchObject({ outcome: 'CHECKED_IN' })
  const insert = calls.find((c) => c.sql.includes('INSERT INTO attendance_records'))
  expect(insert?.values?.[5]).toBe('VISITOR_DESK_REGISTRATION')
})

it('returns active owner recovery details when a revoked card is scanned', async () => {
  const queries: string[] = []
  const db = {
    query: async (sql: string) => {
      queries.push(sql)
      if (sql.includes('rpc_process_card_checkin')) {
        return { rows: [{ outcome: { outcome: 'CARD_REVOKED' } }] }
      }
      return {
        rows: [
          {
            id: 'person-1',
            member_code: 'CM-1012',
            full_name: 'Ada Okafor',
            active_short_code: '7P2-N4M',
            already_checked_in: false,
          },
        ],
      }
    },
  }
  const result = await scanCard(
    db as never,
    'service-1',
    '9K4-M7X',
    'event-1',
    'staff-1'
  )
  expect(result).toEqual({
    outcome: 'CARD_REVOKED',
    person: {
      id: 'person-1',
      member_code: 'CM-1012',
      full_name: 'Ada Okafor',
    },
    active_short_code: '7P2-N4M',
    already_checked_in: false,
  })
  expect(queries[1]).toContain("NOT IN ('ARCHIVED', 'INACTIVE')")
})

it('does not attach person recovery info on CARD_REVOKED when the owner is inactive or deleted', async () => {
  const db = {
    query: async (sql: string) =>
      sql.includes('rpc_process_card_checkin')
        ? { rows: [{ outcome: { outcome: 'CARD_REVOKED' } }] }
        : { rows: [] },
  }
  const result = await scanCard(
    db as never,
    'service-1',
    '9K4-M7X',
    'event-1',
    'staff-1'
  )
  expect(result).toEqual({ outcome: 'CARD_REVOKED' })
})
