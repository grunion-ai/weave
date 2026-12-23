import { endingsBench, sweepCase } from './lib/line-endings-gate.mjs';

const bench = await endingsBench(['phone']);

if (bench) sweepCase(bench, 'phone', 'comfortable');
