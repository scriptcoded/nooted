import { Chip, CircularProgress, Tooltip } from '@mui/material'
import HourglassEmptyIcon from '@mui/icons-material/HourglassEmpty'
import HourglassTopIcon from '@mui/icons-material/HourglassTop'
import ChatBubbleOutlinedIcon from '@mui/icons-material/ChatBubbleOutlined'
import WarningAmberIcon from '@mui/icons-material/WarningAmber'
import CloudOffIcon from '@mui/icons-material/CloudOff'
import { useMediaQuery } from '@mui/material'
import { ACTIVITY_LABELS, isActivityState, isWorkingState } from '@nooted/shared/activity'

export function ActivityChip({ activity }: { activity: { state: string; stale: boolean } | null }) {
  const reducedMotion = useMediaQuery('(prefers-reduced-motion: reduce)')
  if (!activity) return null

  if (activity.stale) {
    return (
      <Tooltip title="Runner not responding">
        <Chip size="small" variant="outlined" icon={<CloudOffIcon />} label="offline" data-testid="activity-chip" />
      </Tooltip>
    )
  }

  if (!isActivityState(activity.state)) {
    return <Chip size="small" variant="outlined" label={activity.state} data-testid="activity-chip" />
  }

  const label = ACTIVITY_LABELS[activity.state]
  if (isWorkingState(activity.state)) {
    return (
      <Chip
        size="small"
        variant="outlined"
        color="info"
        label={label}
        data-testid="activity-chip"
        icon={reducedMotion ? <HourglassTopIcon /> : <CircularProgress size={12} thickness={6} aria-hidden sx={{ ml: '6px !important' }} />}
      />
    )
  }
  const icon =
    activity.state === 'queued' || activity.state === 'held' ? <HourglassEmptyIcon /> : activity.state === 'waiting' ? <ChatBubbleOutlinedIcon /> : <WarningAmberIcon />
  return (
    <Chip
      size="small"
      variant="outlined"
      color={activity.state === 'needs_attention' ? 'warning' : 'info'}
      icon={icon}
      label={label}
      data-testid="activity-chip"
    />
  )
}
