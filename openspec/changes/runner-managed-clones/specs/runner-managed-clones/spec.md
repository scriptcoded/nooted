# Spec Delta

## Purpose

Lets the runner work on a repository given only its git address, so nobody has to clone, update or repair a checkout for it.

## ADDED Requirements

### Requirement: Clone from an address
For each git address in `repos` the runner SHALL keep one clone in its own data folder and use it as that project's main checkout. It SHALL reuse an existing clone after a restart. An interrupted clone SHALL NOT be mistaken for a complete one.

#### Scenario: First start
- **WHEN** the runner starts with an address it has not cloned before
- **THEN** it says that it is cloning, clones the repo and starts the project

#### Scenario: Restart
- **WHEN** the runner starts again with the same address
- **THEN** the existing clone, its worktrees and its tracked requests are used

#### Scenario: Interrupted clone
- **WHEN** the runner is killed in the middle of cloning and started again
- **THEN** it clones again from the beginning

#### Scenario: Own checkout untouched
- **WHEN** the person has a checkout of the same repo elsewhere with uncommitted work
- **THEN** no file, branch or setting in it is changed

### Requirement: Clone failures are isolated
A repo that cannot be cloned SHALL stop only its own project. The runner SHALL name the repo and git's reason once per distinct reason, SHALL retry by itself, and SHALL NOT wait for a password or other input.

#### Scenario: No access
- **WHEN** one of two addresses needs credentials that the machine does not have
- **THEN** the other project runs, and the message names the repo that failed and why

#### Scenario: Network comes back
- **WHEN** cloning failed because there was no network, and the network returns
- **THEN** the project starts without a restart of the runner

### Requirement: Clones are kept up to date
The runner SHALL regularly fetch a clone of its own and move its default branch forward to the remote's, and SHALL do so before it starts or releases a request. It SHALL only ever fast-forward, and SHALL NOT do it while a merge or push of that repo is under way.

#### Scenario: Someone else pushed
- **WHEN** a teammate pushes to the default branch and a new request then arrives
- **THEN** its worktree starts from the teammate's commit, without anyone updating the clone

#### Scenario: Settings pushed later
- **WHEN** a repo has no `.nooted/runner.yml` when the runner starts, and one is pushed later
- **THEN** the project starts within two minutes, without a restart

#### Scenario: Push still pending
- **WHEN** an approved change is merged in the clone but the push is waiting to be retried
- **THEN** updating the clone does not discard the merged commit

### Requirement: Access is checked at startup
For each clone of its own the runner SHALL check once per start, without changing the remote, that it may push to the default branch, and that git knows whom to name as the author of commits. A failed check SHALL be reported with the repo's name and how to fix it, and SHALL NOT stop the project.

#### Scenario: Read-only access
- **WHEN** the machine can clone the repo but not push to it
- **THEN** the runner warns at startup that approved changes cannot be released

#### Scenario: No git identity
- **WHEN** git has no user name or email configured
- **THEN** the runner warns at startup and says which settings are missing

### Requirement: One project, one repo
When two entries in `repos` lead to the same Nooted project, the runner SHALL use the first and skip the other with a message naming both.

#### Scenario: Path and address of the same repo
- **WHEN** `repos` lists a checkout and then the address of the same repo
- **THEN** each request is handled once, in the checkout, and the message says that the address was skipped

### Requirement: Init needs an own checkout
`init` SHALL refuse a repo that is listed by address, and SHALL say to run it on a checkout listed by path or to commit the files by hand.

#### Scenario: Init on an address
- **WHEN** the user runs `init` for a project that is listed by address
- **THEN** nothing is written and the message says what to do instead
