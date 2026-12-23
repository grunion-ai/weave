import { launch, addDocument } from './browser.mjs';

const SECTION = '.doc-section[data-doc-field="Description"]';
export const SURFACE = `${SECTION} .vditor-ir [contenteditable="true"]`;
export const BAR = `${SECTION} .doc-draft-bar`;

export async function draftBench() {
  let table;
  const s = await launch('a pending document draft outlives the page', (weave) => {
    weave.createSpace({ name: 'Work' });
    table = weave.createTable({ space: 'Work', name: 'Task' });
  });
  if (!s) return null;
  const { base, weave } = s;

  const open = async (page, id) => {
    await page.goto(`${base}/#/entity/${id}`, { waitUntil: 'networkidle' });
    await addDocument(page);
    const surface = page.locator(SURFACE);
    await surface.waitFor();
    return surface;
  };

  const typeRefused = async (page, id, text) => {
    const surface = await open(page, id);
    weave.setDoc(id, 'someone else was here');
    await surface.click();
    await page.keyboard.type(text);
    await page.evaluate(() => window.__weaveFlushDocSaves());
    await page.locator('.save-glyph[data-state="failed"]').waitFor();
    return surface;
  };

  const held = (page) => page.evaluate(() => Object.keys(localStorage).filter((k) => k.startsWith('wv-doc-draft:')));

  return { browser: s.browser, weave, table, open, typeRefused, held };
}
