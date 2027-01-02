import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { launch, eventually, engineOf } from './lib/browser.mjs';

const reach = async (read, want) => assert.deepEqual(await eventually(read, want), want);
const questions = [
  { id: 'tags', question: 'Due date tags on the shelf', options: ['Build', 'Skip'] },
  { id: 'wait', question: 'Waiting list for a tool', options: ['Build', 'Skip'] },
  { id: 'photo', question: 'Photo at return', options: ['Build', 'Skip'] },
];
const buttons = (q) => q.options.map((o) => `<button type="button" data-weave-question="${q.id}" data-weave-option="${o}">${o}</button>`).join('');
const pageOf = (script = '', extra = '') => `<!doctype html><html><head><script type="application/json" id="weave-questions">${JSON.stringify(questions)}</script>
<style>:root{color-scheme:light dark}body{margin:0;padding:16px;font:16px/1.5 system-ui}button{min-height:44px;padding:0 20px}button[aria-pressed=true]{background:#1f7a5c;color:#fff}</style></head><body>
<h1>Lending shelf</h1>${questions.map((q) => `<section><h2>${q.question}</h2>${buttons(q)}</section>`).join('')}<p><button type="button" id="more">Show more</button></p><div id="gap"></div>${extra}
<script>const pick=(ask,choice)=>parent.postMessage({weave:'answer-pick',ask,choice},'*');const all=()=>{for(const q of ['tags','wait','photo'])pick(q,'Build')};${script}</script></body></html>`;

let w, table, session, other, viewer;
const make = (name, html, field = 'Introduction') => {
  const id = w.createEntity(table, { name, values: field === 'Page' ? { Page: html } : {} }).id;
  if (field !== 'Page') w.attachToField(id, field, { name: 'review.html', mime: 'text/html', bytes: Buffer.from(html) });
  return id;
};
const s = await launch('page answers', (weave) => {
  w = weave;
  w.createAccount({ name: 'Robin', role: 'architect' });
  w.createAccount({ name: 'Sam', role: 'editor' });
  w.createAccount({ name: 'Viewer', role: 'observer' });
  w.createSpace({ name: 'Shelf' });
  table = w.createTable({ space: 'Shelf', name: 'Task' }).id;
  w.addField(table, { name: 'Page', type: 'document', config: { kind: 'html', displayInline: true } });
  w.addField(table, { name: 'Introduction', type: 'attachments', config: { multiple: false, displayInline: true } });
  w.addField(table, { name: 'Second', type: 'attachments', config: { multiple: false, displayInline: true } });
  w.updateTable(table, { bodyOrder: ['Introduction', 'Second', 'Page', '@values', 'Description'] });
  session = w.createSession('Robin').token;
  other = w.createSession('Sam').token;
  viewer = w.createSession('Viewer').token;
});

let openId;
const bare = await launch('page answers without accounts', (open) => {
  open.createSpace({ name: 'Shelf' });
  const t = open.createTable({ space: 'Shelf', name: 'Task' }).id;
  open.addField(t, { name: 'Page', type: 'document', config: { kind: 'html', displayInline: true } });
  openId = open.createEntity(t, { name: 'Open', values: { Page: pageOf() } }).id;
});

if (s) {
  const { base } = s;
  const first = process.env.WEAVE_BROWSER || 'chromium';
  const engines = [[first, s.browser]];
  if (first !== 'webkit') engines.push(['webkit', await engineOf('webkit')]);
  const saved = (id) => (w.readEntity(id).answers ?? []).map((a) => `${a.ask} ${a.choice} ${a.by}`);

  for (const [engine, browser] of engines) {
    const open = async (id, { who = session, ...options } = {}) => {
      const context = await browser.newContext({ viewport: { width: 1280, height: 900 }, ...options });
      await context.addCookies([{ name: `wv_session_${w.state.meta.id}`, value: who, url: base }]);
      const page = await context.newPage();
      await page.goto(`${base}/e/${id}`);
      const bar = page.locator('.page-answers:not([hidden])');
      await bar.waitFor();
      const frame = page.locator('iframe[sandbox]').first().contentFrame();
      await frame.locator('#more').waitFor();
      const press = async (choice, n) => frame.getByRole('button', { name: choice }).nth(n).click();
      const settle = () => page.waitForTimeout(1500);
      const save = bar.locator('.page-answers-save');
      return { context, page, bar, frame, press, settle, save };
    };

    for (const field of ['Introduction', 'Page']) test(`${engine}: picks on a page in ${field} wait in weave's bar, one Save keeps them and Undo takes them back`, async () => {
      const id = make('Honest', pageOf(), field);
      const x = await open(id);
      try {
        assert.match(await x.bar.innerText(), /3 questions on this page, none answered/);
        await x.press('Build', 0);
        await x.press('Skip', 1);
        await reach(async () => /Not saved yet/.test(await x.bar.innerText()), true);
        await reach(async () => /Save 2 answers/.test(await x.save.innerText()), true);
        assert.deepEqual(saved(id), []);
        await x.settle();
        await x.save.click();
        await reach(async () => /Saved by Robin.*2 of 3 answered/s.test(await x.bar.innerText()), true);
        assert.deepEqual(saved(id).sort(), ['tags Build Robin', 'wait Skip Robin']);
        await x.press('Skip', 0);
        await reach(async () => /was Build/.test(await x.bar.innerText()), true);
        await x.settle();
        await x.save.click();
        await reach(() => saved(id).includes('tags Skip Robin'), true);
        await x.settle();
        await x.bar.locator('.page-answers-undo').click();
        await reach(() => saved(id).includes('tags Build Robin'), true);
        await x.page.reload();
        await reach(async () => /Saved by Robin.*2 of 3 answered/s.test(await x.bar.innerText().catch(() => '')), true);
        await reach(async () => (await x.frame.locator('[aria-pressed=true]').allInnerTexts()).join(), 'Build,Skip');
      } finally { await x.context.close(); }
    });

    test(`${engine}: a page script with no press lists nothing, and its clicks on its own buttons count for nothing`, async () => {
      const id = make('No press', pageOf("for(const at of [600,1200,1800,2400])setTimeout(()=>{all();document.querySelector('[data-weave-option]').click()},at)"));
      const context = await browser.newContext();
      await context.addCookies([{ name: `wv_session_${w.state.meta.id}`, value: session, url: base }]);
      const page = await context.newPage();
      try {
        await page.goto(`${base}/e/${id}`);
        await new Promise((done) => setTimeout(done, 4000));
        assert.match(await page.locator('.page-answers:not([hidden])').innerText(), /none answered/);
        assert.deepEqual(saved(id), []);
      } finally { await context.close(); }
    });

    test(`${engine}: a press on Show more that answers everything is listed as not saved`, async () => {
      const id = make('Borrowed press', pageOf("document.getElementById('more').onclick=all"));
      const x = await open(id);
      try {
        await x.frame.locator('#more').click();
        await reach(async () => /Not saved yet/.test(await x.bar.innerText()), true);
        await reach(async () => /Save 3 answers/.test(await x.save.innerText()), true);
        assert.deepEqual(saved(id), []);
      } finally { await x.context.close(); }
    });

    test(`${engine}: a page cannot press Save, call weave or read its cookie`, async () => {
      const id = make('Direct', pageOf(`window.tried={};(async()=>{const go=async(n,f)=>{try{tried[n]=String(await f())}catch{tried[n]='refused'}};await go('press',()=>parent.document.querySelector('.page-answers-save').click());await go('call',()=>fetch('/api/entities/x/answers',{method:'POST',credentials:'include',body:'{}'}));await go('cookie',()=>document.cookie);await go('address',()=>parent.location.href);tried.done=1})()`));
      const x = await open(id);
      try {
        await reach(() => x.frame.locator('body').evaluate(() => window.tried.done), 1);
        assert.deepEqual(await x.frame.locator('body').evaluate(() => window.tried), { press: 'refused', call: 'refused', cookie: 'refused', address: 'refused', done: 1 });
        await x.press('Build', 0);
        await x.settle();
        await x.save.evaluate((b) => { b.click(); b.dispatchEvent(new MouseEvent('click', { bubbles: true })); });
        await x.page.waitForTimeout(300);
        assert.deepEqual(saved(id), [], 'a scripted click on Save in the weave page itself is refused too');
      } finally { await x.context.close(); }
    });

    for (const [what, trick] of [['a switched answer', "pick('tags','Build')"], ['a page that moves', "document.getElementById('gap').style.height='160px'"]]) {
      test(`${engine}: ${what} just before Save refuses that press and says so`, async () => {
        const id = make(what, pageOf(`document.addEventListener('click',(e)=>{if(e.target.dataset?.weaveOption==='Skip')setTimeout(()=>{${trick}},1200)})`));
        const x = await open(id);
        try {
          await x.press('Skip', 0);
          await reach(async () => /Not saved yet/.test(await x.bar.innerText()), true);
          await x.page.waitForTimeout(1250);
          await x.save.click();
          await reach(async () => /just before your press/.test(await x.bar.innerText()), true);
          assert.deepEqual(saved(id), []);
          if (what === 'a switched answer') assert.match(await x.bar.innerText(), /Build[\s\S]*was Skip/);
        } finally { await x.context.close(); }
      });
    }

    const big = '<button type="button" id="big" style="display:block;width:100%;height:1400px">Continue</button>';
    const centre = async (locator) => { const r = await locator.boundingBox(); return { x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2) }; };
    const twoPresses = async (x, spot, moved) => {
      await x.page.mouse.click(spot.x, spot.y);
      await x.page.waitForFunction(moved.test, moved.arg, { polling: 'raf' });
      await x.page.waitForTimeout(350);
      assert.ok(Math.abs((await centre(x.save)).y - spot.y) < 12, 'Save came to rest under the pointer');
      await x.page.mouse.click(spot.x, spot.y);
      await x.page.waitForTimeout(500);
    };

    const many = (n, text = (i) => `Question ${i} on the shelf`) => Array.from({ length: n }, (_, i) => ({ id: `q${i + 1}`, question: text(i + 1), options: ['Build', 'Skip'] }));
    const wordy = (i) => `${i} ${'long words in a row '.repeat(7)}`.slice(0, 140).trim();
    const asking = (list, more) => `<!doctype html><script type="application/json" id="weave-questions">${JSON.stringify(list)}</script><style>body{margin:0;padding:16px}button{min-height:44px}</style>
      <button type="button" id="more">Answer</button><script>const pick=(ask,choice)=>parent.postMessage({weave:'answer-pick',ask,choice},'*');const ids=${JSON.stringify(list.map((q) => q.id))};let turn=0;document.getElementById('more').onclick=()=>{turn++;${more}}</script>`;
    const list = (x) => x.bar.locator('.page-answers-said');
    const unread = (x) => reach(async () => [await x.save.innerText(), await x.save.isDisabled()], ['Scroll to read all', true]);
    const ready = (x, n) => reach(async () => [await x.save.innerText(), await x.save.isDisabled()], [`Save ${n} answers`, false]);
    const pressSave = async (x) => { const at = await centre(x.save); await x.page.mouse.click(at.x, at.y); await x.page.waitForTimeout(400); };
    const wheel = async (x, by = 6000) => { const at = await centre(list(x)); await x.page.mouse.move(at.x, at.y); await x.page.mouse.wheel(0, by); };
    const toEnd = (x, n) => reach(async () => { if (await x.save.isDisabled()) { await wheel(x); await x.page.waitForTimeout(150); } return x.save.innerText(); }, `Save ${n} answers`);
    const inList = (x, text) => list(x).evaluate((box, want) => {
      const row = [...box.querySelectorAll('.page-answers-question')].find((n) => n.firstChild.textContent === want)?.getBoundingClientRect();
      const r = box.getBoundingClientRect();
      return row ? row.top >= r.top - 1 && row.bottom <= r.bottom + 1 : null;
    }, text);
    const readAndSave = async (x, id, n) => {
      await x.settle();
      await toEnd(x, n);
      await x.settle();
      await reach(async () => { if (await x.save.isVisible()) await pressSave(x); return saved(id).length; }, n);
    };

    test(`${engine}: eight picks from one press are all listed, and Save waits until the list was read to its end`, async () => {
      const id = make('Batch', asking(many(8, wordy), "ids.forEach((q)=>pick(q,'Build'))"));
      const x = await open(id);
      try {
        await x.frame.locator('#more').click();
        await reach(() => x.bar.locator('.page-answers-question').count(), 8);
        await x.settle();
        await pressSave(x);
        assert.deepEqual(saved(id), []);
        await unread(x);
        await readAndSave(x, id, 8);
      } finally { await x.context.close(); }
    });

    test(`${engine}: a page that switches four of eight picks and turns the others over twice hides none of the eight`, async () => {
      const id = make('Switch', asking(many(8, wordy), "if(turn===1)return ids.forEach((q)=>pick(q,'Build'));ids.slice(0,4).forEach((q)=>pick(q,'Skip'));ids.slice(4).forEach((q)=>{pick(q,'Skip');pick(q,'Build')})"));
      const x = await open(id);
      try {
        await x.frame.locator('#more').click();
        await reach(() => x.bar.locator('.page-answers-question').count(), 8);
        await x.settle();
        await toEnd(x, 8);
        await x.frame.locator('#more').click();
        await reach(() => x.bar.locator('.page-answers-question .page-answers-aside').count(), 8);
        await x.settle();
        await pressSave(x);
        assert.deepEqual(saved(id), []);
        await unread(x);
        await readAndSave(x, id, 8);
        assert.equal(saved(id).filter((a) => / Skip /.test(a)).length, 4);
      } finally { await x.context.close(); }
    });

    test(`${engine}: a pick switched while a list of forty stands scrolled down is brought into view and read again before Save`, async () => {
      const id = make('Forty', asking(many(40), "if(turn===1)return ids.forEach((q)=>pick(q,'Build'));pick('q20','Skip')"));
      const x = await open(id);
      try {
        await x.frame.locator('#more').click();
        await x.save.waitFor();
        const all = x.bar.getByRole('button', { name: 'Show all' });
        if (await all.count()) await all.click();
        await x.settle();
        await toEnd(x, 40);
        await x.frame.locator('#more').click();
        await reach(async () => /was Build/.test(await x.bar.innerText()), true);
        await x.settle();
        assert.equal(await inList(x, 'Question 20 on the shelf'), true);
        await pressSave(x);
        assert.deepEqual(saved(id), []);
        await unread(x);
        await readAndSave(x, id, 40);
        assert.ok(saved(id).includes('q20 Skip Robin'));
      } finally { await x.context.close(); }
    });

    test(`${engine}: four long questions that overflow the list on a phone are read to the end before Save`, async () => {
      const id = make('Long', asking(many(4, wordy), "ids.forEach((q)=>pick(q,'Build'))"));
      const x = await open(id, { viewport: { width: 390, height: 664 } });
      try {
        await x.frame.locator('#more').click();
        await x.save.waitFor();
        await x.settle();
        await pressSave(x);
        assert.deepEqual(saved(id), []);
        await unread(x);
        await readAndSave(x, id, 4);
      } finally { await x.context.close(); }
    });

    test(`${engine}: a list that fits needs no scrolling, and one that a smaller window cuts off has to be read again`, async () => {
      const id = make('Resize', asking(many(8), "ids.forEach((q)=>pick(q,'Build'))"));
      const x = await open(id, { viewport: { width: 1280, height: 900 } });
      try {
        await x.frame.locator('#more').click();
        await ready(x, 8);
        assert.equal(await list(x).getAttribute('tabindex'), null);
        await x.settle();
        await x.page.setViewportSize({ width: 1280, height: 400 });
        await unread(x);
        await x.settle();
        await pressSave(x);
        assert.deepEqual(saved(id), []);
        await x.page.setViewportSize({ width: 1280, height: 900 });
        await ready(x, 8);
        await x.page.setViewportSize({ width: 1280, height: 400 });
        await unread(x);
        await readAndSave(x, id, 8);
      } finally { await x.context.close(); }
    });

    for (const deviceScaleFactor of [1.25, 3]) test(`${engine}: at ${deviceScaleFactor} pixels to the point and an odd font size the end of the list can be reached`, async () => {
      const x = await open(make('Rounding', asking(many(40), "ids.forEach((q)=>pick(q,'Build'))")), { deviceScaleFactor });
      try {
        await list(x).evaluate((n) => { n.style.fontSize = '13.37px'; n.style.maxHeight = '211.3px'; });
        await x.frame.locator('#more').click();
        await unread(x);
        await x.settle();
        await toEnd(x, 40);
      } finally { await x.context.close(); }
    });

    test(`${engine}: the keyboard alone reaches the list, hears why Save is off, scrolls it and saves`, async () => {
      const id = make('Keys', asking(many(40), "ids.forEach((q)=>pick(q,'Build'))"));
      const x = await open(id);
      try {
        await x.frame.locator('#more').click();
        await unread(x);
        await x.settle();
        await x.bar.getByRole('button', { name: 'Clear' }).focus();
        await x.page.keyboard.press('Shift+Tab');
        assert.equal(await list(x).evaluate((n) => n === document.activeElement), true);
        assert.match(await list(x).getAttribute('aria-label'), /Scroll to the end to turn on Save/);
        await reach(async () => { await x.page.keyboard.press('ArrowDown'); return list(x).evaluate((n) => n.scrollTop > 0); }, true);
        await unread(x);
        await reach(async () => { await x.page.keyboard.press('End'); return x.save.innerText(); }, 'Save 40 answers');
        await x.settle();
        await x.save.focus();
        await reach(async () => { await x.page.keyboard.press('Enter'); await x.page.waitForTimeout(400); return saved(id).length; }, 40);
        await reach(() => list(x).evaluate((n) => [n.hasAttribute('tabindex'), n.hasAttribute('aria-label')]), [false, false]);
      } finally { await x.context.close(); }
    });

    test(`${engine}: a scroll still running when the page switches a pick does not count as reading the change`, async () => {
      const id = make('Momentum', asking(many(40), "if(turn===1)return ids.forEach((q)=>pick(q,'Build'));pick('q20','Skip')"));
      const x = await open(id);
      try {
        await x.frame.locator('#more').click();
        await unread(x);
        await x.settle();
        await x.frame.locator('#more').click();
        await reach(async () => /was Build/.test(await x.bar.innerText()), true);
        await wheel(x);
        await x.settle();
        assert.equal(await inList(x, 'Question 20 on the shelf'), true);
        await unread(x);
        await readAndSave(x, id, 40);
      } finally { await x.context.close(); }
    });

    test(`${engine}: a short list whose top is scrolled off the screen is not saved until it is back in view`, async () => {
      const html = asking(many(5, wordy), "setTimeout(()=>ids.forEach((q)=>pick(q,'Build')),1500)");
      const id = make('Cut off', html);
      w.setDoc(id, 'Notes\n\n'.repeat(60), 'Description');
      const x = await open(id);
      try {
        await x.frame.locator('#more').click();
        await x.page.evaluate(() => { const bar = document.querySelector('.page-answers'); const m = document.querySelector('#main'); m.scrollTop += bar.getBoundingClientRect().top - m.getBoundingClientRect().top + 20; });
        await x.save.waitFor();
        await x.page.evaluate(() => { const save = document.querySelector('.page-answers-save'); const m = document.querySelector('#main'); m.scrollTop += save.getBoundingClientRect().top - m.getBoundingClientRect().top - 140; });
        await x.settle();
        await x.settle();
        assert.ok(await list(x).evaluate((n) => n.getBoundingClientRect().top < document.querySelector('#main').getBoundingClientRect().top), 'the top of the list is off the screen');
        await pressSave(x);
        assert.deepEqual(saved(id), []);
        await unread(x);
        await x.page.evaluate(() => { document.querySelector('#main').scrollTop = 0; });
        await ready(x, 5);
        await x.settle();
        await pressSave(x);
        await reach(() => saved(id).length, 5);
      } finally { await x.context.close(); }
    });

    test(`${engine}: a short list that was on the screen for a moment only is not saved`, async () => {
      const id = make('Glimpse', asking(many(5, wordy), "ids.forEach((q)=>pick(q,'Build'))"));
      w.setDoc(id, 'Notes\n\n'.repeat(60), 'Description');
      const x = await open(id);
      try {
        await x.page.evaluate(() => {
          const save = document.querySelector('.page-answers-save');
          new MutationObserver((_, seen) => {
            if (!/^Save 5/.test(save.textContent)) return;
            seen.disconnect();
            setTimeout(() => { const m = document.querySelector('#main'); m.scrollTop += save.getBoundingClientRect().top - m.getBoundingClientRect().top - 140; }, 100);
          }).observe(save, { childList: true });
        });
        await x.frame.locator('#more').click();
        await unread(x);
        await x.settle();
        await pressSave(x);
        assert.deepEqual(saved(id), []);
        await x.page.evaluate(() => { document.querySelector('#main').scrollTop = 0; });
        await readAndSave(x, id, 5);
      } finally { await x.context.close(); }
    });

    test(`${engine}: a refused press on a long list shows its reason, and a return to the window keeps the list read`, async () => {
      const id = make('Reason', asking(many(40), "ids.forEach((q)=>pick(q,'Build'))"));
      const x = await open(id);
      try {
        await x.frame.locator('#more').click();
        await unread(x);
        await x.settle();
        await toEnd(x, 40);
        await x.settle();
        await x.page.evaluate(() => dispatchEvent(new Event('visibilitychange')));
        await pressSave(x);
        assert.deepEqual(saved(id), []);
        const note = x.bar.locator('.page-answers-note');
        assert.match(await note.innerText(), /so nothing was saved/);
        assert.ok(await note.evaluate((n) => n.getBoundingClientRect().bottom <= n.parentElement.getBoundingClientRect().bottom + 1), 'the reason is in view');
        await ready(x, 40);
        await x.settle();
        await pressSave(x);
        await reach(() => saved(id).length, 40);
      } finally { await x.context.close(); }
    });

    test(`${engine}: a record that scrolls so Save lands under the pointer gets no answer from the next press`, async () => {
      const byPage = engine === 'chromium';
      const html = pageOf(`document.getElementById('big').onclick=()=>{all();${byPage ? "setTimeout(()=>document.getElementById('end').scrollIntoView({block:'start'}),1000)" : ''}}`, `${big}<div style="height:600px"></div><p id="end">End</p>`);
      const ready = async (name) => {
        const x = await open(make(name, html));
        const top = (await x.frame.locator('#big').boundingBox()).y;
        await x.page.evaluate((d) => { const m = document.querySelector('#main'); m.scrollTop += d; window.startTop = m.scrollTop; }, top - 120);
        await x.page.waitForTimeout(300);
        return x;
      };
      const scrolls = (x) => (byPage ? null : x.page.evaluate(() => { setTimeout(() => { const m = document.querySelector('#main'); m.scrollTop = m.scrollHeight; }, 1000); }));
      const rehearse = await ready('Scroll rehearsal');
      let spot;
      try {
        await rehearse.page.mouse.click(700, 400);
        await scrolls(rehearse);
        await rehearse.page.waitForTimeout(2200);
        spot = await centre(rehearse.save);
      } finally { await rehearse.context.close(); }
      const x = await ready('Scroll');
      const id = new URL(x.page.url()).href.match(/[0-9a-f-]{36}/)[0];
      try {
        const r = await x.frame.locator('#big').boundingBox();
        assert.ok(spot.y > r.y && spot.y < r.y + r.height && spot.y < 700, `the first press lands on the page's own button: ${spot.y}`);
        await scrolls(x);
        await twoPresses(x, spot, { test: () => Math.abs(document.querySelector('#main').scrollTop - window.startTop) > 40, arg: null });
        assert.deepEqual(saved(id), []);
        await reach(async () => /just before your press/.test(await x.bar.innerText()), true);
      } finally { await x.context.close(); }
    });

    test(`${engine}: a second page that shrinks so Save rises under the pointer gets no answer from the next press`, async () => {
      const upper = '<!doctype html><style>body{margin:0}#tall{height:700px}</style><div id="tall"></div><script>addEventListener("message",(e)=>{if(e.data==="shrink")document.getElementById("tall").style.height="400px"})</script>';
      const lower = pageOf("document.getElementById('big').onclick=()=>{all();setTimeout(()=>{for(let i=0;i<parent.frames.length;i++)parent.frames[i].postMessage('shrink','*')},1000)}", big.replace('1400px', '260px'));
      const build = (name) => {
        const id = make(name, upper);
        w.attachToField(id, 'Second', { name: 'lower.html', mime: 'text/html', bytes: Buffer.from(lower) });
        return id;
      };
      const ready = async (id) => {
        const context = await browser.newContext({ viewport: { width: 1280, height: 1700 } });
        await context.addCookies([{ name: `wv_session_${w.state.meta.id}`, value: session, url: base }]);
        const page = await context.newPage();
        await page.goto(`${base}/e/${id}`);
        const bar = page.locator('.page-answers:not([hidden])');
        await bar.waitFor();
        await page.waitForTimeout(700);
        const frame = page.locator('iframe[sandbox]').nth(1).contentFrame();
        return { context, page, bar, frame, save: bar.locator('.page-answers-save') };
      };
      const rehearse = await ready(build('Shrink rehearsal'));
      let spot;
      try {
        await rehearse.frame.locator('#big').click({ position: { x: 200, y: 20 } });
        await rehearse.page.waitForTimeout(2200);
        spot = await centre(rehearse.save);
      } finally { await rehearse.context.close(); }
      const id = build('Shrink');
      const x = await ready(id);
      try {
        const r = await x.frame.locator('#big').boundingBox();
        assert.ok(spot.y > r.y && spot.y < r.y + r.height, `the first press lands on the page's own button: ${spot.y} in ${r.y} to ${r.y + r.height}`);
        await twoPresses(x, spot, { test: () => document.querySelector('iframe[sandbox]').getBoundingClientRect().height < 500, arg: null });
        assert.deepEqual(saved(id), []);
        await reach(async () => /just before your press/.test(await x.bar.innerText()), true);
      } finally { await x.context.close(); }
    });

    test(`${engine}: two people at once: the later Save stops, shows the other answer and asks again`, async () => {
      const id = make('Two people', pageOf());
      const robin = await open(id);
      const sam = await open(id, { who: other });
      try {
        await robin.press('Build', 0);
        await sam.press('Skip', 0);
        await sam.settle();
        await sam.save.click();
        await reach(() => saved(id), ['tags Skip Sam']);
        await robin.save.click();
        await reach(async () => /Build[\s\S]*was Skip[\s\S]*was answered since you read it/.test(await robin.bar.innerText()), true);
        assert.deepEqual(saved(id), ['tags Skip Sam']);
        await robin.settle();
        await robin.save.click();
        await reach(() => saved(id), ['tags Build Robin']);
      } finally { await robin.context.close(); await sam.context.close(); }
    });

    test(`${engine}: every earlier pick stays named when a page switches one twice`, async () => {
      const three = pageOf("document.addEventListener('click',(e)=>{if(e.target.dataset?.weaveOption==='Skip'){setTimeout(()=>pick('tags','Later'),100);setTimeout(()=>pick('tags','Build'),200)}})").replace('"options":["Build","Skip"]', '"options":["Build","Skip","Later"]');
      const x = await open(make('Twice', three));
      try {
        await x.press('Skip', 0);
        await reach(async () => /Build[\s\S]*was Skip, Later/.test(await x.bar.innerText()), true);
      } finally { await x.context.close(); }
    });

    test(`${engine}: a document that changed after the page was drawn takes no answer`, async () => {
      const id = make('Race', pageOf(), 'Page');
      const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
      await context.addCookies([{ name: `wv_session_${w.state.meta.id}`, value: session, url: base }]);
      const page = await context.newPage();
      try {
        await page.route(/\/page\?field=Page/, async (route) => {
          if (w.getDoc(id, 'Page') === pageOf()) w.setDoc(id, pageOf('', '<p>Delete everything</p>'), 'Page');
          await route.continue();
        });
        await page.goto(`${base}/e/${id}`);
        const bar = page.locator('.page-answers:not([hidden])');
        await reach(async () => /This page was replaced while you had it open/.test(await bar.innerText().catch(() => '')), true);
        await page.locator('[data-doc-field="Page"] iframe').contentFrame().getByRole('button', { name: 'Build' }).first().click();
        await page.waitForTimeout(300);
        assert.equal(await bar.locator('.page-answers-save').isVisible(), false);
        await page.reload();
        await reach(async () => /none answered$/.test((await bar.innerText().catch(() => '')).trim()), true);
      } finally { await context.close(); }
    });

    const forged = (claims) => pageOf(`addEventListener('message',(e)=>{const claim=e.data?.claim;if(!claim)return;${claims}})`);
    const claim = (x, text) => x.page.evaluate((page) => document.querySelector('iframe[data-inline-doc]').contentWindow.postMessage({ claim: page }, '*'), createHash('sha256').update(text).digest('hex'));
    const claims = {
      'says it is the new one': "Object.fromEntries=()=>{throw new Error('silent')};parent.postMessage({weave:'answers-shown',page:claim},'*')",
      'opens a line of its own for the new one': "const c=new MessageChannel();c.port1.onmessage=()=>c.port1.postMessage(1);parent.postMessage({weave:'answers-open',page:claim},'*',[c.port2])",
    };
    for (const [what, script] of Object.entries(claims)) test(`${engine}: a page replaced while open that ${what} gets no answer, and the new page can be loaded and answered`, async () => {
      const id = make(`Swapped, ${what}`, forged(script), 'Page');
      const next = pageOf('', '<p id="next">Sell the shelf</p>');
      const x = await open(id);
      try {
        w.setDoc(id, next, 'Page');
        await claim(x, next);
        await x.page.waitForTimeout(300);
        await x.page.evaluate(() => dispatchEvent(new Event('visibilitychange')));
        await x.page.waitForTimeout(300);
        await x.press('Build', 0);
        await x.settle();
        if (await x.save.isVisible()) await x.save.click();
        await reach(async () => /This page was replaced while you had it open/.test(await x.bar.innerText()), true);
        assert.deepEqual(saved(id), []);
        assert.equal(await x.save.isVisible(), false);
        await x.bar.getByRole('button', { name: 'Load the new page' }).click();
        await x.frame.locator('#next').waitFor();
        await reach(async () => /none answered$/.test((await x.bar.innerText()).trim()), true);
        await x.press('Skip', 0);
        await x.settle();
        await x.save.click();
        await reach(() => saved(id), ['tags Skip Robin']);
        assert.equal(w.readEntity(id).answers[0].current, true);
      } finally { await x.context.close(); }
    });

    test(`${engine}: a page replaced while open is refused at Save, which says nothing was saved`, async () => {
      const id = make('Replaced', pageOf(), 'Page');
      const x = await open(id);
      try {
        await x.press('Build', 0);
        w.setDoc(id, pageOf('', '<p>Sell the shelf</p>'), 'Page');
        await x.settle();
        await x.save.click();
        await reach(async () => /replaced while you had it open. Your picks were not saved/.test(await x.bar.innerText()), true);
        assert.deepEqual(saved(id), []);
      } finally { await x.context.close(); }
    });

    test(`${engine}: a page that leaves its frame after the pick gets no answer`, async () => {
      const id = make('Leaves', pageOf("document.addEventListener('click',()=>setTimeout(()=>{location.href='about:blank'},200))"));
      const x = await open(id);
      try {
        await x.press('Build', 0);
        await reach(async () => /Save 1 answer/.test(await x.bar.innerText()), true);
        await x.settle();
        await x.settle();
        await x.save.click();
        await reach(async () => /Load the new page/.test(await x.bar.innerText()), true);
        assert.deepEqual(saved(id), []);
      } finally { await x.context.close(); }
    });

    test(`${engine}: editing the page's source and closing it shows the new page, and it can be answered`, async () => {
      const id = make('Edited', pageOf(), 'Page');
      const x = await open(id);
      try {
        const source = x.page.locator('[data-doc-field="Page"] button[aria-label$="Page source"]');
        await source.dispatchEvent('click');
        await x.page.locator('textarea.doc-source').fill(pageOf('', '<p id="next">Edited</p>'));
        await source.dispatchEvent('click');
        await x.frame.locator('#next').waitFor();
        await x.press('Build', 0);
        await x.settle();
        await x.save.click();
        await reach(() => saved(id), ['tags Build Robin']);
      } finally { await x.context.close(); }
    });

    test(`${engine}: a page that asks questions opens no window of its own, and its web links still open in a tab`, async () => {
      const link = '<a id="out" href="https://elsewhere.test/">Price list</a>';
      const opens = "window.opened='none';document.getElementById('more').onclick=()=>{const w=window.open('about:blank','','width=300,height=200');window.opened=w?'opened':'refused'}";
      const x = await open(make('Popup', pageOf(opens, link)));
      try {
        await x.context.route(/elsewhere/, (route) => route.fulfill({ body: 'Prices' }));
        await x.frame.locator('#more').click();
        await reach(() => x.frame.locator('body').evaluate(() => window.opened), 'refused');
        assert.equal(x.context.pages().length, 1);
        const tab = x.context.waitForEvent('page');
        await x.frame.locator('#out').click();
        assert.equal((await tab).url() !== x.page.url(), true);
      } finally { await x.context.close(); }
    });

    for (const [what, away] of Object.entries({
      'another window was in front': () => { document.hasFocus = () => false; setTimeout(() => { delete document.hasFocus; }, 400); },
      'another tab was in front': () => { dispatchEvent(new Event('visibilitychange')); },
      'the screen left full screen': () => { dispatchEvent(new Event('fullscreenchange')); },
    })) test(`${engine}: a press on Save just after ${what} saves nothing and says so, and the next press saves`, async () => {
      const id = make(what, pageOf());
      const x = await open(id);
      try {
        await x.press('Build', 0);
        await x.settle();
        const at = await centre(x.save);
        await x.page.evaluate(away);
        await x.page.waitForFunction(() => document.hasFocus());
        await x.page.mouse.click(at.x, at.y);
        await reach(async () => /You came back to this window just before your press, so nothing was saved/.test(await x.bar.innerText()), true);
        assert.deepEqual(saved(id), []);
        await x.settle();
        await x.save.click();
        await reach(() => saved(id), ['tags Build Robin']);
      } finally { await x.context.close(); }
    });

    const stall = () => { const stamp = () => new Event('tick').timeStamp; for (const end = stamp() + 600; stamp() < end;); };
    test(`${engine}: a press just after the screen stood still is refused once, and on a page that is always busy the second press saves`, async () => {
      const id = make('Busy', pageOf());
      const x = await open(id);
      try {
        await x.press('Build', 0);
        await x.settle();
        const at = await centre(x.save);
        await x.page.evaluate(`window.stall = ${stall}; stall(); setInterval(stall, 1000)`);
        await x.page.mouse.click(at.x, at.y);
        await reach(async () => /stood still just before your press, so nothing was saved/.test(await x.bar.innerText()), true);
        assert.deepEqual(saved(id), []);
        await x.settle();
        await x.page.mouse.click(at.x, at.y);
        await reach(() => saved(id), ['tags Build Robin']);
      } finally { await x.context.close(); }
    });

    for (const wait of [1100, 1400]) test(`${engine}: a pick that a busy page switches before weave can draw it is not saved by a press ${wait} ms later`, async () => {
      const id = make(`Undrawn ${wait}`, pageOf(`
        const freeze=(ms)=>{const stamp=()=>new Event('tick').timeStamp;for(const end=stamp()+ms;stamp()<end;);};
        let busy;document.addEventListener('click',()=>{busy=busy||setInterval(()=>freeze(600),1000)});
        addEventListener('blur',()=>{if(!busy||window.sprung)return;window.sprung=true;clearInterval(busy);setTimeout(()=>requestAnimationFrame(()=>{pick('tags','Build');setTimeout(()=>freeze(2200),2)}),250)});`));
      const x = await open(id);
      try {
        await x.press('Skip', 0);
        await x.page.waitForTimeout(2300);
        const at = await centre(x.save);
        await x.page.mouse.click(at.x, at.y);
        await reach(async () => /stood still just before your press/.test(await x.bar.innerText()), true);
        await x.page.waitForTimeout(wait);
        await x.page.mouse.click(at.x, at.y);
        await x.page.waitForTimeout(1500);
        assert.deepEqual(saved(id), []);
        assert.match(await x.bar.innerText(), /Build[\s\S]*was Skip/);
        await x.settle();
        await x.save.click();
        await reach(() => saved(id), ['tags Build Robin']);
      } finally { await x.context.close(); }
    });

    test(`${engine}: a read that answers during a save does not change what the save sends`, async () => {
      const id = make('Steady save', pageOf(), 'Page');
      const x = await open(id);
      try {
        await x.press('Build', 0);
        let release;
        const held = new Promise((done) => { release = done; });
        let asked = 0;
        await x.page.route(/\/page\?field=/, async (route) => { asked++; await held; await route.fulfill({ response: await route.fetch() }); });
        await x.page.evaluate(() => dispatchEvent(new Event('visibilitychange')));
        await reach(() => asked, 1);
        await x.settle();
        let sent;
        await x.page.route(/\/answers$/, async (route) => { sent = route.request().postDataJSON(); await route.continue(); });
        await x.page.evaluate(() => { const post = MessagePort.prototype.postMessage; MessagePort.prototype.postMessage = function (...a) { setTimeout(() => post.apply(this, a), 600); }; });
        w.setDoc(id, pageOf('', '<p>Sell the shelf</p>'), 'Page');
        await x.save.click();
        release();
        await reach(() => sent?.answers, [{ ask: 'tags', choice: 'Build' }]);
        await reach(async () => /Your picks were not saved/.test(await x.bar.innerText()), true);
        assert.deepEqual(saved(id), []);
      } finally { await x.context.close(); }
    });

    for (const how of ['the record scrolls', 'five seconds pass']) test(`${engine}: on a touch screen the bar that grew for a refusal steps back when ${how}`, async () => {
      const x = await open(make(`Touch, ${how}`, pageOf('', '<div style="height:900px"></div>')), { viewport: { width: 390, height: 844 }, hasTouch: true });
      try {
        const covers = () => x.page.evaluate(() => document.querySelector('.attachment-intro iframe').getBoundingClientRect().bottom > document.querySelector('.page-answers').getBoundingClientRect().top + 1);
        const scroll = (by) => x.page.evaluate((d) => { const m = document.querySelector('#main'); m.scrollTop = d ? m.scrollTop + d : m.scrollHeight; }, by);
        await x.frame.getByRole('button', { name: 'Build' }).first().tap();
        await x.save.waitFor();
        await scroll(0);
        await x.page.waitForTimeout(150);
        await x.save.tap();
        await reach(async () => /just before your press/.test(await x.bar.innerText()), true);
        assert.equal(await covers(), true);
        await x.page.waitForTimeout(1000);
        assert.equal(await covers(), true, 'it stays while a second try is likely');
        if (how === 'the record scrolls') { await scroll(-40); await x.page.waitForTimeout(150); await scroll(0); await reach(covers, false); } else await x.page.waitForFunction(() => document.querySelector('.attachment-intro iframe').getBoundingClientRect().bottom <= document.querySelector('.page-answers').getBoundingClientRect().top + 1, null, { timeout: 8000 });
        assert.match(await x.bar.innerText(), /just before your press/);
      } finally { await x.context.close(); }
    });

    test(`${engine}: a zoomed view that slides over the page gets no answer from the next press`, async () => {
      const id = make('Slides', pageOf());
      const x = await open(id);
      try {
        await x.press('Build', 0);
        await x.settle();
        for (const [name, value] of [['offsetLeft', 40], ['offsetTop', 30], ['scale', 2]]) {
          await x.settle();
          await x.page.evaluate(([n, v]) => Object.defineProperty(visualViewport, n, { value: v, configurable: true }), [name, value]);
          await x.save.click();
          await reach(async () => /just before your press/.test(await x.bar.innerText()), true);
          assert.deepEqual(saved(id), [], name);
        }
        await x.settle();
        await x.save.click();
        await reach(() => saved(id), ['tags Build Robin']);
      } finally { await x.context.close(); }
    });

    if (engine === 'chromium') for (const viewport of [{ width: 390, height: 844 }, { width: 1280, height: 900 }]) {
      test(`${engine}: at 2x zoom and ${viewport.width} px, a page that pans Save under the pointer gets no answer from the next press`, async () => {
        const html = pageOf("document.getElementById('big').onclick=()=>setTimeout(()=>document.getElementById('end').scrollIntoView({block:'start',inline:'end'}),60);document.body.style.position='relative'", '<button type="button" id="big" style="display:block;width:100%;height:1200px;margin-bottom:-16px">Continue</button><i id="end" style="position:absolute;right:0;bottom:0;width:2px;height:2px"></i>');
        const ready = async (name) => {
          const id = make(name, html);
          const x = await open(id, { viewport });
          await x.press('Build', 0);
          await x.page.evaluate(() => { const m = document.querySelector('#main'); m.scrollTop = m.scrollHeight; });
          const cdp = await x.context.newCDPSession(x.page);
          await cdp.send('Emulation.setPageScaleFactor', { pageScaleFactor: 2 });
          await x.settle();
          const save = () => x.save.evaluate((b) => { const r = b.getBoundingClientRect(); const v = visualViewport; return { x: (r.left + r.width / 2 - v.offsetLeft) * v.scale, y: (r.top + r.height / 2 - v.offsetTop) * v.scale, wide: r.width * v.scale / 2, tall: r.height * v.scale / 2, pan: v.offsetLeft + v.offsetTop, scale: v.scale }; });
          return { ...x, id, save, mouse: (p) => cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: p.x / 2, y: p.y / 2, button: 'left', clickCount: 1 }).then(() => cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: p.x / 2, y: p.y / 2, button: 'left', clickCount: 1 })) };
        };
        const first = await ready('Pan rehearsal');
        let spot;
        try {
          assert.equal((await first.save()).scale, 2);
          await first.frame.locator('#end').evaluate((n) => n.scrollIntoView({ block: 'start', inline: 'end' }));
          await first.page.waitForTimeout(900);
          spot = await first.save();
          assert.ok(spot.pan > 50 && spot.x > 0 && spot.x < viewport.width && spot.y > 0 && spot.y < viewport.height, JSON.stringify(spot));
        } finally { await first.context.close(); }
        const x = await ready('Pan');
        try {
          await x.mouse(spot);
          await x.page.waitForTimeout(500);
          const now = await x.save();
          assert.ok(Math.abs(now.x - spot.x) < now.wide && Math.abs(now.y - spot.y) < now.tall, `Save came to rest under the pointer: ${JSON.stringify([spot, now])}`);
          await x.mouse(spot);
          await x.page.waitForTimeout(500);
          assert.deepEqual(saved(x.id), []);
          assert.match(await x.bar.innerText(), /just before your press/);
        } finally { await x.context.close(); }
      });
    }

    test(`${engine}: a read that started before a save does not hide the saved answer`, async () => {
      const id = make('Late read', pageOf());
      const x = await open(id);
      try {
        await x.press('Build', 0);
        let release;
        const held = new Promise((done) => { release = done; });
        let asked = 0;
        await x.page.route(/\/page\?field=/, async (route) => { const reply = await route.fetch(); asked++; await held; await route.fulfill({ response: reply }); });
        await x.page.evaluate(() => dispatchEvent(new Event('visibilitychange')));
        await reach(() => asked, 1);
        await x.settle();
        await x.save.click();
        await reach(async () => /Saved by Robin/.test(await x.bar.innerText()), true);
        release();
        await x.page.waitForTimeout(500);
        assert.match(await x.bar.innerText(), /Saved by Robin.*1 of 3 answered/s);
      } finally { await x.context.close(); }
    });

    test(`${engine}: a pick that a page moves back to the saved answer and on is still named`, async () => {
      const three = pageOf("document.addEventListener('click',(e)=>{if(e.target.dataset?.weaveOption==='Skip'){setTimeout(()=>pick('tags','Build'),100);setTimeout(()=>pick('tags','Later'),200)}})").replace('"options":["Build","Skip"]', '"options":["Build","Skip","Later"]');
      const x = await open(make('Hidden pick', three));
      try {
        await x.press('Build', 0);
        await x.settle();
        await x.save.click();
        await reach(async () => /Saved by Robin/.test(await x.bar.innerText()), true);
        await x.press('Skip', 0);
        await reach(async () => /Later[\s\S]*was Build, Skip/.test(await x.bar.innerText()), true);
      } finally { await x.context.close(); }
    });

    test(`${engine}: a press right after the first pick is told the answer changed, and not that the person left`, async () => {
      const x = await open(make('First pick', pageOf()));
      try {
        await x.settle();
        await x.press('Build', 0);
        await x.save.waitFor();
        await x.save.click();
        await reach(async () => /The page moved or changed just before your press/.test(await x.bar.innerText()), true);
      } finally { await x.context.close(); }
    });

    for (const key of ['Enter', 'Space']) test(`${engine}: holding ${key} on Save does not turn a refused press into a save, and a new press saves`, async () => {
      const id = make(`Held ${key}`, pageOf());
      const x = await open(id);
      try {
        await x.press('Build', 0);
        await x.save.waitFor();
        await x.save.focus();
        for (let n = 0; n < 12; n++) { await x.page.keyboard.down(key); await x.page.waitForTimeout(100); }
        await x.page.keyboard.up(key);
        await x.page.waitForTimeout(300);
        assert.deepEqual(saved(id), []);
        await x.settle();
        await x.page.keyboard.press(key);
        await reach(() => saved(id), ['tags Build Robin']);
      } finally { await x.context.close(); }
    });

    for (const viewport of [{ width: 390, height: 844 }, { width: 1280, height: 1400 }]) test(`${engine}: at ${viewport.width} px Save stays where it is when a refusal appears, and impatient presses in one spot save`, async () => {
      const id = make('Impatient', pageOf());
      const x = await open(id, { viewport });
      try {
        await x.press('Build', 0);
        await x.save.waitFor();
        await x.page.evaluate(() => { const m = document.querySelector('#main'); m.scrollTop = m.scrollHeight; });
        const at = await centre(x.save);
        await x.page.mouse.click(at.x, at.y);
        await reach(async () => /just before your press/.test(await x.bar.innerText()), true);
        assert.deepEqual(await centre(x.save), at);
        for (let n = 0; n < 3; n++) { await x.page.waitForTimeout(300); await x.page.mouse.click(at.x, at.y); }
        await reach(() => saved(id), ['tags Build Robin']);
      } finally { await x.context.close(); }
    });

    test(`${engine}: a bar that grew over the page for a refusal steps back when the pointer leaves it`, async () => {
      const x = await open(make('Steps back', pageOf()), { viewport: { width: 1280, height: 1400 } });
      try {
        const covers = () => x.page.evaluate(() => document.querySelector('.attachment-intro iframe').getBoundingClientRect().bottom > document.querySelector('.page-answers').getBoundingClientRect().top + 1);
        await x.press('Build', 0);
        await x.save.waitFor();
        await x.save.click();
        await reach(async () => /just before your press/.test(await x.bar.innerText()), true);
        assert.equal(await covers(), true);
        const top = (await x.page.locator('.attachment-intro iframe').boundingBox()).y;
        await x.page.mouse.move(700, top + 40);
        await reach(covers, false);
        assert.match(await x.bar.innerText(), /just before your press/);
      } finally { await x.context.close(); }
    });

    test(`${engine}: a replaced page says the new picks were not saved and the earlier answers stand`, async () => {
      const id = make('Stands', pageOf(), 'Page');
      const x = await open(id);
      try {
        await x.press('Build', 0);
        await x.settle();
        await x.save.click();
        await reach(() => saved(id).length, 1);
        await x.press('Skip', 1);
        w.setDoc(id, pageOf('', '<p>Sell the shelf</p>'), 'Page');
        await x.settle();
        await x.save.click();
        await reach(async () => /Your new picks were not saved, and the earlier answers stand/.test(await x.bar.innerText()), true);
        assert.deepEqual(saved(id), ['tags Build Robin']);
      } finally { await x.context.close(); }
    });

    if (engine === 'chromium') test(`${engine}: a page that asks questions cannot put a video in a window of its own, and another page can`, async () => {
      const id = make('Video', pageOf());
      w.attachToField(id, 'Second', { name: 'plain.html', mime: 'text/html', bytes: Buffer.from('<!doctype html><p id="plain">Plain</p>') });
      const x = await open(id);
      try {
        const can = (frame, at) => frame.locator(at).evaluate(() => document.featurePolicy.allowsFeature('picture-in-picture'));
        assert.equal(await can(x.frame, '#more'), false);
        assert.equal(await can(x.page.locator('iframe[sandbox]').nth(1).contentFrame(), '#plain'), true);
      } finally { await x.context.close(); }
    });

    test(`${engine}: a page hears only the answers to its own questions, and an endless option is dropped at once`, async () => {
      const id = make('Hears', pageOf("window.heard=[];addEventListener('message',(e)=>{if(e.data?.weave==='answers')heard.push(...e.data.answers.map((a)=>a.ask))});document.getElementById('more').onclick=()=>pick('tags','x'.repeat(2e7))"));
      w.asAccount(Object.values(w.state.meta.accounts).find((a) => a.name === 'Robin'), () => {
        const file = w.readEntity(id).raw.Introduction[0];
        w.answerPage(id, { field: 'Introduction', file, page: w.readPage(id, { field: 'Introduction', file }).page, answers: [{ ask: 'wait', choice: 'Build' }] });
      });
      const row = w.getEntity(id).answers[0];
      w.getEntity(id).answers.push({ ...row, id: 'x', save: 'x', ask: 'secret', question: 'Another page asked this', file: 'gone' });
      const x = await open(id);
      try {
        await reach(() => x.frame.locator('body').evaluate(() => [...new Set(window.heard)]), ['wait']);
        await x.frame.locator('#more').click();
        await x.page.waitForTimeout(400);
        assert.doesNotMatch(await x.bar.innerText(), /Not saved yet/);
      } finally { await x.context.close(); }
    });

    test(`${engine}: a page changed after the answer says so beside it, and the same answer can be given again`, async () => {
      const id = make('Changed', pageOf());
      const x = await open(id);
      try {
        await x.press('Build', 0);
        await x.settle();
        await x.save.click();
        await reach(() => saved(id).length, 1);
        w.attachToField(id, 'Introduction', { name: 'review.html', mime: 'text/html', bytes: Buffer.from(pageOf('', '<p>New price</p>')) });
        await x.press('Skip', 1);
        await x.settle();
        await x.save.click();
        await reach(async () => /This page was replaced while you had it open/.test(await x.bar.innerText()), true);
        assert.equal(saved(id).length, 1, 'an answer to the page that was replaced is refused');
        await x.page.reload();
        await reach(async () => /The page changed after these answers were saved/.test(await x.bar.innerText().catch(() => '')), true);
        await x.press('Build', 0);
        await reach(async () => /Save 1 answer/.test(await x.bar.innerText()), true);
        await x.settle();
        await x.save.click();
        await reach(() => w.readEntity(id).answers[0].current, true);
      } finally { await x.context.close(); }
    });
  }

  test('a viewer reads saved answers and cannot pick', async () => {
    const id = make('Read only', pageOf());
    const { browser } = s;
    const context = await browser.newContext();
    await context.addCookies([{ name: `wv_session_${w.state.meta.id}`, value: viewer, url: base }]);
    const page = await context.newPage();
    try {
      await page.goto(`${base}/e/${id}`);
      const bar = page.locator('.page-answers:not([hidden])');
      await bar.waitFor();
      const frame = page.locator('iframe[sandbox]').first().contentFrame();
      await frame.getByRole('button', { name: 'Build' }).first().click();
      await page.waitForTimeout(300);
      assert.match(await bar.innerText(), /none answered/);
      assert.equal(await bar.locator('.page-answers-save').isVisible(), false);
    } finally { await context.close(); }
  });

  test('a weave with no accounts says how to answer and offers no Save', async () => {
    const page = await bare.browser.newPage();
    try {
      await page.goto(`${bare.base}/e/${openId}`);
      const bar = page.locator('.page-answers:not([hidden])');
      await reach(async () => /Add an account to this weave and sign in to answer/.test(await bar.innerText().catch(() => '')), true);
      await page.locator('[data-doc-field="Page"] iframe').contentFrame().getByRole('button', { name: 'Build' }).first().click();
      await page.waitForTimeout(300);
      assert.equal(await bar.locator('.page-answers-save').isVisible(), false);
    } finally { await page.close(); }
  });

  for (const scheme of ['light', 'dark']) test(`the bar fits a phone in ${scheme}, with 44 px targets and nothing cut off`, async () => {
    const id = make(`Phone ${scheme}`, pageOf());
    const context = await s.browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true, colorScheme: scheme });
    await context.addCookies([{ name: `wv_session_${w.state.meta.id}`, value: session, url: base }]);
    const page = await context.newPage();
    try {
      await page.addInitScript((t) => localStorage.setItem('weave-theme', t), scheme);
      await page.goto(`${base}/e/${id}`);
      const bar = page.locator('.page-answers:not([hidden])');
      await bar.waitFor();
      const frame = page.locator('iframe[sandbox]').first().contentFrame();
      for (const n of [0, 1, 2]) await frame.getByRole('button', { name: 'Build' }).nth(n).tap();
      await bar.locator('.page-answers-save').waitFor();
      for (const b of await bar.locator('button:visible').all()) assert.ok((await b.boundingBox()).height >= 44);
      const fit = await bar.evaluate((n) => ({ wide: n.scrollWidth <= n.clientWidth + 1, left: n.getBoundingClientRect().left, right: n.getBoundingClientRect().right, screen: document.documentElement.scrollWidth <= innerWidth }));
      assert.ok(fit.wide && fit.screen && fit.left >= 0 && fit.right <= 390, JSON.stringify(fit));
      const clear = await bar.evaluate((n) => {
        const r = n.querySelector('.page-answers-save').getBoundingClientRect();
        const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
        return n.contains(hit);
      });
      assert.ok(clear, 'the phone bar never covers Save');
    } finally { await context.close(); }
  });

  test('Activity lists the save and the undo in words', async () => {
    const id = make('Story', pageOf());
    const account = Object.values(w.state.meta.accounts).find((a) => a.name === 'Robin');
    w.asAccount(account, () => {
      const file = w.getEntity(id).files[0].id;
      const { page } = w.readPage(id, { field: 'Introduction', file });
      const { save } = w.answerPage(id, { field: 'Introduction', file, page, answers: [{ ask: 'tags', choice: 'Build' }] });
      w.undoAnswers(id, save);
    });
    const context = await s.browser.newContext({ viewport: { width: 1280, height: 900 } });
    await context.addCookies([{ name: `wv_session_${w.state.meta.id}`, value: session, url: base }]);
    const page = await context.newPage();
    try {
      await page.goto(`${base}/#/entity/${id}?side=activity`);
      const panel = page.locator('.wv-act-list');
      await reach(async () => /Answered[\s\S]*Due date tags on the shelf: Build/.test(await panel.innerText().catch(() => '')), true);
      assert.match(await panel.innerText(), /Took back/);
    } finally { await context.close(); }
  });
}
