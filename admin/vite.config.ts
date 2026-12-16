import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

export default defineConfig({
  plugins: [react()],
  server: {
    port: 5173,
    // في التطوير: الطلبات لـ /api بتروح للـ backend (نفس الـ origin → الكوكي تشتغل)
    proxy: { '/api': { target: 'http://127.0.0.1:3000', changeOrigin: false } },
  },
  build: { sourcemap: false }, // ما ننشرش الكود المصدري في الإنتاج
});
