## ADDED Requirements

### Requirement: Files in the digest
The digest SHALL list each report's files with that report: item id, file id, size, the label quoted as data, and the link path or result when there is one. It SHALL NOT include any of a file's contents.

#### Scenario: Request with a file
- **WHEN** an agent reads a request whose report has a file
- **THEN** the digest lists it without its contents, and a label with Markdown can't change the digest's structure

### Requirement: File tools
`list_report_files` (scope `feedback.read`) SHALL return a request's files, newest first, with id, item id, label, size and link. `set_report_file_link` (scope `feedback.collaborate`) SHALL take a request id, a file id and a path or a result, or neither to clear (see `report-files`). Both SHALL follow the project scope.

#### Scenario: Link set
- **WHEN** an agent with `feedback.collaborate` sets a valid path on a file
- **THEN** `list_report_files` and the console return it

#### Scenario: Other project
- **WHEN** an agent names a file in a project its user can't see
- **THEN** the tool returns a not-found error and nothing changes

#### Scenario: Read-only agent
- **WHEN** an agent without `feedback.collaborate` calls `set_report_file_link`
- **THEN** it is refused
