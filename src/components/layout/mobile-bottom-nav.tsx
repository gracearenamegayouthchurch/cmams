import { Link, useRouterState } from '@tanstack/react-router'
import {
  CalendarDays,
  LayoutDashboard,
  ScanLine,
  Sparkles,
  UserRoundPlus,
  Users,
  type LucideIcon,
} from 'lucide-react'
import { type Staff } from '@/lib/cmams-api'
import { cn } from '@/lib/utils'
import { visibleNavigation } from '@/features/cmams/access'

type NavEntry = {
  key: string
  label: string
  to: string
  icon: LucideIcon
}

const MOBILE_SHORTCUTS: NavEntry[] = [
  { key: 'Scan', label: 'Scan', to: '/scan', icon: ScanLine },
  { key: 'Registration', label: 'Desk', to: '/desk', icon: UserRoundPlus },
  { key: 'Services', label: 'Services', to: '/services', icon: CalendarDays },
  { key: 'Dashboard', label: 'Dashboard', to: '/dashboard', icon: LayoutDashboard },
  { key: 'Members', label: 'Members', to: '/members', icon: Users },
  { key: 'First-Timers', label: 'Visitors', to: '/first-timers', icon: Sparkles },
]

/**
 * Sticky 1-tap bottom navigation bar on mobile viewports for high-frequency
 * Sunday and pastoral workflows.
 */
export function MobileBottomNav({ role }: { role: Staff['role'] }) {
  const pathname = useRouterState({ select: (state) => state.location.pathname })
  const allowed = new Set(visibleNavigation(role))
  const items = MOBILE_SHORTCUTS.filter((item) => allowed.has(item.key)).slice(
    0,
    4
  )

  if (items.length <= 1) return null

  return (
    <nav
      aria-label='Quick navigation'
      className='fixed inset-x-0 bottom-0 z-40 border-t border-border/80 bg-background/95 backdrop-blur supports-[backdrop-filter]:bg-background/85 md:hidden'
    >
      <div
        className='grid h-14'
        style={{ gridTemplateColumns: `repeat(${items.length}, minmax(0, 1fr))` }}
      >
        {items.map((item) => {
          const active = pathname === item.to || pathname.startsWith(`${item.to}/`)
          const Icon = item.icon
          return (
            <Link
              key={item.to}
              to={item.to}
              className={cn(
                'flex flex-col items-center justify-center gap-0.5 text-[11px] font-medium transition-colors',
                active
                  ? 'text-primary'
                  : 'text-muted-foreground hover:text-foreground'
              )}
            >
              <Icon className='size-4' aria-hidden='true' />
              <span>{item.label}</span>
            </Link>
          )
        })}
      </div>
    </nav>
  )
}
