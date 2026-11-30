import { useEffect, useState, type ReactNode } from 'react'
import { Alert, Box, CircularProgress, Typography, useMediaQuery } from '@mui/material'
import type { AlertColor } from '@mui/material'
import HourglassEmptyIcon from '@mui/icons-material/HourglassEmpty'
import HourglassTopIcon from '@mui/icons-material/HourglassTop'
import ChatBubbleOutlinedIcon from '@mui/icons-material/ChatBubbleOutlined'
import WarningAmberIcon from '@mui/icons-material/WarningAmber'
import CloudOffIcon from '@mui/icons-material/CloudOff'
import { ACTIVITY_LABELS, isActivityState, isWorkingState } from '@nooted/shared/activity'
import { formatElapsed, formatElapsedShort, formatLastSeen } from '@nooted/shared/activity-format'

export type ActivityInfo = { state: string; detail: string | null; since: number; heartbeatAt: number; stale: boolean }

function useNow(): number {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(id)
  }, [])
  return now
}

function staticIcon(state: string): ReactNode {
  switch (state) {
    case 'queued':
      return <HourglassEmptyIcon fontSize="inherit" />
    case 'waiting':
      return <ChatBubbleOutlinedIcon fontSize="inherit" />
    case 'needs_attention':
      return <WarningAmberIcon fontSize="inherit" />
    default:
      return <HourglassTopIcon fontSize="inherit" />
  }
}

export function ActivityBanner({ activity }: { activity: ActivityInfo | null }) {
  const now = useNow()
  const reducedMotion = useMediaQuery('(prefers-reduced-motion: reduce)')
  if (!activity) return null

  if (activity.stale) {
    const seen = formatLastSeen(now - activity.heartbeatAt)
    return (
      <Alert
        severity="warning"
        variant="outlined"
        icon={<CloudOffIcon fontSize="inherit" />}
        role="status"
        aria-live="polite"
        data-testid="activity-banner"
        sx={{ alignItems: 'center' }}
      >
        <Typography component="span" sx={{ fontWeight: 700 }}>
          Runner not responding
        </Typography>
        <Typography component="span" variant="body2" color="text.secondary">
          {' · '}last seen {seen}
        </Typography>
      </Alert>
    )
  }

  const known = isActivityState(activity.state)
  const label = known ? ACTIVITY_LABELS[activity.state as keyof typeof ACTIVITY_LABELS] : activity.state
  const working = isWorkingState(activity.state)
  const elapsed = now - activity.since
  const severity: AlertColor = activity.state === 'needs_attention' ? 'warning' : 'info'
  const icon = working ? (
    reducedMotion ? (
      <HourglassTopIcon fontSize="inherit" />
    ) : (
      <CircularProgress size={20} thickness={5} aria-hidden />
    )
  ) : (
    staticIcon(activity.state)
  )
  const time = working ? formatElapsed(elapsed) : `for ${formatElapsedShort(elapsed)}`

  return (
    <Alert
      severity={known ? severity : 'info'}
      variant="outlined"
      icon={icon}
      role="status"
      aria-live="polite"
      aria-label={`Agent activity: ${label}`}
      data-testid="activity-banner"
      sx={{ alignItems: 'center' }}
    >
      <Box sx={{ display: 'flex', flexWrap: 'wrap', alignItems: 'baseline', columnGap: 1 }}>
        <Typography component="span" sx={{ fontWeight: 700 }}>
          {label}
        </Typography>
        {/* Plain text only: React escapes it, never inject HTML. */}
        {activity.detail && (
          <Typography component="span" variant="body2" sx={{ overflowWrap: 'anywhere' }}>
            {activity.detail}
          </Typography>
        )}
        <Typography component="span" variant="body2" color="text.secondary">
          {time}
        </Typography>
      </Box>
    </Alert>
  )
}
