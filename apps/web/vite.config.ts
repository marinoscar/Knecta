import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { buildInfoDefine } from './buildDefines';

export default defineConfig({
  plugins: [react()],
  // The commit, branch and build time of this bundle (src/config/buildInfo.ts).
  define: buildInfoDefine(),
  server: {
    port: 5173,
    host: true,
    allowedHosts: ['.dev.marin.cr'],
    proxy: {
      '/api': {
        target: 'http://localhost:3000',
        changeOrigin: true,
      },
    },
  },
  build: {
    outDir: 'dist',
    sourcemap: true,
  },
});
