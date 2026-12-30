import { createFileRoute, Outlet, useMatchRoute, useNavigate } from '@tanstack/react-router'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useState } from 'react'
import { Alert, AppBar, Box, Button, Chip, Divider, ListItemIcon, Menu, MenuItem, Toolbar, Typography } from '@mui/material'
import PauseIcon from '@mui/icons-material/Pause'
import PlayArrowIcon from '@mui/icons-material/PlayArrow'
import KeyboardArrowDownIcon from '@mui/icons-material/KeyboardArrowDown'
import SmartToyOutlinedIcon from '@mui/icons-material/SmartToyOutlined'
import LogoutIcon from '@mui/icons-material/Logout'
import { meQuery } from '../queries.ts'
import { signOut } from '../quiet/session.ts'
import { usePause } from '../quiet/usePause.ts'
import { requireSession } from '../auth-guard.ts'
import { MuiRoot } from '../components/MuiRoot.tsx'

export const Route = createFileRoute('/_authed')({
  beforeLoad: ({ context, location }) => requireSession(context.queryClient, location),
  component: () => (
    <MuiRoot>
      <AuthedLayout />
    </MuiRoot>
  ),
})

function AuthedLayout() {
  const me = useQuery(meQuery)
  const queryClient = useQueryClient()
  const navigate = useNavigate()
  // The request table has too many columns for the width of the other pages.
  const isTable = Boolean(useMatchRoute()({ to: '/projects/$projectId' }))
  const [anchor, setAnchor] = useState<HTMLElement | null>(null)
  const pause = usePause()

  return (
    <>
      <AppBar position="static">
        <Toolbar sx={{ flexWrap: 'wrap', columnGap: 1 }}>
          <Typography variant="h6" component="a" href="/" onClick={(e) => { e.preventDefault(); void navigate({ to: '/' }) }} sx={{ color: 'inherit', textDecoration: 'none' }}>
            nooted
          </Typography>
          <Box sx={{ flexGrow: 1 }} />
          {pause.paused && (
            <Box role="status" data-testid="pause-notice" sx={{ display: 'flex', alignItems: 'center', gap: 0.5, minWidth: 0 }}>
              <PauseIcon fontSize="small" />
              <Typography variant="body2">Agent work is paused by {pause.paused.by}</Typography>
            </Box>
          )}
          {pause.toggle && (
            <Button
              color="inherit"
              data-testid="pause-button"
              disabled={pause.busy}
              onClick={pause.toggle}
              startIcon={pause.paused ? <PlayArrowIcon /> : <PauseIcon />}
              sx={{ textTransform: 'none' }}
            >
              {pause.label}
            </Button>
          )}
          {me.data && (
            <>
              {me.data.isAdmin && <Chip label="Admin" size="small" color="secondary" sx={{ mr: 1 }} />}
              <Button
                color="inherit"
                data-testid="user-menu-button"
                aria-haspopup="menu"
                aria-expanded={anchor ? 'true' : undefined}
                endIcon={<KeyboardArrowDownIcon />}
                onClick={(e) => setAnchor(e.currentTarget)}
                sx={{ textTransform: 'none', maxWidth: { xs: 160, sm: 'none' } }}
              >
                <Typography noWrap>{me.data.name || me.data.email}</Typography>
              </Button>
              <Menu anchorEl={anchor} open={anchor !== null} onClose={() => setAnchor(null)} slotProps={{ list: { 'aria-label': 'Account' } }}>
                <MenuItem
                  data-testid="menu-connected-agents"
                  onClick={() => {
                    setAnchor(null)
                    void navigate({ to: '/settings/agents' })
                  }}
                >
                  <ListItemIcon>
                    <SmartToyOutlinedIcon fontSize="small" />
                  </ListItemIcon>
                  Connected agents
                </MenuItem>
                <Divider />
                <MenuItem data-testid="menu-sign-out" onClick={() => void signOut(queryClient)}>
                  <ListItemIcon>
                    <LogoutIcon fontSize="small" />
                  </ListItemIcon>
                  Sign out
                </MenuItem>
              </Menu>
            </>
          )}
        </Toolbar>
      </AppBar>
      <Box
        component="main"
        sx={{
          boxSizing: 'border-box',
          maxWidth: isTable ? 1200 : 760,
          mx: 'auto',
          px: 'clamp(16px, 4vw, 40px)',
          pt: '44px',
          pb: 9,
          '@media (max-width: 760px)': { pt: 2 },
        }}
      >
        {pause.error && <Alert severity="error" sx={{ mb: 2 }}>{pause.error}</Alert>}
        <Outlet />
      </Box>
    </>
  )
}
