# Spec Delta

## MODIFIED Requirements

### Requirement: Protected files
The runner SHALL refuse to release a branch whose changes touch protected paths: `.nooted/`, `NOOTED.md`, worktrunk config (`.config/wt.toml`), `.claude/`, `.github/workflows/`, `.git*` files, and any additional paths the project's settings list (from the repo file or the config). Additional paths SHALL only add to the built-in list, never remove from it. It SHALL tell the person which files, and the change SHALL go through normal review outside the runner.

#### Scenario: Workflow edited
- **WHEN** an approved branch modifies `.github/workflows/ci.yml`
- **THEN** it is not released and the thread names the file

#### Scenario: Runner settings edited
- **WHEN** an approved branch modifies `.nooted/runner.yml`
- **THEN** it is not released and the thread names the file

#### Scenario: Extras add, never remove
- **WHEN** the project's settings list `docs/` as protected
- **THEN** a change under `docs/` is refused and a change to `.github/workflows/` is still refused
