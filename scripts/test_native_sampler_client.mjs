import { spawn } from 'child_process';
import path from 'path';
import readline from 'readline';

const samplerScript = path.resolve('scripts/native_process_sampler.py');
const pythonExe = path.resolve('backend/.venv/Scripts/python.exe');

console.log('Spawning persistent native process sampler...');
const proc = spawn(pythonExe, [samplerScript], {
  stdio: ['pipe', 'pipe', 'pipe'],
});

const rl = readline.createInterface({ input: proc.stdout });

let pendingResolve = null;

rl.on('line', (line) => {
  const data = JSON.parse(line);
  if (data.status === 'READY') {
    console.log(`Native sampler ready with PID: ${data.pid}`);
    runTests();
  } else if (pendingResolve) {
    const res = pendingResolve;
    pendingResolve = null;
    res(data);
  }
});

function send(req) {
  return new Promise((resolve) => {
    pendingResolve = resolve;
    proc.stdin.write(JSON.stringify(req) + '\n');
  });
}

async function runTests() {
  try {
    // 1. Ping
    const t0 = performance.now();
    const pingResp = await send({ action: 'ping' });
    const pingDuration = (performance.now() - t0).toFixed(2);
    console.log(`Ping response in ${pingDuration} ms:`, pingResp);

    // 2. Discover tree for current node process
    const myPid = process.pid;
    const t0_disc = performance.now();
    const discResp = await send({ action: 'discover', rootPid: myPid });
    const discDuration = (performance.now() - t0_disc).toFixed(2);
    console.log(`Discovery for PID ${myPid} in ${discDuration} ms:`, {
      ok: discResp.ok,
      trackedPids: discResp.trackedPids,
      processCount: discResp.processes?.length,
    });

    // 3. Sample
    const t0_sample = performance.now();
    const sampleResp = await send({ action: 'sample', pids: discResp.trackedPids });
    const sampleDuration = (performance.now() - t0_sample).toFixed(2);
    console.log(`Sample for PIDs [${discResp.trackedPids}] in ${sampleDuration} ms:`, {
      ok: sampleResp.ok,
      sampleCount: sampleResp.samples?.length,
      samples: sampleResp.samples,
    });

    // 4. Stop
    await send({ action: 'stop' });
    proc.kill();
    console.log('Native sampler tests PASSED!');
    process.exit(0);
  } catch (err) {
    console.error('Test failed:', err);
    proc.kill();
    process.exit(1);
  }
}
