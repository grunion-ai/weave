import { mkdtempSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { gzipSync } from 'node:zlib';
import { ROOT } from './source.mjs';
import { packTar } from './tar.mjs';
import { tempDir } from './temp.mjs';
import { REPO_API, REPO_CODELOAD } from '../../src/supervisor.js';
import { RELEASES_URL } from '../../src/update-check.js';

export const NEXT = '9.9.9';
export const SHA = 'a'.repeat(40);
const scratch = tempDir('weave-releases-');

export const walk = (dir) => readdirSync(dir).flatMap((n) => {
  const p = join(dir, n);
  return statSync(p).isDirectory() ? walk(p) : [p];
});

export function releaseTarball(version, { bin = null } = {}) {
  const top = `grunion-ai-weave-${SHA.slice(0, 7)}/`;
  const pkg = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8'));
  const entries = [{ name: top + 'package.json', data: Buffer.from(JSON.stringify({ ...pkg, version })) }];
  for (const dir of ['bin', 'src', 'public']) {
    for (const p of walk(join(ROOT, dir))) {
      const name = top + relative(ROOT, p);
      entries.push(bin && name.endsWith('bin/weave.js') ? { name, data: Buffer.from(bin) } : { name, path: p });
    }
  }
  const file = join(mkdtempSync(join(scratch, 'tar-')), 'r.tar');
  packTar(file, entries);
  return gzipSync(readFileSync(file));
}

export function fakeGitHub({ version = NEXT, compare = 'ahead', tarball = () => releaseTarball(version) } = {}) {
  const calls = [];
  let tgz = null;
  const fetch = async (url) => {
    url = String(url);
    calls.push(url);
    if (url === RELEASES_URL) return Response.json({ tag_name: `v${version}` });
    if (url === `${REPO_API}/compare/v${version}...main`) return Response.json({ status: compare, base_commit: { sha: SHA } });
    if (url === `${REPO_CODELOAD}/tar.gz/${SHA}`) return new Response((tgz ??= tarball()));
    return new Response('not found', { status: 404 });
  };
  return { fetch, calls };
}
