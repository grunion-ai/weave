import { launch } from './browser.mjs';

export const LONG_NAME = 'Credential rotation interval in days';
export const VENDOR_ID = '1a14974a-5543-4b77-85ff-ff90cf31fadc';
export const ROW = (name) => `#dock .entity-values .fieldrow[data-field="${name}"]`;

export async function recordPanel(name) {
  let instance, entity;
  const s = await launch(name, (weave) => {
    weave.createSpace({ name: 'Stack' });
    const vendor = weave.createTable({ space: 'Stack', name: 'Vendor' });
    weave.createEntity(vendor, { name: 'Railway' });
    instance = weave.createTable({ space: 'Stack', name: 'Instance' });
    weave.addField(instance, { name: 'Kind', type: 'select', config: { options: ['Workspace', 'Project'] } });
    weave.addField(instance, { name: 'Environment', type: 'select', config: { options: ['Shared', 'Production'] } });
    weave.addField(instance, { name: 'Vendor ID', type: 'text' });
    weave.addField(instance, { name: 'Sign-in method', type: 'select', config: { options: ['GitHub OAuth', 'Google'] } });
    weave.addField(instance, { name: LONG_NAME, type: 'text' });
    weave.addField(instance, { name: 'Note', type: 'text' });
    weave.addRelation(instance, { name: 'Vendor', targetDb: vendor, cardinality: 'many-to-one', inverseName: 'Instances' });
    entity = weave.createEntity(instance, {
      name: 'Railway undersight workspace',
      values: { Kind: 'Workspace', Environment: 'Shared', 'Vendor ID': VENDOR_ID, 'Sign-in method': 'GitHub OAuth', [LONG_NAME]: '90', Note: 'Owns the fork' },
    });
  });
  if (!s) return null;
  const { base, browser } = s;
  const panel = async ({ theme = 'light', dock = 400, width = 1440 } = {}) => {
    const page = await browser.newPage({ viewport: { width, height: 900 } });
    await page.addInitScript(([t, d]) => {
      localStorage.setItem('weave-theme', t);
      localStorage.setItem('wv-dock-width', String(d));
      window.__copied = [];
      Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: async (v) => { window.__copied.push(v); } } });
    }, [theme, dock]);
    await page.goto(`${base}/#/table/${instance.id}?e=${entity.id}`, { waitUntil: 'networkidle' });
    await page.waitForSelector(ROW('Kind'));
    return page;
  };
  const squeeze = (page, px) => page.evaluate((w) => {
    document.querySelector('#dock .entity-fields').style.width = `${w}px`;
    return new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
  }, px);
  return { ...s, entity, panel, squeeze };
}
