#!/usr/bin/env node
// decklet model-contract validator — pure Node, no browser. Agents run this before create/verify.
//        node bin/validate.mjs --suggest "three numbers with movement"   the top five layouts and templates for that content
// usage: node bin/validate.mjs model.json [--style style.json] [--strict] [--json]     (--strict: warnings fail too; --json: the coded diagnostics on stdout)
//        node bin/validate.mjs --layouts                                      (print the layout library catalogue)
//        node bin/validate.mjs --templates                                    (print the template library: id · keys · samples)
//        node bin/validate.mjs --icons                                        (print the icon names)
//   --style: the same style.json create() will build with — text fit is only meaningful against the scale the deck will wear
// library: import {validate, mergeStyle, ROLES} from './validate.mjs'  →  {ok, errors:[…], warnings:[…]}
import fs from 'node:fs';
import {LIBRARY, libraryFor, catalogue, DENSITY, densityReport, FOOT} from '../lib/layouts.mjs';
import {TEMPLATE, templateKeys, fillErrors, expandTemplates, templateCatalogue} from '../lib/templates.mjs';
import {ICONS, iconNames, expandIcons} from '../lib/icons.mjs';
import {checkChart, expandCharts} from '../lib/chart.mjs';
import {stampIds} from '../lib/edits.mjs';
import {PLATES, isLogoRow, logoGeom} from '../lib/logo.mjs';
import {isMain} from '../lib/is-main.mjs';
import {suggest} from '../lib/suggest.mjs';
import {STYLES as CSTYLES, isConnector, route, gapOf, strokeOf} from '../lib/connector.mjs';

export const ROLES = ['Title', 'Supertitle', 'H1', 'H2', 'Body', 'Caption', 'Label', 'Stat'];
// the KPI allowance: `Stat2` is an OPTIONAL ninth role — a second, smaller stat size for tiles, so a hero "63%" and a card
// "$1.2M" stop wearing one size (or one of them lying as H1). Derived from Stat at 0.6 only when a deck uses it and its
// style does not define it; the eight-role scale, the template and every existing deck are untouched.
export const OPTIONAL = ['Stat2'];
export const kpiRole = stat => ({...stat, size: Math.round(stat.size * 0.6), ...(stat.lh != null ? {lh: Math.round(stat.lh * 0.6)} : {}), ...(stat.ls != null ? {ls: +(stat.ls * 0.6).toFixed(2)} : {})});
const usesStat2 = deck => [...Object.values(deck.slots || {}), ...Object.values(deck.layouts || {}).flatMap(l => Object.values(l || {})), ...(deck.master || []),
  ...(deck.slides || []).flatMap(s => (s && s.els) || [])].some(r => r && r.role === 'Stat2');
// fill the derived Stat2 into a deck that asks for it — create() and the validate CLI both run this, so they agree
export function fillKpi(deck) {
  const R = deck.styles && deck.styles.roles;
  if (R && R.Stat && !R.Stat2 && usesStat2(deck)) R.Stat2 = kpiRole(R.Stat);
  return deck;
}
export const ANIMS = ['rise', 'fade', 'pop', 'wipe'];   // entrance motion on slide entry — the engine ignores anything else
// page-size presets of ONE model space: canvas size + print page (named sizes only — Safari ignores px @page sizes).
// The table lives here, the lower half of the pair, because create() imports this module: create re-exports it, so
// `import {create, FORMAT} from './create.mjs'` still reads the same object and the two can never hold different numbers.
export const FORMAT = {
  'slides':          {w: 960,  h: 540,  page: 'letter'},   // 16:9 — or 1600×900 via --space
  'carousel':        {w: 1080, h: 1080, page: 'letter'},   // 1:1   (experimental — see README)
  'carousel-4x5':    {w: 1080, h: 1350, page: 'letter'},   // 4:5   (experimental)
  'document-letter': {w: 816,  h: 1056, page: 'letter'},   // 8.5×11in at 96dpi — print zoom is exactly 1 (experimental)
  'document-a4':     {w: 794,  h: 1123, page: 'a4'},       // 210×297mm at 96dpi — print zoom is exactly 1 (experimental)
  // ROADMAP D1 presets. Every library layout and template is cut for 16:9, so on these canvases they render stretched until D2
  // (aspect-aware composition) lands — validate says so per slide; draw free rows or define the deck's own layouts.
  'slides-4x3':      {w: 960,  h: 720,  page: 'letter'},   // 4:3   (experimental)
  'story':           {w: 1080, h: 1920, page: 'letter'},   // 9:16  (experimental)
  'document-letter-landscape': {w: 1056, h: 816, page: 'letter-landscape'}, // zoom 1 (experimental; Safari prints Letter portrait — use bin/pdf.mjs)
  'document-a4-landscape':     {w: 1123, h: 794, page: 'a4-landscape'},     // zoom 1 (experimental; same Safari caveat)
  'poster-a3':       {w: 1123, h: 1587, page: 'a3'},       // 297×420mm at 96dpi, zoom 1 (experimental)
};
export const FORMATS = Object.keys(FORMAT);
// The canvas a deck will wear: --space wins, then the model's own w/h, then the named format's preset. create() resolves
// with fallback 'slides' (a model that names nothing still builds 16:9); validate resolves with no fallback, so a model
// naming neither format nor w/h is reported instead of silently sized. ONE resolver — validate can never measure text fit
// against a canvas create would not build. (ROADMAP U1.1)
export function resolveCanvas(deck, {format, space, fallback} = {}) {
  const fmt = format || deck.format || fallback || null;
  const preset = fmt ? FORMAT[fmt] || null : null;
  let w = deck.w, h = deck.h;
  if (space) [w, h] = space.split('x').map(Number);
  if ((w == null || h == null) && preset) ({w, h} = preset);
  return {format: fmt, page: preset ? preset.page : deck.page, w, h};
}
export const PAGES = ['letter', 'a4', 'letter-landscape', 'a4-landscape', 'a3'];   // named @page sizes the runtime knows (template PAGES)
export const ARROWS = ['start', 'end', 'both'];          // WHICH ends carry a head
export const HEADS = ['triangle', 'chevron', 'dot', 'bar'];   // WHAT is drawn there row
export const IMGSRC = /^(data:|#)/;                      // an image source: an inline data: URI, or '#id' into deck.assets
export const HREF = /^(https?:|mailto:)/i;               // href is model content: navigable schemes only, never javascript:/data:
// an href may point INTO the deck: '#7' (1-based slide number) or '#<slide id>'. slideNo resolves it to the slide number, 0 when
// it names no slide. A slide with no id yet resolves as the id create WILL stamp (the same stampIds, on a throwaway copy), so a
// raw model.json can say '#s2' before it is ever built. (ROADMAP V3.1 / V3.3)
const slideIds = deck => stampIds({slides: (Array.isArray(deck.slides) ? deck.slides : []).filter(s => s && typeof s === 'object').map(s => ({id: s.id}))}).slides.map(s => s.id);
export const slideNo = (deck, u) => { const t = String(u).trim().slice(1), n = +t, ids = slideIds(deck); if (/^\d+$/.test(t)) return n >= 1 && n <= ids.length ? n : 0; return ids.indexOf(t) + 1; };
const hrefErr = (deck, u) => { u = String(u).trim(); if (u[0] === '#') return slideNo(deck, u) ? '' : `names no slide (${slideIds(deck).length} slides: ${slideIds(deck).join(', ')})`; return HREF.test(u) ? '' : 'must be http, https, mailto or #slide'; };
const runHrefs = html => [...String(html || '').matchAll(/<a\b[^>]*\bhref\s*=\s*["']([^"']*)["']/gi)].map(m => m[1].trim());
// every link in the deck, in slide + row order, with where an in-deck target lands (to: slide number, null for an outward link)
export const linksOf = deck => (Array.isArray(deck.slides) ? deck.slides : []).flatMap((s, si) => (Array.isArray(s && s.els) ? s.els : []).flatMap((r, ri) =>
  [...(r && r.href != null ? [String(r.href).trim()] : []), ...runHrefs(r && r.html)].map(href => ({slide: si + 1, row: (r && r.id) || ri, href, to: href[0] === '#' ? slideNo(deck, href) || 0 : null}))));
const LOCKED = ['font', 'size', 'lh', 'ls', 'mono'];          // only a role may set these
const ROLE_REQ = ['font', 'size', 'weight', 'color'];   // lh is strongly recommended; null = browser-normal leading (what import-html emits for line-height:normal)
const isNum = v => typeof v === 'number' && Number.isFinite(v);
const plain = r => (r.text ?? r.html ?? '').replace(/<[^>]+>/g, '');
const isText = r => r.text != null || r.html != null;
// the kinds that are words by design: the coverage gate never asks them for a graphic (any other slide says textOnly: true)
const TEXT_KINDS = new Set(['cover', 'agenda', 'section', 'cover-agenda-rail', 'cover-contents-column', 'cover-agenda-strip', 'statement',
  'cover-front-page', 'cover-contents-page', 'cover-decision', 'cover-title-block', 'cover-presenter-panel', 'cover-margin-notes', 'cover-purpose-ask-footer', 'cover-description-column',
  'cover-description-headline', 'cover-fact-ledger', 'cover-description-card', 'cover-ask-sticker', 'cover-three-bands', 'cover-section-rows', 'cover-two-anchors', 'cover-framed', 'memo', 'letter', 'brief-sheet', 'quote', 'cta', 'end',
  'cover-hero', 'cover-split', 'section-numeral', 'agenda-ruled', 'quote-pull', 'closing-cta', 'logo-cover-lockup']);
export const AGAP = 10;   // `after` air when a row states no gap — the connector's own default air (template AGAP)
// end-to-end span of a connector row; below ~40px a line is an icon stroke (a tick, a cross), not a run between boxes
const connLen = r => { const x0 = r.x ?? 0, y0 = r.y ?? 0, e = r.line ? r.line : r.curve ? [r.curve[4], r.curve[5]] : null;
  return e && isNum(e[0]) && isNum(e[1]) ? Math.hypot(e[0] - x0, e[1] - y0) : 0; };

// style.json → deck: {tokens:{…}, roles:{…}, pad:{…}} — the model's own styles win per key. The ONE merge: create() builds with
// it and validate --style measures text fit against it, so the two scales can never drift apart. Mutates and returns the deck.
export function mergeStyle(deck, style) {
  if (!style) return deck;
  deck.styles = deck.styles || {};
  deck.styles.roles = {...(style.roles || {}), ...(deck.styles.roles || {})};
  deck.styles.pad = {...(style.pad || {}), ...(deck.styles.pad || {})};
  if (deck.styles.gap == null && style.gap != null) deck.styles.gap = style.gap;
  return deck;
}

const BOX_END = ["to: '<row id>' so the engine stops the stroke on the box edge", 'a connector row {from, to, style}'];
export const FIXES = {
  'fit/nowrap-width': ev => [`w: ${ev.need}`, "w: 'auto'", 'shorten the text'],
  'fit/wraps-past-three': () => ['split the slide', 'widen w'],
  'fit/past-right-edge': () => ['right: <px> in place of x', 'narrow w'],
  'air/gap': () => ['move the rows styles.gap apart', 'over: 1 for a deliberate overlay'],
  'air/arrow-end': () => BOX_END,
  'air/touches-box': () => BOX_END,
  'coverage/text-only': () => ['add one graphic: a chart, figure, image or logo group', 'textOnly: true for a words slide'],
  'density/budget': () => ['split the slide', 'cut words'],
  'contract/row-type-override': () => ['use the role that carries that size', 'drop the font/size/lh/ls prop'],
  'assets/monogram-known': () => ['decklet-assets logo <name> --domain <domain>'],
  'entity/named-without-logo': () => ['a logo row for the company within 120px'],
  'entity/prose-without-logo': () => ['a logo row for the company on the slide'],
};

export function validate(deck) {
  const stands = new Set();   // stand-in marks on a draft sheet: one line at the end, not one per row
  const errors = [], warnings = [];
  const diagnostics = [];
  const subjectOf = m => {
    const s = /^slides\[(\d+)\](?:\.els\[(\d+)\])?/.exec(m), k = /^master\[(\d+)\]/.exec(m);
    if (s) { const el = s[2] != null ? +s[2] : null, id = el != null ? deck.slides?.[+s[1]]?.els?.[el]?.id : null;
      return {slide: +s[1] + 1, ...(el != null ? {el} : {}), ...(id ? {id} : {})}; }
    return k ? {master: +k[1], ...(deck.master?.[+k[1]]?.id ? {id: deck.master[+k[1]].id} : {})} : {};
  };
  const report = (list, severity) => (code, m, evidence) => { list.push(m);
    diagnostics.push({code, severity, message: m, subject: subjectOf(m), ...(evidence ? {evidence} : {}), fixes: FIXES[code] ? FIXES[code](evidence || {}) : []}); };
  const E = report(errors, 'error'), Wn = report(warnings, 'warning');
  if (!deck || typeof deck !== 'object') return {ok: false, errors: ['model is not an object'], warnings, diagnostics: [{code: 'contract/model-shape', severity: 'error', message: 'model is not an object', subject: {}, fixes: []}]};
  // the canvas create() will build: an explicit w/h wins, else the named format's preset (U1.1 — the contract's "from format")
  const {w: W, h: H} = resolveCanvas(deck);
  if (deck.format == null && deck.w == null && deck.h == null) E('deck/size', `deck size missing — name a format (${FORMATS.join('|')}), or give deck.w and deck.h as positive numbers`);
  else {
    if (!isNum(W) || W <= 0) E('deck/size', 'deck.w must be a positive number');
    if (!isNum(H) || H <= 0) E('deck/size', 'deck.h must be a positive number');
  }
  if (deck.format && !FORMATS.includes(deck.format)) E('deck/format', `deck.format "${deck.format}" not one of ${FORMATS.join('|')}`);
  if (deck.page && !PAGES.includes(deck.page)) E('deck/page', `deck.page "${deck.page}" must be ${PAGES.join('|')}`);
  // styles.roles — the eight-role strict type scale: every role is a complete treatment; one font+size per role
  // (Title = display size for title/closing-slide headlines; H1 = content-slide title)
  const roles = deck.styles && deck.styles.roles;
  if (!roles || typeof roles !== 'object' || !Object.keys(roles).length) E('style/roles-missing', 'styles.roles missing — every text row needs a role');
  else {
    for (const [name, t] of Object.entries(roles)) {
      if (!ROLES.includes(name) && !OPTIONAL.includes(name)) Wn('style/role-outside-scale', `role "${name}" is outside the eight-role scale (${ROLES.join(', ')})`);
      for (const p of ROLE_REQ) if (t[p] == null) E('style/role-incomplete', `role ${name}: missing ${p}`);
      if (t.size != null && !isNum(t.size)) E('style/role-size', `role ${name}: size must be a number`);
      if (t.cw != null && !(isNum(t.cw) && t.cw > 0 && t.cw < 2)) E('style/role-cw', `role ${name}: cw must be the measured average glyph width in em (0.4–0.75 is normal)`);
    }
    if (Object.keys(roles).filter(n => !OPTIONAL.includes(n)).length > 8) Wn('style/too-many-roles', `${Object.keys(roles).length} roles — more than eight dilutes the scale`);
    if (Object.keys(roles).length && !roles.Body) Wn('style/no-body', 'no Body role — text rows without a role fall back to Body at render time');
  }
  const roleOk = n => !!(roles && (roles[n] || (n === 'Stat2' && roles.Stat)));   // Stat2 resolves from Stat when the style has none
  const roleOf = n => (roles && (roles[n] || (n === 'Stat2' && roles.Stat && kpiRole(roles.Stat)))) || null;
  const cwOf = n => { const t = roleOf(n); return t && isNum(t.cw) ? t.cw : 0.55; };   // em per character; a measured role beats the blanket guess
  const pad = (deck.styles && deck.styles.pad) || {};
  if (deck.styles && deck.styles.gap != null && !(isNum(deck.styles.gap) && deck.styles.gap >= 0)) E('style/gap', 'styles.gap must be a number of px ≥ 0 — the air every row owes its neighbours');
  // slots (deck scope) + layouts
  const checkSlot = (where, name, sl) => {
    if (!sl || typeof sl !== 'object') return E('slot/shape', `${where}.${name}: slot must be an object`);
    for (const p of ['x', 'y', 'w', 'right']) if (sl[p] != null && sl[p] !== 'auto' && !isNum(sl[p])) E('slot/number', `${where}.${name}.${p} must be a number`);
    if (sl.x != null && sl.right != null) E('slot/x-and-right', `${where}.${name}: x and right are exclusive — right anchors the right edge, x the left`);
    if (sl.role && !roleOk(sl.role)) E('slot/unknown-role', `${where}.${name}: role "${sl.role}" not in styles.roles`);
    if (!sl.role && sl.h == null) Wn('slot/no-role', `${where}.${name}: slot has no role — rows bound to it must carry one`);   // a slot with h and no role is paint or media
  };
  for (const [n, sl] of Object.entries(deck.slots || {})) checkSlot('slots', n, sl);
  // template / icon rows that create() could not expand are reported here, then the valid ones expand so the same rows are judged
  // the library's own cut of every layout the slides name, scaled to this canvas — a deck layout that equals it IS the library
  // (merged by create or by the CLI, or copied verbatim), and stretches the same way off 16:9
  const libCut = Array.isArray(deck.slides) ? libraryFor({w: W, h: H, slides: deck.slides.filter(s => s && typeof s === 'object'), layouts: {}}) : {};
  const isLibrary = name => !!libCut[name] && JSON.stringify((deck.layouts || {})[name] ?? libCut[name]) === JSON.stringify(libCut[name]);
  const kinds = [];   // the layout or template each slide named, read before templates expand — TEXT_KINDS are words by kind
  const nameOk = n => typeof n === 'string' && !!n.trim();
  if (deck.entities != null && !(Array.isArray(deck.entities) && deck.entities.every(n => nameOk(n) || (Array.isArray(n) && n.length && n.every(nameOk))))) E('entity/shape', 'deck.entities must be an array of names — the companies whose every mention wants a logo — where an entry may be a list of aliases, [name, alias, …]');
  for (const [si, s] of (Array.isArray(deck.slides) ? deck.slides : []).entries()) {
    if (!s || typeof s !== 'object') continue;
    kinds[si] = String(s.template || s.layout || '');
    if (s.textOnly != null && typeof s.textOnly !== 'boolean') E('coverage/text-only-flag', `slides[${si}]: textOnly must be true or false — true declares a words slide the coverage gate skips`);
    if (s.template != null && !TEMPLATE[s.template]) E('template/unknown', `slides[${si}]: template "${s.template}" not in the library (${Object.keys(TEMPLATE).join(', ')})`);
    else if (s.template != null) for (const m of fillErrors(s.template, s.fill || {})) E('template/fill', `slides[${si}]: ${m}`);
    if (s.kind != null && s.kind !== 'summary') E('density/kind', `slides[${si}]: kind "${s.kind}" — the one slide kind is "summary" (an executive summary: reading density caps it at ${DENSITY.reading.max.summary} words)`);
    if (s.density != null && !DENSITY[s.density]) E('density/unknown', `slides[${si}]: density "${s.density}" not one of ${Object.keys(DENSITY).join('|')}`);
    // the library and the templates are cut for 16:9 (lib/layouts.mjs, templates/): on any other canvas they stretch until D2
    if (isNum(W) && isNum(H) && Math.abs(W / H - 16 / 9) > 0.01) {
      if (s.template != null && TEMPLATE[s.template]) Wn('format/stretched-template', `slides[${si}]: template "${s.template}" is cut for 16:9 — on a ${W}×${H} canvas it will stretch (ROADMAP D2); draw free rows or edit the expanded rows`);
      else if (s.layout && isLibrary(s.layout)) Wn('format/stretched-layout', `slides[${si}]: layout "${s.layout}" is cut for 16:9 — on a ${W}×${H} canvas it will stretch (ROADMAP D2); define the deck's own layout or draw free rows`);
    }
    if (s.notes != null && typeof s.notes !== 'string') E('contract/notes', `slides[${si}]: notes must be a string — speaker notes, one string per slide`);
    for (const [ri, r] of (Array.isArray(s.els) ? s.els : []).entries()) if (r && r.icon != null && !ICONS[r.icon]) E('contract/icon', `slides[${si}].els[${ri}]: icon "${r.icon}" not in the set (${iconNames()})`);
  }
  if (deck.viewOnly != null && typeof deck.viewOnly !== 'boolean') E('view/only', `viewOnly ${JSON.stringify(deck.viewOnly)} is not true or false`);
  if (deck.pptx != null && typeof deck.pptx !== 'boolean') E('export/pptx', `pptx ${JSON.stringify(deck.pptx)} is not true or false`);
  if (deck.density != null && !DENSITY[deck.density]) E('density/unknown', `density "${deck.density}" not one of ${Object.keys(DENSITY).join('|')}`);
  expandTemplates(deck); expandIcons(deck);
  const layouts = {...libraryFor(deck), ...(deck.layouts || {})};   // a slide may name a library layout the deck does not define
  expandCharts(deck);   // a chart template expands INTO a chart row (U4.2): judge the rows it stands for, as create() does
  for (const [ln, lay] of Object.entries(layouts)) for (const [n, sl] of Object.entries(lay || {})) checkSlot(`layouts.${ln}`, n, sl);
  // points or prose: `body` and the bullet slots `b1…bn` share one column on the image layouts, so a slide binds one or the other
  for (const [si, s] of (Array.isArray(deck.slides) ? deck.slides : []).entries()) {
    if (!s || typeof s !== 'object' || !Array.isArray(s.els)) continue;
    const bound = new Set(s.els.filter(r => r && isText(r) && r.slot).map(r => r.slot));
    const bs = [...bound].filter(k => /^b\d$/.test(k)).sort();
    if (bound.has('body') && bs.length) E('density/body-and-points', `slides[${si}]: binds "body" and ${bs.join(', ')} — a column carries the paragraph or the points, never both`);
  }
  // a paint slot cannot vanish: a slot with `h` and no `role` draws NOTHING unless a row binds it, so a slide that binds a
  // card's text and not the card's box ships loose text on empty canvas — and both gates pass it (ROADMAP S2).
  // The relation is GEOMETRY, nothing else: the box is a paint slot that HOLDS a text slot, and the text it holds are its
  // own — 19 such containers across the library (cards, callouts, kpi tiles, logo plates, the cta button). `photo1` sits
  // above its name and `card1-rule` holds nothing, so neither is a box and neither is claimed here.
  const holds = (p, t) => isNum(p.x) && isNum(t.x) && t.x >= p.x - 1 && t.x + (isNum(t.w) ? t.w : 0) <= p.x + p.w + 1 && t.y >= p.y - 1 && t.y <= p.y + p.h + 1;
  const boxesOf = lay => {                      // [{box: slotName, text: [slotName]}]
    const all = Object.entries(lay || {}).filter(([, sl]) => sl && typeof sl === 'object'), out = [];
    const text = all.filter(([, sl]) => sl.role), paint = all.filter(([, sl]) => sl.h != null && !sl.role);
    for (const [bn, p] of paint) {
      const kids = text.filter(([, t]) => holds(p, t)).map(([n]) => n);
      if (kids.length) out.push({box: bn, text: kids});
    }
    return out;
  };
  for (const [si, s] of (Array.isArray(deck.slides) ? deck.slides : []).entries()) {
    if (!s || typeof s !== 'object' || !Array.isArray(s.els) || !s.layout || !layouts[s.layout]) continue;
    const at = n => s.els.findIndex(r => r && r.slot === n);
    for (const {box, text} of boxesOf(layouts[s.layout])) {
      const kids = text.map(n => ({n, i: at(n)})).filter(k => k.i >= 0).sort((a, b) => a.i - b.i);   // row order, so "after its own text" means after the FIRST of them
      if (!kids.length) continue;
      const bi = at(box), bx = layouts[s.layout][box];
      // the author may paint the box themselves, with a free row covering the slot — that is the box, bound or not
      if (bi < 0 && s.els.some(r => r && !isText(r) && !r.slot && isNum(r.x) && isNum(r.w) && isNum(r.h) && holds(r, bx) && r.y <= bx.y + 1)) continue;
      if (bi < 0) E('slot/paint-unbound', `slides[${si}]: binds ${kids.map(k => `"${k.n}"`).join(', ')} but not the paint slot "${box}" they sit on — add {"slot": "${box}"} before its text rows, or they render on empty canvas`);
      else if (bi > kids[0].i) Wn('slot/paint-order', `slides[${si}]: paint slot "${box}" is bound at els[${bi}], after its own text (els[${kids[0].i}] "${kids[0].n}") — a later row paints over it; move {"slot": "${box}"} before its text rows`);
    }
  }
  // master
  const master = deck.master || [];
  if (!Array.isArray(master)) E('contract/master-shape', 'master must be an array');
  const mids = new Set();
  let footers = 0;
  master.forEach((m, k) => { if (!m.id) E('contract/master-id', `master[${k}]: missing id`); else if (mids.has(m.id)) E('contract/master-duplicate-id', `master[${k}]: duplicate id ${m.id}`); else mids.add(m.id); if (m.footer) footers++; });
  if (footers > 1) E('contract/footer-count', `${footers} footer master rows — at most one carries the counter`);
  // a row reference, as `to`/`from` and `after` read it: a row id on this slide, a master id, or a slide row index
  const findRow = (s, k) => typeof k === 'number' ? ((s && s.els) || [])[k] : (((s && s.els) || []).find(x => x && x.id === k) || master.find(m => m && m.id === k));
  // rows
  const row = (r, where, s) => {
    if (!r || typeof r !== 'object') return E('contract/row-shape', `${where}: row must be an object`);
    const slot = r.slot && ((deck.slots || {})[r.slot] || (s && layouts[s.layout] && layouts[s.layout][r.slot]));
    if (r.slot === 'note' && !slot && s && s.layout && LIBRARY[s.layout] && isLibrary(s.layout)) E('density/note-unseated', `${where}: layout "${s.layout}" has no note — a note is a caption beside the visual it explains (K17): draw it as a free row under or beside that visual, inside the content area, or cut it`);
    else if (r.slot && !slot) E('slot/unknown', `${where}: slot "${r.slot}" not in ${s && s.layout ? `layout "${s.layout}"` : 'any layout'} or deck.slots`);
    if (r.role && !roleOk(r.role)) E('contract/unknown-role', `${where}: role "${r.role}" not in styles.roles`);
    const over = r.override && (deck.master || []).find(m => m && m.id === r.override);   // a partial override reads the rest from its master row
    const role = r.role || (slot && slot.role) || (over && over.role);
    const textual = isText(r);
    if (textual && !role && !(r.slot && !slot)) E('contract/no-role', `${where}: text row "${plain(r).slice(0, 30)}" has no role (role or slot required)`);
    for (const p of LOCKED) if (r[p] != null && textual) E('contract/row-type-override', `${where}: "${plain(r).slice(0, 30)}" overrides ${p} — only a role sets font/size/lh/ls/mono`);
    if (r.html && /<script|on\w+=/i.test(r.html)) E('contract/html-script', `${where}: html contains script/handler`);
    if (r.html && /font-size|font-family|line-height|letter-spacing/.test(r.html)) E('contract/html-type', `${where}: html runs carry size/family/leading — runs may only carry color/weight/marks`);
    for (const p of ['x', 'y', 'h', 'right']) if (r[p] != null && !isNum(r[p])) E('contract/number', `${where}: ${p} must be a number`);
    // `right`: the row's right edge N px from the canvas right edge, x derived at render from the measured width — the only
    // honest anchor for a w:'auto' chip. One edge per row: a row that states both has two answers for where it is.
    if (r.x != null && r.right != null) E('contract/x-and-right', `${where}: x and right are exclusive — right anchors the right edge, x the left`);
    // `after`: x is the named row's rendered right edge + gap (FRICTION F13) — the one honest place for a row that follows an
    // auto-width one. A stroke keeps x: its run is measured from it and the whole stroke is translated.
    if (r.after != null) {
      if (!(typeof r.after === 'string' || Number.isInteger(r.after))) E('contract/after-type', `${where}: after must be a row id (or a slide row index)`);
      else if (!findRow(s, r.after)) E('contract/after-unknown', `${where}: after "${r.after}" is not a row id on this slide, a master id, or a row index`);
      if (r.right != null) E('contract/after-and-right', `${where}: after and right are exclusive — after anchors the left edge to the named row, right to the canvas`);
      if (r.x != null && !r.line && !r.curve) E('contract/after-and-x', `${where}: after and x are exclusive — after derives x from the named row`);
      if (r.gap != null && !isLogoRow(r) && !isNum(r.gap)) E('contract/after-gap', `${where}: gap must be a number of px — the air after the named row (default ${AGAP})`);
    }
    if (r.w != null && r.w !== 'auto' && !isNum(r.w)) E('contract/w', `${where}: w must be a number or "auto"`);
    if (r.line && !(Array.isArray(r.line) && r.line.length === 2 && r.line.every(isNum))) E('connector/line-shape', `${where}: line must be [x2,y2]`);
    if (r.curve && !(Array.isArray(r.curve) && r.curve.length === 6 && r.curve.every(isNum))) E('connector/curve-shape', `${where}: curve must be [c1x,c1y,c2x,c2y,x2,y2]`);
    if (r.arrow && !ARROWS.includes(r.arrow)) E('connector/arrow', `${where}: arrow "${r.arrow}" not one of ${ARROWS.join('|')}`);
    else if (r.arrow && !r.line && !r.curve) E('connector/arrow-without-stroke', `${where}: arrow needs a line or a curve to sit on`);
    // to/from: terminate a connector against another row, so the engine — not the author — computes where the head stops
    // a connector row ({from, to, style, gap}): the engine routes it between the two rows' edges, inset by gap at both ends
    if (isConnector(r)) {
      if (!CSTYLES.includes(r.style)) E('connector/style', `${where}: style "${r.style}" not one of ${CSTYLES.join('|')}`);
      if (r.from == null || r.to == null) E('connector/endpoints', `${where}: a connector needs both from and to — the rows it joins`);
      if (r.x != null || r.y != null || r.after != null) E('connector/geometry', `${where}: a connector takes its geometry from from/to — drop x, y and after`);
      if (r.gap != null && !(isNum(r.gap) && r.gap >= 0)) E('connector/gap', `${where}: gap must be a number of px ≥ 0 — the air at each end (default styles.gap, else 6)`);
      for (const p of ['to', 'from']) if (r[p] != null && isConnector(findRow(s, r[p]))) E('connector/target-is-connector', `${where}: ${p} "${r[p]}" is a connector — join two boxes`);
      const c = s && CSTYLES.includes(r.style) && r.from != null && r.to != null && findRow(s, r.from) && findRow(s, r.to) && routed(r, s);
      if (c === null) E('connector/no-route', `${where}: ${r.from} and ${r.to} overlap or have no resolvable box — nothing to route between`);
      else if (c && c.len < 1) E('connector/gutter', `${where}: the gutter between ${r.from} and ${r.to} is too narrow for a connector with ${gapOf(r, deck.styles)}px of air at each end`);
    }
    for (const p of ['to', 'from']) {
      if (r[p] == null) continue;
      if (!r.line && !r.curve && !isConnector(r)) { E('connector/terminate-without-stroke', `${where}: ${p} needs a line or a curve to terminate`); continue; }
      const tgt = typeof r[p] === 'number' ? (s && s.els || [])[r[p]] : ((s && s.els || []).find(x => x.id === r[p]) || master.find(m => m.id === r[p]));
      if (!tgt) { E('connector/target-unknown', `${where}: ${p} "${r[p]}" is not a row id on this slide, a master id, or a row index`); continue; }
      const sl = (tgt.slot && ((deck.slots || {})[tgt.slot] || (s && layouts[s.layout] && layouts[s.layout][tgt.slot]))) || {};
      if (!isConnector(r) && !['x', 'y', 'w', 'h'].every(k => isNum(tgt[k] ?? sl[k]))) Wn('connector/target-unresolved', `${where}: ${p} "${r[p]}" has no resolvable x/y/w/h — the connector cannot be clipped to it`);
    }
    if (r.head != null) {
      if (!HEADS.includes(r.head)) E('connector/head', `${where}: head "${r.head}" not one of ${HEADS.join('|')}`);
      else if (!r.arrow) E('connector/head-without-arrow', `${where}: head needs arrow to say which end carries it`);
    }
    if (r.dash != null) {
      if (!(r.dash === 1 || r.dash === true || (Array.isArray(r.dash) && r.dash.length === 2 && r.dash.every(v => isNum(v) && v > 0)))) E('connector/dash', `${where}: dash must be 1 or [on,off]`);
      else if (!r.line && !r.curve) E('connector/dash-without-stroke', `${where}: dash needs a line or a curve`);
    }
    // ── connector SHAPE rules. Warnings, never errors: a deck may have a deliberate exception — declare it with waive:1.
    // Ruled on two connector probes (decks/connector-probe*/RULES.md); see docs/connectors.md for the full list.
    //
    // A CONNECTOR IS A STROKE WITH A HEAD. Every rule below is about a line that POINTS AT something: where it may run, how
    // it may bend, how much air it leaves at the thing it points to. A headless stroke is a rule, an underline, an
    // annotation leader, a chart series or decoration — it has no target, so none of this applies to it. The ruling
    // draws the line in exactly this place (G1's 1.5px WITH a head rejected, H5's 1px hairline leader accepted), and the
    // cost of getting it wrong is a validator that flags a chart for being diagonal, which teaches agents to stop reading
    // warnings at all. Length is the second guard: under 40px a headed stroke is an icon, not a run between boxes.
    // …only for rows long enough to BE connectors: a 9px stroke is a tick or a cross drawn as a line, not a run between boxes
    if ((r.line || r.curve) && r.arrow && !r.waive && connLen(r) >= 40) {
      const sw = r.h ?? 3, x0 = r.x ?? 0, y0 = r.y ?? 0;
      if (sw < 2.5) Wn('connector/weight', `${where}: a headed connector at h=${sw} is too light — use 2.5 or more (a headless leader may be a hairline)`);
      if (Array.isArray(r.line) && r.line.every(isNum)) {
        const dx = Math.abs(r.line[0] - x0), dy = Math.abs(r.line[1] - y0);
        if (dx > 2 && dy > 2) Wn('connector/diagonal', `${where}: diagonal straight run — draw an elbow of two orthogonal segments instead`);
      }
      if (Array.isArray(r.curve) && r.curve.length === 6 && r.curve.every(isNum)) {
        const [c1x, c1y, c2x, c2y, ex, ey] = r.curve;
        const horiz = Math.abs(ex - x0) >= Math.abs(ey - y0), run = horiz ? Math.abs(ex - x0) : Math.abs(ey - y0);
        const A = horiz ? [x0, c1x, c2x, ex] : [y0, c1y, c2y, ey], B = horiz ? [y0, c1y, c2y, ey] : [x0, c1x, c2x, ex];
        if (run < 88) Wn('connector/s-curve-channel', `${where}: S-curve spanning ${Math.round(run)}px — an S-curve needs about 96px of channel, or re-cut the layout so it fits`);
        const lo = Math.min(A[0], A[3]), hi = Math.max(A[0], A[3]);
        for (const k of [1, 2]) if (A[k] < lo - 2 || A[k] > hi + 2) Wn('connector/overshoot', `${where}: control point ${k} sits past the endpoints — the curve overshoots and doubles back`);
        // a control point taken out ALONG the run should reach 50%..90% of it; one taken out PERPENDICULAR (C5) is fine
        for (const [k, base, far] of [[1, 0, 3], [2, 3, 0]]) {
          const along = Math.abs(A[k] - A[base]), across = Math.abs(B[k] - B[base]);
          if (run > 0 && along > across && along / run < 0.4) Wn('connector/control-point', `${where}: control point ${k} at ${Math.round(along / run * 100)}% of the run — take it to 50% or 90%, or out perpendicular`);
        }
      }
    }
    if (r.href != null) { const m = hrefErr(deck, r.href); if (m) E('links/href', `${where}: href "${String(r.href).slice(0, 40)}" ${m}`); }
    if (r.html) for (const u of runHrefs(r.html)) { const m = hrefErr(deck, u); if (m) E('links/run-href', `${where}: link run href "${u.slice(0, 40)}" ${m}`); }
    if (r.anim && !ANIMS.includes(r.anim)) E('motion/anim', `${where}: anim "${r.anim}" not one of ${ANIMS.join('|')}`);
    if (r.donut != null && !(isNum(r.donut) && r.donut >= 0 && r.donut <= 100)) E('contract/donut', `${where}: donut must be 0..100`);
    // `hole` is the ring's hollow as a percent of the radius (default 55). 0 is a filled pie — the Harvey-ball convention,
    // which reads at a size where a hairline ring does not.
    if (r.hole != null) {
      if (!(isNum(r.hole) && r.hole >= 0 && r.hole < 100)) E('contract/hole', `${where}: hole must be 0..99 — the percent of the radius left hollow (0 = a filled ball)`);
      else if (r.donut == null) E('contract/hole-without-donut', `${where}: hole needs a donut to make a hole in`);
    }
    if (r.bar && !(isNum(r.h) && r.bg)) E('contract/bar', `${where}: bar needs h and bg`);
    if (r.p != null && typeof r.p === 'string' && !pad[r.p] && !/px|em|%/.test(r.p)) E('contract/pad', `${where}: p "${r.p}" is neither a styles.pad token nor a CSS length`);
    if (r.override && !mids.has(r.override)) E('contract/override', `${where}: override "${r.override}" is not a master id`);
    if (r.group != null) E('contract/group-removed', `${where}: \`group\` is gone — every row moves on its own; delete it (a card is a painted row with text rows over it, each one independent)`);
    if (r.css) Wn('contract/raw-css', `${where}: raw css escape hatch used`);
    if (r.chart != null) for (const m of checkChart(r.chart)) E('chart/expand', `${where}: ${m}`);   // a chart row create() could not expand
    if (r.img && !IMGSRC.test(r.img)) E('assets/img-source', `${where}: img must be a data: URI (single file, zero network), or '#id' naming a deck.assets entry`);
    if (r.entity != null && !(typeof r.entity === 'string' && r.entity.trim())) E('entity/logo-entity', `${where}: entity must be a company name — the deck.entities entry (or any alias) this logo belongs to`);
    // the logo row (docs/logo.md): a fixed column, a contain-fit image on a plate or a monogram chip, the name at col + gap
    if (isLogoRow(r)) {
      if (r.logo && !IMGSRC.test(r.logo)) E('assets/logo-source', `${where}: logo must be a data: URI (single file, zero network), '#id' naming a deck.assets entry, or '' for a monogram chip`);
      if (!(isNum(r.h) && r.h > 0)) E('logo/h', `${where}: h must be a positive number — the logo row's height`);
      if (r.col != null && !(isNum(r.col) && r.col > 0)) E('logo/col', `${where}: col must be a positive number — the logo column's width; give every row in a list the same col`);
      if (r.gap != null && !(isNum(r.gap) && r.gap >= 0)) E('logo/gap', `${where}: gap must be a number of px ≥ 0 — the air between the logo column and the name`);
      if (r.aspect != null && !(isNum(r.aspect) && r.aspect > 0)) E('logo/aspect', `${where}: aspect must be a positive number — width over height, the manifest's aspect`);
      if (r.plate != null && !PLATES.includes(r.plate)) E('logo/plate', `${where}: plate "${r.plate}" not one of ${PLATES.join('|')}`);
      if (r.name != null && typeof r.name !== 'string') E('logo/name', `${where}: name must be a string`);
      if (r.monogram != null && !(typeof r.monogram === 'string' && r.monogram.trim())) E('logo/monogram', `${where}: monogram must be the initials to draw`);
      if (!r.logo && !r.monogram && !(typeof r.name === 'string' && r.name.trim())) E('logo/empty', `${where}: no logo, no monogram and no name — a monogram chip needs initials or a name to take them from`);
      if (r.img != null) E('logo/img-not-logo', `${where}: a logo row carries its image in logo, not img`);
    }
    if (r.alt != null && typeof r.alt !== 'string') E('contract/alt', `${where}: alt must be a string — what the row shows, for a reader who cannot see it`);
    if (r.svg && /<script|href\s*=\s*["']https?:/i.test(r.svg)) E('contract/svg-script', `${where}: svg contains script or external href`);
    // a stand-in mark is a drawing aid, never a shipped brand: a real deck must replace it, a sample sheet says deck.draft
    if (r.placeholder != null) { if (deck.draft) stands.add(String(r.placeholder)); else E('assets/placeholder', `${where}: placeholder mark "${r.placeholder}" may not ship — swap in the real logo, or set deck.draft on a sample sheet`); }
    if (textual && /^\s*\d+\s*\/\s*\d+\s*$/.test(plain(r))) Wn('contract/hardcoded-counter', `${where}: "${plain(r).trim()}" looks like a hardcoded page counter — the footer master renders it`);
    // geometry: inside the canvas (slot geometry resolved)
    const right = r.after != null ? null : r.right ?? (r.x == null && slot ? slot.right : null), y = r.y ?? (slot && slot.y) ?? 0, w = r.w ?? (slot && slot.w);
    const x = r.after != null ? ((placed(r, s) || {}).row || {}).x ?? 0 : right != null ? (isNum(w) ? W - right - w : 0) : r.x ?? (slot && slot.x) ?? 0;
    if (isNum(W) && isNum(w) && x + w > W + 0.5) Wn('fit/past-right-edge', `${where}: extends past the right edge (${x}+${w} > ${W})`);
    if (isNum(H) && y > H) Wn('fit/below-canvas', `${where}: y ${y} is below the canvas (${H})`);
    // text-fit heuristic: a nowrap row whose text is wider than its box (role.cw em per char, 0.55 unmeasured) will overflow
    if (textual && r.nowrap && isNum(w) && roleOf(role) && plain(r).length * roleOf(role).size * cwOf(role) > w) Wn('fit/nowrap-width', `${where}: nowrap text "${plain(r).slice(0, 30)}" likely wider than w=${w} — widen or use w:"auto"`, {need: Math.ceil(plain(r).length * roleOf(role).size * cwOf(role)), have: w});
    if (textual && !r.nowrap && r.w !== 'auto' && isNum(w) && roleOf(role) && plain(r).length * roleOf(role).size * cwOf(role) > w * 3.5 && !/\n/.test(plain(r))) Wn('fit/wraps-past-three', `${where}: "${plain(r).slice(0, 30)}" wraps past 3 lines at w=${w} — split it or widen`);
  };
  // ── the GAP gate: the box a row declares, plus the air every neighbour owes it. verify measures glyphs in a browser after
  // the deck exists; this runs on the model, at create, with no browser, and refuses the layout that WOULD collide.
  // Two rows are legal when their declared boxes sit `styles.gap` apart (default 4px — the air the chart library itself
  // leaves between a bar and its value), when one is wholly inside a painted row (a title on its card — containment is not
  // collision), or when either says `over:1`. Two graphics
  // touching is layout, not collision. Two UNPAINTED text rows owe each other no air beyond their line boxes — the role's
  // lh already carries the leading, and a kicker 2px above its title is typography — so for that pair only an overlap
  // counts; a chip (text with bg/bd/box/tile) is a box and owes the gap. A stroke may touch a box edge-on — a rail ending
  // on a step's dot, a leader stopped on a label — that is termination; only a stroke crossing INTO the box collides.
  // Text wholly inside a painted box is sheltered: the box owns the air around it. Everything else that touches — a chip running
  // under its neighbour, a label straddling a tile's border, a caption resting on the rule beneath it — is a defect a
  // human sees first and no amount of re-verifying fixes durably. Severity follows what the model actually states: an
  // overlap on an axis both rows DECLARE (numeric x/w, or h) is an error; one that rests on an estimate — a text row's
  // height from its line count, a `w:'auto'` row's width from role.cw em per character — is a warning marked ~, because
  // a guess may not block a build. A straight orthogonal `line` is a thin rect; curves and diagonals are left to verify.
  const gap = isNum(deck.styles && deck.styles.gap) ? deck.styles.gap : 4;
  // the counter owns the corner (as the engine draws it): a right-anchored footer carries it inline, a left-anchored one leaves
  // its text at the left and the counter lands at the margin on the footer's top — so THAT slide's set gains a counter box there
  const MGN = deck.styles && isNum(deck.styles.margin) ? deck.styles.margin : Math.round(W * 0.06);
  // a row that declares `right` IS right-anchored (the engine reads it the same way). Reading x/w alone made `{right: 60, w: 'auto'}`
  // — the anchoring the docs recommend — look left-anchored, so the gate added a counter box on top of the row that hosts it and
  // warned `overlaps by ~14px counter` on every slide whatever the text said. ROADMAP U6.
  const footRight = f => f.right != null || (f.x || 0) + (isNum(f.w) ? f.w : 0) / 2 > W / 2;
  // K17: the footer this slide shows (its override merged), and the rows the engine seats on the foot line — a text row whose
  // slot (or own key) says `foot` and that states no y of its own
  const footerOf = s => { const m = master.find(x => x && x.footer); if (!m || (s.hide || []).includes(m.id)) return null;
    return {...m, ...(s.els.find(e => e && e.override === m.id) || {})}; };
  const slotOf = (r, s) => (r && r.slot && ((deck.slots || {})[r.slot] || (s && layouts[s.layout] && layouts[s.layout][r.slot]))) || {};
  const footOf = (r, s) => r && isText(r) && r.y == null && !r.footer ? (r.foot ?? slotOf(r, s).foot) || null : null;
  const counterRow = s => { const f = footerOf(s); if (!f) return [];
    if (footRight(f)) return [];   // inline: the footer row carries it (a flipped left footer keeps its corner counter)
    return [{r: {right: MGN, y: f.y, w: 'auto', role: f.role, p: f.p, nowrap: 1, text: `${deck.slides.length} / ${deck.slides.length}`}, i: 'counter'}]; };
  const padPx = v => { const t = v == null ? null : (pad[v] ?? (typeof v === 'number' ? v + 'px' : v)); if (!t) return [0, 0];
    const n = String(t).split(/\s+/).map(parseFloat).map(z => Number.isFinite(z) ? z : 0); return n.length === 1 ? [n[0] * 2, n[0] * 2] : [n[1] * 2, n[0] * 2]; };
  // `after`: the row as the runtime places it — x at the named row's right edge + gap, y its top unless stated, a stroke
  // translated whole. The x is an estimate (est) whenever the named row's width is one; null on an unknown id or a cycle.
  const placed = (r, s, seen = new Set()) => {
    const t = findRow(s, r.after); if (!t || seen.has(t)) return null; seen.add(t);   // a cycle ends here: validate reports it once, below
    const tr = rectOf({...t, over: 0}, s, seen); if (!tr) return null;
    const g = isNum(r.gap) && !isLogoRow(r) ? r.gap : AGAP, dx = tr.x + tr.w + g - (r.x ?? 0), dy = r.y == null ? t.y ?? tr.y : 0;
    const row = {...r, x: (r.x ?? 0) + dx, y: (r.y ?? 0) + dy}; delete row.after; delete row.right;
    if (Array.isArray(r.line)) row.line = [r.line[0] + dx, r.line[1] + dy];
    if (Array.isArray(r.curve)) row.curve = r.curve.map((v, j) => j % 2 ? v + dy : v + dx);
    return {row, est: !!tr.estW};
  };
  // a connector row as the runtime draws it: a line between the two rows' declared boxes (the runtime measures the rendered
  // ones), both ends inset by the gap. null when either end has no box or the boxes overlap.
  const routed = (r, s) => {
    const box = k => { const t = findRow(s, k); return t && !isConnector(t) ? rectOf({...t, over: 0}, s) : null; };
    const g = route(box(r.from), box(r.to), gapOf(r, deck.styles)); if (!g) return null;
    const row = {...r, ...strokeOf(r), x: g.x, y: g.y, line: g.line, len: g.len, _conn: 1}; delete row.style; delete row.from; delete row.to;
    return row;
  };
  const rectOf = (r, s, seen) => {
    if (!r || typeof r !== 'object') return null;
    if (isConnector(r)) { const c = routed(r, s); return c && rectOf(c, s); }
    if (r.after != null) { const p = placed(r, s, seen); const o = p && rectOf(p.row, s); return o && {...o, estW: o.estW || p.est, r}; }
    const slot = (r.slot && ((deck.slots || {})[r.slot] || (s && layouts[s.layout] && layouts[s.layout][r.slot]))) || {};
    if (r.over ?? slot.over) return null;
    const rn = r.role || slot.role, role = roleOf(rn), textual = isText(r);
    const painted = !!(r.bg ?? slot.bg) || !!(r.bd ?? slot.bd) || !!(r.box ?? slot.box) || !!(r.tile ?? slot.tile);
    const y = r.y ?? slot.y, right = r.right ?? (r.x == null ? slot.right : null);
    let w = r.w ?? slot.w, h = r.h ?? slot.h, estW = false, estH = false;
    if (r.line && Array.isArray(r.line) && r.line.every(isNum) && isNum(r.x) && isNum(r.y)) {   // an orthogonal rule: a thin rect
      const dx = Math.abs(r.line[0] - r.x), dy = Math.abs(r.line[1] - r.y), th = r.h ?? 3;
      if (dx > 2 && dy > 2) return null;
      const x0 = Math.min(r.x, r.line[0]), y0 = Math.min(r.y, r.line[1]);
      return {x: dx > 2 ? x0 : x0 - th / 2, y: dy > 2 ? y0 : y0 - th / 2, w: dx > 2 ? dx : th, h: dy > 2 ? dy : th, text: false, boxy: true, estW, estH, r};
    }
    if (r.curve) return null;
    if (isLogoRow(r)) {   // the column, then the name at col + gap: its width estimated from the role unless w is stated
      const x = r.x ?? slot.x, lr = roleOf(rn || 'Body'), cw = cwOf(rn || 'Body');
      if (!isNum(r.h) || !isNum(x) || !isNum(y)) return null;
      const g = logoGeom(r, lr ? lr.lh ?? lr.size * 1.25 : r.h), named = typeof r.name === 'string' && !!r.name.trim();
      const w = isNum(r.w) ? r.w : named ? g.name.x + r.name.length * (lr ? lr.size : 14) * cw : g.slot;
      return {x, y: y + g.top, w, h: g.bottom - g.top, text: named, boxy: true, logo: true, estW: named && !isNum(r.w), estH: false, r};
    }
    if (textual) {
      if (!role || !plain(r).trim()) return null;   // an empty text row paints nothing
      const [px, py] = padPx(r.p), chars = plain(r).length + (r.footer && footRight(r) ? 8 : 0);   // a right-anchored footer grows by its inline counter
      // a wrap is counted only past 12% over the box: measured against Chromium, cw estimates run up to ~11% wide on headline
      // strings (narrow glyphs, spaces), and a guessed second line is a false collision with everything under the row
      const lines = r.nowrap || w === 'auto' ? 1 : plain(r).split('\n').reduce((n, t) => n + Math.max(1, isNum(w) && w > px ? Math.ceil(t.length * role.size * cwOf(rn) / (w - px) - 0.12) : 1), 0);
      if (w === 'auto' || !isNum(w)) { w = chars * role.size * cwOf(rn) + px; estW = true; }
      if (!isNum(h)) { h = lines * (role.lh ?? role.size * 1.25) + py; estH = true; }
    } else if (!isNum(w) || !isNum(h)) return null;
    if (!isNum(y)) return null;
    const x = right != null ? W - right - w : r.x ?? slot.x;
    if (!isNum(x)) return null;
    return {x, y, w, h, text: textual, boxy: !textual || painted, estW, estH, r};
  };
  const label = (r, i) => `${i}${isLogoRow(r) ? ` (logo${r.name ? ` "${String(r.name).slice(0, 24)}"` : ''})` : isText(r) ? ` "${plain(r).replace(/\s+/g, ' ').slice(0, 24)}"` : r.line ? ' (line)' : r.svg || r.icon ? ' (svg)' : r.img ? ' (img)' : ' (box)'}`;
  const inside = (a, b) => a.x >= b.x - 1 && a.y >= b.y - 1 && a.x + a.w <= b.x + b.w + 1 && a.y + a.h <= b.y + b.h + 1;
  // containment on what the model DECLARES: the origin inside the box, and each side that the row states (not the sides guessed
  // from its text) inside it too. A card holds its own copy even when the line-count estimate runs past the card's bottom edge —
  // that overflow is the text-fit gate's business, and `verify` measures the real glyphs in a browser.
  const held = (a, b) => a.x >= b.x - 1 && a.y >= b.y - 1 && (a.estW || a.x + a.w <= b.x + b.w + 1) && (a.estH || a.y + a.h <= b.y + b.h + 1);
  const overlap = (A, B) => Math.min(Math.min(A.x + A.w, B.x + B.w) - Math.max(A.x, B.x), Math.min(A.y + A.h, B.y + B.h) - Math.max(A.y, B.y));
  const gapGate = (rows, where, s) => {
    const R = rows.map(({r, i}) => ({...(rectOf(r, s) || {}), i, r})).filter(o => isNum(o.x));
    // a text row wholly inside a painted box is SHELTERED: the box owns the air around it, so the text is judged only against
    // what enters the box. A connector stopped on the card's edge, a neighbouring tile 4px away — those are the box's business.
    const shelter = A => A.text && !A.boxy ? R.find(P => P !== A && P.boxy && !P.logo && held(A, P)) : null;   // a logo row's name is not a card
    for (let a = 0; a < R.length; a++) for (let b = a + 1; b < R.length; b++) {
      const A = R[a], B = R[b];
      if (!A.text && !B.text) continue;                                                   // two graphics touching is layout, not collision
      if (A.r._foot && B.r._foot && A.r._foot !== B.r._foot) continue;                    // the source and the legend: judged below, on the foot line
      if ((B.boxy && !B.logo && held(A, B)) || (A.boxy && !A.logo && held(B, A))) continue;                      // text on its card
      const sa = shelter(A), sb = shelter(B);
      if ((sa && sa !== B && overlap(sa, B) <= 0.5) || (sb && sb !== A && overlap(sb, A) <= 0.5)) continue;
      // a headless stroke may TOUCH a box (a rail ending on a dot, a leader on a label); an arrowhead or a connector end owes a
      // painted box the gap like any chip (K3) — unless the stroke is terminated against that very row by to:/from:, or says butt:1
      // a headless stroke may TOUCH a box (a rail ending on a dot, a leader on a label). An arrow's or a connector's END may not:
      // it owes a painted box the gap like any chip (K3) — unless the engine terminates it against that very row (to:/from:),
      // or the stroke says butt:1. The shaft running past a box is still judged as the thin rect it is.
      const st = P => !!(P.r.line || isConnector(P.r)), head = (P, Q) => st(P) && (P.r.arrow || isConnector(P.r)) && !P.r.butt && Q.boxy && !st(Q)
        && ![P.r.to, P.r.from].some(k => k != null && !isConnector(P.r) && findRow(s, k) === Q.r);
      for (const [P, Q] of [[A, B], [B, A]]) if (head(P, Q)) {
        const o = isConnector(P.r) ? routed(P.r, s) : P.r.after != null ? (placed(P.r, s) || {}).row : P.r; if (!o || !Array.isArray(o.line)) continue;
        for (const [px, py] of [[o.x ?? 0, o.y ?? 0], o.line]) {
          const dx = Math.max(Q.x - px, px - (Q.x + Q.w), 0), dy = Math.max(Q.y - py, py - (Q.y + Q.h), 0), d = dx || dy ? Math.hypot(dx, dy) : 0;
          if (d > gap - 0.5) continue;
          const est = Q.estW || Q.estH;
          (est ? Wn : E)('air/arrow-end', `${where}: ${label(P.r, P.i)} ends ${est ? '~' : ''}${Math.round(d)}px from ${label(Q.r, Q.i)} — an arrow or connector end touches the box; styles.gap is ${gap} (a connector row {from, to, style} routes it clear; butt:1 marks a stroke that deliberately butts a frame)`);
        }
      }
      const g = st(A) || st(B) ? 0 : A.boxy || B.boxy ? gap : 0;   // two bare text rows carry their own air in their line boxes
      const ox = Math.min(A.x + A.w, B.x + B.w) - Math.max(A.x, B.x), oy = Math.min(A.y + A.h, B.y + B.h) - Math.max(A.y, B.y);
      if (ox + g <= 0.5 || oy + g <= 0.5) continue;                                      // half a pixel is antialiasing, not air
      const onX = ox < oy, est = onX ? A.estW || B.estW : A.estH || B.estH, sep = -Math.min(ox, oy);   // the axis the pair nearly separates on decides
      // two text rows inside ONE painted box, apart only on a guess (a stat over its label on a kpi tile): the card owns its
      // interior, and an estimate is no evidence against it. A pair that overlaps on an axis both rows DECLARE still fails.
      if (est && sa && sa === sb) continue;
      const how = sep >= 0 ? `is ${est ? '~' : ''}${Math.round(sep)}px from` : `overlaps by ${est ? '~' : ''}${Math.round(-sep)}px`;
      (est ? Wn : E)('air/gap', `${where}: ${label(A.r, A.i)} ${how} ${label(B.r, B.i)} — ${g ? `styles.gap is ${gap}` : 'text rows may not overlap'}${est ? ' (~ = estimated from the text; set h, or role.cw, to make it exact)' : ''}; over:1 declares an overlay`);
    }
  };
  master.forEach((m, k) => row(m, `master[${k}]`, null));
  if (!Array.isArray(deck.slides) || !deck.slides.length) E('contract/slides', 'slides must be a non-empty array');
  else deck.slides.forEach((s, si) => {
    if (!s || typeof s !== 'object') return E('contract/slide-shape', `slides[${si}]: not an object`);
    if (s.layout && !layouts[s.layout]) E('slot/unknown-layout', `slides[${si}]: layout "${s.layout}" not in deck.layouts or the library (${Object.keys(LIBRARY).join(', ')})`);
    const tpl = TEMPLATE[kinds[si]] || TEMPLATE[s.name];   // a Numbers-shelf template is a number slide (K19), read before or after create expands it
    // a template may name its slide kind (exec-summary is a summary slide, K19); a Numbers-shelf template is a number slide
    const dm = densityReport(s, layouts, s.density || deck.density, tpl && (tpl.kind || (tpl.cat === 'Numbers' ? 'numbers' : null))); if (dm) Wn('density/budget', `slides[${si}]: ${dm}`);
    if (!Array.isArray(s.els)) return E('contract/els', `slides[${si}]: els must be an array`);
    for (const id of s.hide || []) if (!mids.has(id)) E('contract/hide-unknown', `slides[${si}]: hide "${id}" is not a master id`);
    // an after chain that comes back to itself has no left edge to start from: one error per cycle
    const cycled = new Set();
    for (const [ei, r] of s.els.entries()) {
      if (!r || r.after == null || cycled.has(r)) continue;
      const seen = [r], name = x => x.id ?? s.els.indexOf(x);
      for (let cur = findRow(s, r.after); cur && cur.after != null && !seen.includes(cur); cur = findRow(s, cur.after)) seen.push(cur);
      const last = findRow(s, seen[seen.length - 1].after);
      if (last === r) { seen.forEach(x => cycled.add(x)); E('contract/after-cycle', `slides[${si}].els[${ei}]: after cycle: ${[...seen, r].map(name).join(' → ')} — one row in the chain needs an x`); }
    }
    const used = new Set();
    s.els.forEach((r, ei) => { row(r, `slides[${si}].els[${ei}]`, s); if (r && r.slot) { if (used.has(r.slot)) Wn('slot/bound-twice', `slides[${si}]: slot "${r.slot}" bound twice`); used.add(r.slot); } });
    // the master rows this slide shows sit in the same set — a footer chip and a slide's last row owe each other the same air
    // K17: the foot line as the engine draws it — a left-anchored footer hands the left to a seated source (its text moves next to
    // the counter), a left foot row keeps its x on the footer's y, a right one hangs 16px left of the footer's text
    const F = footerOf(s), seated = s.els.some(r => footOf(r, s) === 'left');
    let FR = F && ({...F, over: 0});
    if (FR && seated && !footRight(FR)) { const [c] = counterRow(s), cr = c && rectOf(c.r, s); FR = {...FR, right: W - (cr ? cr.x : W - MGN) + 12}; delete FR.x; FR.w = 'auto'; }
    const fr = FR && rectOf(FR, s);
    const seat = r => { const k = footOf(r, s); if (!k) return r; if (!F) return {...r, _foot: k}; const o = {...r, y: F.y, foot: undefined, _foot: k};
      if (k === 'right') { const rr = rectOf({...o, x: 0, right: undefined}, s); o.right = W - (fr ? fr.x : W - MGN) + 16; o.w = rr ? rr.w : o.w; delete o.x; }
      return o; };
    gapGate([...master.filter(m => !(s.hide || []).includes(m.id) && !s.els.some(e => e && e.override === m.id)).map(m => ({r: m.footer && FR ? FR : m, i: 'master ' + m.id})), ...counterRow(s), ...s.els.map((r, ei) => ({r: seat(r), i: 'els[' + ei + ']'}))], `slides[${si}]`, s);
    // #163: an annotation leader (`<p>-leader`, by id or slot) ends on its marker (`<p>-dot`), within 1px of the dot's box
    const keyed = new Map(s.els.filter(r => r && (r.id ?? r.slot) != null).map(r => [String(r.id ?? r.slot), r]));
    for (const [k, r] of keyed) { const m = /^(.*)-leader$/.exec(k), dr = m && keyed.get(m[1] + '-dot'); if (!dr) continue;
      const sl = slotOf(r, s), x = r.x ?? sl.x, y = r.y ?? sl.y, ln = r.line ?? sl.line, D = rectOf({...dr, over: 0}, s);
      if (!D || !isNum(x) || !isNum(y) || !Array.isArray(ln)) continue;
      const d = Math.min(...[[x, y], ln].map(([px, py]) => Math.hypot(Math.max(D.x - px, px - (D.x + D.w), 0), Math.max(D.y - py, py - (D.y + D.h), 0))));
      if (d > 1) E('connector/leader-marker', `slides[${si}]: leader "${k}" ends ${Math.round(d)}px from its marker "${m[1]}-dot"; run it to the marker's edge`); }
    // K26: the source (left foot) and the legend (right foot) share ONE line — estimate both widths as seated and warn with the
    // overlap in px, or the air short of styles.gap (verify measures the glyphs; this catches it before a browser runs)
    const feet = s.els.map(r => footOf(r, s) && rectOf(seat(r), s)).filter(Boolean), fl = feet.find(b => b.r._foot === 'left'), fg = feet.find(b => b.r._foot === 'right');
    if (fl && fg && fl.x < fg.x) { const d = fg.x - (fl.x + fl.w);
      if (d < gap - 0.5) Wn('air/foot-line', `slides[${si}]: the source (~${Math.round(fl.w)}px wide) and the legend (~${Math.round(fg.w)}px) collide on the foot line — ${d < 0 ? `they overlap by ~${Math.round(-d)}px` : `~${Math.round(d)}px apart, under styles.gap ${gap}`}; shorten the source, or move the key off the foot (a label on the chart, a card body)`); }
    // K17: the foot band — below the content area's bottom edge (FOOT.y, scaled) and above the footer — holds the foot line only
    if (F && isNum(F.y) && isNum(H)) {
      // a row that shares the footer's own line (within half its leading) IS the foot line — a foot mark, a rail's label
      const top = FOOT.y * H / 540, fl = roleOf(F.role), line = F.y - (fl ? fl.lh ?? fl.size * 1.25 : 14) / 2;
      s.els.forEach((r, ei) => { if (!r || !isText(r) || r.override || footOf(r, s)) return; const b = rectOf(r, s);
        if (b && b.y >= top - 0.5 && b.y < line) Wn('density/foot-band', `slides[${si}].els[${ei}] "${plain(r).replace(/\s+/g, ' ').slice(0, 30)}" starts at y ${Math.round(b.y)}, in the foot band (${Math.round(top)}–${F.y}, under the content area and above the footer) — the foot is one line: bind the source slot (it joins the footer's line), set a note beside its visual, or move the row up`); });
    }
    // ── connector AIR, across the slide: a connector leaves the same visible gap at both ends and never touches a
    // container. `to:`/`from:` hand that to the engine, so ends it terminates are not second-guessed here.
    // Headed strokes only — see the note above: a chart series or a decorative path has nothing to leave air FROM.
    // A connector row is routed first (its ends are inset by construction, and checked like any other); an end that meets a
    // painted box is an ERROR since K3/K16 — the old edge-on pass let arrows start flush on the box they leave. The one named
    // exemption is butt:1, a stroke that deliberately butts a frame.
    const pl = r => isConnector(r) ? routed(r, s) : r && r.after != null ? ((placed(r, s) || {}).row || r) : r;   // where the runtime puts it
    const conn = s.els.map((r, ei) => ({r: pl(r), ei})).filter(o => o.r && (o.r.line || o.r.curve) && o.r.arrow && !o.r.waive && !o.r.butt && (o.r._conn || connLen(o.r) >= 40));
    // containers only — the same shape the collision gate calls chrome. A tint band with no border is a backdrop a chart
    // line may legitimately run inside; the rule is about terminating on or inside a BORDER.
    const rects = s.els.filter(e => e && !isText(e) && !isConnector(e) && (e.bd || e.bt || e.br || e.bb || e.bl || e.box || e.tile)
      && ['x', 'y', 'w', 'h'].every(k => isNum(e[k])) && Math.min(e.w, e.h) > 24);
    const holds = (b, p) => p[0] >= b.x && p[0] <= b.x + b.w && p[1] >= b.y && p[1] <= b.y + b.h;
    // a box holding BOTH ends is the container the diagram lives in, not something the connector terminates against
    const clear = (pt, other) => { let best = Infinity;
      for (const b of rects) { if (holds(b, pt) && holds(b, other)) continue;
        const dx = Math.max(b.x - pt[0], pt[0] - (b.x + b.w), 0), dy = Math.max(b.y - pt[1], pt[1] - (b.y + b.h), 0);
        best = Math.min(best, (dx || dy) ? Math.hypot(dx, dy) : -1); }
      return best; };
    const endOf = r => r.line ? [r.line[0], r.line[1]] : [r.curve[4], r.curve[5]];
    // a stub is a segment that ENDS where two connectors begin — and the stub itself is normally headless (only the
    // branches carry heads), so look for it among ALL strokes even though only headed rows are warned about
    const fedBy = s.els.map(pl).filter(e => e && (e.line || e.curve) && connLen(e) >= 40).map(endOf);
    const seen = [];
    for (const {r, ei} of conn) {
      const w = `slides[${si}].els[${ei}]`, a0 = [r.x ?? 0, r.y ?? 0];
      const z0 = r.line ? [r.line[0], r.line[1]] : [r.curve[4], r.curve[5]];
      // a to:/from: end is clipped by the engine and backs off its gap — flush only when it asks for gap:0
      const ends = [[a0, r.from, z0], [z0, r.to, a0]].map(([pt, term, other]) => term != null ? (r.gap === 0 ? 0 : null) : clear(pt, other));
      for (const g of ends) if (g !== null && g <= 1) E('air/touches-box', `${w}: touches the box — an arrow or connector end stops clear of a painted box (a connector row {from, to, style} or to:/from: leaves the gap for you; butt:1 marks a stroke that deliberately butts a frame)`);
      const [g1, g2] = ends;
      if (g1 !== null && g2 !== null && g1 > 2 && g2 > 2 && g1 < 60 && g2 < 60 && Math.abs(g1 - g2) > 4)
        Wn('air/uneven', `${w}: uneven air — ${Math.round(g1)}px at one end, ${Math.round(g2)}px at the other; use the same gap at both`);
      if (fedBy.some(e => Math.hypot(e[0] - a0[0], e[1] - a0[1]) < 4))
        for (const q of seen) if (Math.hypot(q[0] - a0[0], q[1] - a0[1]) < 4) Wn('connector/shared-stub', `${w}: shared stub — a segment feeds a point that two connectors leave from; fan out from the edge instead`);
      seen.push(a0);
    }
  });
  // ── COVERAGE (K6, K9): words with nothing to look at. A slide of three or more text rows passes only when a real graphic
  // covers ~8% of its content box (the canvas inside the margin): an img, a logo group, a chart, a diagram, a drawn svg, a
  // proportional figure, painted data shapes. The graphic's footprint is its cluster's box: marks within GAP px of each other
  // join; a cluster takes in the cards its strokes join, the rules (axes) and the Label rows (ticks, values) around it. A
  // lone mark sizes itself, so a 16px icon, a chip or one bar is decoration, not the visual. Cards (painted boxes that hold
  // text), orthogonal rules, Stat rows and master rows are never coverage. Naming a layout or template exempts nothing;
  // a words slide says so: the opener, statement and closer kinds (TEXT_KINDS), or textOnly: true on the slide.
  const COVER = 0.08, GAP = 24, REACH = 60;
  const MG = deck.styles && isNum(deck.styles.margin) ? deck.styles.margin : Math.round((isNum(W) ? W : 960) * 0.0625);
  const content = isNum(W) && isNum(H) ? {x: MG, y: MG, w: W - 2 * MG, h: H - 2 * MG} : null;
  const coverage = (s, els, rt) => {
    if (!content || content.w <= 0 || content.h <= 0) return 1;
    const res = row => row.slot ? {...((deck.slots || {})[row.slot] || (layouts[s.layout] || {})[row.slot] || {}), ...row} : row;   // a slot row wears its slot's paint
    const box = row => {
      const r = res(row);
      if (Array.isArray(r.line) && r.line.every(isNum) && isNum(r.x) && isNum(r.y)) { const t = (r.h ?? 3) / 2; return {x: Math.min(r.x, r.line[0]) - t, y: Math.min(r.y, r.line[1]) - t, w: Math.abs(r.line[0] - r.x) + 2 * t, h: Math.abs(r.line[1] - r.y) + 2 * t}; }
      if (Array.isArray(r.curve) && r.curve.every(isNum) && isNum(r.x) && isNum(r.y)) { const xs = [r.x, ...r.curve.filter((_, k) => k % 2 === 0)], ys = [r.y, ...r.curve.filter((_, k) => k % 2)]; return {x: Math.min(...xs), y: Math.min(...ys), w: Math.max(...xs) - Math.min(...xs), h: Math.max(...ys) - Math.min(...ys)}; }
      return rectOf({...r, over: 0, ...(r.donut != null && isNum(r.w) && !isNum(r.h) ? {h: r.w} : {})}, s);   // a donut is w square
    };
    const near = (a, b, g) => a.x - g <= b.x + b.w && b.x - g <= a.x + a.w && a.y - g <= b.y + b.h && b.y - g <= a.y + a.h;
    const within = (a, b, g) => a.x >= b.x - g && a.y >= b.y - g && a.x + a.w <= b.x + b.w + g && a.y + a.h <= b.y + b.h + g;
    const holds = b => rt.some(t => t.x >= b.x - 1 && t.y >= b.y - 1 && t.x <= b.x + b.w && t.y <= b.y + b.h);
    const isRule = r => Array.isArray(r.line) && !r.arrow && !r.to && !r.from && !(Math.abs(r.line[0] - (r.x ?? 0)) > 2 && Math.abs(r.line[1] - (r.y ?? 0)) > 2);
    const marks = [], rules = [], cards = [], labels = [];
    for (const row of els) {
      const b = box(row); if (!b) continue;
      const r = res(row);
      if (isText(r)) { if (/^(Label|Caption)$/.test(r.role || '')) labels.push(b); continue; }
      if (isRule(r)) { rules.push(b); continue; }
      const painted = r.img != null || r.svg != null || isLogoRow(r) || r.placeholder != null || r.bar || r.chart != null || r.donut != null || r.line || r.curve || isConnector(r);
      if (painted || Math.min(b.w, b.h) > 3) (!painted && holds(b) ? cards : marks).push({b, r: row});
    }
    // a box that holds its value label and abuts another box is a data shape (a stacked segment, a heatmap cell), not a card
    const abut = (a, b) => a !== b && near(a, b, 1) && (Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x) > 3 || Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y) > 3);
    const shapes = cards.filter(c => [...cards, ...marks].some(o => abut(c.b, o.b) && !(within(c.b, o.b, 0) || within(o.b, c.b, 0))));
    marks.push(...shapes);
    const join = (a, b) => { const x = Math.min(a.x, b.x), y = Math.min(a.y, b.y); return {x, y, w: Math.max(a.x + a.w, b.x + b.w) - x, h: Math.max(a.y + a.h, b.y + b.h) - y}; };
    const clusters = [];   // union-find by proximity, the lazy way: merge until nothing moves
    for (const m of marks) {
      let c = {b: m.b, rows: [m.r]};
      for (let k = clusters.length - 1; k >= 0; k--) if (near(clusters[k].b, c.b, GAP)) { c = {b: join(clusters[k].b, c.b), rows: [...clusters[k].rows, ...c.rows]}; clusters.splice(k, 1); }
      clusters.push(c);
    }
    // logos read as one group: three or more logo rows (or stand-in marks) are one cluster, with the tiles that frame them
    const logoRows = new Set(els.filter(r => isLogoRow(r) || (r.placeholder != null && !isText(r))));
    if (logoRows.size >= 3) {
      const inG = clusters.filter(c => c.rows.some(r => logoRows.has(r)));
      let b = inG.map(c => c.b).reduce(join);
      for (const cd of cards) if (inG.some(c => c.rows.some(r => logoRows.has(r) && within(box(r), cd.b, 0)))) b = join(b, cd.b);
      clusters.splice(0, clusters.length, ...clusters.filter(c => !inG.includes(c)), {b, rows: inG.flatMap(c => c.rows)});
    }
    for (let moved = true; moved;) { moved = false; for (let i = 0; i < clusters.length && !moved; i++) for (let j = i + 1; j < clusters.length; j++) if (near(clusters[i].b, clusters[j].b, GAP)) { clusters[i] = {b: join(clusters[i].b, clusters[j].b), rows: [...clusters[i].rows, ...clusters[j].rows]}; clusters.splice(j, 1); moved = true; break; } }
    for (const c of clusters) {
      for (const r of c.rows) for (const k of [r.from, r.to]) { const t = k != null && findRow(s, k), b = t && box(t); if (b) c.b = join(c.b, b); }   // a diagram spans the boxes its strokes join
      for (const r of c.rows) if (res(r).line || res(r).curve) for (const cd of cards) if (near(cd.b, box(r), 8)) c.b = join(c.b, cd.b);
      // axes and gridlines cross the data or sit beside it; ticks and value labels sit within REACH — to a fixpoint
      for (let pool = [...rules.map(b => [b, 1]), ...labels.map(b => [b, 0])], moved = true; moved;) {
        moved = false;
        pool = pool.filter(([b, rule]) => (rule && near(b, c.b, 0)) || within(b, c.b, REACH) ? (c.b = join(c.b, b), moved = true, false) : true);
      }
    }
    const CELL = 4, cols = Math.ceil(content.w / CELL), hit = new Uint8Array(cols * Math.ceil(content.h / CELL));
    for (const {b} of clusters) {
      const x0 = Math.max(0, Math.floor((b.x - content.x) / CELL)), x1 = Math.min(cols, Math.ceil((b.x + b.w - content.x) / CELL));
      const y0 = Math.max(0, Math.floor((b.y - content.y) / CELL)), y1 = Math.min(hit.length / cols, Math.ceil((b.y + b.h - content.y) / CELL));
      for (let y = y0; y < y1; y++) hit.fill(1, y * cols + x0, Math.max(y * cols + x0, y * cols + x1));
    }
    return hit.reduce((n, v) => n + v, 0) / hit.length;
  };
  const NEAR = 120;   // px: a logo this close to a name is beside it
  // deck.entities: 'Xometry' or ['nTop', 'nTopology'] (the first name reports, any alias matches), whole words, any case
  const ents = (Array.isArray(deck.entities) ? deck.entities : []).map(n => (Array.isArray(n) ? n : [n]).filter(a => typeof a === 'string' && a.trim()).map(a => a.trim())).filter(a => a.length);
  const esc = n => n.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const entRe = ents.map(a => [a[0], new RegExp(`(^|[^\\p{L}\\p{N}])(${a.map(esc).join('|')})($|[^\\p{L}\\p{N}])`, 'iu')]);
  const namesIn = t => typeof t === 'string' ? entRe.map(([n, re]) => [n, t.search(re)]).filter(([, i]) => i >= 0).sort((a, b) => a[1] - b[1]).map(([n]) => n) : [];   // in reading order
  // K24: whose logo a row is — its entity: (a listed name or alias, any case), else its asset key compared as a slug with each
  // alias and each alias's first word ('#leo' is Leo AI, '#3dsystems' is 3D Systems), else its alt, else a logo row's name.
  // A logo row reading "buys Fictiv" beside '#misumi' is MISUMI's logo; an img with none of these is nobody's.
  const slug = t => String(t).normalize('NFKD').toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');
  const entOf = t => ents.filter(a => a.some(n => slug(n) === slug(t))).map(a => a[0]);
  const idOf = id => id ? ents.filter(a => a.some(n => slug(n) === slug(id) || (slug(n.split(/\s+/)[0]).length >= 3 && slug(n.split(/\s+/)[0]) === slug(id)))).map(a => a[0]) : [];
  const logoOf = r => { if (typeof r.entity === 'string') return entOf(r.entity);
    const id = [r.logo, r.img].find(k => typeof k === 'string' && k[0] === '#')?.slice(1);
    for (const n of [idOf(id), namesIn(id), namesIn(r.alt), isLogoRow(r) ? namesIn(r.name) : []]) if (n.length) return n; return []; };
  const isLogo = r => r && !isText(r) && (r.img != null || isLogoRow(r) || r.placeholder != null);
  const far = (a, b) => Math.hypot(Math.max(b.x - (a.x + a.w), a.x - (b.x + b.w), 0), Math.max(b.y - (a.y + a.h), a.y - (b.y + b.h), 0));
  for (const [si, s] of (Array.isArray(deck.slides) ? deck.slides : []).entries()) {
    if (!s || typeof s !== 'object' || !Array.isArray(s.els)) continue;
    const els = s.els.filter(r => r && typeof r === 'object');
    const texts = els.filter(r => isText(r) && plain(r).trim());
    const rt = texts.map(r => rectOf({...r, over: 0}, s)).filter(Boolean);
    const roleName = r => r.role || ((r.slot && ((deck.slots || {})[r.slot] || (layouts[s.layout] || {})[r.slot])) || {}).role || '';
    if (!s.textOnly && ![kinds[si], s.layout, TEMPLATE[s.name] && s.name].some(k => TEXT_KINDS.has(k)) && texts.length >= 3) {   // name: create() keeps the template id there
      if (coverage(s, els, rt) < COVER) Wn('coverage/text-only', `slides[${si}]: text only — words and no graphic over ${COVER * 100}% of the content box (icons, chips and a lone bar are decoration); add an img or logo group, a chart, a diagram or a proportional figure (or set textOnly: true if the slide is words by design)`);
    }
    if (!entRe.length) continue;
    const logos = els.filter(isLogo).map(r => rectOf({...r, over: 0}, s) || (isNum(r.x) && isNum(r.y) ? {x: r.x, y: r.y, w: isNum(r.w) ? r.w : (r.h ?? 24) * 2, h: r.h ?? 24} : null)).filter(Boolean);
    const named = new Set(), prose = new Set();
    const owned = new Set(els.filter(r => (isLogoRow(r) && r.logo) || (!isLogoRow(r) && r.img != null && !isText(r))).flatMap(logoOf));
    for (const [ei, r] of s.els.entries()) if (isLogo(r) && typeof r.entity === 'string' && r.entity.trim() && !entOf(r.entity).length) Wn('entity/unknown', `slides[${si}].els[${ei}]: entity "${r.entity}" names no company in deck.entities — use a listed name or alias, or add the company to deck.entities`);
    for (const r of els) if (isLogoRow(r) && !r.logo) for (const n of namesIn(r.name)) Wn('assets/monogram-known', `slides[${si}]: monogram for ${n} — a listed company wants its real logo; fetch it with decklet-assets (deck.entities asks for this)`);
    // a source line names where the numbers came from, not who is on the slide: the source slot, or a Caption in the foot band
    const footTop = FOOT.y * (isNum(H) ? H : 540) / 540;
    const sourced = r => r.slot === 'source' || (roleName(r) === 'Caption' && (rectOf({...r, over: 0}, s) || {}).y >= footTop - 0.5);
    for (const r of [...texts.filter(r => !sourced(r)), ...els.filter(r => isLogoRow(r) && r.logo)]) {
      const t = isText(r) ? plain(r) : r.name, hits = namesIn(t); if (!hits.length) continue;
      if (isText(r) && !/^(Title|Supertitle|H1)$/.test(roleName(r)) && t.trim().length <= 40) {   // a listing is a short label: its logo sits beside it
        const b = rectOf({...r, over: 0}, s);
        if (!(b && logos.some(l => far(b, l) <= NEAR))) hits.forEach(n => named.add(n));
      } else hits.filter(n => !owned.has(n)).forEach(n => prose.add(n));   // a heading or a sentence: the company's own logo, anywhere on the slide
    }
    if (prose.size) Wn('entity/prose-without-logo', `slides[${si}]: names ${[...prose].join(', ')} in prose with no logo for it on the slide — add a logo row (or an img with alt) for each company named`);
    if (named.size) Wn('entity/named-without-logo', `slides[${si}]: names ${[...named].join(', ')} with no logo within ${NEAR}px — add an img (or logo) row beside each name (deck.entities asks for this)`);
  }
  // the asset table (FRICTION F4): deck.assets = {id: data URI}, embedded once; any img or logo key anywhere in the model
  // (a row, a master row, a layout slot, a chart datum) may name one as '#id'. The runtime resolves it when it draws.
  const assets = deck.assets ?? {}, used = new Set();
  if (typeof assets !== 'object' || Array.isArray(assets)) E('assets/shape', 'deck.assets must be an object of {id: data URI}');
  else for (const [id, v] of Object.entries(assets)) {
    if (!/^[\w-]+$/.test(id)) E('assets/id', `deck.assets.${id}: id must be letters, digits, _ or - (rows reference it as '#${id}')`);
    if (!(typeof v === 'string' && /^data:/.test(v))) E('assets/data-uri', `deck.assets.${id} must be a data: URI (single file, zero network)`);
  }
  const walk = (v, where) => {
    if (Array.isArray(v)) return v.forEach((x, k) => walk(x, `${where}[${k}]`));
    if (!v || typeof v !== 'object') return;
    for (const [k, x] of Object.entries(v)) {
      if ((k === 'img' || k === 'logo') && typeof x === 'string' && x[0] === '#') {
        const id = x.slice(1); used.add(id);
        if (!Object.hasOwn(assets, id)) E('assets/unknown-ref', `${where}.${k}: "${x}" is not in deck.assets (${Object.keys(assets).join(', ') || 'none defined'})`);
      } else walk(x, `${where}.${k}`);
    }
  };
  for (const k of ['slides', 'master', 'layouts', 'slots']) walk(deck[k], k);
  for (const id of Object.keys(typeof assets === 'object' && assets || {})) if (!used.has(id)) Wn('assets/unused', `deck.assets.${id} is unused — nobody references '#${id}'; delete it or point a row at it`);
  if (stands.size) Wn('assets/draft-stand-ins', `draft sheet: ${stands.size} stand-in mark(s) — ${[...stands].sort().join(', ')} — shown under deck.draft; validate errors on them in any deck without it`);
  return {ok: !errors.length, errors, warnings, diagnostics};
}

// a model as create() will build it, judged: the style merged the same way (or text fit is measured against the wrong roles —
// 0 warnings here, then the overflow create --style causes and verify fails on), the template's neutral roles when no roles
// exist anywhere, the canvas resolved before the library cuts its layouts to it (U1.1), then KPI fill and chart expansion.
export function validateModel(model, style = null) {
  const deck = structuredClone(model), notes = [];
  mergeStyle(deck, style);
  if (!deck.styles || !deck.styles.roles || !Object.keys(deck.styles.roles).length) {
    const tpl = new URL('../template.html', import.meta.url);
    if (fs.existsSync(tpl)) { const t = JSON.parse(fs.readFileSync(tpl, 'utf8').match(/\/\*DECK\*\/([\s\S]*?)\/\*\/DECK\*\//)[1]); deck.styles = {...t.styles, ...(deck.styles || {}), roles: t.styles.roles}; notes.push('no styles.roles in the model — validated against the template\'s neutral roles (create.mjs does the same)'); }
  }
  const canvas = resolveCanvas(deck);
  if (canvas.w != null && canvas.h != null) { deck.w = canvas.w; deck.h = canvas.h; if (canvas.page) deck.page = deck.page || canvas.page; }
  deck.layouts = {...libraryFor(deck), ...(deck.layouts || {})}; fillKpi(deck); expandCharts(deck);
  return {...validate(deck), notes};
}

if (isMain(import.meta.url)) {
  const a = process.argv.slice(2), strict = a.includes('--strict'), si = a.indexOf('--style');
  if (a.includes('--layouts')) { console.log(catalogue()); process.exit(0); }
  if (a.includes('--templates')) { console.log(templateCatalogue()); process.exit(0); }
  if (a.includes('--icons')) { console.log(iconNames()); process.exit(0); }
  if (a.includes('--suggest')) {
    const q = a[a.indexOf('--suggest') + 1];
    if (!q) { console.error('usage: node bin/validate.mjs --suggest "<what the slide carries>"'); process.exit(2); }
    suggest(q).forEach((s, k) => console.log(`${k + 1}  ${s.name.padEnd(24)} ${s.kind.padEnd(9)} ${String(s.density).padEnd(8)} ${s.keys.slice(0, 8).join(', ')}${s.keys.length > 8 ? ', …' : ''}`));
    process.exit(0);
  }
  const file = (si < 0 ? a : a.filter((_, k) => k !== si && k !== si + 1)).find(x => !x.startsWith('--'));
  if (!file) { console.error('usage: node bin/validate.mjs model.json [--style style.json] [--strict] [--json]'); process.exit(2); }
  const r = validateModel(JSON.parse(fs.readFileSync(file, 'utf8')), si >= 0 ? JSON.parse(fs.readFileSync(a[si + 1], 'utf8')) : null);
  for (const m of r.notes) console.error('note    ' + m);
  if (a.includes('--json')) { console.log(JSON.stringify({file, ok: r.ok, diagnostics: r.diagnostics}, null, 1)); process.exit(r.ok && !(strict && r.warnings.length) ? 0 : 1); }
  for (const m of r.errors) console.error('ERROR   ' + m);
  for (const m of r.warnings) console.error('warning ' + m);
  console.log(`${file}: ${r.errors.length} errors, ${r.warnings.length} warnings`);
  process.exit(r.ok && !(strict && r.warnings.length) ? 0 : 1);
}
