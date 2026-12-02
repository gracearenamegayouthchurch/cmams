import { useState, type FormEvent } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import * as XLSX from 'xlsx'
import { Download, RefreshCw, Send, Users } from 'lucide-react'
import { api } from '@/lib/cmams-api'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Checkbox } from '@/components/ui/checkbox'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Textarea } from '@/components/ui/textarea'
import { ChurchPage } from './pages'

type Settings = {
  enabled: boolean
  welcome_mode: 'MANUAL' | 'IMMEDIATE' | 'DAILY'
  daily_time: string
  welcome_template: string
}
type DeliveryState = 'PENDING' | 'DELIVERED' | 'FAILED'
type Attempt = {
  outcome: 'SENT' | 'FAILED' | 'UNCERTAIN'
  attempted_at: string
  failure_reason: string | null
}
type Message = {
  id: string
  kind?: string
  member_code?: string
  first_name: string
  last_name: string
  recipient: string
  body: string
  status: string
  delivery_state: DeliveryState
  provider_status: string | null
  delivery_checked_at: string | null
  due_at: string | null
  created_at?: string
  finished_at?: string | null
  sent_by_name?: string | null
  failure_reason: string | null
  provider_id: string | null
  attempts: Attempt[]
}

function deliveryLabel(state: DeliveryState): string {
  if (state === 'DELIVERED') return 'Delivered'
  if (state === 'FAILED') return 'Failed'
  return 'Pending'
}

function deliveryBadge(state: DeliveryState) {
  if (state === 'DELIVERED') return 'default' as const
  if (state === 'FAILED') return 'destructive' as const
  return 'secondary' as const
}

function lagosDateTime(iso: string): string {
  return new Date(iso).toLocaleString('en-NG', {
    timeZone: 'Africa/Lagos',
    month: 'short',
    day: 'numeric',
    year: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  })
}

const QUICK_TEMPLATES = [
  {
    label: 'Sunday reminder',
    text: "Hello {firstName}, we're excited to worship with you this Sunday at GAMYC! Service starts at 8:00 AM. Invite a friend!",
  },
  {
    label: 'First-timer follow-up',
    text: 'Hello {firstName}, thank you for worshipping with us at GAMYC! We would love to see you again this Sunday.',
  },
  {
    label: 'We missed you',
    text: "Hello {firstName}, we missed you in church recently and we're praying for you. Hope to see you this Sunday at GAMYC!",
  },
  {
    label: 'Midweek / Cell',
    text: 'Hello {firstName}, reminder about our midweek fellowship and cell meeting. God bless you!',
  },
] as const

export function SmsPage() {
  const client = useQueryClient()
  const settings = useQuery({
    queryKey: ['sms-settings'],
    queryFn: () =>
      api<{
        settings: Settings
        providerConfigured: boolean
        schedulerConfigured: boolean
        senderId?: string | null
        balance?: string | null
      }>('/api/v1/sms/settings'),
  })
  const messages = useQuery({
    queryKey: ['sms-welcome'],
    queryFn: () => api<{ messages: Message[] }>('/api/v1/sms/welcome'),
  })
  const [draft, setDraft] = useState<Settings | null>(null)
  const current = draft ??
    settings.data?.settings ?? {
      enabled: false,
      welcome_mode: 'MANUAL' as const,
      daily_time: '18:00',
      welcome_template: '',
    }
  const {
    enabled,
    welcome_mode: mode,
    daily_time: time,
    welcome_template: template,
  } = current
  const [busy, setBusy] = useState(false)
  const [notice, setNotice] = useState('')

  const [composerOpen, setComposerOpen] = useState(false)
  const [audience, setAudience] = useState<'ALL' | 'MEMBER' | 'FIRST_TIMER' | 'CONSISTENT' | 'ONCE'>('ALL')
  const [recipientSearch, setRecipientSearch] = useState('')
  const [customMessage, setCustomMessage] = useState('')
  const [excludedIds, setExcludedIds] = useState<Set<string>>(new Set())
  const [historyFilter, setHistoryFilter] = useState<'ALL' | 'CUSTOM' | 'WELCOME' | 'HELD' | 'SENT' | 'FAILED'>('ALL')
  const [historySearch, setHistorySearch] = useState('')

  const customRecipients = useQuery({
    queryKey: ['sms-custom-recipients', audience, recipientSearch],
    queryFn: () =>
      api<{
        recipients: Array<{
          id: string
          member_code: string
          first_name: string
          last_name: string
          phone: string
          lifecycle_stage: string
          attendance_count: number
        }>
      }>(
        `/api/v1/sms/custom/recipients?audience=${audience}&q=${encodeURIComponent(recipientSearch)}`
      ),
    enabled: composerOpen,
  })

  async function save(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault()
    setBusy(true)
    setNotice('')
    try {
      await api('/api/v1/sms/settings', {
        method: 'PATCH',
        body: JSON.stringify({
          enabled,
          welcomeMode: mode,
          dailyTime: time,
          welcomeTemplate: template,
        }),
      })
      setNotice('SMS settings saved.')
      await client.invalidateQueries({ queryKey: ['sms-settings'] })
      setDraft(null)
    } catch (error) {
      setNotice(
        error instanceof Error ? error.message : 'Unable to save settings'
      )
    } finally {
      setBusy(false)
    }
  }

  async function send(id: string) {
    if (!window.confirm('Send this welcome SMS now? This may incur charges.'))
      return
    setBusy(true)
    setNotice('')
    try {
      const result = await api<{ status: string }>(
        `/api/v1/sms/welcome/${id}/send`,
        { method: 'POST', body: '{}' }
      )
      setNotice(
        result.status === 'SENT'
          ? 'Message accepted by provider.'
          : 'Delivery outcome requires review in provider dashboard.'
      )
      await client.invalidateQueries({ queryKey: ['sms-welcome'] })
    } catch (error) {
      setNotice(error instanceof Error ? error.message : 'Unable to send SMS')
    } finally {
      setBusy(false)
    }
  }

  async function refresh(id: string) {
    setBusy(true)
    setNotice('')
    try {
      const result = await api<{
        deliveryState: DeliveryState
        providerStatus: string
      }>(`/api/v1/sms/welcome/${id}/refresh`, { method: 'POST', body: '{}' })
      setNotice(
        `Delivery status: ${deliveryLabel(result.deliveryState)}. Provider report: ${result.providerStatus}.`
      )
      await client.invalidateQueries({ queryKey: ['sms-welcome'] })
    } catch (error) {
      setNotice(
        error instanceof Error
          ? error.message
          : 'Unable to refresh delivery status'
      )
    } finally {
      setBusy(false)
    }
  }

  async function resend(message: Message) {
    if (
      !window.confirm(
        `Resend this SMS to ${message.first_name} ${message.last_name}? The provider reported delivery failed, but this sends another paid message.`
      )
    )
      return
    setBusy(true)
    setNotice('')
    try {
      const result = await api<{ status: string }>(
        `/api/v1/sms/welcome/${message.id}/resend`,
        { method: 'POST', body: '{}' }
      )
      setNotice(
        result.status === 'SENT'
          ? 'Resend accepted by provider.'
          : result.status === 'FAILED'
            ? 'Provider rejected the resend.'
            : 'Resend outcome unknown. Check the provider dashboard before trying again.'
      )
      await client.invalidateQueries({ queryKey: ['sms-welcome'] })
    } catch (error) {
      setNotice(error instanceof Error ? error.message : 'Unable to resend SMS')
    } finally {
      setBusy(false)
    }
  }

  async function sendAllHeld() {
    const heldCount =
      messages.data?.messages.filter((m) => m.status === 'HELD').length ?? 0
    if (heldCount === 0) return
    if (
      !window.confirm(
        `Send all ${heldCount} held welcome SMS messages now? This may incur charges.`
      )
    )
      return
    setBusy(true)
    setNotice('')
    try {
      const res = await api<{ total: number; sent: number; failed: number }>(
        '/api/v1/sms/welcome/send-all',
        { method: 'POST', body: '{}' }
      )
      setNotice(
        `Welcome queue sent: ${res.sent} accepted by provider, ${res.failed} failed/uncertain.`
      )
      await client.invalidateQueries({ queryKey: ['sms-welcome'] })
    } catch (error) {
      setNotice(error instanceof Error ? error.message : 'Unable to send all held SMS')
    } finally {
      setBusy(false)
    }
  }

  async function sendCustom(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const list = customRecipients.data?.recipients ?? []
    const selectedIds = list
      .filter((r) => !excludedIds.has(r.id))
      .map((r) => r.id)
    if (selectedIds.length === 0) {
      setNotice('Select at least one recipient with a phone number.')
      return
    }
    if (
      !window.confirm(
        `Send this SMS to ${selectedIds.length} ${selectedIds.length === 1 ? 'person' : 'people'}? This will incur SMS charges.`
      )
    )
      return
    setBusy(true)
    setNotice('')
    try {
      const res = await api<{ total: number; sent: number; failed: number }>(
        '/api/v1/sms/custom/send',
        {
          method: 'POST',
          body: JSON.stringify({
            audience,
            personIds: selectedIds,
            message: customMessage,
          }),
        }
      )
      setNotice(
        `Custom SMS complete: ${res.sent} sent, ${res.failed} failed out of ${res.total}.`
      )
      setCustomMessage('')
      await client.invalidateQueries({ queryKey: ['sms-welcome'] })
    } catch (error) {
      setNotice(error instanceof Error ? error.message : 'Unable to send custom SMS')
    } finally {
      setBusy(false)
    }
  }

  const allRecipients = customRecipients.data?.recipients ?? []
  const selectedRecipients = allRecipients.filter((r) => !excludedIds.has(r.id))
  const selectedRecipientCount = selectedRecipients.length
  const firstPreviewRecipient = selectedRecipients[0]
  const smsSegmentsPerRecipient = customMessage.trim()
    ? Math.max(1, Math.ceil(customMessage.trim().length / 160))
    : 0

  function exportSmsHistory() {
    if (filteredOutbox.length === 0) return
    const rows = filteredOutbox.map((m) => ({
      Recipient: `${m.first_name} ${m.last_name}`.trim(),
      Code: m.member_code ?? '',
      Phone: m.recipient,
      Type: m.kind === 'EVENT' ? 'Custom / Bulk' : 'Welcome',
      Status: m.status,
      Delivery: deliveryLabel(m.delivery_state),
      'Sent By': m.sent_by_name ?? '',
      Date: m.created_at ? lagosDateTime(m.created_at) : '',
      Message: m.body,
      'Failure Reason': m.failure_reason ?? '',
    }))
    const ws = XLSX.utils.json_to_sheet(rows)
    const wb = XLSX.utils.book_new()
    XLSX.utils.book_append_sheet(wb, ws, 'SMS History')
    XLSX.writeFile(wb, `GAMYC-SMS-History-${new Date().toISOString().slice(0, 10)}.xlsx`)
  }
  const allOutbox = messages.data?.messages ?? []
  const heldMessagesCount = allOutbox.filter((m) => m.status === 'HELD').length
  const sentMessagesCount = allOutbox.filter((m) => m.status === 'SENT').length
  const deliveredMessagesCount = allOutbox.filter(
    (m) => m.delivery_state === 'DELIVERED'
  ).length
  const failedMessagesCount = allOutbox.filter(
    (m) => m.status === 'FAILED' || m.delivery_state === 'FAILED'
  ).length

  const filteredOutbox = allOutbox.filter((m) => {
    if (historyFilter === 'CUSTOM' && m.kind !== 'EVENT') return false
    if (historyFilter === 'WELCOME' && m.kind && m.kind !== 'WELCOME') return false
    if (historyFilter === 'HELD' && m.status !== 'HELD') return false
    if (historyFilter === 'SENT' && m.status !== 'SENT') return false
    if (
      historyFilter === 'FAILED' &&
      m.status !== 'FAILED' &&
      m.delivery_state !== 'FAILED'
    )
      return false
    const q = historySearch.trim().toLowerCase()
    if (!q) return true
    return (
      `${m.first_name} ${m.last_name}`.toLowerCase().includes(q) ||
      m.recipient.includes(q) ||
      (m.member_code ?? '').toLowerCase().includes(q) ||
      m.body.toLowerCase().includes(q)
    )
  })

  return (
    <ChurchPage
      title='SMS'
      description='Welcome messages, live-send controls, and provider delivery status.'
    >
      <div className='space-y-6'>
        <div className='grid gap-3 sm:grid-cols-2 lg:grid-cols-5'>
          <Card>
            <CardContent className='pt-5'>
              <p className='text-xs text-muted-foreground'>Sent messages</p>
              <p className='mt-1 text-2xl font-semibold tabular-nums'>
                {sentMessagesCount}
              </p>
            </CardContent>
          </Card>
          <Card>
            <CardContent className='pt-5'>
              <p className='text-xs text-muted-foreground'>Delivered messages</p>
              <p className='mt-1 text-2xl font-semibold tabular-nums text-emerald-600 dark:text-emerald-400'>
                {deliveredMessagesCount}
              </p>
            </CardContent>
          </Card>
          <Card>
            <CardContent className='pt-5'>
              <p className='text-xs text-muted-foreground'>Held / Queued</p>
              <p className='mt-1 text-2xl font-semibold tabular-nums text-amber-600 dark:text-amber-400'>
                {heldMessagesCount}
              </p>
            </CardContent>
          </Card>
          <Card>
            <CardContent className='pt-5'>
              <p className='text-xs text-muted-foreground'>Delivery errors</p>
              <p className='mt-1 text-2xl font-semibold tabular-nums text-destructive'>
                {failedMessagesCount}
              </p>
            </CardContent>
          </Card>
          <Card>
            <CardContent className='pt-5'>
              <p className='text-xs text-muted-foreground'>
                Wallet {settings.data?.senderId ? `· ${settings.data.senderId}` : ''}
              </p>
              <p className='mt-1 text-lg font-semibold tabular-nums'>
                {settings.data?.balance ?? (settings.data?.providerConfigured ? 'Connected' : 'Not set')}
              </p>
            </CardContent>
          </Card>
        </div>

        <Card>
          <CardHeader>
            <div className='flex flex-wrap items-center justify-between gap-2'>
              <div>
                <CardTitle className='flex items-center gap-2'>
                  <Send className='size-4' />
                  Send Custom / Bulk SMS
                </CardTitle>
                <CardDescription>
                  Message members, first-timers, consistent attendees, or picked individuals.
                </CardDescription>
              </div>
              <Button
                type='button'
                variant={composerOpen ? 'outline' : 'default'}
                size='sm'
                onClick={() => setComposerOpen((prev) => !prev)}
              >
                <Users className='size-3.5' />
                {composerOpen ? 'Hide composer' : 'Compose SMS'}
              </Button>
            </div>
          </CardHeader>
          {composerOpen && (
            <CardContent>
              <form onSubmit={(e) => void sendCustom(e)} className='space-y-4'>
                <div className='grid gap-3 sm:grid-cols-2'>
                  <div className='space-y-1'>
                    <Label htmlFor='custom-sms-audience'>Audience</Label>
                    <select
                      id='custom-sms-audience'
                      className='flex h-9 w-full rounded-md border border-input bg-background px-3 py-1 text-sm shadow-xs'
                      value={audience}
                      onChange={(e) => {
                        setAudience(
                          e.target.value as
                            | 'ALL'
                            | 'MEMBER'
                            | 'FIRST_TIMER'
                            | 'CONSISTENT'
                            | 'ONCE'
                        )
                        setExcludedIds(new Set())
                      }}
                    >
                      <option value='ALL'>All members &amp; first-timers</option>
                      <option value='MEMBER'>Members only</option>
                      <option value='FIRST_TIMER'>First-timers only</option>
                      <option value='CONSISTENT'>Consistent (2+ services)</option>
                      <option value='ONCE'>Came once (1 service)</option>
                    </select>
                  </div>
                  <div className='space-y-1'>
                    <Label htmlFor='custom-sms-search'>Filter recipients</Label>
                    <Input
                      id='custom-sms-search'
                      placeholder='Search name or code…'
                      value={recipientSearch}
                      onChange={(e) => setRecipientSearch(e.target.value)}
                    />
                  </div>
                </div>

                <div className='space-y-1.5'>
                  <div className='flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground'>
                    <span>
                      {customRecipients.isPending
                        ? 'Loading recipients…'
                        : `${selectedRecipientCount} of ${allRecipients.length} selected`}
                    </span>
                    <div className='flex gap-2'>
                      <button
                        type='button'
                        className='underline hover:text-foreground'
                        onClick={() => setExcludedIds(new Set())}
                      >
                        Select all
                      </button>
                      <button
                        type='button'
                        className='underline hover:text-foreground'
                        onClick={() =>
                          setExcludedIds(new Set(allRecipients.map((r) => r.id)))
                        }
                      >
                        Clear all
                      </button>
                    </div>
                  </div>
                  <div className='max-h-48 divide-y overflow-auto rounded-md border'>
                    {allRecipients.map((r) => {
                      const checked = !excludedIds.has(r.id)
                      return (
                        <label
                          key={r.id}
                          className='flex cursor-pointer items-center justify-between gap-2 px-3 py-2 text-xs hover:bg-muted/40'
                        >
                          <span className='flex items-center gap-2'>
                            <Checkbox
                              checked={checked}
                              onCheckedChange={(val) => {
                                setExcludedIds((prev) => {
                                  const next = new Set(prev)
                                  if (val) next.delete(r.id)
                                  else next.add(r.id)
                                  return next
                                })
                              }}
                            />
                            <span className='font-medium'>
                              {r.first_name} {r.last_name}
                            </span>
                            <span className='font-mono text-muted-foreground'>
                              {r.member_code}
                            </span>
                          </span>
                          <span className='font-mono text-muted-foreground'>
                            {r.phone}
                          </span>
                        </label>
                      )
                    })}
                    {!customRecipients.isPending && allRecipients.length === 0 && (
                      <p className='p-3 text-xs text-muted-foreground'>
                        No recipients with phone numbers matched.
                      </p>
                    )}
                  </div>
                </div>

                <div className='space-y-1.5'>
                  <div className='flex flex-wrap items-center justify-between gap-2'>
                    <Label htmlFor='custom-sms-body'>Message</Label>
                    <div className='flex flex-wrap gap-1.5'>
                      {QUICK_TEMPLATES.map((tpl) => (
                        <Button
                          key={tpl.label}
                          type='button'
                          size='sm'
                          variant='outline'
                          className='h-7 px-2 text-xs'
                          onClick={() => setCustomMessage(tpl.text)}
                        >
                          {tpl.label}
                        </Button>
                      ))}
                    </div>
                  </div>
                  <Textarea
                    id='custom-sms-body'
                    rows={3}
                    maxLength={1530}
                    required
                    placeholder='Hello {firstName}, we are excited to see you this Sunday at GAMYC!'
                    value={customMessage}
                    onChange={(e) => setCustomMessage(e.target.value)}
                  />
                  <div className='flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground'>
                    <span>
                      {customMessage.length} / 1530 chars ·{' '}
                      <strong>{smsSegmentsPerRecipient}</strong> SMS{' '}
                      {smsSegmentsPerRecipient === 1 ? 'page' : 'pages'} per person
                      {selectedRecipientCount > 0 && smsSegmentsPerRecipient > 0
                        ? ` (~${selectedRecipientCount * smsSegmentsPerRecipient} total segments)`
                        : ''}
                    </span>
                    <span>
                      Use <code>{'{firstName}'}</code> to personalize.
                    </span>
                  </div>
                  {customMessage.trim() && firstPreviewRecipient && (
                    <div className='rounded-md border bg-muted/40 p-2.5 text-xs'>
                      <span className='font-semibold text-muted-foreground'>
                        Preview for {firstPreviewRecipient.first_name}:{' '}
                      </span>
                      <span>
                        {customMessage
                          .replaceAll(
                            '{firstName}',
                            firstPreviewRecipient.first_name || 'Friend'
                          )
                          .trim()}
                      </span>
                    </div>
                  )}
                </div>

                <Button
                  type='submit'
                  disabled={
                    busy ||
                    !settings.data?.settings.enabled ||
                    !settings.data?.providerConfigured ||
                    selectedRecipientCount === 0 ||
                    !customMessage.trim()
                  }
                >
                  <Send className='size-4' />
                  Send SMS to {selectedRecipientCount}{' '}
                  {selectedRecipientCount === 1 ? 'person' : 'people'}
                </Button>
              </form>
            </CardContent>
          )}
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>First-timer welcome SMS</CardTitle>
          </CardHeader>
          <CardContent className='space-y-5'>
            {settings.isPending ? (
              <p>Loading SMS settings…</p>
            ) : settings.error ? (
              <p role='alert'>Unable to load SMS settings.</p>
            ) : (
              settings.data && (
                <>
                  <p>
                    {settings.data.settings.enabled
                      ? 'Live SMS is on.'
                      : 'Live SMS is off. No texts will be sent.'}
                  </p>
                  <p className='text-sm text-muted-foreground'>
                    Provider:{' '}
                    {settings.data.providerConfigured
                      ? 'configured'
                      : 'not configured'}{' '}
                    · Worker secret:{' '}
                    {settings.data.schedulerConfigured
                      ? 'configured'
                      : 'not configured'}
                    . Timed messages require an external every-minute scheduler.
                  </p>
                  <form
                    onSubmit={(event) => void save(event)}
                    className='space-y-4'
                  >
                    <div className='space-y-1'>
                      <Label htmlFor='welcome-mode'>Welcome sending mode</Label>
                      <select
                        id='welcome-mode'
                        className='w-full rounded-md border bg-background p-2'
                        value={mode}
                        onChange={(event) =>
                          setDraft({
                            ...current,
                            welcome_mode: event.target
                              .value as Settings['welcome_mode'],
                          })
                        }
                      >
                        <option value='MANUAL'>Manual (default)</option>
                        <option value='IMMEDIATE'>
                          Automatic after enrollment
                        </option>
                        <option value='DAILY'>
                          Automatic at selected daily time
                        </option>
                      </select>
                    </div>
                    <div className='space-y-1'>
                      <Label htmlFor='welcome-time'>
                        Daily time (Africa/Lagos)
                      </Label>
                      <Input
                        id='welcome-time'
                        type='time'
                        value={time}
                        onChange={(event) =>
                          setDraft({
                            ...current,
                            daily_time: event.target.value,
                          })
                        }
                        required
                      />
                    </div>
                    <div className='space-y-1'>
                      <Label htmlFor='welcome-text'>Welcome text</Label>
                      <textarea
                        id='welcome-text'
                        className='min-h-24 w-full rounded-md border bg-background p-2'
                        value={template}
                        onChange={(event) =>
                          setDraft({
                            ...current,
                            welcome_template: event.target.value,
                          })
                        }
                        maxLength={1400}
                        required
                      />
                      <p className='text-xs text-muted-foreground'>
                        Use {'{firstName}'} for the visitor’s name. Message
                        content is fixed when enrolled.
                      </p>
                    </div>
                    <label className='flex items-center gap-2'>
                      <input
                        type='checkbox'
                        checked={enabled}
                        onChange={(event) =>
                          setDraft({
                            ...current,
                            enabled: event.target.checked,
                          })
                        }
                        disabled={
                          !settings.data.providerConfigured ||
                          !settings.data.schedulerConfigured
                        }
                      />{' '}
                      Enable live SMS sending
                    </label>
                    <Button
                      type='submit'
                      disabled={
                        busy ||
                        (enabled &&
                          (!settings.data.providerConfigured ||
                            !settings.data.schedulerConfigured))
                      }
                    >
                      Save SMS settings
                    </Button>
                  </form>
                </>
              )
            )}
            {notice && <p role='status'>{notice}</p>}
          </CardContent>
        </Card>

        <Card>
          <CardHeader className='space-y-3'>
            <div className='flex flex-wrap items-center justify-between gap-2'>
              <div>
                <CardTitle>SMS History &amp; Outbox</CardTitle>
                <CardDescription>
                  Track every welcome and custom SMS sent, delivery status, and sender details.
                </CardDescription>
              </div>
              <div className='flex flex-wrap gap-2'>
                {filteredOutbox.length > 0 && (
                  <Button
                    type='button'
                    size='sm'
                    variant='outline'
                    onClick={exportSmsHistory}
                  >
                    <Download className='size-3.5' />
                    Export Excel
                  </Button>
                )}
                {heldMessagesCount > 0 && (
                  <Button
                    type='button'
                    size='sm'
                    disabled={
                      busy ||
                      !settings.data?.settings.enabled ||
                      !settings.data?.providerConfigured
                    }
                    onClick={() => void sendAllHeld()}
                  >
                    <Send className='size-3.5' />
                    Send all held ({heldMessagesCount})
                  </Button>
                )}
              </div>
            </div>
            <div className='flex flex-wrap items-center justify-between gap-2'>
              <div className='flex flex-wrap gap-1.5'>
                {(
                  [
                    ['ALL', 'All'],
                    ['CUSTOM', 'Custom / Bulk'],
                    ['WELCOME', 'Welcome'],
                    ['HELD', `Held (${heldMessagesCount})`],
                    ['SENT', `Sent (${sentMessagesCount})`],
                    ['FAILED', `Errors (${failedMessagesCount})`],
                  ] as const
                ).map(([key, label]) => (
                  <Button
                    key={key}
                    type='button'
                    size='sm'
                    variant={historyFilter === key ? 'default' : 'outline'}
                    onClick={() => setHistoryFilter(key)}
                  >
                    {label}
                  </Button>
                ))}
              </div>
              <Input
                className='max-w-xs'
                placeholder='Search recipient, phone, or text…'
                value={historySearch}
                onChange={(e) => setHistorySearch(e.target.value)}
              />
            </div>
          </CardHeader>
          <CardContent className='space-y-3'>
            {messages.isPending ? (
              <p>Loading SMS history…</p>
            ) : messages.error ? (
              <p role='alert'>Unable to load messages.</p>
            ) : (
              messages.data &&
              (filteredOutbox.length === 0 ? (
                <p className='text-sm text-muted-foreground'>
                  {allOutbox.length === 0
                    ? 'No welcome messages yet.'
                    : 'No messages match this filter.'}
                </p>
              ) : (
                filteredOutbox.map((message) => {
                  const lastAttempt = message.attempts[0]
                  const isCustom = message.kind === 'EVENT'
                  return (
                    <div
                      className='rounded-md border p-3 text-sm'
                      key={message.id}
                    >
                      <div className='flex flex-wrap items-center justify-between gap-2'>
                        <div className='flex flex-wrap items-center gap-2'>
                          <p className='font-medium'>
                            {message.first_name} {message.last_name}
                          </p>
                          {message.member_code && (
                            <span className='font-mono text-xs text-muted-foreground'>
                              {message.member_code}
                            </span>
                          )}
                          <Badge variant={isCustom ? 'default' : 'secondary'}>
                            {isCustom ? 'Custom / Bulk' : 'Welcome'}
                          </Badge>
                          <Badge variant='outline'>{message.status}</Badge>
                          <Badge variant={deliveryBadge(message.delivery_state)}>
                            {deliveryLabel(message.delivery_state)}
                          </Badge>
                        </div>
                        {message.created_at && (
                          <span className='text-xs text-muted-foreground'>
                            {lagosDateTime(message.created_at)} WAT
                            {message.sent_by_name ? ` · by ${message.sent_by_name}` : ''}
                          </span>
                        )}
                      </div>
                      <p className='mt-1'>
                        {message.recipient} · {message.body}
                      </p>
                      {message.due_at && (
                        <p>Due: {lagosDateTime(message.due_at)} WAT</p>
                      )}
                      {message.failure_reason && (
                        <p>{message.failure_reason}</p>
                      )}
                      {message.attempts.length > 0 && (
                        <p className='text-xs text-muted-foreground'>
                          Attempts: {message.attempts.length}
                          {lastAttempt &&
                            ` · Last: ${lastAttempt.outcome} on ${lagosDateTime(lastAttempt.attempted_at)}`}
                          {lastAttempt?.failure_reason &&
                            ` · ${lastAttempt.failure_reason}`}
                        </p>
                      )}
                      {message.provider_status && (
                        <p className='text-xs text-muted-foreground'>
                          Provider report: {message.provider_status}
                        </p>
                      )}
                      {message.delivery_checked_at && (
                        <p className='text-xs text-muted-foreground'>
                          Delivery checked:{' '}
                          {lagosDateTime(message.delivery_checked_at)}
                        </p>
                      )}
                      <div className='mt-2 flex flex-wrap gap-2'>
                        {message.status === 'HELD' && (
                          <Button
                            type='button'
                            size='sm'
                            disabled={
                              busy ||
                              !settings.data?.settings.enabled ||
                              !settings.data?.providerConfigured
                            }
                            onClick={() => void send(message.id)}
                          >
                            Send now
                          </Button>
                        )}
                        {message.provider_id &&
                          ['SENT', 'FAILED', 'UNCERTAIN'].includes(
                            message.status
                          ) && (
                            <Button
                              type='button'
                              size='sm'
                              variant='outline'
                              aria-label={`Refresh delivery status for ${message.first_name}`}
                              disabled={
                                busy || !settings.data?.providerConfigured
                              }
                              onClick={() => void refresh(message.id)}
                            >
                              <RefreshCw className='size-4' />
                              Refresh status
                            </Button>
                          )}
                        {(message.status === 'FAILED' ||
                          (message.status === 'SENT' &&
                            message.delivery_state === 'FAILED')) && (
                            <Button
                              type='button'
                              size='sm'
                              variant='destructive'
                              aria-label={`Resend SMS to ${message.first_name}`}
                              disabled={
                                busy || !settings.data?.settings.enabled
                              }
                              onClick={() => void resend(message)}
                            >
                              <Send className='size-4' />
                              Resend
                            </Button>
                          )}
                      </div>
                    </div>
                  )
                })
              ))
            )}
          </CardContent>
        </Card>
      </div>
    </ChurchPage>
  )
}
