import { useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import * as XLSX from 'xlsx'
import { Download } from 'lucide-react'
import { api } from '@/lib/cmams-api'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'

type CatalogChoices = {
  departments: Array<{ id: string; name: string }>
  compounds: Array<{ id: string; name: string }>
}

type ExportPersonRow = {
  member_code: string
  first_name: string
  middle_name: string | null
  last_name: string
  phone: string
  email: string | null
  lifecycle_stage: string
  compound_name: string | null
  room: string | null
  academic_level: string | null
  department_name: string | null
  cell_name: string | null
  attendance_count: number
  attended_dates: string[]
}

const selectClass =
  'flex h-9 w-full rounded-md border border-input bg-background px-3 py-1 text-sm shadow-xs focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring'

export function ExportMembersDialog({
  open,
  onOpenChange,
  initialStage = '',
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  initialStage?: string
}) {
  const [stage, setStage] = useState(initialStage)
  const [attendance, setAttendance] = useState('all')
  const [missing, setMissing] = useState('all')
  const [departmentId, setDepartmentId] = useState('')
  const [compoundId, setCompoundId] = useState('')
  const [search, setSearch] = useState('')

  const catalogs = useQuery({
    queryKey: ['catalogs'],
    queryFn: () => api<CatalogChoices>('/api/v1/catalogs'),
    enabled: open,
  })

  const queryParams = new URLSearchParams()
  if (stage) queryParams.set('stage', stage)
  if (attendance !== 'all') queryParams.set('attendance', attendance)
  if (missing !== 'all') queryParams.set('missing', missing)
  if (departmentId) queryParams.set('departmentId', departmentId)
  if (compoundId) queryParams.set('compoundId', compoundId)
  if (search.trim()) queryParams.set('q', search.trim())

  const preview = useQuery({
    queryKey: ['export-people-preview', queryParams.toString()],
    queryFn: () =>
      api<{ people: ExportPersonRow[] }>(
        `/api/v1/sheets/export-people?${queryParams.toString()}`
      ),
    enabled: open,
  })

  const people = preview.data?.people ?? []

  function handleDownload() {
    if (people.length === 0) return
    const rows = people.map((p) => ({
      Code: p.member_code,
      'First Name': p.first_name,
      'Middle Name': p.middle_name ?? '',
      'Last Name': p.last_name,
      Phone: p.phone,
      Email: p.email ?? '',
      Stage: p.lifecycle_stage,
      Compound: p.compound_name ?? '',
      Room: p.room ?? '',
      Department: p.department_name ?? '',
      Cell: p.cell_name ?? '',
      Level: p.academic_level ?? '',
      'Services Attended': p.attendance_count,
      'Dates Attended': p.attended_dates.join(', '),
    }))
    const ws = XLSX.utils.json_to_sheet(rows)
    const wb = XLSX.utils.book_new()
    XLSX.utils.book_append_sheet(wb, ws, 'Members Export')
    const today = new Date().toISOString().slice(0, 10)
    XLSX.writeFile(wb, `GAMYC-Members-Export-${today}.xlsx`)
    onOpenChange(false)
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className='sm:max-w-lg'>
        <DialogHeader>
          <DialogTitle>Download Members Excel (.xlsx)</DialogTitle>
          <DialogDescription>
            Choose metrics or filters below to export matching people from the database.
          </DialogDescription>
        </DialogHeader>

        <div className='grid gap-3 py-2 sm:grid-cols-2'>
          <div className='space-y-1'>
            <Label htmlFor='exp-stage'>Lifecycle stage</Label>
            <select
              id='exp-stage'
              className={selectClass}
              value={stage}
              onChange={(e) => setStage(e.target.value)}
            >
              <option value=''>All stages</option>
              <option value='MEMBER'>Members</option>
              <option value='FIRST_TIMER'>First-timers</option>
              <option value='REGULAR_ATTENDEE'>Regular attendees</option>
              <option value='RETURNING_VISITOR'>Returning visitors</option>
            </select>
          </div>

          <div className='space-y-1'>
            <Label htmlFor='exp-att'>Attendance metric</Label>
            <select
              id='exp-att'
              className={selectClass}
              value={attendance}
              onChange={(e) => setAttendance(e.target.value)}
            >
              <option value='all'>All attendance levels</option>
              <option value='2plus'>Consistent (2+ services)</option>
              <option value='once'>Came once (1 service)</option>
              <option value='zero'>Never attended (0 services)</option>
            </select>
          </div>

          <div className='space-y-1'>
            <Label htmlFor='exp-missing'>Profile completeness</Label>
            <select
              id='exp-missing'
              className={selectClass}
              value={missing}
              onChange={(e) => setMissing(e.target.value)}
            >
              <option value='all'>All profiles</option>
              <option value='incomplete'>Incomplete (missing any info)</option>
              <option value='no_phone'>Missing phone</option>
              <option value='no_compound'>Missing hostel / compound</option>
              <option value='no_department'>Missing department</option>
            </select>
          </div>

          <div className='space-y-1'>
            <Label htmlFor='exp-dept'>Department</Label>
            <select
              id='exp-dept'
              className={selectClass}
              value={departmentId}
              onChange={(e) => setDepartmentId(e.target.value)}
            >
              <option value=''>All departments</option>
              {(catalogs.data?.departments ?? []).map((d) => (
                <option key={d.id} value={d.id}>
                  {d.name}
                </option>
              ))}
            </select>
          </div>

          <div className='space-y-1'>
            <Label htmlFor='exp-comp'>Hostel / Compound</Label>
            <select
              id='exp-comp'
              className={selectClass}
              value={compoundId}
              onChange={(e) => setCompoundId(e.target.value)}
            >
              <option value=''>All compounds</option>
              {(catalogs.data?.compounds ?? []).map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name}
                </option>
              ))}
            </select>
          </div>

          <div className='space-y-1'>
            <Label htmlFor='exp-q'>Name or code (optional)</Label>
            <Input
              id='exp-q'
              placeholder='e.g. Ada or CM-1001'
              value={search}
              onChange={(e) => setSearch(e.target.value)}
            />
          </div>
        </div>

        <DialogFooter className='flex-wrap items-center justify-between gap-2 sm:justify-between'>
          <span className='text-xs text-muted-foreground'>
            {preview.isPending
              ? 'Counting matching people…'
              : `${people.length} ${people.length === 1 ? 'person' : 'people'} matched`}
          </span>
          <div className='flex gap-2'>
            <Button
              type='button'
              variant='outline'
              onClick={() => onOpenChange(false)}
            >
              Cancel
            </Button>
            <Button
              type='button'
              disabled={preview.isPending || people.length === 0}
              onClick={handleDownload}
            >
              <Download className='size-4' />
              Download Excel ({people.length})
            </Button>
          </div>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
