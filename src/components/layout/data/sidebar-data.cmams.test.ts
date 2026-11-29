import { describe, expect, it } from 'vitest'
import { sidebarData } from './sidebar-data'

describe('CMAMS navigation', () => {
  it('shows only the church operations', () => {
    const links = sidebarData.navGroups.flatMap((group) =>
      group.items.map((item) => item.title)
    )
    expect(links).toEqual([
      'Dashboard',
      'Analytics',
      'Reports',
      'Sheet Uploads',
      'Services',
      'Scan',
      'Registration',
      'First-Timers',
      'Members',
      'Cells',
      'Cards',
      'SMS',
      'Staff',
      'Catalogs',
    ])
  })

  it('groups pages by the job someone is doing', () => {
    expect(sidebarData.navGroups.map((group) => group.title)).toEqual([
      'Insights',
      'Sunday',
      'People',
      'Admin',
    ])
  })
})
