import { expect, it } from 'vitest'
import { normalizeAcademicLevel, previewSheetUpload } from './sheets.js'

it('normalizes common academic level formats and returns null for unknown values', () => {
  expect(normalizeAcademicLevel('100')).toBe('100 Level')
  expect(normalizeAcademicLevel('300l')).toBe('300 Level')
  expect(normalizeAcademicLevel('400 level')).toBe('400 Level')
  expect(normalizeAcademicLevel('pg')).toBe('Postgraduate')
  expect(normalizeAcademicLevel('Unknown Level')).toBeNull()
})

it('skips rows with missing phone, matches existing by phone, and flags unrecognised departments/levels', async () => {
  const db = {
    query: async (sql: string, args?: unknown[]) => {
      if (sql.includes('FROM departments')) {
        return { rows: [{ id: 'dept-1', name: 'Choir' }] }
      }
      if (sql.includes('WHERE phone_e164 = $1')) {
        if (args?.[0] === '+2347071277366') {
          return {
            rows: [
              {
                id: 'person-1',
                member_code: 'CM-1001',
                full_name: 'Praise Adeyi',
                lifecycle_stage: 'MEMBER',
              },
            ],
          }
        }
        return { rows: [] }
      }
      if (sql.includes('WHERE full_name_normalized = $1')) {
        return { rows: [] }
      }
      return { rows: [] }
    },
    connect: async () => {
      throw new Error('not used in preview')
    },
  }

  const preview = await previewSheetUpload(db as never, {
    serviceDate: '2026-11-22',
    filename: 'nov22.xlsx',
    rows: [
      {
        rowNumber: 2,
        name: 'Praise Adeyi',
        phone: '07071277366',
        departmentName: 'choir',
        academicLevel: '200',
      },
      {
        rowNumber: 3,
        name: 'Daman Paul',
        phone: '09114919286',
        departmentName: 'NonExistentDept',
        academicLevel: '999',
      },
      {
        rowNumber: 4,
        name: 'Sandra Simon',
        phone: '',
      },
    ],
  })

  expect(preview.summary).toEqual({
    total: 3,
    matched: 1,
    suggestedNew: 1,
    skipped: 1,
  })
  expect(preview.entries[0].status).toBe('MATCHED_EXISTING')
  expect(preview.entries[0].departmentId).toBe('dept-1')
  expect(preview.entries[0].academicLevel).toBe('200 Level')

  expect(preview.entries[1].status).toBe('SUGGESTED_NEW')
  expect(preview.entries[1].departmentId).toBeNull()
  expect(preview.entries[1].academicLevel).toBeNull()
  expect(preview.entries[1].warnings).toHaveLength(2)

  expect(preview.entries[2].status).toBe('SKIPPED_NO_PHONE')
  expect(preview.entries[2].warnings[0]).toContain('Missing phone number')
})
