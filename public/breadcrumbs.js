(function (root) {
  function pushTrail(trail, prev, next) {
    if (!prev || prev.page !== 'entity' || !prev.entity) return [];
    if (prev.entity.id === next.id) return trail.slice();
    const at = trail.findIndex((e) => e.id === next.id);
    if (at >= 0) return trail.slice(0, at);
    return [...trail, prev.entity];
  }

  const ROW_MARK = 'lucide:file-text';

  function rowCrumb(h, current = false, icon = h.tableIcon ?? null) {
    return {
      kind: 'row', id: h.id, label: h.name ?? '', href: `#/entity/${h.id}`,
      icon, avatar: h.avatar ?? null, publicId: h.publicId ?? null, table: h.table ?? '',
      title: h.table ? `${h.table} \u00b7 ${h.name ?? ''}` : (h.name ?? ''), current,
    };
  }

  function tableCrumb(h) {
    return { kind: 'table', label: h.table ?? '', href: `#/table/${h.tableId}`, icon: h.tableIcon ?? null };
  }

  function entityCrumbs(wsName, trail, entity) {
    const first = trail[0] ?? entity;
    const crumbs = [
      { kind: 'ws', label: wsName, href: '#/' },
      { kind: 'space', label: first.space, href: `#/space/${first.spaceId}`, icon: first.spaceIcon ?? null },
      tableCrumb(first),
    ];
    let shown = first.tableId;
    for (const h of trail) {
      crumbs.push(rowCrumb(h, false, h.tableId === shown ? ROW_MARK : (h.tableIcon ?? null)));
      shown = h.tableId;
    }
    if (trail.length) crumbs.push(tableCrumb(entity));
    return crumbs;
  }

  function spaceCrumb(h) {
    return { kind: 'space', label: h.space ?? '', href: `#/space/${h.spaceId}`, icon: null, bare: true };
  }

  function recordCrumb(h) {
    const ref = `${h.table ?? ''} #${h.publicId}`.trim();
    return { kind: 'record', label: `#${h.publicId}`, href: `#/entity/${h.id}`, icon: null, current: true, title: h.name ? `${ref} \u00b7 ${h.name}` : ref };
  }

  function dockCrumbs(hops) {
    if (!hops.length) return [];
    const h = hops.at(-1);
    return [...hops.slice(0, -1).map((x) => rowCrumb(x)), spaceCrumb(h), tableCrumb(h), ...(h.publicId != null ? [recordCrumb(h)] : [])];
  }

  function foldPlan(widths, box, { from = 1, more = 0, mins = null, lead = false } = {}) {
    let w = widths.reduce((a, b) => a + b, 0);
    if (w <= box) return [];
    w += more;
    const out = [];
    for (let i = Math.max(1, from); i < widths.length - 2 && w > box; i++) {
      out.push(i);
      w -= widths[i];
    }
    const last = widths.length - 2;
    if (!mins || last < Math.max(1, from)) return out;
    if (lead && last > 0 && foldFloor(widths, out, { more, mins }) > box) out.unshift(0);
    if (foldFloor(widths, out, { more, mins }) > box) out.push(last);
    return out;
  }

  const navCurrent = (nav) => nav?.stack?.[nav.idx] ?? null;
  function foldFloor(widths, fold, { more = 0, mins = null } = {}) {
    return widths.reduce((sum, width, i) => (fold.includes(i) ? sum : sum + Math.min(width, mins?.[i] ?? width)), fold.length ? more : 0);
  }

  function navOpen(nav, hop) {
    if (navCurrent(nav)?.id === hop.id) return nav;
    return { stack: [hop], idx: 0 };
  }
  function navHop(nav, hop) {
    const cur = navCurrent(nav);
    if (!cur) return { stack: [hop], idx: 0 };
    if (cur.id === hop.id) return nav;
    const stack = [...nav.stack.slice(0, nav.idx + 1), hop];
    return { stack, idx: stack.length - 1 };
  }
  const navCanBack = (nav) => !!nav && nav.idx > 0;
  const navCanForward = (nav) => !!nav && nav.idx < nav.stack.length - 1;
  const navBack = (nav) => (navCanBack(nav) ? { stack: nav.stack, idx: nav.idx - 1 } : nav);
  const navForward = (nav) => (navCanForward(nav) ? { stack: nav.stack, idx: nav.idx + 1 } : nav);
  function navPath(nav) {
    const seq = nav?.stack?.slice(0, nav.idx + 1) ?? [];
    if (!seq.length) return [];
    let trail = [];
    for (let i = 1; i < seq.length; i++) trail = pushTrail(trail, { page: 'entity', entity: seq[i - 1] }, seq[i]);
    return [...trail, seq[seq.length - 1]];
  }
  function navUpdate(nav, hop) {
    if (!nav?.stack) return nav;
    return { stack: nav.stack.map((x) => (x.id === hop.id ? { ...x, ...hop } : x)), idx: nav.idx };
  }

  function rowTitle(hop) {
    const name = String(hop?.name ?? '').trim();
    const table = String(hop?.table ?? hop?.tableName ?? '').trim();
    if (!table || hop?.publicId == null) return name;
    const ref = `${table} #${hop.publicId}`;
    return name ? `${ref} · ${name}` : ref;
  }
  function docTitle(name, wsName) {
    if (name && name === wsName) return name + ' · ' + wsName;
    const n = String(name ?? '').trim();
    const w = String(wsName ?? '').trim();
    if (n && n === w) return w;
    return n && w ? `${n} · ${w}` : n || w || 'Weave';
  }

  root.weaveBreadcrumbs = {
    pushTrail, rowCrumb, entityCrumbs, dockCrumbs, foldPlan, foldFloor, docTitle, rowTitle, ROW_MARK,
    navOpen, navHop, navBack, navForward, navCanBack, navCanForward, navCurrent, navPath, navUpdate,
  };
})(globalThis);
