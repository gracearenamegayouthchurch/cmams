import { Outlet, useRouteContext } from '@tanstack/react-router'
import { getCookie } from '@/lib/cookies'
import { cn } from '@/lib/utils'
import { LayoutProvider } from '@/context/layout-provider'
import { SearchProvider } from '@/context/search-provider'
import { SidebarInset, SidebarProvider } from '@/components/ui/sidebar'
import { AppSidebar } from '@/components/layout/app-sidebar'
import { MobileBottomNav } from '@/components/layout/mobile-bottom-nav'
import { SkipToMain } from '@/components/skip-to-main'
import { visibleNavigation } from '@/features/cmams/access'

type AuthenticatedLayoutProps = {
  children?: React.ReactNode
}

export function AuthenticatedLayout({ children }: AuthenticatedLayoutProps) {
  const { staff } = useRouteContext({ from: '/_authenticated' })
  const defaultOpen = getCookie('sidebar_state') !== 'false'
  return (
    <SearchProvider allowedItems={visibleNavigation(staff.role)}>
      <LayoutProvider>
        <SidebarProvider defaultOpen={defaultOpen}>
          <SkipToMain />
          <AppSidebar staff={staff} />
          <SidebarInset
            className={cn(
              '@container/content',
              'has-data-[layout=fixed]:h-svh',
              'peer-data-[variant=inset]:has-data-[layout=fixed]:h-[calc(100svh-(var(--spacing)*4))]'
            )}
          >
            {children ?? <Outlet />}
          </SidebarInset>
          <MobileBottomNav role={staff.role} />
        </SidebarProvider>
      </LayoutProvider>
    </SearchProvider>
  )
}
