import { build, context } from 'esbuild';

const common = {
  bundle: true,
  platform: 'node',
  target: 'node22',
  format: 'cjs',
  sourcemap: true,
  external: ['electron', 'electron-updater'],
  logLevel: 'info',
};

export const mainOptions = {
  ...common,
  entryPoints: ['src/main/index.ts'],
  outfile: 'dist/main/index.js',
};

export const preloadOptions = {
  ...common,
  entryPoints: ['src/preload/index.ts'],
  outfile: 'dist/preload/index.js',
};

export async function buildNode() {
  await Promise.all([build(mainOptions), build(preloadOptions)]);
}

export async function watchNode(onRebuild) {
  // Each context's first build (watch mode builds once on start) is the initial build, not a rebuild.
  let pendingInitial = 2;
  let initialOk = true;
  const plugin = {
    name: 'on-rebuild',
    setup(b) {
      b.onEnd((result) => {
        const ok = result.errors.length === 0;
        if (pendingInitial > 0) {
          if (!ok) initialOk = false;
          if (--pendingInitial === 0 && initialOk) onRebuild();
        } else if (ok) {
          onRebuild();
        }
      });
    },
  };
  const main = await context({ ...mainOptions, plugins: [plugin] });
  const preload = await context({ ...preloadOptions, plugins: [plugin] });
  await Promise.all([main.watch(), preload.watch()]);
}
