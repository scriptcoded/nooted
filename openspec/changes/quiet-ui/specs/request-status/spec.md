## ADDED Requirements

### Requirement: One wording for a request's state
A request's status, agent activity, preview and deployment SHALL be turned into one title, text, icon and main action by a single shared module. Yellow SHALL be used only when it is a person's turn, and the alert colour only when something is wrong. No meaning SHALL be carried by colour alone.

#### Scenario: Ready for review
- **WHEN** a request is In progress and the agent waits for a review of round 2
- **THEN** the title is "Your turn: try round 2" and the main action is Open preview

#### Scenario: Agent working
- **WHEN** the agent reports that it is making the change
- **THEN** the title says so, the text gives the elapsed time, and nothing is marked as a person's turn

### Requirement: A silent runner never looks busy
When activity is older than 60 seconds, the state SHALL be "Runner not responding" with when it was last seen, whatever the last reported activity was.

#### Scenario: Runner stopped during work
- **WHEN** the last report said Implementing and is 3 minutes old
- **THEN** the title is "Runner not responding" and no spinner is shown

### Requirement: Production wording follows the project
Wording about production SHALL depend on how the project releases, and SHALL be left out when that isn't known.

#### Scenario: GitHub releases
- **WHEN** a done request is live on dev in a project that releases with GitHub releases
- **THEN** it says "Goes to production with the next GitHub release."

#### Scenario: Unknown
- **WHEN** nothing reports deployments
- **THEN** it says "Merged" for a released change and "Done" for one marked Done by hand, and mentions neither dev nor production
