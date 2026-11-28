import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import {
  RouterProvider,
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
} from '@tanstack/react-router'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render } from 'vitest-browser-react'
import { page, userEvent } from 'vitest/browser'
import { ApiError } from '@/lib/cmams-api'
import { ThemeProvider } from '@/context/theme-provider'
import { SidebarProvider } from '@/components/ui/sidebar'
import { AnalyticsPage } from './analytics'
import { buildWhatsAppShare } from './card-render'
import { CardDownloads, CardsPage } from './cards'
import { CatalogsPage } from './catalogs'
import { CellsPage } from './cells'
import { DashboardPage } from './dashboard'
import { DeskPage } from './desk'
import { DirectoryPage } from './directory'
import { LoginPage } from './login'
import { QueryState } from './query-state'
import { ReportsPage } from './reports'
import { ScanPage } from './scan'
import { ServicesPage } from './services'
import { SmsPage } from './sms'
import { StaffPage } from './staff'

afterEach(async () => {
  await cleanup()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

it('lets an admin edit welcome message mode and time while SMS stays off by default', async () => {
  const saved: unknown[] = []
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const path = String(input)
      if (path === '/api/v1/sms/settings' && init?.method === 'PATCH') {
        saved.push(JSON.parse(String(init.body)))
        return Response.json({
          settings: {
            enabled: false,
            welcome_mode: 'DAILY',
            daily_time: '18:00',
            welcome_template: 'Hello {firstName}',
          },
        })
      }
      if (path === '/api/v1/sms/settings')
        return Response.json({
          settings: {
            enabled: false,
            welcome_mode: 'MANUAL',
            daily_time: '18:00',
            welcome_template: 'Hello {firstName}',
          },
          providerConfigured: false,
          schedulerConfigured: false,
        })
      if (path === '/api/v1/sms/welcome') return Response.json({ messages: [] })
      return Response.json({ error: 'Unexpected' }, { status: 404 })
    })
  )
  const screen = await renderWithShell(<SmsPage />)
  await expect.element(screen.getByText(/Live SMS is off/i)).toBeVisible()
  await expect
    .element(screen.getByLabelText('Welcome text'))
    .toHaveValue('Hello {firstName}')
  await userEvent.click(
    screen.getByRole('button', { name: 'Save SMS settings' })
  )
  await expect.element(screen.getByText('SMS settings saved.')).toBeVisible()
  expect(saved).toHaveLength(1)
  expect(saved[0]).toMatchObject({
    enabled: false,
    welcomeMode: 'MANUAL',
    dailyTime: '18:00',
  })
})

it('shows delivery status and only offers resend after a confirmed failure', async () => {
  const resends: string[] = []
  let messages = [
    {
      id: '11111111-1111-4111-8111-111111111111',
      first_name: 'Ada',
      last_name: 'Okafor',
      recipient: '2348031234567',
      body: 'Welcome Ada',
      status: 'SENT',
      delivery_state: 'PENDING',
      delivery_checked_at: null,
      due_at: null,
      failure_reason: null,
      provider_id: 'provider-ada',
      attempts: [],
    },
    {
      id: '22222222-2222-4222-8222-222222222222',
      first_name: 'Bola',
      last_name: 'Ade',
      recipient: '2348037654321',
      body: 'Welcome Bola',
      status: 'SENT',
      delivery_state: 'FAILED',
      delivery_checked_at: null,
      due_at: null,
      failure_reason: null,
      provider_id: 'provider-bola',
      attempts: [
        {
          outcome: 'SENT',
          attempted_at: '2026-10-31T11:00:00Z',
          failure_reason: null,
        },
        {
          outcome: 'FAILED',
          attempted_at: '2026-10-31T11:05:00Z',
          failure_reason: 'Provider rejected message',
        },
      ],
    },
  ]
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const path = String(input)
      if (path === '/api/v1/sms/settings')
        return Response.json({
          settings: {
            enabled: true,
            welcome_mode: 'MANUAL',
            daily_time: '18:00',
            welcome_template: 'Hello {firstName}',
          },
          providerConfigured: true,
          schedulerConfigured: true,
        })
      if (path === '/api/v1/sms/welcome') return Response.json({ messages })
      if (path.endsWith('/refresh')) {
        messages = messages.map((message) =>
          message.id.startsWith('1111')
            ? { ...message, delivery_state: 'DELIVERED' }
            : message
        )
        return Response.json({ deliveryState: 'DELIVERED' })
      }
      if (path.endsWith('/resend') && init?.method === 'POST') {
        resends.push(path)
        return Response.json({ status: 'SENT' })
      }
      return Response.json({ error: 'Unexpected' }, { status: 404 })
    })
  )
  vi.spyOn(window, 'confirm').mockReturnValue(true)
  const screen = await renderWithShell(<SmsPage />)
  await expect.element(screen.getByText('Failed')).toBeVisible()
  await expect
    .element(screen.getByRole('button', { name: /Resend SMS to Bola/ }))
    .toBeVisible()
  await userEvent.click(
    screen.getByRole('button', { name: /Refresh delivery status for Ada/ })
  )
  await expect
    .element(screen.getByText('Delivered', { exact: true }))
    .toBeVisible()
  await userEvent.click(
    screen.getByRole('button', { name: /Resend SMS to Bola/ })
  )
  await expect
    .element(screen.getByText('Resend accepted by provider.'))
    .toBeVisible()
  expect(resends).toEqual([
    '/api/v1/sms/welcome/22222222-2222-4222-8222-222222222222/resend',
  ])
})

function renderWithShell(element: React.ReactNode) {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  })
  const rootRoute = createRootRoute()
  const indexRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: '/',
    component: () => (
      <ThemeProvider>
        <SidebarProvider>{element}</SidebarProvider>
      </ThemeProvider>
    ),
  })
  const loginRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: '/login',
    component: () => <div>Login screen</div>,
  })
  const servicesRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: '/services',
    component: () => <div>Services screen</div>,
  })
  const scanRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: '/scan',
    component: () => <div>Scan screen</div>,
  })
  const router = createRouter({
    routeTree: rootRoute.addChildren([
      indexRoute,
      loginRoute,
      servicesRoute,
      scanRoute,
    ]),
    history: createMemoryHistory({ initialEntries: ['/'] }),
  })
  return render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router} />
    </QueryClientProvider>
  )
}

function jsonResponse(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  })
}

describe('CMAMS browser workflows', () => {
  it('schedules a service with a usable Sunday check-in window', async () => {
    const writes: Record<string, string>[] = []
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        if (String(input) === '/api/v1/services' && init?.method === 'POST') {
          writes.push(JSON.parse(String(init.body)))
          return jsonResponse(
            {
              service: {
                id: '11111111-1111-4111-8111-111111111111',
                name: 'Sunday Service',
                status: 'SCHEDULED',
              },
            },
            201
          )
        }
        if (String(input) === '/api/v1/services')
          return jsonResponse({ services: [] })
        return jsonResponse({ error: 'Unexpected request' }, 404)
      })
    )
    const screen = await renderWithShell(<ServicesPage />)
    await userEvent.click(screen.getByRole('button', { name: 'Sunday 8 AM' }))
    await userEvent.click(
      screen.getByRole('button', { name: 'Schedule service' })
    )
    await expect.element(screen.getByText('Service scheduled.')).toBeVisible()
    expect(writes).toHaveLength(1)
    expect(writes[0].name).toBe('Sunday Service')
    expect(writes[0].category).toBe('SUNDAY_SERVICE')
    expect(Date.parse(writes[0].opensAt)).toBeLessThan(
      Date.parse(writes[0].scheduledStartAt)
    )
    expect(Date.parse(writes[0].closesAt)).toBeGreaterThan(
      Date.parse(writes[0].scheduledStartAt)
    )
  })
  it('lets an Admin create a cell without a meeting place', async () => {
    const sent: unknown[] = []
    let created = false
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const path = String(input)
        if (path === '/api/v1/session')
          return jsonResponse({
            staff: {
              id: 'admin',
              role: 'ADMIN',
              full_name: 'Admin',
              email: 'admin@example.org',
            },
          })
        if (path === '/api/v1/cells' && init?.method === 'POST') {
          sent.push(JSON.parse(String(init.body)))
          created = true
          return jsonResponse(
            {
              cell: {
                id: '11111111-1111-4111-8111-111111111111',
                name: 'Across Region 9',
                meeting_location: null,
                region: 'ACROSS',
                is_active: true,
              },
            },
            201
          )
        }
        if (path === '/api/v1/cells')
          return jsonResponse({
            cells: created
              ? [
                  {
                    id: '11111111-1111-4111-8111-111111111111',
                    name: 'Across Region 9',
                    meeting_location: null,
                    region: 'ACROSS',
                    is_active: true,
                  },
                ]
              : [],
          })
        if (path === '/api/v1/cell-leaders')
          return jsonResponse({ leaders: [] })
        if (path.endsWith('/members')) return jsonResponse({ members: [] })
        if (path.endsWith('/meetings')) return jsonResponse({ meetings: [] })
        return jsonResponse({ error: 'Unexpected request' }, 404)
      })
    )
    const screen = await renderWithShell(<CellsPage />)
    await userEvent.type(screen.getByLabelText('Cell name'), 'Across Region 9')
    await userEvent.click(screen.getByLabelText('Region'))
    await userEvent.click(page.getByRole('option', { name: 'Across' }))
    await userEvent.click(screen.getByRole('button', { name: 'Create cell' }))
    await expect.element(screen.getByText('Cell created.')).toBeVisible()
    expect(sent).toEqual([
      { name: 'Across Region 9', location: '', region: 'ACROSS' },
    ])
    await expect
      .element(screen.getByText(/Location not assigned/))
      .toBeVisible()
  })

  it('lets a leader set only their assigned cell location', async () => {
    const calls: { path: string; body: unknown }[] = []
    let location: string | null = null
    const id = '11111111-1111-4111-8111-111111111111'
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const path = String(input)
        if (path === '/api/v1/session')
          return jsonResponse({
            staff: {
              id: 'leader',
              role: 'CELL_LEADER',
              full_name: 'Leader',
              email: 'leader@example.org',
            },
          })
        if (path === '/api/v1/cells')
          return jsonResponse({
            cells: [
              {
                id,
                name: 'Ndar Region 8',
                meeting_location: location,
                region: 'NDAR',
                is_active: true,
              },
            ],
          })
        if (
          path === `/api/v1/cells/${id}/location` &&
          init?.method === 'PATCH'
        ) {
          calls.push({ path, body: JSON.parse(String(init.body)) })
          location = 'Hall A'
          return jsonResponse({ cell: { id, meeting_location: location } })
        }
        if (path.endsWith('/members')) return jsonResponse({ members: [] })
        if (path.endsWith('/meetings')) return jsonResponse({ meetings: [] })
        return jsonResponse({ error: 'Unexpected request' }, 404)
      })
    )
    const screen = await renderWithShell(<CellsPage />)
    await expect
      .element(screen.getByText(/Location not assigned/))
      .toBeVisible()
    expect(screen.getByRole('button', { name: 'Edit cell' }).query()).toBeNull()
    await userEvent.type(screen.getByLabelText('Meeting location'), 'Hall A')
    await userEvent.click(screen.getByRole('button', { name: 'Save location' }))
    await expect.element(screen.getByText('Location updated.')).toBeVisible()
    expect(calls).toEqual([
      { path: `/api/v1/cells/${id}/location`, body: { location: 'Hall A' } },
    ])
    await expect.element(screen.getByText(/Hall A/)).toBeVisible()
  })
  it('lets an Admin create a named cell group in a region', async () => {
    const sent: { path: string; body: string | null | undefined }[] = []
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const path = String(input)
        if (path === '/api/v1/session')
          return jsonResponse({
            staff: {
              id: 'admin',
              role: 'ADMIN',
              full_name: 'Admin',
              email: 'admin@example.org',
            },
          })
        if (path === '/api/v1/cells' && init?.method === 'POST') {
          sent.push({ path, body: init.body as string })
          return jsonResponse(
            {
              cell: {
                id: '11111111-1111-4111-8111-111111111111',
                name: 'North Cell',
                meeting_location: 'Hall A',
                region: 'NDAR',
                is_active: true,
              },
            },
            201
          )
        }
        if (path === '/api/v1/cells') return jsonResponse({ cells: [] })
        if (path === '/api/v1/cell-leaders')
          return jsonResponse({ leaders: [] })
        return jsonResponse({ error: 'Unexpected request' }, 404)
      })
    )
    const screen = await renderWithShell(<CellsPage />)
    await userEvent.type(screen.getByLabelText('Cell name'), 'North Cell')
    await userEvent.type(
      screen.getByLabelText('Saturday meeting location'),
      'Hall A'
    )
    await userEvent.click(screen.getByLabelText('Region'))
    await userEvent.click(page.getByRole('option', { name: 'Ndar' }))
    await userEvent.click(screen.getByRole('button', { name: 'Create cell' }))
    await expect.element(screen.getByText('Cell created.')).toBeVisible()
    expect(JSON.parse(sent[0].body ?? '{}')).toEqual({
      name: 'North Cell',
      location: 'Hall A',
      region: 'NDAR',
    })
  })

  it('shows a cell leader only their cell members and Saturday attendance', async () => {
    const calls: string[] = []
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        const path = String(input)
        calls.push(path)
        if (path === '/api/v1/session')
          return jsonResponse({
            staff: {
              id: 'leader',
              role: 'CELL_LEADER',
              full_name: 'Leader',
              email: 'leader@example.org',
            },
          })
        if (path === '/api/v1/cells')
          return jsonResponse({
            cells: [
              {
                id: '11111111-1111-4111-8111-111111111111',
                name: 'North Cell',
                meeting_location: 'Hall A',
                region: 'NDAR',
                is_active: true,
              },
            ],
          })
        if (path.endsWith('/members'))
          return jsonResponse({
            members: [
              {
                id: 'person',
                member_code: 'CM-1010',
                first_name: 'Ada',
                middle_name: null,
                last_name: 'Okafor',
                email: 'ada@example.org',
                phone_e164: '+2348000000000',
                compound_name: 'East',
                room: 'D4',
                birth_day: 6,
                birth_month: 5,
                birth_year: null,
                department_name: 'Choir',
              },
            ],
          })
        if (path.endsWith('/meetings')) return jsonResponse({ meetings: [] })
        return jsonResponse({ error: 'Unexpected request' }, 404)
      })
    )
    const screen = await renderWithShell(<CellsPage />)
    await expect.element(screen.getByText(/ada@example.org/)).toBeVisible()
    await expect
      .element(screen.getByText(/church-service attendance is not included/i))
      .toBeVisible()
    expect(
      calls.some(
        (path) =>
          path.startsWith('/api/v1/people') ||
          path.startsWith('/api/v1/services') ||
          path === '/api/v1/cell-leaders'
      )
    ).toBe(false)
    expect(
      screen.getByRole('button', { name: 'Create cell' }).query()
    ).toBeNull()
  })

  it('shows required registration details and an optional birth year', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        if (String(input) === '/api/v1/catalogs')
          return jsonResponse({
            compounds: [
              {
                id: '11111111-1111-4111-8111-111111111111',
                name: 'Main Compound',
                region: 'ACROSS',
              },
            ],
            departments: [],
            regions: [
              { code: 'ACROSS', label: 'Across' },
              { code: 'NDAR', label: 'Ndar' },
              { code: 'CHIKAM', label: 'Chikam' },
              { code: 'HOSTEL', label: 'Hostel' },
            ],
          })
        return jsonResponse({ services: [] })
      })
    )
    const screen = await renderWithShell(<DeskPage />)
    await expect.element(screen.getByLabelText('Email')).toBeVisible()
    await expect.element(screen.getByLabelText('Region')).toBeVisible()
    await expect
      .element(screen.getByText('Compound', { exact: true }))
      .toBeVisible()
    await expect.element(screen.getByLabelText('Birth month')).toBeVisible()
    await expect.element(screen.getByLabelText('Birth day')).toBeVisible()
    await expect
      .element(screen.getByLabelText('Birth year (optional)'))
      .toBeVisible()
  })

  it('shows compounds and cells grouped by region without an add-compound form', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        if (String(input) === '/api/v1/cells')
          return jsonResponse({
            cells: [
              {
                id: '33333333-3333-4333-8333-333333333333',
                name: 'Ndar Region 1',
                meeting_location: 'Hall A',
                region: 'NDAR',
                is_active: true,
              },
              {
                id: '44444444-4444-4444-8444-444444444444',
                name: 'Across Region 1',
                meeting_location: 'Hall B',
                region: 'ACROSS',
                is_active: true,
              },
            ],
          })
        return jsonResponse({
          compounds: [
            {
              id: '11111111-1111-4111-8111-111111111111',
              name: 'Army Barracks',
              region: 'NDAR',
              is_active: true,
              member_count: 2,
            },
            {
              id: '22222222-2222-4222-8222-222222222222',
              name: 'East Gate',
              region: 'ACROSS',
              is_active: true,
              member_count: 0,
            },
          ],
          departments: [{ id: 'dept', name: 'Choir' }],
          regions: [
            { code: 'ACROSS', label: 'Across' },
            { code: 'NDAR', label: 'Ndar' },
            { code: 'CHIKAM', label: 'Chikam' },
            { code: 'HOSTEL', label: 'Hostel' },
          ],
        })
      })
    )
    const screen = await renderWithShell(<CatalogsPage />)
    await expect.element(screen.getByText('Army Barracks')).toBeVisible()
    await expect.element(screen.getByText('2 members')).toBeVisible()
    await expect.element(screen.getByText('Ndar Region 1')).toBeVisible()
    await expect.element(screen.getByText('Cells by region')).toBeVisible()
    await expect
      .element(screen.getByText('No compounds saved under Chikam yet.'))
      .toBeVisible()
    await expect
      .element(screen.getByText('No cells under Chikam yet.'))
      .toBeVisible()
    expect(screen.getByLabelText('New compound name').query()).toBeNull()
    await expect
      .element(screen.getByLabelText('New department name'))
      .toBeVisible()
  })

  it('shows an administrator the temporary password once for a new staff account', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        if (init?.method === 'POST' && String(input) === '/api/v1/staff')
          return jsonResponse(
            {
              staff: {
                id: 'new',
                email: 'desk@church.invalid',
                role: 'REGISTRATION_DESK',
              },
              temporaryPassword: 'temporary-long-password-1234',
            },
            201
          )
        return jsonResponse({ staff: [] })
      })
    )
    const screen = await renderWithShell(<StaffPage />)
    await userEvent.type(screen.getByLabelText('Full name'), 'New Desk')
    await userEvent.type(screen.getByLabelText('Email'), 'desk@church.invalid')
    await userEvent.click(
      screen.getByRole('button', { name: 'Create account' })
    )
    await expect
      .element(screen.getByLabelText('Temporary password'))
      .toHaveValue('temporary-long-password-1234')
    await userEvent.click(
      screen.getByRole('button', { name: 'I saved it securely' })
    )
    expect(screen.getByLabelText('Temporary password').query()).toBeNull()
  })
  it('explains why a future service cannot open check-in yet', async () => {
    const opens = new Date(Date.now() + 24 * 60 * 60 * 1000)
    const closes = new Date(opens.getTime() + 4 * 60 * 60 * 1000)
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        jsonResponse({
          services: [
            {
              id: '9ff41440-0d63-428e-ad12-039d0c244ca8',
              name: 'Sunday Service',
              status: 'SCHEDULED',
              category: 'SUNDAY_SERVICE',
              scheduled_start_at: opens.toISOString(),
              checkin_opens_at: opens.toISOString(),
              checkin_closes_at: closes.toISOString(),
              locked_eligible_member_count: null,
            },
          ],
        })
      )
    )
    const screen = await renderWithShell(<ServicesPage />)
    await expect
      .element(screen.getByRole('button', { name: 'Open check-in' }))
      .toBeDisabled()
    await expect.element(screen.getByText(/Check-in opens on/i)).toBeVisible()
  })
  it('edits only a scheduled service with prefilled details', async () => {
    const id = '11111111-1111-4111-8111-111111111111'
    const saved: { path: string; body: Record<string, string> }[] = []
    const service = {
      id,
      name: 'Sunday Service',
      status: 'SCHEDULED',
      category: 'SUNDAY_SERVICE',
      scheduled_start_at: '2026-11-01T08:00:00Z',
      checkin_opens_at: '2026-11-01T07:00:00Z',
      checkin_closes_at: '2026-11-01T10:00:00Z',
      locked_eligible_member_count: null,
    }
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const path = String(input)
        if (path === `/api/v1/services/${id}` && init?.method === 'PATCH') {
          saved.push({ path, body: JSON.parse(String(init.body)) })
          return jsonResponse({
            service: { ...service, name: 'Youth Service' },
          })
        }
        if (path === '/api/v1/services')
          return jsonResponse({ services: [service] })
        return jsonResponse({ error: 'Unexpected request' }, 404)
      })
    )
    const screen = await renderWithShell(<ServicesPage />)
    await userEvent.click(screen.getByRole('button', { name: 'Edit service' }))
    await expect
      .element(screen.getByLabelText('Edit service name'))
      .toHaveValue('Sunday Service')
    await userEvent.clear(screen.getByLabelText('Edit service name'))
    await userEvent.type(
      screen.getByLabelText('Edit service name'),
      'Youth Service'
    )
    await userEvent.click(screen.getByRole('button', { name: 'Save changes' }))
    await expect.element(screen.getByText('Service updated.')).toBeVisible()
    expect(saved).toHaveLength(1)
    expect(saved[0].path).toBe(`/api/v1/services/${id}`)
    expect(saved[0].body).toMatchObject({
      name: 'Youth Service',
      category: 'SUNDAY_SERVICE',
    })
    expect(Date.parse(saved[0].body.opensAt)).toBe(
      Date.parse(service.checkin_opens_at)
    )
  })

  it('confirms before canceling a scheduled service and hides it afterward', async () => {
    const id = '11111111-1111-4111-8111-111111111111'
    let canceled = false
    let cancelRequests = 0
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const path = String(input)
        if (
          path === `/api/v1/services/${id}/cancel` &&
          init?.method === 'POST'
        ) {
          canceled = true
          cancelRequests++
          return jsonResponse({ service: { id, status: 'CANCELLED' } })
        }
        if (path === '/api/v1/services')
          return jsonResponse({
            services: canceled
              ? []
              : [
                  {
                    id,
                    name: 'Sunday Service',
                    category: 'SUNDAY_SERVICE',
                    status: 'SCHEDULED',
                    scheduled_start_at: '2026-11-01T08:00:00Z',
                    checkin_opens_at: '2026-11-01T07:00:00Z',
                    checkin_closes_at: '2026-11-01T10:00:00Z',
                    locked_eligible_member_count: null,
                  },
                ],
          })
        return jsonResponse({ error: 'Unexpected request' }, 404)
      })
    )
    const screen = await renderWithShell(<ServicesPage />)
    await userEvent.click(
      screen.getByRole('button', { name: 'Delete service' })
    )
    await expect
      .element(screen.getByRole('heading', { name: /Cancel Sunday Service/i }))
      .toBeVisible()
    expect(cancelRequests).toBe(0)
    await userEvent.click(
      screen.getByRole('button', { name: 'Cancel service now' })
    )
    await expect.element(screen.getByText('Service cancelled.')).toBeVisible()
    expect(cancelRequests).toBe(1)
    expect(
      screen.getByRole('heading', { name: 'Sunday Service' }).query()
    ).toBeNull()
  })
  it('confirms before closing check-in', async () => {
    let closed = false
    let closeRequests = 0
    const opens = new Date(Date.now() - 60 * 60 * 1000)
    const closes = new Date(Date.now() + 4 * 60 * 60 * 1000)
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input)
        if (url.endsWith('/close') && init?.method === 'POST') {
          closeRequests++
          closed = true
          return jsonResponse({
            service: { id: 'service', status: 'CHECKIN_CLOSED' },
          })
        }
        if (url === '/api/v1/services')
          return jsonResponse({
            services: [
              {
                id: '9ff41440-0d63-428e-ad12-039d0c244ca8',
                name: 'Sunday Service',
                status: closed ? 'CHECKIN_CLOSED' : 'CHECKIN_OPEN',
                category: 'SUNDAY_SERVICE',
                scheduled_start_at: opens.toISOString(),
                checkin_opens_at: opens.toISOString(),
                checkin_closes_at: closes.toISOString(),
                locked_eligible_member_count: closed ? 120 : null,
              },
            ],
          })
        return jsonResponse({ error: 'Unexpected request' }, 404)
      })
    )
    const screen = await renderWithShell(<ServicesPage />)
    await userEvent.click(
      screen.getByRole('button', { name: 'Close check-in' })
    )
    await expect
      .element(
        screen.getByRole('heading', {
          name: 'Close check-in for Sunday Service?',
        })
      )
      .toBeVisible()
    expect(closeRequests).toBe(0)

    await userEvent.click(
      screen.getByRole('button', { name: 'Close check-in now' })
    )
    await expect.element(screen.getByText('Check-in closed.')).toBeVisible()
    expect(closeRequests).toBe(1)
    expect(
      screen.getByRole('button', { name: 'Edit service' }).query()
    ).toBeNull()
    expect(
      screen.getByRole('button', { name: 'Delete service' }).query()
    ).toBeNull()
  })
  it('asks which service to scan into when more than one check-in is open', async () => {
    const opens = new Date(Date.now() - 60 * 60 * 1000)
    const closes = new Date(Date.now() + 4 * 60 * 60 * 1000)
    const service = (id: string, name: string) => ({
      id,
      name,
      category: 'SUNDAY_SERVICE',
      status: 'CHECKIN_OPEN',
      scheduled_start_at: opens.toISOString(),
      checkin_opens_at: opens.toISOString(),
      checkin_closes_at: closes.toISOString(),
      locked_eligible_member_count: null,
    })
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        if (String(input) === '/api/v1/services')
          return jsonResponse({
            services: [
              service('9ff41440-0d63-428e-ad12-039d0c244ca8', 'Sunday Service'),
              service('11111111-1111-4111-8111-111111111111', 'Youth Service'),
            ],
          })
        return jsonResponse({ error: 'Unexpected request' }, 404)
      })
    )
    const screen = await renderWithShell(<ScanPage />)
    await expect
      .element(screen.getByText('Choose the service you are checking into'))
      .toBeVisible()
    await expect
      .element(screen.getByRole('button', { name: 'Start camera' }))
      .toBeDisabled()
    await expect
      .element(screen.getByRole('button', { name: /^check in$/i }))
      .toBeDisabled()

    await userEvent.click(screen.getByLabelText('Open service'))
    await userEvent.click(page.getByRole('option', { name: /Sunday Service/ }))
    await expect
      .element(screen.getByRole('button', { name: 'Start camera' }))
      .toBeEnabled()
  })
  it('shows a clear sign-in error when credentials are rejected', async () => {
    vi.stubGlobal(
      'fetch',
      vi
        .fn()
        .mockResolvedValue(jsonResponse({ error: 'Invalid credentials' }, 401))
    )
    const screen = await renderWithShell(<LoginPage />)
    await userEvent.type(
      screen.getByLabelText(/staff email/i),
      'desk@example.com'
    )
    await userEvent.type(
      screen.getByLabelText(/^password$/i),
      'wrong-password-123'
    )
    await userEvent.click(screen.getByRole('button', { name: /sign in/i }))
    await expect
      .element(screen.getByRole('alert'))
      .toHaveTextContent('Invalid credentials')
  })

  it('requires informed consent and surfaces duplicate matches at the registration desk', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input)
        if (url.includes('/api/v1/services'))
          return jsonResponse({ services: [] })
        if (url.includes('/api/v1/people/duplicates')) {
          return jsonResponse({
            matches: [
              {
                id: '9ff41440-0d63-428e-ad12-039d0c244ca8',
                member_code: 'CM-1001',
                first_name: 'Ada',
                last_name: 'Okafor',
                lifecycle_stage: 'MEMBER',
                shared_phone: true,
              },
            ],
          })
        }
        return jsonResponse({}, 404)
      })
    )
    const screen = await renderWithShell(<DeskPage />)
    const submitButton = screen.getByRole('button', {
      name: /register person/i,
    })
    await expect.element(submitButton).toBeDisabled()

    await userEvent.type(screen.getByLabelText(/first name/i), 'Bola')
    await userEvent.type(screen.getByLabelText(/last name/i), 'Okafor')
    await userEvent.click(
      screen.getByRole('button', { name: /check for matches/i })
    )

    await expect.element(screen.getByText(/Ada Okafor/)).toBeVisible()
    await expect.element(screen.getByText(/Shares phone number/)).toBeVisible()
  })

  it('clears the registration form after a successful save while keeping the issued card', async () => {
    const submissions: { confirmDistinct?: boolean }[] = []
    let registered = 0
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input)
        if (url === '/api/v1/catalogs')
          return jsonResponse({
            compounds: [],
            departments: [],
            regions: [{ code: 'NDAR', label: 'Ndar' }],
          })
        if (url === '/api/v1/cells') return jsonResponse({ cells: [] })
        if (url === '/api/v1/services') return jsonResponse({ services: [] })
        if (url === '/api/v1/people/duplicates')
          return jsonResponse({
            matches: [
              {
                id: 'existing',
                member_code: 'CM-1001',
                first_name: 'Ada',
                last_name: 'Okafor',
                lifecycle_stage: 'MEMBER',
                shared_phone: false,
              },
            ],
          })
        if (url === '/api/v1/people' && init?.method === 'POST') {
          submissions.push(
            JSON.parse(String(init.body)) as { confirmDistinct?: boolean }
          )
          registered++
          return jsonResponse(
            {
              person: {
                id: `person-${registered}`,
                member_code: `CM-200${registered}`,
                first_name: 'Ada',
                last_name: 'Okafor',
                lifecycle_stage: 'FIRST_TIMER',
              },
            },
            201
          )
        }
        if (url.endsWith('/cards') && init?.method === 'POST')
          return jsonResponse(
            {
              card: {
                memberCode: `CM-200${registered}`,
                shortCode: `CARD-${registered}`,
                credential: 'cma://v1/abcdefghijklmnopqrstuv',
              },
            },
            201
          )
        return jsonResponse({ error: 'Unexpected request' }, 404)
      })
    )
    const screen = await renderWithShell(<DeskPage />)
    await userEvent.type(screen.getByLabelText('First name'), 'Ada')
    await userEvent.type(screen.getByLabelText('Last name'), 'Okafor')
    await userEvent.type(screen.getByLabelText('Email'), 'ada@example.org')
    await userEvent.click(screen.getByLabelText('Region'))
    await userEvent.click(page.getByRole('option', { name: 'Ndar' }))
    await userEvent.type(screen.getByLabelText('Compound'), 'Main')
    await userEvent.click(screen.getByLabelText('Birth month'))
    await userEvent.click(page.getByRole('option', { name: 'January' }))
    await userEvent.type(screen.getByLabelText('Birth day'), '6')
    await userEvent.click(
      screen.getByLabelText('Person agrees to this privacy notice')
    )
    await userEvent.click(
      screen.getByRole('button', { name: 'Check for matches' })
    )
    await expect.element(screen.getByText(/Ada Okafor/)).toBeVisible()
    await userEvent.click(
      screen.getByLabelText(
        'I checked the matches and confirm this is a different person'
      )
    )
    await userEvent.click(
      screen.getByRole('button', { name: 'Register person' })
    )
    await expect.element(screen.getByText(/Card ready · CM-2001/)).toBeVisible()
    await expect
      .element(screen.getByText('Registered and check-in card generated.'))
      .toBeVisible()
    expect(submissions[0]).toMatchObject({ confirmDistinct: true })

    await expect.element(screen.getByLabelText('First name')).toHaveValue('')
    await expect.element(screen.getByLabelText('Email')).toHaveValue('')
    await expect
      .element(screen.getByLabelText('Person agrees to this privacy notice'))
      .toHaveAttribute('aria-checked', 'false')
    await expect
      .element(screen.getByRole('button', { name: 'Register person' }))
      .toBeDisabled()
  })

  it('explains phone format before submitting invalid numbers and normalizes local Nigerian phones', async () => {
    const submittedBodies: { phone?: string | null }[] = []
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input)
        if (url === '/api/v1/catalogs')
          return jsonResponse({
            compounds: [],
            departments: [],
            regions: [{ code: 'NDAR', label: 'Ndar' }],
          })
        if (url === '/api/v1/cells') return jsonResponse({ cells: [] })
        if (url === '/api/v1/services') return jsonResponse({ services: [] })
        if (url === '/api/v1/people' && init?.method === 'POST') {
          submittedBodies.push(
            JSON.parse(String(init.body)) as { phone?: string | null }
          )
          return jsonResponse(
            {
              person: {
                id: 'person-phone-1',
                member_code: 'CM-2050',
                first_name: 'Ada',
                last_name: 'Okafor',
                lifecycle_stage: 'FIRST_TIMER',
              },
            },
            201
          )
        }
        if (url.endsWith('/cards') && init?.method === 'POST')
          return jsonResponse(
            {
              card: {
                memberCode: 'CM-2050',
                shortCode: 'PHN-123',
                credential: 'cma://v1/abcdefghijklmnopqrstuv',
              },
            },
            201
          )
        return jsonResponse({ error: 'Unexpected request' }, 404)
      })
    )
    const screen = await renderWithShell(<DeskPage />)
    await userEvent.type(screen.getByLabelText('First name'), 'Ada')
    await userEvent.type(screen.getByLabelText('Last name'), 'Okafor')
    const phoneInput = screen.getByLabelText('Phone number (optional)')
    await userEvent.type(phoneInput, '080312')
    await userEvent.type(screen.getByLabelText('Email'), 'ada@example.org')
    await userEvent.click(screen.getByLabelText('Region'))
    await userEvent.click(page.getByRole('option', { name: 'Ndar' }))
    await userEvent.type(screen.getByLabelText('Compound'), 'Main')
    await userEvent.click(screen.getByLabelText('Birth month'))
    await userEvent.click(page.getByRole('option', { name: 'January' }))
    await userEvent.type(screen.getByLabelText('Birth day'), '6')
    await userEvent.click(
      screen.getByLabelText('Person agrees to this privacy notice')
    )
    await userEvent.click(
      screen.getByRole('button', { name: 'Register person' })
    )
    await expect
      .element(screen.getByRole('alert'))
      .toHaveTextContent(/valid phone number/i)
    expect(submittedBodies).toHaveLength(0)

    await userEvent.clear(phoneInput)
    await userEvent.type(phoneInput, '0803 123 4567')
    await expect
      .element(screen.getByText('+2348031234567', { exact: true }))
      .toBeVisible()
    await userEvent.click(
      screen.getByRole('button', { name: 'Register person' })
    )
    await expect.poll(() => submittedBodies.length).toBe(1)
    expect(submittedBodies[0].phone).toBe('+2348031234567')
  })

  it('toggles between new and existing members and checks an existing member in', async () => {
    const serviceId = '9ff41440-0d63-428e-ad12-039d0c244ca8'
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input)
        if (url.startsWith('/api/v1/catalogs'))
          return jsonResponse({ compounds: [], departments: [], regions: [] })
        if (url.startsWith('/api/v1/cells')) return jsonResponse({ cells: [] })
        if (url.startsWith('/api/v1/people?'))
          return jsonResponse({
            people: [
              {
                id: '11111111-1111-4111-8111-111111111111',
                member_code: 'CM-1001',
                first_name: 'Ada',
                last_name: 'Okafor',
                phone: '+234***',
                lifecycle_stage: 'MEMBER',
                last_attended_at: '2026-10-18T08:00:00Z',
                attendance_count: 4,
              },
            ],
            total: 1,
            page: 1,
            pageSize: 10,
            totalPages: 1,
          })
        if (url.includes('/manual-check-ins') && init?.method === 'POST')
          return jsonResponse({ outcome: 'CHECKED_IN' })
        if (url.startsWith('/api/v1/services'))
          return jsonResponse({
            services: [
              {
                id: serviceId,
                name: 'Sunday Service',
                category: 'SUNDAY_SERVICE',
                status: 'CHECKIN_OPEN',
                scheduled_start_at: '2026-10-25T08:00:00Z',
                checkin_opens_at: '2026-10-25T07:00:00Z',
                checkin_closes_at: '2026-10-25T11:00:00Z',
                locked_eligible_member_count: null,
              },
            ],
          })
        return jsonResponse({}, 404)
      })
    )
    const screen = await renderWithShell(<DeskPage />)
    await expect
      .element(screen.getByLabelText('New member'))
      .toHaveAttribute('aria-checked', 'true')
    await userEvent.click(screen.getByLabelText('Existing member'))
    await userEvent.type(
      screen.getByLabelText('Search members by name, phone or code'),
      'Ada'
    )
    await expect.element(screen.getByText('CM-1001')).toBeVisible()
    await userEvent.click(screen.getByRole('button', { name: /Ada Okafor/ }))
    await expect.element(screen.getByText('Check-ins')).toBeVisible()
    await userEvent.type(
      screen.getByLabelText('Reason for manual check-in'),
      'No card'
    )
    await userEvent.click(screen.getByRole('button', { name: 'Check in' }))
    await expect
      .element(screen.getByText('Ada Okafor — checked in.'))
      .toBeVisible()
  })

  it('looks up a shared phone at the registration desk without checking in on selection', async () => {
    const calls: string[] = []
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input)
        calls.push(url)
        if (url.startsWith('/api/v1/people?'))
          return jsonResponse({
            people: [
              {
                id: 'ada',
                first_name: 'Ada',
                last_name: 'Okafor',
                member_code: 'CM-1001',
                phone: '+234803*****92',
                lifecycle_stage: 'MEMBER',
              },
              {
                id: 'bola',
                first_name: 'Bola',
                last_name: 'Okafor',
                member_code: 'CM-1002',
                phone: '+234803*****92',
                lifecycle_stage: 'MEMBER',
              },
            ],
          })
        if (url === '/api/v1/services') return jsonResponse({ services: [] })
        return jsonResponse({
          compounds: [],
          departments: [],
          regions: [],
          cells: [],
        })
      })
    )
    const screen = await renderWithShell(<DeskPage />)
    await userEvent.click(screen.getByLabelText('Existing member'))
    await userEvent.type(
      screen.getByLabelText('Search members by name, phone or code'),
      '0803 123 4592'
    )
    await expect.element(screen.getByText('CM-1001')).toBeVisible()
    await expect.element(screen.getByText('CM-1002')).toBeVisible()
    expect(calls.some((path) => path.includes('q=0803%20123%204592'))).toBe(
      true
    )
    await userEvent.click(screen.getByRole('button', { name: /Ada Okafor/ }))
    expect(calls.some((path) => path.includes('/manual-check-ins'))).toBe(false)
  })

  it('checks in a selected forgotten-card member by phone on the Scan page', async () => {
    const serviceId = '9ff41440-0d63-428e-ad12-039d0c244ca8'
    const sent: { path: string; body: unknown }[] = []
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input)
        if (url === '/api/v1/services')
          return jsonResponse({
            services: [
              {
                id: serviceId,
                name: 'Sunday Service',
                status: 'CHECKIN_OPEN',
                category: 'SUNDAY_SERVICE',
                scheduled_start_at: '2026-10-25T08:00:00Z',
                checkin_opens_at: '2026-10-25T07:00:00Z',
                checkin_closes_at: '2026-10-25T11:00:00Z',
                locked_eligible_member_count: null,
              },
            ],
          })
        if (url.startsWith('/api/v1/people?'))
          return jsonResponse({
            people: [
              {
                id: 'ada',
                first_name: 'Ada',
                last_name: 'Okafor',
                member_code: 'CM-1001',
                phone: '+234803*****92',
                lifecycle_stage: 'MEMBER',
              },
              {
                id: 'bola',
                first_name: 'Bola',
                last_name: 'Okafor',
                member_code: 'CM-1002',
                phone: '+234803*****92',
                lifecycle_stage: 'MEMBER',
              },
            ],
          })
        if (url.endsWith('/manual-check-ins')) {
          sent.push({ path: url, body: JSON.parse(String(init?.body)) })
          return jsonResponse({ outcome: 'CHECKED_IN' })
        }
        return jsonResponse({}, 404)
      })
    )
    const screen = await renderWithShell(<ScanPage />)
    await userEvent.type(
      screen.getByLabelText('Search by name or phone'),
      '0803 123 4592'
    )
    await expect.element(screen.getByText('CM-1002')).toBeVisible()
    await userEvent.click(screen.getByRole('button', { name: /Ada Okafor/ }))
    expect(sent).toHaveLength(0)
    const submit = screen.getByRole('button', { name: 'Check in without card' })
    await expect.element(submit).toBeDisabled()
    await userEvent.type(
      screen.getByLabelText('Reason for manual check-in'),
      'Forgot QR card'
    )
    await userEvent.click(submit)
    await expect.element(screen.getByText('Checked in')).toBeVisible()
    expect(sent).toHaveLength(1)
    expect(sent[0].path).toBe(`/api/v1/services/${serviceId}/manual-check-ins`)
    expect(sent[0].body).toMatchObject({
      personId: 'ada',
      reason: 'Forgot QR card',
    })
  })

  it('does not report a duplicate or failed manual check-in as success', async () => {
    const serviceId = '9ff41440-0d63-428e-ad12-039d0c244ca8'
    let outcome: 'duplicate' | 'offline' = 'duplicate'
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input)
        if (url === '/api/v1/services')
          return jsonResponse({
            services: [
              {
                id: serviceId,
                name: 'Sunday Service',
                status: 'CHECKIN_OPEN',
                category: 'SUNDAY_SERVICE',
                scheduled_start_at: '2026-10-25T08:00:00Z',
                checkin_opens_at: '2026-10-25T07:00:00Z',
                checkin_closes_at: '2026-10-25T11:00:00Z',
              },
            ],
          })
        if (url.startsWith('/api/v1/people?'))
          return jsonResponse({
            people: [
              {
                id: 'ada',
                first_name: 'Ada',
                last_name: 'Okafor',
                member_code: 'CM-1001',
                phone: '+234803*****92',
              },
            ],
          })
        if (url.endsWith('/manual-check-ins')) {
          if (outcome === 'offline') throw new Error('Network unreachable')
          return jsonResponse({ outcome: 'ALREADY_CHECKED_IN' })
        }
        return jsonResponse({}, 404)
      })
    )
    const screen = await renderWithShell(<ScanPage />)
    await userEvent.type(
      screen.getByLabelText('Search by name or phone'),
      'Ada'
    )
    await expect.element(screen.getByText('CM-1001')).toBeVisible()
    await userEvent.click(screen.getByRole('button', { name: /Ada Okafor/ }))
    await userEvent.type(
      screen.getByLabelText('Reason for manual check-in'),
      'Forgot card'
    )
    await userEvent.click(
      screen.getByRole('button', { name: 'Check in without card' })
    )
    await expect.element(screen.getByText('Already checked in')).toBeVisible()
    outcome = 'offline'
    await userEvent.click(
      screen.getByRole('button', { name: 'Check in without card' })
    )
    await expect.element(screen.getByText('Not checked in')).toBeVisible()
    await expect.element(screen.getByText('Network unreachable')).toBeVisible()
    expect(screen.getByText('Checked in', { exact: true }).query()).toBeNull()
  })

  it('supports shortcode fallback on mobile layout and never reports offline errors as success', async () => {
    await page.viewport(390, 844)
    const serviceId = '9ff41440-0d63-428e-ad12-039d0c244ca8'
    let failNetwork = false
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input)
        if (url.includes('/api/v1/services') && !url.includes('/check-ins')) {
          return jsonResponse({
            services: [
              {
                id: serviceId,
                name: 'Sunday Service',
                category: 'SUNDAY_SERVICE',
                status: 'CHECKIN_OPEN',
                scheduled_start_at: '2026-10-25T08:00:00Z',
                checkin_opens_at: '2026-10-25T07:00:00Z',
                checkin_closes_at: '2026-10-25T11:00:00Z',
                locked_eligible_member_count: null,
              },
            ],
          })
        }
        if (failNetwork) throw new Error('Network unreachable')
        return jsonResponse({
          outcome: 'CHECKED_IN',
          person: { full_name: 'Ada Okafor', member_code: 'CM-1001' },
        })
      })
    )

    const screen = await renderWithShell(<ScanPage />)
    const input = screen.getByLabelText(/card code/i)
    await expect.element(input).toBeVisible()

    await userEvent.type(input, '9K4-M7X')
    await userEvent.click(screen.getByRole('button', { name: /^check in$/i }))
    await expect.element(screen.getByText('Checked in')).toBeVisible()
    await expect.element(screen.getByText(/Ada Okafor · CM-1001/)).toBeVisible()

    failNetwork = true
    await userEvent.type(input, '2BC-3DF')
    await userEvent.click(screen.getByRole('button', { name: /^check in$/i }))
    await expect.element(screen.getByText('Not checked in')).toBeVisible()
    await expect.element(screen.getByText(/Network unreachable/)).toBeVisible()
  })

  it('accepts a hardware wedge shortcode, serializes scans, and retries failed sends immediately', async () => {
    const serviceId = '9ff41440-0d63-428e-ad12-039d0c244ca8'
    let rejectFirst: (reason: Error) => void = () => {}
    let attempts = 0
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        if (String(input).endsWith('/api/v1/services'))
          return jsonResponse({
            services: [{ id: serviceId, status: 'CHECKIN_OPEN' }],
          })
        attempts++
        if (attempts === 1)
          return new Promise<Response>((_resolve, reject) => {
            rejectFirst = reject
          })
        return jsonResponse({
          outcome: 'CHECKED_IN',
          person: { full_name: 'Ada Okafor', member_code: 'CM-1001' },
        })
      })
    )
    const screen = await renderWithShell(<ScanPage />)
    await expect.element(screen.getByText('Ready to scan')).toBeVisible()
    await expect
      .element(screen.getByRole('button', { name: 'Start camera' }))
      .toBeEnabled()
    vi.spyOn(performance, 'now').mockReturnValue(100)
    const wedge = () => {
      for (const key of '9K4-M7X')
        window.dispatchEvent(
          new KeyboardEvent('keydown', { key, bubbles: true })
        )
      window.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })
      )
    }
    wedge()
    await expect.poll(() => attempts).toBe(1)
    wedge()
    expect(attempts).toBe(1)
    rejectFirst(new Error('Network unreachable'))
    await expect.element(screen.getByText('Not checked in')).toBeVisible()
    wedge()
    await expect.poll(() => attempts).toBe(2)
    await expect.element(screen.getByText('Checked in')).toBeVisible()
  })

  it('renders dashboard metrics and actionable access-denied states', async () => {
    const serviceId = '9ff41440-0d63-428e-ad12-039d0c244ca8'
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input)
        if (url.includes('/api/v1/services')) {
          return jsonResponse({
            services: [
              {
                id: serviceId,
                name: 'Youth Service',
                category: 'SUNDAY_SERVICE',
                status: 'CHECKIN_OPEN',
                scheduled_start_at: '2026-10-25T08:00:00Z',
                checkin_opens_at: '2026-10-25T07:00:00Z',
                checkin_closes_at: '2026-10-25T11:00:00Z',
                locked_eligible_member_count: null,
              },
            ],
          })
        }
        return jsonResponse({
          summary: {
            id: serviceId,
            name: 'Youth Service',
            status: 'CHECKIN_OPEN',
            total: 42,
            members: 30,
            first_timers: 12,
            returning_visitors: 0,
            eligible: 50,
            turnoutPercent: 60,
          },
        })
      })
    )

    const screen = await renderWithShell(
      <>
        <DashboardPage />
        <QueryState
          loading={false}
          error={new ApiError('Action not permitted', 403)}
        />
      </>
    )
    await expect.element(screen.getByText('60%')).toBeVisible()
    await expect.element(screen.getByText('Access denied')).toBeVisible()
  })

  it('renders attendance analytics with trend, cell, group, and absentee views', async () => {
    const serviceId = '9ff41440-0d63-428e-ad12-039d0c244ca8'
    const sundayId = '11111111-1111-4111-8111-111111111111'
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input)
        if (url.startsWith('/api/v1/services')) {
          return jsonResponse({
            services: [
              {
                id: serviceId,
                name: 'Youth Service',
                category: 'SUNDAY_SERVICE',
                status: 'CHECKIN_CLOSED',
                scheduled_start_at: '2026-10-25T08:00:00Z',
                checkin_opens_at: '2026-10-25T07:00:00Z',
                checkin_closes_at: '2026-10-25T11:00:00Z',
                locked_eligible_member_count: null,
              },
            ],
          })
        }
        if (url.startsWith('/api/v1/analytics')) {
          return jsonResponse({
            service: {
              id: serviceId,
              name: 'Youth Service',
              status: 'CHECKIN_CLOSED',
              scheduled_start_at: '2026-10-25T08:00:00Z',
            },
            summary: {
              total: 42,
              members: 30,
              first_timers: 8,
              returning_visitors: 4,
              eligible: 50,
              turnoutPercent: 60,
            },
            trend: [
              {
                id: '22222222-2222-4222-8222-222222222222',
                name: 'Youth Service',
                date: '2026-10-18T08:00:00.000Z',
                total: 36,
                members: 27,
                firstTimers: 6,
                returningVisitors: 3,
              },
              {
                id: sundayId,
                name: 'Youth Service',
                date: '2026-10-25T08:00:00.000Z',
                total: 42,
                members: 30,
                firstTimers: 8,
                returningVisitors: 4,
              },
            ],
            cells: [
              {
                id: '33333333-3333-4333-8333-333333333333',
                name: 'Ndar Region 1',
                region: 'NDAR',
                members: 4,
                attendees: 3,
                turnoutPercent: 75,
              },
            ],
            unassigned: { members: 5, attendees: 2 },
            departments: [
              {
                id: '44444444-4444-4444-8444-444444444444',
                name: 'Choir',
                members: 3,
                attendees: 2,
                turnoutPercent: 66.7,
              },
            ],
            absentees: [
              {
                id: '55555555-5555-4555-8555-555555555555',
                member_code: 'CM-1001',
                first_name: 'Ada',
                last_name: 'Okafor',
                cell_name: 'Ndar Region 1',
                last_attended_at: '2026-10-11T08:30:00.000Z',
              },
            ],
            entryMethods: {
              total: 42,
              qrAdoptionPercent: 88.1,
              methods: [
                {
                  method: 'QR_SCAN',
                  label: 'Camera QR Scan',
                  description:
                    'Scanned directly from physical or digital badge',
                  count: 31,
                  percent: 73.8,
                },
                {
                  method: 'SHORTCODE_ENTRY',
                  label: '6-Digit Shortcode',
                  description: 'Typed code or hardware wedge scanner',
                  count: 6,
                  percent: 14.3,
                },
                {
                  method: 'MANUAL_SEARCH',
                  label: 'Manual Phone Search',
                  description:
                    'Looked up by phone or name when card was missing',
                  count: 3,
                  percent: 7.1,
                },
                {
                  method: 'VISITOR_DESK_REGISTRATION',
                  label: 'Welcome Desk',
                  description: 'New first-timer registered on arrival',
                  count: 2,
                  percent: 4.8,
                },
              ],
            },
            latestSunday: {
              id: sundayId,
              name: 'Youth Service',
              date: '2026-10-25T08:00:00.000Z',
            },
          })
        }
        return jsonResponse({ error: 'Not found' }, 404)
      })
    )

    const screen = await renderWithShell(<AnalyticsPage />)
    await expect
      .element(screen.getByText('Sunday attendance trend'))
      .toBeVisible()
    await expect
      .element(screen.getByText('Check-in methods'))
      .toBeVisible()
    await expect.element(screen.getByText('88.1%')).toBeVisible()
    await expect.element(screen.getByText('QR scan')).toBeVisible()
    await expect.element(screen.getByText('Attendance by cell')).toBeVisible()
    await expect
      .element(screen.getByText('Attendance by Activity Group'))
      .toBeVisible()
    await expect
      .element(screen.getByText('Absent members this week'))
      .toBeVisible()
    await expect.element(screen.getByText('60%')).toBeVisible()
    await expect.element(screen.getByText('75%')).toBeVisible()
    await expect.element(screen.getByText('66.7%')).toBeVisible()
    await expect.element(screen.getByText('Ada Okafor')).toBeVisible()
    await expect
      .element(screen.getByText(/not assigned to a cell/))
      .toBeVisible()
    await expect
      .element(
        screen.getByRole('img', {
          name: /area chart of total attendance/i,
        })
      )
      .toBeVisible()
  })

  it('renders a downloadable card preview and issues cards by searching people', async () => {
    const personId = '9ff41440-0d63-428e-ad12-039d0c244ca8'
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input)
        if (
          url.includes(`/api/v1/people/${personId}/cards`) &&
          init?.method === 'POST'
        ) {
          return jsonResponse({
            card: {
              memberCode: 'CM-1002',
              shortCode: '4H7-P2W',
              credential: `cma://v1/${'B'.repeat(22)}`,
            },
          })
        }
        if (url.includes('/api/v1/people?q=')) {
          return jsonResponse({
            people: [
              {
                id: personId,
                member_code: 'CM-1002',
                first_name: 'Chidi',
                last_name: 'Nwosu',
                phone: '+2348030001111',
                lifecycle_stage: 'MEMBER',
              },
            ],
          })
        }
        if (url.includes('/api/v1/cards')) {
          return jsonResponse({ cards: [] })
        }
        return jsonResponse({}, 404)
      })
    )

    const screen = await renderWithShell(
      <>
        <CardDownloads
          card={{
            memberCode: 'CM-1001',
            shortCode: '9K4-M7X',
            credential: `cma://v1/${'A'.repeat(22)}`,
          }}
        />
        <CardsPage />
      </>
    )
    await expect
      .element(screen.getByAltText(/Attendance card for CM-1001/))
      .toBeVisible()
    await expect
      .element(screen.getByRole('button', { name: /download png/i }))
      .toBeEnabled()
    await expect
      .element(screen.getByRole('button', { name: /download printable pdf/i }))
      .toBeEnabled()

    await userEvent.type(screen.getByLabelText(/find person/i), 'Chidi')
    await expect.element(screen.getByText('Chidi Nwosu')).toBeVisible()
    await userEvent.click(screen.getByRole('button', { name: /^issue card$/i }))
    await expect
      .element(screen.getByAltText(/Attendance card for CM-1002/))
      .toBeVisible()
  })

  it('opens the card preview modal and returns with its back button', async () => {
    await page.viewport(390, 844)
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input)
        if (url.includes('/api/v1/cards')) {
          return jsonResponse({
            cards: [
              {
                id: '11111111-1111-4111-8111-111111111111',
                short_code: 'DST-0AT',
                person_id: '9ff41440-0d63-428e-ad12-039d0c244ca8',
                member_code: 'CM-1001',
                first_name: 'Chisom',
                last_name: 'Anigbo',
                issued_at: '2026-10-29T03:00:00Z',
                phone: null,
                phone_e164: null,
                lifecycle_stage: 'FIRST_TIMER',
                scan_count: 0,
                last_scanned_at: null,
                issued_by_name: 'Mafuyai jonah Trimwet',
              },
            ],
          })
        }
        return jsonResponse({ error: 'Unexpected request' }, 404)
      })
    )
    const screen = await renderWithShell(<CardsPage />)
    await userEvent.click(screen.getByRole('button', { name: /^view$/i }))
    await expect
      .element(screen.getByRole('heading', { name: 'Member check-in card' }))
      .toBeVisible()

    const back = screen.getByRole('button', { name: 'Back to cards' }).first()
    await userEvent.click(back)
    await expect
      .poll(() =>
        screen.getByRole('heading', { name: 'Member check-in card' }).query()
      )
      .toBeNull()
  })

  it('displays paginated members and opens individual attendance history when a member is selected', async () => {
    const personId = '9ff41440-0d63-428e-ad12-039d0c244ca8'
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input)
        if (url.includes(`/api/v1/people/${personId}/attendance`)) {
          return jsonResponse({
            person: {
              id: personId,
              member_code: 'CM-1001',
              first_name: 'Ada',
              last_name: 'Okafor',
              phone: '+2348031234567',
              lifecycle_stage: 'MEMBER',
              registered_at: '2026-09-01T08:00:00Z',
            },
            history: [
              {
                id: 'att-1',
                service_id: 'svc-1',
                service_name: 'Youth Sunday Celebration',
                service_category: 'SUNDAY_SERVICE',
                scheduled_start_at: '2026-10-25T08:00:00Z',
                checked_in_at: '2026-10-25T08:12:00Z',
                checkin_method: 'QR_CAMERA',
                snapshot_stage: 'MEMBER',
              },
            ],
          })
        }
        if (url.includes('/api/v1/people')) {
          return jsonResponse({
            people: [
              {
                id: personId,
                member_code: 'CM-1001',
                first_name: 'Ada',
                last_name: 'Okafor',
                phone: '+2348031234567',
                lifecycle_stage: 'MEMBER',
                registered_at: '2026-09-01T08:00:00Z',
                attendance_count: 1,
                last_attended_at: '2026-10-25T08:12:00Z',
              },
            ],
            total: 1,
            page: 1,
            pageSize: 15,
            totalPages: 1,
          })
        }
        return jsonResponse({}, 404)
      })
    )

    const screen = await renderWithShell(<DirectoryPage />)
    await expect.element(screen.getByText('Ada Okafor')).toBeVisible()
    await expect
      .element(screen.getByText(/Showing 1–1 of 1 person/i))
      .toBeVisible()

    await userEvent.click(screen.getByRole('button', { name: /view history/i }))
    await expect
      .element(screen.getByText('Youth Sunday Celebration'))
      .toBeVisible()
    await expect.element(screen.getByText('QR scan')).toBeVisible()
  })

  it('shows the real attendance count rather than the limited history length', async () => {
    const personId = '9ff41440-0d63-428e-ad12-039d0c244ca8'
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        if (String(input).includes('/attendance'))
          return jsonResponse({
            person: {
              id: personId,
              member_code: 'CM-1001',
              first_name: 'Ada',
              last_name: 'Okafor',
              attendance_count: 124,
              lifecycle_stage: 'MEMBER',
            },
            history: [
              {
                id: 'att-1',
                service_name: 'Sunday',
                service_category: 'SUNDAY_SERVICE',
                scheduled_start_at: '2026-10-25T08:00:00Z',
                checked_in_at: '2026-10-25T08:12:00Z',
                checkin_method: 'QR_SCAN',
              },
            ],
          })
        return jsonResponse({
          people: [
            {
              id: personId,
              member_code: 'CM-1001',
              first_name: 'Ada',
              last_name: 'Okafor',
              lifecycle_stage: 'MEMBER',
              attendance_count: 124,
            },
          ],
          total: 1,
          page: 1,
          totalPages: 1,
        })
      })
    )
    const screen = await renderWithShell(<DirectoryPage />)
    await userEvent.click(screen.getByRole('button', { name: /view history/i }))
    await expect.element(screen.getByText('124', { exact: true })).toBeVisible()
  })

  it('sends one directory query for a burst of typing', async () => {
    const requests: string[] = []
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        requests.push(String(input))
        return jsonResponse({ people: [], total: 0, page: 1, totalPages: 1 })
      })
    )
    const screen = await renderWithShell(<DirectoryPage />)
    await expect.element(screen.getByLabelText(/search by name/i)).toBeVisible()
    await userEvent.type(screen.getByLabelText(/search by name/i), 'Grace')
    await expect
      .poll(() => requests.filter((url) => url.includes('q=Grace')).length)
      .toBe(1)
    expect(
      requests.filter(
        (url) =>
          /[?&]q=/.test(url) && !url.includes('q=&') && !url.includes('q=Grace')
      ).length
    ).toBe(0)
  })

  it('does not leave an old card recipient actionable while a new name is being entered', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input)
        if (url.includes('/api/v1/people?q=Ada'))
          return jsonResponse({
            people: [
              {
                id: 'ada',
                member_code: 'CM-1001',
                first_name: 'Ada',
                last_name: 'Okafor',
                lifecycle_stage: 'MEMBER',
              },
            ],
          })
        if (url.includes('/api/v1/people?q=Bola'))
          return jsonResponse({
            people: [
              {
                id: 'bola',
                member_code: 'CM-1002',
                first_name: 'Bola',
                last_name: 'Okafor',
                lifecycle_stage: 'MEMBER',
              },
            ],
          })
        return jsonResponse({ people: [], cards: [] })
      })
    )
    const screen = await renderWithShell(<CardsPage />)
    const input = screen.getByLabelText('Find person')
    await userEvent.type(input, 'Ada')
    await expect.element(screen.getByText('Ada Okafor')).toBeVisible()
    await userEvent.clear(input)
    await userEvent.type(input, 'Bola')
    expect(screen.getByText('Ada Okafor').query()).toBeNull()
    await expect.element(screen.getByText('Bola Okafor')).toBeVisible()
  })

  it('renders reports with attendance count, missed-Sunday selector, and absentee filtering', async () => {
    const serviceId = '9ff41440-0d63-428e-ad12-039d0c244ca8'
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input)
        if (url === '/api/v1/services')
          return jsonResponse({
            services: [
              {
                id: serviceId,
                name: 'Sunday Service',
                category: 'SUNDAY_SERVICE',
                status: 'CHECKIN_CLOSED',
                scheduled_start_at: '2026-10-25T08:00:00Z',
                checkin_opens_at: '2026-10-25T07:00:00Z',
                checkin_closes_at: '2026-10-25T11:00:00Z',
                locked_eligible_member_count: 50,
                attendance_count: 38,
              },
            ],
          })
        if (url.includes('/api/v1/reports/absentees?count=3'))
          return jsonResponse({
            people: [
              {
                id: 'p1',
                member_code: 'CM-1001',
                first_name: 'Ada',
                last_name: 'Okafor',
                phone_e164: '+2348031234567',
                cell_name: 'Ndar Region 1',
                last_attended_at: '2026-10-04T08:00:00Z',
              },
            ],
          })
        if (url.includes('/api/v1/reports/absentees?count=2'))
          return jsonResponse({
            people: [
              {
                id: 'p1',
                member_code: 'CM-1001',
                first_name: 'Ada',
                last_name: 'Okafor',
                phone_e164: '+2348031234567',
                cell_name: 'Ndar Region 1',
                last_attended_at: '2026-10-04T08:00:00Z',
              },
              {
                id: 'p2',
                member_code: 'CM-1002',
                first_name: 'Chidi',
                last_name: 'Nwosu',
                phone_e164: null,
                cell_name: 'Across Region 2',
                last_attended_at: null,
              },
            ],
          })
        return jsonResponse({ error: 'Unexpected' }, 404)
      })
    )

    const screen = await renderWithShell(<ReportsPage />)
    await expect
      .element(screen.getByText(/38 people checked in/i))
      .toBeVisible()
    await expect.element(screen.getByText('Ada Okafor')).toBeVisible()
    await expect.element(screen.getByText('Chidi Nwosu')).toBeVisible()

    await userEvent.type(
      screen.getByLabelText('Filter follow-up list'),
      'Across'
    )
    expect(screen.getByText('Ada Okafor').query()).toBeNull()
    await expect.element(screen.getByText('Chidi Nwosu')).toBeVisible()

    await userEvent.clear(screen.getByLabelText('Filter follow-up list'))
    await userEvent.click(screen.getByLabelText('Consecutive missed Sundays'))
    await userEvent.click(page.getByRole('option', { name: 'Last 3 Sundays' }))
    await expect
      .element(screen.getByText(/Missed last 3 Sundays/i))
      .toBeVisible()
    await expect.element(screen.getByText('Ada Okafor')).toBeVisible()
    expect(screen.getByText('Chidi Nwosu').query()).toBeNull()
  })

  it('filters services by status and shows quick actions on an open service', async () => {
    const now = Date.now()
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        if (String(input) === '/api/v1/services')
          return jsonResponse({
            services: [
              {
                id: '11111111-1111-4111-8111-111111111111',
                name: 'Past Sunday',
                category: 'SUNDAY_SERVICE',
                status: 'CHECKIN_CLOSED',
                scheduled_start_at: new Date(now - 7 * 86_400_000).toISOString(),
                checkin_opens_at: new Date(now - 7 * 86_400_000).toISOString(),
                checkin_closes_at: new Date(now - 7 * 86_400_000 + 10_800_000).toISOString(),
                locked_eligible_member_count: 80,
                attendance_count: 64,
              },
              {
                id: '22222222-2222-4222-8222-222222222222',
                name: 'Live Sunday',
                category: 'SUNDAY_SERVICE',
                status: 'CHECKIN_OPEN',
                scheduled_start_at: new Date(now).toISOString(),
                checkin_opens_at: new Date(now - 3600_000).toISOString(),
                checkin_closes_at: new Date(now + 7200_000).toISOString(),
                locked_eligible_member_count: null,
                attendance_count: 19,
              },
            ],
          })
        return jsonResponse({ error: 'Unexpected' }, 404)
      })
    )

    const screen = await renderWithShell(<ServicesPage />)
    await expect.element(screen.getByText('Live Sunday')).toBeVisible()
    await expect.element(screen.getByText(/19 checked in/i)).toBeVisible()
    await expect.element(screen.getByRole('link', { name: /Open scanner/i })).toBeVisible()

    await userEvent.click(screen.getByRole('button', { name: 'Closed', exact: true }))
    expect(screen.getByText('Live Sunday').query()).toBeNull()
    await expect.element(screen.getByText('Past Sunday')).toBeVisible()
    await expect.element(screen.getByText(/64 checked in/i)).toBeVisible()
  })

  it('supports one-click manual check-in presets and logs them in recent check-ins', async () => {
    const serviceId = '9ff41440-0d63-428e-ad12-039d0c244ca8'
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input)
        if (url === '/api/v1/services')
          return jsonResponse({
            services: [
              {
                id: serviceId,
                name: 'Sunday Service',
                status: 'CHECKIN_OPEN',
                category: 'SUNDAY_SERVICE',
                scheduled_start_at: '2026-10-25T08:00:00Z',
                checkin_opens_at: '2026-10-25T07:00:00Z',
                checkin_closes_at: '2026-10-25T11:00:00Z',
                attendance_count: 5,
              },
            ],
          })
        if (url.startsWith('/api/v1/people?'))
          return jsonResponse({
            people: [
              {
                id: 'ada',
                first_name: 'Ada',
                last_name: 'Okafor',
                member_code: 'CM-1002',
                phone: '+234803*****92',
                lifecycle_stage: 'MEMBER',
              },
            ],
          })
        if (url.endsWith('/manual-check-ins'))
          return jsonResponse({ outcome: 'CHECKED_IN' })
        return jsonResponse({}, 404)
      })
    )

    const screen = await renderWithShell(<ScanPage />)
    await expect.element(screen.getByText(/5 recorded/i)).toBeVisible()
    await userEvent.type(screen.getByLabelText('Search by name or phone'), 'Ada')
    await expect.element(screen.getByText('CM-1002')).toBeVisible()
    await userEvent.click(screen.getByRole('button', { name: /Ada Okafor/ }))
    await userEvent.click(screen.getByRole('button', { name: 'Card damaged' }))
    await expect.element(screen.getByText('Recent check-ins (this session)')).toBeVisible()
    await expect.element(screen.getByText('Manual lookup')).toBeVisible()
  })

  it('ignores masked phones for WhatsApp links and confirms before replacing an active card', async () => {
    const maskedShare = buildWhatsAppShare({
      first_name: 'Ada',
      last_name: 'Okafor',
      member_code: 'CM-1001',
      short_code: '9K4-M7X',
      phone: '+234803*****92',
    })
    expect(maskedShare.whatsappUrl).toBeNull()

    const directShare = buildWhatsAppShare({
      first_name: 'Ada',
      last_name: 'Okafor',
      member_code: 'CM-1001',
      short_code: '9K4-M7X',
      phone_e164: '+2348031234567',
    })
    expect(directShare.whatsappUrl).toContain('https://wa.me/2348031234567')

    const personId = '11111111-1111-4111-8111-111111111111'
    const unissuedId = '22222222-2222-4222-8222-222222222222'
    const issuedPosts: string[] = []
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input)
        if (url.includes('/api/v1/cards')) {
          return jsonResponse({
            cards: [
              {
                id: 'card-1',
                short_code: '9K4-M7X',
                person_id: personId,
                member_code: 'CM-1001',
                first_name: 'Ada',
                last_name: 'Okafor',
                lifecycle_stage: 'MEMBER',
                scan_count: 3,
              },
            ],
            unissued: [
              {
                id: unissuedId,
                member_code: 'CM-1009',
                first_name: 'Bola',
                last_name: 'Adeyemi',
                lifecycle_stage: 'FIRST_TIMER',
                phone: '+234803*****99',
                registered_at: '2026-10-20T09:00:00Z',
              },
            ],
          })
        }
        if (url.includes('/api/v1/people?q=')) {
          return jsonResponse({
            people: [
              {
                id: personId,
                member_code: 'CM-1001',
                first_name: 'Ada',
                last_name: 'Okafor',
                phone: '+234803*****92',
                lifecycle_stage: 'MEMBER',
              },
            ],
          })
        }
        if (url.endsWith('/cards') && init?.method === 'POST') {
          issuedPosts.push(url)
          return jsonResponse({
            card: {
              memberCode: url.includes(unissuedId) ? 'CM-1009' : 'CM-1001',
              shortCode: '7P2-N4M',
              credential: `cma://v1/${'C'.repeat(22)}`,
            },
          })
        }
        return jsonResponse({}, 404)
      })
    )

    const screen = await renderWithShell(<CardsPage />)
    await expect.element(screen.getByText('Ada Okafor')).toBeVisible()

    // Searching a person with an active card offers Replace card with confirmation
    await userEvent.type(screen.getByLabelText(/find person/i), 'Ada')
    await expect.element(screen.getByText(/Active · 9K4-M7X/)).toBeVisible()
    await userEvent.click(screen.getByRole('button', { name: /replace card/i }))
    await expect
      .element(
        screen.getByRole('heading', { name: /Replace card for Ada Okafor\?/i })
      )
      .toBeVisible()
    expect(issuedPosts).toHaveLength(0)

    await userEvent.click(
      page.getByRole('alertdialog').getByRole('button', { name: 'Replace card' })
    )
    await expect.poll(() => issuedPosts.length).toBe(1)
    await expect
      .element(screen.getByAltText(/Attendance card for CM-1001/))
      .toBeVisible()

    // Unissued members tab supports 1-click issuance
    await userEvent.click(screen.getByRole('tab', { name: /Unissued members/i }))
    await expect.element(screen.getByText('Bola Adeyemi')).toBeVisible()
    await userEvent.click(screen.getByRole('button', { name: /^issue card$/i }))
    await expect
      .element(screen.getByAltText(/Attendance card for CM-1009/))
      .toBeVisible()
  })

  it('auto-formats shortcodes, toggles sound, and links to desk when scan search finds nobody', async () => {
    const serviceId = '9ff41440-0d63-428e-ad12-039d0c244ca8'
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input)
        if (url === '/api/v1/services')
          return jsonResponse({
            services: [
              {
                id: serviceId,
                name: 'Sunday Service',
                status: 'CHECKIN_OPEN',
                category: 'SUNDAY_SERVICE',
                scheduled_start_at: '2026-10-25T08:00:00Z',
                checkin_opens_at: '2026-10-25T07:00:00Z',
                checkin_closes_at: '2026-10-25T11:00:00Z',
              },
            ],
          })
        if (url.startsWith('/api/v1/people?'))
          return jsonResponse({ people: [] })
        return jsonResponse({}, 404)
      })
    )

    const screen = await renderWithShell(<ScanPage />)
    const codeInput = screen.getByLabelText(/card code/i)
    await userEvent.type(codeInput, '9k4m7x')
    await expect.element(codeInput).toHaveValue('9K4-M7X')

    await userEvent.click(screen.getByRole('button', { name: /sound on/i }))
    await expect
      .element(screen.getByRole('button', { name: /muted/i }))
      .toBeVisible()

    await userEvent.type(
      screen.getByLabelText('Search by name or phone'),
      'Unknown Visitor'
    )
    await expect
      .element(screen.getByRole('link', { name: /Register at Desk/i }))
      .toBeVisible()
  })

  it('auto-checks in on registration when a service is open and surfaces 409 duplicates automatically', async () => {
    const serviceId = '9ff41440-0d63-428e-ad12-039d0c244ca8'
    const checkinBodies: unknown[] = []
    let failDuplicateOnce = true
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input)
        if (url === '/api/v1/catalogs')
          return jsonResponse({
            compounds: [],
            departments: [],
            regions: [{ code: 'ACROSS', label: 'Across' }],
          })
        if (url === '/api/v1/cells') return jsonResponse({ cells: [] })
        if (url === '/api/v1/services')
          return jsonResponse({
            services: [
              {
                id: serviceId,
                name: 'Sunday Service',
                status: 'CHECKIN_OPEN',
                category: 'SUNDAY_SERVICE',
                scheduled_start_at: '2026-10-25T08:00:00Z',
                checkin_opens_at: '2026-10-25T07:00:00Z',
                checkin_closes_at: '2026-10-25T11:00:00Z',
              },
            ],
          })
        if (url === '/api/v1/people' && init?.method === 'POST') {
          if (failDuplicateOnce) {
            failDuplicateOnce = false
            return jsonResponse(
              {
                error: 'Possible duplicate.',
                matches: [
                  {
                    id: 'dup-1',
                    member_code: 'CM-1001',
                    first_name: 'Ada',
                    last_name: 'Okafor',
                    lifecycle_stage: 'MEMBER',
                    shared_phone: false,
                  },
                ],
              },
              409
            )
          }
          return jsonResponse(
            {
              person: {
                id: 'new-1',
                member_code: 'CM-2100',
                first_name: 'Ada',
                last_name: 'Okafor',
                lifecycle_stage: 'FIRST_TIMER',
              },
            },
            201
          )
        }
        if (url.endsWith('/cards') && init?.method === 'POST')
          return jsonResponse(
            {
              card: {
                memberCode: 'CM-2100',
                shortCode: 'NEW-210',
                credential: 'cma://v1/abcdefghijklmnopqrstuv',
              },
            },
            201
          )
        if (url.endsWith('/manual-check-ins') && init?.method === 'POST') {
          checkinBodies.push(JSON.parse(String(init.body)))
          return jsonResponse({ outcome: 'CHECKED_IN' })
        }
        return jsonResponse({}, 404)
      })
    )

    const screen = await renderWithShell(<DeskPage />)
    await expect
      .element(screen.getByLabelText(/Also check in to Sunday Service/i))
      .toHaveAttribute('aria-checked', 'true')
    await userEvent.type(screen.getByLabelText('First name'), 'Ada')
    await userEvent.type(screen.getByLabelText('Last name'), 'Okafor')
    await userEvent.type(screen.getByLabelText('Email'), 'ada2@example.org')
    await userEvent.click(screen.getByLabelText('Region'))
    await userEvent.click(page.getByRole('option', { name: 'Across' }))
    await userEvent.type(screen.getByLabelText('Compound'), 'Stone city')
    await userEvent.click(screen.getByLabelText('Birth month'))
    await userEvent.click(page.getByRole('option', { name: 'March' }))
    await userEvent.type(screen.getByLabelText('Birth day'), '12')
    await userEvent.click(
      screen.getByLabelText('Person agrees to this privacy notice')
    )

    // First submit returns 409 with matches -> surfaces duplicate automatically
    await userEvent.click(
      screen.getByRole('button', { name: 'Register person' })
    )
    await expect.element(screen.getByText('CM-1001')).toBeVisible()

    // Confirm distinct and submit -> registers, issues card, and auto-checks in
    await userEvent.click(
      screen.getByLabelText(
        'I checked the matches and confirm this is a different person'
      )
    )
    await userEvent.click(
      screen.getByRole('button', { name: 'Register person' })
    )
    await expect
      .element(screen.getByText('Registered, card generated, and checked in.'))
      .toBeVisible()
    await expect
      .element(screen.getByText('Checked in to Sunday Service'))
      .toBeVisible()
    expect(checkinBodies).toHaveLength(1)
    expect(checkinBodies[0]).toMatchObject({
      personId: 'new-1',
      method: 'VISITOR_DESK_REGISTRATION',
    })
  })

  it('filters active cards by scan activity and batch-issues selected unissued members', async () => {
    const issuedIds: string[] = []
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input)
        if (url.includes('/api/v1/cards')) {
          return jsonResponse({
            cards: [
              {
                id: 'c1',
                short_code: 'AAA-111',
                person_id: 'p1',
                member_code: 'CM-1001',
                first_name: 'Scanned',
                last_name: 'Member',
                lifecycle_stage: 'MEMBER',
                scan_count: 5,
              },
              {
                id: 'c2',
                short_code: 'BBB-222',
                person_id: 'p2',
                member_code: 'CM-1002',
                first_name: 'Fresh',
                last_name: 'Visitor',
                lifecycle_stage: 'FIRST_TIMER',
                scan_count: 0,
              },
            ],
            unissued: [
              {
                id: 'u1',
                member_code: 'CM-1003',
                first_name: 'Grace',
                last_name: 'One',
                lifecycle_stage: 'FIRST_TIMER',
                registered_at: '2026-10-20T09:00:00Z',
              },
              {
                id: 'u2',
                member_code: 'CM-1004',
                first_name: 'Grace',
                last_name: 'Two',
                lifecycle_stage: 'MEMBER',
                registered_at: '2026-10-21T09:00:00Z',
              },
            ],
          })
        }
        if (url.endsWith('/cards') && init?.method === 'POST') {
          const match = /\/people\/([^/]+)\/cards$/.exec(url)
          const pid = match?.[1] ?? 'unknown'
          issuedIds.push(pid)
          return jsonResponse({
            card: {
              memberCode: pid === 'u1' ? 'CM-1003' : 'CM-1004',
              shortCode: pid === 'u1' ? 'GR1-AAA' : 'GR2-BBB',
              credential: `cma://v1/${'D'.repeat(22)}`,
            },
          })
        }
        return jsonResponse({}, 404)
      })
    )

    const screen = await renderWithShell(<CardsPage />)
    await expect.element(screen.getByText('Scanned Member')).toBeVisible()
    await expect.element(screen.getByText('Fresh Visitor')).toBeVisible()

    await userEvent.click(
      screen.getByRole('button', { name: 'Never scanned' })
    )
    expect(screen.getByText('Scanned Member').query()).toBeNull()
    await expect.element(screen.getByText('Fresh Visitor')).toBeVisible()

    await userEvent.click(screen.getByRole('tab', { name: /Unissued members/i }))
    await userEvent.click(screen.getByLabelText('Select Grace One'))
    await userEvent.click(screen.getByLabelText('Select Grace Two'))
    await userEvent.click(
      screen.getByRole('button', { name: /Issue selected \(2\)/i })
    )
    await expect.poll(() => issuedIds.length).toBe(2)
    expect(issuedIds).toEqual(['u1', 'u2'])
  })

  it('shows sticky bulk actions when active cards are marked and revokes selected cards after confirmation', async () => {
    const revokedIds: string[] = []
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input)
        if (url.includes('/api/v1/cards') && !url.endsWith('/revoke')) {
          return jsonResponse({
            cards: [
              {
                id: 'c1',
                short_code: 'AAA-111',
                person_id: 'p1',
                member_code: 'CM-1001',
                first_name: 'Ada',
                last_name: 'Okafor',
                lifecycle_stage: 'MEMBER',
                scan_count: 2,
              },
            ],
            unissued: [],
          })
        }
        if (url.endsWith('/revoke') && init?.method === 'POST') {
          const match = /\/cards\/([^/]+)\/revoke$/.exec(url)
          if (match) revokedIds.push(match[1])
          return jsonResponse({ ok: true })
        }
        return jsonResponse({}, 404)
      })
    )

    const screen = await renderWithShell(<CardsPage />)
    await expect.element(screen.getByText('Ada Okafor')).toBeVisible()
    await userEvent.click(screen.getByLabelText('Select Ada Okafor'))

    const bar = screen.getByRole('region', {
      name: 'Selected active card actions',
    })
    await expect.element(bar).toBeVisible()
    await expect
      .element(bar.getByRole('button', { name: /Print A4 sheet \(1\)/i }))
      .toBeVisible()
    await expect
      .element(bar.getByRole('button', { name: /Copy list/i }))
      .toBeVisible()
    await userEvent.click(
      bar.getByRole('button', { name: /Revoke selected \(1\)/i })
    )
    await userEvent.click(
      page
        .getByRole('alertdialog')
        .getByRole('button', { name: 'Revoke 1 card' })
    )
    await expect.poll(() => revokedIds.length).toBe(1)
    expect(revokedIds).toEqual(['c1'])
  })

  it('allows registering a new profile directly as an existing church member on Desk', async () => {
    const payloads: { lifecycleStage?: string }[] = []
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input)
        if (url === '/api/v1/catalogs')
          return jsonResponse({
            compounds: [],
            departments: [],
            regions: [{ code: 'NDAR', label: 'Ndar' }],
          })
        if (url === '/api/v1/cells') return jsonResponse({ cells: [] })
        if (url === '/api/v1/services') return jsonResponse({ services: [] })
        if (url === '/api/v1/people' && init?.method === 'POST') {
          const body = JSON.parse(String(init.body)) as {
            lifecycleStage?: string
          }
          payloads.push(body)
          return jsonResponse(
            {
              person: {
                id: 'member-new-1',
                member_code: 'CM-2200',
                first_name: 'Chidi',
                last_name: 'Nwosu',
                lifecycle_stage: body.lifecycleStage ?? 'FIRST_TIMER',
              },
            },
            201
          )
        }
        if (url.endsWith('/cards') && init?.method === 'POST')
          return jsonResponse(
            {
              card: {
                memberCode: 'CM-2200',
                shortCode: 'MEM-220',
                credential: 'cma://v1/abcdefghijklmnopqrstuv',
              },
            },
            201
          )
        return jsonResponse({}, 404)
      })
    )

    const screen = await renderWithShell(<DeskPage />)
    await userEvent.click(
      screen.getByRole('button', { name: /Church member/i })
    )
    await userEvent.type(screen.getByLabelText('First name'), 'Chidi')
    await userEvent.type(screen.getByLabelText('Last name'), 'Nwosu')
    await userEvent.type(screen.getByLabelText('Email'), 'chidi@example.org')
    await userEvent.click(screen.getByLabelText('Region'))
    await userEvent.click(page.getByRole('option', { name: 'Ndar' }))
    await userEvent.type(screen.getByLabelText('Compound'), 'Gungdul')
    await userEvent.click(screen.getByLabelText('Birth month'))
    await userEvent.click(page.getByRole('option', { name: 'May' }))
    await userEvent.type(screen.getByLabelText('Birth day'), '14')
    await userEvent.click(
      screen.getByLabelText('Person agrees to this privacy notice')
    )
    await userEvent.click(
      screen.getByRole('button', { name: 'Register person' })
    )

    await expect.poll(() => payloads.length).toBe(1)
    expect(payloads[0].lifecycleStage).toBe('MEMBER')
    await expect
      .element(screen.getByText('Member', { exact: true }))
      .toBeVisible()
  })

  it('recovers from a revoked-card scan in one tap and handles already-checked-in revoked cards', async () => {
    const serviceId = '9ff41440-0d63-428e-ad12-039d0c244ca8'
    const manualCalls: { personId?: string; reason?: string }[] = []
    let alreadyCheckedIn = false
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input)
        if (url === '/api/v1/services')
          return jsonResponse({
            services: [
              {
                id: serviceId,
                name: 'Sunday Service',
                status: 'CHECKIN_OPEN',
                category: 'SUNDAY_SERVICE',
                scheduled_start_at: '2026-10-25T08:00:00Z',
                checkin_opens_at: '2026-10-25T07:00:00Z',
                checkin_closes_at: '2026-10-25T11:00:00Z',
              },
            ],
          })
        if (url.endsWith('/check-ins') && init?.method === 'POST') {
          return jsonResponse({
            outcome: 'CARD_REVOKED',
            person: {
              id: 'person-revoked-1',
              full_name: 'Ada Okafor',
              member_code: 'CM-1001',
            },
            active_short_code: '7P2-N4M',
            already_checked_in: alreadyCheckedIn,
          })
        }
        if (url.endsWith('/manual-check-ins') && init?.method === 'POST') {
          manualCalls.push(
            JSON.parse(String(init.body)) as {
              personId?: string
              reason?: string
            }
          )
          return jsonResponse({ outcome: 'CHECKED_IN' })
        }
        return jsonResponse({}, 404)
      })
    )

    const screen = await renderWithShell(<ScanPage />)
    const codeInput = screen.getByLabelText(/card code/i)
    await userEvent.type(codeInput, '9K4-M7X')
    await userEvent.click(screen.getByRole('button', { name: /^check in$/i }))

    await expect.element(screen.getByText('Card inactive')).toBeVisible()
    await expect
      .element(screen.getByText(/Ada Okafor · CM-1001/))
      .toBeVisible()
    await expect
      .element(screen.getByText(/current code: 7P2-N4M/i))
      .toBeVisible()

    await userEvent.click(
      screen.getByRole('button', { name: 'Check in without card' })
    )
    await expect.poll(() => manualCalls.length).toBe(1)
    expect(manualCalls[0]).toMatchObject({
      personId: 'person-revoked-1',
      reason: 'Card replaced',
    })
    await expect.element(screen.getByText('Checked in')).toBeVisible()

    // Scanning another revoked card for someone already checked in shows Already checked in without button
    alreadyCheckedIn = true
    await userEvent.type(codeInput, '2BC-3DF')
    await userEvent.click(screen.getByRole('button', { name: /^check in$/i }))
    await expect.element(screen.getByText('Already checked in')).toBeVisible()
    expect(
      screen.getByRole('button', { name: 'Check in without card' }).query()
    ).toBeNull()
  })

  it('switches to Find member tab on mobile and checks in with a one-tap Forgot QR card preset', async () => {
    await page.viewport(390, 844)
    const serviceId = '9ff41440-0d63-428e-ad12-039d0c244ca8'
    const manualCalls: { personId?: string; reason?: string }[] = []
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input)
        if (url === '/api/v1/services')
          return jsonResponse({
            services: [
              {
                id: serviceId,
                name: 'Sunday Service',
                status: 'CHECKIN_OPEN',
                category: 'SUNDAY_SERVICE',
                scheduled_start_at: '2026-10-25T08:00:00Z',
                checkin_opens_at: '2026-10-25T07:00:00Z',
                checkin_closes_at: '2026-10-25T11:00:00Z',
              },
            ],
          })
        if (url.startsWith('/api/v1/people?'))
          return jsonResponse({
            people: [
              {
                id: 'ada',
                first_name: 'Ada',
                last_name: 'Okafor',
                member_code: 'CM-1001',
                phone: '+234803*****92',
                lifecycle_stage: 'MEMBER',
              },
            ],
          })
        if (url.endsWith('/manual-check-ins') && init?.method === 'POST') {
          manualCalls.push(
            JSON.parse(String(init.body)) as {
              personId?: string
              reason?: string
            }
          )
          return jsonResponse({ outcome: 'CHECKED_IN' })
        }
        return jsonResponse({}, 404)
      })
    )

    const screen = await renderWithShell(<ScanPage />)
    await userEvent.click(screen.getByRole('tab', { name: /Find member/i }))
    await userEvent.type(
      screen.getByLabelText('Search by name or phone'),
      '9K4-M7X'
    )
    await expect.element(screen.getByText('CM-1001')).toBeVisible()
    await userEvent.click(screen.getByRole('button', { name: /Ada Okafor/ }))
    await userEvent.click(
      screen.getByRole('button', { name: 'Forgot QR card' })
    )
    await expect.poll(() => manualCalls.length).toBe(1)
    expect(manualCalls[0]).toMatchObject({
      personId: 'ada',
      reason: 'Forgot QR card',
    })
    await expect.element(screen.getByText('Checked in')).toBeVisible()
  })

  it('offers Reprint current card without revoking and shows a post-batch print prompt', async () => {
    const personId = '11111111-1111-4111-8111-111111111111'
    let cardPosts = 0
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input)
        if (url.includes('/api/v1/cards')) {
          return jsonResponse({
            cards: [
              {
                id: 'c1',
                short_code: '9K4-M7X',
                person_id: personId,
                member_code: 'CM-1001',
                first_name: 'Ada',
                last_name: 'Okafor',
                lifecycle_stage: 'MEMBER',
                scan_count: 1,
              },
            ],
            unissued: [
              {
                id: 'u1',
                member_code: 'CM-1003',
                first_name: 'Grace',
                last_name: 'One',
                lifecycle_stage: 'MEMBER',
                registered_at: '2026-10-20T09:00:00Z',
              },
              {
                id: 'u2',
                member_code: 'CM-1004',
                first_name: 'Grace',
                last_name: 'Two',
                lifecycle_stage: 'MEMBER',
                registered_at: '2026-10-21T09:00:00Z',
              },
            ],
          })
        }
        if (url.includes('/api/v1/people?q=')) {
          return jsonResponse({
            people: [
              {
                id: personId,
                member_code: 'CM-1001',
                first_name: 'Ada',
                last_name: 'Okafor',
                lifecycle_stage: 'MEMBER',
              },
            ],
          })
        }
        if (url.endsWith('/cards') && init?.method === 'POST') {
          cardPosts++
          return jsonResponse({
            card: {
              memberCode: `CM-100${cardPosts + 2}`,
              shortCode: `GR${cardPosts}-AAA`,
              credential: `cma://v1/${'E'.repeat(22)}`,
            },
          })
        }
        return jsonResponse({}, 404)
      })
    )

    const screen = await renderWithShell(<CardsPage />)
    await expect.element(screen.getByText('Ada Okafor')).toBeVisible()
    await userEvent.type(screen.getByLabelText(/find person/i), 'Ada')
    await userEvent.click(
      screen.getByRole('button', { name: /Reprint current card/i })
    )
    await expect
      .element(screen.getByRole('heading', { name: 'Member check-in card' }))
      .toBeVisible()
    expect(cardPosts).toBe(0)
    await userEvent.click(
      screen.getByRole('button', { name: 'Back to cards' }).first()
    )

    await userEvent.click(screen.getByRole('tab', { name: /Unissued members/i }))
    await userEvent.click(screen.getByLabelText('Select Grace One'))
    await userEvent.click(screen.getByLabelText('Select Grace Two'))
    await userEvent.click(
      screen.getByRole('button', { name: /Issue selected \(2\)/i })
    )
    await expect
      .element(screen.getByText('2 new cards ready to print'))
      .toBeVisible()
    await expect
      .element(
        screen.getByRole('button', { name: /Download A4 print sheet \(2\)/i })
      )
      .toBeVisible()
  })

  it('supports one-click Quick check in from Existing member search results on Desk', async () => {
    const serviceId = '9ff41440-0d63-428e-ad12-039d0c244ca8'
    const manualBodies: { personId?: string; reason?: string }[] = []
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input)
        if (url.startsWith('/api/v1/catalogs'))
          return jsonResponse({ compounds: [], departments: [], regions: [] })
        if (url.startsWith('/api/v1/cells')) return jsonResponse({ cells: [] })
        if (url.endsWith('/manual-check-ins') && init?.method === 'POST') {
          manualBodies.push(
            JSON.parse(String(init.body)) as {
              personId?: string
              reason?: string
            }
          )
          return jsonResponse({ outcome: 'CHECKED_IN' })
        }
        if (url.startsWith('/api/v1/services'))
          return jsonResponse({
            services: [
              {
                id: serviceId,
                name: 'Sunday Service',
                category: 'SUNDAY_SERVICE',
                status: 'CHECKIN_OPEN',
                scheduled_start_at: '2026-10-25T08:00:00Z',
                checkin_opens_at: '2026-10-25T07:00:00Z',
                checkin_closes_at: '2026-10-25T11:00:00Z',
              },
            ],
          })
        if (url.startsWith('/api/v1/people?'))
          return jsonResponse({
            people: [
              {
                id: 'ada-id',
                member_code: 'CM-1001',
                first_name: 'Ada',
                last_name: 'Okafor',
                phone: '+234803*****92',
                lifecycle_stage: 'MEMBER',
                attendance_count: 3,
              },
            ],
          })
        return jsonResponse({}, 404)
      })
    )

    const screen = await renderWithShell(<DeskPage />)
    await userEvent.click(screen.getByLabelText('Existing member'))
    await userEvent.type(
      screen.getByLabelText('Search members by name, phone or code'),
      'Ada'
    )
    await expect.element(screen.getByText('CM-1001')).toBeVisible()
    await userEvent.click(
      screen.getByRole('button', { name: /^Quick check-in$/i })
    )
    await expect.poll(() => manualBodies.length).toBe(1)
    expect(manualBodies[0]).toMatchObject({
      personId: 'ada-id',
      reason: 'Forgot QR card',
    })
    await expect
      .element(screen.getByText('Ada Okafor — checked in.'))
      .toBeVisible()
    await expect
      .element(screen.getByText('Checked in', { exact: true }))
      .toBeVisible()
  })
})
