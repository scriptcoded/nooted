import { createTheme } from '@mui/material/styles'
import '@nooted/shared/tokens.css'

const control = 'var(--nt-control)'
const text = (size: string) => ({ fontSize: `var(--nt-text-${size})` })

/** Material UI's own look, in the console's sizes (tokens.css), so the older screens are as compact as the new one. */
export const theme = createTheme({
  colorSchemes: { light: true, dark: true },
  typography: {
    h5: { ...text('title'), lineHeight: 1.2 },
    h6: { ...text('status'), lineHeight: 1.5 },
    subtitle1: text('body'),
    subtitle2: text('second'),
    body1: text('body'),
    body2: text('second'),
    caption: text('small'),
    button: text('second'),
  },
  components: {
    MuiButton: { styleOverrides: { root: { minHeight: control, paddingBlock: 0 } } },
    MuiIconButton: { styleOverrides: { root: { width: control, height: control, padding: 0 } } },
    MuiOutlinedInput: { styleOverrides: { root: { minHeight: control, borderRadius: 'var(--nt-r-field)' }, input: { paddingBlock: 0, height: control } } },
    MuiInputLabel: {
      styleOverrides: {
        outlined: { '&:not(.MuiInputLabel-shrink)': { transform: `translate(14px, calc((${control} - 1.4375em) / 2)) scale(1)` } },
      },
    },
    MuiFormControlLabel: { styleOverrides: { root: { minHeight: control } } },
    MuiMenuItem: { styleOverrides: { root: { minHeight: control, paddingBlock: 0 } } },
    MuiListItem: { styleOverrides: { root: { minHeight: control } } },
    MuiTabs: { styleOverrides: { root: { minHeight: control } } },
    MuiTab: { styleOverrides: { root: { minHeight: control, paddingBlock: 0 } } },
    MuiTableCell: { styleOverrides: { root: { ...text('second'), padding: '8px 16px' } } },
    MuiToolbar: { styleOverrides: { root: { '&&': { minHeight: `calc(${control} + 12px)` } } } },
  },
})
