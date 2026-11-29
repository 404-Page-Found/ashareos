import { createServer } from 'vite';
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { watchNode } from './esbuild.mjs';

const require = createRequire(import.meta.url);
const electronBinary = require('electron');

const server = await createServer();
await server.listen();
const url = server.resolvedUrls?.local[0] ?? 'http://localhost:5173/';

let child = null;
let restarting = false;
let shuttingDown = false;

function shutdown() {
  shuttingDown = true;
  child?.kill();
  void server.close().then(() => process.exit(0));
}

for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, shutdown);

function start() {
  const proc = spawn(electronBinary, ['.'], {
    stdio: 'inherit',
    env: { ...process.env, VITE_DEV_SERVER_URL: url },
  });
  child = proc;
  proc.on('exit', (code, signal) => {
    child = null;
    if (shuttingDown) return;
    if (restarting) {
      restarting = false;
      start();
    } else if (code === 0 && signal === null) {
      shutdown();
    } else {
      console.error(`Electron exited (code ${code}, signal ${signal}); waiting for the next main-process rebuild.`);
    }
  });
}

await watchNode(() => {
  if (shuttingDown) return;
  if (!child) {
    start();
  } else {
    restarting = true;
    child.kill();
  }
});
