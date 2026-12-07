import { defineConfig } from 'vite';
import vue from '@vitejs/plugin-vue';
import tailwindcss from '@tailwindcss/vite';
import path from 'node:path';

export default defineConfig({
  root: path.resolve(import.meta.dirname, 'web'),
  plugins: [vue(), tailwindcss()],
  resolve: {
    alias: {
      '@web': path.resolve(import.meta.dirname, 'web/src'),
    },
  },
  build: {
    outDir: path.resolve(import.meta.dirname, 'dist/web'),
    emptyOutDir: true,
    target: 'esnext',
  },
  server: {
    port: 5178,
    proxy: {
      '/api': {
        target: 'http://127.0.0.1:4318',
        changeOrigin: false,
      },
      '/preview': {
        target: 'http://127.0.0.1:4318',
        changeOrigin: false,
      },
    },
  },
});
