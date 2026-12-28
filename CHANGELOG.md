# Changelog

## 0.1.0 (not published)

The first release.

- Checks every unmerged branch alone and together, with your own test command.
- Runs the original tests on branches that change or delete tests.
- Finds conflicts, clashes without a conflict, and removed, skipped or weakened tests.
- Suggests an order for merging, and lists what was not checked.
- Reuses a saved pass only for identical files, commands, packages and environment.
- Copies linked folders for every run, so a test cannot change your installed packages.
- Handles stacked branches, shallow and partial clones, and merge rules in `.gitattributes`.
- `deyron demo` shows it on a sample project. `npm run demo` does so in the browser.
