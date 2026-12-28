# Security

## What DEYRON does not protect you from

**There is no sandbox.** `deyron check --run` runs the code in your branches, on your computer,
with your permissions. That code can read your files, use the network and change things outside
its test folder. Only check branches that you would run yourself.

## What it does

- Branches from a remote (`--refs`) are compared but not run, unless you add `--trust-remote`.
- Most environment variables are withheld from the check. The report says how many. Use `--env` to
  pass one. The code can still read files, so this lowers one risk only.
- Known secrets are hidden in the output that is shown and saved. This cannot catch every secret.
- Control characters in branch names, file names and test output are removed, so a branch cannot
  change what your terminal shows.
- Git hooks do not run in the test folders. Your repository is only read, except for
  `.git/deyron/`.
- DEYRON itself makes no network requests, except with `--check-remote`, which asks your Git server
  for the newest commit of the base branch. Your own check and setup commands can use the network.
- `deyron demo` and `npm run demo` run only the sample project. The web demo listens only on this
  computer.

## Report a problem

Please do not describe a vulnerability in a public issue. Use **Report a vulnerability** on the
Security tab of the GitHub repository.
