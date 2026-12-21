import { defineConfig } from 'vite';
import manifest from './manifest.json';
import { version } from './package.json';

export default defineConfig({
  plugins: [{
    name: 'snoop-manifest',
    generateBundle() {
      this.emitFile({ type: 'asset', fileName: 'manifest.json', source: JSON.stringify({ ...manifest, version }, null, 2) });
    },
  }],
  build: {
    target: 'es2022',
    rollupOptions: {
      input: { background: 'src/background/index.ts', popup: 'popup.html', dashboard: 'dashboard.html' },
      output: { entryFileNames: chunk => chunk.name === 'background' ? 'background.js' : 'assets/[name]-[hash].js' },
    },
  },
});
