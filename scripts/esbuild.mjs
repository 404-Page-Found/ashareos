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
  const plugin = {
    name: 'on-rebuild',
    setup(b) {
      b.onEnd((result) => {
        if (result.errors.length === 0) onRebuild();
      });
    },
  };
  const main = await context({ ...mainOptions, plugins: [plugin] });
  const preload = await context(preloadOptions);
  await preload.rebuild();
  await Promise.all([main.watch(), preload.watch()]);
}
