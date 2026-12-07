/**
 * Persistent Live Development Preview Orchestrator for Insiderview Desktop.
 *
 * Coordinates:
 * 1. Vite Dev Server (127.0.0.1:5173) with React Fast Refresh & CSS HMR
 * 2. TypeScript watch build (`tsc -p tsconfig.node.json --watch`) for electron/*.ts
 * 3. Persistent Electron Desktop Window (`INSIDERVIEW_DEV=1`) supervising Python 3.12 FastAPI sidecar
 * 4. Debounced clean Electron + sidecar restart ONLY when `dist-electron/*.js` changes
 * 5. Clean zero-orphan shutdown on Ctrl+C / SIGINT / SIGTERM / manual window close
 */

import { spawn, execFileSync } from 'node:child_process';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PROJECT_ROOT = path.resolve(__dirname, '..');
const DIST_ELECTRON_DIR = path.join(PROJECT_ROOT, 'dist-electron');
const VITE_BIN = path.join(PROJECT_ROOT, 'node_modules', 'vite', 'bin', 'vite.js');
const TSC_BIN = path.join(PROJECT_ROOT, 'node_modules', 'typescript', 'bin', 'tsc');
const ELECTRON_EXE = require('electron');

const DEV_HOST = '127.0.0.1';
const DEV_PORT = 5173;
const DEV_URL = `http://${DEV_HOST}:${DEV_PORT}`;

let viteProc = null;
let tscWatchProc = null;
let electronProc = null;
let isShuttingDown = false;
let isRestartingElectron = false;
let electronWatcher = null;
let restartDebounceTimer = null;
let lastDistSnapshot = new Map();

function logDev(msg) {
  process.stdout.write(`[insiderview-dev] ${msg}\n`);
}

function prefixPipe(stream, label) {
  if (!stream) return;
  let buf = '';
  stream.setEncoding('utf8');
  stream.on('data', (chunk) => {
    buf += chunk;
    const lines = buf.split(/\r?\n/);
    buf = lines.pop() ?? '';
    for (const line of lines) {
      if (line.trim()) {
        process.stdout.write(`[${label}] ${line}\n`);
      }
    }
  });
}

function isPortOpen(host, port) {
  return new Promise((resolve) => {
    const socket = net.createConnection({ host, port });
    socket.once('connect', () => {
      socket.destroy();
      resolve(true);
    });
    socket.once('error', () => {
      socket.destroy();
      resolve(false);
    });
  });
}

async function waitForViteReady(timeoutMs = 20000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (viteProc && viteProc.exitCode !== null) {
      throw new Error(`Vite dev server exited unexpectedly (code=${viteProc.exitCode})`);
    }
    try {
      const res = await fetch(DEV_URL);
      if (res.ok) {
        return;
      }
    } catch {
      // Not ready yet
    }
    await new Promise((r) => setTimeout(r, 200));
  }
  throw new Error(`Timed out waiting for Vite dev server at ${DEV_URL}`);
}

function snapshotDistElectron(dir = DIST_ELECTRON_DIR, prefix = '', snap = new Map()) {
  if (!fs.existsSync(dir)) {
    return snap;
  }
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
    if (entry.isDirectory()) {
      snapshotDistElectron(full, rel, snap);
      continue;
    }
    if (!entry.name.endsWith('.js')) continue;
    try {
      const stat = fs.statSync(full);
      snap.set(rel, `${stat.size}:${Math.floor(stat.mtimeMs)}`);
    } catch {
      // Ignore transient rename during emit
    }
  }
  return snap;
}

function snapshotsEqual(a, b) {
  if (a.size !== b.size) return false;
  for (const [k, v] of a.entries()) {
    if (b.get(k) !== v) return false;
  }
  return true;
}

function killProcessTree(proc) {
  if (!proc || !proc.pid || proc.exitCode !== null) return;
  try {
    if (process.platform === 'win32') {
      execFileSync('taskkill.exe', ['/PID', String(proc.pid), '/T', '/F'], {
        stdio: 'ignore',
      });
    } else {
      proc.kill('SIGKILL');
    }
  } catch {
    // Already exited
  }
}

async function stopElectronGracefully() {
  const proc = electronProc;
  if (!proc) {
    return;
  }
  proc._expectedStop = true;
  electronProc = null;

  if (proc.exitCode !== null) {
    return;
  }

  logDev(`Stopping Electron PID ${proc.pid} cleanly (will close Python FastAPI sidecar)...`);
  await new Promise((resolve) => {
    const timer = setTimeout(() => {
      logDev(`Electron PID ${proc.pid} did not exit within 3.5s; terminating tree.`);
      killProcessTree(proc);
    }, 3500);

    proc.once('exit', () => {
      clearTimeout(timer);
      resolve();
    });

    try {
      if (proc.connected && typeof proc.send === 'function') {
        proc.send('INSIDERVIEW_DEV_QUIT');
      } else {
        killProcessTree(proc);
      }
    } catch {
      killProcessTree(proc);
    }
  });
}

function spawnElectron() {
  const env = { ...process.env, INSIDERVIEW_DEV: '1' };
  delete env.ELECTRON_RUN_AS_NODE;

  const proc = spawn(ELECTRON_EXE, ['.'], {
    cwd: PROJECT_ROOT,
    env,
    stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
  });
  proc._expectedStop = false;
  electronProc = proc;
  logDev(`Launched Electron Dev Window (PID ${proc.pid}) -> ${DEV_URL}`);

  prefixPipe(proc.stdout, 'electron');
  prefixPipe(proc.stderr, 'electron');

  proc.once('exit', async (code) => {
    const wasExpected = Boolean(proc._expectedStop);
    if (electronProc === proc) {
      electronProc = null;
    }
    if (wasExpected || isRestartingElectron || isShuttingDown) {
      return;
    }
    logDev(`Electron window closed (exit code=${code}). Stopping Vite and TypeScript watch...`);
    await shutdownAll(typeof code === 'number' ? code : 0);
  });
}

async function restartElectron() {
  if (isShuttingDown || isRestartingElectron) return;
  isRestartingElectron = true;
  try {
    logDev('Detected compiled change in dist-electron/ -> restarting Electron (Vite HMR stays running)...');
    await stopElectronGracefully();
    lastDistSnapshot = snapshotDistElectron();
    if (!isShuttingDown) {
      spawnElectron();
    }
  } finally {
    isRestartingElectron = false;
  }
}

function startDistElectronWatcher() {
  lastDistSnapshot = snapshotDistElectron();
  electronWatcher = fs.watch(DIST_ELECTRON_DIR, { persistent: true, recursive: true }, (_event, filename) => {
    if (!filename || !String(filename).endsWith('.js')) return;
    if (restartDebounceTimer) {
      clearTimeout(restartDebounceTimer);
    }
    restartDebounceTimer = setTimeout(() => {
      const nextSnap = snapshotDistElectron();
      if (!snapshotsEqual(lastDistSnapshot, nextSnap)) {
        lastDistSnapshot = nextSnap;
        void restartElectron();
      }
    }, 350);
  });
}

async function shutdownAll(exitCode = 0) {
  if (isShuttingDown) return;
  isShuttingDown = true;

  if (restartDebounceTimer) {
    clearTimeout(restartDebounceTimer);
    restartDebounceTimer = null;
  }
  if (electronWatcher) {
    electronWatcher.close();
    electronWatcher = null;
  }

  await stopElectronGracefully();

  for (const [name, proc] of [
    ['tsc-electron', tscWatchProc],
    ['vite', viteProc],
  ]) {
    if (proc && proc.exitCode === null) {
      logDev(`Stopping ${name} (PID ${proc.pid})...`);
      killProcessTree(proc);
    }
  }
  tscWatchProc = null;
  viteProc = null;
  logDev('All live preview processes stopped cleanly.');
  process.exit(exitCode);
}

async function main() {
  if (await isPortOpen(DEV_HOST, DEV_PORT)) {
    throw new Error(
      `Port ${DEV_PORT} is already in use on ${DEV_HOST}. Stop the existing Vite server before running \`npm.cmd run dev\`.`,
    );
  }

  logDev('Building initial Electron main/preload bundle (dist-electron/)...');
  execFileSync(process.execPath, [TSC_BIN, '-p', 'tsconfig.node.json'], {
    cwd: PROJECT_ROOT,
    stdio: 'inherit',
  });

  logDev(`Starting Vite HMR server at ${DEV_URL}...`);
  viteProc = spawn(
    process.execPath,
    [VITE_BIN, '--host', DEV_HOST, '--port', String(DEV_PORT), '--strictPort'],
    {
      cwd: PROJECT_ROOT,
      env: process.env,
      stdio: ['ignore', 'pipe', 'pipe'],
    },
  );
  prefixPipe(viteProc.stdout, 'vite');
  prefixPipe(viteProc.stderr, 'vite');

  await waitForViteReady();
  logDev('Vite HMR server is ready.');

  logDev('Starting TypeScript watch compiler for electron/**/*.ts...');
  await new Promise((resolve, reject) => {
    tscWatchProc = spawn(
      process.execPath,
      [TSC_BIN, '-p', 'tsconfig.node.json', '--watch', '--preserveWatchOutput'],
      {
        cwd: PROJECT_ROOT,
        env: process.env,
        stdio: ['ignore', 'pipe', 'pipe'],
      },
    );
    let initialReady = false;
    const onWatchOut = (chunk) => {
      const text = chunk.toString('utf8');
      for (const line of text.split(/\r?\n/)) {
        if (line.trim()) process.stdout.write(`[tsc-electron] ${line}\n`);
      }
      if (!initialReady && text.includes('Watching for file changes')) {
        initialReady = true;
        resolve();
      }
    };
    tscWatchProc.stdout?.on('data', onWatchOut);
    tscWatchProc.stderr?.on('data', onWatchOut);
    tscWatchProc.once('exit', (code) => {
      if (!initialReady) {
        reject(new Error(`tsc --watch exited early (code=${code})`));
      }
    });
  });

  startDistElectronWatcher();
  spawnElectron();
}

process.on('SIGINT', () => {
  void shutdownAll(0);
});
process.on('SIGTERM', () => {
  void shutdownAll(0);
});

main().catch(async (err) => {
  process.stderr.write(`[insiderview-dev] Fatal error: ${err instanceof Error ? err.message : String(err)}\n`);
  await shutdownAll(1);
});
