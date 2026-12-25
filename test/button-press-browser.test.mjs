import test from 'node:test';
import assert from 'node:assert/strict';
import { launch, engineOf, eventually, styleOf } from './lib/browser.mjs';

let table;
const s = await launch('button-press', (weave) => {
  weave.createSpace({ name: 'S' });
  table = weave.createTable({ space: 'S', name: 'T' });
});

if (s) {
  const { base, browser } = s;
  const open = async (options = {}, from = browser) => {
    const page = await from.newPage(options);
    await page.goto(`${base}/#/table/${table.id}`, { waitUntil: 'networkidle' });
    await page.waitForSelector('#main .new-record-btn', { state: 'attached' });
    return page;
  };
  const middle = (page, selector) => page.locator(selector).first().evaluate((n) => {
    const r = n.getBoundingClientRect();
    return [r.left + r.width / 2, r.top + r.height / 2];
  });
  const boxes = (page) => page.evaluate(() => [...document.querySelectorAll('#main .btn, #main .crumb, #main .wv-grid')].map((n) => `${n.offsetLeft},${n.offsetTop} ${n.offsetWidth}x${n.offsetHeight}`));
  const NEW = '#main .new-record-btn';

  for (const colorScheme of ['light', 'dark']) {
    test(`a held button settles at 97% and a little darker over 100 ms, then springs back, ${colorScheme} theme`, async () => {
      const page = await open({ colorScheme });
      const at = await middle(page, NEW);
      await page.mouse.move(...at);
      const before = await boxes(page);
      const timing = await page.locator(NEW).evaluate((n) => {
        const { transitionProperty, transitionDuration, transitionTimingFunction } = getComputedStyle(n);
        const parts = transitionTimingFunction.split(/,(?![^(]*\))/).map((x) => x.trim());
        return Object.fromEntries(transitionProperty.split(', ').map((p, i) => [p, `${transitionDuration.split(', ')[i]} ${parts[i]}`]));
      });
      assert.deepEqual([timing.scale, timing.filter, timing['background-color']], ['0.1s ease-out', '0.1s ease-out', '0.15s ease-in-out']);
      await page.mouse.down();
      assert.equal(await styleOf(page.locator(NEW), 'scale', '0.97'), '0.97');
      assert.equal(await styleOf(page.locator(NEW), 'filter', 'brightness(0.96)'), 'brightness(0.96)');
      assert.deepEqual(await boxes(page), before, 'nothing around the button moves');
      await page.mouse.move(5, 5);
      await page.mouse.up();
      assert.equal(await styleOf(page.locator(NEW), 'scale', 'none'), 'none');
      assert.equal(await styleOf(page.locator(NEW), 'filter', 'none'), 'none');
      await page.close();
    });
  }

  test('a finger gets the same answer on a phone', async () => {
    const page = await open({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
    const target = '#main .table-tools-btn';
    const [x, y] = await middle(page, target);
    const cdp = await page.context().newCDPSession(page);
    const held = cdp.send('Input.synthesizeTapGesture', { x, y, duration: 800, gestureSourceType: 'touch' });
    assert.equal(await styleOf(page.locator(target), 'scale', '0.97'), '0.97');
    await held;
    assert.equal(await styleOf(page.locator(target), 'scale', 'none'), 'none');
    await page.close();
  });

  test('the page listens for touches, which an iPhone needs before it marks a press', async () => {
    const page = await browser.newPage();
    await page.addInitScript(() => {
      const add = EventTarget.prototype.addEventListener;
      EventTarget.prototype.addEventListener = function (type, run, how) {
        if (type === 'touchstart' && (!this || this === window || this === document)) globalThis.touchHeard = how?.passive === true;
        return add.call(this ?? window, type, run, how);
      };
    });
    await page.goto(`${base}/#/`, { waitUntil: 'networkidle' });
    assert.equal(await page.evaluate(() => globalThis.touchHeard), true);
    await page.close();
  });

  test('a pressed button leaves its text exactly as it was, and its group keeps its place', async () => {
    const page = await open();
    await page.evaluate(() => {
      const box = document.createElement('div');
      box.id = 'probe';
      box.style.cssText = 'position: fixed; left: 40px; top: 300px; z-index: 99999; width: 320px; background: #fff; padding: 8px';
      box.innerHTML = '<div class="btn-group"><button class="btn">Left side</button><button class="btn">Middle</button><button class="btn">Right side</button></div>';
      document.body.append(box);
    });
    const group = page.locator('#probe');
    const middleOne = group.locator('.btn').nth(1);
    const slots = () => group.evaluate((n) => [...n.querySelectorAll('.btn')].map((b) => [b.offsetLeft, b.offsetWidth, b.offsetHeight]));
    const still = async () => {
      let last = await group.screenshot();
      for (let i = 0; i < 40; i++) {
        const next = await group.screenshot();
        if (next.equals(last)) return next;
        last = next;
      }
      return last;
    };
    await page.mouse.move(...await middle(page, '#probe .btn:nth-child(2)'));
    await page.mouse.move(5, 5);
    const at = await slots();
    const before = await still();
    await page.mouse.move(...await middle(page, '#probe .btn:nth-child(2)'));
    await page.mouse.down();
    assert.equal(await styleOf(middleOne, 'scale', '0.97'), '0.97');
    assert.deepEqual(await slots(), at);
    await page.mouse.up();
    await page.mouse.move(5, 5);
    assert.equal(await styleOf(middleOne, 'scale', 'none'), 'none');
    assert.equal(await styleOf(middleOne, 'filter', 'none'), 'none');
    await page.evaluate(() => document.activeElement.blur());
    assert.equal(await eventually(async () => (await still()).equals(before), true), true, 'the text is as sharp as before the press');
    await page.close();
  });

  test('reduced motion only darkens', async () => {
    const page = await open({ reducedMotion: 'reduce' });
    await page.mouse.move(...await middle(page, NEW));
    await page.mouse.down();
    assert.equal(await styleOf(page.locator(NEW), 'filter', 'brightness(0.96)'), 'brightness(0.96)');
    assert.equal(await page.locator(NEW).evaluate((n) => getComputedStyle(n).scale), 'none');
    await page.close();
  });

  test('a disabled button does not answer', async () => {
    const page = await open();
    for (const set of [(n) => { n.disabled = true; }, (n) => { n.disabled = false; n.classList.add('disabled'); }, (n) => { n.classList.remove('disabled'); n.setAttribute('aria-disabled', 'true'); }]) {
      await page.locator(NEW).evaluate(set);
      await page.locator(NEW).evaluate((n) => { n.style.pointerEvents = 'auto'; });
      await page.mouse.move(...await middle(page, NEW));
      await page.mouse.down();
      await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));
      assert.deepEqual(await page.locator(NEW).evaluate((n) => { const c = getComputedStyle(n); return [c.scale, c.filter]; }), ['none', 'none']);
      await page.mouse.move(5, 5);
      await page.mouse.up();
    }
    await page.close();
  });

  test('buttons that fade in keep the timed press', async () => {
    const page = await open();
    const seen = await page.evaluate(() => {
      const has = (n) => ['scale', 'filter'].every((p) => getComputedStyle(n).transitionProperty.split(', ').includes(p));
      const probe = document.createElement('div');
      probe.innerHTML = '<table class="wv-grid"><tbody><tr><td><span class="ms-box"><button class="btn"></button></span></td></tr></tbody></table><div class="doc-section"><span class="doc-dl"><button class="btn dots-btn"></button></span></div>';
      document.body.append(probe);
      return [...document.querySelectorAll('.btn')].filter((n) => !has(n)).map((n) => n.className);
    });
    assert.deepEqual(seen, []);
    await page.close();
  });

  for (const engine of ['chromium', 'webkit']) {
    test(`a slow press on the very edge still clicks, in ${engine}`, async () => {
      const page = await open({}, await engineOf(engine));
      const wide = await page.evaluate(() => {
        const b = Object.assign(document.createElement('button'), { className: 'btn btn-primary', textContent: 'Wide' });
        b.style.cssText = 'position: fixed; left: 40px; top: 300px; width: 400px; z-index: 99999';
        b.onclick = () => { globalThis.clicks = (globalThis.clicks ?? 0) + 1; };
        document.body.append(b);
        const r = b.getBoundingClientRect();
        return { left: r.left, right: r.right, top: r.top, y: r.top + r.height / 2, x: r.left + r.width / 2 };
      });
      const button = page.locator('.btn', { hasText: 'Wide' });
      const spots = [[wide.left + 1, wide.y], [wide.right - 1, wide.y], [wide.x, wide.top + 0.2]];
      for (const at of spots) {
        await page.mouse.move(...at);
        await page.mouse.down();
        await styleOf(button, 'scale', '0.97');
        await page.mouse.up();
        await styleOf(button, 'scale', 'none');
      }
      assert.equal(await page.evaluate(() => globalThis.clicks), spots.length);
      await page.close();
    });
  }

  test('a menu lines up with its button after a slow press as after an instant click', async () => {
    const page = await open();
    for (const kind of ['menu', 'popover']) {
      await page.evaluate((k) => {
        document.querySelector('#wide')?.remove();
        const b = Object.assign(document.createElement('button'), { id: 'wide', className: 'btn', textContent: 'Wide' });
        b.style.cssText = 'position: fixed; left: 40px; top: 300px; width: 400px; z-index: 99999';
        b.onclick = () => (k === 'menu' ? menu([{ section: 'organize', label: 'Rename', run: () => {} }], { anchor: b }) : showPopover(b, [Object.assign(document.createElement('button'), { className: 'chip-pop-row', textContent: 'One' })]));
        document.body.append(b);
      }, kind);
      const button = page.locator('#wide');
      const place = () => page.locator('.chip-pop').evaluate((n) => [n.style.left, n.style.top]);
      await button.evaluate((n) => n.click());
      const wanted = await place();
      await page.keyboard.press('Escape');
      await page.mouse.move(240, 310);
      await page.mouse.down();
      await styleOf(button, 'scale', '0.97');
      await page.mouse.up();
      assert.deepEqual(await place(), wanted, kind);
      await page.keyboard.press('Escape');
    }
    await page.close();
  });
}
