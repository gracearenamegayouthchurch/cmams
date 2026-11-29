import { createFileRoute } from '@tanstack/react-router'
import { SheetUploadsPage } from '@/features/cmams/sheets'

export const Route = createFileRoute('/_authenticated/sheets/')({
  component: SheetUploadsPage,
})
