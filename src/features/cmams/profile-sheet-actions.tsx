import { useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Link } from '@tanstack/react-router'
import { CheckCircle2, CreditCard, Pencil, UserCheck } from 'lucide-react'
import { api, getSession } from '@/lib/cmams-api'
import { Button } from '@/components/ui/button'
import { EditMemberDialog } from './edit-member-sheet'
import { type Service } from './types'

/**
 * Quick actions rendered inside member and first-timer detail sheets to check a
 * person into the currently open service or jump straight to their QR card.
 */
export function ProfileSheetActions({
  personId,
  memberCode,
  fullName,
  onCheckedIn,
}: {
  personId: string
  memberCode: string
  fullName: string
  onCheckedIn?: () => void
}) {
  const queryClient = useQueryClient()
  const [busy, setBusy] = useState(false)
  const [editOpen, setEditOpen] = useState(false)
  const [rawStatus, setRawStatus] = useState<
    | { personId: string; kind: 'ok'; text: string }
    | { personId: string; kind: 'error'; text: string }
    | null
  >(null)
  const status = rawStatus?.personId === personId ? rawStatus : null

  const session = useQuery({
    queryKey: ['session'],
    queryFn: getSession,
  })
  const isAdmin = session.data?.staff?.role === 'ADMIN'

  const services = useQuery({
    queryKey: ['services'],
    queryFn: () => api<{ services: Service[] }>('/api/v1/services'),
  })
  const openService = services.data?.services?.find(
    (item) => item.status === 'CHECKIN_OPEN'
  )

  async function handleQuickCheckin() {
    if (!openService || busy) return
    setBusy(true)
    setRawStatus(null)
    try {
      const result = await api<{ outcome: string }>(
        `/api/v1/services/${openService.id}/manual-check-ins`,
        {
          method: 'POST',
          body: JSON.stringify({
            personId,
            eventId: crypto.randomUUID(),
            reason: 'Checked in from profile',
            method: 'MANUAL_SEARCH',
          }),
        }
      )
      if (result.outcome === 'CHECKED_IN') {
        setRawStatus({
          personId,
          kind: 'ok',
          text: `${fullName} checked in to ${openService.name}.`,
        })
        await Promise.all([
          queryClient.invalidateQueries({
            queryKey: ['person-attendance', personId],
          }),
          queryClient.invalidateQueries({ queryKey: ['people'] }),
          queryClient.invalidateQueries({ queryKey: ['first-timers'] }),
          queryClient.invalidateQueries({ queryKey: ['dashboard'] }),
        ])
        onCheckedIn?.()
      } else if (result.outcome === 'ALREADY_CHECKED_IN') {
        setRawStatus({
          personId,
          kind: 'ok',
          text: `Already checked in to ${openService.name}.`,
        })
      } else {
        setRawStatus({
          personId,
          kind: 'error',
          text: 'Check-in window is closed for this service.',
        })
      }
    } catch (error) {
      setRawStatus({
        personId,
        kind: 'error',
        text:
          error instanceof Error ? error.message : 'Check-in failed. Try again.',
      })
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className='space-y-2'>
      <div className='flex flex-wrap items-center gap-2'>
        {openService && (
          <Button
            type='button'
            size='sm'
            disabled={busy}
            onClick={() => void handleQuickCheckin()}
          >
            <UserCheck className='size-3.5' />
            {busy ? 'Checking in…' : `Check in (${openService.name})`}
          </Button>
        )}
        <Button type='button' size='sm' variant='outline' asChild>
          <Link to='/cards' search={{ q: memberCode } as never}>
            <CreditCard className='size-3.5' />
            Manage card
          </Link>
        </Button>
        {isAdmin && (
          <Button
            type='button'
            size='sm'
            variant='outline'
            onClick={() => setEditOpen(true)}
          >
            <Pencil className='size-3.5' />
            Edit profile
          </Button>
        )}
      </div>
      {isAdmin && (
        <EditMemberDialog
          personId={personId}
          open={editOpen}
          onOpenChange={setEditOpen}
        />
      )}
      {status && (
        <p
          role={status.kind === 'error' ? 'alert' : 'status'}
          className={
            status.kind === 'error'
              ? 'text-xs text-destructive'
              : 'flex items-center gap-1.5 text-xs text-emerald-700 dark:text-emerald-300'
          }
        >
          {status.kind === 'ok' && (
            <CheckCircle2 className='size-3.5 shrink-0' aria-hidden='true' />
          )}
          <span>{status.text}</span>
        </p>
      )}
    </div>
  )
}
