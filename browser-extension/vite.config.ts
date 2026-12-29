import { defineConfig } from 'vite';
import { readFileSync } from 'node:fs';
import manifest from './manifest.json';
import { version } from './package.json';

export default defineConfig(({ mode }) => ({
  plugins: [{
    name: 'snoop-manifest',
    generateBundle() {
      const builtManifest: typeof manifest & { key?: string } = { ...manifest, version };
      if (mode === 'development') {
        builtManifest.key = readFileSync(new URL('./scripts/dev-extension-key.txt', import.meta.url), 'utf8').trim();
        builtManifest.name += ' (Dev)';
      } else if (mode === 'offline') {
        builtManifest.key = readFileSync(new URL('./scripts/offline-extension-key.txt', import.meta.url), 'utf8');
      }
      this.emitFile({ type: 'asset', fileName: 'manifest.json', source: JSON.stringify(builtManifest, null, 2) });
    },
  }],
  build: {
    target: 'es2022',
    rollupOptions: {
      input: { background: 'src/background/index.ts', popup: 'popup.html', dashboard: 'dashboard.html' },
      output: { entryFileNames: chunk => chunk.name === 'background' ? 'background.js' : 'assets/[name]-[hash].js' },
    },
  },
}));
