import {mkdirSync, readFileSync, writeFileSync} from 'node:fs';
import {dirname} from 'node:path';
import './rules.js';

export const {newer} = globalThis.UpdateRules;
const DAY = 24 * 3600e3, VERSION = /^\d+\.\d+\.\d+$/;

export function createCheck({version, read, enabled = true, cacheFile = null, now = Date.now, interval = DAY}) {
  let state = {latest: null, checkedAt: 0, attemptedAt: 0}, inflight = null;
  if (cacheFile) {
    try {
      const c = JSON.parse(readFileSync(cacheFile, 'utf8'));
      if (VERSION.test(c.latest ?? '') && Number.isFinite(c.checkedAt)) state = {latest: c.latest, checkedAt: c.checkedAt, attemptedAt: c.version === version ? Number(c.attemptedAt) || c.checkedAt : 0};
    } catch {}
  }
  const keep = () => {
    if (!cacheFile) return;
    try { mkdirSync(dirname(cacheFile), {recursive: true}); writeFileSync(cacheFile, JSON.stringify({...state, version})); } catch {}
  };
  function refresh(force = false) {
    if (!enabled) return Promise.resolve();
    if (inflight) return inflight;
    if (!force && state.attemptedAt && now() - state.attemptedAt < interval) return Promise.resolve();
    state.attemptedAt = now();
    inflight = (async () => {
      try {
        const latest = String(await read() ?? '').replace(/^v/, '');
        if (VERSION.test(latest)) { state.latest = latest; state.checkedAt = state.attemptedAt; }
      } catch {} finally { keep(); inflight = null; }
    })();
    return inflight;
  }
  function status() {
    if (!enabled) return null;
    refresh();
    if (!state.latest) return null;
    const latest = newer(state.latest, version) ? version : state.latest;
    return {latest, checkedAt: state.checkedAt, behind: newer(version, latest)};
  }
  return {refresh, status};
}
