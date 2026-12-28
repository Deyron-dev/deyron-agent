# How DEYRON Agent works

## What happens during a check

1. **Find the branches.** Every local branch that is not yet part of the base branch. DEYRON
   lists work it leaves out, such as uncommitted changes.
2. **Compare them.** It reads what each branch changed, looks for conflicts between every pair,
   and looks for tests that were removed, skipped or loosened.
3. **Test the base.** If main does not pass its own tests, no branch can be judged fairly.
4. **Test each branch alone,** merged with main. A failure is repeated once. A test that fails
   and then passes is reported as unstable, not as a pass.
5. **Run the original tests.** If a branch changed or deleted existing test files, the versions
   from before are put back and run on its code. If they fail, a person has to decide which is right.
6. **Test the branches together.** If the combination fails, DEYRON tests smaller groups until it
   finds the pair, or larger set, that clashes.
7. **Report.** Every branch gets a result, with the evidence: commits, command, exit code, number
   of tests and time.

## Where it runs

DEYRON creates a scratch repository in your temporary folder that reads the objects of yours. All
merges and test runs happen there, each run in a new folder. Your branches, index and files are
only read. The one thing it writes to your repository is its saved results, in `.git/deyron/`.

Linked folders (`--link`) are copied into each test folder, not shared. Links inside them that
point to your project are changed to point to the branch's own files. DEYRON refuses a folder it
cannot copy faithfully.

## When a saved result is used again

Only a pass is used again, and only when all of this is identical: the content of every file in
Git, the check and setup commands, every file in the linked folders (by size and times), the
variables passed with `--env`, the platform and the Node version. Use `--fresh` to run everything.

## Limits

**It is as good as your tests.** It cannot see a mistake that no test covers.

**Weakened tests**
- Removed, skipped and always-true tests are found by text patterns, which can be fooled. Running
  the original tests is the stronger protection, but it covers only test files that existed before.
- Rust tests inside source files cannot be put back, because the same file holds the code.
- A branch could change the check itself to print a false result.

**Your setup**
- There is no sandbox. See [SECURITY.md](../SECURITY.md).
- Python projects installed in editable mode are handled for virtual environments that are active
  or in `.venv` or `venv`. Other places are not detected.
- Versions of tools other than Node, such as Python or Go, are not part of a saved result. After an
  upgrade, use `--fresh`.
- A folder is recognised under other names, such as a link to it. One case is not: a launcher in
  `node_modules/.bin` that names your project through a link from elsewhere to a folder deep inside it.
  That launcher would run your files instead of the branch's.
- Tests that write inside a linked folder change only the copy. If another program changes the
  original during a run, all results of that run are dropped.
- Submodules are not supported. DEYRON says so when a test fails in a project that has them.
- Tests that need Git history or tags may fail, because the test folder does not have them.
- Git LFS works for files that are already on your computer.
- One base branch per run. For a branch meant for another one, use `--base`.

**Speed**
- A run is needed for main, for each branch, for combinations, and one more for each branch that
  changes tests. Slow tests are slow here too.
- Copying a large `node_modules` takes time: about 8 seconds per run for 20,000 files on the
  Windows computer used for development.

**Platforms**
- Developed on Windows 11. GitHub Actions runs all tests, the installation and the demo on Windows,
  macOS and Linux for every push, with Node 24 and a recent Git. See its results for each system. The oldest Git versions that should
  work (2.38 and 2.41) have not been tried.
- On Windows, a linked folder that contains links to single files needs Developer Mode. This has
  not been tried with a real project.

## Using it from code

`inspect()` in `src/core` returns the same report as `deyron check --json`, without printing
anything. The format is named `deyron.report/2` and may still change before version 1.0.
