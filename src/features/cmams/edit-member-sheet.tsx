import { useState, type FormEvent } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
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
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import {
  COMPOUND_REGIONS,
  type CompoundRegion,
} from '../../../server/compound-regions'
import { HostelLocationFields } from './hostel-location-fields'

type PersonDetail = {
  id: string
  member_code: string
  first_name: string
  middle_name: string | null
  last_name: string
  phone_e164: string | null
  email: string | null
  lifecycle_stage: string
  room: string | null
  birth_month: number | null
  birth_day: number | null
  birth_year: number | null
  academic_level: string | null
  compound_name: string | null
  compound_region: CompoundRegion | null
  department_id: string | null
  cell_id: string | null
}

const STAGES = [
  { value: 'FIRST_TIMER', label: 'First-timer' },
  { value: 'RETURNING_VISITOR', label: 'Returning visitor' },
  { value: 'REGULAR_ATTENDEE', label: 'Regular attendee' },
  { value: 'MEMBER', label: 'Member' },
  { value: 'INACTIVE', label: 'Inactive' },
  { value: 'ARCHIVED', label: 'Archived' },
]

const LEVELS = [
  '100 Level',
  '200 Level',
  '300 Level',
  '400 Level',
  '500 Level',
  '600 Level',
  'Postgraduate',
  'Graduate',
  'Pre-degree',
]

const MONTHS = [
  { value: '1', label: 'January' },
  { value: '2', label: 'February' },
  { value: '3', label: 'March' },
  { value: '4', label: 'April' },
  { value: '5', label: 'May' },
  { value: '6', label: 'June' },
  { value: '7', label: 'July' },
  { value: '8', label: 'August' },
  { value: '9', label: 'September' },
  { value: '10', label: 'October' },
  { value: '11', label: 'November' },
  { value: '12', label: 'December' },
]

/** Admin-only dialog to edit all fields of an existing member profile. */
export function EditMemberDialog({
  personId,
  open,
  onOpenChange,
  onSaved,
}: {
  personId: string
  open: boolean
  onOpenChange: (open: boolean) => void
  onSaved?: () => void
}) {
  const queryClient = useQueryClient()

  const detail = useQuery({
    queryKey: ['person-detail', personId],
    enabled: open && Boolean(personId),
    queryFn: () => api<{ person: PersonDetail }>(`/api/v1/people/${personId}`),
  })

  const catalogs = useQuery({
    queryKey: ['catalogs'],
    enabled: open,
    queryFn: () =>
      api<{
        compounds: { id: string; name: string; region: CompoundRegion }[]
        departments: { id: string; name: string }[]
      }>('/api/v1/catalogs'),
  })

  const cells = useQuery({
    queryKey: ['cells'],
    enabled: open,
    queryFn: () => api<{ cells: { id: string; name: string }[] }>('/api/v1/cells'),
  })

  const p = detail.data?.person

  const [firstNameDraft, setFirstName] = useState<string | undefined>(undefined)
  const [middleNameDraft, setMiddleName] = useState<string | undefined>(undefined)
  const [lastNameDraft, setLastName] = useState<string | undefined>(undefined)
  const [phoneDraft, setPhone] = useState<string | undefined>(undefined)
  const [emailDraft, setEmail] = useState<string | undefined>(undefined)
  const [regionDraft, setRegion] = useState<CompoundRegion | undefined>(undefined)
  const [compoundNameDraft, setCompoundName] = useState<string | undefined>(undefined)
  const [roomDraft, setRoom] = useState<string | undefined>(undefined)
  const [departmentIdDraft, setDepartmentId] = useState<string | undefined>(undefined)
  const [cellIdDraft, setCellId] = useState<string | undefined>(undefined)
  const [birthMonthDraft, setBirthMonth] = useState<string | undefined>(undefined)
  const [birthDayDraft, setBirthDay] = useState<string | undefined>(undefined)
  const [birthYearDraft, setBirthYear] = useState<string | undefined>(undefined)
  const [academicLevelDraft, setAcademicLevel] = useState<string | undefined>(undefined)
  const [stageDraft, setStage] = useState<string | undefined>(undefined)

  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  const firstName = firstNameDraft ?? p?.first_name ?? ''
  const middleName = middleNameDraft ?? p?.middle_name ?? ''
  const lastName = lastNameDraft ?? p?.last_name ?? ''
  const phone = phoneDraft ?? p?.phone_e164 ?? ''
  const email = emailDraft ?? p?.email ?? ''
  const region: CompoundRegion = regionDraft ?? p?.compound_region ?? 'HOSTEL'
  const compoundName = compoundNameDraft ?? p?.compound_name ?? ''
  const room = roomDraft ?? p?.room ?? ''
  const departmentId = departmentIdDraft ?? p?.department_id ?? 'none'
  const cellId = cellIdDraft ?? p?.cell_id ?? 'none'
  const birthMonth = birthMonthDraft ?? (p?.birth_month ? String(p.birth_month) : 'none')
  const birthDay = birthDayDraft ?? (p?.birth_day ? String(p.birth_day) : '')
  const birthYear = birthYearDraft ?? (p?.birth_year ? String(p.birth_year) : '')
  const academicLevel = academicLevelDraft ?? p?.academic_level ?? 'none'
  const lifecycleStage = stageDraft ?? p?.lifecycle_stage ?? 'MEMBER'

  function resetDrafts() {
    setFirstName(undefined)
    setMiddleName(undefined)
    setLastName(undefined)
    setPhone(undefined)
    setEmail(undefined)
    setRegion(undefined)
    setCompoundName(undefined)
    setRoom(undefined)
    setDepartmentId(undefined)
    setCellId(undefined)
    setBirthMonth(undefined)
    setBirthDay(undefined)
    setBirthYear(undefined)
    setAcademicLevel(undefined)
    setStage(undefined)
    setError('')
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    setBusy(true)
    setError('')
    try {
      await api(`/api/v1/people/${personId}`, {
        method: 'PATCH',
        body: JSON.stringify({
          firstName: firstName.trim(),
          middleName: middleName.trim() || null,
          lastName: lastName.trim(),
          phone: phone.trim() || null,
          email: email.trim() || null,
          region: compoundName.trim() ? region : null,
          compoundName: compoundName.trim() || null,
          room: room.trim() || null,
          departmentId: departmentId === 'none' ? null : departmentId,
          cellId: cellId === 'none' ? null : cellId,
          birthMonth: birthMonth === 'none' ? null : Number(birthMonth),
          birthDay: birthDay.trim() ? Number(birthDay) : null,
          birthYear: birthYear.trim() ? Number(birthYear) : null,
          academicLevel: academicLevel === 'none' ? null : academicLevel,
          lifecycleStage,
        }),
      })
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ['people'] }),
        queryClient.invalidateQueries({ queryKey: ['first-timers'] }),
        queryClient.invalidateQueries({ queryKey: ['person-detail', personId] }),
      ])
      resetDrafts()
      onSaved?.()
      onOpenChange(false)
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Could not update member')
    } finally {
      setBusy(false)
    }
  }

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next) resetDrafts()
        onOpenChange(next)
      }}
    >
      <DialogContent className='max-h-[90vh] overflow-y-auto sm:max-w-xl'>
        <DialogHeader>
          <DialogTitle>
            Edit member{p ? ` · ${p.member_code}` : ''}
          </DialogTitle>
          <DialogDescription>
            Update personal, location, department, cell, or lifecycle details.
          </DialogDescription>
        </DialogHeader>

        {detail.isPending ? (
          <p className='py-6 text-sm text-muted-foreground'>Loading member profile…</p>
        ) : (
          <form onSubmit={(e) => void submit(e)} className='space-y-4'>
            {error && (
              <p
                role='alert'
                className='rounded-lg border border-destructive/30 bg-destructive/5 p-2.5 text-sm text-destructive'
              >
                {error}
              </p>
            )}

            <div className='grid gap-3 sm:grid-cols-3'>
              <div className='space-y-1'>
                <Label htmlFor='edit-first-name'>First name</Label>
                <Input
                  id='edit-first-name'
                  required
                  value={firstName}
                  onChange={(e) => setFirstName(e.target.value)}
                />
              </div>
              <div className='space-y-1'>
                <Label htmlFor='edit-middle-name'>Middle name</Label>
                <Input
                  id='edit-middle-name'
                  value={middleName}
                  onChange={(e) => setMiddleName(e.target.value)}
                />
              </div>
              <div className='space-y-1'>
                <Label htmlFor='edit-last-name'>Last name</Label>
                <Input
                  id='edit-last-name'
                  required
                  value={lastName}
                  onChange={(e) => setLastName(e.target.value)}
                />
              </div>
            </div>

            <div className='grid gap-3 sm:grid-cols-2'>
              <div className='space-y-1'>
                <Label htmlFor='edit-phone'>Phone number</Label>
                <Input
                  id='edit-phone'
                  placeholder='08012345678'
                  value={phone}
                  onChange={(e) => setPhone(e.target.value)}
                />
              </div>
              <div className='space-y-1'>
                <Label htmlFor='edit-email'>Email</Label>
                <Input
                  id='edit-email'
                  type='email'
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                />
              </div>
            </div>

            <div className='grid gap-3 sm:grid-cols-2'>
              <div className='space-y-1'>
                <Label htmlFor='edit-stage'>Lifecycle stage</Label>
                <Select value={lifecycleStage} onValueChange={setStage}>
                  <SelectTrigger id='edit-stage'>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {STAGES.map((s) => (
                      <SelectItem key={s.value} value={s.value}>
                        {s.label}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              <div className='space-y-1'>
                <Label htmlFor='edit-level'>Academic level</Label>
                <Select value={academicLevel} onValueChange={setAcademicLevel}>
                  <SelectTrigger id='edit-level'>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value='none'>Not set</SelectItem>
                    {LEVELS.map((l) => (
                      <SelectItem key={l} value={l}>
                        {l}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            </div>

            <div className='grid gap-3 sm:grid-cols-2'>
              <div className='space-y-1'>
                <Label htmlFor='edit-region'>Residence region</Label>
                <Select
                  value={region}
                  onValueChange={(v) => {
                    setRegion(v as CompoundRegion)
                    setCompoundName('')
                  }}
                >
                  <SelectTrigger id='edit-region'>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {COMPOUND_REGIONS.map((r) => (
                      <SelectItem key={r.code} value={r.code}>
                        {r.label}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              <div className='space-y-1'>
                <Label htmlFor='edit-room'>Room / Flat</Label>
                <Input
                  id='edit-room'
                  value={room}
                  onChange={(e) => setRoom(e.target.value)}
                />
              </div>
            </div>

            {region === 'HOSTEL' ? (
              <HostelLocationFields
                prefix='edit-member'
                value={compoundName}
                onChange={setCompoundName}
              />
            ) : (
              <div className='space-y-1'>
                <Label htmlFor='edit-compound'>Compound / Estate name</Label>
                <Input
                  id='edit-compound'
                  list='edit-compound-list'
                  value={compoundName}
                  onChange={(e) => setCompoundName(e.target.value)}
                />
                <datalist id='edit-compound-list'>
                  {(catalogs.data?.compounds ?? [])
                    .filter((c) => c.region === region)
                    .map((c) => (
                      <option key={c.id} value={c.name} />
                    ))}
                </datalist>
              </div>
            )}

            <div className='grid gap-3 sm:grid-cols-2'>
              <div className='space-y-1'>
                <Label htmlFor='edit-dept'>Department</Label>
                <Select value={departmentId} onValueChange={setDepartmentId}>
                  <SelectTrigger id='edit-dept'>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value='none'>None</SelectItem>
                    {(catalogs.data?.departments ?? []).map((d) => (
                      <SelectItem key={d.id} value={d.id}>
                        {d.name}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              <div className='space-y-1'>
                <Label htmlFor='edit-cell'>Cell group</Label>
                <Select value={cellId} onValueChange={setCellId}>
                  <SelectTrigger id='edit-cell'>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value='none'>None</SelectItem>
                    {(cells.data?.cells ?? []).map((c) => (
                      <SelectItem key={c.id} value={c.id}>
                        {c.name}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            </div>

            <div className='grid gap-3 sm:grid-cols-3'>
              <div className='space-y-1'>
                <Label htmlFor='edit-bmonth'>Birth month</Label>
                <Select value={birthMonth} onValueChange={setBirthMonth}>
                  <SelectTrigger id='edit-bmonth'>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value='none'>Not set</SelectItem>
                    {MONTHS.map((m) => (
                      <SelectItem key={m.value} value={m.value}>
                        {m.label}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              <div className='space-y-1'>
                <Label htmlFor='edit-bday'>Birth day</Label>
                <Input
                  id='edit-bday'
                  type='number'
                  min={1}
                  max={31}
                  value={birthDay}
                  onChange={(e) => setBirthDay(e.target.value)}
                />
              </div>
              <div className='space-y-1'>
                <Label htmlFor='edit-byear'>Birth year</Label>
                <Input
                  id='edit-byear'
                  type='number'
                  min={1900}
                  max={new Date().getFullYear()}
                  value={birthYear}
                  onChange={(e) => setBirthYear(e.target.value)}
                />
              </div>
            </div>

            <DialogFooter>
              <Button
                type='button'
                variant='outline'
                onClick={() => onOpenChange(false)}
              >
                Cancel
              </Button>
              <Button type='submit' disabled={busy}>
                {busy ? 'Saving…' : 'Save changes'}
              </Button>
            </DialogFooter>
          </form>
        )}
      </DialogContent>
    </Dialog>
  )
}
