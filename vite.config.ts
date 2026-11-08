import { defineConfig } from 'vite';
export default defineConfig({
  base: '/Seer/', // GitHub Pages: https://prat8897.github.io/Seer/
  server: { host: true, port: 5173 },
  build: { target: 'es2022', chunkSizeWarningLimit: 900 },
  test: { environment: 'node' },
});
