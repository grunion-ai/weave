function runUpdates(h) {
  const { newer, run } = UpdateRules;
  const from = `v${h.version}`;
  const BUSY = `${NAV_KEY_OWNERS}, #bug-panel`;
  const pause = (ms) => new Promise((r) => setTimeout(r, ms));
  const read = () => api('GET', '/health', undefined, { quiet: true });
  const uploads = (failed) => [...uploadStates.values()].flatMap((s) => s.jobs).filter((j) => (failed ? j.state === 'failed' && j.failure?.retry : j.state !== 'failed')).length;
  const moving = () => Math.max(saves.pending, writesOut) + uploads(false);
  const openConflicts = () => toastsUp.filter((t) => t.key?.startsWith('stale:')).length;
  let install = false;

  async function installed(to) {
    await api('POST', '/update', {}, { quiet: true, gesture: false });
    for (const end = Date.now() + 120_000; Date.now() < end;) {
      await pause(2000);
      const now = await read().catch(() => null);
      if (now && !newer(now.version, to)) return;
      if (now?.updateFailed) throw new Error(now.updateFailed.reason);
    }
    throw new Error('no answer');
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
    pending: () => moving() + uploads(true),
    async save() {
      const settled = saves.refused - openConflicts();
      commitActiveEdit();
      for (let n = 0; n < 40; n++) {
        await flushDocSaves();
        if (!moving() || saves.state === 'failed') break;
        await pause(250);
      }
      return moving() + uploads(true) + saves.refused - settled;
    },
    update: async (to) => { if (install) await installed(to); },
    reload: () => location.reload(),
    memory: updateNote,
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
