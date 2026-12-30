## Purpose

Lets the embedding app offer its own data with a report, chosen by the person who reports.

## ADDED Requirements

### Requirement: Offering items
`nooted.offer(items)` SHALL set the items the app offers, replacing earlier ones. Each has an `id` (1 to 40 of `a-z`, `0-9`, `-`, not starting with `-`), a one-line `label` of 1 to 60 characters, a `get` function and optionally `checked`. At most 3 are shown; invalid and extra ones are left out with a `[nooted]` warning. The call SHALL NOT enable Nooted or load the SDK.

#### Scenario: Offered before loading
- **WHEN** an app offers an item while the SDK isn't loaded, and the SDK loads later
- **THEN** the report bar shows the item

#### Scenario: Nooted off
- **WHEN** an app offers items on a device where Nooted isn't enabled
- **THEN** nothing is loaded, shown or read

#### Scenario: Invalid item
- **WHEN** one of two items has an empty label
- **THEN** only the other is shown and a warning is logged

### Requirement: Choosing items
The report form SHALL show one checkbox per offered item with its label, unchecked unless the item has `checked: true`. Only checked items SHALL be sent. This SHALL also work in preview mode.

#### Scenario: Default
- **WHEN** a person sends a report without touching the box of an item that isn't pre-checked
- **THEN** `get` is never called and nothing of the item is sent

#### Scenario: From the preview
- **WHEN** a person checks an item and sends from a preview link
- **THEN** the file is added to the request with the report

### Requirement: Reading an item
The SDK SHALL call `get` when the item becomes checked in the report being written, or when the form first shows a pre-checked item. It MAY return, or resolve to, a `Blob`, `ArrayBuffer`, `Uint8Array` or string (sent as UTF-8). The bytes SHALL be kept with the draft, also across a reload, until the item is unchecked or the report is sent. The row SHALL show their size.

#### Scenario: Data from that moment
- **WHEN** a person checks an item and sends two minutes later
- **THEN** the file holds what `get` returned when the box was checked

#### Scenario: Check again
- **WHEN** a person unchecks an item and checks it again
- **THEN** `get` is called again and the new bytes replace the old

#### Scenario: Reload
- **WHEN** the page reloads with an item checked and read
- **THEN** the draft still holds its bytes

### Requirement: Slow or failing items
While a checked item is being read, the row SHALL say so and Send SHALL wait. If `get` throws, rejects, returns nothing or an unsupported value, or takes more than 10 seconds, the item SHALL be unchecked and its row SHALL say in words that it couldn't be read. The report SHALL remain sendable, and nothing the app does here SHALL break the bar.

#### Scenario: Never answers
- **WHEN** `get` returns a promise that never resolves
- **THEN** after 10 seconds the box is unchecked with a message and Send works

#### Scenario: Unchecked while reading
- **WHEN** a person unchecks an item that is still being read
- **THEN** Send works at once and a late result is thrown away

### Requirement: Size in the bar
The SDK SHALL NOT send more than 5 MB of files in one report. An item that would pass the limit SHALL be unchecked and its row SHALL say it is too large. If the compressed report with its files is over the report size limit, the form SHALL say so and keep the draft, so that an item can be unchecked.

#### Scenario: One large item
- **WHEN** `get` returns 6 MB
- **THEN** the box is unchecked, the row says it is too large, and the report can be sent without it

#### Scenario: Too large together
- **WHEN** the captures and files together pass the report limit
- **THEN** nothing is uploaded or queued, and the form says what to remove
