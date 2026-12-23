import { launch } from './lib/browser.mjs';
import { endingsBench, sweepCase } from './lib/line-endings-gate.mjs';

const bench = await endingsBench(launch, ['phone']);

if (bench) sweepCase(bench, 'phone', 'comfortable');
