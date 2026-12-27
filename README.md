# deyron-agent

Checks branches written by AI coding agents and helps you decide what to merge, in
what order, and what needs your attention first.

**Status:** Phase 0 prototype. See the [plan](docs/phase-0-plan.md) and
[results](docs/phase-0-results.md).

## Use

Needs Node 24 or newer and Git. There is nothing to install.

```
node src/cli/main.ts check --repo path/to/project --run "npm test"
```

Leave out `--run` to look only for conflicts and weakened tests. Use `--help` for all
options.

- **Only use `--run` on code you trust.** It runs each branch's code with your permissions.
- Your branches and files are not changed. Results are saved in `.git/deyron`.
- A passing check does not mean the code is correct. Every report lists what was not checked.

## Demo

Double-click `demo/start-demo.cmd`, or run:

```
npm run demo
```

It runs the real checks on a staged sample project. See the [demo guide](docs/demo-guide.md)
and the [interview script](docs/interview-script.md). Interview notes are saved in
`feedback/`, which Git ignores.

## Test

```
npm test
```

## License

MIT
