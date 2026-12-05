import test from 'node:test';
import assert from 'node:assert/strict';
import { APP, HTML, read } from './lib/source.mjs';
const BOOT = read('public/ws-boot.js');
const TAG = '<script src="/ws-boot.js"></script>';
test('the workspace rail paints before first paint, after the rail and the wordmark are parsed (Issue #1283)', () => {
  const boot = HTML.indexOf(TAG);
  assert.ok(boot > 0, `index.html loads /ws-boot.js with ${TAG}`);
  assert.ok(boot > HTML.indexOf('id="ws-list"'), 'the script runs after the rail list it fills');
  assert.ok(boot > HTML.indexOf('id="ws-name"'), 'the script runs after the wordmark it writes');
  assert.ok(boot < HTML.indexOf('<script src="/app.js" defer></script>'), 'the rail is up before the deferred boot');
  assert.doesNotMatch(HTML.slice(boot, HTML.indexOf('</script>', boot)), /\bdefer\b|\basync\b/, 'a deferred rail script lands after first paint');
});
test('the rail boot depends on nothing (Issue #1283)', () => {
  assert.doesNotMatch(BOOT, /\bimport\b|\brequire\(|WeavePrefs|chipCore|weaveChip|\bapi\(/, 'a script that runs before first paint can depend on nothing');
  assert.match(BOOT, /localStorage/, 'the rail comes from the cache the last answer wrote');
  assert.match(BOOT, /weaveWsRail/, 'the boot publishes the renderer and the cache app.js reuses');
});
test('one renderer draws the cached rail and the answered rail (Issue #1283)', () => {
  const rail = APP.slice(APP.indexOf('async function buildWsRail'), APP.indexOf('const servesBareRoot'));
  assert.match(rail, /weaveWsRail\.chipEl\(/, 'buildWsRail draws its chips through the boot renderer');
  assert.match(rail, /weaveWsRail\.write\(/, 'a successful answer writes the cache the next paint reads');
  assert.ok(rail.indexOf('weaveWsRail.write(') > rail.indexOf("api('GET', '/workspaces')"), 'only an answered list is cached');
});
test('signing out forgets the cached rail (Issue #1283)', () => {
  const out = APP.slice(APP.indexOf('const postLogout'), APP.indexOf('async function signOutEverywhere'));
  assert.match(out, /weaveWsRail\.forget\(\)/, 'the next account never sees the last account chips');
});
const CHIP = { id: 'a1', name: 'acme', href: '/w/a1/', bare: true, cls: 'ws-icon ws-letter hue-1', fallback: 'ws-letter hue-1', title: 'acme', logo: null, letter: 'A' };
function bootWith({ cookie = '', held = null } = {}) {
  const store = new Map(held ? [['weave-ws-rail', JSON.stringify(held)]] : []);
  const reads = [];
  const order = [];
  const document = {
    get cookie() { order.push('cookie'); return cookie; },
    set cookie(v) { throw new Error(`the boot never writes a cookie: ${v}`); },
    getElementById: () => null,
    createElement: () => ({}),
  };
  const localStorage = {
    getItem: (k) => { reads.push(k); order.push('cache'); return store.get(k) ?? null; },
    setItem: (k, v) => store.set(k, v),
    removeItem: (k) => store.delete(k),
  };
  const window = { document, localStorage, location: { pathname: '/' } };
  new Function('window', BOOT)(window);
  return { rail: window.weaveWsRail, reads, order, store };
}
test('a cache written under another identity is never read back (Issue #1850)', () => {
  assert.equal(bootWith({ cookie: 'wv_rail_id=bbbb', held: { who: 'aaaa', chips: [CHIP] } }).rail.read(), null, 'a mismatched stamp means no chips');
  assert.equal(bootWith({ cookie: 'other=1', held: { who: 'aaaa', chips: [CHIP] } }).rail.read(), null, 'a missing stamp means no chips');
  assert.equal(bootWith({ cookie: 'wv_rail_id=aaaa', held: { chips: [CHIP] } }).rail.read(), null, 'an unstamped cache from before the stamp means no chips');
  assert.deepEqual(bootWith({ cookie: 'x=1; wv_rail_id=aaaa', held: { who: 'aaaa', chips: [CHIP] } }).rail.read(), [CHIP], 'the same identity reads its own chips');
});
test('the boot reads the identity stamp before the cached list, and a missing stamp leaves the list unread (Issue #1850)', () => {
  const missing = bootWith({ held: { who: 'aaaa', chips: [CHIP] } });
  missing.order.length = 0;
  missing.reads.length = 0;
  assert.equal(missing.rail.read(), null);
  assert.deepEqual(missing.reads, [], 'with no stamp the cached list is never read');
  const matched = bootWith({ cookie: 'wv_rail_id=aaaa', held: { who: 'aaaa', chips: [CHIP] } });
  matched.order.length = 0;
  matched.rail.read();
  assert.deepEqual(matched.order, ['cookie', 'cache'], 'the stamp is read first');
});
test('the cache is written under the stamp the server set, and not at all without one (Issue #1850)', () => {
  const stamped = bootWith({ cookie: 'wv_rail_id=aaaa' });
  stamped.rail.write([CHIP]);
  assert.deepEqual(JSON.parse(stamped.store.get('weave-ws-rail')), { who: 'aaaa', chips: [CHIP] });
  const bare = bootWith({ held: { who: 'old', chips: [CHIP] } });
  bare.rail.write([CHIP]);
  assert.equal(bare.store.has('weave-ws-rail'), false, 'an answer with no stamp to file it under drops the cache');
});
