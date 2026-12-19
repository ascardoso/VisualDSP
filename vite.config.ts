import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { exporter } from './server/plugin.ts';
export default defineConfig({
  plugins: [react(), exporter(import.meta.dirname)], base: './', optimizeDeps: { exclude: ['@grame/faustwasm'] },
  server: { watch: { ignored: ['**/tools/**', '**/exports/**'] } },
});
