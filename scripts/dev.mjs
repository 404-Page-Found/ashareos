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

function start() {
  child = spawn(electronBinary, ['.'], {
    stdio: 'inherit',
    env: { ...process.env, VITE_DEV_SERVER_URL: url },
  });
  child.on('exit', () => {
    if (restarting) {
      restarting = false;
      start();
    } else {
      void server.close().then(() => process.exit(0));
    }
  });
}

await watchNode(() => {
  if (!child) {
    start();
  } else {
    restarting = true;
    child.kill();
  }
});
