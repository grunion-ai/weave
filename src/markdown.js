import { readFileSync } from 'node:fs';
import '../public/icon-registry.js';
import '../public/vendor/lucide-moving.js';
import '../public/mark-icons.js';
import '../public/chip-core.js';
import '../public/view-core.js';
import '../public/cell-graphics.js';
import '../public/chip-view.js';
import { sharedGlobal } from './public-globals.js';
const ICONS = sharedGlobal('weaveIconRegistry');
const ICON_SVG = sharedGlobal('LUCIDE_MOVING');
const MARKS = sharedGlobal('weaveMarkIcons');
const CHIP = sharedGlobal('weaveChipView');
const ICON_TOKEN = /^:([a-z0-9][a-z0-9-]*):/;
const CHIP_CSS = readFileSync(new URL('../public/chip.css', import.meta.url), 'utf8');
const FAVICON = `data:image/svg+xml,${encodeURIComponent(readFileSync(new URL('../public/brand/weave-favicon.svg', import.meta.url), 'utf8'))}`;
const EXPORT_NOTE = `<style>pre.mermaid { text-align: left; }</style>
<p class="wv-export-note">Diagrams, typeset maths and code highlighting are not in this file. Re-export with <code>--origin &lt;weave url&gt;</code> to link them.</p>`;
const ICON_RUN = new RegExp(ICON_TOKEN.source.slice(1), 'g');
export function stripIcons(text) {
  return String(text ?? '').replace(ICON_RUN, (token, name) => (ICONS.inline(name) ? name : token));
}
export function inlineIconHtml(token) {
  const hit = ICONS.inline(token);
  if (!hit) return null;
  if (hit.name) {
    return `<span class="wv-icon md-icon mi mi-${hit.name}" data-ms="${ICONS.MOTION[hit.name] || 0}" title="${escapeHtml(token)}">${ICON_SVG[hit.name]}</span>`;
  }
  return `<span class="wv-icon md-icon" title="${escapeHtml(token)}"><svg viewBox="0 0 24 24" width="1em" height="1em" fill="currentColor" aria-hidden="true">${MARKS.markSvg(hit.mark)}</svg></span>`;
}
export function escapeHtml(s) {
  return String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
}

const EMPTY_EMBED = /(?<!\\)!\[[^\]\n]*\]\(\s*\)/g;

function outsideCode(line) {
  return line.split(/(`+[^`]*`+)/).map((part, i) => (i % 2 ? part : part.replace(EMPTY_EMBED, ''))).join('');
}

export function stripEmptyEmbeds(markdown) {
  const text = String(markdown ?? '');
  if (!text.includes(']()') && !/\]\(\s+\)/.test(text)) return text;
  const lines = text.split('\n');
  let fenced = false;
  for (let i = 0; i < lines.length; i += 1) {
    if (/^\s*```/.test(lines[i])) { fenced = !fenced; continue; }
    if (!fenced) lines[i] = outsideCode(lines[i]);
  }
  return lines.join('\n');
}

const ENTITY = { colon: ':', tab: '\t', newline: '\n', amp: '&', sol: '/', period: '.', lpar: '(', rpar: ')' };
function decodeEntities(s) {
  for (let n = 0; n < 4; n++) {
    const next = s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);?/gi, (m, e) => {
      if (e[0] !== '#') return ENTITY[e.toLowerCase()] ?? m;
      const code = e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      return code > 0 && code < 0x110000 ? String.fromCodePoint(code) : '';
    });
    if (next === s) return s;
    s = next;
  }
  return s;
}
function safeUrl(url, { image = false } = {}) {
  const plain = decodeEntities(String(url)).replace(/[\u0000-\u0020\u007f-\u009f]/g, '').toLowerCase();
  const scheme = plain.match(/^([^/?#]*?):/);
  if (!scheme) return url;
  if (['http', 'https', 'mailto'].includes(scheme[1])) return url;
  if (image && /^data:image\/(png|jpeg|gif|webp)[;,]/.test(plain)) return url;
  return null;
}

function linkTarget(href) {
  return /^https?:\/\//i.test(String(href)) ? ' target="_blank" rel="noopener"' : '';
}

const ASCII_PUNCT = /^[!-/:-@[-`{-~]$/;
const SETEXT_UNDERLINE = /^(=+|-+)\s*$/;
const HTML_BLOCK_START = /^<(?:!|\/?[a-zA-Z][\w-]*(?:\s|\/?>|$))/;
const INLINE_MATH = /^\$(?!\d)([^$\n]+)\$/;
const SCHEME_AUTOLINK = /^[a-zA-Z][a-zA-Z0-9+.-]*:/;
const AUTOLINK_STOP = /[\s<>]/g;
const BARE_EMAIL = /^[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+/;
const BARE_URL = /^https?:\/\/[^\s<>"'`]+/;
const INLINE_TAG = /^<\/?([a-zA-Z][\w-]*)((?:\s+[^\s=<>\/]+(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s<>"'`]+))?)*)\s*\/?>/;
const UNSAFE_TAGS = new Set([
  'script', 'style', 'iframe', 'object', 'embed', 'applet', 'frame', 'frameset',
  'link', 'meta', 'base', 'form', 'input', 'button', 'textarea', 'select', 'option',
  'audio', 'video', 'source', 'track', 'svg', 'math', 'template', 'portal',
]);
const URL_ATTRS = new Set(['href', 'src', 'srcset', 'action', 'formaction', 'poster', 'background', 'data']);

function inlineTagHtml(tag, attrs, raw) {
  const name = tag.toLowerCase();
  if (UNSAFE_TAGS.has(name)) return null;
  const kept = [];
  for (const attr of String(attrs).matchAll(/([^\s=]+)(?:\s*=\s*("[^"]*"|'[^']*'|[^\s<>"'`]+))?/g)) {
    const key = attr[1].toLowerCase();
    if (!key || key === '/' || key.startsWith('on')) continue;
    if (attr[2] == null) { kept.push(key); continue; }
    const value = attr[2].replace(/^["']|["']$/g, '');
    if (URL_ATTRS.has(key) && safeUrl(value, { image: true }) == null) continue;
    kept.push(`${key}="${escapeHtml(value)}"`);
  }
  const close = raw.startsWith('</') ? '/' : '';
  const selfClose = !close && /\/>$/.test(raw) ? ' /' : '';
  return `<${close}${name}${kept.length ? ' ' + kept.join(' ') : ''}${selfClose}>`;
}

const MAX_EMAIL = 254;

function trimUrlTail(url) {
  let candidate = url.replace(/[.,:;!?]+$/, '');
  while (candidate.endsWith(')') && (candidate.match(/\)/g) ?? []).length > (candidate.match(/\(/g) ?? []).length) {
    candidate = candidate.slice(0, -1);
  }
  return candidate;
}

function autolinkHtml(url, label) {
  const safe = safeUrl(url);
  if (safe == null) return null;
  return `<a href="${escapeHtml(safe)}"${linkTarget(safe)}>${escapeHtml(label ?? url)}</a>`;
}

export function hideEscapes(text) {
  return String(text).replace(/\\([!-/:-@[-`{-~])/g, (_, c) => String.fromCharCode(0xE000 + c.charCodeAt(0)));
}

export function showEscapes(text, keepBackslash = false) {
  return String(text).replace(/[\uE000-\uE07F]/g, (c) => (keepBackslash ? '\\' : '') + String.fromCharCode(c.charCodeAt(0) - 0xE000));
}

const LINK_REST = /(?:\s+"([^"]*)"|\s+'([^']*)')?\s*\)/y;
const URL_STOP = /[)\s]/g;
const LEADING_SPACE = /\s*/y;

function lastValue(fn) {
  let key;
  let value;
  let held = false;
  return (k) => {
    if (!held || k !== key) { key = k; value = fn(k); held = true; }
    return value;
  };
}

export function forwardSearch(find) {
  let from = Infinity;
  let at = -1;
  return (f) => {
    if (f < from || (at !== -1 && at < f)) at = find(f);
    from = f;
    return at;
  };
}

function inlineScanner(src) {
  const close = forwardSearch((f) => src.indexOf(']', f));
  const pairClose = forwardSearch((f) => src.indexOf(']]', f));
  const stop = forwardSearch((f) => {
    URL_STOP.lastIndex = f;
    const m = URL_STOP.exec(src);
    return m ? m.index : -1;
  });
  const rest = lastValue((p) => {
    LINK_REST.lastIndex = p;
    const m = LINK_REST.exec(src);
    return m && { end: LINK_REST.lastIndex, title: m[1] };
  });
  const tail = lastValue((open) => {
    LEADING_SPACE.lastIndex = open + 1;
    LEADING_SPACE.exec(src);
    const start = LEADING_SPACE.lastIndex;
    if (start >= src.length || src[start] === ')') return null;
    const p = stop(start);
    const r = p < 0 ? null : rest(p);
    return r && { end: r.end, url: src.slice(start, p), title: r.title };
  });
  const link = (labelStart, minLabel) => {
    const end = close(labelStart);
    if (end < labelStart + minLabel || src[end + 1] !== '(') return null;
    const t = tail(end + 1);
    return t && { ...t, label: src.slice(labelStart, end) };
  };
  return { pairClose, link };
}

function angleAutolink(src, i) {
  AUTOLINK_STOP.lastIndex = i + 1;
  const stop = AUTOLINK_STOP.exec(src);
  if (!stop || stop[0] !== '>' || stop.index === i + 1) return null;
  const body = src.slice(i + 1, stop.index);
  if (SCHEME_AUTOLINK.test(body) && body.indexOf(':') < body.length - 1) return body;
  const at = body.indexOf('@');
  if (at < 1 || body.indexOf('@', at + 1) >= 0) return null;
  return body.slice(at + 2, -1).includes('.') ? body : null;
}

function markHardBreaks(text) {
  let end = text.length;
  while (end > 0 && (text[end - 1] === ' ' || text[end - 1] === '\t')) end--;
  let out = '';
  let from = 0;
  for (let nl = text.indexOf('\n'); nl >= 0 && nl < end; nl = text.indexOf('\n', nl + 1)) {
    let k = nl;
    if (text[nl - 1] === '\\') k = nl - 1;
    else {
      while (k > from && text[k - 1] === ' ') k--;
      if (nl - k < 2) k = nl;
    }
    if (k < nl) {
      out += text.slice(from, k) + '\u0000';
      from = nl;
    }
  }
  return out + text.slice(from, end);
}

function renderInline(text, resolveMention, rawHtml = true) {
  let out = '';
  let i = 0;
  const src = markHardBreaks(String(text));
  const scan = inlineScanner(src);
  while (i < src.length) {
    if (src[i] === '\\' && ASCII_PUNCT.test(src[i + 1] ?? '')) {
      out += escapeHtml(src[i + 1]);
      i += 2;
      continue;
    }
    if (src.startsWith('[[', i)) {
      const end = scan.pairClose(i);
      if (end > 0) {
        const inner = src.slice(i + 2, end);
        const pipe = inner.indexOf('|');
        const ref = (pipe < 0 ? inner : inner.slice(0, pipe)).trim();
        const label = pipe < 0 ? null : inner.slice(pipe + 1).trim();
        const typed = ref.match(/^(table|space|workspace)(?::(.*))?$/);
        const kind = typed ? typed[1] : (/^.+#\d+$/.test(ref) || /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(ref)) ? 'entity' : null;
        const target = typed ? (typed[2] ?? '').trim() : ref;
        if (kind && resolveMention && (kind === 'workspace' || target)) {
          let resolved = null;
          try {
            resolved = resolveMention(kind, target);
          } catch {}
          if (resolved && safeUrl(resolved.href) != null) {
            const v = resolved.view ?? {
              name: resolved.label, link: false, state: null,
              fields: (resolved.fields ?? []).filter((f) => f && f.value != null && f.value !== '').slice(0, 3),
            };
            const title = label ?? (resolved.view ? resolved.name : resolved.label);
            out += CHIP.chipHtml(v, { kind, href: resolved.href, home: resolved.home, label: title });
            i = end + 2;
            continue;
          }
        }
        out += `<span class="mention broken">${escapeHtml(inner)}</span>`;
        i = end + 2;
        continue;
      }
    }
    if (src[i] === ':') {
      const m = src.slice(i).match(ICON_TOKEN);
      const html = m && inlineIconHtml(m[1]);
      if (html) { out += html; i += m[0].length; continue; }
    }
    if (src[i] === '`') {
      const end = src.indexOf('`', i + 1);
      if (end > 0) {
        out += `<code>${escapeHtml(src.slice(i + 1, end))}</code>`;
        i = end + 1;
        continue;
      }
    }
    if (src[i] === '$') {
      const m = src.slice(i).match(INLINE_MATH);
      if (m) {
        out += `<span class="language-math">${escapeHtml(m[1])}</span>`;
        i += m[0].length;
        continue;
      }
    }
    if (src[i] === '<') {
      const bare = angleAutolink(src, i);
      if (bare) {
        const href = bare.includes('@') && !/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(bare) ? `mailto:${bare}` : bare;
        const html = autolinkHtml(href, bare);
        if (html) {
          out += html;
          i += bare.length + 2;
          continue;
        }
      }
      const tag = src.slice(i).match(INLINE_TAG);
      if (tag) {
        const html = rawHtml ? inlineTagHtml(tag[1], tag[2], tag[0]) : null;
        if (html) {
          out += html;
          i += tag[0].length;
          continue;
        }
      }
    }
    if (src.startsWith('![', i)) {
      const m = scan.link(i + 2, 0);
      if (m) {
        const url = safeUrl(m.url, { image: true });
        const titled = m.title ? ` title="${escapeHtml(m.title)}"` : '';
        out += url == null ? escapeHtml(m.label) : `<img src="${escapeHtml(url)}" alt="${escapeHtml(m.label)}"${titled}>`;
        i = m.end;
        continue;
      }
    }
    if (src[i] === '[') {
      const m = scan.link(i + 1, 1);
      if (m) {
        const url = safeUrl(m.url);
        const titled = m.title ? ` title="${escapeHtml(m.title)}"` : '';
        out += url == null ? escapeHtml(m.label) : `<a href="${escapeHtml(url)}"${linkTarget(url)}${titled}>${renderInline(m.label, resolveMention, rawHtml)}</a>`;
        i = m.end;
        continue;
      }
    }
    if (!/[A-Za-z0-9]/.test(src[i - 1] ?? ' ')) {
      if (src.startsWith('http', i)) {
        const url = src.slice(i).match(BARE_URL);
        const trimmed = url && trimUrlTail(url[0]);
        const html = trimmed && autolinkHtml(trimmed);
        if (html) {
          out += html;
          i += trimmed.length;
          continue;
        }
      }
      if (/[A-Za-z0-9]/.test(src[i]) && src.slice(i, i + MAX_EMAIL).includes('@')) {
        const mail = src.slice(i, i + MAX_EMAIL + 1).match(BARE_EMAIL);
        const html = mail && mail[0].length <= MAX_EMAIL && autolinkHtml(`mailto:${mail[0]}`, mail[0]);
        if (html) {
          out += html;
          i += mail[0].length;
          continue;
        }
      }
    }
    if (src.startsWith('**', i)) {
      const end = src.indexOf('**', i + 2);
      if (end > 0) {
        out += `<strong>${renderInline(src.slice(i + 2, end), resolveMention, rawHtml)}</strong>`;
        i = end + 2;
        continue;
      }
    }
    if (src.startsWith('~~', i)) {
      const end = src.indexOf('~~', i + 2);
      if (end > 0) {
        out += `<del>${renderInline(src.slice(i + 2, end), resolveMention, rawHtml)}</del>`;
        i = end + 2;
        continue;
      }
    }
    if (src[i] === '*' || (src[i] === '_' && /\s|^/.test(src[i - 1] ?? ' '))) {
      const ch = src[i];
      const end = src.indexOf(ch, i + 1);
      if (end > 0 && end > i + 1) {
        out += `<em>${renderInline(src.slice(i + 1, end), resolveMention, rawHtml)}</em>`;
        i = end + 1;
        continue;
      }
    }
    out += escapeHtml(src[i]);
    i++;
  }
  return out.replace(/\u0000/g, '<br>');
}

function startsNewBlock(line) {
  return /^\s*$/.test(line)
    || /^(#{1,6})\s/.test(line)
    || /^```/.test(line)
    || /^\s*\$\$/.test(line)
    || /^(\s*)([-*+]|\d+\.)\s+/.test(line)
    || /^(-{3,}|\*{3,}|_{3,})\s*$/.test(line)
    || HTML_BLOCK_START.test(line)
    || SETEXT_UNDERLINE.test(line);
}

export function parseBlocks(markdown) {
  const lines = String(markdown ?? '').replace(/\r\n/g, '\n').split('\n');
  const blocks = [];
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    if (/^\s*$/.test(line)) { i++; continue; }

    const fence = line.match(/^```(\w*)\s*$/);
    if (fence) {
      const code = [];
      i++;
      while (i < lines.length && !/^```\s*$/.test(lines[i])) code.push(lines[i++]);
      i++;
      const lang = fence[1] || '';
      blocks.push({
        type: ['mermaid', 'mmd'].includes(lang.toLowerCase()) ? 'mermaid' : 'code',
        lang,
        text: code.join('\n'),
      });
      continue;
    }

    const mathFence = line.match(/^\s*\$\$(.*)$/);
    if (mathFence) {
      const first = mathFence[1].trim();
      if (first.endsWith('$$') && first.length > 1) {
        blocks.push({ type: 'math', text: first.slice(0, -2).trim() });
        i++;
        continue;
      }
      const tex = first ? [first] : [];
      i++;
      while (i < lines.length && !/\$\$\s*$/.test(lines[i])) tex.push(lines[i++]);
      if (i < lines.length) {
        const last = lines[i].replace(/\$\$\s*$/, '');
        if (last.trim()) tex.push(last);
        i++;
      }
      blocks.push({ type: 'math', text: tex.join('\n') });
      continue;
    }

    if (HTML_BLOCK_START.test(line)) {
      const html = [line];
      i++;
      while (i < lines.length && !/^\s*$/.test(lines[i])) html.push(lines[i++]);
      blocks.push({ type: 'html', text: html.join('\n') });
      continue;
    }

    const h = line.match(/^(#{1,6})\s+(.*)$/);
    if (h) {
      blocks.push({ type: 'heading', level: h[1].length, text: h[2].trim() });
      i++;
      continue;
    }

    if (/^(-{3,}|\*{3,}|_{3,})\s*$/.test(line)) {
      blocks.push({ type: 'hr' });
      i++;
      continue;
    }

    if (/^>\s?/.test(line)) {
      const quote = [];
      while (i < lines.length) {
        if (/^>\s?/.test(lines[i])) { quote.push(lines[i++].replace(/^>\s?/, '')); continue; }
        if (startsNewBlock(lines[i])) break;
        quote.push(lines[i++].trim());
      }
      blocks.push({ type: 'quote', text: quote.join('\n') });
      continue;
    }

    if (line.includes('|') && i + 1 < lines.length && /^\s*\|?[\s:|-]+\|?\s*$/.test(lines[i + 1]) && lines[i + 1].includes('-')) {
      const parseRow = (l) => l.replace(/^\s*\|/, '').replace(/\|\s*$/, '').split('|').map((c) => c.trim());
      const header = parseRow(line);
      i += 2;
      const rows = [];
      while (i < lines.length && lines[i].includes('|') && !/^\s*$/.test(lines[i])) rows.push(parseRow(lines[i++]));
      blocks.push({ type: 'table', header, rows });
      continue;
    }

    const listMatch = line.match(/^(\s*)([-*+]|\d+\.)\s+(.*)$/);
    if (listMatch) {
      const items = [];
      const start = /^\d/.test(listMatch[2]) ? Number.parseInt(listMatch[2], 10) : null;
      while (i < lines.length) {
        const m = lines[i].match(/^(\s*)([-*+]|\d+\.)\s+(.*)$/);
        if (!m) {
          if (!items.length || startsNewBlock(lines[i])) break;
          items[items.length - 1].text += `\n${lines[i++].trim()}`;
          continue;
        }
        const task = m[3].match(/^\[([ xX])\]\s+(.*)$/);
        items.push({
          depth: Math.floor(m[1].length / 2),
          ordered: /\d/.test(m[2]),
          text: task ? task[2] : m[3],
          checked: task ? task[1].toLowerCase() === 'x' : null,
        });
        i++;
      }
      blocks.push({ type: 'list', items, start });
      continue;
    }

    const para = [line];
    i++;
    while (
      i < lines.length &&
      !/^\s*$/.test(lines[i]) &&
      !/^(#{1,6})\s/.test(lines[i]) &&
      !/^```/.test(lines[i]) &&
      !/^>\s?/.test(lines[i]) &&
      !/^(\s*)([-*+]|\d+\.)\s+/.test(lines[i]) &&
      !/^(-{3,}|\*{3,}|_{3,})\s*$/.test(lines[i]) &&
      !/^\s*\$\$/.test(lines[i]) &&
      !SETEXT_UNDERLINE.test(lines[i])
    ) {
      para.push(lines[i++]);
    }
    const underline = i < lines.length ? lines[i].match(SETEXT_UNDERLINE) : null;
    if (underline) {
      blocks.push({ type: 'heading', level: underline[1][0] === '=' ? 1 : 2, text: para.join('\n') });
      i++;
      continue;
    }
    blocks.push({ type: 'paragraph', text: para.join('\n') });
  }
  return blocks;
}

function renderList(items, resolveMention, rawHtml = true, start = null) {
  let html = '';
  const stack = [];
  let prevDepth = null;
  const base = items.length ? items[0].depth : 0;
  for (const raw of items) {
    const item = { ...raw, depth: Math.max(0, raw.depth - base) };
    const tag = item.ordered ? 'ol' : 'ul';
    if (prevDepth === null) {
      html += tag === 'ol' && start != null && start !== 1 ? `<ol start="${start}">` : `<${tag}>`;
      stack.push(tag);
    } else if (item.depth > prevDepth) {
      for (let d = prevDepth; d < item.depth; d++) {
        html += `<${tag}>`;
        stack.push(tag);
      }
    } else {
      html += '</li>';
      for (let d = item.depth; d < prevDepth; d++) html += `</${stack.pop()}></li>`;
    }
    const check = item.checked == null ? ''
      : `<input type="checkbox" disabled${item.checked ? ' checked' : ''}> `;
    html += `<li>${check}${renderInline(item.text, resolveMention, rawHtml)}`;
    prevDepth = item.depth;
  }
  html += '</li>';
  while (stack.length > 1) html += `</${stack.pop()}></li>`;
  html += `</${stack.pop()}>`;
  return html;
}

export function renderMarkdown(markdown, { resolveMention = null, rawHtml = true } = {}) {
  const blocks = parseBlocks(markdown);
  let html = '';
  for (const b of blocks) {
    switch (b.type) {
      case 'heading':
        html += `<h${b.level}>${renderInline(b.text, resolveMention, rawHtml)}</h${b.level}>\n`;
        break;
      case 'paragraph':
        html += `<p>${renderInline(b.text, resolveMention, rawHtml)}</p>\n`;
        break;
      case 'math':
        html += `<div class="language-math">${escapeHtml(b.text)}</div>\n`;
        break;
      case 'code':
        html += `<pre><code${b.lang ? ` class="language-${escapeHtml(b.lang)}"` : ''}>${escapeHtml(b.text)}</code></pre>\n`;
        break;
      case 'mermaid':
        html += `<pre class="mermaid">${escapeHtml(b.text)}</pre>\n`;
        break;
      case 'html':
        html += rawHtml ? b.text + '\n' : `<p>${escapeHtml(b.text)}</p>\n`;
        break;
      case 'quote':
        html += `<blockquote>${renderMarkdown(b.text, { resolveMention, rawHtml })}</blockquote>\n`;
        break;
      case 'hr':
        html += '<hr>\n';
        break;
      case 'list':
        html += renderList(b.items, resolveMention, rawHtml, b.start) + '\n';
        break;
      case 'table': {
        const cells = (row, tag) => row.map((c) => `<${tag}>${renderInline(c, resolveMention, rawHtml)}</${tag}>`).join('');
        html += `<table><thead><tr>${cells(b.header, 'th')}</tr></thead><tbody>`;
        for (const r of b.rows) html += `<tr>${cells(r, 'td')}</tr>`;
        html += '</tbody></table>\n';
        break;
      }
    }
  }
  return html;
}

export function isHtmlDocument(text) {
  return typeof text === 'string' && /^\s*(?:<!doctype\s+html|<html[\s>])/i.test(text);
}

export const PAGE_WORDS_MAX = 4000;
const UNSEEN = new Set(['script', 'style', 'template', 'noscript', 'svg', 'title']);
const BREAKS = new Set(['address', 'article', 'aside', 'blockquote', 'br', 'dd', 'details', 'div', 'dl', 'dt', 'figcaption', 'figure', 'footer', 'form', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'header', 'hr', 'li', 'main', 'nav', 'ol', 'p', 'pre', 'section', 'summary', 'table', 'tr', 'ul']);
const GAPS = new Set(['td', 'th', 'button']);
const READ_AS = { nbsp: ' ', ensp: ' ', emsp: ' ', thinsp: ' ', lt: '&#60;', gt: '&#62;', quot: '"', apos: "'" };
const readable = (text) => decodeEntities(text.replace(/&(nbsp|ensp|emsp|thinsp|lt|gt|quot|apos);/gi, (m, name) => READ_AS[name.toLowerCase()]));
const oneLine = (text) => readable(text).replace(/\s+/g, ' ').trim();

function readTag(text, open) {
  let last = '';
  let alt = null;
  for (let i = open + 1; i < text.length; i++) {
    const c = text[i];
    if (c === '>') return { close: i, alt };
    if ((c === '"' || c === "'") && last === '=') {
      const end = text.indexOf(c, i + 1);
      if (end < 0) return null;
      if (alt == null && /[\s"'/]alt\s*=\s*$/i.test(text.slice(Math.max(open, i - 24), i))) alt = text.slice(i + 1, end);
      i = end;
    }
    if (!/\s/.test(c)) last = c;
  }
  return null;
}

function cutWords(words) {
  const space = Math.max(words.lastIndexOf(' ', PAGE_WORDS_MAX), words.lastIndexOf('\n', PAGE_WORDS_MAX));
  const cut = words.slice(0, space > PAGE_WORDS_MAX - 200 ? space : PAGE_WORDS_MAX);
  return /[\uD800-\uDBFF]$/.test(cut) ? cut.slice(0, -1) : cut.trimEnd();
}

export function pageWords(html) {
  const text = String(html ?? '');
  const low = text.replace(/\u0130/g, 'I').toLowerCase();
  const lines = [''];
  const add = (piece) => { lines[lines.length - 1] += piece; };
  let title = null;
  let at = 0;
  while (at < text.length) {
    const open = text.indexOf('<', at);
    if (open < 0) { add(text.slice(at)); break; }
    add(text.slice(at, open));
    if (/[!?]/.test(text[open + 1] ?? '') || /^<\/[^a-z]/i.test(text.slice(open, open + 3))) {
      const mark = text.startsWith('<!--', open) ? '-->' : '>';
      const end = text.indexOf(mark, open + 2);
      if (end < 0) break;
      at = end + mark.length;
      continue;
    }
    const [, ending, name] = /^<(\/?)([a-z][a-z0-9]*)/.exec(low.slice(open, open + 40)) ?? [];
    if (!name) { add('<'); at = open + 1; continue; }
    const tag = readTag(text, open);
    if (!tag) break;
    at = tag.close + 1;
    if (!ending && UNSEEN.has(name)) {
      const end = low.indexOf(`</${name}`, at);
      const past = end < 0 ? -1 : text.indexOf('>', end);
      if (past < 0) break;
      if (name === 'title') title ??= oneLine(text.slice(at, end)) || null;
      at = past + 1;
      continue;
    }
    if (BREAKS.has(name)) lines.push('');
    else if (GAPS.has(name)) add(' ');
    else if (name === 'img' && tag.alt) lines.push(`[${tag.alt}]`, '');
  }
  const words = lines.map(oneLine).filter(Boolean).join('\n');
  return words.length <= PAGE_WORDS_MAX ? { title, words } : { title, words: cutWords(words), more: true };
}

export function renderDocumentPage({ title, subtitle = '', markdown, resolveMention = null, origin = null }) {
  const body = renderMarkdown(markdown, { resolveMention });
  const diagrams = body.includes('class="mermaid"');
  const maths = body.includes('class="language-math"');
  const highlighting = body.includes('<pre><code');
  const served = origin !== null;
  const asset = (path) => `${origin ?? ''}${path}`;
  return `<!doctype html>
<html>
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(title)}</title>
<link rel="icon" type="image/svg+xml" href="${FAVICON}">
<style>${CHIP_CSS}</style>
<style>
:root { --fg: #1a1d23; --muted: #6b7280; --line: #e5e7eb; --accent: #4f46e5; --bg: #ffffff; --soft: #f6f7f9; --code-bg: #ffffff; }
@media (prefers-color-scheme: dark) {
  :root { --fg: #e5e7eb; --muted: #9ca3af; --line: #30343c; --accent: #818cf8; --bg: #111318; --soft: #1a1d23; --code-bg: #0d1117; }
}
:root {
  --tblr-body-color: var(--fg); --tblr-secondary: var(--muted); --tblr-border-color: var(--line);
  --tblr-primary: var(--accent); --tblr-danger: #e5484d; --tblr-bg-surface: var(--bg);
  --tblr-bg-surface-secondary: var(--soft);
  --tblr-font-monospace: ui-monospace, "SF Mono", Menlo, monospace;
  --fs-meta: 11px; --fs-secondary: 12px; --fs-grid: 13px; --fs-body: 14px; --fs-doc: 16px; --fs-h2: 18px; --fs-h1: 20px; --fs-title: 24px;
}
* { box-sizing: border-box; }
body { margin: 0 auto; max-width: 760px; padding: 48px 24px; background: var(--bg); color: var(--fg);
  font: 16px/1.65 -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; }
h1, h2, h3, h4 { line-height: 1.25; margin: 1.4em 0 0.5em; }
h1:first-child { margin-top: 0; }
.doc-meta { color: var(--muted); font-size: 13px; margin-bottom: 2em; border-bottom: 1px solid var(--line); padding-bottom: 1em; }
a { color: var(--accent); }
.md-icon { display: inline-flex; width: 1em; height: 1em; vertical-align: -.15em; margin-right: .15em; }
.md-icon svg { width: 1em; height: 1em; }
code { background: var(--soft); border-radius: 4px; padding: 1px 5px; font-size: 0.9em; font-family: ui-monospace, "SF Mono", Menlo, monospace; }
/* A code block sits on the ground its palette was drawn for — white for
   github, #0d1117 for github-dark — because a token colour answers to the
   surface under it, not to the theme around it (Issue #81). On --soft's grey
   the github keyword red measured 4.27:1, under AA by a hair. The border is
   what makes the block a block when the slab matches the page. */
pre { background: var(--code-bg); border: 1px solid var(--line); border-radius: 8px; padding: 14px; overflow-x: auto; position: relative; }
pre code { background: none; padding: 0; }
/* hljs contributes token colours only; the block chrome (background, border,
   padding, copy button) stays the page's own. */
pre code.hljs { background: none; padding: 0; }
/* Code is there to be taken, so the button is always on the block rather than
   waiting for a hover that a touch screen never sends. */
.code-copy { position: absolute; top: 8px; right: 8px; border: 1px solid var(--line); border-radius: 6px;
  background: var(--bg); color: var(--muted); font: 11px/1 ui-monospace, "SF Mono", Menlo, monospace;
  padding: 5px 7px; cursor: pointer; opacity: .6; }
.code-copy:hover { opacity: 1; color: var(--fg); }
blockquote { border-left: 3px solid var(--line); margin: 1em 0; padding: 2px 0 2px 16px; color: var(--muted); }
table { border-collapse: collapse; width: 100%; margin: 1em 0; }
th, td { border: 1px solid var(--line); padding: 6px 10px; text-align: left; }
th { background: var(--soft); }
hr { border: none; border-top: 1px solid var(--line); margin: 2em 0; }
img { display: block; margin: 8px auto; max-width: 60%; }
iframe.wv-file { display: block; margin: 8px auto; width: 60%; max-width: 60%; aspect-ratio: 4 / 3;
  border: 1px solid var(--line); border-radius: 6px; background: var(--bg); }
pre.mermaid { background: var(--bg); border: 1px dashed var(--line); text-align: center; }
div.language-math { margin: 1em 0; overflow-x: auto; }
span.language-math, div.language-math { font-family: ui-monospace, "SF Mono", Menlo, monospace; }
.wv-export-note { margin: 2.5em 0 0; padding-top: 1em; border-top: 1px solid var(--line); color: var(--muted); font-size: 13px; }
@media print { .pagebreak { page-break-after: always; break-after: page; } .code-copy { display: none; } }
</style>
</head>
<body>
<div class="doc-meta">${escapeHtml(subtitle)}</div>
<div class="wv-prose">
${body}
</div>
${!served && (diagrams || maths || highlighting) ? EXPORT_NOTE : ''}
<script>
for (const pre of document.querySelectorAll('pre:not(.mermaid)')) {
  const btn = document.createElement('button');
  btn.className = 'code-copy';
  btn.type = 'button';
  btn.textContent = 'Copy';
  btn.onclick = async () => {
    const code = pre.querySelector('code') ?? pre;
    try { await navigator.clipboard.writeText(code.textContent); btn.textContent = 'Copied'; }
    catch { btn.textContent = 'Press ⌘C'; getSelection().selectAllChildren(code); }
    setTimeout(() => { btn.textContent = 'Copy'; }, 1400);
  };
  pre.append(btn);
}
document.addEventListener('click', (ev) => {
  const caret = ev.target.closest('.mention-caret');
  if (!caret) return;
  ev.preventDefault();
  const open = caret.closest('.k-rel').classList.toggle('open');
  caret.setAttribute('aria-expanded', String(open));
});
</script>
${maths && served ? `<link rel="stylesheet" href="${asset('/vendor/vditor/dist/js/katex/katex.min.css')}">
<script src="${asset('/vendor/vditor/dist/js/katex/katex.min.js')}"></script>
<script src="${asset('/vendor/vditor/dist/js/katex/mhchem.min.js')}"></script>
<script>
if (window.katex) for (const node of document.querySelectorAll('.language-math')) {
  try {
    node.innerHTML = katex.renderToString(node.textContent, { displayMode: node.tagName === 'DIV', throwOnError: false });
  } catch (e) { node.style.whiteSpace = 'pre-wrap'; }
}
</script>` : ''}
${diagrams && served ? `<script src="${asset('/vendor/mermaid.min.js')}" onerror="document.querySelectorAll('pre.mermaid').forEach(p=>p.style.textAlign='left')"></script>
<script>if (window.mermaid) mermaid.initialize({ startOnLoad: true, theme: matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'default' });</script>` : ''}
${
  highlighting && served ? `<link rel="stylesheet" href="${asset('/vendor/vditor/dist/js/highlight.js/styles/github.min.css')}" media="(prefers-color-scheme: light)">
<link rel="stylesheet" href="${asset('/vendor/vditor/dist/js/highlight.js/styles/github-dark.min.css')}" media="(prefers-color-scheme: dark)">
<script src="${asset('/vendor/vditor/dist/js/highlight.js/highlight.min.js')}"></script>
<script src="${asset('/editor-lib.js')}"></script>
<script>
const OWNED = /language-(mermaid|mmd|math|graphviz|plantuml|echarts|mindmap|abc|flowchart)\\b/;
if (window.hljs) for (const code of document.querySelectorAll('pre > code')) {
  if (OWNED.test(code.className)) continue;
  if (/language-\\S/.test(code.className)) { hljs.highlightElement(code); continue; }
  const text = code.textContent || '';
  const lang = window.WeaveEditorLib && WeaveEditorLib.detectCodeLanguage(text);
  if (!lang) continue;
  try {
    code.innerHTML = hljs.highlight(text, { language: lang, ignoreIllegals: true }).value;
    code.className = 'hljs language-' + lang;
  } catch (e) { /* the language is not in the vendored bundle */ }
}
</script>` : ''}
</body>
</html>`;
}
