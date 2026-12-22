import { defineConfig } from 'vite';
import { readFileSync } from 'node:fs';
import manifest from './manifest.json';
import { version } from './package.json';

export default defineConfig(({ mode }) => ({
  plugins: [{
    name: 'snoop-manifest',
    generateBundle() {
      const development = mode === 'development' ? {
        key: readFileSync(new URL('./scripts/dev-extension-key.txt', import.meta.url), 'utf8').trim(),
        name: manifest.name + ' (Dev)',
      } : {};
      this.emitFile({ type: 'asset', fileName: 'manifest.json', source: JSON.stringify({ ...manifest, version, ...development }, null, 2) });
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
