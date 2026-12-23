import { createCheck, newer } from './vendor/decklet/lib/update/check.mjs';

export const RELEASES_URL = 'https://api.github.com/repos/grunion-ai/weave/releases/latest';

export function updateCheckFromEnv(env = process.env) {
  return !['0', 'off', 'false', 'no'].includes(String(env.WEAVE_UPDATE_CHECK ?? '').trim().toLowerCase());
}

export const newerVersion = (a, b) => newer(b, a);

export function createReleaseCheck({ version, enabled, cacheFile, fetch = globalThis.fetch, now, timeoutMs = 4000, interval } = {}) {
  async function read() {
    const ac = new AbortController();
    const cutoff = setTimeout(() => ac.abort(new Error(`no answer from ${RELEASES_URL} in ${timeoutMs}ms`)), timeoutMs);
    try {
      const res = await fetch(RELEASES_URL, {
        method: 'GET',
        headers: { accept: 'application/vnd.github+json', 'user-agent': 'weave' },
        signal: ac.signal,
      });
      return res.ok ? (await res.json())?.tag_name : null;
    } finally { clearTimeout(cutoff); }
  }
  const check = createCheck({ version, read, enabled, cacheFile, now, interval });
  function status() {
    const s = check.status();
    return s && { latestRelease: s.latest, releaseCheckedAt: new Date(s.checkedAt).toISOString(), releaseBehind: s.behind };
  }
  return { status, refresh: check.refresh };
}
