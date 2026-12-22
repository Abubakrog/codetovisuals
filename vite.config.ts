import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

// Pre-bundle everything in one pass. If Vite finds these late it can load two copies of
// @codemirror/state, and the editor then crashes on a first start.
const cm = ['autocomplete', 'commands', 'lang-cpp', 'lang-java', 'lang-javascript', 'lang-python', 'language', 'search', 'state', 'view'];
export default defineConfig({
  plugins: [react()],
  resolve: { dedupe: ['@codemirror/state', '@codemirror/view', '@codemirror/language'] },
  optimizeDeps: { include: ['react', 'react-dom/client', 'react/jsx-dev-runtime', '@lezer/highlight', ...cm.map(p => '@codemirror/' + p)] },
});
