import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
export default defineConfig({
  plugins: [react()], publicDir: 'src/web/public',
  build: { outDir: 'dist', chunkSizeWarningLimit: 900 },
  server: { port: 5173, proxy: { '/api': { target: `http://localhost:${process.env.PORT ?? 8080}`, changeOrigin: false } } },
});
