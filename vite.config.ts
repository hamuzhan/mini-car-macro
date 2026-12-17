import { defineConfig } from 'vite'

export default defineConfig({
  server: {
    host: '0.0.0.0',
    port: 5186,
    strictPort: true,
    allowedHosts: ['.ts.net'],
    watch: { ignored: ['**/.cache/**'] },
  },
  build: {
    // Let the browser cache the engine independently of scene and UI changes.
    rolldownOptions: {
      output: {
        codeSplitting: {
          groups: ['core', 'tsl', 'webgpu'].map(name => ({
            name: `three-${name}`,
            test: new RegExp(`three\\.${name}\\.js$`),
          })),
        },
      },
    },
  },
})
