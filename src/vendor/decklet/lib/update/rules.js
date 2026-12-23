(function (root) {
  const MINUTE = 60e3, AWAY = 15 * MINUTE, HOUR = 60 * MINUTE, LIMIT = 2 * MINUTE, UPDATED = 4000, ANSWERED = 3000;
  const NEXT = {
    current: {check: 'checking'},
    checking: {none: 'current', newer: 'available', lost: 'offline'},
    available: {check: 'checking', press: 'updating', gone: 'current', lost: 'offline'},
    updating: {saved: 'updating', swapped: 'done', stopped: 'failed', lost: 'offline'},
    done: {seen: 'current'},
    failed: {check: 'checking', press: 'updating', gone: 'current', lost: 'offline'},
    offline: {check: 'checking'},
  };
  const parts = v => /^v?(\d+)\.(\d+)\.(\d+)$/.exec(String(v ?? ''))?.slice(1).map(Number);
  function newer(from, to) {
    const a = parts(from), b = parts(to);
    if (!a || !b) return false;
    const i = [0, 1, 2].find(k => a[k] !== b[k]);
    return i != null && b[i] > a[i];
  }
  const some = n => `${n} ${n === 1 ? 'change' : 'changes'}`;
  const unsaved = n => `${some(n)} ${n === 1 ? 'isn’t' : 'aren’t'} saved`;
  const still = from => `Didn’t update. Still on ${from}.`;
  const start = (over = {}) => ({state: 'current', from: '', to: '', asked: false, waiting: false, held: false, shown: false, pending: 0, reason: '', ...over});

  function step(s, event, data = {}) {
    const state = NEXT[s.state]?.[event];
    if (!state) return s;
    const waiting = state === 'offline' ? s.state !== 'checking' || s.asked || s.waiting : state === 'checking' && s.waiting;
    return {...s, asked: false, pending: 0, reason: '', ...data, state, waiting};
  }

  function view(s) {
    if (s.held && !s.shown) return null;
    const offline = s.waiting && {label: 'Offline', icon: 'off', tone: 'mute', name: 'The update waits for the connection'};
    const looks = {
      current: s.asked && {label: 'Up to date', icon: 'check', tone: 'ok', name: `Up to date on ${s.from}`, say: `Up to date on ${s.from}`},
      checking: s.asked ? {label: 'Checking', icon: 'turn', busy: true, name: 'Checking for updates'} : offline,
      available: {label: 'Update', icon: 'up', tone: 'go', press: true, dot: true, name: `Update to ${s.to}`, say: `Version ${s.to} is available`},
      updating: s.pending
        ? {label: 'Saving', icon: 'turn', busy: true, name: `Saving ${some(s.pending)} before the update`}
        : {label: 'Updating', icon: 'turn', busy: true, name: `Updating to ${s.to}`},
      done: {label: 'Updated', icon: 'check', tone: 'ok', name: `Updated to ${s.to}`, say: `Updated to ${s.to}`},
      failed: {label: 'Retry', icon: 'alert', tone: 'bad', press: true, dot: true, name: `Retry the update to ${s.to}`, note: s.reason, say: s.reason},
      offline,
    };
    return looks[s.state] || null;
  }

  function run({from, check = null, pending = () => 0, save = async () => 0, update, reload, can = () => true, held = () => false, draw, memory = null}) {
    let s = start({from}), looked = 0, over = null, leaving = false, hush, wait, gone;
    const pause = ms => new Promise(r => setTimeout(r, ms));
    const face = busy => {
      const o = s.state === 'updating' ? null : over;
      const v = view({...s, ...(o && {state: o.state}), held: busy});
      return v && o ? {...v, name: o.name, say: ''} : v;
    };
    function paint() {
      clearTimeout(wait);
      const busy = held(), v = face(busy);
      if (!v && busy && face(false)) wait = setTimeout(paint, 500);
      s = {...s, shown: !!v};
      draw(v, press);
    }
    const go = (event, data) => { s = step(s, event, data); paint(); };
    const rest = (ms, then) => { clearTimeout(hush); hush = setTimeout(() => { s = then(s); paint(); }, ms); };

    async function look(asked) {
      if (!check || !can() || s.state === 'updating' || s.state === 'done') return;
      if (s.state === 'checking') {
        if (asked) { s = {...s, asked}; paint(); }
        return;
      }
      clearTimeout(hush);
      looked = Date.now();
      const kept = s.waiting || s.state === 'available' || s.state === 'failed';
      if (asked || s.state === 'current' || s.state === 'offline') go('check', {asked});
      let to = null;
      try { to = await check(); } catch {
        if (s.state !== 'checking') return;
        asked = s.asked;
        go('lost');
        if (asked && !kept) rest(ANSWERED, x => ({...x, waiting: false}));
        return;
      }
      if (s.state === 'checking') {
        asked = s.asked;
        go(to ? 'newer' : 'none', to ? {to} : {asked});
        if (!to && asked) rest(ANSWERED, x => ({...x, asked: false}));
      } else if (s.state === 'available' || s.state === 'failed') {
        if (to) { s = {...s, to}; paint(); } else go('gone');
      }
    }

    async function press() {
      if (s.state !== 'available' && s.state !== 'failed') return;
      const to = s.to;
      let limit;
      go('press', {pending: pending()});
      try {
        const left = await save();
        if (s.state !== 'updating') return;
        if (left) return go('stopped', {reason: `${unsaved(left)}. Nothing was updated.`});
        go('saved');
        memory?.set({to});
        await Promise.race([update(to), new Promise((_, no) => { limit = setTimeout(() => no(new Error('no answer')), LIMIT); })]);
        clearTimeout(limit);
        let late = 0;
        while (s.state === 'updating') {
          while (held()) await pause(500);
          late = await save();
          if (late || !held()) break;
        }
        if (s.state !== 'updating') return memory?.set(null);
        if (late) { memory?.set(null); return go('stopped', {reason: `${unsaved(late)}, so this page stays on ${from}.`}); }
        leaving = true;
        reload();
      } catch (err) {
        memory?.set(null);
        if (err instanceof TypeError || err?.code === 'offline') go('lost'); else go('stopped', {reason: err?.reason ?? still(from)});
      } finally { clearTimeout(limit); }
    }

    function rewrite(on, name = '') {
      clearTimeout(gone);
      over = on == null ? null : {state: on ? 'updating' : 'done', name};
      paint();
      if (on === false) gone = setTimeout(() => { over = null; paint(); }, UPDATED);
    }

    const visible = () => root.document?.visibilityState !== 'hidden';
    const seen = () => { if (visible() && Date.now() - looked >= AWAY) look(false); };
    root.document?.addEventListener('visibilitychange', seen);
    setInterval(() => { if (visible() && (s.state === 'offline' || Date.now() - looked >= HOUR)) look(false); }, MINUTE);

    const note = memory?.get();
    memory?.set(null);
    if (note?.to && newer(from, note.to)) s = {...s, state: 'failed', to: note.to, reason: still(from)};
    else if (note?.to) { s = {...s, state: 'done', to: from}; rest(UPDATED, x => step(x, 'seen')); }
    paint();
    look(false);
    return {
      paint, rewrite, seen,
      ask: () => look(true),
      lost: () => { if (!leaving && s.state !== 'checking') go('lost'); },
      back: () => { if (s.state === 'offline') look(false); },
    };
  }

  root.UpdateRules = {NEXT, start, step, view, newer, run};
})(globalThis);
