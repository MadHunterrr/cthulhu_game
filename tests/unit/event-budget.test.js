// How often one connection may send socket events (createEventBudget in server/utils/rateLimit.js).
// Run: node tests/unit/event-budget.test.js
import { pathToFileURL } from 'url';
import { ROOT, check, finish } from '../helpers/harness.js';

const { createEventBudget } = await import(pathToFileURL(`${ROOT}/server/utils/rateLimit.js`));

// A clock the test moves by hand
let now = 1_000_000;
const realNow = Date.now;
Date.now = () => now;

try {
  const allow = createEventBudget({ 'dice:roll': { burst: 3, perSecond: 1 } }, { burst: 2, perSecond: 10 });
  const times = (n, event) => Array.from({ length: n }, () => allow(event)).filter(Boolean).length;

  check('E1 a burst goes through at once', times(3, 'dice:roll') === 3);
  check('E2 ... and then nothing', !allow('dice:roll'));
  now += 999;
  check('E3 not before the next token is due', !allow('dice:roll'));
  now += 1;
  check('E4 one token a second comes back', allow('dice:roll') && !allow('dice:roll'));
  now += 60_000;
  check('E5 a long pause fills the bucket only up to the burst', times(10, 'dice:roll') === 3);

  check('E6 other events have their own bucket', times(5, 'room:background') === 2);
  check('E7 events not listed share one bucket, whatever their names', !allow('made-up-1') && !allow('made-up-2'));
  now += 100;
  check('E8 ... which refills at its own rate', allow('made-up-3') && !allow('made-up-4'));

  const other = createEventBudget({ 'dice:roll': { burst: 3, perSecond: 1 } }, { burst: 2, perSecond: 10 });
  check('E9 each connection counts on its own', other('dice:roll'));
  check('E10 an event named like an Object property is not mistaken for a listed one', other('constructor') && other('toString') && !other('hasOwnProperty'));
} finally {
  Date.now = realNow;
}

await finish();
