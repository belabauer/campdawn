import { defineConfig, type Plugin } from 'vite';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';

/** Every file under a directory, as paths relative to it. */
function listFiles(dir: string): string[] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir).flatMap((f) => {
    const p = join(dir, f);
    return statSync(p).isDirectory() ? listFiles(p).map((x) => join(f, x)) : [f];
  });
}

/** Writes sw.js with the exact list of files in this build, so the installed app works offline. */
function serviceWorker(): Plugin {
  return {
    name: 'campdawn-sw',
    apply: 'build',
    generateBundle(_, bundle) {
      const files = ['./', 'index.html', ...Object.keys(bundle), ...listFiles('public').map((f) => relative('.', f).replaceAll('\\', '/'))]
        .filter((f, i, all) => f !== 'sw.js' && !f.endsWith('.map') && all.indexOf(f) === i);
      const source = readFileSync('src/sw-template.js', 'utf8')
        .replace('__VERSION__', Date.now().toString(36))
        .replace('__FILES__', JSON.stringify(files, null, 2));
      this.emitFile({ type: 'asset', fileName: 'sw.js', source });
    },
  };
}

// HTTPS for installing on a phone: certificates made with mkcert, see README. Kept out of git.
const cert = 'certs/cert.pem', key = 'certs/key.pem';
const https = existsSync(cert) && existsSync(key) ? { cert: readFileSync(cert), key: readFileSync(key) } : undefined;

export default defineConfig({
  base: './',
  server: { port: 5173, strictPort: true },
  preview: { port: 4173, strictPort: true, host: true, https },
  worker: { format: 'es' },
  // MapLibre 6 loads its own worker relative to its module URL; pre-bundling breaks that path.
  optimizeDeps: { exclude: ['maplibre-gl'] },
  plugins: [serviceWorker()],
  test: { include: ['tests/**/*.test.ts'] },
} as any);
