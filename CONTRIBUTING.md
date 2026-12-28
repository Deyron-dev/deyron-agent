# Contributing

Needs Node 24 or newer and Git 2.38 or newer. There are no packages to install.

```
node src/cli/main.ts check      # run from source
npm test                        # all tests, a few minutes on Windows
node --test test/engine.test.ts # one file
npm run build                   # JavaScript in dist/, as it is installed
```

- `src/core` does the work and prints nothing. `src/cli` is the command line. `demo` is the sample
  project and the web page.
- A wrong `CHECKED` is the worst mistake this tool can make. When something is unclear, report it as
  unclear.
- Every fix needs a test that fails without it.
- No dependencies, AI calls, telemetry or paid services in the core.
- Text says what was checked. It never says that code is correct or safe.
- After changing `demo/sample.ts` or the report, run `node demo/server.ts --record`.
