import { defineConfig } from 'vite'

// The flow viewer for live hosts (Gem): one self-contained script, React
// included, its stylesheet inlined. `npm run build:viewer -- --outDir <dir>`.
export default defineConfig({
  define: { 'process.env.NODE_ENV': '"production"' },
  build: {
    outDir: 'dist-viewer',
    emptyOutDir: true,
    target: 'es2020',
    lib: {
      entry: 'viewer/main.tsx',
      formats: ['iife'],
      name: 'FlowViewerBundle',
      fileName: () => 'flow-viewer.js',
    },
  },
})
