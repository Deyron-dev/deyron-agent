import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import type { Report } from '../core/index.ts';

/**
 * A command that probably fits the project, read from its files. It is only shown, never run:
 * what a check runs is for the user to decide.
 */
export function suggestCommand(root: string): string | null {
  const has = (name: string) => existsSync(join(root, name));
  const command = (run: string, extra = '') => `deyron check --run "${run}"${extra}`;

  if (has('package.json')) {
    const { scripts, dependencies, devDependencies } = readPackage(join(root, 'package.json'));
    // `npm init` writes a test script that always fails.
    if (scripts?.['test'] && !/no test specified/.test(scripts['test'])) {
      const [tool, install] =
        has('pnpm-lock.yaml') ? ['pnpm', 'pnpm install --frozen-lockfile']
        : has('yarn.lock') ? ['yarn', 'yarn install --frozen-lockfile']
        : has('bun.lock') || has('bun.lockb') ? ['bun run', 'bun install --frozen-lockfile']
        : ['npm', has('package-lock.json') ? 'npm ci' : 'npm install'];
      const packages = Object.keys({ ...dependencies, ...devDependencies }).length > 0;
      return command(`${tool} test`, !packages ? '' : has('node_modules') ? ' --link node_modules' : ` --setup "${install}"`);
    }
  }
  if (has('Cargo.toml')) return command('cargo test');
  if (has('go.mod')) return command('go test -v ./...');
  if (has('pom.xml')) return command('mvn -B test');
  if (['pytest.ini', 'pyproject.toml', 'setup.py', 'tox.ini', 'conftest.py'].some(has)) return command('python -m pytest');
  if (readdirSync(root).some((name) => /\.(?:slnx?|csproj)$/i.test(name))) return command('dotnet test');
  return null;
}

interface Package {
  scripts?: Record<string, string>;
  dependencies?: object;
  devDependencies?: object;
}

function readPackage(file: string): Package {
  try {
    return (JSON.parse(readFileSync(file, 'utf8')) ?? {}) as Package;
  } catch {
    return {};
  }
}

const MISSING = /Cannot find (?:module|package)|ERR_MODULE_NOT_FOUND|ModuleNotFoundError|No module named|is not recognized as an internal|command not found|: not found$|node_modules missing/m;

/** What to try next, for the situations in which people get stuck first. */
export function hints(report: Report): string[] {
  const suggestion = () => {
    const command = suggestCommand(report.repository);
    return command ? [`This may fit your project: ${command}`] : [];
  };
  if (!report.check) return ['No tests were run. Name your test command with --run to run it on every branch.', ...suggestion()];
  const base = report.base.evidence;
  const program = report.check.trim().split(/\s+/)[0] as string;
  const unknown = `${base?.outputTail ?? ''}`.split('\n').some((line) => line.includes(program) && /is not recognized as an internal|not found$/.test(line));
  if (base && base.outcome !== 'passed' && unknown) return [`"${program}" was not found. Check that the --run command works in a terminal.`, ...suggestion()];
  if (base && base.outcome !== 'passed' && !base.setup && !base.links.length && MISSING.test(`${base.problem ?? ''}\n${base.outputTail}`)) {
    return [
      'Installed packages seem to be missing. DEYRON tests in new folders that contain only the files in Git.',
      'Add --setup with the command that installs them, or --link with the folder they are in.',
      ...suggestion(),
    ];
  }
  if (base?.outcome === 'could-not-run' && /not found/.test(base.problem ?? '')) return ['Check that the --run command works in a terminal.'];
  return [];
}
