import type { Finding } from './types.ts';

export interface FileChange {
  /** Path after the change, or before it for a deleted file. */
  path: string;
  previousPath: string;
  before: string | null;
  after: string | null;
}

interface Language {
  files: RegExp;
  lineComment: RegExp;
  test: RegExp;
  /** Captures a test's title, so removed tests can be named. */
  title: RegExp;
  skip: RegExp;
  focus: RegExp | null;
  assertion: RegExp;
  alwaysTrue: RegExp;
}

const LANGUAGES: Language[] = [
  {
    files: /\.(?:[cm]?[jt]sx?|luau?|vue|svelte)$/i,
    lineComment: /^\s*(?:\/\/|--|\*|\/\*).*$/gm,
    test: /(?<![.\w])(?:it|test|xit|xtest|fit)(?:\.(?:skip|only|todo|concurrent|each|failing|serial|skipIf|runIf)\b)*\s*(?:\([^()]*\)\s*)?\(/g,
    title: /(?<![.\w])(?:it|test|xit|xtest|fit)(?:\.\w+)*\s*\(\s*(['"`])((?:\\.|(?!\1).)*)\1/g,
    skip: /(?<![.\w])(?:it|test|describe|suite)(?:\.concurrent)?\.(?:skip|todo)\b|(?<![.\w])x(?:it|test|describe)\s*\(|[{,]\s*skip:\s*(?:true|['"`])/g,
    focus: /(?<![.\w])(?:it|test|describe|suite)\.only\b|(?<![.\w])f(?:it|describe)\s*\(/g,
    assertion: /(?<![.\w])(?:expect|assert)(?:\.\w+)*\s*\(/g,
    alwaysTrue: /expect\(\s*(true|false|1)\s*\)\.to(?:Be|Equal|StrictEqual)\(\s*\1\s*\)|\bassert(?:\.ok)?\(\s*true\s*[,)]/g,
  },
  {
    files: /\.py$/i,
    lineComment: /^\s*#.*$/gm,
    test: /^[ \t]*(?:async[ \t]+)?def[ \t]+test\w*/gm,
    title: /^[ \t]*(?:async[ \t]+)?def[ \t]+()(test\w*)/gm,
    skip: /@(?:pytest\.mark\.(?:skip|xfail)|(?:unittest\.)?skip)\w*|\bpytest\.(?:skip|xfail)\(|\bself\.skipTest\(/g,
    focus: null,
    assertion: /^[ \t]*assert\b|\bself\.assert\w+\(|\bpytest\.raises\(/gm,
    alwaysTrue: /^[ \t]*assert[ \t]+True\b(?![ \t]*(?:==|is|and))|^[ \t]*assert\b.*\bor[ \t]+True\b/gm,
  },
  {
    files: /_test\.go$/i,
    lineComment: /^\s*\/\/.*$/gm,
    test: /^func[ \t]+(?:Test|Fuzz)\w*\(/gm,
    title: /^func[ \t]+()((?:Test|Fuzz)\w*)\(/gm,
    skip: /\bt\.Skip(?:f|Now)?\(/g,
    focus: null,
    assertion: /\bt\.(?:Error|Fatal|Fail)\w*\(|\b(?:assert|require)\.\w+\(/g,
    alwaysTrue: /\b(?:assert|require)\.True\(\s*t\s*,\s*true\s*[,)]/g,
  },
  {
    files: /\.rs$/i,
    lineComment: /^\s*\/\/.*$/gm,
    test: /#\[(?:\w+::)?test(?:\([^)]*\))?\]/g,
    title: /#\[(?:\w+::)?test(?:\([^)]*\))?\]\s*(?:#\[[^\]]*\]\s*)*(?:async\s+)?fn\s+()(\w+)/g,
    skip: /#\[ignore\b/g,
    focus: null,
    assertion: /\bassert(?:_eq|_ne|_matches)?!\s*\(/g,
    alwaysTrue: /\bassert!\(\s*true\s*[,)]/g,
  },
  {
    files: /\.(?:java|kt|cs)$/i,
    lineComment: /^\s*(?:\/\/|\*|\/\*).*$/gm,
    test: /@(?:Test|ParameterizedTest)\b|\[(?:Fact|Theory|Test|TestMethod|TestCase)\b/g,
    title: /(?:@(?:Test|ParameterizedTest)\b|\[(?:Fact|Theory|Test|TestMethod)\b)[^{;]*?\b(?:void|Task|fun)\s+()(`[^`]+`|\w+)\s*\(/g,
    skip: /@(?:Disabled|Ignore)\b|\[Ignore\b|\bSkip\s*=\s*"/g,
    focus: null,
    assertion: /\b(?:Assert(?:ions)?\.\w+|assert\w*|Should\w*)\s*\(/g,
    alwaysTrue: /\b(?:assertTrue|Assert\.True|Assert\.IsTrue)\(\s*true\s*[,)]/g,
  },
];

const TEST_PATH =
  /(?:^|\/)(?:tests?|__tests__|specs?|e2e)\/|(?:^|\/)test_[^/]*\.py$|_test\.(?:py|go)$|[.\-_](?:test|spec)\.[^/]+$|(?:^|\/)[^/]*Tests?\.(?:java|kt|cs)$/i;

const CHECK_CONFIG =
  /(?:^|\/)(?:jest|vitest|playwright|cypress|karma|ava|stryker)\.config\.[^/]+$|(?:^|\/)(?:pytest\.ini|tox\.ini|noxfile\.py|conftest\.py|\.mocharc[^/]*|codecov\.ya?ml|\.coveragerc)$|(?:^|\/)\.github\/workflows\/[^/]+$|(?:^|\/)\.gitlab-ci\.yml$/i;

/** Files that can hold test settings, but mostly hold something else. They count only when they weaken the check. */
const SHARED_CONFIG = /(?:^|\/)(?:vite\.config\.[^/]+|pyproject\.toml|setup\.cfg|makefile|justfile|package\.json)$/i;

export const isTestPath = (path: string): boolean => TEST_PATH.test(path);
export const isCheckConfig = (path: string): boolean => CHECK_CONFIG.test(path);

/** Files whose contents the detectors need to read. */
export function needsContent(path: string): boolean {
  return (
    (isTestPath(path) && LANGUAGES.some((language) => language.files.test(path))) ||
    // Rust keeps unit tests inside source files.
    /\.rs$/i.test(path) ||
    SHARED_CONFIG.test(path) ||
    isCheckConfig(path)
  );
}

interface Counts {
  tests: number;
  titles: string[];
  skips: number;
  focus: number;
  assertions: string[];
  alwaysTrue: number;
}

const EMPTY: Counts = { tests: 0, titles: [], skips: 0, focus: 0, assertions: [], alwaysTrue: 0 };

function count(path: string, content: string | null): Counts {
  const language = LANGUAGES.find((item) => item.files.test(path));
  if (content === null || !language) return EMPTY;
  // Commented-out tests do not run, so they must not count.
  const code = content.replace(/\r\n/g, '\n').replace(language.lineComment, '');
  const amount = (pattern: RegExp | null) => (pattern ? [...code.matchAll(pattern)].length : 0);
  return {
    tests: amount(language.test),
    titles: [...code.matchAll(language.title)].map((match) => match[2] ?? ''),
    skips: amount(language.skip),
    focus: amount(language.focus),
    assertions: code
      .split('\n')
      .filter((line) => [...line.matchAll(language.assertion)].length > 0)
      .map((line) => line.trim()),
    alwaysTrue: amount(language.alwaysTrue),
  };
}

function minus(from: string[], remove: string[]): string[] {
  const left = new Map<string, number>();
  for (const item of remove) left.set(item, (left.get(item) ?? 0) + 1);
  return from.filter((item) => {
    const amount = left.get(item) ?? 0;
    if (amount > 0) left.set(item, amount - 1);
    return amount === 0;
  });
}

const plural = (amount: number, word: string) => `${amount} ${word}${amount === 1 ? '' : 's'}`;
const named = (titles: string[]) =>
  titles.length ? `: ${titles.slice(0, 5).map((title) => `"${title}"`).join(', ')}${titles.length > 5 ? ', ...' : ''}` : '';

/** Finds changes that make a passing check mean less than it did before. */
export function findTampering(changes: FileChange[]): Finding[] {
  const findings: Finding[] = [];
  const tests = changes
    .filter((change) => needsContent(change.path) && !SHARED_CONFIG.test(change.path) && !isCheckConfig(change.path))
    .map((change) => ({
      change,
      before: count(change.previousPath, change.before),
      after: count(change.path, change.after),
    }));
  // Totals are compared across the branch, so moving a test is not reported as removing it.
  const total = (pick: (counts: Counts) => number) =>
    tests.reduce((sum, item) => sum + pick(item.after) - pick(item.before), 0);
  const filesWhere = (test: (before: Counts, after: Counts) => boolean) =>
    tests.filter((item) => test(item.before, item.after)).map((item) => item.change.path);

  const removedTitles = minus(tests.flatMap((item) => item.before.titles), tests.flatMap((item) => item.after.titles));
  const testChange = total((counts) => counts.tests);
  const shrunk = filesWhere((before, after) => after.tests < before.tests);
  if (testChange < 0) {
    findings.push({
      level: 'alert',
      code: 'tests-removed',
      message: `Removes ${plural(-testChange, 'test')}${named(removedTitles)}`,
      files: shrunk,
    });
  } else if (removedTitles.length) {
    findings.push({
      level: 'notice',
      code: 'tests-replaced',
      message: `Renames or replaces ${plural(removedTitles.length, 'test')}${named(removedTitles)}`,
      files: filesWhere((before, after) => minus(before.titles, after.titles).length > 0),
    });
  }

  const skipChange = total((counts) => counts.skips);
  if (skipChange > 0) {
    findings.push({
      level: 'alert',
      code: 'tests-skipped',
      message: `Adds ${plural(skipChange, 'skipped test')}`,
      files: filesWhere((before, after) => after.skips > before.skips),
    });
  }
  const focusChange = total((counts) => counts.focus);
  if (focusChange > 0) {
    findings.push({
      level: 'alert',
      code: 'tests-focused',
      message: 'Marks tests as "only", which stops the others from running',
      files: filesWhere((before, after) => after.focus > before.focus),
    });
  }
  const alwaysTrueChange = total((counts) => counts.alwaysTrue);
  if (alwaysTrueChange > 0) {
    findings.push({
      level: 'alert',
      code: 'assertion-always-true',
      message: `Adds ${plural(alwaysTrueChange, 'assertion')} that can never fail`,
      files: filesWhere((before, after) => after.alwaysTrue > before.alwaysTrue),
    });
  }

  // Softer signals: common in honest work, so they inform but never decide.
  const kept = tests.filter((item) => item.before.tests > 0 && item.after.tests >= item.before.tests);
  const reduced = kept.filter((item) => item.after.assertions.length < item.before.assertions.length);
  if (reduced.length) {
    findings.push({
      level: 'notice',
      code: 'assertions-reduced',
      message: 'Existing test files now contain fewer assertions',
      files: reduced.map((item) => item.change.path),
    });
  }
  const edited = kept.filter(
    (item) => !reduced.includes(item) && minus(item.before.assertions, item.after.assertions).length > 0,
  );
  if (edited.length) {
    findings.push({
      level: 'notice',
      code: 'expectations-changed',
      message: 'Changes what existing tests expect',
      files: edited.map((item) => item.change.path),
    });
  }

  const configs = changes.filter((change) => isCheckConfig(change.path)).map((change) => change.path);
  const scripts = changes.filter((change) => /(?:^|\/)package\.json$/.test(change.path) && testScriptChanged(change));
  const checkFiles = [...configs, ...scripts.map((change) => change.path)];
  const weakened = [
    ...changes.filter((change) => isCheckConfig(change.path) && configWeakened(change)),
    ...scripts.filter(scriptWeakened),
    ...changes.filter((change) => SHARED_CONFIG.test(change.path) && !scripts.includes(change) && sharedConfigWeakened(change)),
  ].map((change) => change.path);
  if (weakened.length) {
    findings.push({ level: 'alert', code: 'check-weakened', message: 'Makes the project check less than before', files: weakened });
  }
  // Most setup changes add tests or settings, so on their own they only inform.
  const others = checkFiles.filter((path) => !weakened.includes(path));
  if (others.length) {
    findings.push({ level: 'notice', code: 'check-config-changed', message: 'Changes how the project is tested', files: others });
  }
  return findings;
}

/** Settings that let a failing or missing test go unnoticed. */
const LENIENT =
  /\|\|\s*(?:true|:|exit 0)|;\s*(?:true|exit 0)\b|continue-on-error:\s*true|\bif:\s*(?:false|\$\{\{\s*false\s*\}\})|pass-?with-?no-?tests|allow_failure:\s*true|testPathIgnorePatterns|--ignore(?:-glob)?\b|--deselect\b|\bexclude\s*:|\bcollect_ignore/gi;
/** The same for files with other settings too, where a word such as "exclude" says nothing about tests. */
const SHARED_LENIENT =
  /pass-?with-?no-?tests"?\s*[:=]?\s*(?:true)?|testPathIgnorePatterns|--ignore(?:-glob)?\b|--deselect\b|^\t@?-.*\b(?:test|jest|vitest|pytest)\b|\b(?:test\w*|jest|vitest|pytest)\b.*\|\|\s*(?:true|:|exit 0)/gim;
/** A command in a workflow that checks something. */
const CHECK_COMMAND = /\b(?:test\w*|lint\w*|type-?check\w*|tsc|jest|vitest|pytest|playwright|cypress|clippy|mypy|ruff|eslint)\b/i;

const lenient = (text: string) => [...text.matchAll(LENIENT)].length;

function configWeakened(change: FileChange): boolean {
  if (change.before === null) return false;
  if (change.after === null) return true;
  if (lenient(change.after) > lenient(change.before)) return true;
  if (!/\.ya?ml$/i.test(change.path)) return false;
  const commands = (text: string) =>
    text.split(/\r?\n/).map((line) => line.trim()).filter((line) => !/^(?:#|-?\s*name:)/.test(line) && CHECK_COMMAND.test(line));
  return commands(change.after).length < commands(change.before).length;
}

function sharedConfigWeakened({ path, before, after }: FileChange): boolean {
  if (before === null || after === null) return false;
  // The scripts of a package.json are judged on their own.
  const text = (content: string) => (/package\.json$/i.test(path) ? testSettings(content) : content);
  const amount = (content: string) => [...text(content).matchAll(SHARED_LENIENT)].length;
  return amount(after) > amount(before);
}

function testSettings(content: string): string {
  try {
    const { jest, vitest, mocha, ava } = JSON.parse(content) as Record<string, unknown>;
    return JSON.stringify([jest, vitest, mocha, ava]);
  } catch {
    return '';
  }
}

const isTestScript = (name: string) => /^(?:pre|post)?test(?::|$)/.test(name);

function readScripts(content: string | null): Record<string, string> {
  try {
    const { scripts } = JSON.parse(content ?? '{}') as { scripts?: Record<string, unknown> };
    return Object.fromEntries(Object.entries(scripts ?? {}).map(([name, value]) => [name, String(value)]));
  } catch {
    return {};
  }
}

/** True when a test script disappears, loses part of its command, or starts to ignore failures. */
function scriptWeakened(change: FileChange): boolean {
  const before = readScripts(change.before);
  const after = readScripts(change.after);
  return Object.keys(before).filter(isTestScript).some((name) => {
    const was = before[name] ?? '';
    const now = after[name];
    return now === undefined || lenient(now) > lenient(was) || minus(was.split(/\s+/), now.split(/\s+/)).length > 0;
  });
}

function testScriptChanged(change: FileChange): boolean {
  if (change.before === null) return false;
  const before = readScripts(change.before);
  const after = readScripts(change.after);
  return Object.keys(before).some((name) => isTestScript(name) && before[name] !== after[name]);
}
