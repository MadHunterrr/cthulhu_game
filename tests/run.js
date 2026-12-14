// npm test: runs every suite in tests/unit, tests/server and tests/browser, one after another,
// and prints a line per suite. Arguments narrow it down to groups or names:
//   npm test -- unit            npm test -- server browser            npm test -- scenes images
// A suite's whole output is kept when it fails, and its path printed.
import { spawn } from 'child_process';
import { mkdtempSync, readdirSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { basename, dirname, join } from 'path';
import { fileURLToPath } from 'url';
import { TEST_DB, dropTestDatabase } from './helpers/database.js';

const TESTS = dirname(fileURLToPath(import.meta.url));
const GROUPS = ['unit', 'server', 'browser'];
// One suite may take a few minutes (the browser ones wait for real timers)
const SUITE_TIMEOUT_MS = 10 * 60 * 1000;

const suites = GROUPS.flatMap((group) => readdirSync(join(TESTS, group))
  .filter((name) => name.endsWith('.test.js'))
  .sort()
  .map((name) => ({ group, name: basename(name, '.test.js'), file: join(TESTS, group, name) })));

const wanted = process.argv.slice(2);
const chosen = wanted.length === 0 ? suites
  : suites.filter((s) => wanted.includes(s.group) || wanted.includes(s.name));
if (chosen.length === 0) {
  console.error(`No suite matches ${wanted.join(' ')}. Groups: ${GROUPS.join(', ')}; suites: ${suites.map((s) => s.name).join(', ')}`);
  process.exit(1);
}

const run = (suite) => new Promise((resolve) => {
  let output = '';
  const child = spawn(process.execPath, [suite.file], { cwd: join(TESTS, '..') });
  child.stdout.on('data', (d) => { output += d; });
  child.stderr.on('data', (d) => { output += d; });
  const timer = setTimeout(() => { output += '\nCRASH: the suite took too long and was stopped'; child.kill(); }, SUITE_TIMEOUT_MS);
  child.on('exit', (code) => { clearTimeout(timer); resolve({ code, output }); });
});

const logs = mkdtempSync(join(tmpdir(), 'cthulhu-vtt-tests-'));
const started = Date.now();
let failed = 0;
let skipped = 0;

for (const suite of chosen) {
  const label = `${suite.group}/${suite.name}`;
  const suiteStarted = Date.now();
  const { code, output } = await run(suite);
  const seconds = Math.round((Date.now() - suiteStarted) / 1000);
  const summary = output.match(/(\d+) passed, (\d+) failed/g)?.at(-1);
  const skipReason = output.match(/^SKIPPED: (.*)$/m)?.[1];

  if (skipReason) {
    skipped++;
    console.log(`-  ${label}: skipped (${skipReason})`);
  } else if (code === 0 && summary) {
    console.log(`ok ${label}: ${summary} (${seconds} s)`);
  } else {
    failed++;
    const log = join(logs, `${suite.group}-${suite.name}.txt`);
    writeFileSync(log, output);
    console.log(`XX ${label}: ${summary || `exit code ${code}`} (${seconds} s)`);
    output.split('\n').filter((line) => /^(FAIL|CRASH)/.test(line)).slice(0, 15)
      .forEach((line) => console.log(`     ${line.slice(0, 300)}`));
    console.log(`     whole output: ${log}`);
  }
}

// Each suite makes the test database again: the last one's is of no use
await dropTestDatabase().catch((error) => console.log(`could not drop the test database ${TEST_DB}: ${error.message}`));

const minutes = ((Date.now() - started) / 60000).toFixed(1);
console.log(`\n${chosen.length - failed - skipped} of ${chosen.length} suites passed` +
  `${failed ? `, ${failed} failed` : ''}${skipped ? `, ${skipped} skipped` : ''} (${minutes} min)`);
if (failed === 0) rmSync(logs, { recursive: true, force: true });
process.exit(failed ? 1 : 0);
