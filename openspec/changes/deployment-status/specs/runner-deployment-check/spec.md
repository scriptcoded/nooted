## Purpose
Lets the runner find out which merged changes each environment of an app is running.

## ADDED Requirements

### Requirement: Deployment settings
`.nooted/runner.yml` MAY have `deploy` with `release` (`github_release` or `push_to_main`), `production` and, for `github_release` only, `dev`: version URLs. At least one URL is required, and `push_to_main` requires `production`. URLs SHALL be `https` without a user name or password. Like the other settings it is read as committed on the default branch. A project without `deploy` SHALL not be checked.

#### Scenario: Valid settings
- **WHEN** the committed file names `release: github_release` with `dev` and `production`
- **THEN** both URLs are checked for that project

#### Scenario: Plain HTTP
- **WHEN** a URL starts with `http:`
- **THEN** the file is invalid and the message names the key

### Requirement: Version URL answer
A version URL SHALL count only when it answers 200 within 10 seconds, without a redirect, with at most 4 KiB of JSON whose `commit` is a full commit hash. Other keys are ignored. The runner SHALL send no credentials and SHALL NOT log, store or send on the body.

#### Scenario: Good answer
- **WHEN** the URL answers `{"commit": "<40 hex characters>"}`
- **THEN** that commit is what the environment runs

#### Scenario: Short hash or tag
- **WHEN** `commit` is `8a78078` or `v1.0.0`
- **THEN** the answer is rejected

#### Scenario: Redirect
- **WHEN** the URL answers with a redirect
- **THEN** it is not followed

### Requirement: Inclusion by ancestry
An environment SHALL include a request when the merge commit is an ancestor of, or equal to, the commit it runs, as git tells in the runner's copy of the repo. When the runner lacks a commit it SHALL fetch the remote, at most once per 5 minutes per repo, and while it cannot tell it SHALL report nothing for that environment.

#### Scenario: Later commit deployed
- **WHEN** the environment runs a commit made after the merge
- **THEN** the request is reported as included

#### Scenario: Rollback
- **WHEN** the environment goes back to a commit older than the merge
- **THEN** the request is reported as not included

#### Scenario: Unknown commit
- **WHEN** the environment runs a commit that is not on the remote
- **THEN** nothing about that environment is changed

### Requirement: Failed checks change nothing
When a version URL is unreachable or its answer is rejected, the runner SHALL keep what was reported before, SHALL log the problem once until it changes or ends, and SHALL NOT comment or ask for attention.

#### Scenario: Environment down
- **WHEN** production does not answer for an hour
- **THEN** requests shown as live stay so, and the log says once that it does not answer

### Requirement: Checking
While running, the runner SHALL check each project with `deploy` once a minute, without delaying its polling of requests. It SHALL read the version URLs only when `list_deployments` returns requests, once per URL per round, and SHALL report the release model and each value that differs from what Nooted has.

#### Scenario: Nothing waiting
- **WHEN** no request of the project is waiting
- **THEN** no version URL is read

#### Scenario: Runner was off
- **WHEN** a change reached dev while the runner was stopped
- **THEN** it is reported in the first round after the start

### Requirement: Merge is reported
After a successful push the runner SHALL report the merge commit to Nooted before it marks the request Done. If Nooted cannot take it, the runner SHALL keep the commit across restarts and retry until it is accepted or the request is dismissed or deleted.

#### Scenario: Nooted unreachable
- **WHEN** the push succeeds while Nooted does not answer
- **THEN** the commit is reported later and the request is marked Done

#### Scenario: Dry run
- **WHEN** a release is a dry run
- **THEN** no merge commit is reported
