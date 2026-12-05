import { fileURLToPath, URL } from 'node:url';
import { defineConfig } from 'vite';
import vue from '@vitejs/plugin-vue';

const root = fileURLToPath(new URL('./frontend', import.meta.url));

export default defineConfig({
  root,
  base: '/',
  plugins: [vue()],
  publicDir: false,
  server: {
    port: 5173,
    proxy: {
      '/api': 'http://127.0.0.1:8123',
    },
  },
  build: {
    outDir: fileURLToPath(new URL('./.vue-dist', import.meta.url)),
    emptyOutDir: true,
    rollupOptions: {
      input: {
        console: fileURLToPath(new URL('./frontend/console.html', import.meta.url)),
        capture: fileURLToPath(new URL('./frontend/capture.html', import.meta.url)),
        renewal: fileURLToPath(new URL('./frontend/xyzw-batch.html', import.meta.url)),
        binLogin: fileURLToPath(new URL('./frontend/bin-login.html', import.meta.url)),
        cleanTokens: fileURLToPath(new URL('./frontend/clean-tokens.html', import.meta.url)),
      },
      output: {
        entryFileNames: 'assets/vue-[name]-[hash].js',
        chunkFileNames: 'assets/vue-[name]-[hash].js',
        assetFileNames: 'assets/vue-[name]-[hash][extname]',
      },
    },
  },
});
