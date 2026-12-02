import { z } from 'zod'
import type pg from 'pg'
import { normalizePhone } from './phone.js'
import { deliveredValues, failedValues } from './sms-delivery-status.js'

type Db = Pick<pg.Pool, 'query'>
type SmsClient = Pick<pg.PoolClient, 'query'>
export const smsSettingsInput = z.object({
  enabled: z.boolean(),
  welcomeMode: z.enum(['MANUAL', 'IMMEDIATE', 'DAILY']),
  dailyTime: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/),
  welcomeTemplate: z.string().trim().min(1).max(1400),
}).strict().refine((value) => !/\{(?!firstName\})[^{}]*\}/.test(value.welcomeTemplate), { path: ['welcomeTemplate'], message: 'Only {firstName} is supported' })

export type SmsSettings = { enabled: boolean; welcome_mode: 'MANUAL' | 'IMMEDIATE' | 'DAILY'; daily_time: string; welcome_template: string }
export type DeliveryState = 'PENDING' | 'DELIVERED' | 'FAILED'
export class SmsError extends Error {
  constructor(message: string, readonly status: number) { super(message) }
}

export function deliveryState(status: string): DeliveryState {
  const value = status.trim().toLowerCase()
  if (deliveredValues.has(value)) return 'DELIVERED'
  if (failedValues.has(value)) return 'FAILED'
  return 'PENDING'
}

export function nextWelcomeTime(now: Date, time: string): Date {
  if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(time)) throw new Error('Invalid daily time')
  const [hour, minute] = time.split(':').map(Number)
  // Africa/Lagos has a fixed UTC+01:00 offset; use UTC calendar arithmetic.
  const local = new Date(now.getTime() + 3_600_000)
  const due = new Date(Date.UTC(local.getUTCFullYear(), local.getUTCMonth(), local.getUTCDate(), hour - 1, minute))
  if (due <= now) due.setUTCDate(due.getUTCDate() + 1)
  return due
}

export function renderWelcome(template: string, firstName: string): string {
  if (/\{[^{}]+\}/.test(template.replaceAll('{firstName}', ''))) throw new Error('Unsupported SMS placeholder')
  const body = template.replaceAll('{firstName}', firstName).trim()
  if (!body || body.length > 1530) throw new Error('SMS body exceeds 1530 characters')
  return body
}

export async function getSmsSettings(db: Db): Promise<SmsSettings> {
  const result = await db.query('SELECT enabled,welcome_mode,daily_time,welcome_template FROM sms_settings WHERE id=true')
  if (!result.rows[0]) throw new Error('SMS migration is not applied')
  return result.rows[0] as SmsSettings
}

export async function updateSmsSettings(db: Db, input: unknown, actor: string) {
  const settings = smsSettingsInput.parse(input)
  const result = await db.query(`UPDATE sms_settings SET enabled=$1,welcome_mode=$2,daily_time=$3,welcome_template=$4,
    updated_at=now(),updated_by_staff_id=$5 WHERE id=true RETURNING enabled,welcome_mode,daily_time,welcome_template`,
  [settings.enabled, settings.welcomeMode, settings.dailyTime, settings.welcomeTemplate, actor])
  return result.rows[0] as SmsSettings
}

export async function queueWelcome(client: SmsClient, personId: string, phone: string | null, firstName: string) {
  if (!phone) return
  const recipient = normalizePhone(phone)
  if (!/^\+[1-9]\d{7,14}$/.test(recipient)) return
  const settings = await getSmsSettings(client)
  const held = !settings.enabled || settings.welcome_mode === 'MANUAL'
  const due = settings.welcome_mode === 'DAILY' ? nextWelcomeTime(new Date(), settings.daily_time) : new Date()
  await client.query(`INSERT INTO sms_outbox(kind,person_id,recipient,body,status,due_at)
    VALUES('WELCOME',$1,$2,$3,$4,$5) ON CONFLICT DO NOTHING`,
  [personId, recipient.slice(1), renderWelcome(settings.welcome_template, firstName), held ? 'HELD' : 'PENDING', held ? null : due])
}

export async function listWelcomeMessages(db: Db) {
  const result = await db.query(`SELECT o.id,o.kind,o.person_id,p.member_code,p.first_name,p.last_name,o.recipient,o.body,o.status,
    o.delivery_state,o.provider_status,o.delivery_checked_at,o.due_at,o.created_at,o.finished_at,o.failure_reason,o.provider_id,
    s.full_name AS sent_by_name,
    COALESCE((SELECT json_agg(json_build_object('outcome',a.outcome,'attempted_at',a.attempted_at,'failure_reason',a.failure_reason)
      ORDER BY a.attempted_at DESC) FROM sms_attempts a WHERE a.outbox_id=o.id),'[]'::json) AS attempts
    FROM sms_outbox o
    JOIN people p ON p.id=o.person_id
    LEFT JOIN staff_users s ON s.id=o.created_by_staff_id
    ORDER BY o.created_at DESC LIMIT 200`)
  return result.rows
}

type Job = { id: string; recipient: string; body: string; provider_id?: string | null }
type Sender = (to: string, body: string) => Promise<{ id?: string }>

async function recordAttempt(db: Db, job: Job, actor: string | null, outcome: 'SENT' | 'FAILED' | 'UNCERTAIN', providerId?: string, reason?: string) {
  await db.query(`INSERT INTO sms_attempts(outbox_id,attempted_by_staff_id,recipient,body,provider_id,outcome,failure_reason)
    VALUES($1,$2,$3,$4,$5,$6,$7)`, [job.id, actor, job.recipient, job.body, providerId ?? null, outcome, reason ?? null])
}

async function deliver(db: Db, job: Job, send: Sender, actor: string | null = null) {
  try {
    const result = await send(job.recipient, job.body)
    await recordAttempt(db, job, actor, 'SENT', result.id)
    await db.query("UPDATE sms_outbox SET status='SENT',provider_id=$2,delivery_state='PENDING',finished_at=now() WHERE id=$1 AND status='PROCESSING'", [job.id, result.id ?? null])
    return 'SENT'
  } catch (error) {
    // A timeout or transport error may mean the provider accepted the SMS: never automatically resend.
    const rejected = error instanceof SmsError && error.status === 422
    const reason = rejected
      ? error.message || 'Provider rejected message'
      : 'Delivery outcome unknown; review provider dashboard'
    await recordAttempt(db, job, actor, rejected ? 'FAILED' : 'UNCERTAIN', undefined, reason)
    await db.query("UPDATE sms_outbox SET status=$2,failure_reason=$3,delivery_state=$4,finished_at=now() WHERE id=$1 AND status='PROCESSING'",
      [job.id, rejected ? 'FAILED' : 'UNCERTAIN', reason, rejected ? 'FAILED' : 'PENDING'])
    return rejected ? 'FAILED' : 'UNCERTAIN'
  }
}

export async function sendManualWelcome(db: Db, id: string, send: Sender) {
  const uuid = z.uuid().parse(id)
  const settings = await getSmsSettings(db)
  if (!settings.enabled) throw new SmsError('Live SMS is disabled in admin settings', 409)
  const claimed = await db.query(`UPDATE sms_outbox SET status='PROCESSING',claimed_at=now()
    WHERE id=$1 AND kind='WELCOME' AND status='HELD'
    RETURNING id,recipient,body`, [uuid])
  if (!claimed.rows[0]) throw new SmsError('Message is no longer available for manual sending', 409)
  return deliver(db, claimed.rows[0] as Job, send)
}

export async function sendImmediateWelcome(db: Db, personId: string, send: Sender) {
  const settings = await getSmsSettings(db)
  if (!settings.enabled || settings.welcome_mode !== 'IMMEDIATE') return 'SKIPPED'
  const claimed = await db.query(`UPDATE sms_outbox SET status='PROCESSING',claimed_at=now()
    WHERE person_id=$1 AND kind='WELCOME' AND status='PENDING' AND due_at<=now()
    RETURNING id,recipient,body`, [personId])
  return claimed.rows[0] ? deliver(db, claimed.rows[0] as Job, send) : 'SKIPPED'
}

export async function processSmsOutbox(db: Db, send: Sender) {
  const settings = await getSmsSettings(db)
  if (!settings.enabled || settings.welcome_mode === 'MANUAL') return { processed: 0 }
  // Unfinished claims require human review: a crashed worker may already have sent them.
  await db.query(`UPDATE sms_outbox SET status='UNCERTAIN',failure_reason='Worker interrupted; review provider dashboard',finished_at=now()
    WHERE status='PROCESSING' AND claimed_at < now() - interval '10 minutes'`)
  let processed = 0
  // Function runtime is 30s and a provider call can take 15s; one claim per tick.
  for (let i = 0; i < 1; i++) {
    const claimed = await db.query(`UPDATE sms_outbox SET status='PROCESSING',claimed_at=now()
      WHERE id=(SELECT id FROM sms_outbox WHERE status='PENDING' AND due_at<=now() AND kind='WELCOME'
      ORDER BY due_at,id FOR UPDATE SKIP LOCKED LIMIT 1) RETURNING id,recipient,body`)
    if (!claimed.rows[0]) break
    await deliver(db, claimed.rows[0] as Job, send)
    processed++
  }
  return { processed }
}

export async function refreshDelivery(db: Db, id: string, lookup: (providerId: string) => Promise<string>) {
  const jobId = z.uuid().parse(id)
  const found = await db.query('SELECT provider_id FROM sms_outbox WHERE id=$1', [jobId])
  if (!found.rows[0]) throw new SmsError('Message not found', 404)
  const providerId = found.rows[0].provider_id as string | null
  if (!providerId) throw new SmsError('No provider message to check yet', 409)
  const providerStatus = (await lookup(providerId)).trim() || 'unknown'
  const state = deliveryState(providerStatus)
  const updated = await db.query(`UPDATE sms_outbox SET
    delivery_state=CASE WHEN delivery_state='DELIVERED' THEN 'DELIVERED' ELSE $2 END,
    provider_status=$3,
    delivery_checked_at=now() WHERE id=$1 RETURNING delivery_state,provider_status`, [jobId, state, providerStatus])
  return {
    deliveryState: updated.rows[0].delivery_state as DeliveryState,
    providerStatus: updated.rows[0].provider_status as string,
  }
}

export async function resendWelcome(db: Db, id: string, actor: string, send: Sender) {
  const jobId = z.uuid().parse(id)
  const settings = await getSmsSettings(db)
  if (!settings.enabled) throw new SmsError('Live SMS is disabled in admin settings', 409)
  const found = await db.query(`SELECT id,recipient,body,status,delivery_state,provider_id FROM sms_outbox
    WHERE id=$1`, [jobId])
  const job = found.rows[0] as (Job & { status: string; delivery_state: DeliveryState }) | undefined
  if (!job) throw new SmsError('Message not found', 404)
  const canResend =
    job.status === 'FAILED' ||
    (job.status === 'SENT' && job.delivery_state === 'FAILED')
  if (!canResend)
    throw new SmsError('Only a message confirmed as failed can be resent', 409)
  // Claim atomically so two admins cannot both pay for the same resend.
  const claimed = await db.query(`UPDATE sms_outbox SET status='PROCESSING',claimed_at=now(),failure_reason=NULL
    WHERE id=$1 AND (status='FAILED' OR (status='SENT' AND delivery_state='FAILED'))
    RETURNING id,recipient,body`, [jobId])
  if (!claimed.rows[0]) throw new SmsError('Only a message confirmed as failed can be resent', 409)
  return deliver(db, claimed.rows[0] as Job, send, actor)
}

const customAudienceSchema = z.enum([
  'ALL',
  'MEMBER',
  'FIRST_TIMER',
  'CONSISTENT',
  'ONCE',
])

export type CustomSmsRecipient = {
  id: string
  member_code: string
  first_name: string
  last_name: string
  phone: string
  lifecycle_stage: string
  attendance_count: number
}

export async function listCustomSmsRecipients(
  db: Db,
  audience: unknown,
  search = ''
): Promise<CustomSmsRecipient[]> {
  const validAudience = customAudienceSchema.parse(audience)
  const trimmedSearch = search.trim().slice(0, 80)

  const result = await db.query<{
    id: string
    member_code: string
    first_name: string
    last_name: string
    phone_e164: string
    lifecycle_stage: string
    attendance_count: number
  }>(
    `SELECT * FROM (
       SELECT
         p.id,
         p.member_code,
         p.first_name,
         p.last_name,
         p.phone_e164,
         p.lifecycle_stage::text AS lifecycle_stage,
         coalesce(array_length(att.attended_dates, 1), 0)::int AS attendance_count
       FROM people p
       LEFT JOIN LATERAL (
         SELECT array_agg(DISTINCT dt) AS attended_dates
         FROM (
           SELECT to_char((s.scheduled_start_at AT TIME ZONE 'Africa/Lagos')::date, 'YYYY-MM-DD') AS dt
           FROM attendance_records a
           JOIN services s ON s.id = a.service_id
           WHERE a.person_id = p.id
           UNION ALL
           SELECT to_char(u.service_date, 'YYYY-MM-DD') AS dt
           FROM sheet_upload_entries e
           JOIN sheet_uploads u ON u.id = e.upload_id
           WHERE e.person_id = p.id AND e.match_status IN ('MATCHED_EXISTING','ADDED_NEW')
         ) d
       ) att ON true
       WHERE p.deleted_at IS NULL
         AND p.phone_e164 IS NOT NULL
         AND p.lifecycle_stage NOT IN ('ARCHIVED', 'INACTIVE')
         AND ($1 = '' OR p.full_name_normalized ILIKE '%' || lower($1) || '%' OR p.member_code ILIKE '%' || $1 || '%')
     ) sub
     WHERE (
       $2 = 'ALL'
       OR ($2 = 'MEMBER' AND sub.lifecycle_stage = 'MEMBER')
       OR ($2 = 'FIRST_TIMER' AND sub.lifecycle_stage = 'FIRST_TIMER')
       OR ($2 = 'CONSISTENT' AND sub.attendance_count >= 2)
       OR ($2 = 'ONCE' AND sub.attendance_count = 1)
     )
     ORDER BY sub.first_name ASC, sub.last_name ASC`,
    [trimmedSearch, validAudience]
  )

  return result.rows.map(({ phone_e164, ...r }) => ({
    ...r,
    phone: phone_e164,
  }))
}

const customSmsInput = z
  .object({
    audience: customAudienceSchema.optional().default('ALL'),
    personIds: z.array(z.uuid()).max(2000).optional(),
    message: z.string().trim().min(1).max(1530),
  })
  .strict()
  .refine((v) => !/\{(?!firstName\})[^{}]*\}/.test(v.message), {
    path: ['message'],
    message: 'Only {firstName} is supported as a placeholder',
  })

export async function sendCustomBulkSms(
  db: Db,
  input: unknown,
  actorStaffId: string,
  send: Sender
) {
  const data = customSmsInput.parse(input)
  const settings = await getSmsSettings(db)
  if (!settings.enabled) {
    throw new SmsError('Live SMS is disabled in admin settings', 409)
  }

  let rows: Array<{ id: string; first_name: string; phone_e164: string }>
  if (data.personIds && data.personIds.length > 0) {
    rows = (
      await db.query<{ id: string; first_name: string; phone_e164: string }>(
        `SELECT id, first_name, phone_e164
         FROM people
         WHERE id = ANY($1::uuid[])
           AND deleted_at IS NULL
           AND phone_e164 IS NOT NULL
           AND lifecycle_stage NOT IN ('ARCHIVED', 'INACTIVE')`,
        [data.personIds]
      )
    ).rows
  } else {
    const recipients = await listCustomSmsRecipients(db, data.audience)
    rows = recipients.map((r) => ({
      id: r.id,
      first_name: r.first_name,
      phone_e164: r.phone,
    }))
  }

  // Deduplicate by normalized phone so nobody is billed/messaged twice
  const seenPhones = new Set<string>()
  const targets: Array<{ personId: string; recipient: string; body: string }> = []
  for (const r of rows) {
    const normalized = normalizePhone(r.phone_e164)
    if (!/^\+[1-9]\d{7,14}$/.test(normalized)) continue
    const recipient = normalized.slice(1)
    if (seenPhones.has(recipient)) continue
    seenPhones.add(recipient)
    const body = data.message
      .replaceAll('{firstName}', r.first_name || 'Friend')
      .trim()
    if (!body || body.length > 1530) continue
    targets.push({ personId: r.id, recipient, body })
  }

  if (targets.length === 0) {
    throw new SmsError('No recipients with valid phone numbers matched', 400)
  }

  let sent = 0
  let failed = 0
  const batchSize = 10
  for (let i = 0; i < targets.length; i += batchSize) {
    const batch = targets.slice(i, i + batchSize)
    await Promise.all(
      batch.map(async (target) => {
        const outboxRow = (
          await db.query<{ id: string }>(
            `INSERT INTO sms_outbox (kind, person_id, recipient, body, status, created_by_staff_id, claimed_at)
             VALUES ('EVENT', $1, $2, $3, 'PROCESSING', $4, now())
             RETURNING id`,
            [target.personId, target.recipient, target.body, actorStaffId]
          )
        ).rows[0]

        const outcome = await deliver(
          db,
          { id: outboxRow.id, recipient: target.recipient, body: target.body },
          send,
          actorStaffId
        )
        if (outcome === 'SENT') sent++
        else failed++
      })
    )
  }

  await db.query(
    `INSERT INTO audit_logs (actor_staff_id, action_type, target_entity, new_state)
     VALUES ($1, 'CUSTOM_SMS_SENT', 'sms_outbox', jsonb_build_object('total', $2::int, 'sent', $3::int, 'failed', $4::int))`,
    [actorStaffId, targets.length, sent, failed]
  )

  return { total: targets.length, sent, failed }
}

export async function sendAllHeldWelcome(
  db: Db,
  actorStaffId: string,
  send: Sender
) {
  const settings = await getSmsSettings(db)
  if (!settings.enabled) {
    throw new SmsError('Live SMS is disabled in admin settings', 409)
  }
  const claimed = await db.query<Job>(
    `UPDATE sms_outbox
     SET status = 'PROCESSING', claimed_at = now()
     WHERE kind = 'WELCOME' AND status = 'HELD'
     RETURNING id, recipient, body`
  )
  let sent = 0
  let failed = 0
  for (let i = 0; i < claimed.rows.length; i += 5) {
    const batch = claimed.rows.slice(i, i + 5)
    const outcomes = await Promise.all(
      batch.map((job) => deliver(db, job, send, actorStaffId))
    )
    for (const o of outcomes) {
      if (o === 'SENT') sent++
      else failed++
    }
  }
  return { total: claimed.rows.length, sent, failed }
}
