import { createFileRoute, Outlet } from '@tanstack/react-router'
import { requireSession } from '../auth-guard.ts'
import '../quiet/quiet.css'

// The screens in the new look. The others stay under `_authed` until they are replaced, one at a time.
export const Route = createFileRoute('/_quiet')({
  beforeLoad: ({ context, location }) => requireSession(context.queryClient, location),
  component: () => (
    <div className="nt min-h-dvh bg-background">
      <Outlet />
    </div>
  ),
})
