import { defineConfig } from 'vite'

// The flow viewer for live hosts (Gem): one self-contained script (no
// framework), its stylesheet inlined. `npm run build:viewer -- --outDir <dir>`.
export default defineConfig({
  build: {
    outDir: 'dist-viewer',
    emptyOutDir: true,
    target: 'es2020',
    lib: {
      entry: 'viewer/main.ts',
      formats: ['iife'],
      name: 'FlowViewerBundle',
      fileName: () => 'flow-viewer.js',
    },
  },
})
