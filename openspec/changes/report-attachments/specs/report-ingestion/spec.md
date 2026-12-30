## MODIFIED Requirements

### Requirement: Raw report storage
The system SHALL store each accepted report's raw payload, linked to its report comment, so that digests can be built or rebuilt from it later. It is stored unchanged, except that a report's files are stored on their own (see `report-files`) and left out of it. The raw payload as a whole SHALL NOT be exposed through the console API; the item detail and capture endpoints of `feedback-detail` MAY serve parts of it (metadata and captures) to project members.

#### Scenario: Raw data kept
- **WHEN** a report without files is accepted
- **THEN** its raw payload is stored and can be read back byte for byte by the server

#### Scenario: Report with files
- **WHEN** a report with a file is accepted
- **THEN** the stored payload has the same note and captures and no file data

#### Scenario: Raw payload not served
- **WHEN** a member uses the console API
- **THEN** no endpoint returns the stored payload as a whole or the compressed blob
