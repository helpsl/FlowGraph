import { defineConfig } from 'vite'

// The package's JavaScript (`npm run build`): the core and the editor as ES modules, the
// code they share in one chunk, readable rather than minified (the app's own build
// minifies it). It has no dependencies.
export default defineConfig({
  build: {
    outDir: 'dist',
    emptyOutDir: true,
    target: 'es2020',
    minify: false,
    copyPublicDir: false,
    lib: {
      entry: { index: 'src/index.ts', 'editor/index': 'src/editor/index.ts' },
      formats: ['es'],
    },
    rollupOptions: {
      output: { chunkFileNames: '[name].js' },
    },
  },
})
