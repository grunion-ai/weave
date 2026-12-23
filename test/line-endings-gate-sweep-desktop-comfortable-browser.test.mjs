import { launch } from './lib/browser.mjs';
import { endingsBench, sweepCase } from './lib/line-endings-gate.mjs';

const bench = await endingsBench(launch, ['desktop']);

if (bench) sweepCase(bench, 'desktop', 'comfortable');
