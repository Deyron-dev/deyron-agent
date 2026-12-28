# DEYRON Agent

**Know what to merge when several AI agents write your code.**

AI coding agents work on separate branches and each one reports that its tests pass. But two
branches can both pass and still break each other, and an agent can pass by changing the test
that would have failed. DEYRON Agent checks for both, on your own computer:

- It **runs your tests itself**, on every unmerged branch, merged with main.
- It **merges the branches together** in a temporary copy and names the pairs that clash.
- It **runs the original tests** on a branch that changed or deleted tests.
- It says **what to merge first**, and which branches need a decision from you.

It never merges anything and never changes your branches or files. It uses no AI, no account
and no telemetry, has no dependencies, and is free under the MIT license.

**Status:** 0.1.0, a first release. All tests, the installation and the terminal demo pass on
Windows, macOS and Linux in [GitHub Actions](https://github.com/Deyron-dev/deyron-agent/actions).
It has had little use on real projects so far, and only on Windows.

## Install

Needs [Node](https://nodejs.org) 24 or newer and [Git](https://git-scm.com) 2.38 or newer
(2.41 or newer to follow merge rules in `.gitattributes`). It is not on npm yet, so install it
from a copy of this repository:

```
git clone https://github.com/Deyron-dev/deyron-agent.git
cd deyron-agent
npm run build
npm install -g .
```

npm may warn that the package has an install script. That is the same build step, which has already
run. Keep the folder: the `deyron` command uses it. To remove it, run `npm uninstall -g deyron-agent`.

## See it work

```
deyron demo
```

This creates a small shop with five branches in a temporary folder, runs the real check on it
in about ten seconds, and cleans up. The branches were written for the demo. The results are not:

```
5 unmerged branches, compared with main (14a906f1)
2 CHECKED, 1 YOUR CALL, 2 BLOCKED

CHECKED    free-shipping, 2 files, 18 lines
           Your check passes with this branch merged. Ready for your review

YOUR CALL  simplify-payments, 2 files, 10 lines
           Passes its own tests, but fails the original version of the test file it
           changed or deleted: "refuses a declined card"

BLOCKED    prices-in-cents, 3 files, 10 lines
           Passes alone, but fails when merged with free-shipping. Merge one side,
           then update the other
```

(Shortened. The real report also shows the evidence for each result.) All five branches pass
their own tests, and Git reports no conflict between `free-shipping` and `prices-in-cents`.

There is also a visual version in the browser: run `npm run demo` in this folder. See the
[demo guide](docs/demo-guide.md).

## Use it on your project

In your project's folder:

```
deyron check --run "npm test"
```

DEYRON tests in new folders that hold only the files in Git. If your tests need installed
packages, choose one:

| Option | What it does | When |
|---|---|---|
| `--link node_modules` | Copies your installed packages into every test folder | Faster. No branch changes packages |
| `--setup "npm ci"` | Installs packages in every test folder | Branches change packages |

If you leave out `--run`, DEYRON only looks for conflicts and weakened tests, and suggests a
command for your project. `deyron status --run "npm test"` shows saved results without running
anything. `deyron --help` lists every option.

**DEYRON has no sandbox.** It runs the code in your branches with your permissions. Only use it
on branches you would run yourself. See [SECURITY.md](SECURITY.md).

## What the results mean

| Result | Meaning |
|---|---|
| `CHECKED` | Your tests ran and passed with this branch merged, and nothing below applies. Review it, then merge it |
| `YOUR CALL` | It passes, but something makes that less certain: tests were removed, skipped or weakened, the original tests fail, packages changed, or a test gave mixed results |
| `BLOCKED` | It conflicts with main or another branch, its tests fail, or it breaks together with another branch |
| `UNVERIFIED` | There is not enough evidence: nothing ran, no tests were seen, main itself fails, or the computer got in the way |

`CHECKED` does not mean the code is correct. It is only as good as your tests, and every report
ends with a list of what was not checked.

Exit codes: `0` when every branch has a passing result, or when no `--run` was given and nothing
is blocked. `1` when something is blocked, needs a decision or has no result. `2` for an error.

## Supported test tools

A command that succeeds proves nothing if no test ran. So DEYRON reads the number of tests from
the output, and reports `UNVERIFIED` when it cannot find one.

- **Seen working on a real run:** Node's test runner, Python's unittest.
- **Written from their documentation, not yet tried on a real run:** Jest, Vitest, Mocha, Bun,
  Deno, Playwright, pytest, cargo, Go (needs `go test -v`), dotnet, Maven, RSpec, PHPUnit.
- **Not supported:** Gradle prints no count by default.

## Problems and answers

| What you see | What to do |
|---|---|
| "The base branch does not pass its own check" | Fix main first, or add `--setup` or `--link` if packages are missing. DEYRON shows the output |
| "could not see that any test ran" | Use a command that prints a test summary |
| "changed while DEYRON was running" | Something wrote to the linked folder. Close dev servers and watchers, then run again |
| "This is a shallow clone" | Run `git fetch --unshallow` |
| It is slow | Every branch and combination runs your tests. Try `--jobs 2`, a faster test command, or `--branch <name>` |

## More

- [How it works, and its limits](docs/how-it-works.md)
- [Security](SECURITY.md)
- [Contributing](CONTRIBUTING.md)
- [Changes](CHANGELOG.md)
- [What was tried on real projects](docs/phase-0-results.md), including what was not proven

## License

[MIT](LICENSE)
