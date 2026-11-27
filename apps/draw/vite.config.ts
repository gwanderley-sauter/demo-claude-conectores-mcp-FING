import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite';

const web = (file: string) => fileURLToPath(new URL(`./web/${file}`, import.meta.url));

export default defineConfig({
  root: web(''),
  build: {
    outDir: fileURLToPath(new URL('./dist/web', import.meta.url)),
    emptyOutDir: true,
    rollupOptions: {
      input: { index: web('index.html'), telao: web('telao.html') },
    },
  },
  server: {
    host: true,
    proxy: { '/api': 'http://localhost:8080' },
  },
});
