import { useState, type ChangeEvent, type FormEvent } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import * as XLSX from 'xlsx'
import {
  AlertTriangle,
  CheckCircle2,
  Download,
  FileSpreadsheet,
  Settings2,
  Upload,
  Users,
} from 'lucide-react'
import { api, getSession } from '@/lib/cmams-api'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from '@/components/ui/card'
import { Checkbox } from '@/components/ui/checkbox'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table'
import { ChurchPage } from './pages'
import { ExportMembersDialog } from './export-members-dialog'
import { QueryState } from './query-state'

type ParsedRow = {
  rowNumber: number
  name: string
  phone: string
  compoundName: string
  room: string
  departmentName: string
  academicLevel: string
}

type PreviewEntry = {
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

type SheetType = 'ATTENDANCE' | 'FIRST_TIMER'

type PreviewResponse = {
  serviceDate: string
  filename: string
  sheetType: SheetType
  summary: {
    total: number
    matched: number
    suggestedNew: number
    skipped: number
  }
  entries: PreviewEntry[]
}

type RetentionPerson = {
  person_id: string | null
  member_code: string | null
  display_name: string
  phone: string | null
  lifecycle_stage: string | null
  appearances: number
  dates: string[]
}

type ServiceSummary = {
  service_date: string
  sheet_type: SheetType
  filenames: string[]
  total_rows: number
  unique_people: number
  matched_count: number
  added_count: number
  skipped_count: number
}

type RetentionReport = {
  rule: { min_appearances: number; window_days: number | null }
  uploads: Array<{
    id: string
    service_date: string
    filename: string
    sheet_type: SheetType
    total_rows: number
    matched_count: number
    added_count: number
    skipped_count: number
    created_at: string
    uploaded_by_name: string | null
  }>
  serviceSummaries?: ServiceSummary[]
  regulars: RetentionPerson[]
  oneTimers: RetentionPerson[]
}

function defaultSundayDate(): string {
  const now = new Date()
  const day = now.getDay()
  const diff = day === 0 ? 0 : day
  const sunday = new Date(now)
  sunday.setDate(now.getDate() - diff)
  return sunday.toISOString().slice(0, 10)
}

function parseWorkbookRows(buffer: ArrayBuffer): ParsedRow[] {
  const wb = XLSX.read(buffer, { type: 'array' })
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

  const rows: ParsedRow[] = []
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

export function SheetUploadsPage() {
  const queryClient = useQueryClient()
  const session = useQuery({ queryKey: ['session'], queryFn: getSession })
  const role = session.data?.staff?.role
  const isAdmin = role === 'ADMIN'
  const canUpload =
    role === 'ADMIN' ||
    role === 'SERVICE_SUPERVISOR' ||
    role === 'REGISTRATION_DESK'

  const report = useQuery({
    queryKey: ['sheet-retention'],
    queryFn: () => api<RetentionReport>('/api/v1/sheets/retention'),
  })

  const [serviceDate, setServiceDate] = useState(defaultSundayDate)
  const [sheetType, setSheetType] = useState<SheetType>('ATTENDANCE')
  const [filename, setFilename] = useState('')
  const [parsedRows, setParsedRows] = useState<ParsedRow[]>([])
  const [preview, setPreview] = useState<PreviewResponse | null>(null)
  const [selectedNewRows, setSelectedNewRows] = useState<Set<number>>(new Set())

  const [minAppearancesDraft, setMinAppearances] = useState<string | undefined>(undefined)
  const [windowDaysDraft, setWindowDays] = useState<string | undefined>(undefined)

  const [busy, setBusy] = useState(false)
  const [exportOpen, setExportOpen] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')

  const minAppearances =
    minAppearancesDraft ?? String(report.data?.rule.min_appearances ?? 2)
  const windowDays =
    windowDaysDraft ??
    (report.data?.rule.window_days ? String(report.data.rule.window_days) : '')

  async function handleFileChange(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0]
    setError('')
    setNotice('')
    setPreview(null)
    if (!file) {
      setFilename('')
      setParsedRows([])
      return
    }
    try {
      const buffer = await file.arrayBuffer()
      const rows = parseWorkbookRows(buffer)
      if (!rows.length) {
        setError('No member rows found in that file. Check the sheet columns.')
        return
      }
      setFilename(file.name)
      setParsedRows(rows)
    } catch {
      setError('Could not read that spreadsheet. Upload an .xlsx or .csv file.')
    }
  }

  async function runPreview(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!parsedRows.length) {
      setError('Choose an Excel or CSV file first.')
      return
    }
    setBusy(true)
    setError('')
    setNotice('')
    try {
      const res = await api<PreviewResponse>('/api/v1/sheets/preview', {
        method: 'POST',
        body: JSON.stringify({
          serviceDate,
          filename: filename || 'sheet.xlsx',
          sheetType,
          rows: parsedRows,
        }),
      })
      setPreview(res)
      setSelectedNewRows(
        new Set(
          res.entries
            .filter((e) => e.status === 'SUGGESTED_NEW')
            .map((e) => e.rowNumber)
        )
      )
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Preview failed')
    } finally {
      setBusy(false)
    }
  }

  async function confirmUpload() {
    if (!preview) return
    setBusy(true)
    setError('')
    setNotice('')
    try {
      const res = await api<{
        uploadId: string
        matchedCount: number
        addedCount: number
        skippedCount: number
      }>('/api/v1/sheets/commit', {
        method: 'POST',
        body: JSON.stringify({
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
          addNewRowNumbers: [...selectedNewRows],
        }),
      })
      setNotice(
        `Saved ${preview.serviceDate} ${preview.sheetType === 'FIRST_TIMER' ? 'first-timers ' : ''}sheet: ${res.matchedCount} matched existing, ${res.addedCount} added as ${preview.sheetType === 'FIRST_TIMER' ? 'first-timers' : 'members'}, ${res.skippedCount} skipped.`
      )
      setPreview(null)
      setParsedRows([])
      setFilename('')
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ['sheet-retention'] }),
        queryClient.invalidateQueries({ queryKey: ['people'] }),
      ])
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Could not save upload')
    } finally {
      setBusy(false)
    }
  }

  async function saveRule(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    setBusy(true)
    setError('')
    setNotice('')
    try {
      await api('/api/v1/sheets/rules', {
        method: 'PUT',
        body: JSON.stringify({
          minAppearances: Number(minAppearances) || 2,
          windowDays: windowDays.trim() ? Number(windowDays) : null,
        }),
      })
      setNotice('Retention rule updated.')
      setMinAppearances(undefined)
      setWindowDays(undefined)
      await queryClient.invalidateQueries({ queryKey: ['sheet-retention'] })
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Could not save rule')
    } finally {
      setBusy(false)
    }
  }

  function toggleRow(rowNumber: number) {
    setSelectedNewRows((prev) => {
      const next = new Set(prev)
      if (next.has(rowNumber)) next.delete(rowNumber)
      else next.add(rowNumber)
      return next
    })
  }

  function downloadWorkbook(
    sheetName: string,
    fileName: string,
    rows: Array<Record<string, string | number | null | undefined>>
  ) {
    const ws = XLSX.utils.json_to_sheet(rows)
    const wb = XLSX.utils.book_new()
    XLSX.utils.book_append_sheet(wb, ws, sheetName.slice(0, 31))
    XLSX.writeFile(wb, fileName)
  }

  function downloadTemplate() {
    downloadWorkbook('Attendance Template', 'GAMYC-Sheet-Template.xlsx', [
      {
        Name: 'Grace Example',
        'Phone Number': '08012345678',
        'Hostel/Compound Name': 'Hostel A',
        'Room Number': '12',
        Department: 'Choir',
        Level: '200',
      },
    ])
  }

  async function exportPeopleExcel(stage?: 'FIRST_TIMER') {
    setBusy(true)
    setError('')
    try {
      const qs = stage ? `?stage=${stage}` : ''
      const res = await api<{
        people: Array<{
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
        }>
      }>(`/api/v1/sheets/export-people${qs}`)
      const today = new Date().toISOString().slice(0, 10)
      downloadWorkbook(
        stage === 'FIRST_TIMER' ? 'First Timers' : 'All Members',
        stage === 'FIRST_TIMER'
          ? `GAMYC-First-Timers-${today}.xlsx`
          : `GAMYC-Members-${today}.xlsx`,
        res.people.map((p) => ({
          Code: p.member_code,
          Name: [p.first_name, p.middle_name, p.last_name].filter(Boolean).join(' '),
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
      )
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Export failed')
    } finally {
      setBusy(false)
    }
  }

  return (
    <ChurchPage
      title='Sheet Uploads & Retention'
      description='Upload Sunday attendance or first-timers Excel sheets, see who attends consistently, and download Excel reports.'
    >
      <div className='space-y-6'>
        {error && (
          <p
            role='alert'
            className='rounded-lg border border-destructive/30 bg-destructive/5 p-3 text-sm text-destructive'
          >
            {error}
          </p>
        )}
        {notice && (
          <p
            role='status'
            className='flex items-center gap-2 rounded-lg border border-emerald-500/30 bg-emerald-500/5 p-3 text-sm text-emerald-700 dark:text-emerald-300'
          >
            <CheckCircle2 className='size-4 shrink-0' />
            <span>{notice}</span>
          </p>
        )}

        {canUpload && (
          <div className='grid gap-5 lg:grid-cols-3'>
            <Card className={isAdmin ? 'lg:col-span-2' : 'lg:col-span-3'}>
              <CardHeader>
                <div className='flex flex-wrap items-start justify-between gap-2'>
                  <div>
                    <CardTitle className='flex items-center gap-2'>
                      <Upload className='size-4' />
                      Upload Sunday sheet
                    </CardTitle>
                    <CardDescription className='mt-1'>
                      Follow these 3 quick steps to record a paper attendance or first-timers sheet.
                    </CardDescription>
                  </div>
                  <Button
                    type='button'
                    variant='outline'
                    size='sm'
                    onClick={downloadTemplate}
                  >
                    <Download className='size-3.5' />
                    Blank template (.xlsx)
                  </Button>
                </div>
              </CardHeader>
              <CardContent>
                <form onSubmit={(e) => void runPreview(e)} className='space-y-4'>
                  <div className='space-y-1.5 rounded-lg border bg-muted/30 p-3'>
                    <Label className='text-xs font-semibold uppercase tracking-wide text-muted-foreground'>
                      Step 1 — What kind of sheet are you uploading?
                    </Label>
                    <div className='flex flex-wrap gap-2 pt-1'>
                      <Button
                        type='button'
                        size='sm'
                        variant={sheetType === 'ATTENDANCE' ? 'default' : 'outline'}
                        onClick={() => setSheetType('ATTENDANCE')}
                      >
                        Sunday attendance (Members)
                      </Button>
                      <Button
                        type='button'
                        size='sm'
                        variant={sheetType === 'FIRST_TIMER' ? 'default' : 'outline'}
                        onClick={() => setSheetType('FIRST_TIMER')}
                      >
                        First-timers sheet (New visitors)
                      </Button>
                    </div>
                    <p className='text-xs text-muted-foreground'>
                      {sheetType === 'FIRST_TIMER'
                        ? 'New people from this sheet will be saved as First-Timers so pastors can welcome and follow them up.'
                        : 'New people from this sheet will be saved as Members. Anyone already in the database will be matched automatically.'}
                    </p>
                  </div>

                  <div className='space-y-2 rounded-lg border bg-muted/30 p-3'>
                    <Label className='text-xs font-semibold uppercase tracking-wide text-muted-foreground'>
                      Step 2 — Pick the Sunday date and select the Excel / CSV file
                    </Label>
                    <div className='grid gap-3 sm:grid-cols-2'>
                      <div className='space-y-1'>
                        <Label htmlFor='sheet-date'>Service date</Label>
                        <Input
                          id='sheet-date'
                          type='date'
                          required
                          value={serviceDate}
                          onChange={(e) => setServiceDate(e.target.value)}
                        />
                      </div>
                      <div className='space-y-1'>
                        <Label htmlFor='sheet-file'>Excel / CSV file</Label>
                        <Input
                          id='sheet-file'
                          type='file'
                          accept='.xlsx,.xls,.csv'
                          onChange={(e) => void handleFileChange(e)}
                        />
                      </div>
                    </div>
                    <p className='text-xs text-muted-foreground'>
                      Columns: <strong>Name</strong> and <strong>Phone Number</strong> (required). Optional: Hostel/Compound, Room, Department, Level.
                    </p>
                  </div>

                  {parsedRows.length > 0 && (
                    <p className='text-xs text-muted-foreground'>
                      Loaded <strong>{parsedRows.length}</strong> rows from{' '}
                      <span className='font-mono'>{filename}</span>.
                    </p>
                  )}

                  <div className='flex flex-wrap items-center gap-3'>
                    <Button type='submit' disabled={busy || parsedRows.length === 0}>
                      {busy ? 'Checking…' : 'Step 3: Preview & match'}
                    </Button>
                    <span className='text-xs text-muted-foreground'>
                      You will review all matches before anything is saved.
                    </span>
                  </div>
                </form>
              </CardContent>
            </Card>

            {isAdmin && (
              <Card>
                <CardHeader>
                  <CardTitle className='flex items-center gap-2'>
                    <Settings2 className='size-4' />
                    Retention rule
                  </CardTitle>
                  <CardDescription>
                    Configure how many uploaded sheets qualify someone as a regular.
                  </CardDescription>
                </CardHeader>
                <CardContent>
                  <form onSubmit={(e) => void saveRule(e)} className='space-y-3'>
                    <div className='space-y-1'>
                      <Label htmlFor='rule-min'>Minimum appearances</Label>
                      <Input
                        id='rule-min'
                        type='number'
                        min={1}
                        max={52}
                        required
                        value={minAppearances}
                        onChange={(e) => setMinAppearances(e.target.value)}
                      />
                    </div>
                    <div className='space-y-1'>
                      <Label htmlFor='rule-days'>Within last N days (optional)</Label>
                      <Input
                        id='rule-days'
                        type='number'
                        min={1}
                        max={365}
                        placeholder='All uploaded sheets'
                        value={windowDays}
                        onChange={(e) => setWindowDays(e.target.value)}
                      />
                    </div>
                    <Button type='submit' variant='outline' disabled={busy}>
                      Save rule
                    </Button>
                  </form>
                </CardContent>
              </Card>
            )}
          </div>
        )}

        {preview && (
          <Card className='border-sky-500/40'>
            <CardHeader>
              <CardTitle className='flex flex-wrap items-center gap-2'>
                <span>
                  Preview for {preview.serviceDate} ({preview.filename})
                </span>
                <Badge variant={preview.sheetType === 'FIRST_TIMER' ? 'default' : 'secondary'}>
                  {preview.sheetType === 'FIRST_TIMER' ? 'First-timers' : 'Attendance'}
                </Badge>
              </CardTitle>
              <CardDescription>
                {preview.summary.matched} already in database ·{' '}
                {preview.summary.suggestedNew} suggested new members ·{' '}
                {preview.summary.skipped} skipped (missing/invalid phone)
              </CardDescription>
            </CardHeader>
            <CardContent className='space-y-4'>
              <div className='max-h-96 overflow-auto rounded-lg border'>
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead className='w-12'>Add</TableHead>
                      <TableHead>Name</TableHead>
                      <TableHead>Phone</TableHead>
                      <TableHead>Status</TableHead>
                      <TableHead>Notes / Warnings</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {preview.entries.map((entry) => (
                      <TableRow key={entry.rowNumber}>
                        <TableCell>
                          {entry.status === 'SUGGESTED_NEW' ? (
                            <Checkbox
                              checked={selectedNewRows.has(entry.rowNumber)}
                              onCheckedChange={() => toggleRow(entry.rowNumber)}
                              aria-label={`Add ${entry.rawName}`}
                            />
                          ) : null}
                        </TableCell>
                        <TableCell className='font-medium'>
                          {entry.rawName}
                        </TableCell>
                        <TableCell className='font-mono text-xs'>
                          {entry.maskedPhone ?? '—'}
                        </TableCell>
                        <TableCell>
                          {entry.status === 'MATCHED_EXISTING' && (
                            <Badge variant='secondary'>
                              Matched {entry.matchedPerson?.member_code}
                            </Badge>
                          )}
                          {entry.status === 'SUGGESTED_NEW' && (
                            <Badge className='bg-sky-600 text-white'>
                              New member
                            </Badge>
                          )}
                          {entry.status === 'SKIPPED_NO_PHONE' && (
                            <Badge variant='outline' className='text-amber-600'>
                              Skipped
                            </Badge>
                          )}
                        </TableCell>
                        <TableCell className='text-xs text-muted-foreground'>
                          {entry.warnings.length > 0 ? (
                            <span className='inline-flex items-center gap-1 text-amber-700 dark:text-amber-400'>
                              <AlertTriangle className='size-3.5 shrink-0' />
                              {entry.warnings.join(' · ')}
                            </span>
                          ) : (
                            [entry.compoundName, entry.departmentName, entry.academicLevel]
                              .filter(Boolean)
                              .join(' · ') || '—'
                          )}
                        </TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </div>
              <div className='flex flex-wrap gap-2'>
                <Button
                  type='button'
                  disabled={busy}
                  onClick={() => void confirmUpload()}
                >
                  Confirm & save sheet ({selectedNewRows.size} new{' '}
                  {preview.sheetType === 'FIRST_TIMER' ? 'first-timers' : 'members'})
                </Button>
                <Button
                  type='button'
                  variant='outline'
                  disabled={busy}
                  onClick={() => setPreview(null)}
                >
                  Cancel
                </Button>
              </div>
            </CardContent>
          </Card>
        )}

        <Card>
          <CardHeader>
            <CardTitle className='flex items-center gap-2'>
              <Download className='size-4' />
              Download Excel Reports (.xlsx)
            </CardTitle>
            <CardDescription>
              Export church data as Excel spreadsheets for follow-up, pastoral review, or printing.
            </CardDescription>
          </CardHeader>
          <CardContent className='flex flex-wrap gap-2'>
            <Button
              type='button'
              variant='outline'
              size='sm'
              disabled={busy || !report.data?.regulars.length}
              onClick={() =>
                report.data &&
                downloadWorkbook(
                  'Consistent Members',
                  `GAMYC-Consistent-Members-${new Date().toISOString().slice(0, 10)}.xlsx`,
                  report.data.regulars.map((r) => ({
                    Name: r.display_name,
                    Code: r.member_code ?? '',
                    Phone: r.phone ?? '',
                    Stage: r.lifecycle_stage ?? '',
                    'Services Attended': r.appearances,
                    'Dates Attended': r.dates.join(', '),
                  }))
                )
              }
            >
              <Download className='size-3.5' />
              Consistent members ({report.data?.regulars.length ?? 0})
            </Button>
            <Button
              type='button'
              variant='outline'
              size='sm'
              disabled={busy || !report.data?.oneTimers.length}
              onClick={() =>
                report.data &&
                downloadWorkbook(
                  'Came Once',
                  `GAMYC-Came-Once-${new Date().toISOString().slice(0, 10)}.xlsx`,
                  report.data.oneTimers.map((r) => ({
                    Name: r.display_name,
                    Code: r.member_code ?? '',
                    Phone: r.phone ?? '',
                    Stage: r.lifecycle_stage ?? '',
                    'Services Attended': r.appearances,
                    'Date Attended': r.dates.join(', '),
                  }))
                )
              }
            >
              <Download className='size-3.5' />
              Came once ({report.data?.oneTimers.length ?? 0})
            </Button>
            <Button
              type='button'
              variant='outline'
              size='sm'
              disabled={busy}
              onClick={() => void exportPeopleExcel()}
            >
              <Download className='size-3.5' />
              All members directory
            </Button>
            <Button
              type='button'
              variant='outline'
              size='sm'
              disabled={busy}
              onClick={() => void exportPeopleExcel('FIRST_TIMER')}
            >
              <Download className='size-3.5' />
              First-timers list
            </Button>
            <Button
              type='button'
              variant='outline'
              size='sm'
              disabled={busy || !report.data?.uploads.length}
              onClick={() => {
                if (!report.data) return
                const rows = report.data.serviceSummaries?.length
                  ? report.data.serviceSummaries.map((s) => ({
                      'Service Date': s.service_date,
                      Type: s.sheet_type === 'FIRST_TIMER' ? 'First-timers' : 'Attendance',
                      'Unique People': s.unique_people,
                      'Total Rows': s.total_rows,
                      Added: s.added_count,
                      Skipped: s.skipped_count,
                      'Uploaded Parts': s.filenames.join('; '),
                    }))
                  : report.data.uploads.map((u) => ({
                      'Service Date': u.service_date,
                      Type: u.sheet_type === 'FIRST_TIMER' ? 'First-timers' : 'Attendance',
                      Filename: u.filename,
                      'Total Rows': u.total_rows,
                      Matched: u.matched_count,
                      Added: u.added_count,
                      Skipped: u.skipped_count,
                      'Uploaded By': u.uploaded_by_name ?? '',
                    }))
                downloadWorkbook(
                  'Service Summary',
                  `GAMYC-Service-Summary-${new Date().toISOString().slice(0, 10)}.xlsx`,
                  rows
                )
              }}
            >
              <Download className='size-3.5' />
              Upload summary
            </Button>
            <Button
              type='button'
              variant='default'
              size='sm'
              disabled={busy}
              onClick={() => setExportOpen(true)}
            >
              <Download className='size-3.5' />
              Filtered member export
            </Button>
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle className='flex items-center gap-2'>
              <Users className='size-4' />
              Consistent members ({report.data?.regulars.length ?? 0})
            </CardTitle>
            <CardDescription>
              People appearing on at least{' '}
              <strong>{report.data?.rule.min_appearances ?? 2}</strong> distinct
              uploaded sheet dates
              {report.data?.rule.window_days
                ? ` in the last ${report.data.rule.window_days} days`
                : ''}
              .
            </CardDescription>
          </CardHeader>
          <CardContent>
            <QueryState
              loading={report.isPending}
              error={report.error}
              empty={!!report.data && report.data.regulars.length === 0}
              emptyTitle='No regulars found yet'
              emptyDescription='Upload sheets for multiple Sundays (e.g. Nov 1, Nov 15, Nov 22) to see repeat attendees.'
              onRetry={() => void report.refetch()}
            />
            {report.data && report.data.regulars.length > 0 && (
              <div className='rounded-lg border'>
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>Name</TableHead>
                      <TableHead>Code</TableHead>
                      <TableHead>Phone</TableHead>
                      <TableHead>Sheets attended</TableHead>
                      <TableHead>Dates</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {report.data.regulars.map((item, idx) => (
                      <TableRow key={item.person_id ?? `${item.display_name}-${idx}`}>
                        <TableCell className='font-medium'>
                          {item.display_name}
                        </TableCell>
                        <TableCell className='font-mono text-xs'>
                          {item.member_code ?? 'Unadded'}
                        </TableCell>
                        <TableCell className='font-mono text-xs'>
                          {item.phone ?? '—'}
                        </TableCell>
                        <TableCell className='tabular-nums'>
                          <Badge variant='secondary'>{item.appearances}</Badge>
                        </TableCell>
                        <TableCell className='text-xs text-muted-foreground'>
                          {item.dates.join(', ')}
                        </TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </div>
            )}
          </CardContent>
        </Card>

        {report.data && report.data.oneTimers.length > 0 && (
          <Card>
            <CardHeader>
              <CardTitle className='flex items-center gap-2'>
                <Users className='size-4' />
                Came once ({report.data.oneTimers.length})
              </CardTitle>
              <CardDescription>
                People who appeared on fewer than{' '}
                <strong>{report.data.rule.min_appearances}</strong> uploaded
                sheet dates (follow-up candidates).
              </CardDescription>
            </CardHeader>
            <CardContent>
              <div className='max-h-96 overflow-auto rounded-lg border'>
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>Name</TableHead>
                      <TableHead>Code</TableHead>
                      <TableHead>Phone</TableHead>
                      <TableHead>Sheets attended</TableHead>
                      <TableHead>Dates</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {report.data.oneTimers.map((item, idx) => (
                      <TableRow key={item.person_id ?? `${item.display_name}-once-${idx}`}>
                        <TableCell className='font-medium'>
                          {item.display_name}
                        </TableCell>
                        <TableCell className='font-mono text-xs'>
                          {item.member_code ?? 'Unadded'}
                        </TableCell>
                        <TableCell className='font-mono text-xs'>
                          {item.phone ?? '—'}
                        </TableCell>
                        <TableCell className='tabular-nums'>
                          <Badge variant='outline'>{item.appearances}</Badge>
                        </TableCell>
                        <TableCell className='text-xs text-muted-foreground'>
                          {item.dates.join(', ')}
                        </TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </div>
            </CardContent>
          </Card>
        )}

        {report.data && (report.data.serviceSummaries?.length ?? 0) > 0 && (
          <Card>
            <CardHeader>
              <CardTitle className='flex items-center gap-2'>
                <FileSpreadsheet className='size-4' />
                Uploaded sheets by service
              </CardTitle>
              <CardDescription>
                Sheets uploaded with the same service date and type are combined as parts of one service.
              </CardDescription>
            </CardHeader>
            <CardContent>
              <div className='rounded-lg border'>
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>Service date</TableHead>
                      <TableHead>Type</TableHead>
                      <TableHead>Parts / Files</TableHead>
                      <TableHead>Unique people</TableHead>
                      <TableHead>Rows</TableHead>
                      <TableHead>Added</TableHead>
                      <TableHead>Skipped</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {report.data.serviceSummaries!.map((s) => (
                      <TableRow key={`${s.service_date}-${s.sheet_type}`}>
                        <TableCell className='font-medium'>
                          {s.service_date}
                        </TableCell>
                        <TableCell>
                          <Badge variant={s.sheet_type === 'FIRST_TIMER' ? 'default' : 'secondary'}>
                            {s.sheet_type === 'FIRST_TIMER' ? 'First-timers' : 'Attendance'}
                          </Badge>
                        </TableCell>
                        <TableCell className='text-xs text-muted-foreground'>
                          {s.filenames.length > 1 && (
                            <span className='mr-1.5 font-medium text-foreground'>
                              {s.filenames.length} parts:
                            </span>
                          )}
                          {s.filenames.join(', ')}
                        </TableCell>
                        <TableCell className='font-semibold tabular-nums'>
                          {s.unique_people}
                        </TableCell>
                        <TableCell className='tabular-nums'>{s.total_rows}</TableCell>
                        <TableCell className='tabular-nums'>{s.added_count}</TableCell>
                        <TableCell className='tabular-nums'>{s.skipped_count}</TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </div>
            </CardContent>
          </Card>
        )}
      </div>
      <ExportMembersDialog open={exportOpen} onOpenChange={setExportOpen} />
    </ChurchPage>
  )
}
