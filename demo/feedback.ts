import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';

/** One interview. Text only, so an unexpected field can never become anything else. */
export type Interview = Record<string, string>;

const MAX_INTERVIEWS = 500;

export function parseInterviews(value: unknown): Interview[] {
  if (!Array.isArray(value) || value.length > MAX_INTERVIEWS) throw new Error('Expected a list of interviews');
  return value.map((item: unknown) => {
    if (typeof item !== 'object' || item === null || Array.isArray(item)) throw new Error('Each interview must be an object');
    const fields = Object.entries(item);
    if (fields.some(([, text]) => typeof text !== 'string')) throw new Error('Interview answers must be text');
    const interview = Object.fromEntries(fields) as Interview;
    if (!interview['id']) throw new Error('Each interview needs an id');
    return interview;
  });
}

export async function loadInterviews(file: string): Promise<Interview[]> {
  let text: string;
  try {
    text = await readFile(file, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
    throw error;
  }
  // A damaged file is reported, never treated as empty: saving would then erase it.
  return parseInterviews(JSON.parse(text));
}

let queue: Promise<unknown> = Promise.resolve();

/** Adds or replaces one interview, or removes it when `interview` is null. */
export function changeInterview(file: string, id: string, interview: Interview | null): Promise<Interview[]> {
  const next = queue.then(async () => {
    const list = await loadInterviews(file);
    const index = list.findIndex((item) => item['id'] === id);
    if (interview === null) {
      if (index >= 0) list.splice(index, 1);
    } else if (index >= 0) list[index] = interview;
    else list.push(interview);
    parseInterviews(list);
    await mkdir(dirname(file), { recursive: true });
    const temporary = `${file}.tmp`;
    await writeFile(temporary, JSON.stringify(list, null, 2));
    await rename(temporary, file);
    return list;
  });
  queue = next.catch(() => {});
  return next;
}
