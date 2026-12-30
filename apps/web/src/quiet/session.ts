import type { QueryClient } from '@tanstack/react-query'

/** Signs out here and at the identity provider, which then returns to /signed-out. */
export async function signOut(queryClient: QueryClient): Promise<void> {
  const res = await fetch('/auth/logout', { method: 'POST' })
  queryClient.clear()
  const { redirectTo } = res.ok ? ((await res.json()) as { redirectTo: string }) : { redirectTo: '/signed-out' }
  window.location.href = redirectTo
}
