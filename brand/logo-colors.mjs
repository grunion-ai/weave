import { readFileSync, readdirSync, statSync, existsSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { inflateSync } from 'node:zlib';
import { join, extname, dirname, relative, sep } from 'node:path';

const near = (...n) => n.join('[ ,]+');
const LEAD = new RegExp(`M ?${near(12, 20)} ?C ?${near(16, 20, 16, 28, 20, 28)}`, 'g');
const SECOND = new RegExp(`M ?${near(12, 28)} ?C ?${near(16, 28, 16, 20, 20, 20)}`, 'g');
const TEXT = new Set(['.svg', '.html', '.htm', '.js', '.mjs', '.cjs', '.ts', '.tsx', '.jsx', '.css', '.json', '.md', '.mdx', '.astro', '.txt']);
export const UNREADABLE = new Set(['.webp', '.jpg', '.jpeg', '.gif', '.avif', '.heic', '.bmp', '.tif', '.tiff', '.ico', '.icns', '.pdf', '.eps', '.ai', '.mp4', '.mov', '.webm']);
const DATA_URI = /data:image\/(svg\+xml|png)(;[a-z0-9=;-]*)?,([A-Za-z0-9+/=%._~!$&'()*:@-]{40,})/g;

const hex = (value, vars) => {
  const v = value.toLowerCase();
  const named = { white: '#ffffff', black: '#000000' }[v];
  if (named) return [named];
  if (/^#[0-9a-f]{3}$/.test(v)) return ['#' + [...v.slice(1)].map((c) => c + c).join('')];
  if (/^#[0-9a-f]{6}$/.test(v)) return [v];
  const name = v.match(/^var\((--[\w-]+)/)?.[1];
  return name ? (vars(name) ?? [v]) : [];
};

const themeAt = (text, at) => {
  const mark = [...text.slice(0, at).matchAll(/<([a-z]+)\b[^>]*?class=\\?["'][^"'>]*\bmark-(dark|light)\b/g)].at(-1);
  if (!mark) return undefined;
  const within = text.slice(mark.index, at), count = (re) => [...within.matchAll(re)].length;
  return count(new RegExp(`<${mark[1]}\\b`, 'g')) > count(new RegExp(`<\\\\?/${mark[1]}\\b`, 'g')) ? mark[2] : undefined;
};

const groundAt = (text, at, tags, vars) => {
  let start = -1, closed = 0;
  for (const tag of tags) {
    if (tag.at > at) continue;
    if (tag.end) closed++;
    else if (closed) closed--;
    else start = tag.at;
  }
  if (start < 0) return themeAt(text, at);
  const before = text.slice(start, at).replace(/<(mask|clipPath|defs)\b[\s\S]*?<\\?\/\1>/g, '');
  const fills = [...before.matchAll(/<(?:rect|circle)\b[^>]*?[\s"';]fill\s*[:=]\s*\\?["']?([^"'\\;>]+)/g)].map((m) => m[1].trim()).filter((f) => f !== 'none');
  const read = fills.length ? hex(fills.at(-1), vars) : [];
  return read.length === 1 ? read[0] : themeAt(text, at);
};

const strands = (text, pattern, vars) => {
  const found = [...text.matchAll(pattern)].flatMap((m) => {
    const tag = text.slice(text.lastIndexOf('<', m.index), text.indexOf('>', m.index) + 1);
    const stroke = tag.match(/stroke\s*[=:]\s*\\?["']?([^"'\\;>\s]+)/)?.[1];
    return stroke && /mask=/.test(tag) ? [{ at: m.index, colors: hex(stroke, vars) }] : [];
  });
  const tags = found.length ? [...text.matchAll(/<(\\?\/)?svg\b/g)].map((m) => ({ at: m.index, end: Boolean(m[1]) })).reverse() : [];
  return found.map((s) => ({ ...s, ground: groundAt(text, s.at, tags, vars) }));
};

export function strandPairs(text, vars = () => null) {
  const lead = strands(text, LEAD, vars), second = strands(text, SECOND, vars);
  const closest = (all, { at, ground }) => {
    const same = all.filter((s) => s.ground === ground), list = same.length ? same : all;
    return list.reduce((a, b) => (Math.abs(b.at - at) < Math.abs(a.at - at) ? b : a), list[0]);
  };
  const pairs = new Map();
  const join2 = (a, b) => { for (const x of a.colors) for (const y of b.colors) pairs.set(`${x} ${y} ${a.ground}`, { lead: x, second: y, ground: a.ground }); };
  if (lead.length && second.length) {
    for (const a of lead) join2(a, closest(second, a));
    for (const b of second) join2(closest(lead, b), b);
  }
  return [...pairs.values()];
}

export function decodePng(buf) {
  if (buf.readUInt32BE(0) !== 0x89504e47) throw new Error('not a PNG');
  let at = 8, head, palette, alpha;
  const parts = [];
  while (at < buf.length) {
    const size = buf.readUInt32BE(at), type = buf.toString('latin1', at + 4, at + 8), body = buf.subarray(at + 8, at + 8 + size);
    if (type === 'IHDR') head = { width: body.readUInt32BE(0), height: body.readUInt32BE(4), depth: body[8], kind: body[9], interlace: body[12] };
    else if (type === 'PLTE') palette = body;
    else if (type === 'tRNS') alpha = body;
    else if (type === 'IDAT') parts.push(body);
    at += 12 + size;
  }
  const { width, height, depth, kind, interlace } = head;
  if (interlace) throw new Error('interlaced PNG');
  const channels = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 }[kind], step = Math.max(1, (channels * depth) >> 3), line = Math.ceil((width * channels * depth) / 8);
  const raw = inflateSync(Buffer.concat(parts)), rows = Buffer.alloc(line * height), out = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y++) {
    const filter = raw[y * (line + 1)];
    for (let i = 0; i < line; i++) {
      const a = i >= step ? rows[y * line + i - step] : 0, b = y ? rows[(y - 1) * line + i] : 0, c = y && i >= step ? rows[(y - 1) * line + i - step] : 0;
      const p = a + b - c, pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c);
      const add = filter === 0 ? 0 : filter === 1 ? a : filter === 2 ? b : filter === 3 ? (a + b) >> 1 : pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
      rows[y * line + i] = raw[y * (line + 1) + 1 + i] + add;
    }
    for (let x = 0; x < width; x++) {
      const o = (y * width + x) * 4, bytes = depth === 16 ? 2 : 1;
      const at8 = (k) => rows[y * line + (x * channels + k) * bytes];
      if (kind === 3) {
        const i = depth === 8 ? at8(0) : (rows[y * line + ((x * depth) >> 3)] >> (8 - depth - ((x * depth) % 8))) & ((1 << depth) - 1);
        out[o] = palette[i * 3]; out[o + 1] = palette[i * 3 + 1]; out[o + 2] = palette[i * 3 + 2]; out[o + 3] = alpha?.[i] ?? 255;
      } else {
        const gray = kind === 0 || kind === 4;
        out[o] = at8(0); out[o + 1] = at8(gray ? 0 : 1); out[o + 2] = at8(gray ? 0 : 2); out[o + 3] = kind === 4 ? at8(1) : kind === 6 ? at8(3) : 255;
      }
    }
  }
  return { width, height, data: out };
}

const LEAD_POINTS = [[-11.5, -4], [4, -4], [-4, 4], [11.5, 4], [0, 0]];
const SECOND_POINTS = [[-11.5, 4], [-4, -4], [4, 4], [11.5, -4], [-8, 0], [8, 0]];
const EYES = [[-4, 0], [4, 0]], ENDS = [[-16, 0], [16, 0]];
const CUTS = [[-9.26, -2.27], [9.26, 2.27], [-1.26, -2.27], [1.26, 2.27], [6.74, -2.27], [-6.74, 2.27]], ABOVE = [[0, -8], [0, 8]];

export function marksIn({ width, height, data }) {
  const px = new Uint32Array(data.buffer, data.byteOffset, width * height), marks = [];
  const name = (c) => { const b = [c & 255, (c >> 8) & 255, (c >> 16) & 255]; return (c >>> 24) < 128 ? 'transparent' : '#' + b.map((v) => v.toString(16).padStart(2, '0')).join(''); };
  for (let y = 0; y < height; y++) {
    const runs = [];
    for (let x = 0; x < width;) {
      const c = px[y * width + x]; let e = x + 1;
      while (e < width && px[y * width + e] === c) e++;
      if (e - x >= 2) runs.push([c, x, e]);
      x = e;
    }
    for (let i = 0; i + 4 < runs.length; i++) {
      const [b, g, a, g2, b2] = runs.slice(i, i + 5);
      if (b[0] !== b2[0] || g[0] !== g2[0] || a[0] === g[0] || b[0] === g[0]) continue;
      const mid = (r) => (r[1] + r[2]) / 2, d1 = mid(a) - mid(b), d2 = mid(b2) - mid(a), d = (d1 + d2) / 2, u = d / 8;
      if (Math.abs(d1 - d2) > Math.max(1.5, d * 0.08) || u < 0.8) continue;
      if ([a, b, b2].some((r) => (r[2] - r[1]) / d < 0.2 || (r[2] - r[1]) / d > 0.75)) continue;
      const see = ([dx, dy]) => { const X = Math.floor(mid(a) + dx * u), Y = Math.floor(y + 0.5 + dy * u); return X < 0 || Y < 0 || X >= width || Y >= height ? null : px[Y * width + X]; };
      if (!LEAD_POINTS.every((p) => see(p) === a[0]) || !SECOND_POINTS.every((p) => see(p) === b[0]) || !EYES.every((p) => see(p) === g[0])) continue;
      if (ENDS.some((p) => [a[0], b[0]].includes(see(p)))) continue;
      if (a[0] === b[0] && ([...CUTS, ...ABOVE].some((p) => see(p) === a[0]) || EYES.some(([x, z]) => see([x, z - 1]) !== g[0] || see([x, z + 1]) !== g[0]))) continue;
      const mark = { lead: name(a[0]), second: name(b[0]), ground: name(g[0]), width: Math.round(27.5 * u), x: Math.round(mid(a)), y };
      if (!marks.some((m) => Math.abs(m.x - mark.x) < mark.width / 2 && Math.abs(m.y - mark.y) < mark.width / 4)) marks.push(mark);
    }
  }
  return marks;
}

export function marksInText(text, vars) {
  const found = strandPairs(text, vars);
  for (const [, kind, how = '', body] of text.matchAll(DATA_URI)) {
    try {
      const raw = how.includes('base64') ? Buffer.from(body, 'base64') : Buffer.from(decodeURIComponent(body));
      found.push(...(kind === 'png' ? marksIn(decodePng(raw)) : strandPairs(raw.toString('utf8'), vars)));
    } catch { continue; }
  }
  return found;
}

export function marksInFile(file) {
  const kind = extname(file).toLowerCase();
  if (kind === '.png') {
    const raw = readFileSync(file);
    return raw.readUInt32BE(0) === 0x89504e47 ? marksIn(decodePng(raw)) : [];
  }
  if (!TEXT.has(kind)) return [];
  const text = readFileSync(file, 'utf8');
  const sheets = () => [text, ...readdirSync(dirname(file)).filter((f) => f.endsWith('.css')).map((f) => readFileSync(join(dirname(file), f), 'utf8'))];
  const vars = (name) => { const all = sheets().flatMap((s) => [...s.matchAll(new RegExp(`${name}\\s*:\\s*(#[0-9a-fA-F]{3,6})`, 'g'))].flatMap((m) => hex(m[1], () => null))); return all.length ? [...new Set(all)] : null; };
  return marksInText(text, vars);
}

const EMBEDDED = /data:image\/(webp|jpe?g|gif|avif|bmp|x-icon)[;,][^"'()\s\\<>]*/g;

export function needsLook(file) {
  const kind = extname(file).toLowerCase(), small = kind === '.png' && /favicon/i.test(file.split(sep).at(-1));
  const seen = UNREADABLE.has(kind) || small ? readFileSync(file) : TEXT.has(kind) ? [...readFileSync(file, 'utf8').matchAll(EMBEDDED)].map((m) => m[0]).join('\n') : '';
  return seen.length ? createHash('sha256').update(seen).digest('hex').slice(0, 12) : null;
}

export function lookedAt(root, starts, skip) {
  const files = filesUnder(root, starts, skip, new Set([...TEXT, ...UNREADABLE, '.png']));
  return Object.fromEntries(files.map((f) => [f, needsLook(join(root, f))]).filter(([, mark]) => mark));
}

export function filesUnder(root, starts, skip = [], kinds = new Set([...TEXT, '.png'])) {
  const out = [], drop = new Set(['node_modules', '.git', ...skip]);
  const walk = (p) => {
    const rel = relative(root, p).split(sep).join('/');
    if (drop.has(rel) || drop.has(rel.split('/').at(-1))) return;
    if (statSync(p).isDirectory()) for (const f of readdirSync(p)) walk(join(p, f));
    else if (kinds.has(extname(p).toLowerCase())) out.push(rel);
  };
  for (const s of starts) if (existsSync(join(root, s))) walk(join(root, s));
  return out.sort();
}

const surface = (ground) => {
  if (ground === 'dark' || ground === 'light') return ground;
  if (!/^#[0-9a-f]{6}$/.test(ground ?? '')) return null;
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(ground.slice(i, i + 2), 16) / 255).map((c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b < 0.1 ? 'dark' : 'light';
};

export function judge(list, file, { lead, second, ground }) {
  const same = (v) => v.lead === lead && v.second === second;
  const fits = (v) => v.on.includes(surface(ground) ?? (list.dark.includes(file) ? 'dark' : 'light'));
  if (list.approved.some((v) => same(v) && fits(v))) return 'approved';
  return ['noRuling', 'waiting', 'dimmed'].find((group) => (list[group] ?? []).some((v) => same(v) && v.files.includes(file))) ?? 'not approved';
}
