'use strict';
const SLASH_GROUPS = [
  ['all', 'ALL COMMANDS'],
  ['reference', 'REFERENCE'],
  ['format', 'FORMAT · APPLIES TO SELECTION'],
];

const refMarker = (kind) => `⁣ref:${kind}⁣`;
const DEFERRED_INSERTS = {
  '⁣raw-html⁣': '<div>html</div>',
  '⁣table⁣': { md: '| Column | Column |\n| --- | --- |\n| Cell | Cell |', select: 'Column' },
  '⁣code⁣': { md: '```\ncode\n```', select: 'code' },
  '⁣divider⁣': { md: '\n***\n\n', caretAfter: true },
};
const REF_MARKER_RE = /⁣ref:(entity|table|space)⁣/;
const holdsCommandMarker = (v) => REF_MARKER_RE.test(v)
  || globalThis.WeaveEditorLib.BLOCK_MARKER_RE.test(v)
  || Object.keys(DEFERRED_INSERTS).some((m) => v.includes(m));
const blockMarker = (kind) => globalThis.WeaveEditorLib.blockMarker(kind);

const SELECTION_MEMORY_MS = 15000;
let lastSelection = { text: '', at: 0 };
function rememberSelection() {
  const sel = document.getSelection();
  const text = sel && !sel.isCollapsed ? String(sel).replace(/\s+/g, ' ').trim() : '';
  if (text) lastSelection = { text, at: Date.now() };
}
function selectionForFormat() {
  const fresh = lastSelection.text && Date.now() - lastSelection.at < SELECTION_MEMORY_MS;
  return fresh ? lastSelection.text : '';
}

function slashItems() {
  const wrap = (before, after = before) => {
    const picked = selectionForFormat();
    return `${before}${picked || 'text'}${after}`;
  };
  const headings = [1, 2, 3, 4, 5, 6].map((n) => ({
    label: `Heading ${n}`, icon: 'H', group: 'all', hidden: true,
    hint: `${'#'.repeat(n)} `, aliases: [`h${n}`, `heading${n}`],
    insert: blockMarker(`h${n}`),
  }));
  return [
    { label: 'Text', icon: '¶', flat: 'pilcrow', group: 'all', hint: '—', aliases: ['paragraph', 'plain'], insert: blockMarker('text') },
    { label: 'Heading 1–6', icon: 'H', group: 'all', hint: '#…######', aliases: ['title'], insert: blockMarker('h1') },
    ...headings,
    { label: 'Bulleted list', icon: '•', flat: 'list', group: 'all', hint: '-', aliases: ['ul', 'unordered'], insert: blockMarker('bullet') },
    { label: 'Numbered list', icon: '1.', flat: 'list-ordered', group: 'all', hint: '1.', aliases: ['ol', 'ordered'], insert: blockMarker('number') },
    { label: 'Task list', icon: '☑', flat: 'square-check', group: 'all', hint: '- [ ]', aliases: ['todo', 'checkbox'], insert: blockMarker('task') },
    { label: 'Quote', icon: '❝', flat: 'quote', group: 'all', hint: '>', aliases: ['blockquote'], insert: blockMarker('quote') },
    { label: 'Code block', icon: '#', flat: 'code', group: 'all', hint: '```', aliases: ['fence', 'pre'], insert: '⁣code⁣' },
    { label: 'Mermaid diagram', icon: '◈', flat: 'workflow', group: 'all', hint: '```mermaid', aliases: ['chart', 'graph', 'flow'], insert: '```mermaid\ngraph TD\n  A --> B\n```' },
    { label: 'Table', icon: '▦', flat: 'table', group: 'all', hint: '| a | b |', aliases: ['grid'], insert: '⁣table⁣' },
    { label: 'Divider', icon: '—', flat: 'minus', group: 'all', hint: '***', aliases: ['hr', 'rule', 'separator'], insert: '⁣divider⁣' },
    { label: 'Line break', icon: '↵', flat: 'corner-down-left', group: 'all', hint: '\\ + ⏎', aliases: ['br', 'newline', 'return'], insert: '\\\n' },
    { label: 'Image', icon: '▤', flat: 'image', group: 'all', hint: '![](…)', aliases: ['picture', 'photo'], insert: '![alt](url)' },
    { label: 'Raw HTML', icon: '</>', flat: 'braces', group: 'all', hint: '<div>', aliases: ['embed', 'html'], insert: '⁣raw-html⁣' },

    { label: 'Entity', icon: '#', flat: 'hash', group: 'reference', hint: '[[Task#12]]', aliases: ['record', 'row', 'link entity', 'mention'], insert: refMarker('entity') },
    { label: 'Table', icon: '▦', flat: 'table', group: 'reference', hint: '[[table:…]]', aliases: ['database', 'link table'], insert: refMarker('table') },
    { label: 'Space / workspace', icon: '◇', flat: 'folder', group: 'reference', hint: '[[space:…]]', aliases: ['link space'], insert: refMarker('space') },

    { label: 'Bold', icon: 'B', group: 'format', hint: '**…**', aliases: ['strong'], insert: wrap('**') },
    { label: 'Italic', icon: 'I', group: 'format', hint: '*…*', aliases: ['emphasis', 'em'], insert: wrap('*') },
    { label: 'Strikethrough', icon: 'S', group: 'format', hint: '~~…~~', aliases: ['strike', 'delete'], insert: wrap('~~') },
    { label: 'Inline code', icon: '`', group: 'format', hint: '`…`', aliases: ['monospace'], insert: wrap('`') },
    { label: 'Link', icon: '⛓', flat: 'link', group: 'format', hint: '[…](…)', aliases: ['url', 'href'], insert: `[${selectionForFormat() || 'text'}](url)` },
  ];
}

function entityReference(hit) {
  return `[[${hit.db}#${hit.publicId}|${hit.name}]]`;
}

function referenceFor(kind, hit) {
  if (hit.kind === 'entity') return entityReference(hit);
  if (hit.kind === 'table') return `[[table:${hit.name}]]`;
  if (hit.kind === 'space') return `[[space:${hit.name}]]`;
  return `[[workspace|${hit.name}]]`;
}

function slashScore(item, q) {
  if (!q) return 0;
  const label = item.label.toLowerCase();
  if (label.startsWith(q)) return 100;
  if ((item.aliases ?? []).some((a) => a.toLowerCase().startsWith(q))) return 90;
  if (label.split(/[^a-z0-9]+/).some((w) => w.startsWith(q))) return 70;
  if (label.includes(q)) return 50;
  if ((item.aliases ?? []).some((a) => a.toLowerCase().includes(q))) return 40;
  return 0;
}

const SLASH_PROMOTED = 4;

function slashRows(query) {
  const q = String(query ?? '').trim().toLowerCase();
  const items = slashItems();
  const ranked = q
    ? items
      .map((item, i) => ({ item, i, score: slashScore(item, q) }))
      .filter((r) => r.score >= 70)
      .sort((a, b) => (b.score - a.score) || (a.i - b.i))
      .slice(0, SLASH_PROMOTED)
    : [];
  const promoted = new Set(ranked.map((r) => r.item));
  const rows = ranked.map((r, n) => ({ item: r.item, group: n === 0 ? 'INSERT' : null }));
  for (const [key, title] of SLASH_GROUPS) {
    let first = true;
    for (const item of items) {
      if (item.group !== key || item.hidden || promoted.has(item)) continue;
      rows.push({ item, group: first ? title : null });
      first = false;
    }
  }
  return rows;
}

const ENTITY_HINT_MIN = 2;
const entityHintCache = new Map();
let entityHintFailing = false;

async function entityHint(query) {
  const q = String(query ?? '').trim();
  if (q.length < ENTITY_HINT_MIN) return [];
  let hits = entityHintCache.get(q);
  if (!hits) {
    try {
      hits = (await api('GET', weavePalette.searchPath(q)))
        .filter((h) => h.kind === 'entity');
      entityHintFailing = false;
    } catch (err) {
      if (!entityHintFailing) toast(`Couldn't search: ${err.message}`, true);
      entityHintFailing = true;
      return [];
    }
    entityHintCache.set(q, hits);
  }
  return hits.map((hit) => ({
    value: entityReference(hit),
    html: '<span class="slash-item"><span class="slash-icon">#</span>'
      + `<b>${escapeHtmlText(hit.name || `#${hit.publicId}`)}</b>`
      + `<code class="slash-syntax">${escapeHtmlText(hit.db)} #${hit.publicId}</code></span>`,
  }));
}

function slashHint(query) {
  return slashRows(query).map(({ item, group }) => ({
    value: item.insert,
    html: (group ? `<span class="slash-group">${escapeHtmlText(group)}</span>` : '')
      + `<span class="slash-item"><span class="slash-icon">${slashGlyph(item)}</span>`
      + `<b>${escapeHtmlText(item.label)}</b>`
      + `<code class="slash-syntax">${escapeHtmlText(item.hint)}</code></span>`,
  }));
}

function slashGlyph(item) {
  const name = item.flat && window.weaveIconRegistry?.resolve(`lucide:${item.flat}`);
  return name ? window.LUCIDE_MOVING[name] : escapeHtmlText(item.icon);
}

function escapeHtmlText(text) {
  return String(text ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
}

function dedupeVditorSprites() {
  const sprites = [...document.querySelectorAll('body > svg')].filter((v) => v.querySelector('symbol'));
  for (const extra of sprites.slice(1)) extra.remove();
}

function tableCellOf(node) {
  for (let n = node instanceof Element ? node : node?.parentElement; n; n = n.parentElement) {
    if (n.tagName === 'TD' || n.tagName === 'TH') return n;
  }
  return null;
}
function rowIsEmpty(cell) {
  return [...cell.parentElement.children].every((c) => !c.textContent.trim());
}
function replayChord(host, key, shift = false) {
  const mac = /Mac|iPhone/.test(navigator.platform);
  const ir = host.querySelector('.vditor-ir .vditor-reset') ?? host;
  ir.dispatchEvent(new KeyboardEvent('keydown', { key, metaKey: mac, ctrlKey: !mac, shiftKey: shift, bubbles: true, cancelable: true }));
}
const HINT_MIN_PX = 160;
function hintFloor(hint) {
  const head = document.querySelector(hint.closest('#dock') ? '#dock .view-header' : '#main > .view-header');
  return head ? head.getBoundingClientRect().bottom + 4 : 8;
}
const ENTER_HOLD_MS = 1000;
const ENTER_DRIFT_PX = 120;
function editorScroller(node) {
  for (let n = node?.parentElement; n; n = n.parentElement) {
    const overflow = getComputedStyle(n).overflowY;
    if ((overflow === 'auto' || overflow === 'scroll') && n.scrollHeight - n.clientHeight > 1) return n;
  }
  return document.scrollingElement;
}
const scrollTopOf = (s) => (s === document.scrollingElement ? scrollY : s.scrollTop);
const putScrollTop = (s, top) => (s === document.scrollingElement
  ? scrollTo({ top, behavior: 'instant' })
  : s.scrollTo({ top, behavior: 'instant' }));
function caretOffsetIn(scroller) {
  const sel = getSelection();
  if (!sel?.rangeCount) return null;
  const r = sel.getRangeAt(0).getBoundingClientRect();
  if (!r.width && !r.height && !r.top) return null;
  const base = scroller === document.scrollingElement ? 0 : scroller.getBoundingClientRect().top;
  return r.top - base + scrollTopOf(scroller);
}
function keepPlaceThroughEnter(host) {
  const scroller = editorScroller(host);
  if (!scroller) return;
  const from = scrollTopOf(scroller);
  const caret = caretOffsetIn(scroller);
  const viewport = scroller.clientHeight || innerHeight;
  const held = caret === null || (caret >= from && caret <= from + viewport);
  const pressedAt = performance.now();
  const pin = () => {
    if (performance.now() - pressedAt > ENTER_HOLD_MS || readerActedAt > pressedAt) return;
    if (held && Math.abs(scrollTopOf(scroller) - from) > ENTER_DRIFT_PX) putScrollTop(scroller, from);
    requestAnimationFrame(pin);
  };
  requestAnimationFrame(pin);
}
const HINT_GRACE_MS = 1000;
let readerActedAt = -Infinity;
for (const type of ['keydown', 'pointerdown', 'wheel', 'touchstart']) {
  addEventListener(type, () => { readerActedAt = performance.now(); }, { capture: true, passive: true });
}
function readerClosedHint(openedAt) {
  if (openedAt === undefined) return true;
  return readerActedAt > openedAt || performance.now() - openedAt >= HINT_GRACE_MS;
}
function attachHintClamp(host) {
  const put = (el, prop, v) => { if (el.style[prop] !== v) el.style[prop] = v; };
  const clamp = (hint) => {
    const floor = hintFloor(hint);
    const r = hint.getBoundingClientRect();
    const over = floor - r.top;
    if (over <= 0) return;
    put(hint, 'maxHeight', `${Math.max(HINT_MIN_PX, r.bottom - floor)}px`);
    put(hint, 'top', `${parseFloat(hint.style.top || '0') + over}px`);
  };
  const openedAt = new WeakMap();
  new MutationObserver((muts) => {
    for (const m of muts) {
      const hint = m.target.classList?.contains('vditor-hint') ? m.target : null;
      if (!hint) continue;
      if (hint.style.display === 'none') {
        if (!readerClosedHint(openedAt.get(hint))) { hint.style.display = 'block'; clamp(hint); continue; }
        openedAt.delete(hint);
        if (hint.style.maxHeight) hint.style.removeProperty('max-height');
        continue;
      }
      if (!openedAt.has(hint)) openedAt.set(hint, performance.now());
      clamp(hint);
    }
  }).observe(host, { subtree: true, attributes: true, attributeFilter: ['style'] });
  host.addEventListener('wheel', (e) => {
    const hint = e.target.closest?.('.vditor-hint');
    if (!hint || hint.style.display === 'none') return;
    const room = e.deltaY > 0 ? hint.scrollHeight - hint.clientHeight - hint.scrollTop : hint.scrollTop;
    if (room <= 0) e.preventDefault();
  }, { passive: false });
}

function attachTableKeys(host) {
  host.addEventListener('keydown', (e) => {
    if (e.metaKey || e.ctrlKey || e.isComposing) return;
    const cell = tableCellOf(document.getSelection()?.anchorNode);
    if (!cell || !host.contains(cell)) return;
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault(); e.stopImmediatePropagation();
      replayChord(host, '=');
    } else if (e.key === 'Enter' && e.shiftKey) {
      if (!rowIsEmpty(cell)) return;
      e.preventDefault(); e.stopImmediatePropagation();
      replayChord(host, '-');
    } else if (e.key === 'Tab' && !e.shiftKey) {
      const table = cell.closest('table');
      const cells = table.querySelectorAll('td, th');
      const lastCell = cells[cells.length - 1];
      if (cell !== lastCell) return;
      replayChord(host, '=');
    }
  }, { capture: true });
}

function editorHintOpen(host) {
  const hint = [...host.querySelectorAll('.vditor-hint')].find((h) => !h.closest('.vditor-toolbar'));
  return !!hint && hint.style.display !== 'none' && !!hint.querySelector('button') ? hint : null;
}

function attachCodeFenceReturn(host) {
  let chose = false;
  host.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { chose = !!editorHintOpen(host); return; }
    if (e.key !== 'Enter') { chose = false; return; }
    const picked = chose;
    chose = false;
    if (picked || e.shiftKey || e.metaKey || e.ctrlKey || e.altKey || e.isComposing) return;
    const hint = editorHintOpen(host);
    const node = document.getSelection()?.anchorNode;
    const at = node instanceof Element ? node : node?.parentElement;
    const block = at?.closest('[data-type="code-block"]');
    if (!hint || !block || !host.contains(block)) return;
    const info = block.querySelector('[data-type="code-block-info"]');
    if ((info?.textContent ?? '').replace(/\u200b/g, '').trim()) return;
    e.preventDefault();
    e.stopImmediatePropagation();
    hint.style.display = 'none';
  }, { capture: true });
}

function attachTabKeys(host) {
  let escaped = false;
  host.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') { escaped = true; return; }
    if (e.key !== 'Tab') { escaped = false; return; }
    if (e.metaKey || e.ctrlKey || e.altKey || e.isComposing) return;
    if (escaped) { escaped = false; e.stopImmediatePropagation(); return; }
    if (editorHintOpen(host)) return;
    const node = document.getSelection()?.anchorNode;
    const at = node instanceof Element ? node : node?.parentElement;
    const root = host.querySelector('.vditor-ir .vditor-reset');
    if (!at || !root?.contains(at) || at.closest('td, th, pre') !== root) return;
    const li = at.closest('li');
    if (!li || !root.contains(li)) return;
    if (!pressListButton(host, e.shiftKey ? 'outdent' : 'indent')) return;
    e.preventDefault();
    e.stopImmediatePropagation();
  }, { capture: true });
  host.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter' || e.shiftKey || e.metaKey || e.ctrlKey || e.altKey || e.isComposing) return;
    if (editorHintOpen(host)) return;
    const sel = document.getSelection();
    if (!sel?.rangeCount || !sel.isCollapsed) return;
    const node = sel.anchorNode;
    const at = node instanceof Element ? node : node?.parentElement;
    const root = host.querySelector('.vditor-ir .vditor-reset');
    if (!at || !root?.contains(at) || at.closest('td, th, pre') !== root) return;
    const li = at.closest('li');
    if (!li || !root.contains(li) || li.querySelector('ul, ol')) return;
    if ((li.textContent ?? '').replace(/\u200b/g, '').trim() !== '') return;
    if (li.parentElement?.parentElement?.tagName !== 'LI') return;
    if (!pressListButton(host, 'outdent')) return;
    e.preventDefault();
    e.stopImmediatePropagation();
  }, { capture: true });
}

function pressListButton(host, type) {
  const button = host.querySelector(`.vditor-toolbar [data-type="${type}"]`);
  if (!button) return false;
  button.classList.remove('vditor-menu--disabled');
  button.dispatchEvent(new Event(navigator.userAgent.includes('iPhone') ? 'touchstart' : 'click', { bubbles: true, cancelable: true }));
  return true;
}

const LIST_MARKER = /^(?:([-*+])(?: \[([ xX])\])?|(\d{1,9})([.)]))$/;
const TASK_BOX = /^\[([ xX])\]$/;
const BARE_BOX = /^\[ ?\]$/;
const MODIFIER_KEYS = new Set(['Meta', 'Control', 'Shift', 'Alt']);
const literalMarker = (typed) => typed.replace(/^([-*+])/, '\\$1').replace(/^(\d{1,9})([.)])/, '$1\\$2');

function attachListMarkers(host) {
  let undo = null;
  const rootOf = () => host.querySelector('.vditor-ir .vditor-reset');
  const textOf = (node) => (node.textContent ?? '').replace(/\u200b/g, '');
  const caretAtEnd = (block, range) => {
    const before = document.createRange();
    before.setStart(block, 0);
    before.setEnd(range.endContainer, range.endOffset);
    return before.toString().replace(/\u200b/g, '') === textOf(block);
  };
  const putCaret = (node, offset) => {
    const r = document.createRange();
    r.setStart(node, offset);
    r.collapse(true);
    const sel = getSelection();
    sel.removeAllRanges();
    sel.addRange(r);
  };
  const fireInput = (root) => root.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText', data: ' ' }));
  const itemEl = (marker, box) => box === undefined
    ? el('li', { dataset: { marker } })
    : el('li', { dataset: { marker }, class: 'vditor-task' }, el('input', { checked: box.trim() ? '' : null, type: 'checkbox' }), ' ');
  host.addEventListener('beforeinput', (e) => {
    if (e.inputType !== 'insertText' || e.data !== ' ' || e.isComposing) return;
    const root = rootOf();
    const range = getSelection()?.rangeCount ? getSelection().getRangeAt(0) : null;
    if (!root || !range || range.toString() !== '' || !root.contains(range.endContainer)) return;
    const at = range.endContainer.nodeType === 3 ? range.endContainer.parentElement : range.endContainer;
    const block = at.closest('p, li');
    if (!block || !caretAtEnd(block, range)) return;
    const text = textOf(block);
    let li, typed = text;
    if (block.tagName === 'P' && block.parentElement === root && (LIST_MARKER.test(text) || BARE_BOX.test(text))) {
      const [, bullet, box, num, delim] = BARE_BOX.test(text) ? [text, '-', ' '] : text.match(LIST_MARKER);
      const marker = bullet ?? `${num}${delim}`;
      const tag = bullet ? 'ul' : 'ol';
      const start = num && Number(num) !== 1 ? String(Number(num)) : null;
      block.after(el(tag, { 'data-tight': 'true', start, dataset: { marker, block: '0' } }, itemEl(marker, box)));
      li = block.nextElementSibling.firstElementChild;
      block.remove();
    } else if (block.tagName === 'LI' && block.parentElement?.tagName === 'UL' && !block.classList.contains('vditor-task')
      && !block.querySelector('ul, ol') && TASK_BOX.test(text)) {
      const marker = block.getAttribute('data-marker') ?? '-';
      typed = `${marker} ${text}`;
      block.after(itemEl(marker, text.match(TASK_BOX)[1]));
      li = block.nextElementSibling;
      block.remove();
    } else return;
    e.preventDefault();
    e.stopImmediatePropagation();
    undo = `${typed} `;
    putCaret(li, li.childNodes.length);
    fireInput(root);
  }, { capture: true });
  host.addEventListener('keydown', (e) => {
    if (MODIFIER_KEYS.has(e.key)) return;
    const armed = undo;
    undo = null;
    const back = e.key === 'Backspace' && !e.metaKey && !e.ctrlKey;
    const undoKey = e.key.toLowerCase() === 'z' && (e.metaKey || e.ctrlKey);
    if (!armed || !(back || undoKey) || e.altKey || e.shiftKey || e.isComposing) return;
    const root = rootOf();
    const range = getSelection()?.rangeCount ? getSelection().getRangeAt(0) : null;
    const li = range?.endContainer && (range.endContainer.nodeType === 3 ? range.endContainer.parentElement : range.endContainer).closest('li');
    const list = li?.parentElement;
    if (!root || !li || range.toString() !== '' || list.parentElement !== root || textOf(li).trim() !== '' || list.children.length !== 1) return;
    e.preventDefault();
    e.stopImmediatePropagation();
    const p = document.createElement('p');
    p.setAttribute('data-block', '0');
    const typed = undoKey ? literalMarker(armed) : armed;
    p.textContent = typed;
    list.replaceWith(p);
    putCaret(p.firstChild, typed.length);
    fireInput(root);
  }, { capture: true });
  host.addEventListener('mousedown', () => { undo = null; }, { capture: true });
}

function attachListMove(host) {
  host.addEventListener('keydown', (e) => {
    if (e.key !== 'ArrowUp' && e.key !== 'ArrowDown') return;
    if (!e.ctrlKey || e.metaKey === e.altKey || e.shiftKey || e.isComposing) return;
    if (editorHintOpen(host)) return;
    const sel = document.getSelection();
    if (!sel?.rangeCount) return;
    const range = sel.getRangeAt(0);
    const node = range.startContainer;
    const at = node instanceof Element ? node : node?.parentElement;
    const root = host.querySelector('.vditor-ir .vditor-reset');
    if (!at || !root?.contains(at) || at.closest('td, th, pre') !== root) return;
    const li = at.closest('li');
    if (!li || !root.contains(li)) return;
    e.preventDefault();
    e.stopImmediatePropagation();
    const other = e.key === 'ArrowUp' ? li.previousElementSibling : li.nextElementSibling;
    if (other?.tagName !== 'LI') return;
    const { startContainer, startOffset, endContainer, endOffset } = range;
    const marker = li.getAttribute('data-marker');
    const otherMarker = other.getAttribute('data-marker');
    if (marker !== null && otherMarker !== null) {
      li.setAttribute('data-marker', otherMarker);
      other.setAttribute('data-marker', marker);
    }
    if (e.key === 'ArrowUp') other.before(li); else other.after(li);
    const r = document.createRange();
    r.setStart(startContainer, startOffset);
    r.setEnd(endContainer, endOffset);
    sel.removeAllRanges();
    sel.addRange(r);
    root.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText', data: ' ' }));
  }, { capture: true });
}

const PASTE_BLOCKS = 'address, article, blockquote, dd, details, div, dl, dt, figure, footer, h1, h2, h3, h4, h5, h6, header, hr, li, ol, p, pre, section, table, ul';

function singleListLine(html) {
  if (!html) return null;
  const body = new DOMParser().parseFromString(html, 'text/html').body;
  const tops = [...body.childNodes].filter((n) => n.nodeType === 1 || (n.nodeType === 3 && n.data.trim()));
  if (tops.length !== 1 || !/^(UL|OL)$/.test(tops[0].tagName ?? '')) return null;
  const items = [...tops[0].childNodes].filter((n) => n.nodeType === 1 || (n.nodeType === 3 && n.data.trim()));
  if (items.length !== 1 || items[0].tagName !== 'LI' || items[0].querySelector(PASTE_BLOCKS)) return null;
  const text = items[0].textContent.replace(/\s+/g, ' ').trim();
  return text || null;
}

function attachInlineListPaste(host) {
  host.addEventListener('paste', (e) => {
    const data = e.clipboardData;
    if (!data || data.files?.length) return;
    const sel = document.getSelection();
    if (!sel?.rangeCount) return;
    const node = sel.getRangeAt(0).startContainer;
    const at = node instanceof Element ? node : node?.parentElement;
    const root = host.querySelector('.vditor-ir .vditor-reset');
    if (!at || !root?.contains(at) || at.closest('td, th, pre') !== root) return;
    const li = at.closest('li');
    if (!li || !root.contains(li)) return;
    const text = singleListLine(data.getData('text/html'));
    if (!text) return;
    e.preventDefault();
    e.stopImmediatePropagation();
    document.execCommand('insertText', false, text);
  }, { capture: true });
}

const WEIGHT_WORDS = { normal: 400, bold: 700, bolder: 700, lighter: 300 };

function weightOf(el) {
  const w = el.style?.fontWeight;
  if (!w) return null;
  return WEIGHT_WORDS[w] ?? (Number(w) || null);
}

function cleanPastedHtml(html) {
  if (!html || !/docs-internal-guid|font-weight/i.test(html)) return null;
  const doc = new DOMParser().parseFromString(html, 'text/html');
  let changed = false;
  for (const b of [...doc.body.querySelectorAll('b, strong')]) {
    const w = weightOf(b);
    if (!b.id?.startsWith('docs-internal-guid') && (w === null || w >= 600)) continue;
    b.replaceWith(...b.childNodes);
    changed = true;
  }
  for (const span of [...doc.body.querySelectorAll('span')]) {
    if ((weightOf(span) ?? 0) < 600 || span.closest('b, strong, h1, h2, h3, h4, h5, h6')) continue;
    const strong = doc.createElement('strong');
    strong.append(...span.childNodes);
    span.append(strong);
    span.style.fontWeight = '';
    changed = true;
  }
  return changed ? doc.body.innerHTML : null;
}

const CLEANED_PASTES = new WeakSet();

function attachPasteCleanup(host) {
  host.addEventListener('paste', (e) => {
    const data = e.clipboardData;
    if (CLEANED_PASTES.has(e) || !data || data.files?.length || !e.target?.isConnected) return;
    const html = cleanPastedHtml(data.getData('text/html'));
    if (html === null) return;
    e.preventDefault();
    e.stopImmediatePropagation();
    const next = new DataTransfer();
    next.setData('text/plain', data.getData('text/plain'));
    next.setData('text/html', html);
    const again = new ClipboardEvent('paste', { clipboardData: next, bubbles: true, cancelable: true });
    CLEANED_PASTES.add(again);
    e.target.dispatchEvent(again);
  }, { capture: true });
}

const WORD_SEGMENTS = typeof Intl.Segmenter === 'function' ? new Intl.Segmenter(undefined, { granularity: 'word' }) : null;
const DOUBLE_CLICK_SLOP = 4;

function charUnderPointer(host, x, y) {
  const pos = document.caretPositionFromPoint?.(x, y);
  const range = pos ? null : document.caretRangeFromPoint?.(x, y);
  const node = pos ? pos.offsetNode : range?.startContainer;
  const offset = pos ? pos.offset : range?.startOffset;
  if (node?.nodeType !== 3 || !host.contains(node)) return null;
  const parent = node.parentElement;
  if (!parent?.closest('.vditor-ir .vditor-reset .vditor-ir__node') || parent.closest('.vditor-ir__marker')) return null;
  const box = document.createRange();
  for (const i of [offset, offset - 1]) {
    if (i < 0 || i >= node.length) continue;
    box.setStart(node, i);
    box.setEnd(node, i + 1);
    const r = box.getBoundingClientRect();
    if (x >= r.left && x <= r.right && y >= r.top && y <= r.bottom) return { node, i };
  }
  return null;
}

function attachWordDoubleClick(host) {
  if (!WORD_SEGMENTS) return;
  let press = null;
  host.addEventListener('mousedown', (e) => {
    const was = press;
    press = null;
    if (e.button !== 0 || e.shiftKey || e.altKey || e.metaKey || e.ctrlKey) return;
    if (e.detail === 1) {
      const at = charUnderPointer(host, e.clientX, e.clientY);
      if (at) press = { x: e.clientX, y: e.clientY, ...at };
      return;
    }
    if (e.detail !== 2 || !was?.node.isConnected) return;
    if (Math.hypot(e.clientX - was.x, e.clientY - was.y) > DOUBLE_CLICK_SLOP) return;
    const seg = WORD_SEGMENTS.segment(was.node.data).containing(was.i);
    if (!seg?.isWordLike) return;
    e.preventDefault();
    const word = document.createRange();
    word.setStart(was.node, seg.index);
    word.setEnd(was.node, seg.index + seg.segment.length);
    const sel = getSelection();
    sel.removeAllRanges();
    sel.addRange(word);
  }, { capture: true });
}

const tbIcon = (name) => (window.LUCIDE_MOVING?.[name] ?? '').replace(/ data-mi="[^"]*"/g, '');
const WV_TB_ICONS = {
  headings: tbIcon('heading'), bold: tbIcon('bold'), italic: tbIcon('italic'), strike: tbIcon('strikethrough'),
  'inline-code': tbIcon('code'), link: tbIcon('link'),
  list: tbIcon('list'), 'ordered-list': tbIcon('list-ordered'), check: tbIcon('list-checks'),
  outdent: tbIcon('list-indent-decrease'), indent: tbIcon('list-indent-increase'),
  quote: tbIcon('quote'), code: tbIcon('braces'), table: tbIcon('table'), line: tbIcon('minus'),
  undo: tbIcon('undo'), redo: tbIcon('redo'), upload: tbIcon('upload'),
  'wv-insert': tbIcon('plus'), 'wv-done': tbIcon('chevron-down'),
};
const WV_TB_WRITING = {
  'wv-insert': { tip: 'Insert', click: (e, vd) => {
    const r = getSelection()?.rangeCount ? getSelection().getRangeAt(0) : null;
    const before = r ? r.startContainer.textContent.slice(0, r.startOffset) : '';
    document.execCommand('insertText', false, before && !/\s$/.test(before) ? ' /' : '/');
    vd.hint.render(vd);
  } },
  'wv-done': { tip: 'Hide keyboard', click: () => { document.activeElement?.blur(); getSelection()?.removeAllRanges(); } },
};

function guardMathRender() {
  const adapter = window.Vditor?.adapterRender?.mathRenderAdapter;
  const live = globalThis.WeaveEditorLib.liveMathElements;
  if (adapter && adapter.getElements !== live) adapter.getElements = live;
}
function skipCaretOnlyUndo(vditor) {
  const undo = vditor?.undo;
  if (!undo?.addToUndoStack || !undo.addCaret) return;
  const add = undo.addToUndoStack.bind(undo);
  const bare = (html) => String(html ?? '').replace(/<wbr>/g, '').replace(/ vditor-ir__node--expand/g, '')
    .replace(/<span class="doc-ref-raw[^"]*"(?: style="[^"]*")?>([^<]*)<\/span>/g, '$1');
  undo.addToUndoStack = (v) => {
    dropStaleCaret(v);
    const mode = undo[v.currentMode];
    if (mode?.undoStack?.length && bare(undo.addCaret(v, true)) === bare(mode.lastText)) return;
    add(v);
  };
}

function dropStaleCaret(v) {
  const surface = v?.[v.currentMode]?.element;
  const sel = getSelection();
  if (!surface || !sel?.rangeCount || v.element?.contains(document.activeElement)) return;
  if (surface.contains(sel.getRangeAt(0).startContainer)) sel.removeAllRanges();
}

function mountDocEditor(host, { value, placeholder, onInput: hand, onBlur, autoFocus, entityId, readOnly = false }) {
  guardMathRender();
  const t = vditorTheme();
  let handed = null;
  const stored = (v) => globalThis.WeaveEditorLib.normalizeTaskBoxes(v);
  const onInput = (v) => { handed = stored(v); hand(handed); };
  const pull = () => {
    if (handed === null) return;
    let v;
    try { v = editor.getValue(); } catch { return; }
    if (stored(v) !== handed && !holdsCommandMarker(v)) onInput(v);
  };
  host.addEventListener('focusout', () => { pull(); flushDocSaves(); });
  const chips = attachRefChips(host);
  attachCodeAuto(host);
  attachCodeRawToggle(host);
  attachTableKeys(host);
  attachTabKeys(host);
  attachCodeFenceReturn(host);
  attachListMarkers(host);
  attachListMove(host);
  attachPasteCleanup(host);
  attachInlineListPaste(host);
  attachWordDoubleClick(host);
  attachHintClamp(host);
  holdDocFrames(host);
  const editor = new Vditor(host, {
    mode: 'ir',
    cdn: editorBase('vditor'),
    value,
    placeholder,
    lang: 'en_US',
    icon: 'ant',
    theme: t.ui,
    minHeight: 160,
    tab: '\t',
    cache: { enable: false },
    counter: { enable: false },
    toolbar: [
      'headings', 'bold', 'italic', 'strike', 'inline-code', 'link', '|',
      'list', 'ordered-list', 'check', 'outdent', 'indent', '|',
      'quote', 'code', 'table', 'line', '|',
      'undo', 'redo', 'upload', 'wv-insert', 'wv-done',
    ].map((n) => (n === '|' ? n : { name: n, icon: WV_TB_ICONS[n], ...WV_TB_WRITING[n] })),
    toolbarConfig: { hide: false, pin: false },
    upload: {
      multiple: true,
      handler: (files) => uploadDocFiles(files, entityId, () => editor, onInput, host),
    },
    outline: { enable: false, position: 'left' },
    preview: {
      markdown: { sanitize: true },
      hljs: { enable: true, style: t.hljs, lineNumber: false },
      theme: { current: t.content, path: `${editorBase('vditor')}/dist/css/content-theme` },
      math: { engine: 'KaTeX' },
    },
    hint: { emoji: window.weaveIconRegistry?.emojiTable() ?? {}, emojiPath: '/vendor/icons', extend: [{ key: '/', hint: slashHint }, { key: '#', hint: entityHint }] },
    after: () => {
      dedupeVditorSprites();
      editor.vditor?.lute?.SetEmojis?.(window.weaveIconRegistry?.emojiTable() ?? {});
      const md = editor.getValue();
      if (new RegExp(globalThis.WeaveEditorLib.ICON_TOKEN.source).test(md)) editor.setValue(md);
      handed = stored(editor.getValue());
      editor.clearStack();
      skipCaretOnlyUndo(editor.vditor);
      aliasBareRefs(editor, onInput);
      scheduleDecorFor(host);
      host.addEventListener('keyup', rememberSelection);
      host.addEventListener('mouseup', rememberSelection);
      host.addEventListener('keydown', (e) => {
        if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
        requestAnimationFrame(() =>
          scrollTargetIntoView(host.querySelector('.vditor-hint--current'), { block: 'nearest' }));
      });
      host.addEventListener('keydown', (e) => {
        if (e.key !== 'Enter' || e.isComposing || e.metaKey || e.ctrlKey || e.altKey) return;
        keepPlaceThroughEnter(host);
      }, { capture: true });
      host.addEventListener('keydown', (e) => {
        if (!(e.metaKey || e.ctrlKey) || !e.shiftKey || e.altKey || e.key.toLowerCase() !== 'z') return;
        e.preventDefault();
        e.stopPropagation();
        editor.vditor?.undo?.redo(editor.vditor);
      }, { capture: true });
      host.addEventListener('beforeinput', (e) => {
        const step = { historyUndo: 'undo', historyRedo: 'redo' }[e.inputType];
        if (!step) return;
        e.preventDefault();
        editor.vditor?.undo?.[step](editor.vditor);
      }, { capture: true });
      attachToolbarBubble(host);
      attachFileTools(host, editor, onInput);
      watchCommandMarkers(host, editor, onInput);
      if (readOnly) editor.disabled();
      else if (autoFocus) editor.focus();
    },
    ...(onBlur ? { blur: () => onBlur() } : {}),
    input: (v) => {
      if (holdsCommandMarker(v)) return applyCommandMarkers(host, editor, onInput);
      onInput(v);
      scheduleDecorFor(host);
    },
  });
  docPulls.set(editor, pull);
  liveEditors.add(editor);
  return editor;
}

function attachToolbarBubble(host) {
  const st = { host };
  st.place = () => placeToolbarBubble(st);
  st.schedule = () => queueMicrotask(st.place);
  for (const ev of ['focusin', 'focusout']) host.addEventListener(ev, st.schedule);
  host.addEventListener('keydown', (e) => {
    const was = !!st.escaped;
    st.escaped = e.key === 'Escape' && !editorHintOpen(host);
    if (was !== st.escaped) st.schedule();
  }, { capture: true });
  for (const ev of ['pointerdown', 'focusout']) host.addEventListener(ev, () => { if (st.escaped) { st.escaped = false; st.schedule(); } }, { capture: true });
  docBubbles.add(st);
  st.place();
}

function placeToolbarBubble(st) {
  if (!document.body.contains(st.host)) { docBubbles.delete(st); return; }
  const bar = st.host.querySelector('.vditor-toolbar');
  const root = st.host.querySelector('.vditor-ir .vditor-reset');
  if (!bar || !root) return;
  const sel = getSelection();
  const range = sel?.rangeCount ? sel.getRangeAt(0) : null;
  const inBar = bar.contains(document.activeElement) || bar.matches(':hover');
  const docked = dockCoversScreen.matches;
  const inRoot = range && root.contains(range.startContainer) && root.contains(range.endContainer);
  const picked = inRoot && !range.collapsed;
  const focused = !picked && root.contains(document.activeElement);
  const caret = docked && focused;
  const block = !docked && focused && inRoot && !st.escaped;
  const on = picked || caret || block || (inBar && bar.classList.contains('wv-show'));
  bar.classList.toggle('wv-show', !!on);
  bar.classList.toggle('wv-bar-caret', !!caret);
  if (!inBar) bar.classList.toggle('wv-bar-block', !!block);
  bar.classList.toggle('wv-bar-dock', docked);
  if (docked) {
    const keyboard = keyboardInset();
    bar.style.left = '';
    bar.style.top = '';
    bar.style.bottom = `${keyboard}px`;
    return;
  }
  bar.style.bottom = '';
  if (!on || inBar) return;
  const anchor = block ? caretBlock(root, range.startContainer) : null;
  const r = !block ? range.getBoundingClientRect() : anchor === root ? firstLineRect(root) : anchor.getBoundingClientRect();
  const base = st.host.getBoundingClientRect();
  const barW = bar.offsetWidth, barH = bar.offsetHeight;
  const want = block ? r.left - base.left : r.left - base.left + r.width / 2 - barW / 2;
  const left = Math.max(0, Math.min(base.width - barW, want));
  const above = r.top - base.top - barH - 8;
  bar.style.left = `${left}px`;
  bar.style.top = `${above >= 0 ? above : r.bottom - base.top + 8}px`;
}

function firstLineRect(root) {
  const box = root.getBoundingClientRect();
  const cs = getComputedStyle(root);
  const top = box.top + (parseFloat(cs.paddingTop) || 0);
  const line = parseFloat(cs.lineHeight) || (parseFloat(cs.fontSize) || 16) * 1.5;
  return { left: box.left + (parseFloat(cs.paddingLeft) || 0), top, bottom: top + line, width: box.width };
}

function caretBlock(root, node) {
  let at = node instanceof Element ? node : node?.parentElement;
  const named = at?.closest('li, p, h1, h2, h3, h4, h5, h6');
  if (named && root.contains(named) && named !== root) return named;
  while (at && at.parentElement && at.parentElement !== root) at = at.parentElement;
  return at && root.contains(at) && at !== root ? at : root;
}

document.addEventListener('selectionchange', () => {
  for (const st of docBubbles) queueMicrotask(st.place);
});
for (const ev of ['resize', 'scroll']) {
  window.visualViewport?.addEventListener(ev, () => {
    for (const st of docBubbles) st.place();
  });
}

let docUploadSeq = 0;
const DOC_UPLOAD_INPUT = '.vditor-toolbar [data-type="upload"] input[type="file"]';
function docUploadStrip(host) {
  if (host.uploadStrip?.isConnected) return host.uploadStrip;
  host.uploadKey ??= `doc:${++docUploadSeq}`;
  const strip = el('div', { class: 'doc-uploads attach-chips' });
  host.after(strip);
  host.uploadStrip = uploadHost(strip, host.uploadKey);
  return strip;
}

function wireDocMount(editor, { host, root, pull, entityId, hand, readOnly }) {
  const takeFiles = (e, data) => {
    if (readOnly || !data?.files?.length) return;
    e.preventDefault();
    e.stopPropagation();
    uploadDocFiles(data.files, entityId, () => editor, hand, host);
  };
  root.addEventListener('paste', (e) => takeFiles(e, e.clipboardData), true);
  root.addEventListener('drop', (e) => takeFiles(e, e.dataTransfer), true);
  host.addEventListener('focusout', () => { pull(); flushDocSaves(); });
  docPulls.set(editor, pull);
  liveEditors.add(editor);
}

async function uploadDocFiles(files, entityId, getEditor, onInput, host = null) {
  if (!entityId) return 'This document has no record to attach to';
  const input = host?.querySelector(DOC_UPLOAD_INPUT);
  if (input) input.value = '';
  const key = host?.parentNode ? docUploadStrip(host).dataset.uploadKey : `doc:${entityId}`;
  const seen = api('GET', `/entities/${entityId}`).then((e) => new Set((e.files ?? []).map((x) => x.id)), () => null);
  uploadState(key).ctl = {
    send: (f, progress) => streamUpload(`/entities/${entityId}/files`, { entity: entityId, file: f }, progress),
    known: () => seen,
    found: (f, before) => landedFile(entityId, f, before),
    landed: (f, meta) => {
      const url = `${WS_PREFIX}/api/files/${meta.id}`;
      const mime = f.type || '';
      const md = /^image\/(png|jpeg|gif|webp)$/.test(mime) ? `![](${url})`
        : mime === 'application/pdf'
          ? `\n<iframe class="wv-file" src="${url}" title="${escapeHtmlText(f.name)}"></iframe>\n`
          : `[${f.name}](${url})`;
      getEditor().insertValue(md + '\n');
    },
    refresh: async () => onInput?.(getEditor().getValue()),
    choose: host ? () => host.querySelector(DOC_UPLOAD_INPUT)?.click() : null,
  };
  await runUploads(key, [...files]);
  return null;
}

const BARE_FILE_FRAME = /^(?:\/w\/[^/?#]+)?\/api\/files\/[\w-]+$/;
function holdFrame(frame) {
  frame.removeAttribute('allow');
  if (BARE_FILE_FRAME.test(frame.getAttribute('src') ?? '') || frame.getAttribute('sandbox') === HTML_FRAME_SANDBOX) return;
  frame.setAttribute('sandbox', HTML_FRAME_SANDBOX);
  if (frame.hasAttribute('src')) frame.setAttribute('src', frame.getAttribute('src'));
}
function holdDocFrames(host) {
  new MutationObserver((records) => {
    for (const { addedNodes } of records) {
      for (const n of addedNodes) {
        if (n.nodeType !== 1) continue;
        if (n.tagName === 'IFRAME') holdFrame(n);
        else n.querySelectorAll('iframe').forEach(holdFrame);
      }
    }
  }).observe(host, { childList: true, subtree: true });
}

function attachFileTools(host, editor, onInput) {
  const escRe = (t) => t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  let target = null;
  const tools = el('div', { class: 'wv-file-tools' },
    el('button', { type: 'button', title: 'Replace the viewer with a plain link' }, 'Show as link'));
  tools.addEventListener('mousedown', (e) => e.preventDefault());
  tools.querySelector('button').addEventListener('click', () => {
    if (!target) return;
    const src = target.getAttribute('src');
    const name = (target.tagName === 'IMG' ? target.getAttribute('alt') : target.getAttribute('title')) || 'file';
    const v = editor.getValue();
    const next = target.tagName === 'IMG'
      ? v.replace(new RegExp(`!\\[[^\\]]*\\]\\(${escRe(src)}\\)`), `[${name}](${src})`)
      : v.replace(new RegExp(`<iframe[^>]*src="${escRe(src)}"[^>]*></iframe>`), `[${name}](${src})`);
    tools.remove(); target = null;
    if (next === v) return;
    editor.setValue(next);
    onInput(next);
    scheduleDecorFor(host);
  });
  host.addEventListener('mouseover', (e) => {
    const t = e.target.closest?.('.vditor-ir img, iframe.wv-file');
    if (!t || !host.contains(t)) return;
    target = t;
    const r = t.getBoundingClientRect();
    const base = host.getBoundingClientRect();
    tools.style.left = `${r.left - base.left + r.width / 2}px`;
    tools.style.top = `${Math.max(0, r.top - base.top - 30)}px`;
    host.append(tools);
  });
  host.addEventListener('mouseout', (e) => {
    if (!target) return;
    const to = e.relatedTarget;
    if (to && (to === target || tools.contains(to) || target.contains?.(to))) return;
    if (to && to.closest?.('.wv-file-tools')) return;
    tools.remove(); target = null;
  });
}

const refResolveCache = new Map();

function scheduleDecorFor(host) {
  for (const s of DOC_DECOR.flatMap((set) => [...set])) {
    if (s.host === host) s.schedule();
  }
}

function attachCodeAuto(host) {
  const st = { host, timer: 0 };
  st.schedule = () => {
    clearTimeout(st.timer);
    st.timer = setTimeout(() => refreshCodeAuto(st), REF_CHIP_DEBOUNCE);
  };
  docCodeAuto.add(st);
  return st;
}

function refreshCodeAuto(st) {
  if (!document.body.contains(st.host)) { docCodeAuto.delete(st); return; }
  const hljs = window.hljs;
  if (!hljs?.highlightAuto) {
    if ((st.tries = (st.tries ?? 0) + 1) < 20) st.schedule();
    return;
  }
  let applied = false;
  for (const code of st.host.querySelectorAll('.vditor-ir__preview > code')) {
    const ours = code.dataset.autoLang;
    if (!ours && /language-\S/.test(code.className)) continue;
    const text = code.textContent ?? '';
    const answered = code.dataset.autoFor === text;
    if (answered && (!ours || code.querySelector('span'))) continue;
    code.dataset.autoFor = text;
    const lang = globalThis.WeaveEditorLib?.detectCodeLanguage(text);
    if (!lang) { delete code.dataset.autoLang; continue; }
    try {
      code.innerHTML = hljs.highlight(text, { language: lang, ignoreIllegals: true }).value;
      code.classList.add('hljs', `language-${lang}`);
      code.dataset.autoLang = lang;
      applied = true;
    } catch {}
  }
  if (applied && (st.rechecks = (st.rechecks ?? 0) + 1) <= 3) st.schedule();
  else if (!applied) st.rechecks = 0;
}

const codeRawNode = (host) =>
  host.querySelector('.vditor-ir .vditor-reset .vditor-ir__node--expand[data-type="code-block"]');
const codeRawIsDrawing = (node) => !node.querySelector(':scope > .vditor-ir__preview > code');

function setCodeRaw(st, on) {
  st.host.classList.toggle('wv-code-raw', on);
  st.btn.setAttribute('aria-pressed', String(on));
  st.btn.title = on ? 'Hide markdown source' : 'Show markdown source';
  st.place();
}

function attachCodeRawToggle(host) {
  const btn = el('button', { type: 'button', class: 'doc-code-raw', 'aria-pressed': 'false', title: 'Show markdown source' },
    iconEl('lucide:code-xml', 'wv-icon'));
  const st = { host, btn, key: -1, timer: 0 };
  st.place = () => placeCodeRaw(st);
  st.schedule = () => queueMicrotask(st.place);
  st.stop = () => {
    st.dead = true;
    clearTimeout(st.timer);
    btn.remove();
    host.classList.remove('wv-code-raw');
  };
  btn.addEventListener('mousedown', (e) => e.preventDefault());
  btn.addEventListener('click', () => setCodeRaw(st, !host.classList.contains('wv-code-raw')));
  host.addEventListener('click', st.schedule);
  host.addEventListener('keyup', st.schedule);
  host.addEventListener('focusout', () => { clearTimeout(st.timer); st.timer = setTimeout(st.place); });
  host.addEventListener('keydown', (e) => {
    if (e.isComposing || e.altKey || ((e.metaKey || e.ctrlKey) && e.key !== 'v')) return;
    if (e.key.length !== 1 && !['Enter', 'Backspace', 'Delete', 'Tab'].includes(e.key)) return;
    const node = codeRawNode(host);
    if (node && codeRawIsDrawing(node) && !host.classList.contains('wv-code-raw')) setCodeRaw(st, true);
  }, { capture: true });
  docCodeRaw.add(st);
  return st;
}

function placeCodeRaw(st) {
  if (st.dead) return;
  if (!document.body.contains(st.host)) { docCodeRaw.delete(st); return; }
  const node = codeRawNode(st.host);
  const key = node ? [...node.parentElement.querySelectorAll(':scope > [data-type="code-block"]')].indexOf(node) : -1;
  if (key !== st.key) {
    st.key = key;
    if (st.host.classList.contains('wv-code-raw')) { setCodeRaw(st, false); return; }
  }
  const panel = node && [...node.querySelectorAll(':scope > pre')].find((p) => p.getClientRects().length);
  if (!panel) { st.btn.remove(); return; }
  if (!st.btn.isConnected) st.host.append(st.btn);
  const r = panel.getBoundingClientRect();
  const base = st.host.getBoundingClientRect();
  st.btn.style.top = `${r.top - base.top + 6}px`;
  st.btn.style.right = `${base.right - r.right + 6}px`;
}

function attachRefChips(host) {
  const st = { host, layer: el('div', { class: 'doc-ref-layer' }), timer: 0, expanded: new WeakSet(), wrapOfSlot: new WeakMap() };
  st.schedule = () => {
    clearTimeout(st.timer);
    st.timer = setTimeout(() => refreshRefChips(st), REF_CHIP_DEBOUNCE);
  };
  refChipLayers.add(st);
  return st;
}

document.addEventListener('selectionchange', () => {
  for (const st of refChipLayers) st.schedule();
});
async function refreshRefChips(st) {
  if (!document.body.contains(st.host)) { refChipLayers.delete(st); return; }
  const root = st.host.querySelector('.vditor-ir .vditor-reset');
  if (!root) return;
  if (!st.layer.isConnected) st.host.append(st.layer);
  const lib = globalThis.WeaveEditorLib;

  const wholeRef = (w) => {
    const found = lib.findRefSpans(w.textContent);
    return found.length === 1 && found[0].start === 0 && found[0].end === w.textContent.length && !w.querySelector('*') ? found[0] : null;
  };
  for (const w of root.querySelectorAll('.doc-ref-raw')) if (!wholeRef(w)) w.replaceWith(...w.childNodes);
  root.normalize();

  const spans = [];
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  for (let n = walker.nextNode(); n; n = walker.nextNode()) {
    const codeCtx = n.parentElement?.closest(lib.REF_SKIP_SELECTOR);
    if (codeCtx && codeCtx !== root) continue;
    if (n.parentElement.classList.contains('doc-ref-raw')) continue;
    for (const s of lib.findRefSpans(n.nodeValue)) spans.push({ node: n, text: n.nodeValue, ...s });
  }
  const wraps = () => [...root.querySelectorAll('.doc-ref-raw')].map((w) => ({ w, ...wholeRef(w) }));

  await resolveRefs([...spans, ...wraps()].map((s) => s.ref));
  if (!document.body.contains(st.layer)) return;

  const sel = getSelection();
  const caret = sel?.rangeCount ? sel.getRangeAt(0) : null;
  for (const s of spans.reverse()) {
    const n = s.node;
    if (!refResolveCache.get(s.ref) || !n.isConnected || n.parentElement.classList.contains('doc-ref-raw')) continue;
    if (n.nodeValue.slice(s.start, s.end) !== s.text.slice(s.start, s.end)) continue;
    if (caret?.startContainer === n && caret.startOffset >= s.start && caret.startOffset <= s.end) continue;
    if (s.end < n.length) n.splitText(s.end);
    const mid = s.start > 0 ? n.splitText(s.start) : n;
    const w = el('span', { class: 'doc-ref-raw' });
    mid.before(w);
    w.append(mid);
  }

  const focusedCaret = document.activeElement?.closest?.('.doc-ref-slot .mention-caret');
  const focusedWrap = focusedCaret && st.wrapOfSlot.get(focusedCaret.closest('.doc-ref-slot'));
  st.layer.replaceChildren();
  const drawn = [];
  for (const { w, ref, label } of wraps()) {
    const hit = ref && refResolveCache.get(ref);
    if (!hit) { w.replaceWith(...w.childNodes); continue; }
    const open = !!caret && w.contains(caret.startContainer);
    w.classList.toggle('open', open);
    if (open) { w.removeAttribute('style'); continue; }
    const slot = el('span', { class: 'doc-ref-slot wv-prose' });
    slot.append(hit.chip.cloneNode(true));
    if (label) {
      const k = slot.querySelector('.k-label');
      if (k) k.textContent = label;
    }
    if (st.expanded.has(w)) {
      slot.querySelector('.k-rel')?.classList.add('open');
      slot.querySelector('.mention-caret')?.setAttribute('aria-expanded', 'true');
    }
    slot.addEventListener('click', (ev) => {
      if (!ev.target.closest('.mention-caret')) return;
      if (!st.expanded.delete(w)) st.expanded.add(w);
      refreshRefChips(st);
    });
    st.wrapOfSlot.set(slot, w);
    st.layer.append(slot);
    drawn.push({ w, slot });
  }
  for (const d of drawn) {
    const box = d.w.parentElement.closest('p, li, td, th, h1, h2, h3, h4, h5, h6, blockquote') ?? root;
    const cs = getComputedStyle(box);
    const r = d.slot.getBoundingClientRect();
    d.width = Math.min(r.width, box.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight));
    d.height = r.height;
  }
  for (const d of drawn) d.w.style.cssText = `width:${d.width}px; height:${d.height}px;`;
  const base = st.layer.getBoundingClientRect();
  for (const d of drawn) {
    const r = d.w.getBoundingClientRect();
    d.slot.style.cssText = `left:${r.left - base.left}px; top:${r.top - base.top}px; width:${r.width}px;`;
    const lab = d.slot.querySelector('.k-rel:not(.open) .k-label');
    if (lab) lab.style.maxWidth = '';
    d.slot.classList.toggle('long', d.slot.scrollWidth > r.width + 1);
    if (lab && d.slot.classList.contains('long')) lab.style.maxWidth = `${Math.max(0, lab.offsetWidth - (d.slot.scrollWidth - r.width))}px`;
    if (d.w === focusedWrap) d.slot.querySelector('.mention-caret')?.focus({ preventScroll: true });
  }
}

async function aliasBareRefs(editor, onInput) {
  const lib = globalThis.WeaveEditorLib;
  const md = editor.getValue();
  const bare = lib.findRefSpans(md).filter((s) => s.label == null).map((s) => s.ref);
  if (!bare.length) return;
  await resolveRefs(bare);
  const next = lib.aliasRefSpans(md, (ref) => refResolveCache.get(ref)?.label ?? null);
  if (next === md) return;
  editor.setValue(next);
  editor.clearStack();
  onInput(next);
}

async function resolveRefs(refs) {
  const missing = [...new Set(refs)].filter((r) => !refResolveCache.has(r));
  if (!missing.length) return;
  try {
    const { html } = await api('POST', '/markdown', { md: missing.map((r) => `[[${r}]]`).join('\n\n') });
    const box = document.createElement('div');
    box.innerHTML = html;
    const paras = [...box.children];
    missing.forEach((ref, i) => {
      const chip = paras[i]?.querySelector('.k-rel');
      const a = chip?.querySelector('a.mention');
      if (!a) return refResolveCache.set(ref, null);
      const ent = a.getAttribute('href').match(/\/e\/([^/]+)\/doc\.html$/);
      if (ent) a.setAttribute('href', `#/entity/${ent[1]}`);
      const kind = [...a.classList].find((c) => c.startsWith('mention-'))?.slice('mention-'.length) ?? 'entity';
      refResolveCache.set(ref, {
        href: a.getAttribute('href'), chip, kind,
        label: a.dataset.name ?? a.textContent, title: a.title || a.textContent,
      });
    });
  } catch {}
}

function watchCommandMarkers(host, editor, onInput) {
  const root = host.querySelector('.vditor-ir .vditor-reset');
  if (!root) return;
  const marked = (n) => holdsCommandMarker(n.textContent);
  new MutationObserver((records) => {
    if (records.some((r) => marked(r.target) || [...r.addedNodes].some(marked))) applyCommandMarkers(host, editor, onInput);
  }).observe(root, { childList: true, characterData: true, subtree: true });
}

function applyCommandMarkers(host, editor, onInput) {
  const v = editor.getValue();
  const ref = v.match(REF_MARKER_RE);
  if (ref) return pickReference(editor, v, ref[0], ref[1], onInput);
  if (globalThis.WeaveEditorLib.BLOCK_MARKER_RE.test(v)) return convertBlockLine(host, editor, onInput);
  for (const [marker, block] of Object.entries(DEFERRED_INSERTS)) {
    if (!v.includes(marker)) continue;
    if (block.select) return insertSelecting(host, editor, onInput, v.replace(marker, block.md), block.select);
    if (block.caretAfter) return insertCaretAfter(host, editor, onInput, v, marker, block.md);
    const next = v.replace(marker, block);
    editor.setValue(next);
    editor.focus();
    onInput(next);
    return;
  }
}

const CARET_SENTINEL = '\u2063caret\u2063';
function convertBlockLine(host, editor, onInput) {
  const md = editor.getValue();
  const next = globalThis.WeaveEditorLib.convertMarkedLine(md);
  if (!next) return;
  let token = md.match(globalThis.WeaveEditorLib.BLOCK_MARKER_RE)[0];
  if (next.line >= 0) {
    token = CARET_SENTINEL;
    const lines = next.md.split('\n');
    const line = lines[next.line];
    const at = line.length - next.select.length;
    lines[next.line] = line.slice(0, at) + token + line.slice(at);
    editor.setValue(lines.join('\n'));
  }
  if (!caretToToken(host, token, next.select.length)) { editor.setValue(next.md); editor.focus(); }
  onInput(editor.getValue());
  scheduleDecorFor(host);
}

function insertSelecting(host, editor, onInput, md, select) {
  const at = md.indexOf(select);
  editor.setValue(md.slice(0, at) + CARET_SENTINEL + md.slice(at));
  if (!caretToToken(host, CARET_SENTINEL, select.length)) { editor.setValue(md); editor.focus(); }
  onInput(editor.getValue());
  scheduleDecorFor(host);
}

function insertCaretAfter(host, editor, onInput, v, marker, md) {
  editor.setValue(v.replace(marker, md + CARET_SENTINEL));
  if (!caretToToken(host, CARET_SENTINEL)) { editor.setValue(v.replace(marker, md)); editor.focus(); }
  onInput(editor.getValue());
  scheduleDecorFor(host);
}

function caretToToken(host, token, extend = 0) {
  const root = host.querySelector('.vditor-ir .vditor-reset');
  if (!root) return false;
  const texts = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  let spot = null;
  for (let n = texts.nextNode(); n; n = texts.nextNode()) {
    const at = n.data.indexOf(token);
    if (at < 0) continue;
    n.deleteData(at, token.length);
    spot ??= { node: n, at };
  }
  if (!spot) return false;
  root.focus({ preventScroll: true });
  const range = document.createRange();
  range.setStart(spot.node, spot.at);
  range.setEnd(spot.node, Math.min(spot.at + extend, spot.node.length));
  const sel = getSelection();
  sel.removeAllRanges();
  sel.addRange(range);
  return true;
}

const REF_KINDS = {
  entity: { kinds: ['entity'], placeholder: 'Search entities to reference…' },
  table: { kinds: ['table'], placeholder: 'Search tables to reference…' },
  space: { kinds: ['space', 'workspace'], placeholder: 'Search spaces to reference…' },
};

function pickReference(editor, value, marker, kind, onInput) {
  const settle = (replacement) => {
    const next = value.replace(marker, replacement);
    editor.setValue(next);
    editor.focus();
    onInput(next);
  };
  const { kinds, placeholder } = REF_KINDS[kind] ?? REF_KINDS.entity;
  openPalette({
    kinds,
    placeholder,
    onPick: (hit) => settle(referenceFor(kind, hit)),
    onDismiss: () => settle(''),
  });
}

const crepeMarkdown = (md) => String(md ?? '').replace(/\\\[\\\[/g, '[[').replace(/\[\[([^[\]\n]*?)\\\]\\\]/g, '[[$1]]');

const CREPE_REF_RE = /\[\[([^[\]\n]+)\]\]/g;

const CREPE_REF_ICONS = {
  entity: '<svg viewBox="0 0 24 24"><path fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" d="M5 9h14M5 15h14M11 4 7 20M17 4l-4 16"/></svg>',
  table: '<svg viewBox="0 0 24 24"><rect fill="none" stroke="currentColor" stroke-width="2" x="4" y="4" width="16" height="16" rx="2"/><path fill="none" stroke="currentColor" stroke-width="2" d="M4 10h16M10 4v16"/></svg>',
  space: '<svg viewBox="0 0 24 24"><path fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round" d="M4 7a2 2 0 0 1 2-2h4l2 2h6a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2z"/></svg>',
};

function crepePickReference(view, from, to, kind) {
  const { kinds, placeholder } = REF_KINDS[kind] ?? REF_KINDS.entity;
  openPalette({
    kinds,
    placeholder,
    onPick: (hit) => {
      view.dispatch(view.state.tr.insertText(referenceFor(kind, hit), from, to));
      view.focus();
    },
    onDismiss: () => view.focus(),
  });
}

function referencesPlugin(M) {
  const key = new M.PluginKey('weave-references');
  const chip = (hit) => {
    const span = document.createElement('span');
    span.className = 'wv-ref-chip';
    span.contentEditable = 'false';
    span.append(hit.chip.cloneNode(true));
    return span;
  };
  const decorate = (state) => {
    const { from: a, to: b } = state.selection;
    const decos = [];
    state.doc.descendants((node, pos) => {
      if (!node.isText || node.marks.some((m) => m.type.name === 'inlineCode')) return;
      for (const m of node.text.matchAll(CREPE_REF_RE)) {
        const from = pos + m.index;
        const to = from + m[0].length;
        const hit = refResolveCache.get(m[1]);
        if (!hit || (a <= to && b >= from)) continue;
        decos.push(M.Decoration.widget(from, () => chip(hit), { side: -1, key: `${m[1]}@${from}`, ignoreSelection: true }));
        decos.push(M.Decoration.inline(from, to, { class: 'wv-ref-src' }));
      }
    });
    return M.DecorationSet.create(state.doc, decos);
  };
  const unresolved = (doc) => {
    const refs = new Set();
    doc.descendants((node) => {
      if (!node.isText) return;
      for (const m of node.text.matchAll(CREPE_REF_RE)) if (!refResolveCache.has(m[1])) refs.add(m[1]);
    });
    return [...refs];
  };
  return new M.Plugin({
    key,
    props: {
      decorations: decorate,
      handleTextInput(view, from, to, text) {
        if (text !== '[' || view.state.doc.textBetween(Math.max(0, from - 1), from) !== '[') return false;
        view.dispatch(view.state.tr.insertText(text, from, to));
        crepePickReference(view, from - 1, from + 1, 'entity');
        return true;
      },
    },
    view: (view) => {
      let live = true;
      const resolve = () => {
        const refs = unresolved(view.state.doc);
        if (!refs.length) return;
        resolveRefs(refs).then(() => { if (live) view.dispatch(view.state.tr.setMeta(key, 'resolved')); });
      };
      resolve();
      return {
        update: (v, prev) => { if (!prev.doc.eq(v.state.doc)) resolve(); },
        destroy: () => { live = false; },
      };
    },
  });
}

function blockMarksPlugin(M, key) {
  return new M.Plugin({
    key,
    state: { init: () => [], apply: (tr, marks) => tr.getMeta(key) ?? marks },
    props: {
      decorations(state) {
        const marks = key.getState(state);
        const decos = [];
        let i = 0;
        state.doc.forEach((node, pos) => {
          const cls = marks[i++];
          if (cls) decos.push(M.Decoration.node(pos, pos + node.nodeSize, { class: cls }));
        });
        return M.DecorationSet.create(state.doc, decos);
      },
    },
  });
}

function crepeDividerBelow(M) {
  return (ctx) => {
    const view = ctx.get(M.editorViewCtx);
    const { state } = view;
    const { $from } = state.selection;
    const { hr, paragraph } = state.schema.nodes;
    const from = $from.before();
    const tr = state.tr.replaceWith(from, $from.after(), [hr.create(), paragraph.create()]);
    view.dispatch(tr.setSelection(M.TextSelection.create(tr.doc, from + 2)));
    view.focus();
  };
}

let crepeMenuScrollFrom = null;
const crepeMenuList = () => document.querySelector('.wv-crepe .milkdown-slash-menu[data-show="true"] .menu-groups');
addEventListener('keydown', (e) => {
  const list = (e.key === 'ArrowDown' || e.key === 'ArrowUp') && crepeMenuList();
  crepeMenuScrollFrom = list ? list.scrollTop : null;
}, true);
addEventListener('keydown', (e) => {
  const list = crepeMenuScrollFrom === null ? null : crepeMenuList();
  const from = crepeMenuScrollFrom;
  crepeMenuScrollFrom = null;
  if (!list) return;
  const rows = [...list.querySelectorAll('.menu-group li')];
  const at = rows.findIndex((li) => li.classList.contains('hover'));
  const row = rows[Math.min(rows.length - 1, Math.max(0, at + (e.key === 'ArrowDown' ? 1 : -1)))];
  if (!row) return;
  const group = row.closest('.menu-group');
  const top = (row === group.querySelector('li') ? group.offsetTop : row.offsetTop) - list.offsetTop;
  const bottom = row.offsetTop - list.offsetTop + row.offsetHeight;
  list.scrollTop = top < from ? top : bottom > from + list.clientHeight ? bottom - list.clientHeight : from;
});

const CREPE_HOLD_MS = 400;
let crepeScrolledAt = -Infinity;
for (const type of ['wheel', 'touchstart', 'pointerdown']) {
  addEventListener(type, () => { crepeScrolledAt = performance.now(); }, { capture: true, passive: true });
}
addEventListener('keydown', (e) => { if (e.key === 'PageUp' || e.key === 'PageDown') crepeScrolledAt = performance.now(); }, true);
const CREPE_HOLD_DRIFT_PX = 40;
function holdScrollPlugin(M, host) {
  return new M.Plugin({
    view: () => ({
      update: (view, prev) => {
        if (prev.doc.eq(view.state.doc) && prev.selection.eq(view.state.selection)) return;
        const scroller = editorScroller(host);
        if (!scroller) return;
        const held = scrollTopOf(scroller);
        const box = scroller === document.scrollingElement ? { top: 0, bottom: innerHeight } : scroller.getBoundingClientRect();
        const caret = view.coordsAtPos(view.state.selection.head);
        if (caret.top < box.top || caret.bottom > box.bottom) return;
        const at = performance.now();
        const pin = () => {
          if (performance.now() - at > CREPE_HOLD_MS || crepeScrolledAt > at) return;
          if (Math.abs(scrollTopOf(scroller) - held) > CREPE_HOLD_DRIFT_PX) putScrollTop(scroller, held);
          requestAnimationFrame(pin);
        };
        requestAnimationFrame(pin);
      },
    }),
  });
}

function crepeReferenceMenu(M) {
  return (builder) => {
    const divider = builder.getGroup('text').group.items.find((item) => item.key === 'divider');
    if (divider) divider.onRun = crepeDividerBelow(M);
    const group = builder.addGroup('reference', 'Reference');
    for (const [kind, label] of [['entity', 'Entity'], ['table', 'Table'], ['space', 'Space / workspace']]) {
      group.addItem(kind, {
        label,
        icon: CREPE_REF_ICONS[kind],
        onRun: (ctx) => {
          const view = ctx.get(M.editorViewCtx);
          const { $from } = view.state.selection;
          const start = $from.start();
          const slash = view.state.doc.textBetween(start, $from.pos).lastIndexOf('/');
          const at = slash < 0 ? $from.pos : start + slash;
          view.dispatch(view.state.tr.delete(at, $from.pos));
          crepePickReference(view, at, at, kind);
        },
      });
    }
  };
}

let crepeCellClick = null;
function crepeCellCaret(M, crepe, root) {
  root.addEventListener('mousedown', (e) => {
    const cell = e.target.closest?.('td, th');
    if (!cell || e.button !== 0 || e.shiftKey || e.detail > 1 || !cell.closest('.ProseMirror')) return;
    const text = cell.querySelector('p') ?? cell;
    const range = document.createRange();
    range.selectNodeContents(text);
    if ([...range.getClientRects()].some((r) => e.clientX >= r.left - 2 && e.clientX <= r.right + 2 && e.clientY >= r.top && e.clientY <= r.bottom)) return;
    const view = crepe.editor.ctx.get(M.editorViewCtx);
    e.preventDefault();
    e.stopPropagation();
    view.focus();
    view.dispatch(view.state.tr.setSelection(M.TextSelection.create(view.state.doc, view.posAtDOM(text, text.childNodes.length))));
  }, true);
  root.addEventListener('mousedown', (e) => {
    crepeCellClick = e.button === 0 && e.target.closest?.('td, th') ? { x: e.clientX, y: e.clientY, at: performance.now() } : null;
  }, true);
}

function cellClicksPlugin(M) {
  let view = null;
  return new M.Plugin({
    view: (v) => { view = v; return {}; },
    appendTransaction: (trs, old, state) => {
      const click = crepeCellClick;
      if (!click || !view || performance.now() - click.at > 800 || !state.selection.node?.isTextblock) return null;
      const at = view.posAtCoords({ left: click.x, top: click.y });
      return at ? state.tr.setSelection(M.TextSelection.create(state.doc, at.pos)) : null;
    },
    props: {
      handleKeyDown(view, e) {
        if ((e.key !== 'End' && e.key !== 'Home') || e.shiftKey || e.metaKey || e.ctrlKey || e.altKey) return false;
        const { $head, empty } = view.state.selection;
        if (!empty) return false;
        let inCell = false;
        for (let d = $head.depth; d > 0; d--) if (/^table_(cell|header)$/.test($head.node(d).type.name)) inCell = true;
        if (!inCell || !$head.parent.isTextblock) return false;
        const pos = e.key === 'End' ? $head.end() : $head.start();
        view.dispatch(view.state.tr.setSelection(M.TextSelection.create(view.state.doc, pos)));
        return true;
      },
    },
  });
}

function listMountCaretPlugin(M) {
  const seen = new WeakSet();
  let mounts = [];
  let clearing = false;
  const note = (view) => {
    for (const block of view.dom.querySelectorAll('.milkdown-list-item-block')) {
      if (seen.has(block)) continue;
      seen.add(block);
      const { anchor, head } = view.state.selection;
      mounts.push({ anchor, head, doc: view.state.doc });
    }
    if (!mounts.length || clearing) return;
    clearing = true;
    requestAnimationFrame(() => { mounts = []; clearing = false; });
  };
  return new M.Plugin({
    view: (view) => {
      note(view);
      return { update: (v, prev) => { if (prev.doc !== v.state.doc) note(v); } };
    },
    filterTransaction: (tr, state) => {
      if (!mounts.length || tr.docChanged || !tr.selectionSet || tr.scrolledIntoView || tr.getMeta('pointer')) return true;
      const { anchor, head } = tr.selection;
      return !mounts.some((m) => m.anchor === anchor && m.head === head && m.doc !== state.doc);
    },
  });
}

function crepeSourceKeeper(M, ctx, source) {
  const doc = ctx.get(M.editorViewCtx).state.doc;
  const blocks = ctx.get(M.remarkCtx).parse(source).children.filter((n) => n.position);
  if (blocks.length !== doc.childCount) return () => null;
  const was = [];
  doc.forEach((n) => was.push(n));
  const spans = blocks.map((b) => [b.position.start.offset, b.position.end.offset]);
  const serialize = ctx.get(M.serializerCtx);
  return (next, clean) => {
    const now = [];
    next.forEach((n) => now.push(n));
    let head = 0;
    while (head < now.length && head < was.length && now[head].eq(was[head])) head++;
    let tail = 0;
    while (tail < now.length - head && tail < was.length - head && now[now.length - 1 - tail].eq(was[was.length - 1 - tail])) tail++;
    if (head === now.length && head === was.length) return source;
    const mid = now.slice(head, now.length - tail);
    const parts = [];
    if (head) parts.push(source.slice(0, spans[head - 1][1]));
    const wasMid = was.length - tail > head ? source.slice(spans[head][0], spans[was.length - tail - 1][1]) : '';
    const dollars = (md) => (wasMid.includes('\\$') ? md : md.replace(/\\\$/g, '$'));
    if (mid.length) parts.push(dollars(clean(serialize(next.type.create(null, mid)))).replace(/\n+$/, ''));
    if (tail) parts.push(source.slice(spans[was.length - tail][0]));
    const end = tail ? '' : (was.length ? source.slice(spans[was.length - 1][1]) : '\n') || '\n';
    return parts.join('\n\n') + end;
  };
}

const crepeReferences = (M) => M.$prose(() => referencesPlugin(M));
const crepeBlockMarks = (M, key) => M.$prose(() => blockMarksPlugin(M, key));
const crepeHoldScroll = (M, host) => M.$prose(() => holdScrollPlugin(M, host));
const crepeCellClicks = (M) => M.$prose(() => cellClicksPlugin(M));
const crepeListMountCaret = (M) => M.$prose(() => listMountCaretPlugin(M));

function mountCrepeEditor(host, { value, entityId, placeholder, onInput: hand, onBlur, autoFocus, readOnly = false }) {
  const M = globalThis.WeaveCrepe;
  const stored = (v) => globalThis.WeaveEditorLib.normalizeTaskBoxes(crepeMarkdown(v));
  const root = document.createElement('div');
  root.className = 'wv-crepe';
  host.append(root);
  let handed = stored(value ?? '');
  let ready = false;
  let keep = () => null;
  const keepFrom = (source) => crepe.editor.action((ctx) => { keep = crepeSourceKeeper(M, ctx, source); });
  const current = () => keep(crepe.editor.ctx.get(M.editorViewCtx).state.doc, stored) ?? stored(crepe.getMarkdown());
  const crepe = new M.Crepe({
    root,
    defaultValue: value ?? '',
    features: { [M.Crepe.Feature.AI]: false, [M.Crepe.Feature.TopBar]: false },
    featureConfigs: {
      [M.Crepe.Feature.Placeholder]: { text: placeholder ?? '', mode: 'doc' },
      [M.Crepe.Feature.BlockEdit]: { buildMenu: crepeReferenceMenu(M) },
      [M.Crepe.Feature.ImageBlock]: {
        onUpload: (file) => streamUpload(`/entities/${entityId}/files`, { entity: entityId, file }).then((meta) => `${WS_PREFIX}/api/files/${meta.id}`),
      },
    },
  });
  crepe.editor.use(crepeReferences(M));
  crepe.editor.use(crepeHoldScroll(M, host));
  crepe.editor.use(crepeCellClicks(M));
  crepe.editor.use(crepeListMountCaret(M));
  const marksKey = new M.PluginKey('weave-block-marks');
  crepe.editor.use(crepeBlockMarks(M, marksKey));
  crepe.editor.config((ctx) => ctx.update(M.remarkStringifyOptionsCtx, (o) => ({ ...o, bullet: '-', rule: '-' })));
  crepe.on((l) => {
    l.markdownUpdated(() => {
      if (!ready) return;
      const v = current();
      if (v === handed) return;
      handed = v;
      hand(v);
    });
    if (onBlur) l.blur(() => onBlur());
  });
  const editor = {
    crepe,
    getValue: () => (ready ? current() : handed),
    setValue: (md) => {
      handed = stored(md);
      if (!ready) return;
      crepe.editor.action(M.replaceAll(md));
      keepFrom(md);
    },
    insertValue: (md) => {
      if (!ready) return;
      crepe.editor.action(M.insert(md));
      crepe.editor.action((ctx) => {
        const view = ctx.get(M.editorViewCtx);
        const { selection: sel, doc } = view.state;
        if (sel.node) view.dispatch(view.state.tr.setSelection(M.TextSelection.near(doc.resolve(sel.to))));
      });
    },
    focus: () => root.querySelector('.ProseMirror')?.focus(),
    setTheme: () => {},
    destroy: () => { liveEditors.delete(editor); crepe.destroy(); root.remove(); },
  };
  root.weaveMarkBlocks = (marks) => {
    if (!ready) return;
    const view = crepe.editor.ctx.get(M.editorViewCtx);
    const now = marksKey.getState(view.state);
    if (now.length === marks.length && now.every((m, i) => m === marks[i])) return;
    view.dispatch(view.state.tr.setMeta(marksKey, marks));
  };
  crepe.create().then(() => {
    ready = true;
    keepFrom(value ?? '');
    scheduleDecorFor(host);
    if (readOnly) crepe.setReadonly(true);
    else if (autoFocus) editor.focus();
  });
  crepeCellCaret(M, crepe, root);
  wireDocMount(editor, {
    host, root, entityId, hand, readOnly,
    pull: () => {
      if (!ready) return;
      const v = current();
      if (v !== handed) { handed = v; hand(v); }
    },
  });
  return editor;
}

const TIPTAP_SLASH = [
  { group: 'Basic', key: 'text', label: 'Text', glyph: 'T', aliases: ['paragraph', 'plain'], run: (c) => c.setParagraph() },
  { group: 'Basic', key: 'h1', label: 'Heading 1', glyph: 'H1', aliases: ['title', 'h1'], run: (c) => c.setHeading({ level: 1 }) },
  { group: 'Basic', key: 'h2', label: 'Heading 2', glyph: 'H2', aliases: ['subtitle', 'h2'], run: (c) => c.setHeading({ level: 2 }) },
  { group: 'Basic', key: 'h3', label: 'Heading 3', glyph: 'H3', aliases: ['h3'], run: (c) => c.setHeading({ level: 3 }) },
  { group: 'Basic', key: 'quote', label: 'Quote', glyph: '❝', aliases: ['blockquote', 'cite'], run: (c) => c.toggleBlockquote() },
  { group: 'Lists', key: 'bullet', label: 'Bullet list', glyph: '•', aliases: ['ul', 'list', 'unordered'], run: (c) => c.toggleBulletList() },
  { group: 'Lists', key: 'ordered', label: 'Numbered list', glyph: '1.', aliases: ['ol', 'ordered', 'number'], run: (c) => c.toggleOrderedList() },
  { group: 'Lists', key: 'task', label: 'Task list', glyph: '☐', aliases: ['todo', 'checkbox', 'check'], run: (c) => c.toggleTaskList() },
  { group: 'Insert', key: 'divider', label: 'Divider', glyph: '—', aliases: ['hr', 'rule', 'line', 'separator'], run: (c) => c.insertContent([{ type: 'horizontalRule' }, { type: 'paragraph' }]) },
  { group: 'Insert', key: 'code', label: 'Code block', glyph: '{ }', aliases: ['pre', 'fence', 'snippet'], run: (c) => c.toggleCodeBlock() },
  { group: 'Insert', key: 'table', label: 'Table', glyph: '▦', aliases: ['grid'], run: (c) => c.insertTable({ rows: 3, cols: 3, withHeaderRow: true }) },
  { group: 'Insert', key: 'file', label: 'Image or file', glyph: '↑', aliases: ['upload', 'image', 'picture', 'photo', 'attach'], file: true },
  { group: 'Reference', key: 'entity', label: 'Entity', icon: CREPE_REF_ICONS.entity, aliases: ['record', 'row', 'mention', 'link entity'], ref: 'entity' },
  { group: 'Reference', key: 'table-ref', label: 'Table', icon: CREPE_REF_ICONS.table, aliases: ['database', 'link table'], ref: 'table' },
  { group: 'Reference', key: 'space', label: 'Space / workspace', icon: CREPE_REF_ICONS.space, aliases: ['link space', 'workspace'], ref: 'space' },
];

function tiptapSlashItems(query) {
  const q = query.toLowerCase().trim();
  if (!q) return TIPTAP_SLASH;
  return TIPTAP_SLASH.filter((i) => [i.label, ...i.aliases].some((w) => w.toLowerCase().includes(q)));
}

function tiptapSlashMenu() {
  let box = null;
  let items = [];
  let at = 0;
  let pick = () => {};
  const keepInView = () => {
    const row = box.querySelector('.wv-slash-row.on');
    if (!row) return;
    const head = row.previousElementSibling?.classList.contains('wv-slash-group') ? row.previousElementSibling : row;
    if (head.offsetTop < box.scrollTop) box.scrollTop = head.offsetTop;
    else if (row.offsetTop + row.offsetHeight > box.scrollTop + box.clientHeight) box.scrollTop = row.offsetTop + row.offsetHeight - box.clientHeight;
  };
  const paint = () => {
    const rows = [];
    let group = null;
    items.forEach((item, i) => {
      if (item.group !== group) {
        group = item.group;
        rows.push(el('div', { class: 'wv-slash-group' }, group));
      }
      const mark = el('span', { class: 'wv-slash-mark' });
      if (item.icon) mark.append(new DOMParser().parseFromString(item.icon, 'image/svg+xml').documentElement);
      else mark.textContent = item.glyph;
      rows.push(el('div', {
        class: 'wv-slash-row' + (i === at ? ' on' : ''),
        role: 'option',
        'aria-selected': i === at ? 'true' : 'false',
        onmousedown: (e) => e.preventDefault(),
        onmousemove: () => { if (at !== i) { at = i; paint(); } },
        onclick: () => pick(item),
      }, mark, el('span', { class: 'wv-slash-label' }, item.label)));
    });
    if (!items.length) rows.push(el('div', { class: 'wv-slash-empty' }, 'No matching block'));
    box.replaceChildren(...rows);
    keepInView();
  };
  const place = (rect) => {
    const r = rect?.();
    if (!r) return;
    const h = box.offsetHeight;
    const below = innerHeight - r.bottom;
    box.style.left = `${Math.max(8, Math.min(r.left, innerWidth - box.offsetWidth - 8))}px`;
    box.style.top = `${below >= h + 12 || r.top < h + 12 ? r.bottom + 6 : r.top - h - 6}px`;
  };
  return {
    onStart: (p) => {
      box = el('div', { class: 'wv-slash', role: 'listbox' });
      document.body.append(box);
      items = p.items;
      pick = p.command;
      at = 0;
      paint();
      place(p.clientRect);
    },
    onUpdate: (p) => {
      items = p.items;
      pick = p.command;
      at = Math.max(0, Math.min(at, items.length - 1));
      paint();
      place(p.clientRect);
    },
    onKeyDown: ({ event }) => {
      if (!items.length) return false;
      if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
        at = (at + (event.key === 'ArrowDown' ? 1 : items.length - 1)) % items.length;
        paint();
        return true;
      }
      if (event.key === 'Enter' || event.key === 'Tab') {
        pick(items[at]);
        return true;
      }
      return false;
    },
    onExit: () => { box?.remove(); box = null; },
  };
}

function tiptapSlash(T, pickFiles) {
  return T.Extension.create({
    name: 'weaveSlash',
    addProseMirrorPlugins() {
      return [T.Suggestion({
        editor: this.editor,
        char: '/',
        pluginKey: new T.PluginKey('weave-slash'),
        allow: ({ state, range }) => !state.doc.resolve(range.from).parent.type.spec.code,
        items: ({ query }) => tiptapSlashItems(query),
        command: ({ editor, range, props: item }) => {
          const chain = editor.chain().focus().deleteRange(range);
          if (item.run) return item.run(chain).run();
          chain.run();
          if (item.file) return pickFiles();
          crepePickReference(editor.view, range.from, range.from, item.ref);
        },
        render: tiptapSlashMenu,
      })];
    },
  });
}

const drawers = new Map();
function loadDrawer(path) {
  if (!drawers.has(path)) {
    drawers.set(path, new Promise((ok, fail) => {
      const js = el('script', { src: `${editorBase('vditor')}/dist/js/${path}` });
      js.addEventListener('load', ok, { once: true });
      js.addEventListener('error', () => { drawers.delete(path); js.remove(); fail(new Error(`${path} failed to load`)); }, { once: true });
      document.head.append(js);
    }));
  }
  return drawers.get(path);
}

const DRAWN_BANNED = 'script, style, link, meta, base, object, embed, template';
const DRAWN_MATTER = 'img, iframe, svg, hr, input, button, video, audio, progress, meter';
const tiptapParsed = (html) => new DOMParser().parseFromString(html, 'text/html').body;

async function tiptapDrawHtml(source) {
  const written = tiptapParsed(source);
  const file = written.childNodes.length === 1 ? written.querySelector(':scope > iframe.wv-file') : null;
  if (file && BARE_FILE_FRAME.test(file.getAttribute('src') ?? '')) {
    return [el('iframe', { class: 'wv-file', src: file.getAttribute('src'), title: file.title || 'File', sandbox: FILE_FRAME_SANDBOX.pdf })];
  }
  if (!written.textContent.trim() && !written.querySelector(DRAWN_MATTER)) return null;
  await loadDrawer('lute/lute.min.js');
  const lute = window.Lute.New();
  lute.SetSanitize(true);
  const clean = tiptapParsed(lute.Md2HTML(source));
  clean.querySelectorAll(DRAWN_BANNED).forEach((n) => n.remove());
  for (const n of clean.querySelectorAll('*')) {
    for (const { name, value } of [...n.attributes]) {
      if (/^(on.*|id|name|srcdoc|formaction)$/i.test(name) || /^\s*javascript:/i.test(value)) n.removeAttribute(name);
    }
  }
  clean.querySelectorAll('iframe').forEach(holdFrame);
  return clean.textContent.trim() || clean.querySelector(DRAWN_MATTER) ? [...clean.childNodes] : null;
}

let tiptapDiagrams = 0;
async function tiptapDrawDiagram(source) {
  await loadMermaid();
  const id = `wv-mmd-${++tiptapDiagrams}`;
  try {
    const { svg } = await window.mermaid.render(id, source);
    return [mermaidTools(() => source), ...tiptapParsed(svg).childNodes];
  } finally { document.getElementById(`d${id}`)?.remove(); }
}

const TIPTAP_PRESS_MS = 300;
const tiptapDrawings = new Set();
function tiptapDrawnView({ editor, node: first, getPos }, draw) {
  let node = first;
  let shown = null;
  let open = false;
  const code = el('code');
  const source = el('pre', { class: 'wv-drawn-src' }, code);
  const view = el('div', { class: 'wv-drawn-view', contenteditable: 'false' });
  const button = el('button', {
    type: 'button', class: 'doc-code-raw', title: 'Edit source', 'aria-label': 'Edit source', 'aria-pressed': 'false', contenteditable: 'false',
    onmousedown: (e) => e.preventDefault(),
    onclick: () => editor.commands.focus(open ? getPos() + node.nodeSize : getPos() + node.nodeSize - 1),
  }, iconEl('lucide:code-xml', 'wv-icon'));
  const dom = el('div', { class: 'wv-drawn' }, view, source, editor.isEditable ? button : null);
  let pressed = -Infinity;
  view.addEventListener('pointerdown', () => { pressed = performance.now(); });
  view.addEventListener('submit', (e) => e.preventDefault());
  view.addEventListener('click', (e) => {
    const link = e.target.closest('a');
    if (!link) return;
    e.preventDefault();
    const href = link.getAttribute('href') ?? link.getAttributeNS('http://www.w3.org/1999/xlink', 'href') ?? '';
    if (/^(https?:|\/)/i.test(href)) window.open(href, '_blank', 'noopener');
  });
  const paint = async (again = false) => {
    const text = node.textContent;
    if (text === shown && !again) return;
    shown = text;
    const drawn = await draw(text).catch(() => null);
    if (shown !== text) return;
    view.replaceChildren(...(drawn ?? []));
    dom.classList.toggle('wv-undrawn', !drawn);
  };
  const sync = () => {
    const at = getPos();
    if (at === undefined) return;
    const { from, to } = editor.state.selection;
    const inside = editor.isEditable && editor.view.hasFocus() && from > at && to < at + node.nodeSize;
    if (inside === open) return;
    if (inside && performance.now() - pressed < TIPTAP_PRESS_MS) { editor.view.dom.blur(); return; }
    open = inside;
    dom.classList.toggle('wv-open', open);
    button.setAttribute('aria-pressed', String(open));
    if (open) requestAnimationFrame(() => { if (open) editor.view.focus(); });
    else paint();
  };
  const watch = ['selectionUpdate', 'focus', 'blur'];
  for (const name of watch) editor.on(name, sync);
  const redraw = { editor, paint: () => paint(true) };
  if (draw === tiptapDrawDiagram) tiptapDrawings.add(redraw);
  queueMicrotask(() => { sync(); paint(); });
  return {
    dom,
    contentDOM: code,
    update: (next) => {
      if (next.type !== node.type || next.attrs.language !== node.attrs.language) return false;
      node = next;
      if (!open) paint();
      return true;
    },
    ignoreMutation: (m) => !source.contains(m.target),
    stopEvent: (e) => !source.contains(e.target),
    destroy: () => { shown = null; tiptapDrawings.delete(redraw); for (const name of watch) editor.off(name, sync); },
  };
}

function tiptapRetheme(editor) {
  window.mermaid?.initialize({ startOnLoad: false, theme: document.documentElement.dataset.bsTheme === 'dark' ? 'dark' : 'default' });
  for (const drawing of tiptapDrawings) if (drawing.editor === editor) drawing.paint();
}

function tiptapRawHtml(T) {
  return T.Node.create({
    name: 'rawHtml',
    group: 'block',
    content: 'text*',
    marks: '',
    code: true,
    defining: true,
    parseHTML: () => [{ tag: 'pre[data-raw-html]', priority: 100, preserveWhitespace: 'full' }],
    renderHTML: () => ['pre', { 'data-raw-html': '' }, 0],
    addNodeView: () => (props) => tiptapDrawnView(props, tiptapDrawHtml),
    markdownTokenName: 'html',
    parseMarkdown: tiptapHtmlToken,
    renderMarkdown: (node) => tiptapText(node),
  });
}

const tiptapText = (node) => (node.content ?? []).map((n) => n.text).join('');
const tiptapSource = (text) => ({ type: 'rawHtml', content: [{ type: 'text', text }] });

function tiptapCode(T) {
  return T.CodeBlockLowlight.extend({
    addNodeView: () => (props) => (/^(mermaid|mmd)$/i.test(props.node.attrs.language ?? '') ? tiptapDrawnView(props, tiptapDrawDiagram) : null),
  }).configure({ lowlight: T.createLowlight(T.common) });
}

function tiptapHtmlToken(token) {
  const raw = String(token.raw ?? token.text ?? '');
  if (token.block) return tiptapSource(raw.replace(/\s+$/, ''));
  if (/^<br\s*\/?>$/i.test(raw.trim())) return { type: 'hardBreak' };
  return { type: 'text', text: raw, marks: [{ type: 'rawInline' }] };
}

function tiptapRawInline(T) {
  return T.Mark.create({
    name: 'rawInline',
    code: true,
    inclusive: false,
    parseHTML: () => [{ tag: 'span[data-raw-inline]' }],
    renderHTML: () => ['span', { 'data-raw-inline': '' }, 0],
    renderMarkdown: (node, helpers) => helpers.renderChildren(node.content),
  });
}

const TIPTAP_BUBBLE = [
  { key: 'bold', label: 'B', title: 'Bold', run: (c) => c.toggleBold() },
  { key: 'italic', label: 'I', title: 'Italic', run: (c) => c.toggleItalic() },
  { key: 'strike', label: 'S', title: 'Strikethrough', run: (c) => c.toggleStrike() },
  { key: 'code', label: '</>', title: 'Inline code', run: (c) => c.toggleCode() },
  { key: 'link', label: 'Link', title: 'Link' },
  { key: 'heading', attrs: { level: 2 }, label: 'H2', title: 'Heading', run: (c) => c.toggleHeading({ level: 2 }) },
  { key: 'blockquote', label: '❝', title: 'Quote', run: (c) => c.toggleBlockquote() },
  { key: 'bulletList', label: '•', title: 'Bullet list', run: (c) => c.toggleBulletList() },
  { key: 'taskList', label: '☐', title: 'Task list', run: (c) => c.toggleTaskList() },
];

function tiptapBubble() {
  const bar = el('div', { class: 'wv-bubble', role: 'toolbar', 'aria-label': 'Format' });
  let tt = null;
  const buttons = TIPTAP_BUBBLE.map((b) => el('button', {
    type: 'button',
    class: 'wv-bubble-btn',
    title: b.title,
    'aria-label': b.title,
    'data-mark': b.key,
    onmousedown: (e) => e.preventDefault(),
    onclick: () => (b.run ? b.run(tt.chain().focus()).run() : askLink()),
  }, b.label));
  const refresh = () => {
    if (!tt) return;
    TIPTAP_BUBBLE.forEach((b, i) => buttons[i].classList.toggle('on', tt.isActive(b.key, b.attrs)));
  };
  const askLink = () => {
    if (tt.isActive('link')) return tt.chain().focus().extendMarkRange('link').unsetLink().run();
    const input = el('input', { class: 'wv-bubble-link', type: 'url', placeholder: 'Paste a link, then Return', 'aria-label': 'Link address' });
    input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        const href = input.value.trim();
        bar.replaceChildren(...buttons);
        if (href) tt.chain().focus().extendMarkRange('link').setLink({ href }).run();
        else tt.commands.focus();
      } else if (e.key === 'Escape') {
        e.preventDefault();
        bar.replaceChildren(...buttons);
        tt.commands.focus();
      }
    });
    bar.replaceChildren(input);
    input.focus();
  };
  bar.append(...buttons);
  return {
    el: bar,
    bind: (editor) => {
      tt = editor;
      editor.on('selectionUpdate', refresh);
      editor.on('transaction', refresh);
    },
  };
}

function tiptapGrip() {
  const grip = el('div', { class: 'wv-drag', title: 'Drag to move', 'aria-hidden': 'true' });
  grip.innerHTML = '<svg viewBox="0 0 10 16" width="10" height="16"><circle cx="2.5" cy="3" r="1.3"/><circle cx="7.5" cy="3" r="1.3"/><circle cx="2.5" cy="8" r="1.3"/><circle cx="7.5" cy="8" r="1.3"/><circle cx="2.5" cy="13" r="1.3"/><circle cx="7.5" cy="13" r="1.3"/></svg>';
  return grip;
}

const tiptapBlock = (node) => (node.type === 'image' ? { type: 'paragraph', content: [node] }
  : node.content && !/^(paragraph|heading)$/.test(node.type) ? { ...node, content: node.content.map(tiptapBlock) } : node);

function tiptapUnits(md, source) {
  const tokens = md.instance.lexer(source);
  const defs = tokens.filter((t) => t.type === 'def' && !t.raw.trimStart().startsWith('[^')).map((t) => t.raw.trim()).join('\n');
  const units = [];
  let at = 0;
  for (const t of tokens) {
    const raw = t.raw.replace(/\s+$/, '');
    if (t.type !== 'space' && raw) {
      const nodes = t.type === 'def' ? [{ type: 'paragraph', content: [{ type: 'text', text: raw }] }]
        : md.parse(defs ? `${raw}\n\n${defs}` : raw).content ?? [];
      while (nodes.length && nodes.at(-1).type === 'paragraph' && !nodes.at(-1).content?.length) nodes.pop();
      if (!nodes.length) nodes.push(tiptapSource(raw));
      units.push({ from: at, to: at + raw.length, nodes: nodes.map(tiptapBlock) });
    }
    at += t.raw.length;
  }
  return units;
}

const tiptapInline = (name, opens, whole, type) => ({
  name,
  level: 'inline',
  start: (src) => { const at = src.indexOf(opens); return at < 0 ? undefined : at; },
  tokenizer: (src) => { const raw = src.match(whole)?.[0]; return raw ? { type, raw, text: raw } : undefined; },
});
const TIPTAP_REF = /\[\[[^[\]\n]+\]\]/;
const TIPTAP_MATH = /\$\$[^]+?\$\$|\$(?![\s\d$])(?:[^$\\\n]|\\.)*?(?<!\s)\$(?!\d)/;
const TIPTAP_AS_TYPED = new RegExp(`(${TIPTAP_REF.source}|${TIPTAP_MATH.source})`);
const TIPTAP_INLINE = [
  tiptapInline('weaveReference', '[[', new RegExp(`^${TIPTAP_REF.source}`), 'text'),
  tiptapInline('weaveMath', '$', new RegExp(`^(?:${TIPTAP_MATH.source})`), 'html'),
  tiptapInline('weaveDollar', '\\$', /^\\\$/, 'html'),
  {
    name: 'weaveMathBlock',
    level: 'block',
    start: (src) => src.match(/^\$\$[ \t]*$/m)?.index,
    tokenizer: (src) => {
      const raw = src.match(/^\$\$[ \t]*\n[^]+?\n?\$\$[ \t]*(?=\n|$)/)?.[0];
      return raw ? { type: 'paragraph', raw, text: raw, tokens: [{ type: 'html', raw, text: raw }] } : undefined;
    },
  },
];

let katexLoading = null;
function loadKatex() {
  katexLoading ??= (() => {
    const css = el('link', { rel: 'stylesheet', href: `${editorBase('vditor')}/dist/js/katex/katex.min.css` });
    document.head.append(css);
    return Promise.all([
      new Promise((ok, fail) => { css.addEventListener('load', ok); css.addEventListener('error', fail); }),
      loadDrawer('katex/katex.min.js').then(() => loadDrawer('katex/mhchem.min.js')),
    ]);
  })();
  return katexLoading;
}

const TIPTAP_TAG = /^<(kbd|sub|sup|mark|ins|del|small|b|i|u|s|em|strong|code|samp|var|q|cite)>[^<>]+<\/\1>$/i;
const TIPTAP_NOTE = /\[\^([^\]\s]+)\]/g;
const TIPTAP_NOTE_TEXT = /^\[\^([^\]\s]+)\]:[ \t]?/;
const TIPTAP_CALLOUT = /^\[!(note|tip|important|warning|caution)\][ \t]*([^\n\ufffc]*)[\n\ufffc]?/i;
const TIPTAP_CALLOUTS = {
  note: ['blue', 'info'], tip: ['green', 'lightbulb'], important: ['purple', 'star'], warning: ['amber', 'triangle-alert'], caution: ['red', 'circle-alert'],
};
const tiptapLine = (block) => block.textBetween(0, block.content.size, undefined, '\ufffc');

function tiptapFootnotes(doc) {
  const lines = [];
  doc.descendants((node) => {
    if (node.isTextblock && !node.type.spec.code) lines.push(tiptapLine(node));
    return !node.isTextblock;
  });
  const texts = new Map();
  for (const line of lines) {
    const note = line.match(TIPTAP_NOTE_TEXT);
    if (note) texts.set(note[1], line.slice(note[0].length));
  }
  const cited = texts.size ? lines.flatMap((line) => [...line.replace(TIPTAP_NOTE_TEXT, '').matchAll(TIPTAP_NOTE)].map((m) => m[1])) : [];
  const order = [...new Set([...cited.filter((name) => texts.has(name)), ...texts.keys()])];
  return { texts, numberOf: (name) => order.indexOf(name) + 1 };
}

function tiptapDrawnText(T) {
  const key = new T.PluginKey('weave-drawn-text');
  let editing = null;
  let ready = false;
  const math = (source) => {
    const block = source.startsWith('$$');
    const box = el('span', { class: block ? 'wv-math wv-math-block' : 'wv-math' });
    const tex = source.slice(block ? 2 : 1, block ? -2 : -1);
    box.append(...tiptapParsed(window.katex.renderToString(tex, { displayMode: block, throwOnError: false })).childNodes);
    return box;
  };
  const wake = () => loadKatex().then(() => {
    if (ready || !editing) return;
    ready = true;
    editing.dispatch(editing.state.tr.setMeta(key, 'math'));
  }, () => {});
  const decorate = (state) => {
    const { from: a, to: b } = state.selection;
    const focused = key.getState(state);
    const decos = [];
    const draw = (from, to, name, make) => {
      if (focused && a <= to && b >= from) return;
      decos.push(T.Decoration.widget(from, (view, getPos) => {
        const box = make();
        box.contentEditable = 'false';
        box.addEventListener('mousedown', (e) => {
          if (!view.editable || e.button !== 0) return;
          e.preventDefault();
          view.focus();
          view.dispatch(view.state.tr.setSelection(T.TextSelection.create(view.state.doc, getPos() + 1)));
        });
        return box;
      }, { side: -1, key: name, ignoreSelection: true }), T.Decoration.inline(from, to, { class: 'wv-ref-src' }));
    };
    const { texts, numberOf } = tiptapFootnotes(state.doc);
    const drawCallout = (quote, pos) => {
      const found = quote.firstChild.isTextblock && tiptapLine(quote.firstChild).match(TIPTAP_CALLOUT);
      if (!found) return;
      const kind = found[1].toLowerCase();
      const [hue, icon] = TIPTAP_CALLOUTS[kind];
      const title = found[2];
      const from = pos + 2;
      const to = from + (title ? found[0].indexOf(title, 3) : found[0].length);
      decos.push(T.Decoration.node(pos, pos + quote.nodeSize, { class: `wv-callout hue-${hue}` }));
      if (title) decos.push(T.Decoration.inline(to, to + title.length, { class: 'wv-callout-title' }));
      draw(from, to, `wv-callout:${kind}:${!!title}`, () => el('span', { class: title ? 'wv-callout-name' : 'wv-callout-name wv-callout-alone' },
        iconEl(`lucide:${icon}`, 'wv-icon'), title ? null : kind[0].toUpperCase() + kind.slice(1)));
    };
    const drawText = (child, at, start) => {
      if (!child.isText || child.marks.some((m) => m.type.name === 'code')) return;
      const { text } = child;
      const raw = child.marks.some((m) => m.type.name === 'rawInline');
      if (raw && TIPTAP_TAG.test(text)) {
        draw(at, at + text.length, `tag:${text}`, () => {
          const tag = tiptapParsed(text).firstElementChild;
          return el(tag.localName, { class: 'wv-tag' }, tag.textContent);
        });
      }
      if (raw && !text.startsWith('$')) return;
      for (const { 0: source, index } of text.matchAll(new RegExp(TIPTAP_MATH.source, 'g'))) {
        if (ready) draw(at + index, at + index + source.length, `math:${source}`, () => math(source));
        else wake();
      }
      for (const { 0: source, 1: name, index } of text.matchAll(TIPTAP_NOTE)) {
        if (!texts.has(name) || (at + index === start && texts.has(name) && TIPTAP_NOTE_TEXT.test(text))) continue;
        draw(at + index, at + index + source.length, `ref:${numberOf(name)}:${texts.get(name)}`, () => el('sup', { class: 'wv-note', title: texts.get(name) }, String(numberOf(name))));
      }
    };
    state.doc.descendants((node, pos) => {
      if (node.type.spec.code) return false;
      if (node.type.name === 'blockquote') drawCallout(node, pos);
      if (!node.isTextblock) return true;
      const note = tiptapLine(node).match(TIPTAP_NOTE_TEXT);
      if (note) draw(pos + 1, pos + 1 + note[0].length, `note:${numberOf(note[1])}`, () => el('span', { class: 'wv-note' }, `${numberOf(note[1])}.`));
      node.forEach((child, offset) => drawText(child, pos + 1 + offset, pos + 1));
      return false;
    });
    return T.DecorationSet.create(state.doc, decos);
  };
  return new T.Plugin({
    key,
    state: { init: () => false, apply: (tr, focused) => (tr.getMeta('focus') ? true : tr.getMeta('blur') ? false : focused) },
    props: { decorations: decorate },
    view: (view) => { editing = view; return { destroy: () => { editing = null; } }; },
  });
}

function tiptapReader(md) {
  md.instance.setOptions({ extensions: undefined });
  md.instance.use({ extensions: TIPTAP_INLINE });
  md.registerTokenizer(md.extensions.find((e) => e.name === 'table').config.markdownTokenizer);
  md.parseHTMLToken = tiptapHtmlToken;
  md.parseListToken = (list) => {
    const groups = [];
    for (const item of list.items) {
      const bare = item.task ? null : item.tokens[0]?.text?.match(/^\[([ xX])\]\s*$/);
      const checked = bare ? bare[1] !== ' ' : !!item.checked;
      const task = !list.ordered && (!!item.task || !!bare);
      if (groups.at(-1)?.task !== task) groups.push({ task, items: [] });
      const content = item.tokens.slice(task && bare ? 1 : 0).flatMap((t) => (t.type === 'text' ? { type: 'paragraph', content: md.parseInlineTokens(t.tokens ?? [t]) }
        : t.type === 'checkbox' || t.type === 'space' ? [] : md.parseTokens([t], true)));
      if (content[0]?.type !== 'paragraph') content.unshift({ type: 'paragraph', content: [] });
      if (list.ordered && item.task) content[0].content = [{ type: 'text', text: `[${checked ? 'x' : ' '}] ` }, ...content[0].content];
      groups.at(-1).items.push(task ? { type: 'taskItem', attrs: { checked }, content } : { type: 'listItem', content });
    }
    return groups.map(({ task, items }) => (task ? { type: 'taskList', content: items }
      : list.ordered ? { type: 'orderedList', attrs: { start: Number(list.start) }, content: items }
        : { type: 'bulletList', content: items }));
  };
}

const tiptapEntity = (m, name) => ({ gt: '>', lt: '<', amp: '&' })[name];
const TIPTAP_PLAIN = [
  [/\\([\\_~[\]*`])/g, (m, mark) => mark, 0],
  [/\\([\\~[\]]|(?<=[A-Za-z0-9]\\)_(?=[A-Za-z0-9]))/g, (m, mark) => mark],
  [/&(gt|lt|amp);/g, tiptapEntity],
  [/\[((?:https?:\/\/|mailto:)?)([^\]\s]+)\]\((?:https?:\/\/|mailto:)?\2\)/g, (m, scheme, rest) => scheme + rest],
  [/(?<=^ *(?:[-*+]|\d+[.)])(?: \[[ x]\])? )&nbsp;$/gm, () => ''],
  [/^\|[ :|-]+\|$/gm, (row) => row.replace(/-{4,}/g, '---')],
  [/(?<=\S) {2,}(?=\|)/g, () => ' '],
];
const tiptapJoinItem = (text) => text.replace(/(?<=^ *(?:[-*+]|\d+\.)(?: \[[ x]\])? )\n+ +(?=\S)/gm, '');

function tiptapPlainer(text, same, [pattern, plain, tries = 60]) {
  const all = text.replace(pattern, plain);
  if (all === text || same(all)) return all;
  let out = text;
  for (const m of [...text.matchAll(pattern)].slice(0, tries).reverse()) {
    const next = out.slice(0, m.index) + plain(...m) + out.slice(m.index + m[0].length);
    if (same(next)) out = next;
  }
  return out;
}

function tiptapWrapped(list) {
  return (list.content ?? []).map((item, i) => {
    const pad = ' '.repeat(list.type === 'orderedList' ? `${(list.attrs?.start ?? 1) + i}. `.length : 2);
    const [lead, ...rest] = item.content;
    return { ...item, content: [{ ...lead, content: lead.content?.map((n) => (n.type === 'text' ? { ...n, text: n.text.replace(/\n/g, `\n${pad}`) } : n)) }, ...rest] };
  });
}

function tiptapVerbatim(node) {
  if (node.type === 'bulletList' || node.type === 'orderedList') return { ...node, content: tiptapWrapped(node).map(tiptapVerbatim) };
  if (node.type === 'codeBlock') {
    const code = tiptapText(node);
    const fence = '`'.repeat(Math.max(3, ...(code.match(/`+/g) ?? []).map((run) => run.length + 1)));
    return tiptapSource(`${fence}${node.attrs?.language ?? ''}\n${code}\n${fence}`);
  }
  if (node.type === 'text' && node.marks?.some((m) => m.type === 'code')) {
    const runs = new Set((node.text.match(/`+/g) ?? []).map((run) => run.length));
    let ticks = 1;
    while (runs.has(ticks)) ticks++;
    const fence = '`'.repeat(ticks);
    const pad = /^`|`$/.test(node.text) || (/^ [^]* $/.test(node.text) && node.text.trim()) ? ' ' : '';
    return { ...node, text: fence + pad + node.text + pad + fence, marks: node.marks.map((m) => (m.type === 'code' ? { type: 'rawInline' } : m)) };
  }
  if (node.type === 'text' && !node.marks?.some((m) => m.type === 'rawInline')) {
    return node.text.split(TIPTAP_AS_TYPED).filter(Boolean).map((text) => (text.match(TIPTAP_AS_TYPED)?.[0] === text
      ? { ...node, text, marks: [...node.marks ?? [], { type: 'rawInline' }] } : { ...node, text }));
  }
  return node.content && node.type !== 'rawHtml' ? { ...node, content: node.content.flatMap(tiptapVerbatim) } : node;
}

function tiptapNodeText(md, clean) {
  const kept = new WeakMap();
  const read = (text) => tiptapUnits(md, text).flatMap((u) => u.nodes);
  const reads = (text, node) => {
    const [only, more] = read(text);
    try { return !more && !!only && node.type.schema.nodeFromJSON(only).eq(node); } catch { return false; }
  };
  return (node) => {
    if (kept.has(node)) return kept.get(node);
    let out = clean(md.serialize({ type: 'doc', content: [tiptapVerbatim(node.toJSON())] })).replace(/^\n+|\n+$/g, '');
    if (node.type.name === 'heading' && node.attrs.level < 3 && out.includes('\n')) out = `${out.replace(/^#+ /, '')}\n${node.attrs.level === 1 ? '===' : '---'}`;
    if (node.type.name !== 'codeBlock' && node.type.name !== 'rawHtml') {
      const joined = tiptapJoinItem(out);
      if (joined !== out && reads(joined, node)) out = joined;
      const exact = reads(out, node);
      const want = exact ? null : JSON.stringify(read(out));
      const same = (next) => (exact ? reads(next, node) : JSON.stringify(read(next)) === want);
      for (const rule of TIPTAP_PLAIN) out = tiptapPlainer(out, same, rule);
    }
    kept.set(node, out);
    return out;
  };
}

function tiptapSourceKeeper(tt, source, parsed, textOf) {
  const blocksOf = (doc) => {
    const out = [];
    doc.forEach((n) => out.push(n));
    while (out.length && out.at(-1).type.name === 'paragraph' && !out.at(-1).content.size) out.pop();
    return out;
  };
  const text = source.replace(/\r\n|\r/g, '\n');
  const was = blocksOf(tt.state.doc);
  const units = parsed.reduce((n, u) => n + u.nodes.length, 0) === was.length ? parsed : [];
  const alike = (a, b) => a.eq(b) || (a.type === b.type && textOf(a) === textOf(b));
  return (next) => {
    const now = blocksOf(next);
    let head = 0;
    while (head < was.length && head < now.length && alike(was[head], now[head])) head++;
    let tail = 0;
    while (tail < was.length - head && tail < now.length - head && alike(was[was.length - 1 - tail], now[now.length - 1 - tail])) tail++;
    if (head === was.length && head === now.length) return source;
    const n = was.length - head - tail;
    const m = now.length - head - tail;
    const lcs = Array.from({ length: n + 1 }, () => new Uint32Array(m + 1));
    for (let i = n - 1; i >= 0; i--) {
      for (let j = m - 1; j >= 0; j--) {
        lcs[i][j] = alike(was[head + i], now[head + j]) ? lcs[i + 1][j + 1] + 1 : Math.max(lcs[i + 1][j], lcs[i][j + 1]);
      }
    }
    const matchOf = new Int32Array(was.length).fill(-1);
    for (let i = 0; i < head; i++) matchOf[i] = i;
    for (let i = 1; i <= tail; i++) matchOf[was.length - i] = now.length - i;
    for (let i = 0, j = 0; i < n && j < m;) {
      if (alike(was[head + i], now[head + j]) && lcs[i][j] === lcs[i + 1][j + 1] + 1) { matchOf[head + i] = head + j; i++; j++; }
      else if (lcs[i + 1][j] >= lcs[i][j + 1]) i++;
      else j++;
    }
    const keptAt = new Map();
    let first = 0;
    units.forEach((u, k) => {
      const start = matchOf[first];
      let whole = start >= 0;
      for (let c = 1; whole && c < u.nodes.length; c++) whole = matchOf[first + c] === start + c;
      if (whole) keptAt.set(start, k);
      first += u.nodes.length;
    });
    const pieces = [];
    for (let j = 0; j < now.length;) {
      const k = keptAt.get(j);
      const piece = k === undefined ? textOf(now[j]) : text.slice(units[k].from, units[k].to);
      if (piece) pieces.push({ unit: k, text: piece });
      j += k === undefined ? 1 : units[k].nodes.length;
    }
    let out = '';
    pieces.forEach((p, i) => {
      const prev = pieces[i - 1];
      if (i) out += prev.unit !== undefined && p.unit === prev.unit + 1 ? text.slice(units[prev.unit].to, units[p.unit].from) : '\n\n';
      else if (p.unit === 0) out += text.slice(0, units[0].from);
      out += p.text;
    });
    const last = pieces.at(-1);
    if (!last) return '';
    return out + (last.unit === units.length - 1 ? text.slice(units.at(-1).to) || '\n' : '\n');
  };
}

function tiptapPasteMarkdown(tt, view, e) {
  const text = e.clipboardData?.getData('text/plain');
  if (!text?.trim().includes('\n') || e.clipboardData.getData('text/html') || view.state.selection.$from.parent.type.spec.code) return false;
  const content = tiptapUnits(tt.markdown, text).flatMap((u) => u.nodes);
  if (!content.length) return false;
  const doc = view.state.schema.nodeFromJSON({ type: 'doc', content });
  const open = (node) => (node.type.name === 'paragraph' ? 1 : 0);
  view.dispatch(view.state.tr.replaceSelection(doc.slice(open(doc.firstChild), doc.content.size - open(doc.lastChild))));
  tt.commands.focus(view.state.selection.to);
  return true;
}

function tiptapTaskTyping(T) {
  return new T.InputRule({
    find: /^\[([ xX]?)\]\s$/,
    handler: ({ state, range, match }) => {
      const { tr, schema: { nodes } } = state;
      const { $from } = state.selection;
      const depth = $from.depth - 2;
      if (depth < 1 || $from.node(depth).type !== nodes.bulletList || $from.index(depth + 1)) return null;
      const list = $from.node(depth);
      const at = $from.index(depth);
      const start = $from.before(depth);
      const line = $from.parent;
      const item = $from.node(depth + 1).content.replaceChild(0, line.cut(range.to - $from.start()));
      const task = nodes.taskList.create(null, nodes.taskItem.create({ checked: /x/i.test(match[1]) }, item));
      const above = at ? [list.copy(list.content.cutByIndex(0, at))] : [];
      const below = at + 1 < list.childCount ? [list.copy(list.content.cutByIndex(at + 1))] : [];
      tr.replaceWith(start, start + list.nodeSize, [...above, task, ...below]);
      tr.setSelection(T.TextSelection.create(tr.doc, start + (above[0]?.nodeSize ?? 0) + 3));
    },
  });
}

const TIPTAP_STOCK = { code: { excludes: '' }, paragraph: { whitespace: 'pre' }, heading: { whitespace: 'pre' } };

function tiptapJoinLines(html) {
  if (html.includes('data-pm-slice')) return html;
  const { body } = new DOMParser().parseFromString(html, 'text/html');
  const walker = document.createTreeWalker(body, NodeFilter.SHOW_TEXT);
  while (walker.nextNode()) {
    if (!walker.currentNode.parentElement.closest('pre, textarea')) walker.currentNode.nodeValue = walker.currentNode.nodeValue.replace(/[ \t\r\n]+/g, ' ');
  }
  return body.innerHTML;
}

function mountTiptapEditor(host, { value, entityId, label = 'Document', placeholder, onInput: hand, onBlur, autoFocus, readOnly = false }) {
  const T = globalThis.WeaveTiptap;
  const stored = (v) => globalThis.WeaveEditorLib.normalizeTaskBoxes(crepeMarkdown(v));
  const root = document.createElement('div');
  root.className = 'wv-tiptap';
  host.append(root);
  const marksKey = new T.PluginKey('weave-block-marks');
  const bubble = tiptapBubble();
  let handed = value ?? '';
  let units = [];
  let keep = null;
  let editor = null;
  const pickFiles = () => {
    const input = el('input', { type: 'file', multiple: true, hidden: true });
    input.addEventListener('change', () => { if (input.files?.length) uploadDocFiles(input.files, entityId, () => editor, hand, host); input.remove(); });
    document.body.append(input);
    input.click();
  };
  const tt = new T.Editor({
    element: root,
    editable: !readOnly,
    injectCSS: false,
    editorProps: {
      attributes: { 'aria-label': label, 'aria-multiline': 'true' },
      handlePaste: (view, e) => tiptapPasteMarkdown(tt, view, e),
      transformPastedHTML: tiptapJoinLines,
    },
    content: '',
    extensions: [
      T.StarterKit.extend({
        addExtensions() { return this.parent().map((e) => (TIPTAP_STOCK[e.name] ? e.extend(TIPTAP_STOCK[e.name]) : e)); },
      }).configure({ codeBlock: false, link: { openOnClick: false, autolink: true } }),
      tiptapCode(T),
      T.TaskList,
      T.TaskItem.configure({ nested: true }),
      T.TableKit.configure({ table: { resizable: false } }),
      T.Image.configure({ inline: true }),
      T.Placeholder.configure({ placeholder: placeholder ?? '' }),
      T.Markdown,
      tiptapRawHtml(T),
      tiptapRawInline(T),
      T.BubbleMenu.configure({
        element: bubble.el,
        shouldShow: ({ editor: ed, state }) => ed.isEditable && !state.selection.empty && !state.selection.node,
      }),
      T.DragHandle.configure({ render: tiptapGrip }),
      tiptapSlash(T, pickFiles),
      T.Extension.create({
        name: 'weavePlugins',
        onBeforeCreate() {
          tiptapReader(this.editor.markdown);
          units = tiptapUnits(this.editor.markdown, handed);
          this.editor.options.content = { type: 'doc', content: units.flatMap((u) => u.nodes) };
        },
        addInputRules: () => [tiptapTaskTyping(T)],
        addProseMirrorPlugins: () => [referencesPlugin(T), tiptapDrawnText(T), blockMarksPlugin(T, marksKey), holdScrollPlugin(T, host)],
      }),
    ],
  });
  bubble.bind(tt);
  const textOf = tiptapNodeText(tt.markdown, stored);
  keep = tiptapSourceKeeper(tt, handed, units, textOf);
  const current = () => keep(tt.state.doc);
  const push = () => {
    const v = current();
    if (v !== handed) { handed = v; hand(v); }
  };
  tt.on('update', push);
  if (onBlur) tt.on('blur', () => onBlur());
  editor = {
    tiptap: tt,
    getValue: current,
    setValue: (md) => {
      handed = md;
      units = tiptapUnits(tt.markdown, md);
      tt.commands.setContent({ type: 'doc', content: units.flatMap((u) => u.nodes) }, { emitUpdate: false });
      keep = tiptapSourceKeeper(tt, md, units, textOf);
    },
    insertValue: (md) => {
      tt.chain().focus().insertContent(tiptapUnits(tt.markdown, md).flatMap((u) => u.nodes)).run();
      const { selection, doc } = tt.state;
      if (selection.node) tt.view.dispatch(tt.state.tr.setSelection(T.TextSelection.near(doc.resolve(selection.to))));
    },
    focus: () => tt.commands.focus(),
    setTheme: () => tiptapRetheme(tt),
    destroy: () => { liveEditors.delete(editor); tt.destroy(); bubble.el.remove(); root.remove(); },
  };
  root.weaveMarkBlocks = (marks) => {
    const now = marksKey.getState(tt.state);
    if (now.length === marks.length && now.every((m, i) => m === marks[i])) return;
    tt.view.dispatch(tt.state.tr.setMeta(marksKey, marks));
  };
  wireDocMount(editor, { host, root, entityId, hand, readOnly, pull: push });
  if (!readOnly) attachFileTools(host, editor, hand);
  queueMicrotask(() => {
    scheduleDecorFor(host);
    if (autoFocus && !readOnly) tt.commands.focus('end');
  });
  return editor;
}
