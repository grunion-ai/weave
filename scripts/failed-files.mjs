import { relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const FRAME = /(?:\(|\bat )([^()\s]+):(\d+):\d+\)?$/;
const oneLine = (text) => String(text).replace(/\s+/g, ' ').trim();

const repoFile = (raw, root) => {
  if (!raw || raw.startsWith('node:')) return null;
  let path = raw;
  if (path.startsWith('file:')) { try { path = fileURLToPath(path); } catch { return null; } }
  const rel = relative(root, path).split('\\').join('/');
  return rel && !rel.startsWith('..') && !rel.includes('node_modules/') ? rel : null;
};

function testFrames(stack, root) {
  const frames = [];
  for (const line of String(stack ?? '').split('\n').slice(1)) {
    const [, raw, at] = line.trim().match(FRAME) ?? [];
    const file = repoFile(raw, root);
    if (!file) continue;
    const frame = `${file}:${at}`;
    if (frame !== frames.at(-1)) frames.push(frame);
    if (frames.length === 2) break;
  }
  return frames;
}

function failureDetail(data, root = process.cwd()) {
  const error = data.details?.error;
  const [at, from] = testFrames((error?.cause ?? error)?.stack, root);
  const detail = {};
  if (data.name && (!data.file || resolve(root, data.name) !== resolve(root, data.file))) detail.name = oneLine(data.name);
  if (error?.message) detail.error = oneLine(error.message).slice(0, 200);
  if (at) detail.at = at;
  if (from) detail.from = from;
  return detail;
}

export default async function* failedFiles(source) {
  const root = process.cwd();
  const failed = new Map();
  for await (const event of source) {
    const { file, todo, skip } = event.data ?? {};
    if (event.type !== 'test:fail' || !file || todo || skip) continue;
    const cases = failed.get(file) ?? new Map();
    const detail = failureDetail(event.data, root);
    if (detail.name || detail.error) cases.set(`${detail.name ?? ''}\u0000${detail.error ?? ''}`, detail);
    failed.set(file, cases);
  }
  yield [...failed].map(([file, cases]) => JSON.stringify({ file, cases: [...cases.values()] })).join('\n');
}
