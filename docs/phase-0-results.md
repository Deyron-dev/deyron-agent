# Phase 0 results

> Kept as a record of what was tried with the prototype on 2026-12-26. Several limitations below were
> fixed since: see [how it works](how-it-works.md) for the current ones. The interviews were stopped.

Date: 2026-12-26. Windows 10, Node 26.15.1, Git 2.56.1. Cost: $0.

## Were the criteria met?

| Criterion | Result |
|---|---|
| Finds real problems in 3 of 5 repositories | **Met, narrowly.** Real problems in 5 of 5. In 3 of 5 it found problems GitHub does not show |
| 5 of 10 interviewed developers would use it weekly | **Not measured.** No interviews have been done |

Phase 0 is therefore not passed yet. The technical half holds up; demand is unknown.

## Test 1: 29 open agent pull requests in 5 public repositories

Their code was fetched but never run, so this test covers conflicts and weakened
tests only. Results were compared with GitHub's own merge status.

| Repository | PRs | What it found | Does GitHub show it? |
|---|---|---|---|
| Cap-go/capacitor-inappbrowser | 4 | 815 conflicts with both 825 and 833 | No. GitHub calls all three "clean" |
| cloudflare/cloudflare-os | 4 | 1509 conflicts with 1487 | No. GitHub calls both "clean" |
| exactly/exa | 12 | 2691 conflicts with 1784. 11 of the PRs form one stack | No. GitHub calls both mergeable |
| OriginTrail/dkg | 6 | All 6 conflict with the base | Yes for 3. GitHub had no answer for the other 3 |
| trpc/trpc | 3 | All 3 conflict with `main` | Yes for 1. The other 2 target different branches |

The conflicting lines were read by hand for all three "No" rows.

## Test 2: five agents working at the same time

Five Claude agents got ordinary tasks on a scratch copy of this project, each in its
own worktree. They were not told that conflicts were being studied. Every agent
reported its full test suite passing.

| Branch | Result |
|---|---|
| markdown-report, more-test-runners, split-checker | Checked, and pass when merged together |
| config-file | Blocked: conflicts with markdown-report |
| branch-age | Your call: a test failed, then passed on a repeat. Also conflicts with two branches |

It took 201 seconds and 8 test runs. Plain Git merges confirmed every conflict. The
unstable test was a real defect in this project's own tests, and is now fixed.

**What it missed:**
- `split-checker` was "checked" but has a type error, because the check given was
  `npm test` and that does not check types. Passing tests are not proof of correct code.
- Two agents both raised the report version to 1, each with a different meaning.
  That line merges without a conflict, so nothing reported it.

## False alarms

The first version raised 18 "changes how the project is tested" alerts on the public
repositories. None of the changes weakened a check. It also repeated one conflict 10
times across a stack of pull requests.

After the fixes there are 0 alerts and 1 conflict for that stack. The alert now fires
only when a check is removed or made lenient. The fix was tuned on these same
repositories, so the true false-alarm rate on new ones is unknown.

## Not proven

- **Branches that merge cleanly but break together.** This is the strongest selling
  point. It works in automated tests, but no real example turned up in Test 2, and
  Test 1 could not look for one.
- **Catching weakened tests.** No real case was found, only automated tests.
- **Fair sampling.** The repositories were picked because they have many agent pull
  requests. Five is a small number.
- **Other systems.** macOS and Linux have not been tried.

## Limitations

- The check runs agent-written code with your permissions. There is no sandbox.
- Linked folders such as `node_modules` are shared, so a check can write into them.
- If Windows refuses to start a program ("Access is denied"), it can be reported as a
  failed test. This was seen while building the demo.
- One base branch per run. A pull request that targets another branch is compared
  with the wrong one unless `--base` is set.
- A stack is only recognised while the upper branch contains the lower one's latest commit.
- Submodules, Git LFS and tests that need Git history or tags are not supported.
- Weakened tests are found by text patterns, which can be fooled.
- Tests repeat for every branch and combination, so slow test suites will be slow here.

## What this suggests

The value is strongest where many branches are open at once. GitHub judges each pull
request alone; nobody tells the developer how they affect each other. Stacks, target
branches and quiet reports matter more than expected.

The next step should be the interviews, using this prototype, before building more.
