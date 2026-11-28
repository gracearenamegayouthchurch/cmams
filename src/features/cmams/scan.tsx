import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Link } from '@tanstack/react-router'
import { BrowserQRCodeReader } from '@zxing/browser'
import {
  AlertTriangle,
  Camera,
  CameraOff,
  CheckCircle2,
  Clock,
  Keyboard,
  ScanLine,
  Search,
  UserCheck,
  UserPlus,
  Volume2,
  VolumeX,
  XCircle,
} from 'lucide-react'
import { api } from '@/lib/cmams-api'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { describeScanOutcome, formatStage, stageBadgeClass } from './format'
import { ChurchPage } from './pages'
import { QueryState } from './query-state'
import { createScanLock } from './scan-lock'
import { ServicePicker } from './service-picker'
import { type PaginatedPeople, type Person, type Service } from './types'
import { useDebouncedValue } from './use-debounced-value'

type Outcome = {
  outcome: string
  message?: string
  checked_in_at?: string
  person?: { id?: string; full_name: string; member_code: string }
  active_short_code?: string | null
  already_checked_in?: boolean
}

type RecentScan = Outcome & { id: string; at: string; code: string }

const MANUAL_REASON_PRESETS = [
  'Forgot QR card',
  'Card replaced',
  'Card damaged',
  'Awaiting card',
] as const

const CAMERA_PREF_KEY = 'cmams.scan.camera'

function readCameraPref() {
  try {
    return window.localStorage.getItem(CAMERA_PREF_KEY) === 'on'
  } catch {
    return false
  }
}

function writeCameraPref(on: boolean) {
  try {
    window.localStorage.setItem(CAMERA_PREF_KEY, on ? 'on' : 'off')
  } catch {
    /* Remembering the camera choice is a convenience only. */
  }
}

function formatShortCodeInput(raw: string, previous: string) {
  const cleaned = raw.toUpperCase().replace(/[^0-9A-Z]/g, '').slice(0, 6)
  if (cleaned.length <= 3) {
    if (cleaned.length === 3 && raw.endsWith('-') && previous.length <= raw.length) {
      return `${cleaned}-`
    }
    return cleaned
  }
  return `${cleaned.slice(0, 3)}-${cleaned.slice(3)}`
}

function signal(outcome: string, soundEnabled: boolean) {
  if (!soundEnabled) return
  try {
    const context = new AudioContext()
    const oscillator = context.createOscillator()
    const gain = context.createGain()
    oscillator.type = 'sine'
    oscillator.frequency.value =
      outcome === 'CHECKED_IN'
        ? 880
        : outcome === 'ALREADY_CHECKED_IN'
          ? 520
          : 300
    gain.gain.value = 0.08
    oscillator.connect(gain)
    gain.connect(context.destination)
    oscillator.start()
    oscillator.stop(context.currentTime + 0.12)
    oscillator.onended = () => void context.close()
    navigator.vibrate?.(outcome === 'CHECKED_IN' ? 80 : [50, 60, 50])
  } catch {
    /* Audio and haptics are optional; visual feedback remains authoritative. */
  }
}

export function ScanPage() {
  const queryClient = useQueryClient()
  const services = useQuery({
    queryKey: ['services'],
    queryFn: () => api<{ services: Service[] }>('/api/v1/services'),
  })
  const [serviceId, setServiceId] = useState('')
  const [mobileTab, setMobileTab] = useState<'scan' | 'find'>('scan')
  const [shortCode, setShortCode] = useState('')
  const [cameraOn, setCameraOn] = useState(readCameraPref)
  const [cameraError, setCameraError] = useState('')
  const [soundEnabled, setSoundEnabled] = useState(true)
  const [flashTone, setFlashTone] = useState<'good' | 'duplicate' | 'bad' | null>(null)
  const [overlayVisible, setOverlayVisible] = useState(false)
  const [status, setStatus] = useState<Outcome | null>(null)
  const [recent, setRecent] = useState<RecentScan[]>([])
  const [busy, setBusy] = useState(false)
  const [memberSearch, setMemberSearch] = useState('')
  const [selectedMember, setSelectedMember] = useState<Person | null>(null)
  const [manualReason, setManualReason] = useState('')
  const debouncedSearch = useDebouncedValue(memberSearch)
  const memberResults = useQuery({
    queryKey: ['scan-people', debouncedSearch],
    queryFn: () => api<PaginatedPeople>(
      `/api/v1/people?q=${encodeURIComponent(debouncedSearch)}&page=1&pageSize=10`
    ),
    enabled: debouncedSearch.trim().length > 0,
  })
  const inFlight = useRef(false)
  const video = useRef<HTMLVideoElement>(null)
  const shortCodeRef = useRef<HTMLInputElement>(null)
  const memberSearchRef = useRef<HTMLInputElement>(null)
  const manualReasonRef = useRef<HTMLInputElement>(null)
  const flashTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const overlayTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const cooldown = useRef(createScanLock())
  const wedge = useRef({ text: '', last: 0 })

  const triggerFlash = useCallback((outcome: string) => {
    if (flashTimer.current) clearTimeout(flashTimer.current)
    setFlashTone(
      outcome === 'CHECKED_IN'
        ? 'good'
        : outcome === 'ALREADY_CHECKED_IN'
          ? 'duplicate'
          : 'bad'
    )
    flashTimer.current = setTimeout(() => setFlashTone(null), 700)
    if (overlayTimer.current) clearTimeout(overlayTimer.current)
    setOverlayVisible(true)
    overlayTimer.current = setTimeout(() => setOverlayVisible(false), 2600)
  }, [])

  useEffect(() => {
    return () => {
      if (flashTimer.current) clearTimeout(flashTimer.current)
      if (overlayTimer.current) clearTimeout(overlayTimer.current)
    }
  }, [])
  const openServices =
    services.data?.services.filter((item) => item.status === 'CHECKIN_OPEN') ??
    []
  const selectedOpen = openServices.some((item) => item.id === serviceId)
  const activeId = selectedOpen
    ? serviceId
    : openServices.length === 1
      ? openServices[0].id
      : ''

  const activeService = openServices.find((item) => item.id === activeId)
  const sessionRecordedCount = recent.filter(
    (entry) => entry.outcome === 'CHECKED_IN'
  ).length

  const pushRecent = useCallback((entry: Outcome, code: string) => {
    const stamp = new Date().toLocaleTimeString([], {
      hour: 'numeric',
      minute: '2-digit',
    })
    setRecent((prev) =>
      [
        {
          ...entry,
          id: crypto.randomUUID(),
          at: stamp,
          code,
        },
        ...prev,
      ].slice(0, 6)
    )
  }, [])

  const checkIn = useCallback(
    async (credential: string) => {
      if (!activeId || inFlight.current || !cooldown.current.accept(credential))
        return
      inFlight.current = true
      setBusy(true)
      setStatus(null)
      const displayCode = credential.startsWith('cma://')
        ? 'QR card'
        : credential.toUpperCase()
      try {
        const response = await api<Outcome>(
          `/api/v1/services/${activeId}/check-ins`,
          {
            method: 'POST',
            body: JSON.stringify({ credential, eventId: crypto.randomUUID() }),
          }
        )
        setStatus(response)
        pushRecent(response, displayCode)
        triggerFlash(response.outcome)
        signal(response.outcome, soundEnabled)
        if (response.outcome === 'CHECKED_IN') {
          void queryClient.invalidateQueries({ queryKey: ['dashboard'] })
          void queryClient.invalidateQueries({ queryKey: ['analytics'] })
        }
      } catch (error) {
        cooldown.current.release(credential)
        const failure: Outcome = {
          outcome: 'NETWORK_ERROR',
          message:
            error instanceof Error
              ? error.message
              : 'Connection failed. Try again.',
        }
        setStatus(failure)
        pushRecent(failure, displayCode)
        triggerFlash('NETWORK_ERROR')
      } finally {
        inFlight.current = false
        setBusy(false)
      }
    },
    [activeId, pushRecent, queryClient, soundEnabled, triggerFlash]
  )

  useEffect(() => {
    if (!cameraOn || !activeId || !video.current) return
    const videoElement = video.current
    let cancelled = false
    let controls: { stop: () => void } | undefined
    const reader = new BrowserQRCodeReader(undefined, {
      delayBetweenScanAttempts: 100,
    })
    const onScan = (result: { getText: () => string } | undefined) => {
      if (!cancelled && result) void checkIn(result.getText())
    }
    void reader
      .decodeFromConstraints(
        {
          video: {
            facingMode: { ideal: 'environment' },
            width: { ideal: 1280 },
            height: { ideal: 720 },
          },
        },
        videoElement,
        onScan
      )
      .catch(() =>
        reader.decodeFromVideoDevice(undefined, videoElement, onScan)
      )
      .then((value) => {
        if (cancelled) value.stop()
        else controls = value
      })
      .catch(() => {
        if (!cancelled) {
          setCameraError(
            'Camera access is unavailable. Allow camera permissions in your browser, or enter the 6-character card code below.'
          )
          setCameraOn(false)
          writeCameraPref(false)
        }
      })
    return () => {
      cancelled = true
      controls?.stop()
      if (videoElement.srcObject instanceof MediaStream)
        videoElement.srcObject.getTracks().forEach((track) => track.stop())
    }
  }, [cameraOn, activeId, checkIn])

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (
        event.target instanceof HTMLInputElement ||
        event.target instanceof HTMLTextAreaElement ||
        event.ctrlKey ||
        event.altKey ||
        event.metaKey
      )
        return
      const now = performance.now()
      if (event.key === 'Enter') {
        if (
          /^(?:[0-9A-Z]{3}-?[0-9A-Z]{3}|cma:\/\/v1\/[a-zA-Z0-9_-]{22})$/.test(
            wedge.current.text
          )
        )
          void checkIn(wedge.current.text)
        wedge.current.text = ''
        return
      }
      if (event.key.length !== 1) return
      if (now - wedge.current.last > 40) wedge.current.text = ''
      wedge.current.text += event.key
      if (wedge.current.text.length > 200) wedge.current.text = ''
      wedge.current.last = now
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [checkIn])

  function submit(event: FormEvent) {
    event.preventDefault()
    if (shortCode.trim()) {
      void checkIn(shortCode.trim())
      setShortCode('')
      shortCodeRef.current?.focus()
    }
  }

  async function performManualCheckin(
    target: { id: string; full_name: string; member_code: string },
    reason: string,
    recentLabel: string,
    options?: {
      clearSelection?: boolean
      preserveRevokedRecovery?: { active_short_code?: string | null }
    }
  ) {
    const trimmedReason = reason.trim()
    if (!activeId || trimmedReason.length < 3 || busy || inFlight.current) return
    inFlight.current = true
    setBusy(true)
    setStatus(null)
    const personSummary = {
      id: target.id,
      full_name: target.full_name,
      member_code: target.member_code,
    }
    try {
      const response = await api<Outcome>(
        `/api/v1/services/${activeId}/manual-check-ins`,
        {
          method: 'POST',
          body: JSON.stringify({
            personId: target.id,
            eventId: crypto.randomUUID(),
            reason: trimmedReason,
          }),
        }
      )
      const enriched: Outcome = {
        ...response,
        ...(response.outcome === 'CHECKED_IN' ||
        response.outcome === 'ALREADY_CHECKED_IN'
          ? { person: personSummary }
          : {}),
      }
      setStatus(enriched)
      pushRecent(enriched, recentLabel)
      triggerFlash(response.outcome)
      signal(response.outcome, soundEnabled)
      if (response.outcome === 'CHECKED_IN') {
        if (options?.clearSelection) {
          setManualReason('')
          setSelectedMember(null)
          setMemberSearch('')
          memberSearchRef.current?.focus()
        }
        await queryClient.invalidateQueries({ queryKey: ['scan-people'] })
        void queryClient.invalidateQueries({ queryKey: ['dashboard'] })
        void queryClient.invalidateQueries({ queryKey: ['analytics'] })
      }
    } catch (error) {
      const failure: Outcome = {
        outcome: 'NETWORK_ERROR',
        message:
          error instanceof Error
            ? error.message
            : 'Check-in failed. Try again.',
        ...(options?.preserveRevokedRecovery
          ? {
              person: personSummary,
              active_short_code:
                options.preserveRevokedRecovery.active_short_code,
            }
          : {}),
      }
      setStatus(failure)
      pushRecent(failure, recentLabel)
      triggerFlash('NETWORK_ERROR')
    } finally {
      inFlight.current = false
      setBusy(false)
    }
  }

  async function manualCheckin(event: FormEvent) {
    event.preventDefault()
    if (!selectedMember) return
    await performManualCheckin(
      {
        id: selectedMember.id,
        full_name: `${selectedMember.first_name} ${selectedMember.last_name}`,
        member_code: selectedMember.member_code,
      },
      manualReason,
      'Manual lookup',
      { clearSelection: true }
    )
  }

  const good = status?.outcome === 'CHECKED_IN'
  const revokedAlreadyCheckedIn =
    status?.outcome === 'CARD_REVOKED' && Boolean(status.already_checked_in)
  const duplicate =
    status?.outcome === 'ALREADY_CHECKED_IN' || revokedAlreadyCheckedIn
  const canRecoverRevoked =
    Boolean(activeId) &&
    Boolean(status?.person?.id) &&
    !revokedAlreadyCheckedIn &&
    (status?.outcome === 'CARD_REVOKED' ||
      (status?.outcome === 'NETWORK_ERROR' &&
        status.active_short_code !== undefined))
  const statusCopy = status
    ? revokedAlreadyCheckedIn
      ? {
          heading: 'Already checked in',
          detail:
            'Already recorded for this service (this old card was replaced).',
        }
      : describeScanOutcome(status.outcome, status.message)
    : null

  return (
    <ChurchPage
      title='Check-in'
      description='Scan a member QR card, enter its code, or find a member who forgot their card.'
    >
      <div className='space-y-6'>
        <QueryState
          loading={services.isPending}
          error={services.error}
          onRetry={() => void services.refetch()}
        />

        {services.data && (
          <div className='space-y-4'>
            <div className='flex flex-wrap items-end justify-between gap-4 rounded-xl border bg-card p-4 shadow-2xs'>
              <ServicePicker
                activeOnly
                label='Open service'
                services={services.data.services}
                value={activeId}
                onChange={(id) => {
                  setServiceId(id)
                  setStatus(null)
                }}
              />
              {activeService && (
                <div className='flex flex-wrap items-center gap-2.5 text-xs text-muted-foreground'>
                  <Badge
                    variant='outline'
                    className='border-emerald-200 bg-emerald-50 text-emerald-800 dark:border-emerald-800/70 dark:bg-emerald-950/50 dark:text-emerald-200'
                  >
                    <span
                      className='mr-1.5 inline-block size-1.5 rounded-full bg-emerald-500'
                      aria-hidden='true'
                    />
                    Open
                  </Badge>
                  {(activeService.attendance_count !== undefined ||
                    sessionRecordedCount > 0) && (
                    <span className='tabular-nums'>
                      {activeService.attendance_count !== undefined
                        ? `${activeService.attendance_count + sessionRecordedCount} recorded`
                        : `${sessionRecordedCount} recorded this session`}
                    </span>
                  )}
                  <Button
                    type='button'
                    variant='ghost'
                    size='sm'
                    className='h-7 gap-1.5 px-2 text-xs text-muted-foreground hover:text-foreground'
                    aria-pressed={!soundEnabled}
                    onClick={() => setSoundEnabled((enabled) => !enabled)}
                  >
                    {soundEnabled ? (
                      <>
                        <Volume2 className='size-3.5' aria-hidden='true' />
                        Sound on
                      </>
                    ) : (
                      <>
                        <VolumeX className='size-3.5' aria-hidden='true' />
                        Muted
                      </>
                    )}
                  </Button>
                </div>
              )}
            </div>
            {openServices.length > 1 && !activeId && (
              <div className='flex items-start gap-3 rounded-xl border border-amber-500/35 bg-amber-50/70 p-4 text-sm dark:bg-amber-950/30'>
                <AlertTriangle
                  className='mt-0.5 size-5 shrink-0 text-amber-600 dark:text-amber-400'
                  aria-hidden='true'
                />
                <div>
                  <p className='font-medium'>
                    Choose the service you are checking into
                  </p>
                  <p className='mt-0.5 text-muted-foreground'>
                    More than one check-in is open. Pick the correct service
                    above before scanning.
                  </p>
                </div>
              </div>
            )}
            {openServices.length === 0 && (
              <div className='flex flex-wrap items-center justify-between gap-3 rounded-xl border border-amber-500/35 bg-amber-50/70 p-4 text-sm dark:bg-amber-950/30'>
                <div className='flex items-start gap-3'>
                  <AlertTriangle
                    className='mt-0.5 size-5 shrink-0 text-amber-600 dark:text-amber-400'
                    aria-hidden='true'
                  />
                  <div>
                    <p className='font-medium'>
                      No service is open for check-in
                    </p>
                    <p className='mt-0.5 text-muted-foreground'>
                      Open a scheduled service on the Services page before
                      scanning arrivals.
                    </p>
                  </div>
                </div>
                <Button variant='outline' size='sm' asChild>
                  <Link to='/services'>Go to Services</Link>
                </Button>
              </div>
            )}
          </div>
        )}

        {status && statusCopy && (
          <div
            role='status'
            aria-live='assertive'
            className={`sticky top-2 z-20 flex items-start gap-3.5 rounded-xl border p-4 shadow-md backdrop-blur-sm ${
              good
                ? 'border-emerald-500/60 bg-emerald-50/95 text-emerald-950 dark:bg-emerald-950/90 dark:text-emerald-100'
                : duplicate
                  ? 'border-amber-500/60 bg-amber-50/95 text-amber-950 dark:bg-amber-950/90 dark:text-amber-100'
                  : 'border-rose-500/60 bg-rose-50/95 text-rose-950 dark:bg-rose-950/90 dark:text-rose-100'
            }`}
          >
            {good ? (
              <CheckCircle2
                className='mt-0.5 size-6 shrink-0 text-emerald-600 dark:text-emerald-400'
                aria-hidden='true'
              />
            ) : duplicate ? (
              <Clock
                className='mt-0.5 size-6 shrink-0 text-amber-600 dark:text-amber-400'
                aria-hidden='true'
              />
            ) : (
              <XCircle
                className='mt-0.5 size-6 shrink-0 text-rose-600 dark:text-rose-400'
                aria-hidden='true'
              />
            )}
            <div className='min-w-0 flex-1 space-y-2'>
              <div>
                <p className='text-lg leading-snug font-semibold'>
                  {statusCopy.heading}
                </p>
                <p className='mt-0.5 text-sm opacity-90'>
                  {status.person
                    ? `${status.person.full_name} · ${status.person.member_code}`
                    : statusCopy.detail}
                </p>
                {status.outcome === 'CARD_REVOKED' && status.person && (
                  <p className='mt-1 text-xs opacity-85'>
                    {revokedAlreadyCheckedIn
                      ? statusCopy.detail
                      : status.active_short_code
                        ? `Old card was replaced (current code: ${status.active_short_code}).`
                        : 'This card was revoked. You can still check them in right here.'}
                  </p>
                )}
                {status.outcome === 'NETWORK_ERROR' &&
                  status.person &&
                  status.message && (
                    <p className='mt-1 text-xs opacity-85'>{status.message}</p>
                  )}
              </div>
              {canRecoverRevoked && status.person?.id && (
                <div className='flex flex-wrap items-center gap-2 pt-0.5'>
                  <Button
                    type='button'
                    size='sm'
                    disabled={busy}
                    onClick={() => {
                      const targetId = status.person?.id
                      if (!targetId || !status.person) return
                      const reason = status.active_short_code
                        ? 'Card replaced'
                        : 'Revoked card'
                      void performManualCheckin(
                        {
                          id: targetId,
                          full_name: status.person.full_name,
                          member_code: status.person.member_code,
                        },
                        reason,
                        'Revoked card recovery',
                        {
                          preserveRevokedRecovery: {
                            active_short_code: status.active_short_code ?? null,
                          },
                        }
                      )
                    }}
                  >
                    <UserCheck className='size-4' />
                    {busy ? 'Checking in…' : 'Check in without card'}
                  </Button>
                  <span className='text-xs opacity-75'>
                    Logs reason:{' '}
                    {status.active_short_code
                      ? 'Card replaced'
                      : 'Revoked card'}
                  </span>
                </div>
              )}
            </div>
          </div>
        )}

        <div
          role='tablist'
          aria-label='Check-in mode'
          className='grid grid-cols-2 rounded-lg bg-muted p-1 md:hidden'
        >
          <button
            type='button'
            role='tab'
            aria-selected={mobileTab === 'scan'}
            onClick={() => {
              setMobileTab('scan')
              setCameraOn(readCameraPref())
            }}
            className={`inline-flex items-center justify-center gap-2 rounded-md px-3 py-2 text-sm font-medium transition-colors ${
              mobileTab === 'scan'
                ? 'bg-background text-foreground shadow-2xs'
                : 'text-muted-foreground hover:text-foreground'
            }`}
          >
            <ScanLine className='size-4' aria-hidden='true' />
            Scan card
          </button>
          <button
            type='button'
            role='tab'
            aria-selected={mobileTab === 'find'}
            onClick={() => {
              setMobileTab('find')
              setCameraOn(false)
              requestAnimationFrame(() => memberSearchRef.current?.focus())
            }}
            className={`inline-flex items-center justify-center gap-2 rounded-md px-3 py-2 text-sm font-medium transition-colors ${
              mobileTab === 'find'
                ? 'bg-background text-foreground shadow-2xs'
                : 'text-muted-foreground hover:text-foreground'
            }`}
          >
            <Search className='size-4' aria-hidden='true' />
            Find member
          </button>
        </div>

        <div className='grid gap-6 md:grid-cols-[minmax(0,1.1fr)_minmax(0,0.9fr)]'>
          <Card
            className={`h-fit overflow-hidden ${mobileTab === 'find' ? 'hidden md:block' : ''}`}
          >
            <CardContent className='space-y-5 pt-6'>
              <div
                className={`relative flex min-h-[260px] items-center justify-center overflow-hidden rounded-xl bg-slate-950 text-sky-300 transition-shadow duration-200 sm:min-h-[340px] ${
                  flashTone === 'good'
                    ? 'ring-4 ring-emerald-400'
                    : flashTone === 'duplicate'
                      ? 'ring-4 ring-amber-400'
                      : flashTone === 'bad'
                        ? 'ring-4 ring-rose-500'
                        : ''
                }`}
              >
                <video
                  ref={video}
                  muted
                  playsInline
                  autoPlay
                  className={`absolute inset-0 size-full object-cover ${cameraOn ? '' : 'hidden'}`}
                  aria-label='QR camera view'
                />
                <div className='absolute top-3 left-3 z-10'>
                  <Badge
                    variant='secondary'
                    className='border-white/15 bg-slate-900/80 text-xs text-slate-200 backdrop-blur'
                  >
                    {cameraOn ? 'Camera active' : 'Camera paused'}
                  </Badge>
                </div>
                {!cameraOn && (
                  <div className='relative px-6 text-center'>
                    <ScanLine className='mx-auto size-12 opacity-75' />
                    <p className='mt-3 text-sm font-medium text-slate-200'>
                      Ready to scan
                    </p>
                    <p className='mt-1 text-xs text-slate-400'>
                      Start the camera to scan QR cards, or type the card code
                      below.
                    </p>
                  </div>
                )}
                {cameraOn && (
                  <div
                    aria-hidden='true'
                    className='pointer-events-none relative size-48 rounded-2xl border-2 border-sky-400 shadow-[0_0_0_9999px_rgba(2,6,23,0.45)] sm:size-56'
                  />
                )}
                {status && statusCopy && (
                  <div
                    aria-hidden='true'
                    className={`pointer-events-none absolute inset-x-3 bottom-3 z-10 flex items-center gap-3 rounded-xl px-4 py-3 text-white shadow-lg transition-opacity duration-300 ${
                      overlayVisible ? 'opacity-100' : 'opacity-0'
                    } ${
                      good
                        ? 'bg-emerald-600/95'
                        : duplicate
                          ? 'bg-amber-600/95'
                          : 'bg-rose-600/95'
                    }`}
                  >
                    {good ? (
                      <CheckCircle2 className='size-8 shrink-0' />
                    ) : duplicate ? (
                      <Clock className='size-8 shrink-0' />
                    ) : (
                      <XCircle className='size-8 shrink-0' />
                    )}
                    <div className='min-w-0'>
                      <p className='truncate text-xl leading-tight font-bold sm:text-2xl'>
                        {status.person?.full_name ??
                          (good ? 'Welcome' : 'Declined')}
                      </p>
                      {!good && (
                        <p className='text-xs font-medium opacity-90'>
                          {duplicate ? 'Already here' : 'Needs attention'}
                        </p>
                      )}
                    </div>
                  </div>
                )}
              </div>

              {cameraError && (
                <p role='alert' className='text-sm text-destructive'>
                  {cameraError}
                </p>
              )}

              <div className='flex flex-wrap items-center gap-3'>
                <Button
                  type='button'
                  disabled={!activeId}
                  variant={cameraOn ? 'outline' : 'default'}
                  className='w-full sm:w-auto'
                  onClick={() => {
                    setCameraError('')
                    const next = !cameraOn
                    writeCameraPref(next)
                    setCameraOn(next)
                  }}
                >
                  {cameraOn ? (
                    <>
                      <CameraOff className='size-4' />
                      Stop camera
                    </>
                  ) : (
                    <>
                      <Camera className='size-4' />
                      Start camera
                    </>
                  )}
                </Button>
              </div>

              <div className='border-t pt-5'>
                <form onSubmit={submit} className='space-y-2'>
                  <Label htmlFor='short-code'>Type the card code</Label>
                  <div className='flex flex-wrap gap-2'>
                    <Input
                      ref={shortCodeRef}
                      id='short-code'
                      value={shortCode}
                      onChange={(event) =>
                        setShortCode((prev) =>
                          formatShortCodeInput(event.target.value, prev)
                        )
                      }
                      placeholder='9K4-M7X'
                      maxLength={7}
                      autoComplete='off'
                      className='max-w-[220px] font-mono tracking-wider uppercase'
                    />
                    <Button
                      type='submit'
                      disabled={!activeId || busy || !shortCode.trim()}
                    >
                      <Keyboard className='size-4' />
                      {busy ? 'Checking…' : 'Check in'}
                    </Button>
                  </div>
                  <p className='text-xs text-muted-foreground'>
                    Using a handheld scanner? Just scan; it works while this
                    page is open.
                  </p>
                </form>
              </div>
            </CardContent>
          </Card>

          <div className='space-y-6'>
            <Card className={mobileTab === 'scan' ? 'hidden md:block' : ''}>
              <CardHeader>
                <CardTitle>Find member</CardTitle>
                <CardDescription>
                  Search by name, phone, member code, or card code to check in
                  without a working card.
                </CardDescription>
              </CardHeader>
              <CardContent className='space-y-4'>
                <div className='space-y-1.5'>
                  <Label htmlFor='scan-member-search'>
                    Search by name or phone
                  </Label>
                  <Input
                    ref={memberSearchRef}
                    id='scan-member-search'
                    value={memberSearch}
                    autoComplete='off'
                    placeholder='Name, phone, member code, or card code'
                    onChange={(event) => {
                      setMemberSearch(event.target.value)
                      setSelectedMember(null)
                      setStatus(null)
                    }}
                  />
                </div>
                {memberSearch.trim() &&
                  (memberSearch !== debouncedSearch ||
                  memberResults.isFetching ? (
                    <p
                      role='status'
                      className='text-sm text-muted-foreground'
                    >
                      Searching members…
                    </p>
                  ) : memberResults.error ? (
                    <p role='alert' className='text-sm text-destructive'>
                      Search failed. Try again.
                    </p>
                  ) : !memberResults.data?.people.length ? (
                    <div className='flex flex-wrap items-center justify-between gap-2 rounded-lg border border-dashed p-3 text-sm'>
                      <p className='text-muted-foreground'>
                        No matching profiles found.
                      </p>
                      <Button variant='outline' size='sm' asChild>
                        <Link
                          to='/desk'
                          search={{ q: memberSearch.trim() } as never}
                        >
                          <UserPlus className='size-3.5' />
                          Register at Desk
                        </Link>
                      </Button>
                    </div>
                  ) : (
                    <div className='space-y-2'>
                      {memberResults.data.people.map((person) => (
                        <div
                          key={person.id}
                          className='flex items-center justify-between gap-2 rounded-lg border p-2.5 text-sm transition-colors hover:bg-muted/40'
                        >
                          <button
                            type='button'
                            aria-pressed={selectedMember?.id === person.id}
                            onClick={() => {
                              setSelectedMember(person)
                              setStatus(null)
                              requestAnimationFrame(() =>
                                manualReasonRef.current?.focus()
                              )
                            }}
                            className='min-w-0 flex-1 rounded px-1 py-0.5 text-left aria-pressed:font-medium'
                          >
                            <div className='flex flex-wrap items-center gap-2'>
                              <span className='font-semibold'>
                                {person.first_name} {person.last_name}
                              </span>
                              <span className='font-mono text-xs text-muted-foreground'>
                                {person.member_code}
                              </span>
                              {person.lifecycle_stage && (
                                <Badge
                                  variant='outline'
                                  className={stageBadgeClass(
                                    person.lifecycle_stage
                                  )}
                                >
                                  {formatStage(person.lifecycle_stage)}
                                </Badge>
                              )}
                            </div>
                            <span className='mt-0.5 block text-xs text-muted-foreground'>
                              Phone: {person.phone ?? 'Not provided'}
                            </span>
                          </button>
                          <Button
                            type='button'
                            size='sm'
                            variant='secondary'
                            disabled={!activeId || busy}
                            onClick={() =>
                              void performManualCheckin(
                                {
                                  id: person.id,
                                  full_name: `${person.first_name} ${person.last_name}`,
                                  member_code: person.member_code,
                                },
                                'Forgot QR card',
                                'Manual lookup',
                                { clearSelection: true }
                              )
                            }
                          >
                            <UserCheck className='size-3.5' />
                            Quick check-in
                          </Button>
                        </div>
                      ))}
                    </div>
                  ))}
                {selectedMember && (
                  <form
                    className='space-y-3 rounded-lg border bg-muted/20 p-3.5'
                    onSubmit={(event) => void manualCheckin(event)}
                  >
                    <p className='text-sm font-medium'>
                      Selected: {selectedMember.first_name}{' '}
                      {selectedMember.last_name} ({selectedMember.member_code})
                    </p>
                    <div className='space-y-2'>
                      <p className='text-xs font-medium text-muted-foreground'>
                        No card? Tap the reason to check them in.
                      </p>
                      <div className='grid grid-cols-2 gap-2'>
                        {MANUAL_REASON_PRESETS.map((preset) => (
                          <Button
                            key={preset}
                            type='button'
                            variant='outline'
                            disabled={!activeId || busy}
                            onClick={() =>
                              void performManualCheckin(
                                {
                                  id: selectedMember.id,
                                  full_name: `${selectedMember.first_name} ${selectedMember.last_name}`,
                                  member_code: selectedMember.member_code,
                                },
                                preset,
                                'Manual lookup',
                                { clearSelection: true }
                              )
                            }
                          >
                            {preset}
                          </Button>
                        ))}
                      </div>
                    </div>
                    <div className='space-y-1.5 border-t pt-3'>
                      <Label htmlFor='scan-manual-reason'>
                        Reason for manual check-in
                      </Label>
                      <Input
                        ref={manualReasonRef}
                        id='scan-manual-reason'
                        maxLength={500}
                        value={manualReason}
                        onChange={(event) =>
                          setManualReason(event.target.value)
                        }
                        placeholder='Or type another reason'
                      />
                    </div>
                    <div className='flex flex-wrap items-center gap-2'>
                      <Button
                        type='submit'
                        disabled={
                          !activeId || busy || manualReason.trim().length < 3
                        }
                      >
                        {busy ? 'Checking…' : 'Check in without card'}
                      </Button>
                    </div>
                    {!activeId && (
                      <p className='text-sm text-muted-foreground'>
                        Open a service before checking in.
                      </p>
                    )}
                  </form>
                )}
              </CardContent>
            </Card>

            {recent.length > 0 && (
              <Card>
                <CardHeader className='pb-3'>
                  <CardTitle className='text-sm font-medium text-muted-foreground'>
                    Recent check-ins (this session)
                  </CardTitle>
                </CardHeader>
                <CardContent className='divide-y text-sm'>
                  {recent.map((entry) => {
                    const entryLabel =
                      entry.outcome === 'CHECKED_IN'
                        ? 'Recorded'
                        : entry.outcome === 'ALREADY_CHECKED_IN'
                          ? 'Duplicate'
                          : 'Declined'
                    const entryBadge =
                      entry.outcome === 'CHECKED_IN'
                        ? 'border-emerald-200 bg-emerald-50 text-emerald-800 dark:border-emerald-800/70 dark:bg-emerald-950/50 dark:text-emerald-200'
                        : entry.outcome === 'ALREADY_CHECKED_IN'
                          ? 'border-amber-200 bg-amber-50 text-amber-800 dark:border-amber-800/70 dark:bg-amber-950/50 dark:text-amber-200'
                          : 'border-rose-200 bg-rose-50 text-rose-800 dark:border-rose-800/70 dark:bg-rose-950/50 dark:text-rose-200'
                    return (
                      <div
                        key={entry.id}
                        className='flex items-center justify-between gap-3 py-2.5 first:pt-0 last:pb-0'
                      >
                        <div className='min-w-0'>
                          <p className='truncate font-medium'>
                            {entry.person
                              ? `${entry.person.full_name} (${entry.person.member_code})`
                              : entry.code}
                          </p>
                          <p className='truncate font-mono text-xs text-muted-foreground'>
                            {entry.code}
                          </p>
                        </div>
                        <div className='flex shrink-0 items-center gap-2.5'>
                          <Badge variant='outline' className={entryBadge}>
                            {entryLabel}
                          </Badge>
                          <span className='text-xs text-muted-foreground tabular-nums'>
                            {entry.at}
                          </span>
                        </div>
                      </div>
                    )
                  })}
                </CardContent>
              </Card>
            )}
          </div>
        </div>
      </div>
    </ChurchPage>
  )
}
