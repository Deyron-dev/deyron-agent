import { createHash } from 'node:crypto';
import { cleanEnv } from './git.ts';

/** What programs commonly need to start. Everything else is withheld unless the user names it. */
const PASSED =
  /^(?:path|pathext|systemroot|systemdrive|windir|comspec|os|temp|tmp|tmpdir|home|homedrive|homepath|userprofile|username|user|logname|public|allusersprofile|appdata|localappdata|programdata|programfiles.*|programw6432|commonprogram.*|number_of_processors|processor_.*|psmodulepath|shell|term|colorterm|no_color|force_color|lang|language|lc_.*|tz|ci|display|xdg_.*|java_home|gopath|goroot|cargo_home|rustup_home|dotnet_root|pnpm_home|nvm_home|nvm_symlink|nvm_dir|volta_home|virtual_env)$/i;
const SECRET_NAME = /token|secret|passw|pwd|key|credential|auth|cookie|session|private|dsn|conn|_url$/i;
/** Well-known shapes of secrets, for those that did not come from a variable. */
const SECRET_SHAPES =
  /\b(?:gh[pousr]_\w{30,}|github_pat_\w{30,}|sk-[\w-]{20,}|xox[abprs]-[\w-]{10,}|AKIA[0-9A-Z]{16}|AIza[\w-]{35}|npm_\w{30,}|eyJ[\w-]{10,}\.[\w-]{10,}\.[\w-]{5,})|-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z ]*PRIVATE KEY-----|$)|(?<=:\/\/)[^\s/@]+@/g;

export interface Variables {
  env: NodeJS.ProcessEnv;
  passed: string[];
  withheld: string[];
  /** Differs when a variable named by the user has another value. Does not reveal the value. */
  fingerprint: string;
  /** Hides known secrets. This reduces accidents. It cannot catch every secret. */
  hide(text: string): string;
}

export function chooseVariables(extra: string[] = []): Variables {
  const wanted = new Set(extra.map((name) => name.toLowerCase()));
  const env: NodeJS.ProcessEnv = { DEYRON: '1' };
  const passed: string[] = [];
  const withheld: string[] = [];
  const secrets: string[] = [];
  for (const [name, value = ''] of Object.entries(cleanEnv())) {
    const named = wanted.has(name.toLowerCase());
    if (named) passed.push(name);
    if (named || PASSED.test(name)) env[name] = value;
    // Windows keeps the current folder of each drive in hidden variables such as "=C:".
    else if (!name.startsWith('=')) withheld.push(name);
    if ((named || !PASSED.test(name)) && SECRET_NAME.test(name) && value.length >= 6) secrets.push(value);
  }
  // Longest first, so a secret that contains another one is hidden whole.
  secrets.sort((a, b) => b.length - a.length);
  return {
    env,
    passed: passed.sort(),
    withheld: withheld.sort(),
    fingerprint: createHash('sha256').update(JSON.stringify(passed.map((name) => [name, env[name]]))).digest('hex'),
    hide: (text) => secrets.reduce((result, secret) => result.replaceAll(secret, '[hidden]'), text).replace(SECRET_SHAPES, '[hidden]'),
  };
}
