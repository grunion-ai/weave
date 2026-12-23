import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {blockOf, stillIn} from '../edits.mjs';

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

const inFile = (html, mark) => html.match(new RegExp(`${mark === 'TOKENS' ? '' : '(?<==)'}/\\*${mark}\\*/([\\s\\S]*?)/\\*/${mark}\\*/`))?.[1];

export function renew(prev) {
  const deck = blockOf(prev, 'DECK');
  let html = withEngine(template(), deck.viewOnly);
  for (const mark of ['TOKENS', 'DECK', 'LOG', 'KEY', 'SPELL']) {
    const kept = inFile(prev, mark);
    if (kept != null) html = put(html, mark, kept);
    else if (mark === 'TOKENS' || mark === 'KEY') throw new Error(`this deck has no ${mark} marker; rebuild it with create --from`);
  }
  return stillIn(html, deck);
}
