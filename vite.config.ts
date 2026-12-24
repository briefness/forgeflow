import { defineConfig, type Plugin } from 'vite';
import vue from '@vitejs/plugin-vue';
import tailwindcss from '@tailwindcss/vite';
import path from 'node:path';

function previewSandboxCorsPlugin(): Plugin {
  return {
    name: 'ff-preview-sandbox-cors',
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        if (req.url?.startsWith('/preview/') && req.method === 'OPTIONS') {
          const origin = req.headers.origin;
          const allowOrigin = origin === 'null' ? 'null' : (origin || '*');
          const allowHeaders = String(
            req.headers['access-control-request-headers']
            || 'content-type, authorization, x-ff-preview-key, x-ff-app-authorization, idempotency-key, x-request-id, accept'
          );
          res.writeHead(204, {
            'access-control-allow-origin': allowOrigin,
            'access-control-allow-methods': 'GET, POST, PUT, PATCH, DELETE, OPTIONS',
            'access-control-allow-headers': allowHeaders,
            'access-control-max-age': '600',
            vary: 'Origin, Access-Control-Request-Headers',
          });
          res.end();
          return;
        }
        next();
      });
    },
  };
}

export default defineConfig({
  root: path.resolve(import.meta.dirname, 'web'),
  plugins: [previewSandboxCorsPlugin(), vue(), tailwindcss()],
  resolve: {
    alias: {
      '@web': path.resolve(import.meta.dirname, 'web/src'),
    },
  },
  build: {
    outDir: path.resolve(import.meta.dirname, 'dist/web'),
    emptyOutDir: true,
    target: 'esnext',
    rollupOptions: {
      output: {
        manualChunks(id) {
          if (id.includes('node_modules/vue') || id.includes('node_modules/@vue/')) return 'vendor-vue';
          if (id.includes('/web/src/i18n/')) return 'i18n';
          if (id.includes('/src/core/profiles/')) return 'catalog';
        },
      },
    },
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
