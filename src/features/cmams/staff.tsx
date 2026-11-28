import { useState, type FormEvent } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { api, type Staff } from '@/lib/cmams-api'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from '@/components/ui/card'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { formatRole } from './format'
import { ChurchPage } from './pages'
import { QueryState } from './query-state'

type PersonCandidate = {
  id: string
  member_code: string
  full_name: string
  phone: string | null
  lifecycle_stage: string
}

type StaffEntry = Staff & {
  is_active: boolean
  created_at: string
  last_login_at: string | null
  must_change_password: boolean
  must_complete_profile?: boolean
  person_id?: string | null
  member_code?: string | null
  phone_e164?: string | null
  academic_level?: string | null
  department_name?: string | null
}
const roles: Staff['role'][] = [
  'REGISTRATION_DESK',
  'SERVICE_SUPERVISOR',
  'PASTOR_VIEWER',
  'CELL_LEADER',
  'ADMIN',
]

export function StaffPage() {
  const queryClient = useQueryClient()
  const staff = useQuery({
    queryKey: ['staff'],
    queryFn: () => api<{ staff: StaffEntry[] }>('/api/v1/staff'),
  })
  const [name, setName] = useState('')
  const [email, setEmail] = useState('')
  const [role, setRole] = useState<Staff['role']>('REGISTRATION_DESK')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [oneTime, setOneTime] = useState<{
    email: string
    password: string
  } | null>(null)
  const [linkPrompt, setLinkPrompt] = useState<{
    staffId: string
    staffName: string
    candidates: PersonCandidate[]
  } | null>(null)
  const [linkingStaffId, setLinkingStaffId] = useState<string | null>(null)
  const [memberQuery, setMemberQuery] = useState('')
  const memberMatches = useQuery({
    queryKey: ['people-link-search', memberQuery],
    enabled: Boolean(linkingStaffId && memberQuery.trim().length >= 2),
    queryFn: () =>
      api<{
        people: Array<{
          id: string
          member_code: string
          first_name: string
          last_name: string
          phone: string | null
          lifecycle_stage: string
        }>
      }>(`/api/v1/people?q=${encodeURIComponent(memberQuery.trim())}`),
  })

  async function create(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    setBusy(true)
    setError('')
    setNotice('')
    setOneTime(null)
    setLinkPrompt(null)
    try {
      const result = await api<{
        staff: StaffEntry
        temporaryPassword: string
        candidates?: PersonCandidate[]
      }>('/api/v1/staff', {
        method: 'POST',
        body: JSON.stringify({ fullName: name, email, role }),
      })
      setOneTime({
        email: result.staff.email,
        password: result.temporaryPassword,
      })
      if (result.candidates?.length) {
        setLinkPrompt({
          staffId: result.staff.id,
          staffName: result.staff.full_name,
          candidates: result.candidates,
        })
      } else if (result.staff.person_id) {
        setNotice(`${result.staff.full_name} was automatically linked to their existing member profile.`)
      }
      setName('')
      setEmail('')
      await queryClient.invalidateQueries({ queryKey: ['staff'] })
    } catch (reason) {
      setError(
        reason instanceof Error ? reason.message : 'Could not create account'
      )
    } finally {
      setBusy(false)
    }
  }

  async function linkPerson(staffId: string, personId: string, label: string) {
    setBusy(true)
    setError('')
    setNotice('')
    try {
      await api(`/api/v1/staff/${staffId}/link-person`, {
        method: 'POST',
        body: JSON.stringify({ personId }),
      })
      setNotice(`Linked staff account to ${label}.`)
      setLinkPrompt(null)
      setLinkingStaffId(null)
      setMemberQuery('')
      await queryClient.invalidateQueries({ queryKey: ['staff'] })
    } catch (reason) {
      setError(
        reason instanceof Error ? reason.message : 'Could not link member profile'
      )
    } finally {
      setBusy(false)
    }
  }

  async function change(
    person: StaffEntry,
    update: { role?: Staff['role']; isActive?: boolean }
  ) {
    if (!window.confirm(`Change access for ${person.full_name}?`)) return
    setBusy(true)
    setError('')
    setNotice('')
    setOneTime(null)
    try {
      await api(`/api/v1/staff/${person.id}`, {
        method: 'PATCH',
        body: JSON.stringify(update),
      })
      setNotice(
        'Staff access updated. Existing sessions for this person have been invalidated.'
      )
      await queryClient.invalidateQueries({ queryKey: ['staff'] })
    } catch (reason) {
      setError(
        reason instanceof Error
          ? reason.message
          : 'Could not update staff access'
      )
    } finally {
      setBusy(false)
    }
  }

  async function reset(person: StaffEntry) {
    if (
      !window.confirm(
        `Reset the password for ${person.full_name}? They will need the new temporary password to sign in.`
      )
    )
      return
    setBusy(true)
    setError('')
    setNotice('')
    setOneTime(null)
    try {
      const result = await api<{ temporaryPassword: string }>(
        `/api/v1/staff/${person.id}/reset-password`,
        { method: 'POST', body: '{}' }
      )
      setOneTime({ email: person.email, password: result.temporaryPassword })
      await queryClient.invalidateQueries({ queryKey: ['staff'] })
    } catch (reason) {
      setError(
        reason instanceof Error ? reason.message : 'Could not reset password'
      )
    } finally {
      setBusy(false)
    }
  }

  return (
    <ChurchPage
      title='Staff'
      description='Create staff accounts and control access by role.'
    >
      <div className='max-w-5xl space-y-5'>
        {error && (
          <p
            role='alert'
            className='rounded-lg border border-destructive/30 bg-destructive/5 p-3 text-sm text-destructive'
          >
            {error}
          </p>
        )}
        {notice && (
          <p role='status' className='rounded-lg border p-3 text-sm'>
            {notice}
          </p>
        )}
        {oneTime && (
          <Card className='border-amber-500/50'>
            <CardHeader>
              <CardTitle>Temporary password — shown once</CardTitle>
              <CardDescription>
                Give this directly to {oneTime.email} using a secure channel. It
                will not be available after you dismiss it or leave this page.
                They must change it at first sign-in.
              </CardDescription>
            </CardHeader>
            <CardContent className='space-y-3'>
              <Input
                aria-label='Temporary password'
                readOnly
                value={oneTime.password}
                className='font-mono'
              />
              <div className='flex gap-2'>
                <Button
                  type='button'
                  variant='outline'
                  onClick={async () => {
                    try {
                      await navigator.clipboard.writeText(oneTime.password)
                    } catch {
                      setError(
                        'Could not copy. Select and copy the password manually.'
                      )
                    }
                  }}
                >
                  Copy password
                </Button>
                <Button type='button' onClick={() => setOneTime(null)}>
                  I saved it securely
                </Button>
              </div>
            </CardContent>
          </Card>
        )}
        {linkPrompt && (
          <Card className='border-sky-500/50'>
            <CardHeader>
              <CardTitle>Existing member match found</CardTitle>
              <CardDescription>
                {linkPrompt.staffName} matches existing member record(s). Link their
                staff account so they don&apos;t create a duplicate profile on first sign-in.
              </CardDescription>
            </CardHeader>
            <CardContent className='space-y-2'>
              {linkPrompt.candidates.map((candidate) => (
                <div
                  key={candidate.id}
                  className='flex flex-wrap items-center justify-between gap-2 rounded-lg border p-2.5'
                >
                  <div>
                    <p className='text-sm font-medium'>
                      {candidate.full_name}{' '}
                      <span className='font-mono text-xs text-muted-foreground'>
                        {candidate.member_code}
                      </span>
                    </p>
                    <p className='text-xs text-muted-foreground'>
                      {candidate.lifecycle_stage}
                      {candidate.phone ? ` · ${candidate.phone}` : ''}
                    </p>
                  </div>
                  <Button
                    size='sm'
                    type='button'
                    disabled={busy}
                    onClick={() =>
                      void linkPerson(
                        linkPrompt.staffId,
                        candidate.id,
                        `${candidate.full_name} (${candidate.member_code})`
                      )
                    }
                  >
                    Link to {candidate.member_code}
                  </Button>
                </div>
              ))}
              <Button
                size='sm'
                type='button'
                variant='ghost'
                onClick={() => setLinkPrompt(null)}
              >
                None of these — let them complete a new profile
              </Button>
            </CardContent>
          </Card>
        )}
        <Card>
          <CardHeader>
            <CardTitle>Add staff</CardTitle>
            <CardDescription>
              Each person gets their own account. Only administrators can manage
              staff.
            </CardDescription>
          </CardHeader>
          <CardContent>
            <form
              onSubmit={(event) => void create(event)}
              className='grid gap-3 sm:grid-cols-2'
            >
              <div className='space-y-1'>
                <Label htmlFor='staff-name'>Full name</Label>
                <Input
                  id='staff-name'
                  required
                  minLength={2}
                  value={name}
                  onChange={(event) => setName(event.target.value)}
                />
              </div>
              <div className='space-y-1'>
                <Label htmlFor='staff-email'>Email</Label>
                <Input
                  id='staff-email'
                  type='email'
                  required
                  value={email}
                  onChange={(event) => setEmail(event.target.value)}
                />
              </div>
              <div className='space-y-1'>
                <Label htmlFor='staff-role'>Role</Label>
                <Select
                  value={role}
                  onValueChange={(value) => setRole(value as Staff['role'])}
                >
                  <SelectTrigger id='staff-role'>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {roles.map((item) => (
                      <SelectItem key={item} value={item}>
                        {formatRole(item)}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              <div className='flex items-end'>
                <Button type='submit' disabled={busy}>
                  {busy ? 'Saving…' : 'Create account'}
                </Button>
              </div>
            </form>
          </CardContent>
        </Card>
        <Card>
          <CardHeader>
            <CardTitle>Accounts</CardTitle>
            <CardDescription>
              Changes to roles, status and passwords invalidate existing
              sessions.
            </CardDescription>
          </CardHeader>
          <CardContent className='space-y-3'>
            <QueryState
              loading={staff.isPending}
              error={staff.error}
              empty={staff.data?.staff.length === 0}
              onRetry={() => void staff.refetch()}
            />
            {staff.data?.staff.map((person) => (
              <div
                key={person.id}
                className='flex flex-wrap items-center justify-between gap-3 rounded-lg border p-3'
              >
                <div className='min-w-0'>
                  <div className='flex flex-wrap items-center gap-1.5'>
                    <p className='font-medium'>{person.full_name}</p>
                    <Badge variant='outline'>
                      {person.is_active ? 'Active' : 'Inactive'}
                    </Badge>
                    {person.department_name && (
                      <Badge variant='secondary' className='text-xs'>
                        {person.department_name}
                      </Badge>
                    )}
                    {person.member_code ? (
                      <Badge
                        variant='outline'
                        className='font-mono text-xs text-sky-700 dark:text-sky-300'
                      >
                        {person.member_code}
                      </Badge>
                    ) : (
                      <Badge
                        variant='outline'
                        className='text-xs text-amber-600 dark:text-amber-400'
                      >
                        Profile pending
                      </Badge>
                    )}
                  </div>
                  <p className='text-sm text-muted-foreground'>
                    {person.email} · {formatRole(person.role)}
                    {person.academic_level ? ` · ${person.academic_level}` : ''}
                    {person.must_change_password
                      ? ' · Password change required'
                      : ''}
                  </p>
                </div>
                <div className='flex flex-wrap items-center gap-2'>
                  <Select
                    value={person.role}
                    disabled={busy}
                    onValueChange={(value) =>
                      void change(person, { role: value as Staff['role'] })
                    }
                  >
                    <SelectTrigger
                      aria-label={`Role for ${person.full_name}`}
                      className='w-44'
                    >
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      {roles.map((item) => (
                        <SelectItem key={item} value={item}>
                          {formatRole(item)}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                  <Button
                    size='sm'
                    type='button'
                    variant='outline'
                    disabled={busy || !person.is_active}
                    onClick={() => void reset(person)}
                  >
                    Reset password
                  </Button>
                  <Button
                    size='sm'
                    type='button'
                    variant='outline'
                    disabled={busy}
                    onClick={() =>
                      void change(person, { isActive: !person.is_active })
                    }
                  >
                    {person.is_active ? 'Deactivate' : 'Reactivate'}
                  </Button>
                  {!person.person_id && person.is_active && (
                    <Button
                      size='sm'
                      type='button'
                      variant='outline'
                      disabled={busy}
                      onClick={() => {
                        setLinkingStaffId(
                          linkingStaffId === person.id ? null : person.id
                        )
                        setMemberQuery(person.full_name)
                      }}
                    >
                      {linkingStaffId === person.id ? 'Cancel link' : 'Link member'}
                    </Button>
                  )}
                </div>
                {linkingStaffId === person.id && (
                  <div className='mt-2 w-full space-y-2 border-t pt-3'>
                    <Input
                      aria-label={`Search member to link to ${person.full_name}`}
                      placeholder='Search member by name, code, or phone…'
                      value={memberQuery}
                      onChange={(event) => setMemberQuery(event.target.value)}
                    />
                    <div className='space-y-1.5'>
                      {memberMatches.data?.people.slice(0, 5).map((match) => (
                        <div
                          key={match.id}
                          className='flex flex-wrap items-center justify-between gap-2 rounded border px-2.5 py-1.5 text-sm'
                        >
                          <span>
                            {match.first_name} {match.last_name}{' '}
                            <span className='font-mono text-xs text-muted-foreground'>
                              {match.member_code}
                            </span>
                            {match.phone ? ` · ${match.phone}` : ''}
                          </span>
                          <Button
                            size='sm'
                            type='button'
                            disabled={busy}
                            onClick={() =>
                              void linkPerson(
                                person.id,
                                match.id,
                                `${match.first_name} ${match.last_name} (${match.member_code})`
                              )
                            }
                          >
                            Link
                          </Button>
                        </div>
                      ))}
                      {memberQuery.trim().length >= 2 &&
                        !memberMatches.isPending &&
                        memberMatches.data?.people.length === 0 && (
                          <p className='text-xs text-muted-foreground'>
                            No matching member found.
                          </p>
                        )}
                    </div>
                  </div>
                )}
              </div>
            ))}
          </CardContent>
        </Card>
      </div>
    </ChurchPage>
  )
}
