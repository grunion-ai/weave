'use strict';

function docSectionCollapse(entityId, field, next) {
  const key = weaveEntityView.sectionFoldKey(entityId, field);
  if (next === undefined) return WeavePrefs.read(key) === '1';
  WeavePrefs.write(key, next ? '1' : '');
  return next;
}

function foldCaret(title, scope, key, nodes, { stop = false, also = null, onToggle = null, closed = docSectionCollapse(scope, key) } = {}) {
  const fold = (shut) => {
    for (const n of nodes) n.classList.toggle('hidden', shut);
    also?.(shut);
    caret.classList.toggle('closed', shut);
    setDisclosure(caret, !shut);
  };
  const caret = disclosure('doc-caret', true, {
    title,
    onclick: (e) => {
      if (stop) e.stopPropagation();
      const shut = !nodes[0].classList.contains('hidden');
      fold(shut);
      docSectionCollapse(scope, key, shut);
      onToggle?.(shut);
    },
  });
  if (closed) fold(true);
  return caret;
}

function attachFocus(node) {
  const chips = (root) => [...root.querySelectorAll('.attach-item, .attach-cell')];
  const idOf = (chip) => chip.dataset.fileId ?? chip.querySelector('[data-file-id]')?.dataset.fileId;
  const before = chips(node).map(idOf);
  const from = document.activeElement?.closest?.('.attach-item, .attach-cell');
  const at = from ? before.indexOf(idOf(from)) : -1;
  return (next) => {
    const after = new Map(chips(next).map((chip) => [idOf(chip), chip]));
    const chip = at < 0 ? null : before.slice(at).map((fid) => after.get(fid)).find(Boolean);
    const add = [...next.querySelectorAll('.attach-chips > button')].find((b) => b.textContent.trim() === '+ file');
    (chip?.querySelector('button') ?? chip?.querySelector('a') ?? add)?.focus();
  };
}

const DOC_HOLD_CHARS = 4000;
const DOC_HOLD_LIMIT = 4000;
const DOC_HOLD_LINES = [30, 96, 88, 0, 34, 94, 90, 60, 0, 28, 97, 82, 0];
const docHold = (md) => {
  const hold = el('div', { class: 'doc-hold', 'aria-hidden': 'true' },
    ...md.trim().slice(0, DOC_HOLD_CHARS).split('\n').map((line) => el('p', {}, line.replace(/\S/g, 'n'))));
  const lines = DOC_HOLD_LINES.map((w, i) => `<rect y="${i * 28}" width="${w}%" height="16" rx="4"/>`).join('');
  hold.style.mask = `url('data:image/svg+xml,${encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg">${lines}</svg>`)}') 0 16px / 100% ${DOC_HOLD_LINES.length * 28}px`;
  return hold;
};

async function renderEntityView(entity, { mount, refresh, refs = [[], []], inPeek = false, onClose = null, editors = null, crumbs = null, dockControls = null, later = null, openLinks = new Set() }) {
  const id = entity.id;
  const db = allTables().find((d) => d.id === entity.dbId);
  await workflowCells(db);
  const flow = await workflowForm(db);
  let [refsOut, refsIn] = refs;
  const fills = [];
  const repaints = [];
  const repaint = (fill) => { repaints.push(fill); if (later) fills.push(fill); };
  const holds = (name) => weaveEntityView.arrived(later, entity.fields, name);
  const holdsDoc = (name) => weaveEntityView.arrived(later, entity.docs, name);
  const asNode = (x) => (x?.nodeType ? x : document.createTextNode(x ?? ''));
  const valueKey = (name) => JSON.stringify([entity.fields?.[name] ?? null, entity.raw?.[name] ?? null]);
  const streamed = (f, draw) => {
    let node = asNode(holds(f.name) ? draw() : el('span', { class: 'fieldrow-pending' }));
    let was = holds(f.name) ? valueKey(f.name) : undefined;
    repaint((reread, written) => {
      const now = valueKey(f.name);
      const own = written === f.name && f.type === 'attachments';
      const focused = node.contains(document.activeElement);
      if (was === now || (!reread && !own && focused)) return;
      const refocus = own && focused ? attachFocus(node) : null;
      const next = asNode(draw());
      node.replaceWith(next);
      node = next;
      was = now;
      refocus?.(next);
    });
    return node;
  };

  const nameF = nameFieldOf(db);
  const computed = nameF?.type === 'formula';
  const locked = !!entity.readOnly;
  fileDropGuard(mount);
  const nameInput = titleEdit('textarea', 'name-edit' + (computed ? ' computed' : ''), entity.name, {
    rows: '1', 'aria-label': 'Name',
    readonly: computed ? '' : undefined,
    title: computed ? `computed name — ƒ ${nameF.expression ?? ''}` : null,
    onkeydown: (e) => { if (e.key === 'Enter') { e.preventDefault(); nameInput.blur(); } },
  });
  if (locked) nameInput.readOnly = true;
  if (!CSS.supports('field-sizing', 'content')) {
    let fitWidth = -1;
    const fit = () => { nameInput.style.height = 'auto'; nameInput.style.height = `${nameInput.scrollHeight + nameInput.offsetHeight - nameInput.clientHeight}px`; fitWidth = nameInput.clientWidth; };
    nameInput.addEventListener('input', fit);
    requestAnimationFrame(fit);
    new ResizeObserver(() => { if (nameInput.isConnected && nameInput.clientWidth !== fitWidth) fit(); }).observe(nameInput);
  }
  nameInput.addEventListener('input', () => { for (const st of docFolds) st.schedule(); });
  if (later) fills.push(() => { if (nameInput.value !== (entity.name ?? '') && document.activeElement !== nameInput) nameInput.value = entity.name ?? ''; });
  const surfaceBehind = () => (mount.closest('#main') ? null : $('#main > :is(.table-wrap, .board-wrap)'));
  const tellSurface = (fresh) => surfaceBehind()?.wvRefresh?.(fresh);
  const docSaved = async () => {
    if (!surfaceBehind()) return;
    const fresh = await api('GET', `/entities/${id}`).catch(() => null);
    if (fresh) tellSurface({ ...fresh, affected: [fresh.id] });
  };
  if (!computed && !locked) nameInput.addEventListener('change', async () => {
    const paint = (e) => { entity.name = e.name ?? ''; nameInput.value = entity.name; };
    const typed = nameInput.value;
    const written = await saveValues(id, { [nameF?.name ?? 'Name']: typed }, { paint });
    if (!written) return;
    entity.name = typed;
    if (!(await saidLeft(Object.assign(written, { wrote: nameF?.name ?? 'Name' }), () => tellSurface(written)))) toast('Renamed');
  });
  const frame = (e) => JSON.stringify([e.name ?? '', e.avatar ?? null, boardCore.coverOf(db, e)?.id ?? null, (e.files ?? []).map((x) => x.id)]);
  const saved = async (fresh, field = null) => {
    if (later) await later.catch(() => {});
    if (!field) tellSurface(fresh);
    if (!nameInput.isConnected) return;
    if (fresh?.id !== id || frame(fresh) !== frame(entity)) return refresh();
    Object.assign(entity, fresh);
    for (const fill of repaints) fill(!field, field);
  };
  if (inPeek) mount.wvSaved = saved;

  const shed = {};
  const recordCtx = () => ({ db, inPeek, onClose, shed });
  const dlBtn = kindDots('record', entity, recordCtx, { title: `${WeaveTerm.cap(termOfTable(entity.dbId).singular)} actions` });
  const shareBtn = sharePanelButton(() => ({ kind: 'entity', id, name: entity.name || `#${entity.publicId}`, noun: termOfTable(entity.dbId).singular, spaceId: db?.spaceId, tableIds: [entity.dbId], entityIds: [id] }));

  const activityBtn = el('button', {
    class: 'btn btn-sm activity-btn', type: 'button', title: 'Activity', 'aria-label': 'Activity',
    'aria-pressed': String(activityPanel.openFor === id), onclick: () => activityPanel.toggle(id, mount),
  }, iconEl('lucide:history', 'wv-icon'));
  const eye = el('button', { class: 'btn btn-sm eye-btn', title: 'Show / hide fields', 'aria-label': 'Show or hide fields' }, eyeGlyph());
  let emptyFieldsSync = () => {};
  const openEye = (at = eye) => fieldVisibilityPopover(eye, db, 0, {
    redraw: refresh, rowsSection: false, refPanels: true, follow: at,
    activity: { on: () => activityPanel.openFor === id, toggle: () => activityPanel.toggle(id, mount) },
    emptyFields: db?.system ? null : {
      on: () => !panelViewOf(db).showEmptyFields,
      toggle: async () => {
        const v = panelViewOf(db);
        if (v.blank) { toast(BLANK_READ_ONLY, true); return; }
        await api('PATCH', `/tables/${db.id}/views/${encodeURIComponent(v.id)}`, { showEmptyFields: v.showEmptyFields ? null : true });
        await loadSchema();
        emptyFieldsSync();
      },
    },
  });
  eye.wvOpenFromMenu = openEye;
  eye.addEventListener('click', (e) => {
    e.stopPropagation();
    openEye();
  });
  const poseControls = inPeek ? (dockControls?.pose ?? []) : db ? [
    el('button', {
      class: 'btn btn-sm pose-btn', type: 'button',
      title: keyHint('Collapse (⌘⇧E)'), 'aria-label': 'Collapse — dock beside the table',
      onclick: () => collapseToSplit(entity),
    }, poseGlyph(true)),
    el('button', {
      class: 'btn btn-sm page-close', type: 'button',
      title: 'Close', 'aria-label': 'Close — back to the table',
      onclick: () => closeToTable(entity),
    }, iconEl('✕')),
  ] : [];
  Object.assign(shed, { activity: activityBtn, eye, share: shareBtn, pose: poseControls.find((b) => b.classList.contains('pose-btn')) });
  const home = inPeek ? null : state.schema.find((x) => x.spaceId === db?.spaceId);
  Object.assign(shed, {
    close: poseControls.find((b) => b.classList.contains('page-close')),
    space: home ? { label: home.space, icon: home.icon ?? CRUMB_ICON_FALLBACK.space, href: `#/space/${home.spaceId}` } : null,
  });
  const rowTitle = el('span', { class: 'record-where-title', 'aria-hidden': 'true' }, entity.name ?? '');
  const pinnedRow = !inPeek && db ? [
    el('span', { class: 'record-lead' },
      el('a', {
        class: 'crumb-item crumb-k-table record-back', href: `#/table/${entity.dbId}`, 'aria-label': `Back to ${db.name}`,
        onclick: (e) => { e.preventDefault(); closeToTable(entity); },
      }, iconEl('lucide:chevron-left', 'wv-icon crumb-ic'), el('span', { class: 'crumb-nm' }, db.name))),
    el('span', { class: 'record-where' },
      entity.publicId != null ? el('button', {
        type: 'button', class: 'record-copy', 'aria-label': `Copy link to ${termOfTable(entity.dbId).singular} ${entity.publicId}`,
        onclick: () => copyText(`${location.origin}/e/${id}`, 'Permalink copied'),
      }, el('span', { class: 'record-pid' }, `#${entity.publicId}`)) : null,
      rowTitle),
  ] : [];
  mount.append(
    kindContext(stickViewHeader(el('div', { class: 'view-header' },
      el('div', { class: 'crumb crumb-row crumb-row-fit' },
        ...(inPeek ? (dockControls?.nav ?? []) : [navMenuButton(), ...navArrows(pageGo)]),
        crumbPath(inPeek
          ? (crumbs ?? weaveBreadcrumbs.dockCrumbs([entityHop(entity)]))
          : weaveBreadcrumbs.entityCrumbs($('#ws-name').textContent || 'workspace', state.trail, entityHop(entity)), {
          copy: { title: 'Copy permalink', run: () => copyText(`${location.origin}/e/${id}`, 'Permalink copied') },
          foldFrom: 1, foldLead: inPeek,
        }),
        poseControls.length ? el('span', { class: 'crumb-pane wv-toolbar' }, ...poseControls) : null, saveMarkFor(inPeek)),
      fitHeadBar(el('div', { class: 'wv-toolbar record-bar head-bar' },
        ...pinnedRow,
        inPeek ? null : el('span', { class: 'record-kind', title: db?.name ?? entity.db ?? '' },
          iconEl(db?.icon, 'wv-icon record-kind-ic') ?? iconEl('lucide:table', 'wv-icon record-kind-ic'),
          entity.publicId != null ? el('span', { class: 'record-pid' }, `#${entity.publicId}`) : null),
        el('span', { class: 'crumb-actions wv-toolbar' }, activityBtn, eye, shareBtn, dlBtn))),
      el('div', { class: 'wv-toolbar entity-head' }, entityAvatarEl(entity, db, refresh), nameInput))), 'record', entity, recordCtx, { skip: `${OWN_CONTEXT}, .crumb-path a` }),
  );
  let nextFab = null;
  let nextHead = null;
  const drawFab = () => {
    const head = locked ? null : nextStateHeader(entity, db, saved);
    if (head?.outerHTML !== nextHead?.outerHTML) {
      nextHead?.remove();
      nextHead = head;
      if (head) mount.querySelector(':scope > .view-header .record-bar > .crumb-actions').before(head);
    }
    const fab = locked ? null : nextStateButton(entity, db, saved);
    if (nextFab && fab && nextFab.outerHTML === fab.outerHTML) return;
    nextFab?.remove();
    nextFab = fab;
    if (inPeek) { if (fab) mount.append(fab); } else phoneBarAction(fab);
  };
  if ((db?.fields ?? []).filter((x) => x.type === 'workflow').every((x) => holds(x.name))) drawFab();
  repaint(drawFab);
  if (!inPeek && db) {
    mount.querySelector(`.crumb-path a[href="#/table/${entity.dbId}"]`)?.addEventListener('click', (e) => {
      e.preventDefault();
      collapseToSplit(entity);
    });
  }
  if (pinnedRow.length) {
    const bar = mount.querySelector(':scope > .view-header > .record-bar');
    watchViewHeader(bar);
    const header = bar.parentElement;
    const nav = header.querySelector(':scope > .crumb-row > .nav-menu');
    header.wvSeat = (pinned) => {
      const seat = header.querySelector(pinned ? ':scope > .record-bar > .record-lead' : ':scope > .crumb-row');
      if (nav.parentNode !== seat) seat.prepend(nav);
    };
    header.wvSeat(getComputedStyle(header).display === 'contents');
    nameInput.addEventListener('input', () => { rowTitle.textContent = nameInput.value; });
    repaint(() => { rowTitle.textContent = entity.name ?? ''; });
    new IntersectionObserver((seen) => {
      const last = seen.at(-1);
      const under = last.boundingClientRect.top < (last.rootBounds?.top ?? 0);
      bar.classList.toggle('record-bar-scrolled', under);
      bar.classList.toggle('record-bar-titled', under && !last.isIntersecting);
      rowTitle.textContent = nameInput.value;
    }, { root: mount.closest('#main'), rootMargin: `-${getComputedStyle(bar).getPropertyValue('--wv-record-row-h').trim()} 0px 0px 0px`, threshold: [0, 1] }).observe(mount.querySelector(':scope > .view-header > .entity-head'));
  }

  const grid = el('div', { class: 'entity-grid', dataset: { eid: id } });
  const shownRefPanels = () => [
    showsRefPanel(db, 'References') && refsOut.length > 0 ? 'ref-outbound-card' : null,
    showsRefPanel(db, 'Referenced by') && refsIn.length > 0 ? 'ref-inbound-card' : null,
  ].filter(Boolean);
  const openSide = () => {
    const shown = shownRefPanels();
    grid.classList.toggle('side-open', shown.length > 0);
    grid.classList.toggle('side-folded', shown.length > 0 && shown.every((key) => docSectionCollapse(db.id, key)));
  };
  openSide();
  mount.append(el('div', { class: 'entity-split' }, grid));
  const left = el('div');
  const right = el('div', { class: 'entity-side' });
  grid.append(left, right);

  const docSection = (f) => {
    const fmtBase = `${WS_PREFIX}/e/${id}/doc/${encodeURIComponent(f.name)}`;
    const host = el('div', { class: 'doc-editor' });

    const dl = kindDots('doc', f, () => ({ entity }), { title: `${f.name} downloads`, align: 'left', extraClass: 'doc-dl' });

    const body = el('div', { class: 'doc-section-body' }, host);
    const nameEl = el('span', { class: 'doc-section-name' }, f.name, f.required ? requiredMark() : null);
    let sourceBox = null;
    let docOpen = !!f.displayInline || !docSectionCollapse(id, f.name);
    const caret = foldCaret('Collapse section', id, f.name, [body], {
      closed: !docOpen,
      onToggle: (shut) => { docOpen = !shut; fillOpenDoc(); },
    });
    const section = el('section', { class: 'doc-section', 'data-doc-field': f.name },
      kindContext(el('div', { class: 'doc-section-head' },
        locked ? restingGrip() : el('span', { class: 'opt-grip', title: 'Drag to reorder' }, iconEl('lucide:grip-vertical', 'wv-icon')),
        caret,
        nameEl,
        el('button', {
          type: 'button', class: 'doc-anchor permalink-copy', title: 'Copy link to this document', 'aria-label': 'Copy link to this document',
          onclick: () => copyText(`${location.origin}${fmtBase}.html`, 'Document link copied'),
        }, iconEl('⧉')),
        dl), 'doc', f, () => ({ entity })),
      body);
    if (!locked && !f.displayInline) {
      const markEmpty = () => section.classList.toggle('doc-section-empty', holdsDoc(f.name) && !(pendingDocSaves.get(`${id}::${f.name}`)?.value ?? entity.docs?.[f.name] ?? '').trim() && !section.querySelector(':scope > .doc-draft-bar'));
      section.append(el('button', {
        type: 'button', class: 'doc-add',
        onclick: () => {
          section.classList.remove('doc-section-empty');
          if (!docOpen) caret.click();
          if (docEd) docEd.focus(); else if (sourceBox) sourceBox.focus(); else host.wvFocus = true;
        },
      }, lucideEl('plus'), addLabel(f.name)));
      markEmpty();
      if (!holdsDoc(f.name)) fills.push(markEmpty);
    }

    if (f.displayInline) {
      section.classList.add('document-inline');
      section.setAttribute('aria-label', f.name);
      const head = section.querySelector('.doc-section-head');
      caret.remove();
      const options = el('details', { class: 'intro-controls document-inline-options' },
        el('summary', {}, 'Field options'), head,
        el('button', { type: 'button', class: 'btn btn-sm', onclick: () => editFieldDialog(db, f) }, 'Field settings'));
      section.append(options);
      if (!(entity.docs?.[f.name] ?? '').trim()) {
        section.classList.add('document-inline-empty');
        if (locked) section.hidden = true;
        options.addEventListener('toggle', () => section.classList.toggle('inline-editing', options.open));
      }
      if (locked) options.hidden = true; else showIntroControls(options);
    }
    const rail = attachDashRail(section, host, () => nameInput.value);
    const folds = attachHeadingFolds(host, id, f.name, () => nameInput.value);
    noteDocBase(id, f.name, entity.docs?.[f.name] ?? '');
    let docEd = null;
    const offerHeldDraft = () => {
      if (locked || pendingDocSaves.has(`${id}::${f.name}`)) return;
      const draft = WeaveDocDraft.settle(localStorage, id, f.name, entity.docs?.[f.name] ?? '');
      if (!draft) return;
      const bar = el('div', { class: 'alert alert-warning doc-draft-bar', role: 'status' },
        el('span', {}, 'Draft from ', draft.at ? whenEl(draft.at) : 'an earlier visit', ' never reached the server.'));
      bar.append(
        el('button', {
          type: 'button',
          class: 'btn btn-sm btn-primary',
          onclick: () => {
            if (docEd) docEd.setValue(draft.value); else if (sourceBox) sourceBox.value = draft.value;
            scheduleDocSave(id, f.name, draft.value, docSaved);
            bar.remove();
          },
        }, 'Restore draft'),
        el('button', {
          type: 'button',
          class: 'btn btn-sm',
          onclick: () => {
            WeaveDocDraft.drop(localStorage, id, f.name);
            bar.remove();
          },
        }, 'Discard draft'),
      );
      section.insertBefore(bar, body);
      section.classList.remove('doc-section-empty');
    };
    offerHeldDraft();
    const mountEditor = () => {
      const held = pendingDocSaves.get(`${id}::${f.name}`)?.value ?? entity.docs?.[f.name] ?? '';
      const hold = !host.isConnected && held.trim() ? docHold(held) : null;
      if (hold) {
        host.before(hold);
        const limit = () => {
          if (!hold.isConnected) return;
          if (host.textContent.trim()) return hold.remove();
          hold.classList.add('late');
          setTimeout(limit, DOC_HOLD_LIMIT);
        };
        setTimeout(limit, DOC_HOLD_LIMIT);
      }
      const fail = (err) => {
        console.error(err);
        if (!host.isConnected) return;
        hold?.remove();
        host.replaceChildren();
        docEd = null;
        mountSourceEditor();
        host.after(sourceBox);
        toast('The editor did not load. Showing the source instead; reload to try again.', true);
      };
      const mount = () => {
        if (!host.isConnected) return;
        const ed = (kind === 'tiptap' ? mountTiptapEditor : kind === 'crepe' ? mountCrepeEditor : mountDocEditor)(host, {
          value: pendingDocSaves.get(`${id}::${f.name}`)?.value ?? entity.docs?.[f.name] ?? '',
          entityId: id,
          readOnly: !!entity.readOnly,
          autoFocus: !!host.wvFocus,
          placeholder: entity.readOnly ? '' : `Write ${f.name}… press / for blocks`,
          onReady: () => hold?.remove(),
          onFail: fail,
          onInput: (value) => {
            if (f.displayInline) section.classList.toggle('document-inline-empty', !value.trim());
            scheduleDocSave(id, f.name, value, docSaved);
            rail.schedule();
            folds.schedule();
          },
        });
        editors?.push(ed);
        docEd = ed;
      };
      const kind = docEditorKind();
      loadDocEditor().then(mount).catch(fail);
    };
    const mountSourceEditor = () => {
      const ta = el('textarea', { class: 'doc-source', spellcheck: 'false', title: `${f.name} source`, readonly: locked ? '' : undefined });
      ta.value = pendingDocSaves.get(`${id}::${f.name}`)?.value ?? entity.docs?.[f.name] ?? '';
      ta.addEventListener('input', () => scheduleDocSave(id, f.name, ta.value, docSaved));
      sourceBox = ta;
      host.append(ta);
    };
    const fillDoc = () => {
      const mode = globalThis.WeaveEditorLib.docViewMode(f.kind, entity.docs?.[f.name] ?? '');
      const isApp = mode === 'app';
      const isDiagram = mode === 'diagram';
      const appFrame = isApp ? el('iframe', { class: 'doc-app' + (f.displayInline ? ' fits-content' : ''), src: `${fmtBase}.html${f.displayInline ? '?inline=1' : ''}`, dataset: f.displayInline ? { inlineDoc: f.id } : {}, sandbox: HTML_FRAME_SANDBOX, allowfullscreen: '', allow: 'fullscreen', title: f.name })
        : isDiagram ? el('div', { class: 'doc-diagram' }) : null;
      const drawDiagram = () => {
        appFrame.replaceChildren(el('pre', { class: 'mermaid' }, sourceBox?.value ?? entity.docs?.[f.name] ?? ''));
        renderMermaidIn(appFrame);
      };
      let showingSource = false;
      let mounted = false;
      if (appFrame) {
        const sourceToggle = el('button', {
          type: 'button', class: 'doc-anchor', title: 'Edit source', 'aria-label': `Edit ${f.name} source`, 'aria-pressed': 'false',
          onclick: () => {
            showingSource = !showingSource;
            host.classList.toggle('hidden', !showingSource);
            appFrame.classList.toggle('hidden', showingSource);
            sourceToggle.classList.toggle('active', showingSource);
            sourceToggle.setAttribute('aria-pressed', String(showingSource));
            const verb = showingSource ? 'Hide' : 'Edit';
            sourceToggle.title = `${verb} source`;
            sourceToggle.setAttribute('aria-label', `${verb} ${f.name} source`);
            if (showingSource && !mounted) { mounted = true; mountSourceEditor(); }
            if (!showingSource) { if (isApp) appFrame.src = appFrame.src; else drawDiagram(); }
            if (showingSource) sourceBox?.focus(); else sourceToggle.focus();
          },
        }, iconEl('lucide:code-xml', 'wv-icon'));
        nameEl.after(sourceToggle);
        host.classList.add('hidden');
        body.prepend(appFrame);
      }
      if (isDiagram) drawDiagram();
      if (mode === 'code') mountSourceEditor();
      if (mode === 'markdown') mountEditor();
    };
    let docFilled = false;
    const fillOpenDoc = () => {
      if (docFilled || !docOpen || !holdsDoc(f.name)) return;
      docFilled = true;
      fillDoc();
    };
    if (holdsDoc(f.name)) fillOpenDoc(); else fills.push(fillOpenDoc);
    return section;
  };


  const { VALUES: VALUES_BLOCK, FILES: FILES_BLOCK, DECK: DECK_BLOCK } = weaveEntityView;
  const SHEET_FIELD_TYPES = new Set(['workflow', 'select', 'multiselect', 'relation']);
  const SHEET_HANDS_OFF = 'button, a, input, select, textarea, [contenteditable], .fieldrow-label';
  const relationCount = (v) => (Array.isArray(v) ? v.length : v == null ? 0 : 1);
  left.classList.add('entity-body');
  const fields = el('div', { class: 'entity-fields' });
  const values = el('div', { class: 'entity-values' });
  const hidden = new Set(db.hiddenFields ?? []);
  const drawn = (f) => !flow || !(flow.COVERED.includes(f.name) || (f.type === 'document' && !(entity.docs?.[f.name] ?? '').trim()));
  const shown = db.fields.filter((f) => f.role !== 'name' && f.type !== 'view' && !hidden.has(f.name) && drawn(f));
  const coverF = boardCore.coverField(db);
  const coverFile = boardCore.coverOf(db, entity);
  const coverEl = (file) => entityCoverEl(file, { size: coverF.size ?? 'medium', fit: coverF.fit ?? 'trim' });
  const placeCover = (file) => placeCoverIn(mount.querySelector(':scope > .view-header'), coverEl(file));
  if (coverFile) placeCover(coverFile);
  const blocks = new Map();

  const anchor = (what) => el('span', { class: 'opt-grip', title: `Drag to move ${what}` }, iconEl('lucide:grip-vertical', 'wv-icon'));
  const restingGrip = () => el('span', { class: 'opt-grip', 'aria-hidden': 'true' });
  const handle = (what) => (locked ? restingGrip() : anchor(what));
  const HANDS_OFF = 'button, a, input, select, textarea, [contenteditable], .picker-wrap, .permalink-copy, .attach-box';
  const wireBlock = (key, node, handles) => {
    node.dataset.block = key;
    for (const h of locked ? [] : handles.filter(Boolean)) {
      RO().guard(h);
      h.addEventListener('pointerdown', (e) => {
        if (e.button !== 0 || (e.target.closest(HANDS_OFF) && !e.target.closest('.opt-grip'))) return;
        e.stopPropagation();
        RO().sortable(e, {
          source: node,
          items: () => [...left.children].filter((n) => n.matches('[data-block], .link-fold')),
          onDrop: () => { foldsLinks.settle(node); reorderBlocks(db, left, refresh); },
        });
      });
    }
    blocks.set(key, node);
    return node;
  };
  const dragRow = (node, f) => {
    node.dataset.field = f.name;
    if (locked) return node;
    RO().guard(node);
    node.addEventListener('pointerdown', (e) => {
      if (e.button !== 0 || (e.target.closest(HANDS_OFF) && !e.target.closest('.opt-grip'))) return;
      RO().sortable(e, {
        source: node,
        items: () => [...values.querySelectorAll(':scope > .fieldrow:not(.fieldrow-system)')],
        zone: () => values,
        onDrop: () => {
          const next = node.nextElementSibling, prev = node.previousElementSibling;
          if (next?.dataset.field && !next.classList.contains('fieldrow-system')) reorderField(db, f.name, next.dataset.field, { after: false, onFail: refresh });
          else if (prev?.dataset.field) reorderField(db, f.name, prev.dataset.field, { after: true, onFail: refresh });
        },
      });
    });
    return node;
  };
  for (const f of shown) {
    if (f.type === 'relation' && f.many && !f.targetDbIds) continue;
    if (f.type === 'document') {
      const section = docSection(f);
      wireBlock(f.name, section, [section.querySelector('.opt-grip'), section.querySelector('.doc-section-head')]);
      continue;
    }
    const note = fieldDescription(f) ? el('div', { class: 'fieldrow-note' }, el('div', { class: 'desc-clamp clamped' }, fieldDescription(f))) : null;
    const sheetKind = SHEET_FIELD_TYPES.has(f.type);
    const [shownName, ...marks] = fieldNameLabel(f, f.name, db, { route: false });
    const labelKids = [el('span', { class: 'fieldrow-name' }, shownName), ...marks, note ? descToggle(f.name, note) : null];
    const node = el('div', { class: 'fieldrow' },
      f.type === 'attachments' || locked ? handle(f.name) : el('span', { class: 'opt-grip', title: 'Drag to reorder' }, iconEl('lucide:grip-vertical', 'wv-icon')),
      watchCut(locked ? el('label', { class: 'fieldrow-label' }, ...labelKids)
        : el('label', { class: 'fieldrow-label', title: 'Edit field', onclick: () => editFieldDialog(db, f), onkeydown: (e) => { if (e.target === e.currentTarget && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); editFieldDialog(db, f); } } }, ...labelKids), f.name),
      streamed(f, () => idValue(f, entity.fields?.[f.name], labeledEditorFor(f, entity, db, saved, { label: f.name, locked, panel: true, emptyLabel: locked ? null : addLabel(f.name) }))),
      sheetKind ? el('span', { class: 'fieldrow-chev', 'aria-hidden': 'true' }, chevron()) : null, note);
    node.dataset.ftype = f.type;
    if (f.type === 'attachments') {
      node.classList.add('attach-block');
      if (f.displayInline || f.preview === 'intro') {
        node.classList.add('attachment-intro');
        const controls = node.querySelector('.intro-controls');
        if (controls) controls.append(node.querySelector('.opt-grip'), node.querySelector('.fieldrow-label'));
      }
      wireBlock(f.name, node, [node.querySelector('.opt-grip')]);
      continue;
    }
    if (sheetKind) {
      if (f.type === 'relation') {
        const wide = () => node.classList.toggle('fieldrow-wide', relationCount(entity.fields?.[f.name]) > 0);
        wide();
        repaint(wide);
      }
      node.addEventListener('click', (e) => {
        if (!dockCoversScreen.matches || e.target.closest(SHEET_HANDS_OFF)) return;
        (node.querySelector('.chip-trigger, .picker-face') ?? node.querySelector('.ms-box > button'))?.click();
      });
    }
    values.append(dragRow(node, f));
  }
  for (const n of (db.systemFields ?? [])) {
    if (!SYSTEM_COLS[n]) continue;
    const value = el('span', { class: 'fieldrow-value' }, SYSTEM_COLS[n](entity));
    repaint(() => value.replaceChildren(SYSTEM_COLS[n](entity)));
    values.append(el('div', { class: 'fieldrow fieldrow-system', dataset: { field: n } },
      el('span', { class: 'opt-grip', 'aria-hidden': 'true' }),
      watchCut(el('label', { class: 'fieldrow-label' }, el('span', { class: 'fieldrow-name' }, n)), n),
      value));
  }

  const foldsEmpty = foldEmptyFields(values, shown, entity, { db, holds });
  repaint(foldsEmpty.sync);
  emptyFieldsSync = foldsEmpty.sync;

  if (values.querySelector(':scope > .fieldrow')) {
    const sumValue = (row) => {
      const read = () => row.querySelector('.fieldrow-value').textContent;
      const node = el('span', { class: 'wv-sum-value' }, read());
      repaint(() => { node.textContent = read(); });
      return node;
    };
    const summary = el('div', { class: 'entity-values-summary hidden' },
      ...[...values.children].filter((row) => row.dataset.field).map((row) => {
        const f = shown.find((x) => x.name === row.dataset.field);
        const system = row.classList.contains('fieldrow-system');
        const label = row.querySelector('.fieldrow-label');
        return el('span', { class: 'wv-sum' + (system ? ' wv-sum-system' : ''), dataset: { field: row.dataset.field }, title: fieldDescription(f) || null },
          el('span', { class: 'wv-sum-label', onclick: f && !locked ? () => editFieldDialog(db, f) : null }, system ? label.textContent : fieldNameLabel(f, f?.name, db, { route: false })),
          system ? sumValue(row) : streamed(f, () => labeledEditorFor(f, entity, db, saved, { compact: true, label: f.name, locked, panel: true })));
      }));
    const fieldsCaret = foldCaret('Collapse fields', id, VALUES_BLOCK, [values], {
      stop: true,
      also: (shut) => summary.classList.toggle('hidden', !shut),
    });
    const valuesHead = el('div', { class: 'block-head' },
      handle('the fields'), fieldsCaret, el('span', { class: 'block-name' }, 'Fields'));
    fields.append(valuesHead, values, summary);
    wireBlock(VALUES_BLOCK, fields, [valuesHead.querySelector('.opt-grip'), valuesHead]);
  }

  const links = shown.filter((x) => x.type === 'relation' && x.many && !x.targetDbIds);
  const drawLink = new Map();
  for (const f of links) {
    const grip = handle(f.name);
    const slot = wireBlock(f.name, el('div', { class: 'related-block' }), [grip]);
    const drawRelated = () => relatedGrid(entity, f, refresh)
      .then((grid) => {
        if (!grid) { slot.remove(); blocks.delete(f.name); return; }
        grid.querySelector('.related-head')?.prepend(grip);
        slot.append(grid);
      })
      .catch((err) => toast(err.message, true));
    drawLink.set(f.name, drawRelated);
  }

  const deckRole = deckRoleOf(db);
  if (deckRole) {
    const deckUrl = `${WS_PREFIX}/e/${id}/deck.html`;
    const label = deckRole === 'deck' ? 'Deck' : 'Slide preview';
    const frame = el('iframe', { class: 'deck-frame', src: deckUrl, sandbox: HTML_FRAME_SANDBOX, allowfullscreen: '', allow: 'fullscreen', title: label });
    const body = el('div', { class: 'doc-section-body' }, frame);
    const caret = foldCaret('Collapse section', id, label, [body]);
    const newVersion = async (promote) => {
      try {
        const made = await api('POST', `/entities/${id}/version${promote ? '?promote=1' : ''}`);
        toast(`Version ${made.fields?.Version ?? ''} created`);
        location.hash = `#/entity/${made.id}`;
      } catch (err) { toast(err.message, true); }
    };
    const deckBtn = (cls, title, icon, attrs) => el(attrs.href ? 'a' : 'button', {
      ...(attrs.href ? {} : { type: 'button' }), class: `doc-anchor deck-btn ${cls}`, title, 'aria-label': title, ...attrs,
    }, lucideEl(icon));
    const deckButtons = [
      deckBtn('deck-download', `Download ${label.toLowerCase()} .html`, 'download', { href: deckUrl, download: `${entity.name || label}.html` }),
      deckBtn('deck-model', 'Open the composed model .json', 'braces', { href: `${WS_PREFIX}/e/${id}/deck.json`, target: '_blank', rel: 'noopener' }),
      ...(deckRole === 'slide' ? [
        deckBtn('deck-new-version', 'New version', 'file-plus', { onclick: () => newVersion(false) }),
        deckBtn('deck-promote', 'New version, promoted into its decks', 'copy-plus', { onclick: () => newVersion(true) }),
      ] : []),
    ];
    const section = el('section', { class: 'doc-section deck-section' },
      el('div', { class: 'doc-section-head' },
        caret,
        el('span', { class: 'doc-section-name' }, label),
        el('span', { class: 'doc-anchor', title: 'Refresh', onclick: () => { frame.src = frame.src; } }, iconEl('⟳')),
        el('span', { class: 'doc-anchor', title: 'Expand', onclick: () => expandDocument(grid, deckUrl, label) }, iconEl('⛶')),
        el('button', {
          type: 'button', class: 'doc-anchor permalink-copy', title: 'Copy link to this deck', 'aria-label': 'Copy link to this deck',
          onclick: () => copyText(`${location.origin}${deckUrl}`, 'Deck link copied'),
        }, iconEl('⧉')),
        ...deckButtons),
      body);
    blocks.set(DECK_BLOCK, section);
  }
  let filesCard = null;
  let filesKey = null;
  let placed = false;
  const looseFiles = looseUpload(id, refresh);
  const drawFiles = () => {
    const inFields = new Set((db.fields ?? [])
      .filter((f) => f.type === 'attachments')
      .flatMap((f) => (Array.isArray(entity.raw?.[f.name]) ? entity.raw[f.name] : [])));
    const loose = (entity.files ?? []).filter((f) => !inFields.has(f.id));
    const key = JSON.stringify(loose.map((f) => [f.id, f.name, !!f.missing]));
    if (key === filesKey) return;
    filesKey = key;
    const old = filesCard;
    filesCard = null;
    if (!loose.length) { old?.remove(); return; }
    const filesBody = el('div', { class: 'attach-chips' }, ...loose.map((file) => attachItemEl(file, { group: loose })));
    const picker = locked ? null : el('input', { type: 'file', multiple: '', style: 'display:none' });
    if (picker) {
      picker.addEventListener('change', () => {
        const picked = [...(picker.files ?? [])];
        picker.value = '';
        if (picked.length) looseFiles.upload(picked);
      });
      filesBody.append(picker, ghostBtn({
        title: 'Upload a file onto this record, or drop files here',
        onclick: () => picker.click(),
      }, '+ file'));
    }
    const filesStrip = attachStripEl(loose);
    const introTable = db.fields.some((f) => f.type === 'attachments' && (f.displayInline || f.preview === 'intro'));
    const pages = (introTable ? [] : loose.filter((file) => !file.missing && fileKind(file) === 'html')).map((file) => el('div', { class: 'entity-files-page' }, fileViewerEl(file)));
    const filesCaret = foldCaret('Collapse files', id, FILES_BLOCK, [filesBody, filesStrip, ...pages], { stop: true });
    const filesHead = el('div', { class: 'block-head' },
      handle('the files'), filesCaret, el('span', { class: 'block-name' }, `Files · ${loose.length}`));
    filesCard = wireBlock(FILES_BLOCK, el('div', { class: 'entity-files-card' }, filesHead, filesBody, filesStrip, ...pages), [filesHead.querySelector('.opt-grip'), filesHead]);
    if (picker) {
      fileDropZone(filesCard, looseFiles.upload);
      uploadHost(filesCard, looseFiles.key, { slot: filesBody, before: picker });
    }
    if (old?.isConnected) { old.replaceWith(filesCard); return; }
    if (!placed) return;
    const next = weaveEntityView.blocksAfter(FILES_BLOCK, db.bodyBlocks, [...blocks.keys()]).map((k) => blocks.get(k)).find((n) => n.isConnected);
    if (next) next.before(filesCard); else left.append(filesCard);
  };
  drawFiles();
  repaint(drawFiles);

  for (const key of weaveEntityView.blockOrder(db.bodyBlocks, [...blocks.keys()])) {
    const node = blocks.get(key);
    if (!node.isConnected) left.append(node);
  }
  placed = true;
  if (flow) {
    const form = flow.mount({ entity, later, nameOf: () => nameInput.value, changed: docSaved });
    grid.classList.add('wf-grid');
    left.prepend(form.page);
    right.prepend(form.side);
  }
  const foldsLinks = foldEmptyLinks(links, entity, { db, body: left, blocks, holds, locked, kept: openLinks, draw: (f) => drawLink.get(f.name)() });
  foldsLinks.sync();
  if (later) fills.push(foldsLinks.sync);
  emptyFieldsSync = () => { foldsEmpty.sync(); foldsLinks.sync(); };
  let appears = appearsAsPanel(db, entity, refresh);
  if (appears) left.prepend(appears);
  repaint(() => {
    const next = appearsAsPanel(db, entity, refresh);
    if (!appears || !next) return;
    if (appears.outerHTML !== next.outerHTML) { appears.replaceWith(next); appears = next; }
  });
  if (later && coverF && !coverFile) fills.push(() => {
    const file = boardCore.coverOf(db, entity);
    if (file) placeCover(file);
  });

  const refCard = (title, extraClass, refs) => {
    if (!refs.length) return;
    const body = el('div', { class: 'card-body ref-backlinks' },
      ...refs.map((r) => (r.external ? externalRefChipEl(r) : relationChipEl({ targetDbIds: true }, r))));
    const caret = foldCaret(`Collapse ${title}`, db.id, extraClass, [body], { onToggle: openSide });
    right.append(el('div', { class: `card panel ref-backlinks-card ${extraClass}` },
      el('div', { class: 'card-header' },
        caret, el('h3', { class: 'card-title' }, `${title} · ${refs.length}`)),
      body));
  };
  const drawRefs = () => {
    openSide();
    if (showsRefPanel(db, 'References')) refCard('References', 'ref-outbound-card', refsOut);
    if (showsRefPanel(db, 'Referenced by')) refCard('Referenced by', 'ref-inbound-card', refsIn);
  };
  drawRefs();
  activityPanel.mounted(id, mount);
  if (later) {
    later.then(([fresh, fullRefs]) => {
      if (!mount.isConnected) return;
      Object.assign(entity, fresh);
      [refsOut, refsIn] = fullRefs;
      for (const fill of fills) fill();
      drawRefs();
      filePanel.mounted();
    }, (err) => {
      if (!mount.isConnected) return;
      onClose?.();
      toast(err.message, true);
    });
  } else filePanel.mounted();
}
