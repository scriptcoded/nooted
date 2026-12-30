## REMOVED Requirements

### Requirement: Floating button
**Reason**: The button is replaced by the docked bar (see `sdk-report-bar`).
**Migration**: `init({ button: false })` keeps working. It hides the bar, which then only shows while something is being written or sent. The button's saved position is not used.
