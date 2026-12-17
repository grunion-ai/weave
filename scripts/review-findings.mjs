#!/usr/bin/env node
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { RULE_CLASSES } from './quality-scorecard.mjs';

const textOf = (pr) => [pr.body, ...(pr.comments ?? []).map((c) => (typeof c === 'string' ? c : c?.body))]
  .filter(Boolean).join('\n');

export function group(prs, classes = RULE_CLASSES) {
  return Object.entries(classes)
    .map(([name, re]) => ({ class: name.replace(/ repeats$/, ''), prs: prs.filter((pr) => re.test(textOf(pr))).map((pr) => pr.number) }))
    .filter((g) => g.prs.length >= 2)
    .sort((a, b) => b.prs.length - a.prs.length);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const prs = JSON.parse(readFileSync(process.argv[2], 'utf8'));
  for (const g of group(prs)) console.log(`${g.prs.length}\t${g.class}\t${g.prs.map((n) => `#${n}`).join(' ')}`);
}
