import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig({
  plugins: [react()],
  server: {
    port: 5173,
    proxy: {
      '/api': 'http://127.0.0.1:8899',
    },
    // The embedded player imports the shared pure pacing engine from the
    // server package (no Node APIs in it).
    fs: {
      allow: ['..', '../..'],
    },
  },
});
