const OPEN_EVERY_ROW = () => {
  const open = () => {
    const held = document.activeElement;
    let row;
    let pressed = 0;
    while ((row = document.querySelector('#sidebar button.nav-space[aria-expanded="false"]')) && pressed < 500) {
      row.click();
      pressed += 1;
    }
    if (!pressed) return;
    if (held && held !== document.body && held.isConnected) held.focus({ preventScroll: true });
    else document.activeElement?.blur?.();
  };
  const watch = () => {
    new MutationObserver(open).observe(document.documentElement, { childList: true, subtree: true });
    open();
  };
  if (document.documentElement) watch();
  else document.addEventListener('DOMContentLoaded', watch);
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
export function holdNavOpen(browser) {
  if (!browser || held.has(browser)) return browser;
  held.add(browser);
  const newPage = browser.newPage.bind(browser);
  browser.newPage = async (...a) => {
    const page = await newPage(...a);
    await page.addInitScript(OPEN_EVERY_ROW);
    return page;
  };
  const newContext = browser.newContext.bind(browser);
  browser.newContext = async (...a) => {
    const ctx = await newContext(...a);
    await ctx.addInitScript(OPEN_EVERY_ROW);
    return ctx;
  };
  return browser;
}
