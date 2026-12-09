import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// Dev/Test only: the API runs on 127.0.0.1:3001 (npm run api); Keycloak on :8080.
export default defineConfig({
  root: __dirname,
  plugins: [react()],
  server: {
    host: '127.0.0.1',
    port: 5173,
    strictPort: true,
    proxy: { '/api': 'http://127.0.0.1:3001' },
  },
  build: { outDir: '../dist/web', emptyOutDir: true },
});
