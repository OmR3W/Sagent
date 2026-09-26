// Çalıştır: node electron/paths.check.ts
import { ideLabel, joinPath, rankFiles, relPath } from '../src/paths.ts';

function eq(actual: unknown, expected: unknown, name: string) {
  if (JSON.stringify(actual) !== JSON.stringify(expected)) {
    throw new Error(`${name}: beklenen ${JSON.stringify(expected)}, gelen ${JSON.stringify(actual)}`);
  }
}

const files = ['src/components/Editor.tsx', 'src/editor/util.ts', 'README.md', 'src/App.tsx', 'docs/tree-editor-notes.md'];
eq(rankFiles(files, 'editor'), ['src/components/Editor.tsx', 'docs/tree-editor-notes.md', 'src/editor/util.ts'], 'ad eşleşmesi yol eşleşmesinden önce');
eq(rankFiles(files, 'edtsx'), ['src/components/Editor.tsx'], 'harf sırası');
eq(rankFiles(files, 'zzz'), [], 'eşleşme yok');
eq(rankFiles(files, '', 2), files.slice(0, 2), 'boş sorgu');

eq(relPath('C:\\p\\app', 'C:\\p\\app\\src\\a.ts'), 'src/a.ts', 'windows');
eq(relPath('C:\\p\\app', 'c:\\P\\APP\\x.ts'), 'x.ts', 'büyük/küçük harf');
eq(relPath('C:\\p\\app', 'C:\\p\\apple\\x.ts'), 'C:\\p\\apple\\x.ts', 'önek kök değildir');
eq(relPath('/home/u/app/', '/home/u/app/a.ts'), 'a.ts', 'sondaki ayraç');

eq(joinPath('C:\\p\\app', 'src/a.ts'), 'C:\\p\\app\\src\\a.ts', 'kök ayracı korunur');
eq(joinPath('/home/u/app/', 'src/a.ts'), '/home/u/app/src/a.ts', 'posix');

eq(ideLabel({ path: 'C:\\p\\App.tsx' }), 'App.tsx', 'seçimsiz');
eq(ideLabel({ path: '/a/App.tsx', startLine: 3, endLine: 3 }), 'App.tsx:3', 'tek satır');
eq(ideLabel({ path: '/a/App.tsx', startLine: 3, endLine: 9 }), 'App.tsx:3-9', 'aralık');

console.log('paths: tamam');
