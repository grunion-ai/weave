const OPEN_KEY = 'weave-open-spaces';
const SEED_OPEN_ROWS = ([key, ids]) => {
  try {
    if (localStorage.getItem(key) === null) localStorage.setItem(key, JSON.stringify([...ids, 'system']));
  } catch {}
};

export const openNav = (page) => page.evaluate(() => {
  let row;
  let pressed = 0;
  while ((row = document.querySelector('#sidebar button.nav-space[aria-expanded="false"]')) && pressed < 500) {
    row.click();
    pressed += 1;
  }
  document.activeElement?.blur?.();
});

const held = new WeakSet();
export function holdNavOpen(browser, ids = []) {
  if (!browser || held.has(browser)) return browser;
  held.add(browser);
  const seed = [OPEN_KEY, ids];
  const newPage = browser.newPage.bind(browser);
  browser.newPage = async (...a) => {
    const page = await newPage(...a);
    await page.addInitScript(SEED_OPEN_ROWS, seed);
    return page;
  };
  const newContext = browser.newContext.bind(browser);
  browser.newContext = async (...a) => {
    const ctx = await newContext(...a);
    await ctx.addInitScript(SEED_OPEN_ROWS, seed);
    return ctx;
  };
  return browser;
}
