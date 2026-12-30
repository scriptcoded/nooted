## ADDED Requirements

### Requirement: Files under a report
Under each report that has files, the request page SHALL show each file's label, size and a Download link. While the preview is ready and the file has a link path, it SHALL also show "Open on preview", opening that path on the preview's address in a new tab, without a preview token. A failed result SHALL be said in words. Labels SHALL be rendered only as text.

#### Scenario: Ready
- **WHEN** a file has the path `/replay.html#abc` and the preview is ready
- **THEN** "Open on preview" opens that path on the current preview address

#### Scenario: Preview not ready
- **WHEN** there is no preview, it isn't ready, or the request is Done or Dismissed
- **THEN** only Download is offered

#### Scenario: Failed
- **WHEN** a file's result is `timed_out`
- **THEN** the row says that opening it on the preview took too long, and Download works

#### Scenario: Phone
- **WHEN** the page is shown at 390 px width on a touch screen
- **THEN** long labels wrap, and Download and Open follow the sizes in "Sizes follow the pointer"
