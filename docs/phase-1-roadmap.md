# DEYRON Agent: assessment and Phase 1 roadmap

> Kept as a record. It describes the prototype before the first release, and many of its problems are
> fixed since. For the current state, see the [README](../README.md) and [how it works](how-it-works.md).

Date: 2026-12-26. Code assessed: `feature/phase-0-prototype` at `f5eddae`.
Status: **proposal, waiting for approval.** Nothing in the milestones has been built.

How to read the claims:

- **Tested**: run on this PC, in throwaway repositories, for this assessment.
- **Read**: seen in the code, not reproduced by a test.
- **Sourced**: from a linked page, read on 2026-12-26 unless it says otherwise.
- **Proposal**: a judgement or target of mine. Change it freely.

## 1. Summary

1. **The core works.** DEYRON finds branches, merges them in a scratch copy, runs the
   project's own check and reports conflicts, failures and weakened tests. This is real,
   not simulated. The demo page, however, only works on its built-in sample.
2. **It is not yet trustworthy on other people's repositories.** I found ways it blames a
   good branch, remembers a false failure, or says "checked" when no tests ran.
3. **It is not yet safe for code you would not run yourself.** A branch under test could
   read a secret from the environment and could change the original repository.
4. **The market is moving.** At least five tools now test merged code in some form. None
   of the ones I read describes the full combination DEYRON aims for: local, Windows-first,
   any agent, evidence you can inspect, weakened-test alerts and a visual interface.
5. **Our headline problem may be rare.** In the one study I found, only 1 of 834 runs on
   real pull-request pairs passed alone and failed together. Ordinary conflicts are far
   more common. Combination testing should stay, but it should not be the main promise.
6. **Demand is still unproven.** No developer interviews have been recorded, so Phase 0 has
   not passed its own test.

**Recommendation:** build Milestone 1, "Results you can trust", first, and hold the
interviews at the same time. Do not start the desktop app before both are done.

## 2. Audit of the current product

### 2.1 What is real, staged and missing

| Part | State | Notes |
|---|---|---|
| Finding branches and worktrees | **Works** | Local branches and detached worktrees. Remote branches only when asked |
| Conflicts with main and between branches | **Works** | Real Git merges in memory |
| Running the check on merged code | **Works** | Fresh folder for each run |
| Testing branches together | **Works, with faults** | See 2.3 |
| Weakened-test alerts | **Works, limited** | Text patterns. A determined agent can fool them |
| Reusing results, spotting stale ones | **Works, with faults** | See 2.3 |
| Leaving the repository untouched | **Works for DEYRON itself** | Not guaranteed for the code it runs. See 2.4 |
| Command line | **Works** | Text and JSON output |
| Demo page | **Real engine, staged project** | I wrote the five branches, their stories and code notes. The recording is a replay of a real run |
| Checking your own repository in a page | **Missing** | Command line only |
| History | **Missing** | Only the latest state is kept |
| Isolation of untrusted code | **Missing** | Checks run with your permissions |
| Agent or GitHub integration | **Missing** | The agent's name is a guess from branch names and commit credits |
| Installer, package, automated builds | **Missing** | Runs from source only |

At `f5eddae`, all 40 automated tests pass. They cover the features above, but not the
faults below.

### 2.2 Evaluation by area

- **Verification engine: a sound base.** One `inspect()` call returns one typed report, and
  both the command line and the demo use it. A desktop app can do the same. The weak area is
  how it interprets results, not how it is structured.
- **Git integration: strong.** It never uses your checkout, index or hooks, and it handles
  stacked branches, long Windows paths and line endings. Submodules, Git LFS and tests that
  need Git history are not supported.
- **Branch discovery: good on simple repositories, silent on gaps.** It misses work without
  telling you (2.3, items 7 to 9).
- **Result handling: honest wording, weak memory.** It never claims code is correct. But the
  output of a failed combination is not in the report, so a "fails together" verdict cannot
  be fully inspected from it.
- **Interface: a good demo, not a product.** It explains results clearly. It has no way to
  open a repository, no history and no settings.

### 2.3 Reliability problems

All tested unless marked.

| # | Problem | What happened | Severity |
|---|---|---|---|
| 1 | **A flaky or slow combined run blames a branch** | A combined run that failed once and then passed was reported as "fails when merged with a", and the branch was blocked. A timeout did the same. | High |
| 2 | **False failures are remembered** | I simulated Windows refusing to start a program. After it recovered, the branch stayed blocked, with 0 new runs, until `--fresh`. | High |
| 3 | **"Checked" without any tests** | With `echo no tests here` as the check, the branch was marked `checked`. The report held no test count, and no warning was shown. | High |
| 4 | **The suggested order can break main on the way** | Three branches passed together, but merging the first two alone fails. The report gave the order and did not mention this. | High |
| 5 | **The wrong branches can be blocked** | Branch `a` clashed with `b` and with `c`. DEYRON kept `a` and blocked the other two. Keeping `b` and `c` was the larger working set, though a code comment promises "the largest set". | Medium |
| 6 | **Stopping loses finished work** | After 4 finished runs, cancelling saved nothing. | Medium |
| 7 | **An old local main is used silently** | With local `main` behind `origin/main`, a branch was `checked` against the old one. No warning. | High |
| 8 | **Remote-only branches are skipped silently** | 0 branches found, 0 warnings. | Medium |
| 9 | **Uncommitted agent work is invisible** | A worktree with changes but no commit was not listed at all. | Medium |
| 10 | **One branch can stop the whole run** | A branch containing a folder that is also linked ended the run with an error. | Medium |
| 11 | **Submodules look like broken code** | The base "failed" because the submodule was empty. No explanation. | Medium |
| 12 | **A refused program start ends the run** (read) | Git and check start errors are not retried ([git.ts:49](../src/core/git.ts#L49), [runner.ts:89](../src/core/runner.ts#L89)). This PC refused program starts several times during this assessment. | High on this PC |
| 13 | **Two DEYRON runs can overwrite each other's results** (read) | Each loads and rewrites the whole evidence file, with no lock. | Low |

A check also depends on things DEYRON does not track, such as databases, environment
variables and versions of tools other than Node. A stored pass can outlive a change in them (read).

One probe went well: a branch that made tests exit early was caught, because fewer tests ran.

### 2.4 Security problems

| # | Problem | Evidence |
|---|---|---|
| 1 | **Branch code sees your environment, including secrets** | Tested with a fake token: the check could read it |
| 2 | **Secrets can be written to disk** | Tested: the same fake token was printed by the check and saved in `.git/deyron/evidence.json` |
| 3 | **Branch code can change the original repository** | Tested: a branch under test created a branch and a file in the original, and was still marked `checked` |
| 4 | **Linked folders are shared and writable** | Read: a check can alter the real `node_modules` |
| 5 | **No limits on network, files, memory or processes** | Read: only a time limit exists |

This is acceptable only for branches you would run yourself, which is what the help text
says. It is not acceptable for strangers' pull requests or automatic runs.

The local demo server does refuse requests from other websites, and a test covers it.

### 2.5 Performance

**I could not measure large repositories.** Windows refused the measuring script twice
("Access is denied", then `spawnSync git EPERM`), so I stopped, as the workspace rules
require. What is known:

- **Phase 0 record:** five agent branches took 201 seconds and 8 runs.
- **Runs grow fast when things clash** (tested): three tiny branches, two of them clashing
  with the third, needed 10 runs. With a 5-minute suite, that would be about 50 minutes.
- **Every pair is a separate Git process** (read): 10 branches need 45 merges, 30 need 435
  and 60 need 1,770.
- **Every run gets a full checkout** (read), which will be slow for very large repositories.
- **One run at a time is the default** (read). This is safe, but slow.

### 2.6 What must be preserved

The report contract, the read-only handling of the original, stacked branches, detached
worktrees, content-based reuse, long paths, the "not checked" list, the cautious wording,
the demo and all 40 tests.

## 3. Market research

### 3.1 What developers appear to need

| Finding | Source | Caution |
|---|---|---|
| 45% say review capacity is the biggest drag on delivery. 68% don't always know which changes need deeper scrutiny. | [LeadDev, 377 respondents](https://leaddev.com/the-ai-code-review-report-2026/) | Made with CodeRabbit, which sells reviews. I could read only the public summary |
| 59% use agents at work, up from 31% in 2025. 38% say agents improved code quality. | [Stack Overflow, about 1,100 respondents](https://stackoverflow.blog/2026/05/27/agents-on-a-leash-agentic-ai-remains-mostly-monitored-at-work) | Taken from a search summary, not the full article |
| 27.67% of 107,026 agent pull requests had a text conflict with their base. | [AgenticFlict](https://arxiv.org/abs/2604.03551) | Only open or unmerged pull requests, so not a rate for all agent work |
| **1 of 834 runs on 417 real pull-request pairs passed alone and failed together.** Tasks built to clash did so in 97% of runs. | [Passes Alone, Fails Together](https://arxiv.org/abs/2609.25396) | One Python project, Django, using reviewed code. The authors say real frequency is unknown |
| Of 101 "tests pass" claims by agents, 35 were untrue, mostly because they were out of date. | [One developer's log](https://dev.to/vinzenz_eiberger/i-checked-101-tests-pass-claims-from-my-ai-coding-agents-35-werent-true-h6n) | One person's sample, read in the earlier research |

What this suggests, as my interpretation:

1. The common pain is **deciding what deserves attention**, not running more agents.
2. **Fresh, trustworthy proof** and **ordinary conflicts** matter more often than hidden clashes.
3. Hidden clashes may be rare but costly. Testing the final merged set is worthwhile
   insurance. Selling DEYRON mainly on them is risky. The current demo does lean on one, so
   the interviews should ask when this last happened to someone.

I found no reliable figure for how many developers run several agents on Windows.

### 3.2 Alternatives

| Tool | Tests merged code? | Windows | Price | Gap DEYRON could fill |
|---|---|---|---|---|
| [Lanekeeper](https://github.com/UpwanSingh/lanekeeper) | Yes, risky pairs, but [only in its GitHub Action](https://lanekeeper.dev/docs/rules) | Yes | Free, Apache-2.0. Team plan announced | Local test runs, a free visual interface, weakened-test alerts |
| [swai](https://github.com/twest0001/swai) | Optional: runs your command on a merged result | Yes | Free, Apache-2.0 | Verdicts and evidence for a whole set of branches, an interface |
| [git-mq](https://github.com/stefanpenner/git-mq) | Yes, in batches | Not stated | Free, MIT | Windows, advice before merging instead of a queue that pushes |
| [claude-code-merge-queue](https://github.com/funador/claude-code-merge-queue) | Yes, one branch at a time on the latest code | Not stated | Free, MIT | Human decision: its page says nobody reviews before landing |
| [Mergify](https://mergify.com/pricing), [GitHub merge queue](https://docs.github.com/en/repositories/configuring-branches-and-merges-in-your-repository/configuring-pull-request-merges/managing-a-merge-queue) | Yes, queued pull requests | Runs online | Mergify: free for open source and up to 5 users | Works before anything is pushed or queued |
| [Foremerge](https://github.com/naw103/foremerge), [Clash](https://github.com/clash-sh/clash) | No, they warn about conflicts | Foremerge yes. Clash not stated | Free locally | Running the tests |
| [Orca](https://github.com/stablyai/orca), [Parallel Code](https://github.com/johannesjo/parallel-code) | Not described | Orca yes. Parallel Code from source only | Free, MIT | Independent checking of what they produce |

Lanekeeper is the closest rival. It showed 0 stars and swai showed 1, against 215,300 for
Orca. So the space is open, or few people want it. Only interviews can tell us which.

### 3.3 Where DEYRON can realistically win

> **Know which AI-written branches are ready, which are not, and why, on your own Windows
> PC, before you push anything.**

- **Local and before the push.** Merge queues act after you decide. DEYRON helps you decide.
- **Works with any agent**, because it reads Git, not one vendor's sessions.
- **Evidence you can open**: exact commit, command, output, test count and what was not checked.
- **Weakened-test alerts**, which none of the pages I read mention.
- **Windows first, with a real interface.**

None of these is a lasting barrier. A larger tool could copy them. Trust and polish are the
advantages we can build.

### 3.4 What not to build

| Idea | Why not |
|---|---|
| Launching or managing agents | Orca and the agent makers already do this free |
| AI code review | Crowded, costs money per use, and adds another opinion instead of evidence |
| Automatic merging | Removes the human decision that DEYRON exists to support |
| Automatic conflict fixing | Risky, and agents already do it |
| Accounts, cloud or team features | No evidence yet, and hosting costs money |
| Token and cost tracking | A different product |

## 4. Architecture recommendations

```
 Command line     Desktop app     Agent hooks (later)
       \               |               /
        +------ one typed local API --+
                       |
            Engine in its own process
      discover > plan > run > interpret > report
           |              |              |
     Git (read-only)    Runner      History (SQLite)
                          |
         trusted | protected | isolated
```

| Decision | Recommendation | Reason |
|---|---|---|
| Language | Keep TypeScript on Node | The engine works, and there is no reason to rewrite it |
| Structure | Keep one repository. Add `src/app` and `src/store` only when needed | Avoids early complexity |
| Results | Add a "could not run" outcome and keep every attempt | Separates "the code failed" from "the computer failed" |
| Report | Publish as `deyron.report/1`, including failed combinations | Every verdict must be inspectable |
| Storage | SQLite through Node's built-in `node:sqlite` | No dependency. It is a [release candidate](https://nodejs.org/api/sqlite.html), so keep it behind one small module |
| Engine process | Run separately from the interface | A crash or heavy run must not freeze the window |
| Isolation | One runner interface with three levels | Windows options differ by edition, so no single one is enough |
| Packaging | Compile to JavaScript for release | Node [refuses TypeScript inside `node_modules`](https://nodejs.org/api/typescript.html), so today's package would not run once installed |

### Desktop shell

| Option | For | Against |
|---|---|---|
| **Electron (recommended)** | Includes Node, so the engine runs as it is. One language. Same rendering everywhere | Larger download and more memory |
| Tauri | Smaller. Uses WebView2, [part of Windows 10 and 11](https://v2.tauri.app/distribute/windows-installer/) | Adds Rust, and the engine must be [packed as a separate program](https://v2.tauri.app/learn/sidecar-nodejs/) |
| Browser page only | Cheapest, already proven by the demo | Does not feel like a product. No tray or notifications |

Build the interface as normal web pages that talk only to the local API. The shell then
stays replaceable. Before committing, make one small test app to confirm that Electron's
built-in Node version runs the engine, and to measure size and memory.

## 5. Milestones

The order below is by dependency and risk. It differs from the order in your request, but
covers all six areas.

| # | Milestone | Your area | Size | Needs |
|---|---|---|---|---|
| 1 | Results you can trust | Reliable verification and combination testing | Medium | Approval |
| 2 | Real repositories | Real-world repository support | Large | 1 |
| 3 | History and reports | Verification history and reporting | Medium | 1 |
| 4 | Desktop dashboard | Windows-first dashboard | Large | 1, 2, 3 and interviews |
| 5 | Safe execution | Security and untrusted code | Large | 1. Can start alongside 4 |
| 6 | Agent and Git workflow | Agent and Git integration | Medium | 2, 4, 5 |

Two rules hold throughout:

- **Until Milestone 5 is finished, DEYRON never runs anything automatically and never runs
  strangers' pull requests.**
- **Each milestone needs your approval before it starts.**

### Gate: developer interviews

Run alongside Milestone 1, using the existing demo and script. The Phase 0 rule stands: 5
of 10 developers would use it weekly. Also ask when branches last passed alone and broke
together. If fewer than 5 say yes, stop and rethink before building Milestone 4.

### Milestone 1: Results you can trust

**Objective.** Every verdict is right, or DEYRON says it does not know.

**Requirements**

1. Add "could not run" for refused starts and other computer faults. Retry once, never store
   it, and never blame the branch.
2. Treat flaky, timed-out and setup-failed combinations as "needs your decision", not
   "blocked".
3. Do not mark a branch `checked` when zero tests ran. When no test count is recognised, say
   "the command succeeded, number of tests unknown".
4. Show a clash as a choice, "keep `a`, or keep `b` and `c`", instead of blaming one side.
5. State that a group was tested only as a whole. Offer to test each step of the order.
6. Save each result as soon as it finishes. Lock the store between runs.
7. Include the output of failed combinations in the report.
8. Contain one branch's setup problem to that branch.
9. Warn when local main is behind `origin/main`, and list remote-only and uncommitted work.
10. Basic protection: pass only necessary environment variables, let the user add others by
    name, and hide known secret values in saved output.

**Dependencies.** None beyond approval.

**Risks**

- *More "I don't know" answers may feel less useful.* Each one must name its cause and next step.
- *Removing environment variables may break some checks.* Say which were withheld.
- *Hiding secrets is never complete.* Describe it as a reduction, not a guarantee.

**How we test success**

- Every tested or read fault in 2.3, except submodules (Milestone 2), becomes an automated
  test that fails before the fix. So do items 1 and 2 of 2.4.
- 20 repeated full runs on the sample with program starts refused at random: no branch is
  wrongly blocked.
- All 40 existing tests still pass, and the demo tells the same story.

### Milestone 2: Real repositories

**Objective.** A developer points DEYRON at their own project and gets a useful result
without reading documentation.

**Requirements**

1. First-run setup that detects the package manager, install command and test command, shows
   them, and runs nothing until the user agrees.
2. A small settings file. Settings used for judging come from the base branch, so a branch
   cannot weaken its own check.
3. Several named checks, such as types, lint and tests. Phase 0 missed a type error because
   only tests ran.
4. Support for npm, pnpm, Yarn, Python and one compiled language, chosen from interviews.
5. Submodules and Git LFS: support them, or detect them and explain.
6. Faster large repositories: group Git merges, stop early where safe, show progress and
   expected run counts, and let the user set a limit.
7. Fetching remote branches only when the user asks.

**Dependencies.** Milestone 1.

**Risks**

- *Endless variety of projects.* Support a published list and say clearly when a project is
  outside it.
- *Slow suites.* Show the expected number of runs first and offer a smaller plan.
- *Installs run third-party scripts.* Say so before running them.

**How we test success**

- A fixed list of 10 public repositories, chosen in advance by written rules, across at
  least 3 package managers. Target: 8 of 10 reach a correct result with no manual editing.
  The other 2 must give a clear explanation.
- Each result is compared with running the same commands by hand.
- Measured times for 10, 30 and 60 branches. This fills the gap in 2.5.
- Every false alarm is recorded. Target: under 10% of alerts.

Running public code needs care. Use repositories we would install anyway, or a separate
virtual machine.

### Milestone 3: History and reports

**Objective.** Answer "what was checked, when, on which exact code, and what happened?"

**Requirements**

1. Store runs, attempts, verdicts and user decisions in SQLite, outside the repository's
   tracked files.
2. Import the existing `evidence.json` without deleting it.
3. Show what changed since the last run, and how often each check is flaky.
4. Export a self-contained HTML report and JSON. Every report includes the "not checked" list.
5. Limits on size and age, and a clear "delete history" control.

**Dependencies.** Milestone 1, because history of unreliable results is worthless.

**Risks**

- *Saved output may hold private data.* Keep it local, hide known secrets, and warn before export.
- *A report may be mistaken for certification.* Each one states what it does not prove.
- *A damaged database.* Keep the current rule: unreadable evidence means "not checked".

**How we test success**

- A recorded verdict can be traced to its commit, command and output, for all verdict types.
- Stopping the program during a save, 50 times, never leaves an unreadable history.
- Exported reports contain no planted test secrets or local user paths.

### Milestone 4: Windows desktop dashboard

**Objective.** The dashboard is the reason people choose DEYRON.

**Requirements**

1. Four screens: **Inbox** (what needs me), **Branch** (why, with evidence), **Together**
   (what clashes, and choices) and **History**. Plus first-run setup and settings.
2. Live progress, a cancel button, and useful empty, error and "could not run" states.
3. Windows behaviour: installer, Start menu, notifications, high contrast, keyboard use,
   125% to 200% scaling, and light and dark themes.
4. The approved dark instrument-panel direction, recorded in a `DESIGN.md` before building.
   You approve the main screens as mock-ups first.
5. The demo stays, clearly labelled as a sample.
6. No made-up numbers. Every figure opens its evidence.

**Dependencies.** Milestones 1 to 3, a passed interview gate, and the shell test in section 4.

**Risks**

- *Polishing the wrong product.* The interview gate exists for this.
- *Windows warnings on download.* Unsigned programs get a strong SmartScreen warning.
  Microsoft Store packages are [signed free by Microsoft](https://learn.microsoft.com/en-us/windows/apps/package-and-deploy/code-signing-options),
  and [registration is free](https://learn.microsoft.com/en-us/windows/apps/publish/partner-center/open-a-developer-account).
  An individual account needs ID verification by you and is meant for non-business use, so
  check which account type fits. [SignPath](https://signpath.org/terms) also offers free
  signing for open source, but may decline.
- *Local server exposure.* Use a private channel or a per-session key, not an open port.

**How we test success**

- 5 developers who have never seen it each open their own repository and correctly say which
  branch to merge and why. Target: 4 of 5 within 5 minutes, without help.
- Automated tests of the main paths in the real app on Windows 10 and 11.
- No serious accessibility failures. Every action works by keyboard.
- The window stays responsive during a run with 30 branches.

### Milestone 5: Safe execution of untrusted code

**Objective.** Code under test cannot read your secrets or change your files, and DEYRON
states exactly which protection was active.

**Requirements**

| Level | For | How |
|---|---|---|
| **Trusted** | Your own work | Today's behaviour plus Milestone 1 protections |
| **Protected** | Your agents' branches | A restricted Windows account: no writes outside the scratch folder, no access to secrets, network off by default |
| **Isolated** | Strangers' code | A container or virtual machine |

- **Scratch copies become independent**, so they no longer point back to the original.
- **Do not write our own sandbox.** Test existing open ones first:
  - [Anthropic's sandbox-runtime](https://github.com/anthropics/sandbox-runtime): usable as a
    library, but Windows support is alpha and needs one administrator approval.
  - [Codex](https://github.com/openai/codex) lists a `codex sandbox` command, and OpenAI
    explains [its Windows design](https://openai.com/index/building-codex-windows-sandbox/).
- **Isolated options**: WSL2 or Docker. Docker Desktop is [free for personal use,
  non-commercial open source and small businesses](https://docs.docker.com/subscription/desktop-license/).
  Windows Sandbox is [not available on Home editions](https://learn.microsoft.com/en-us/windows/security/application-security/application-isolation/windows-sandbox/),
  including this PC.
- **If protection fails to start, do not run.** Never fall back silently.

**Dependencies.** Milestone 1's runner. Installing any sandbox needs your approval.

**Risks**

- *False sense of safety.* This is the most serious one. Never use the word "safe". Name what
  was blocked.
- *Alpha software.* Keep it replaceable, and pin and test each version.
- *Tools that fail inside a sandbox.* Report this as "could not run", not as a failed branch.
- *Containers run Linux*, so a pass there does not prove the code works on Windows.

**How we test success**

- A set of hostile test branches tries to read secrets, write outside, change the original,
  reach the network, leave processes behind and fill the disk. Each must be blocked at the
  level that promises it, on both Windows 10 and 11.
- The tests from 2.4 must no longer succeed in the Protected level.
- A separate security review before any release.

### Milestone 6: Agent and Git workflow integration

**Objective.** DEYRON fits into the work without anyone needing to remember it.

**Requirements**

1. Optional watch mode: notice new commits and mark old results stale. Automatic runs are
   off by default and need the Protected level.
2. Hooks for [Claude Code](https://code.claude.com/docs/en/hooks) and
   [Codex](https://learn.chatgpt.com/docs/hooks) that record which agent made a branch and
   ask for a check when it finishes.
3. "Copy for agent": a short, factual failure report to paste back.
4. Read GitHub pull requests. Strangers' code only at the Isolated level.
5. Prepare merge commands for the user to run. DEYRON does not merge or push.
6. A GitHub Action only if interviewed developers ask for it.

**Dependencies.** Milestones 2, 4 and 5. Reading private pull requests needs your GitHub sign-in.

**Risks**

- *Vendors change their hooks.* Git stays the source of truth, and hooks only add detail.
- *Text from branches could mislead an agent.* Mark all copied output as untrusted.
- *Loops between agent and check.* Limit repeats and spending.

**How we test success**

- Real sessions with at least 2 different agents, each producing 3 or more branches.
- A new commit is noticed and marked stale within 5 seconds, on 20 of 20 tries.
- With all hooks removed, DEYRON still gives the same verdicts.

## 6. Development standards

**Windows**
- Windows 11 and Windows 10 22H2 are both tested. A feature is not finished until it works there.
- Cover long paths, spaces, non-English characters, line endings, locked files, antivirus
  delays and refused program starts.
- Mac and Linux must not be broken knowingly, but are described as untested until tested.

**Interface**
- One `DESIGN.md`, shared components, and your approval for major visual changes.
- Check 390, 768 and 1440 pixel widths for pages, and Windows scaling for the app.
- Colour is never the only signal. Keyboard, contrast and reduced motion are always checked.

**Tests**
- Every important function has an automated test, and every bug fix starts with a failing one.
- Never weaken or skip a test to get a pass. A flaky test is a bug.
- Add type checking, a linter and automated builds. These may need new development
  dependencies and GitHub settings, so each needs your approval.

**Honesty**
- No simulated feature without a visible label. No invented users, numbers or quotes.
- "Checked" means "your command succeeded on this exact code". Never "correct" or "safe".
- Success colours only for completed, current results. Unknown is shown as unknown.
- Every report lists what was not checked.

**Money, privacy and permission**
- $0 for paid services unless you approve a specific amount.
- No accounts, telemetry or uploads. Code stays on the computer.
- Few dependencies, each justified, licence-checked and pinned.
- Pushing, publishing, installing and changing GitHub settings always need approval.

## 7. Testing strategy

| Layer | What it proves | When |
|---|---|---|
| Unit | Rules such as verdicts, counts and alerts | Every change |
| Engine | Real Git repositories built during the test | Every change |
| Fault tests | Refused starts, timeouts, crashes, full disk, damaged data | Every change. Slow ones before release |
| Hostile branches | Protection levels keep their promises | Every runner change |
| Real repositories | DEYRON agrees with running the commands by hand | Before each milestone ends |
| Interface | Main paths, accessibility, scaling | Every interface change |
| People | Developers understand it and choose correctly | Milestones 1, 4 and 6 |

**The key measure is wrong answers, not test count.** Track two numbers:

- **False "checked"**: DEYRON said the check succeeded when it did not. Target: zero known cases.
- **False "blocked"**: DEYRON blamed a good branch. Target: under 10% of alerts, and falling.

Passing tests show that the tested cases work. They do not prove that DEYRON, or any code it
checks, is correct.

## 8. Open questions and limits

- **Demand:** unknown until the interviews are done.
- **Speed on large repositories:** not measured.
- **Sandboxes:** I read about them but did not install or run any.
- **Windows 11:** this PC runs Windows 10 Home, so we need a way to test on Windows 11.
- **Competitors:** I read their pages but did not run the tools. Features may exist that
  their pages do not mention.
- **Sources:** two were read only in part. The LeadDev report is behind a sign-up, and long
  pages were partly summarised by the reading tool.
- **Backup:** this branch exists only on this computer. A disk failure would lose it.

## 9. What to build first, in plain words

**Build Milestone 1: make DEYRON's answers trustworthy.**

DEYRON is like a referee. Right now it knows the rules, but it sometimes blames the wrong
player. A computer hiccup can look like bad code, and "checked" can appear when no tests ran.

People will forgive a referee who says "I'm not sure". They will not forgive wrong calls. A
beautiful dashboard would only show the wrong calls more attractively.

It is also the best value. It is one of the smaller milestones, costs $0, needs no new
services, and everything after it depends on it.

**While that is being built, interview developers.** The research suggests that hidden
clashes may be rarer than we assumed. Ten honest conversations will tell us whether to
build the dashboard, and what it should show first.

**What needs approval now:** Milestone 1 only.
