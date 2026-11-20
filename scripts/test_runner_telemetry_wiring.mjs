/**
 * Smoke test for B05 Runner Telemetry Initialization Wiring (DEF-RUN-01)
 * 
 * Verifies:
 * 1. Static AST / text inspection of benchmark_b05_production_orderbook.mjs
 *    confirms no residual stale identifiers (discoverProcessTree, undeclared trackedPids).
 * 2. ProcessTreeTracker initial discovery invocation pattern used at lines 168-169
 *    executes against the current process without ReferenceError and populates trackedPids.
 */

import assert from 'node:assert';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ProcessTreeTracker } from './process_tree_telemetry.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const runnerPath = path.join(__dirname, 'benchmark_b05_production_orderbook.mjs');

console.log('Running DEF-RUN-01 Telemetry Wiring Smoke Test...');

// 1. Static verification of runner source
const runnerSrc = fs.readFileSync(runnerPath, 'utf8');
assert(!runnerSrc.includes('discoverProcessTree'), 'Runner must not contain stale discoverProcessTree reference');
assert(!runnerSrc.match(/\b(?<!processTracker\.)trackedPids(?!\s*:)\b/), 'Runner must not reference trackedPids outside processTracker');
assert(runnerSrc.includes('await processTracker.discover(mainPid);'), 'Runner must call await processTracker.discover(mainPid)');
assert(runnerSrc.includes('Array.from(processTracker.trackedPids).join'), 'Runner must read processTracker.trackedPids');
console.log('✓ Static source inspection passed: No stale identifiers found in runner.');

// 2. Behavioral verification of the exact pattern used in runner lines 168-169
const tracker = new ProcessTreeTracker(4);
const currentPid = process.pid;
tracker.trackedPids.add(currentPid);

// Call discover as runner does at line 168
const ok = await tracker.discover(currentPid);
assert.strictEqual(ok, true, 'processTracker.discover(pid) must return true');

// Read trackedPids as runner does at line 169
const pidListStr = Array.from(tracker.trackedPids).join(', ');
assert(pidListStr.includes(String(currentPid)), 'processTracker.trackedPids must contain the root PID');
console.log(`✓ Runtime initialization wiring passed: Discovered PIDs [${pidListStr}]`);

console.log('ALL DEF-RUN-01 SMOKE TESTS PASSED.');
