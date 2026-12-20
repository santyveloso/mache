import path from 'node:path';
import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

export default defineConfig({
  plugins: [react(), tailwindcss()],
  resolve: {
    alias: {
      '@shared': path.resolve(__dirname, 'shared'),
    },
  },
  server: {
    port: 4300,
    watch: {
      // Server code, docs and the CLI never reach the client: editing them shouldn't reload the canvas (and lose your page).
      ignored: ['**/workspace/**', '**/dist-server/**', '**/server/**', '**/docs/**', '**/cc-mod/**', '**/bin/**'],
    },
    proxy: {
      '/api': 'http://127.0.0.1:4310',
      '/mcp': 'http://127.0.0.1:4310',
      '/ws': {
        target: 'ws://127.0.0.1:4310',
        ws: true,
      },
    },
  },
});
