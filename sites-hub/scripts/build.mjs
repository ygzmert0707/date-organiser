import { build } from 'esbuild';
import { readFile, readdir, mkdir, copyFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const hubDir = path.resolve(scriptDir, '..');
const projectDir = path.resolve(hubDir, '..');
const args = process.argv.slice(2);
const native = args[0] === '--native';
const output = args[native ? 1 : 0];
const distDir = output ? path.resolve(projectDir, output) : path.join(hubDir, native ? 'dist-native' : 'dist');
const assetsDir = path.join(distDir, 'assets');
const serverDir = path.join(distDir, 'server');

await mkdir(assetsDir, { recursive: true });
await mkdir(serverDir, { recursive: true });

await build({
  absWorkingDir: projectDir,
  entryPoints: [path.join(hubDir, native ? 'native/ui.tsx' : 'ui.tsx')],
  bundle: true,
  platform: 'browser',
  // Sites builds the native app without the standalone Next.js tsconfig.
  ...(native ? { tsconfigRaw: '{}' } : {}),
  format: 'iife',
  target: ['es2022'],
  jsx: 'automatic',
  minify: true,
  sourcemap: false,
  outdir: assetsDir,
  entryNames: 'app',
  assetNames: 'asset-[hash]',
  loader: { '.png': 'dataurl', '.svg': 'dataurl' },
  alias: { '@': projectDir },
});

const assetFiles = {
  'app-js': path.join(assetsDir, 'app.js'),
  'app-css': path.join(assetsDir, 'app.css'),
  'service-worker': path.join(projectDir, 'public', 'sw.js'),
  'icon-192': path.join(projectDir, 'public', 'icon-192.png'),
  'icon-512': path.join(projectDir, 'public', 'icon-512.png'),
  'apple-touch-icon': path.join(projectDir, 'public', 'apple-touch-icon.png'),
  'setup-schema': path.join(projectDir, 'supabase', 'schema.sql'),
  'remove-daily-ai-limits': path.join(projectDir, 'supabase', 'migrations', '20261207_remove_daily_ai_limits.sql'),
};

const coversDir = path.join(projectDir, 'public', 'date-cards');

const embedAssets = {
  name: 'embed-worker-assets',
  setup(builder) {
    builder.onResolve({ filter: /^asset:/ }, args => ({ path: args.path.slice('asset:'.length), namespace: 'embedded-asset' }));
    builder.onLoad({ filter: /.*/, namespace: 'embedded-asset' }, async args => {
      if (args.path === 'date-card-covers') {
        const filenames = (await readdir(coversDir)).filter(filename => filename.endsWith('.webp')).sort();
        const entries = await Promise.all(filenames.map(async filename => {
          const bytes = await readFile(path.join(coversDir, filename));
          return [filename, bytes.toString('base64')];
        }));
        return { contents: JSON.stringify(Object.fromEntries(entries)), loader: 'json' };
      }
      const filename = assetFiles[args.path];
      if (!filename) throw new Error(`Unknown embedded asset: ${args.path}`);
      const contents = await readFile(filename);
      const value = args.path.startsWith('icon-') || args.path === 'apple-touch-icon'
        ? contents.toString('base64')
        : contents.toString('utf8');
      return { contents: `export default ${JSON.stringify(value)};`, loader: 'js' };
    });
  },
};

await build({
  absWorkingDir: projectDir,
  entryPoints: [path.join(hubDir, native ? 'native/worker.ts' : 'worker/index.ts')],
  outfile: path.join(serverDir, 'index.js'),
  bundle: true,
  platform: 'neutral',
  format: 'esm',
  target: ['es2022'],
  conditions: ['worker', 'browser', 'import', 'default'],
  mainFields: ['browser', 'module', 'main'],
  ...(native ? { define: { 'process.env.NODE_ENV': '"production"', global: 'globalThis' } } : {}),
  minify: true,
  sourcemap: false,
  plugins: [embedAssets],
  alias: { '@': projectDir },
});

const hostingSource = path.join(projectDir, '.openai', 'hosting.json');
try {
  await readFile(hostingSource);
  const hostingTarget = path.join(distDir, '.openai');
  await mkdir(hostingTarget, { recursive: true });
  await copyFile(hostingSource, path.join(hostingTarget, 'hosting.json'));
} catch (error) {
  if (error?.code !== 'ENOENT') throw error;
}

console.log(`Built static shared frontend and Worker at ${path.relative(projectDir, distDir)}`);
