import { build as viteBuild } from 'vite';
import { rm } from 'node:fs/promises';
import { buildNode } from './esbuild.mjs';

await rm('dist', { recursive: true, force: true });
await buildNode();
await viteBuild();
console.log('build complete: dist/');
