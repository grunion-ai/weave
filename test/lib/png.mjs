import { inflateSync } from 'node:zlib';

export function decodePng(buf) {
  if (buf.readUInt32BE(0) !== 0x89504e47) throw new Error('not a PNG');
  let off = 8, width = 0, height = 0, channels = 0;
  const idat = [];
  while (off < buf.length) {
    const len = buf.readUInt32BE(off);
    const type = buf.toString('ascii', off + 4, off + 8);
    const data = buf.subarray(off + 8, off + 8 + len);
    if (type === 'IHDR') {
      width = data.readUInt32BE(0);
      height = data.readUInt32BE(4);
      const depth = data[8], colour = data[9], interlace = data[12];
      if (depth !== 8 || interlace !== 0 || (colour !== 2 && colour !== 6)) {
        throw new Error(`unsupported PNG (depth ${depth}, colour ${colour}, interlace ${interlace})`);
      }
      channels = colour === 6 ? 4 : 3;
    } else if (type === 'IDAT') idat.push(data);
    else if (type === 'IEND') break;
    off += 12 + len;
  }
  const raw = inflateSync(Buffer.concat(idat));
  const stride = width * channels;
  const px = Buffer.alloc(height * stride);
  for (let y = 0; y < height; y++) {
    const filter = raw[y * (stride + 1)];
    const line = raw.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1));
    for (let x = 0; x < stride; x++) {
      const a = x >= channels ? px[y * stride + x - channels] : 0;
      const b = y > 0 ? px[(y - 1) * stride + x] : 0;
      const c = x >= channels && y > 0 ? px[(y - 1) * stride + x - channels] : 0;
      let v = line[x];
      if (filter === 1) v += a;
      else if (filter === 2) v += b;
      else if (filter === 3) v += (a + b) >> 1;
      else if (filter === 4) {
        const p = a + b - c, pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c);
        v += pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
      }
      px[y * stride + x] = v & 0xff;
    }
  }
  return {
    width, height,
    at: (x, y) => { const i = y * stride + x * channels; return [px[i], px[i + 1], px[i + 2]]; },
  };
}

function longestRun(length, inked) {
  let best = null;
  let start = -1;
  for (let i = 0; i <= length; i++) {
    if (i < length && inked(i)) { if (start < 0) start = i; continue; }
    if (start >= 0 && i - start > (best?.length ?? 0)) best = { start, length: i - start };
    start = -1;
  }
  return best;
}

export function barGaps(img, axis) {
  const down = axis === 'v';
  const across = down ? img.height : img.width;
  const depth = down ? img.width : img.height;
  const pixel = (i, d) => (down ? img.at(depth - d, i) : img.at(i, depth - d));
  const run = longestRun(across, (i) => pixel(i, 4).some((c, k) => Math.abs(c - pixel(i, 1)[k]) > 2));
  return run && { before: run.start, after: across - run.start - run.length, length: run.length };
}
