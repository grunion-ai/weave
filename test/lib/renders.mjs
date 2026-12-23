export const BUDGET_FILE = 'test/render-budget.json';

export const LEDGER = { field: 'renders', unit: 'renders' };

export const PLATFORMS = ['darwin', 'linux'];

export const RUNS = 3;

export function budgetOf(file, key, platform = process.platform) {
  const owned = `${platform}|${key}`;
  if (owned in (file.platform ?? {})) return { n: file.platform[owned], field: 'platform', key: owned };
  if (key in (file.renders ?? {})) return { n: file.renders[key], field: 'renders', key };
  return null;
}

export function judgeRenders(key, n, file, platform = process.platform) {
  if (!Number.isFinite(n)) return `${key} read no render count: the flicker probe did not load`;
  const count = Math.ceil(n);
  const held = budgetOf(file, key, platform);
  if (!held) return `${key} has no render budget: add "${key}": ${count} to ${BUDGET_FILE}`;
  if (count > held.n) {
    return `${key} rendered in ${count} frames on ${platform}, budget ${held.n}: batch the DOM writes into fewer frames, `
      + `or raise ${held.field}["${held.key}"] in ${BUDGET_FILE} and write why under raised["${held.key}"]`;
  }
  return null;
}
