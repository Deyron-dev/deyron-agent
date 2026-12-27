import { stat } from 'node:fs/promises';
import { join } from 'node:path';
import type { Repository } from './discover.ts';
import { git, gitRaw } from './git.ts';
import type { Freshness } from './types.ts';

const ASK_TIMEOUT_MS = 20_000;

/** Compares the base with its copy on the remote, so an old base is never used silently. */
export async function checkFreshness(
  repo: Repository,
  base: { name: string; commit: string },
  askServer: boolean,
): Promise<{ freshness: Freshness; warning: string | null }> {
  const found = await findRemoteCopy(repo, base.name);
  const lastFetch = await stat(join(repo.commonDir, 'FETCH_HEAD')).then((info) => info.mtime.toISOString(), () => null);
  if (!found) {
    const hasRemote = Boolean((await git(repo.root, ['remote'])).trim());
    const message = hasRemote ? `No copy of ${base.name} was found on a remote` : 'This repository has no remote to compare with';
    return {
      freshness: { status: hasRemote ? 'unknown' : 'no-remote', comparedWith: null, behind: null, askedServer: false, lastFetch, message },
      warning: null,
    };
  }

  const behind = Number(await git(repo.root, ['rev-list', '--count', '--end-of-options', `${base.commit}..${found.commit}`, '--']));
  const freshness: Freshness = {
    status: behind ? 'outdated' : 'up-to-date',
    comparedWith: found.name,
    behind,
    askedServer: false,
    lastFetch,
    message: behind
      ? `${base.name} is ${behind} commit${behind === 1 ? '' : 's'} behind ${found.name}`
      : `${base.name} has everything in ${found.name} as of your last fetch`,
  };
  if (!askServer) return { freshness, warning: null };

  const answer = await gitRaw(repo.root, ['ls-remote', '--', found.remote, found.remoteRef], undefined, {
    timeoutMs: ASK_TIMEOUT_MS,
    // Never open a sign-in window in the middle of a check.
    env: { GCM_INTERACTIVE: 'never' },
  });
  const newest = answer.stdout.split('\t')[0]?.trim();
  if (answer.code !== 0 || !newest) {
    return { freshness, warning: `Could not ask ${found.remote} for its newest ${base.name}, so it was compared with your last fetch only` };
  }
  freshness.askedServer = true;
  if (newest !== found.commit) {
    const have = await gitRaw(repo.root, ['merge-base', '--is-ancestor', newest, base.commit]);
    if (have.code !== 0) {
      freshness.status = 'outdated';
      freshness.behind = null;
      freshness.message = `${found.remote} has a newer ${base.name} that you have not fetched yet`;
      return { freshness, warning: null };
    }
  }
  if (freshness.status === 'up-to-date') freshness.message = `${base.name} has everything in ${base.name} on ${found.remote}`;
  return { freshness, warning: null };
}

async function findRemoteCopy(
  repo: Repository,
  base: string,
): Promise<{ name: string; commit: string; remote: string; remoteRef: string } | null> {
  const [upstream = '', remote = '', remoteRef = ''] = (
    await git(repo.root, ['for-each-ref', '--format=%(upstream)%09%(upstream:remotename)%09%(upstream:remoteref)', `refs/heads/${base}`])
  ).trim().split('\t');
  const guesses = [
    ...(upstream.startsWith('refs/remotes/') ? [{ ref: upstream, remote, remoteRef }] : []),
    // The base can itself be the remote's copy, such as origin/main.
    ...(base.includes('/') ? [{ ref: `refs/remotes/${base}`, remote: base.split('/')[0] as string, remoteRef: `refs/heads/${base.slice(base.indexOf('/') + 1)}` }] : []),
    { ref: `refs/remotes/origin/${base}`, remote: 'origin', remoteRef: `refs/heads/${base}` },
  ];
  for (const guess of guesses) {
    const result = await gitRaw(repo.root, ['rev-parse', '--verify', '--quiet', '--end-of-options', `${guess.ref}^{commit}`]);
    if (result.code === 0) return { ...guess, name: guess.ref.slice('refs/remotes/'.length), commit: result.stdout.trim() };
  }
  return null;
}
