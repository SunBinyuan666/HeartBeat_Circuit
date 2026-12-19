import react from '@vitejs/plugin-react'
import { defineConfig } from 'electron-vite'
export default defineConfig({
  main: { build: { rollupOptions: { external: ['koffi'] } } },
  preload: { build: { rollupOptions: { output: { format: 'cjs', entryFileNames: 'index.cjs' } } } },
  renderer: {
    plugins: [
      react(),
      {
        name: 'dev-csp',
        apply: 'serve',
        transformIndexHtml(html) {
          return html.replace(
            "default-src 'self';",
            "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; connect-src 'self' ws:;",
          )
        },
      },
    ],
  },
})
