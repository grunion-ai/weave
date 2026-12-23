import { endingsBench, sweepCase } from './lib/line-endings-gate.mjs';

const bench = await endingsBench(['desktop']);

if (bench) sweepCase(bench, 'desktop', 'comfortable');
