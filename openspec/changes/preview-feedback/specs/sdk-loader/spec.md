# Spec Delta

## MODIFIED Requirements

### Requirement: Inline loader
The loader SHALL be an inline script with the project key and Nooted URL embedded. When neither `nooted:enabled` is set in `localStorage` nor a preview token is held in this tab's `sessionStorage`, it SHALL make no network requests and register no listeners. When the page address carries a `nooted=<token>` fragment parameter, it SHALL move that token into this tab's `sessionStorage`, remove only that parameter from the address without adding a history entry, and load the SDK. Its minified, gzipped size SHALL be at most 1 KB.

#### Scenario: Disabled device
- **WHEN** a page with the loader is opened on a device where Nooted was never enabled
- **THEN** no request is made to the Nooted server

#### Scenario: Preview link
- **WHEN** a page with the loader is opened at `https://preview.example/#nooted=<token>` on a device where Nooted was never enabled
- **THEN** the token is kept for this tab only, the fragment is gone from the address bar, `nooted:enabled` is not set, and the SDK is loaded

#### Scenario: Other fragment content
- **WHEN** the fragment is `#/settings&nooted=<token>`
- **THEN** only the `nooted` parameter is removed and the app's own fragment is left as it was

#### Scenario: Enabled device
- **WHEN** a page with the loader is opened and `nooted:enabled` is set
- **THEN** the loader injects an async script for `<nooted>/sdk/v1/nooted.js` before the app bundle has finished loading
