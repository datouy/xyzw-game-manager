import { fileURLToPath, URL } from 'node:url';
import { defineConfig } from 'vite';
import vue from '@vitejs/plugin-vue';

const root = fileURLToPath(new URL('./frontend', import.meta.url));

export default defineConfig({
  root,
  base: './',
  plugins: [vue()],
  publicDir: false,
  define: {
    'import.meta.env.VITE_MOBILE_STANDALONE': JSON.stringify('true'),
  },
  build: {
    outDir: fileURLToPath(new URL('../mobile/uni-app/hybrid/html', import.meta.url)),
    emptyOutDir: true,
    rollupOptions: {
      input: {
        console: fileURLToPath(new URL('./frontend/console.html', import.meta.url)),
        binLogin: fileURLToPath(new URL('./frontend/bin-login.html', import.meta.url)),
        scheduler: fileURLToPath(new URL('./frontend/scheduler.html', import.meta.url)),
      },
      output: {
        entryFileNames: 'assets/mobile-[name]-[hash].js',
        chunkFileNames: 'assets/mobile-[name]-[hash].js',
        assetFileNames: 'assets/mobile-[name]-[hash][extname]',
      },
    },
  },
});
