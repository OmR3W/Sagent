import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import electron from 'vite-plugin-electron';
import renderer from 'vite-plugin-electron-renderer';
import { fileURLToPath } from 'node:url';

export default defineConfig({
  resolve: {
    alias: [
      // monaco-vim eski Monaco yollarını (monaco-editor/esm/vs/...) içe aktarıyor; 0.5x bunları exports "./*" ile çözüyor.
      { find: /^monaco-editor\/esm\/vs\/(.*)$/, replacement: 'monaco-editor/$1' },
      // "browser" koşulu eski Monaco gömülü UMD'yi seçerdi; ESM sürümü projenin Monaco'sunu kullanır.
      { find: /^monaco-vim$/, replacement: fileURLToPath(new URL('./node_modules/monaco-vim/dist/index.mjs', import.meta.url)) },
    ],
  },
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
});
