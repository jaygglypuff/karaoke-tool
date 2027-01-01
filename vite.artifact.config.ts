import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
/** Builds the version that runs inside Claude: plain files with relative addresses, published as an artifact. */
export default defineConfig({
  root: 'src/artifact', base: './', publicDir: false,
  plugins: [react(), { name: 'woff2-only', enforce: 'pre', transform: (code, id) => (/@fontsource.*\.css$/.test(id) ? code.replace(/,\s*url\([^)]+\.woff\)\s*format\(["']woff["']\)/g, '') : null) }], // every browser that can run this reads WOFF2
  build: { outDir: '../../dist-artifact', emptyOutDir: true, assetsInlineLimit: 0, chunkSizeWarningLimit: 1500 }, worker: { format: 'es' },
  server: { port: 5174 },
});
