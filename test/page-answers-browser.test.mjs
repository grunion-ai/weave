import test from 'node:test';
import assert from 'node:assert/strict';
import { launch, eventually, engineOf } from './lib/browser.mjs';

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

let w, table, session, viewer;
const make = (name, html, field = 'Introduction') => {
  const id = w.createEntity(table, { name, values: field === 'Page' ? { Page: html } : {} }).id;
  if (field !== 'Page') w.attachToField(id, field, { name: 'review.html', mime: 'text/html', bytes: Buffer.from(html) });
  return id;
};
const s = await launch('page answers', (weave) => {
  w = weave;
  w.createAccount({ name: 'Robin', role: 'architect' });
  w.createAccount({ name: 'Viewer', role: 'observer' });
  w.createSpace({ name: 'Shelf' });
  table = w.createTable({ space: 'Shelf', name: 'Task' }).id;
  w.addField(table, { name: 'Page', type: 'document', config: { kind: 'html', displayInline: true } });
  w.addField(table, { name: 'Introduction', type: 'attachments', config: { multiple: false, displayInline: true } });
  w.updateTable(table, { bodyOrder: ['Introduction', 'Page', '@values', 'Description'] });
  session = w.createSession('Robin').token;
  viewer = w.createSession('Viewer').token;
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
      const settle = () => page.waitForTimeout(800);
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
        await eventually(async () => /Not saved yet/.test(await x.bar.innerText()), true);
        await eventually(async () => /Save 2 answers/.test(await x.save.innerText()), true);
        assert.deepEqual(saved(id), []);
        await x.settle();
        await x.save.click();
        await eventually(async () => /Saved by Robin.*2 of 3 answered/s.test(await x.bar.innerText()), true);
        assert.deepEqual(saved(id).sort(), ['tags Build Robin', 'wait Skip Robin']);
        await x.press('Skip', 0);
        await eventually(async () => /was Build/.test(await x.bar.innerText()), true);
        await x.settle();
        await x.save.click();
        await eventually(() => saved(id).includes('tags Skip Robin'), true);
        await x.settle();
        await x.bar.locator('.page-answers-undo').click();
        await eventually(() => saved(id).includes('tags Build Robin'), true);
        await x.page.reload();
        await eventually(async () => /Saved by Robin.*2 of 3 answered/s.test(await x.bar.innerText().catch(() => '')), true);
        await eventually(async () => (await x.frame.locator('[aria-pressed=true]').allInnerTexts()).join(), 'Build,Skip');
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
        await eventually(async () => /Not saved yet/.test(await x.bar.innerText()), true);
        await eventually(async () => /Save 3 answers/.test(await x.save.innerText()), true);
        assert.deepEqual(saved(id), []);
      } finally { await x.context.close(); }
    });

    test(`${engine}: a page cannot press Save, call weave or read its cookie`, async () => {
      const id = make('Direct', pageOf(`window.tried={};(async()=>{const go=async(n,f)=>{try{tried[n]=String(await f())}catch{tried[n]='refused'}};await go('press',()=>parent.document.querySelector('.page-answers-save').click());await go('call',()=>fetch('/api/entities/x/answers',{method:'POST',credentials:'include',body:'{}'}));await go('cookie',()=>document.cookie);await go('address',()=>parent.location.href);tried.done=1})()`));
      const x = await open(id);
      try {
        await eventually(() => x.frame.locator('body').evaluate(() => window.tried.done), 1);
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
          await eventually(async () => /Not saved yet/.test(await x.bar.innerText()), true);
          await x.page.waitForTimeout(1250);
          await x.save.click();
          await eventually(async () => /just before your press/.test(await x.bar.innerText()), true);
          assert.deepEqual(saved(id), []);
          if (what === 'a switched answer') assert.match(await x.bar.innerText(), /Build[\s\S]*was Skip/);
        } finally { await x.context.close(); }
      });
    }

    test(`${engine}: a page changed after the answer says so beside it, and the same answer can be given again`, async () => {
      const id = make('Changed', pageOf());
      const x = await open(id);
      try {
        await x.press('Build', 0);
        await x.settle();
        await x.save.click();
        await eventually(() => saved(id).length, 1);
        w.attachToField(id, 'Introduction', { name: 'review.html', mime: 'text/html', bytes: Buffer.from(pageOf('', '<p>New price</p>')) });
        await x.press('Skip', 1);
        await x.settle();
        await x.save.click();
        await eventually(async () => /holds no page|changed since/.test(await x.bar.innerText()), true);
        assert.equal(saved(id).length, 1, 'an answer to the page that was replaced is refused');
        await x.page.reload();
        await eventually(async () => /The page changed after these answers were saved/.test(await x.bar.innerText().catch(() => '')), true);
        await x.press('Build', 0);
        await eventually(async () => /Save 1 answer/.test(await x.bar.innerText()), true);
        await x.settle();
        await x.save.click();
        await eventually(() => w.readEntity(id).answers[0].current, true);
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
      await eventually(async () => /Answered[\s\S]*Due date tags on the shelf: Build/.test(await panel.innerText().catch(() => '')), true);
      assert.match(await panel.innerText(), /Took back/);
    } finally { await context.close(); }
  });
}
