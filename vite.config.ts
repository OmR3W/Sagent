import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import electron from 'vite-plugin-electron'
import renderer from 'vite-plugin-electron-renderer'

export default defineConfig({
  plugins: [
    react(),
    electron([
      {
        entry: 'electron/main.ts',
        vite: {
          build: {
            rolldownOptions: {
              external: ['@lmstudio/sdk', 'ignore', 'node-pty', 'undici', /^@modelcontextprotocol\/sdk/, /^pdfjs-dist/],
            },
          },
        },
      },
    ]),
    renderer(),
  ],
})