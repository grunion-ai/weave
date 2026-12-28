(() => {
  const PAGE = 200;
  const BATCH = 400;
  const MIN_BUFFER = 20;
  const LEAD = 3;
  const STAMP_COLUMNS = { updatedAt: 'Modified At', modifiedBy: 'Modified By', createdAt: 'Created At', createdBy: 'Created By' };
  const NEVER_DRAWN = ['revision'];
  const FOLD_ROWS = 10;
  const FOLD_COLS = 2;
  const measured = (h) => Number.isFinite(h) && h > 0;

  globalThis.WeaveGridWindow = {
    PAGE,
    BATCH,

    windowFor({ scrollTop, viewportH, rowH: h, total }) {
      if (!(total > 0)) return { start: 0, end: 0, topPad: 0, bottomPad: 0 };
      if (!measured(h)) return { start: 0, end: Math.min(total, PAGE), topPad: 0, bottomPad: 0 };
      const top = Math.max(0, Math.min(Number(scrollTop) || 0, total * h));
      const visible = Math.max(1, Math.ceil((Number(viewportH) || 0) / h));
      const buffer = Math.max(MIN_BUFFER, visible);
      const first = Math.min(total - 1, Math.floor(top / h));
      const start = Math.max(0, first - 2 * buffer);
      const end = Math.min(total, first + visible + 2 * buffer);
      return { start, end, topPad: start * h, bottomPad: (total - end) * h };
    },

    feedFor({ scrollTop, viewportH, rowH: h, loaded, total, lead = LEAD }) {
      if (!measured(h) || !(loaded < total)) return null;
      const screen = Math.max(Number(viewportH) || 0, h);
      const left = loaded * h - ((Number(scrollTop) || 0) + screen);
      return left <= Math.max(lead * screen, loaded * h / 2) ? loaded : null;
    },

    samePage(cached, fresh, drawn = []) {
      if (!cached || !fresh) return false;
      const shown = new Set(drawn);
      const quiet = [...NEVER_DRAWN, ...Object.keys(STAMP_COLUMNS).filter((key) => !shown.has(STAMP_COLUMNS[key]))];
      const bare = (page) => ({
        ...page,
        items: (page.items ?? []).map((item) => {
          const row = { ...item };
          for (const key of quiet) delete row[key];
          return row;
        }),
      });
      return JSON.stringify(bare(cached)) === JSON.stringify(bare(fresh));
    },

    foldEmpty({ cols, empty = [], rows = 0, held = [] }) {
      const names = cols.filter((c) => empty.includes(c) && !held.includes(c));
      return rows >= FOLD_ROWS && names.length >= FOLD_COLS ? names : [];
    },

    scrollTopFor({ index, rowH, viewportH, headH = 0, scrollTop }) {
      const top = index * rowH, bottom = top + rowH;
      if (top - scrollTop < headH) return top - headH;
      if (bottom - scrollTop > viewportH) return bottom - viewportH;
      return scrollTop;
    },
  };
})();
