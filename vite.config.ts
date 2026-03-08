import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig({
  plugins: [react()],
  optimizeDeps: {
    entries: ['index.html'],
  },
  server: {
    watch: {
      ignored: ['**/local-tts/**'],
    },
    proxy: {
      '/api/local-tts': {
        target: 'http://127.0.0.1:8787',
        changeOrigin: true,
      },
    },
  },
});
