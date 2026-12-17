import { defineConfig } from 'vite'

export default defineConfig({
  server: { port: 5186, watch: { ignored: ['**/.cache/**'] } },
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
