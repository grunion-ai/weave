import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {isDeepStrictEqual} from 'node:util';
import {blockOf, stillIn} from '../edits.mjs';
import {isMain} from '../is-main.mjs';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const read = f => fs.readFileSync(path.join(root, f), 'utf8');
export const template = () => read('template.html');
export const engineVersion = () => JSON.parse(read('package.json')).version;

export const put = (html, mark, to) => {
  const re = new RegExp(`/\\*${mark}\\*/[\\s\\S]*?/\\*/${mark}\\*/`);
  if (!re.test(html)) throw new Error(`template marker ${mark} missing`);
  return html.replace(re, () => `/*${mark}*/${to}/*/${mark}*/`);
};

export function withEngine(html, viewOnly) {
  const files = (...names) => viewOnly ? '' : `\n${names.map(n => read(`lib/update/${n}`).trim()).join('\n')}\n`;
  return put(put(put(html, 'ENGINE', `'${engineVersion()}'`), 'UPDATE', files('rules.js', 'button.js')), 'UPDATECSS', files('button.css'));
}

const BLOCKS = ['TOKENS', 'DECK', 'LOG', 'SPELL', 'KEY'];
function own(html) {
  const found = {};
  let at = 0;
  for (const mark of BLOCKS) {
    const re = new RegExp(`${mark === 'TOKENS' ? '' : '(?<==)'}/\\*${mark}\\*/([\\s\\S]*?)/\\*/${mark}\\*/`, 'g');
    re.lastIndex = at;
    const m = re.exec(html);
    if (m) { found[mark] = m[1]; at = re.lastIndex; }
  }
  return found;
}

export function renew(prev) {
  const deck = blockOf(prev, 'DECK'), kept = own(prev);
  for (const mark of ['TOKENS', 'KEY']) if (kept[mark] == null) throw new Error(`this deck has no ${mark} marker; rebuild it with create --from`);
  let html = withEngine(template(), deck.viewOnly);
  for (const mark of BLOCKS.toReversed()) if (kept[mark] != null) html = put(html, mark, kept[mark]);
  const next = stillIn(html, deck), now = own(next);
  if (BLOCKS.some(mark => kept[mark] != null && now[mark] !== kept[mark]) || !isDeepStrictEqual(blockOf(next, 'DECK'), deck)) throw new Error('the deck did not come back whole');
  return next;
}

if (isMain(import.meta.url)) {
  try { process.stdout.write(renew(fs.readFileSync(process.argv[2], 'utf8'))); }
  catch (err) { console.error(err.message); process.exitCode = 3; }
}
