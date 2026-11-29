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
  // A context's first successful build is its initial build; only after both have one does Electron start.
  const built = { main: false, preload: false };
  let started = false;
  const plugin = (name) => ({
    name: 'on-rebuild',
    setup(b) {
      b.onEnd((result) => {
        if (result.errors.length > 0) return;
        if (!built[name]) {
          built[name] = true;
          if (!started && built.main && built.preload) {
            started = true;
            onRebuild();
          }
        } else if (started) {
          onRebuild();
        }
      });
    },
  });
  const main = await context({ ...mainOptions, plugins: [plugin('main')] });
  const preload = await context({ ...preloadOptions, plugins: [plugin('preload')] });
  await Promise.all([main.watch(), preload.watch()]);
}
