import { defineConfig } from 'vitest/config';
import react from '@vitejs/plugin-react';

export default defineConfig({
  // Relative base so the built bundle also works from file:// inside Electron
  // and from the Capacitor WebView asset server.
  base: './',
  plugins: [react()],
  build: {
    outDir: 'dist',
    // Wipe the folder on every build. Keeping it meant each rebuild left its
    // hashed chunks behind, and Capacitor then copied all of them into the app.
    emptyOutDir: true,
    target: 'es2022',
    sourcemap: false,
  },
  worker: {
    format: 'es',
  },
  test: {
    environment: 'node',
    include: ['src/**/*.test.ts'],
  },
});
