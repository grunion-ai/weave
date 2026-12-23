function startUpdates(h) {
  const { newer, run } = UpdateRules;
  const from = `v${h.version}`;
  const BUSY = '#modal-back, #tray-back, #cmdk-back, #fsv-back, #bug-panel';
  const pause = (ms) => new Promise((r) => setTimeout(r, ms));
  const read = () => api('GET', '/health', undefined, { quiet: true });
  const waiting = () => saves.pending + [...uploadStates.values()].flatMap((s) => s.jobs).filter((j) => j.state !== 'failed').length;
  let install = false;

  async function installed(to) {
    await api('POST', '/update', {}, { quiet: true, gesture: false });
    for (;;) {
      await pause(2000);
      const now = await read().catch(() => null);
      if (now && !newer(now.version, to)) return;
      if (now?.updateFailed) throw new Error(now.updateFailed.reason);
    }
  }

  const updates = state.updates = run({
    from,
    can: () => h.updates !== false,
    held: () => !!document.querySelector(BUSY),
    async check() {
      const now = await read();
      install = !newer(from, now.version);
      const to = install ? now.installs && now.latestRelease : now.version;
      return newer(from, to) ? `v${to}` : null;
    },
    pending: waiting,
    async save() {
      commitActiveEdit();
      for (let n = 0; n < 40; n++) {
        await flushDocSaves();
        if (!waiting()) return 0;
        await pause(250);
      }
      return waiting();
    },
    update: async (to) => { if (install) await installed(to); },
    reload: () => location.reload(),
    memory: {
      get() {
        try { return JSON.parse(sessionStorage.getItem('wv-update')); } catch { return null; }
      },
      set(v) {
        try { if (v) sessionStorage.setItem('wv-update', JSON.stringify(v)); else sessionStorage.removeItem('wv-update'); } catch {}
      },
    },
    draw(v, press) {
      UpdateButton.draw(updateSlot(), v, press);
      if (v?.label === 'Updated') WeavePrefs.write('wv-news', from);
      document.body.classList.toggle('update-waits', !!v?.dot);
      document.querySelectorAll('.nav-menu').forEach(labelNavMenu);
    },
  });
  addEventListener('offline', updates.lost);
  addEventListener('online', updates.back);
}
