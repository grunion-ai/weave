import test from 'node:test';
import assert from 'node:assert/strict';
import { launch, engineOf, eventually } from './lib/browser.mjs';

const s = await launch('exit-motion', (weave) => {
  weave.createSpace({ name: 'S' });
  weave.createTable({ space: 'S', name: 'T' });
});

const PAINT = ['color', 'font-family', 'outline-offset', '--tblr-primary-lt', '--tblr-disabled-bg', 'background-color', 'border-top-color', 'border-top-width', 'border-top-left-radius', 'box-shadow', 'font-size', 'font-weight', 'line-height', 'padding-left', 'padding-top', 'display', 'width', 'height'];

const spy = ({ paint }) => {
  const attach = Element.prototype.attachShadow;
  Element.prototype.attachShadow = function (init) {
    const root = attach.call(this, init);
    if (this.id === 'wv-exits') globalThis.exitRoot = root;
    return root;
  };
  globalThis.exits = (kind) => [...(globalThis.exitRoot?.querySelectorAll(kind) ?? [])];
  globalThis.exitsReady = () => { const links = exits('link'); return links.length > 0 && links.every((l) => l.sheet); };
  globalThis.look = (node) => [node, ...node.querySelectorAll('*')].map((n) => {
    const style = getComputedStyle(n);
    const at = n.getBoundingClientRect();
    return `${n.localName}.${(n.getAttribute('class') ?? '').replace(/ ?wv-exit$/, '')} ${Math.round(at.left)},${Math.round(at.top)} ${paint.map((p) => style.getPropertyValue(p)).join('|')}`;
  });
  globalThis.motion = (node) => node.getAnimations().map((a) => {
    const { duration, fill } = a.effect.getTiming();
    const last = a.effect.getKeyframes().at(-1);
    return { duration, fill, easing: a.effect.getKeyframes()[0].easing, opacity: last.opacity ?? null, translate: last.translate ?? null };
  });
  globalThis.finishMotion = (node) => { for (const a of node.getAnimations({ subtree: true })) a.finish(); };
  globalThis.openTray = () => tray('New thing', [
    Object.assign(document.createElement('input'), { name: 'name', className: 'form-control' }),
    Object.assign(document.createElement('textarea'), { name: 'note', className: 'form-control' }),
  ], () => {});
};

if (s) {
  const { base, browser } = s;
  const open = async (options = {}, from = browser) => {
    const page = await from.newPage(options);
    await page.addInitScript(spy, { paint: PAINT });
    await page.goto(base, { waitUntil: 'networkidle' });
    return page;
  };
  const PHONE = { viewport: { width: 390, height: 844 } };

  for (const colorScheme of ['light', 'dark']) {
    test(`a dismissed message fades and sinks from where it stood, ${colorScheme} theme`, async () => {
      const page = await open({ colorScheme });
      await page.evaluate(() => toast('Task created', false, { label: 'Undo', run: () => {} }));
      await page.waitForFunction(() => exitsReady());
      const seen = await page.evaluate(() => {
        const node = document.querySelector('.wv-toast');
        finishMotion(node);
        const before = look(node);
        const { left, top, width, height } = node.getBoundingClientRect();
        node.querySelector('.wv-toast-close').click();
        const [twin] = exits('.wv-toast');
        const move = motion(twin);
        for (const a of twin.getAnimations()) { a.pause(); a.currentTime = 0; }
        const stage = twin.parentElement;
        const hit = document.elementFromPoint(left + width / 2, top + height / 2);
        return { live: document.querySelectorAll('.wv-toast').length, up: toastsUp.length, move, before, after: look(twin), inert: stage.inert, hidden: stage.getAttribute('aria-hidden'), hit: hit.id === 'wv-exits' };
      });
      assert.equal(seen.live, 0, 'the page has no message as soon as it is dismissed');
      assert.equal(seen.up, 0);
      assert.deepEqual(seen.move, [{ duration: 120, fill: 'both', easing: 'ease-out', opacity: '0', translate: '0px 6px' }]);
      assert.deepEqual(seen.after, seen.before, 'the leaving message looks like the one it replaces');
      assert.deepEqual([seen.inert, seen.hidden, seen.hit], [true, 'true', false], 'it takes no focus, no clicks and has no place in the accessibility tree');
      assert.equal(await eventually(() => page.evaluate(() => exits('.wv-toast').length), 0), 0);
      await page.close();
    });

    test(`a closed tray slides out under a fading backdrop, ${colorScheme} theme`, async () => {
      const page = await open({ colorScheme });
      await page.evaluate(() => { document.querySelector('#search-btn').focus(); openTray(); });
      await page.fill('#tray input[name="name"]', 'Venue visit');
      await page.fill('#tray textarea', 'Bring the plans\n'.repeat(20).trim());
      await page.evaluate(() => { document.querySelector('#tray textarea').scrollTop = 30; });
      await page.waitForFunction(() => exitsReady());
      const seen = await page.evaluate(() => {
        const back = document.querySelector('#tray-back');
        finishMotion(back);
        const before = look(back);
        document.activeElement.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
        const [twin] = exits('#tray-back');
        const box = twin.querySelector('#tray');
        const move = { back: motion(twin), box: motion(box) };
        for (const a of twin.getAnimations({ subtree: true })) { a.pause(); a.currentTime = 0; }
        return { live: document.querySelectorAll('#tray-back, #tray, [role="dialog"]').length, focus: document.activeElement.id, held: document.querySelector('#app').inert, move,
          before, after: look(twin), text: [...twin.querySelectorAll('input, textarea')].map((n) => n.value), scrolled: twin.querySelector('textarea').scrollTop };
      });
      assert.equal(seen.live, 0, 'the page has no tray as soon as it closes');
      assert.equal(seen.focus, 'search-btn', 'focus is back on the opener as the exit starts');
      assert.equal(seen.held, false, 'the page answers again as the exit starts');
      const [back] = seen.move.back;
      const [box] = seen.move.box;
      assert.deepEqual([back.duration, back.easing, back.opacity], [120, 'ease-out', '0']);
      assert.deepEqual([box.duration, box.easing, box.opacity, box.translate], [120, 'ease-out', null, '24px']);
      assert.deepEqual(seen.after, seen.before, 'the leaving tray looks like the one it replaces');
      assert.deepEqual(seen.text, ['Venue visit', 'Bring the plans\n'.repeat(20).trim()]);
      assert.equal(seen.scrolled, 30);
      assert.equal(await eventually(() => page.evaluate(() => exits('#tray-back').length), 0), 0);
      await page.close();
    });
  }

  test('a phone tray leaves the way it came, across the whole screen', async () => {
    const page = await open(PHONE);
    await page.evaluate(() => openTray());
    await page.waitForFunction(() => exitsReady());
    const seen = await page.evaluate(() => {
      document.querySelector('.tray-actions .btn').click();
      const [twin] = exits('#tray-back');
      return motion(twin.querySelector('#tray'))[0].translate;
    });
    assert.equal(seen, '100%');
    await page.close();
  });

  test('reduced motion keeps the fade and drops the movement', async () => {
    const page = await open({ reducedMotion: 'reduce' });
    await page.evaluate(() => { toast('Saved'); openTray(); });
    await page.waitForFunction(() => exitsReady());
    const seen = await page.evaluate(() => {
      document.querySelector('.wv-toast-close').click();
      document.querySelector('.tray-actions .btn').click();
      return { toast: motion(exits('.wv-toast')[0]), back: motion(exits('#tray-back')[0]), box: motion(exits('#tray')[0]) };
    });
    for (const [m] of [seen.toast, seen.back]) assert.deepEqual([m.duration, m.easing, m.opacity, m.translate], [120, 'linear', '0', 'none']);
    assert.deepEqual(seen.box, [], 'the tray itself does not move');
    await page.close();
  });

  test('a new message or tray drops the one still leaving', async () => {
    const page = await open();
    await page.evaluate(() => { toast('One'); openTray(); });
    await page.waitForFunction(() => exitsReady());
    const seen = await page.evaluate(() => {
      const count = () => [exits('.wv-toast').length, exits('#tray-back').length];
      document.querySelector('.wv-toast-close').click();
      document.querySelector('.tray-actions .btn').click();
      const leaving = count();
      toast('Two');
      const afterToast = count();
      openTray();
      const afterTray = count();
      for (const word of ['Three', 'Four', 'Five']) toast(word);
      return { leaving, afterToast, afterTray, full: count(), up: document.querySelectorAll('.wv-toast').length };
    });
    assert.deepEqual(seen, { leaving: [1, 1], afterToast: [0, 1], afterTray: [0, 0], full: [0, 0], up: 3 });
    await page.close();
  });

  test('a message leaves in one frame when another moves into its place', async () => {
    const page = await open();
    await page.evaluate(() => { toast('Older'); toast('Newer'); });
    await page.waitForFunction(() => exitsReady());
    const seen = await page.evaluate(() => {
      const names = () => exits('.wv-toast').map((n) => n.querySelector('.wv-toast-msg').textContent);
      dropToast(toastsUp[1]);
      const newer = names();
      dropToast(toastsUp[0]);
      return { newer, older: names() };
    });
    assert.deepEqual(seen, { newer: [], older: ['Older'] });
    await page.close();
  });

  test('a leaving element goes even when its animation never ends', async () => {
    const page = await open();
    await page.evaluate(() => { toast('Saved'); openTray(); });
    await page.waitForFunction(() => exitsReady());
    const held = await page.evaluate(() => {
      document.querySelector('.wv-toast-close').click();
      document.querySelector('.tray-actions .btn').click();
      const all = exits('.wv-toast, #tray-back');
      for (const n of all) for (const a of n.getAnimations({ subtree: true })) a.pause();
      return all.length;
    });
    assert.equal(held, 2);
    assert.equal(await eventually(() => page.evaluate(() => exits('.wv-toast, #tray-back').length), 0), 0);
    await page.close();
  });

  test('closing halfway through the entrance starts from there', async () => {
    const page = await open(PHONE);
    await page.evaluate(() => { openTray(); });
    await page.waitForFunction(() => exitsReady());
    const seen = await page.evaluate(() => {
      document.querySelector('.tray-actions .btn').click();
      openTray();
      const [a] = document.querySelector('#tray').getAnimations();
      a.pause();
      a.currentTime = 60;
      const from = document.querySelector('#tray').getBoundingClientRect().left;
      document.querySelector('.tray-actions .btn').click();
      const twin = exits('#tray')[0];
      const [b] = twin.getAnimations();
      b.pause();
      b.currentTime = 0;
      return { from, to: twin.getBoundingClientRect().left };
    });
    assert.ok(seen.from > 10, `the tray was still on its way in, at ${seen.from}`);
    assert.ok(Math.abs(seen.from - seen.to) < 1, `the exit starts at ${seen.to}, not at ${seen.from}`);
    await page.close();
  });

  test('Safari draws the same exits', async () => {
    const page = await open(PHONE, await engineOf('webkit'));
    await page.evaluate(() => { toast('Saved'); openTray(); });
    await page.waitForFunction(() => exitsReady());
    const seen = await page.evaluate(() => {
      finishMotion(document.body);
      const before = [look(document.querySelector('.wv-toast')), look(document.querySelector('#tray'))];
      document.querySelector('.wv-toast-close').click();
      document.querySelector('.tray-actions .btn').click();
      const twins = [exits('.wv-toast')[0], exits('#tray')[0]];
      for (const n of twins) for (const a of n.getAnimations()) { a.pause(); a.currentTime = 0; }
      return { before, after: twins.map(look), live: document.querySelectorAll('.wv-toast, #tray').length };
    });
    assert.equal(seen.live, 0);
    assert.deepEqual(seen.after, seen.before);
    assert.equal(await eventually(() => page.evaluate(() => exits('.wv-toast, #tray').length), 0), 0);
    await page.close();
  });
}
