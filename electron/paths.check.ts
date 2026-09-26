// Çalıştır: node electron/paths.check.ts
import { ideLabel, joinPath, rankFiles, relPath } from '../src/paths.ts';
import { diffLines } from '../src/diff.ts';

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

// Satır farkı (src/diff.ts)
const L = (s: string) => s.split('');
eq(diffLines(L('abc'), L('abc')), [], 'aynı');
eq(diffLines(L('abcde'), L('aBcdE')), [{ a0: 1, a1: 2, b0: 1, b1: 2 }, { a0: 4, a1: 5, b0: 4, b1: 5 }], 'iki ayrı parça');
eq(diffLines(L('ac'), L('abbc')), [{ a0: 1, a1: 1, b0: 1, b1: 3 }], 'ekleme');
eq(diffLines(L('abxcd'), L('abcd')), [{ a0: 2, a1: 3, b0: 2, b1: 2 }], 'silme');
eq(diffLines(L('axbycz'), L('abc')), [{ a0: 1, a1: 2, b0: 1, b1: 1 }, { a0: 3, a1: 4, b0: 2, b1: 2 }, { a0: 5, a1: 6, b0: 3, b1: 3 }], 'LCS hizalama');
eq(diffLines(L('abcd'), L('wxyz'), 1), [{ a0: 0, a1: 4, b0: 0, b1: 4 }], 'sınır aşılınca tek parça');

console.log('paths: tamam');
