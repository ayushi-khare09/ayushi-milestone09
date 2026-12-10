import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'

// Framework code changes far less often than the app, so it ships in its own cacheable chunks.
const VENDOR_CHUNKS: [name: string, packages: RegExp][] = [
  ['react', /node_modules\/(react|react-dom|react-router|react-router-dom|scheduler)\//],
  ['motion', /node_modules\/(motion|motion-dom|motion-utils|framer-motion)\//],
  ['forms', /node_modules\/(zod|react-hook-form|@hookform)\//],
]

export default defineConfig({
  plugins: [react(), tailwindcss()],
  // The API writes to its SQLite files on every request; the dev server must never react to them.
  server: { watch: { ignored: ['**/server/data/**', '**/*.sqlite', '**/*.sqlite-*', '**/dist/**'] } },
  build: {
    rollupOptions: {
      output: {
        manualChunks(id) {
          return VENDOR_CHUNKS.find(([, packages]) => packages.test(id))?.[0]
        },
      },
    },
  },
})
