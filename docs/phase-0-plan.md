# Phase 0 implementation plan

> Kept as a record. For the current product, see the [README](../README.md).

Status: approved scope is Phase 0 only. Phase 1 needs separate approval.

## Question to answer

Can a local tool, with no AI calls, find real problems in branches written by
several coding agents, and help a developer decide what to merge first?

## Rules for this phase

1. Windows is the primary platform.
2. The engine has no console output and no UI assumptions, so a dashboard can use it.
3. The core is MIT and free. No paid API, service, account or telemetry.
4. DEYRON never says code is correct or safe. It says what was checked, on which
   commit, and what was not checked.
5. DEYRON never changes the branches, index, working files or objects of the
   repository it inspects. Its own evidence file is the only thing it stores there,
   in `.git/deyron/`.
6. Work stays on `feature/phase-0-prototype`. Nothing is pushed or published.

## Scope

| In | Out (later phases) |
|---|---|
| Find agent branches and worktrees | Launching or managing agents |
| Re-run checks on the exact merged result | Dashboard, web server, desktop app |
| Mark old evidence stale | Hooks, GitHub Action, plugins |
| Flag deleted, skipped or weakened tests | AI review |
| Test branches together | Automatic merging or pushing |
| Suggested merge order with reasons | Container isolation |

## Design

```
CLI (thin) ──┐
             ├─> engine ─> report (versioned JSON) + live events
dashboard ───┘     │
(later)            ├─ discover   branches, worktrees, likely agent
                   ├─ workbench  scratch repository that borrows Git objects
                   ├─ runner     runs a check, kills process trees on timeout
                   ├─ tamper     test and check-configuration changes
                   ├─ combine    conflicts and combined test runs
                   ├─ evidence   results keyed by exact content
                   └─ plan       verdicts, order, files needing attention
```

Decisions:

- **TypeScript on Node, no dependencies.** Node 26 runs it without a build step.
  Publishing to npm will need a build step in Phase 1.
- **Scratch repository instead of `git worktree add`.** It reads the original's
  objects through Git alternates, so merges never write to the original.
- **A fresh folder per run.** Slower than reusing one, but no leftovers can affect a
  result.
- **Evidence is keyed by content**: file tree, command, setup, linked folders,
  platform and Node version. If any of these change, the evidence no longer applies.
- **Check the merged result, not the branch alone**, because that is what lands.
- **Base first.** If the base branch fails its own checks, no branch is judged.
- **A failed run is repeated once.** Fail then pass is reported as unstable, never
  as passed.

## Verdicts

| Verdict | Meaning |
|---|---|
| `checked` | Checks passed on the merged result and with the others in the plan. Still needs review |
| `needs-decision` | Checks passed, but something needs a person, such as a removed test |
| `blocked` | Conflicts, or checks failed alone or in combination |
| `unverified` | No usable evidence |

## Tests

- Unit tests for each detector, including cases that must **not** raise an alert.
- Integration tests on real Git repositories, with spaces and non-English letters in
  paths, line-ending differences, process trees and long paths.
- A before/after snapshot proving the inspected repository is unchanged.
- A wording test: no verdict or summary may claim code is correct or safe.

## Validation

| Criterion (from the approved plan) | How it is measured |
|---|---|
| Finds real problems in 3 of 5 repositories | Real agent branches, each finding checked by hand |
| 5 of 10 interviewed developers would use it weekly | Interviews. These need people and cannot be simulated |

Public repositories are inspected without running their code, because that code is
untrusted. Full runs use repositories whose code is trusted here.

False alarms are counted and reported next to real findings.
