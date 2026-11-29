import {
  CalendarDays,
  ChartNoAxesCombined,
  CreditCard,
  LayoutDashboard,
  MessageSquare,
  ScanLine,
  Sparkles,
  UserRoundPlus,
  Users,
  ShieldCheck,
  ListChecks,
  TrendingUp,
  UsersRound,
  FileSpreadsheet,
} from 'lucide-react'
import { type SidebarData } from '../types'

/**
 * Navigation is grouped by the job a person is doing, not by feature name.
 * Item titles are the keys used for role access (see features/cmams/access.ts),
 * so a group with no permitted items is hidden automatically.
 */
export const sidebarData: SidebarData = {
  user: { name: 'Grace Arena Staff', email: 'Grace Arena', avatar: '' },
  teams: [{ name: 'Grace Arena', logo: ScanLine, plan: 'Mega Youth Church' }],
  navGroups: [
    {
      title: 'Insights',
      items: [
        { title: 'Dashboard', url: '/dashboard', icon: LayoutDashboard },
        { title: 'Analytics', url: '/analytics', icon: TrendingUp },
        { title: 'Reports', url: '/reports', icon: ChartNoAxesCombined },
        { title: 'Sheet Uploads', url: '/sheets', icon: FileSpreadsheet },
      ],
    },
    {
      title: 'Sunday',
      items: [
        { title: 'Services', url: '/services', icon: CalendarDays },
        { title: 'Scan', url: '/scan', icon: ScanLine },
        { title: 'Registration', url: '/desk', icon: UserRoundPlus },
        { title: 'First-Timers', url: '/first-timers', icon: Sparkles },
      ],
    },
    {
      title: 'People',
      items: [
        { title: 'Members', url: '/members', icon: Users },
        { title: 'Cells', url: '/cells', icon: UsersRound },
        { title: 'Cards', url: '/cards', icon: CreditCard },
      ],
    },
    {
      title: 'Admin',
      items: [
        { title: 'SMS', url: '/sms', icon: MessageSquare },
        { title: 'Staff', url: '/staff', icon: ShieldCheck },
        { title: 'Catalogs', url: '/catalogs', icon: ListChecks },
      ],
    },
  ],
}
