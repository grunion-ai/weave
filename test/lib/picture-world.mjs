import { crc32, deflateSync } from 'node:zlib';
import { Weave } from '../../src/engine.js';

const chunk = (type, data) => {
  const body = Buffer.concat([Buffer.from(type, 'latin1'), data]);
  const [length, sum] = [Buffer.alloc(4), Buffer.alloc(4)];
  length.writeUInt32BE(data.length);
  sum.writeUInt32BE(crc32(body));
  return Buffer.concat([length, body, sum]);
};

export function png(side) {
  const head = Buffer.alloc(13);
  head.writeUInt32BE(side, 0);
  head.writeUInt32BE(side, 4);
  head.set([8, 2, 0, 0, 0], 8);
  const rows = Buffer.alloc(side * (side * 3 + 1), 120);
  for (let y = 0; y < side; y++) rows[y * (side * 3 + 1)] = 0;
  return Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), chunk('IHDR', head), chunk('IDAT', deflateSync(rows)), chunk('IEND', Buffer.alloc(0))]);
}

export const OURS = png(40);
export const THEIRS = png(60);

export function pictured(w = new Weave(), bytes = OURS) {
  w.createSpace({ name: 'Ledger' });
  const table = w.createTable({ space: 'Ledger', name: 'Purchase' });
  w.addField('Purchase', { name: 'Notes', type: 'document' });
  const row = w.createEntity('Purchase', { Name: 'Dinner' });
  const file = w.attachFile(row.id, { name: 'a.png', mime: 'image/png', bytes });
  const text = `Start\n\n![receipt](/api/files/${file.id})\n\nEnd\n`;
  w.setDoc(row.id, text, 'Notes');
  return { w, table, row, file, text };
}

export function swapped(w, file, bytes = THEIRS) {
  const state = w.exportJSON();
  state.fileBlobs[file.id] = bytes.toString('base64');
  const copy = new Weave();
  copy.importJSON(state);
  return copy;
}
