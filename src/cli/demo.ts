import { BRANCHES, CHECK, createSample } from '../../demo/sample.ts';
import { inspect, type EngineEvent, type Report } from '../core/index.ts';

/** Runs the real check on a small sample project, so that anyone can see it work without a project of their own. */
export async function runDemo(options: {
  keep: boolean;
  signal: AbortSignal;
  say: (text: string) => void;
  onEvent: (event: EngineEvent) => void;
}): Promise<Report> {
  const { keep, signal, say, onEvent } = options;
  const project = await createSample();
  try {
    say(`A small shop with ${BRANCHES.length} branches, as if several agents had worked at once. They were written for`);
    say('this demo. Everything below is a real run in a temporary folder.');
    say('');
    for (const { name, task } of BRANCHES) say(`  ${name.padEnd(18)} ${task}`);
    say('');
    say(`Running: deyron check --run "${CHECK}"`);
    return await inspect({ repository: project.dir, base: 'main', check: CHECK, jobs: 3, signal, onEvent });
  } finally {
    if (keep) say(`The sample project was kept in ${project.dir}`);
    else await project.remove();
  }
}

export const DEMO_NOTES = [
  'Every branch passes its own tests. That is all an agent sees.',
  'free-shipping and prices-in-cents change different files, and Git merges them without a conflict. Together they are broken.',
  'simplify-payments deleted the test that would have failed. The original test, run on its code, shows it.',
];
