import test from 'node:test';
import assert from 'node:assert/strict';
import { launch, engineOf, eventually } from './lib/browser.mjs';
import { spyExits } from './lib/exits.mjs';

const s = await launch('exit-menus', (weave) => {
  weave.createSpace({ name: 'S' });
  weave.createTable({ space: 'S', name: 'T' });
});

const PHONE = { viewport: { width: 390, height: 844 } };
const kinds = {
  menu: () => menu([{ section: 'organize', label: 'Rename', icon: 'lucide:pencil', hint: 'R', run: () => {} }, { section: 'organize', label: 'Move', run: () => {} }], { anchor: trigger }),
  popover: () => showPopover(trigger, [Object.assign(document.createElement('button'), { className: 'chip-pop-row', textContent: 'One' })]),
  picker: () => searchPicker({ anchor: trigger, title: 'Space', options: Array.from({ length: 30 }, (_, i) => ({ id: `o${i}`, label: `Option ${i}` })), currentId: 'o2', onPick: () => {} }),
  multi: () => searchPicker({ anchor: trigger, title: 'People', options: Array.from({ length: 12 }, (_, i) => ({ id: `o${i}`, label: `Person ${i}` })), onPick: () => {}, multi: { selected: [], onCommit: () => {} } }),
  value: () => valuePop({ anchor: trigger, title: 'Number', onApply: () => {} }),
  controls: () => tableControlPopover(trigger, { id: 'x' }, 'table-group-popover', [tableControlHeader('Group', () => document.querySelector('.chip-pop').remove())]),
};

if (s) {
  const { base, browser } = s;
  const open = async (options = {}, from = browser) => {
    const page = await from.newPage(options);
    await spyExits(page);
    await page.goto(base, { waitUntil: 'networkidle' });
    await page.evaluate((all) => {
      const b = Object.assign(document.createElement('button'), { id: 'trigger', className: 'btn table-group-btn', textContent: 'Open' });
      b.style.cssText = 'position: fixed; left: 500px; top: 120px; z-index: 5';
      if (innerWidth < 500) b.style.left = '40px';
      document.querySelector('#main').append(b);
      b.focus();
      globalThis.make = Object.fromEntries(Object.entries(all).map(([name, body]) => [name, new Function(`return (${body})()`)]));
    }, Object.fromEntries(Object.entries(kinds).map(([name, make]) => [name, String(make)])));
    return page;
  };
  const ready = async (page) => {
    await page.evaluate(() => { make.popover(); document.querySelector('.chip-pop').remove(); });
    await page.waitForFunction(() => exitsReady());
  };
  const leave = (page, name) => page.evaluate((kind) => {
    make[kind]();
    const pop = document.querySelector('.chip-pop');
    finishMotion(pop);
    const before = look(pop);
    const target = pop.contains(document.activeElement) ? document.activeElement : pop.querySelector('input, button') ?? pop;
    target.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    const twins = exits('.chip-pop');
    const move = twins.map((n) => motion(n)[0]);
    for (const n of twins) for (const a of n.getAnimations()) { a.pause(); a.currentTime = 0; }
    return { live: document.querySelectorAll('.chip-pop, .picker-pop, [role="menu"]').length, count: twins.length, move, before, after: twins.length ? look(twins[0]) : null,
      focus: document.activeElement.id, expanded: trigger.getAttribute('aria-expanded') };
  }, name);

  for (const colorScheme of ['light', 'dark']) {
    test(`every kind of menu leaves the way it came and looks the same doing it, ${colorScheme} theme`, async () => {
      const page = await open({ colorScheme });
      await ready(page);
      for (const name of Object.keys(kinds)) {
        const seen = await leave(page, name);
        assert.deepEqual([seen.live, seen.count, seen.focus], [0, 1, 'trigger'], name);
        assert.deepEqual(seen.move, [{ duration: 120, fill: 'both', easing: 'ease-out', opacity: '0', translate: '0px -4px', scale: '0.985' }], name);
        assert.deepEqual(seen.after, seen.before, name);
        assert.notEqual(seen.expanded, 'true', name);
      }
      assert.equal(await eventually(() => page.evaluate(() => exits('.chip-pop').length), 0), 0);
      await page.close();
    });

    test(`phone sheets drop 24 px and fade with their shade, ${colorScheme} theme`, async () => {
      const page = await open({ ...PHONE, colorScheme });
      await ready(page);
      for (const name of ['menu', 'picker', 'multi', 'value', 'controls']) {
        const seen = await leave(page, name);
        assert.deepEqual([seen.live, seen.count, seen.focus], [0, 1, 'trigger'], name);
        assert.deepEqual(seen.move, [{ duration: 120, fill: 'both', easing: 'ease-out', opacity: '0', translate: '0px 24px', scale: 'none' }], name);
        assert.deepEqual(seen.after, seen.before, name);
      }
      await page.close();
    });
  }

  test('reduced motion keeps the fade and drops the movement', async () => {
    for (const size of [{}, PHONE]) {
      const page = await open({ ...size, reducedMotion: 'reduce' });
      await ready(page);
      for (const name of Object.keys(kinds)) {
        const { move: [m] } = await leave(page, name);
        assert.deepEqual([m.duration, m.easing, m.opacity, m.translate, m.scale], [120, 'linear', '0', 'none', 'none'], name);
      }
      await page.close();
    }
  });

  test('a new menu drops the one still leaving, and fast repeated toggling ends where it should', async () => {
    const page = await open();
    await ready(page);
    const seen = await page.evaluate(() => {
      const count = () => [document.querySelectorAll('.chip-pop').length, exits('.chip-pop').length];
      const steps = [];
      make.menu(); steps.push(count());
      make.menu(); steps.push(count());
      make.menu(); steps.push(count());
      make.picker(); steps.push(count());
      make.value(); steps.push(count());
      make.controls(); steps.push(count());
      make.controls(); steps.push(count());
      return steps;
    });
    assert.deepEqual(seen, [[1, 0], [0, 1], [1, 0], [1, 0], [1, 0], [1, 0], [0, 1]]);
    await page.close();
  });

  test('a picker opened from a table popover leaves over it, not under it', async () => {
    const page = await open();
    await ready(page);
    const seen = await page.evaluate(() => {
      make.controls();
      const popover = document.querySelector('.table-control-popover');
      searchPicker({ anchor: popover.querySelector('button'), options: [{ id: 'a', label: 'One' }], onPick: () => {} });
      document.querySelector('.picker-pop').remove();
      const [twin] = exits('.picker-pop');
      return { stays: popover.isConnected, over: Number(getComputedStyle(twin).zIndex) > Number(getComputedStyle(popover).zIndex) };
    });
    assert.deepEqual(seen, { stays: true, over: true });
    await page.close();
  });

  test('a click where a menu was leaving reaches the page', async () => {
    const page = await open();
    await ready(page);
    const hit = await page.evaluate(() => {
      make.menu();
      const r = document.querySelector('.chip-pop').getBoundingClientRect();
      const at = [r.left + r.width / 2, r.top + r.height / 2];
      const over = document.elementFromPoint(...at).closest('.chip-pop') !== null;
      openMenu.close();
      return { over, after: document.querySelector('#main').contains(document.elementFromPoint(...at)), leaving: exits('.chip-pop').length };
    });
    assert.deepEqual(hit, { over: true, after: true, leaving: 1 });
    await page.close();
  });

  for (const engine of ['chromium', 'webkit']) {
    test(`a sheet pulled down leaves from where the finger let go, in ${engine}`, async () => {
      const page = await open(PHONE, await engineOf(engine));
      await ready(page);
      await page.evaluate(() => { make.menu(); finishMotion(document.querySelector('.chip-pop')); });
      const grip = await page.locator('.chip-pop .sheet-grip').boundingBox();
      const [x, y] = [grip.x + grip.width / 2, grip.y + grip.height / 2];
      await page.evaluate(() => {
        const pop = document.querySelector('.chip-pop');
        globalThis.rest = pop.getBoundingClientRect().top;
        addEventListener('pointerup', () => {
          const [twin] = exits('.chip-pop');
          for (const a of twin.getAnimations()) { a.pause(); a.currentTime = 0; }
          globalThis.left = twin.getBoundingClientRect().top;
        });
      });
      await page.mouse.move(x, y);
      await page.mouse.down();
      await page.mouse.move(x, y + 60, { steps: 4 });
      await page.mouse.move(x, y + 90, { steps: 4 });
      await page.mouse.up();
      const { rest, left, live } = await page.evaluate(() => ({ rest: globalThis.rest, left: globalThis.left, live: document.querySelectorAll('.chip-pop').length }));
      assert.equal(live, 0);
      assert.ok(Math.abs(left - rest - 90) < 1.5, `it stood ${left - rest} px down, not 90`);
      await page.close();
    });
  }
}
