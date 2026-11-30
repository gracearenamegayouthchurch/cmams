import { useState, type ChangeEvent, type FormEvent } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import * as XLSX from 'xlsx'
import {
  AlertTriangle,
  CheckCircle2,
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
  const isAdmin = session.data?.staff?.role === 'ADMIN'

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

  return (
    <ChurchPage
      title='Sheet Uploads & Retention'
      description='Upload Sunday attendance sheets to match members, add missing people, and track regular attendance.'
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

        {isAdmin && (
          <div className='grid gap-5 lg:grid-cols-3'>
            <Card className='lg:col-span-2'>
              <CardHeader>
                <CardTitle className='flex items-center gap-2'>
                  <Upload className='size-4' />
                  Upload Sunday sheet
                </CardTitle>
                <CardDescription>
                  Pick the service date and upload the Excel (.xlsx) or CSV sheet.
                  Existing attendance check-in records are not modified.
                </CardDescription>
              </CardHeader>
              <CardContent>
                <form onSubmit={(e) => void runPreview(e)} className='space-y-4'>
                  <div className='space-y-1.5'>
                    <Label>Sheet type</Label>
                    <div className='flex flex-wrap gap-2'>
                      <Button
                        type='button'
                        size='sm'
                        variant={sheetType === 'ATTENDANCE' ? 'default' : 'outline'}
                        onClick={() => setSheetType('ATTENDANCE')}
                      >
                        Sunday attendance
                      </Button>
                      <Button
                        type='button'
                        size='sm'
                        variant={sheetType === 'FIRST_TIMER' ? 'default' : 'outline'}
                        onClick={() => setSheetType('FIRST_TIMER')}
                      >
                        First-timers sheet
                      </Button>
                    </div>
                  </div>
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
                  {parsedRows.length > 0 && (
                    <p className='text-xs text-muted-foreground'>
                      Loaded <strong>{parsedRows.length}</strong> rows from{' '}
                      <span className='font-mono'>{filename}</span>.
                    </p>
                  )}
                  <Button type='submit' disabled={busy || parsedRows.length === 0}>
                    {busy ? 'Checking…' : 'Preview & match'}
                  </Button>
                </form>
              </CardContent>
            </Card>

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
              <Users className='size-4' />
              Regular attendees from uploaded sheets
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

        {report.data && report.data.uploads.length > 0 && (
          <Card>
            <CardHeader>
              <CardTitle className='flex items-center gap-2'>
                <FileSpreadsheet className='size-4' />
                Uploaded sheet history
              </CardTitle>
            </CardHeader>
            <CardContent>
              <div className='rounded-lg border'>
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>Service date</TableHead>
                      <TableHead>Type</TableHead>
                      <TableHead>File</TableHead>
                      <TableHead>Total</TableHead>
                      <TableHead>Matched</TableHead>
                      <TableHead>Added</TableHead>
                      <TableHead>Skipped</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {report.data.uploads.map((u) => (
                      <TableRow key={u.id}>
                        <TableCell className='font-medium'>
                          {u.service_date}
                        </TableCell>
                        <TableCell>
                          <Badge variant={u.sheet_type === 'FIRST_TIMER' ? 'default' : 'secondary'}>
                            {u.sheet_type === 'FIRST_TIMER' ? 'First-timers' : 'Attendance'}
                          </Badge>
                        </TableCell>
                        <TableCell className='text-xs text-muted-foreground'>
                          {u.filename}
                        </TableCell>
                        <TableCell className='tabular-nums'>{u.total_rows}</TableCell>
                        <TableCell className='tabular-nums'>{u.matched_count}</TableCell>
                        <TableCell className='tabular-nums'>{u.added_count}</TableCell>
                        <TableCell className='tabular-nums'>{u.skipped_count}</TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </div>
            </CardContent>
          </Card>
        )}
      </div>
    </ChurchPage>
  )
}
