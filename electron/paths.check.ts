// Çalıştır: node electron/paths.check.ts
import { dirName, ideLabel, joinPath, rankFiles, relPath } from '../src/paths.ts';
import { diffLines, hunkText, minimalEdit } from '../src/diff.ts';
import { applyTextEdits, fold, parseGitStatus, replaceText, searchChat, searchRegex } from '../src/text.ts';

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
eq(
  diffLines(L('abcde'), L('aBcdE')),
  [
    { a0: 1, a1: 2, b0: 1, b1: 2 },
    { a0: 4, a1: 5, b0: 4, b1: 5 },
  ],
  'iki ayrı parça',
);
eq(diffLines(L('ac'), L('abbc')), [{ a0: 1, a1: 1, b0: 1, b1: 3 }], 'ekleme');
eq(diffLines(L('abxcd'), L('abcd')), [{ a0: 2, a1: 3, b0: 2, b1: 2 }], 'silme');
eq(
  diffLines(L('axbycz'), L('abc')),
  [
    { a0: 1, a1: 2, b0: 1, b1: 1 },
    { a0: 3, a1: 4, b0: 2, b1: 2 },
    { a0: 5, a1: 6, b0: 3, b1: 3 },
  ],
  'LCS hizalama',
);
eq(diffLines(L('abcd'), L('wxyz'), 1), [{ a0: 0, a1: 4, b0: 0, b1: 4 }], 'sınır aşılınca tek parça');

// LSP metin düzenlemeleri (src/text.ts): sondan başa, CRLF satır sonu aşılmaz, aynı yere eklemeler sırayla
const R = (l1: number, c1: number, l2: number, c2: number) => ({ start: { line: l1, character: c1 }, end: { line: l2, character: c2 } });
eq(
  applyTextEdits('let a = 1;\r\nlet b = a;\r\n', [
    { range: R(0, 4, 0, 5), newText: 'x' },
    { range: R(1, 8, 1, 9), newText: 'x' },
  ]),
  'let x = 1;\r\nlet b = x;\r\n',
  'yeniden adlandırma',
);
eq(
  applyTextEdits('ab', [
    { range: R(0, 1, 0, 1), newText: '1' },
    { range: R(0, 1, 0, 1), newText: '2' },
  ]),
  'a12b',
  'aynı noktaya eklemeler',
);
eq(applyTextEdits('a\r\nb', [{ range: R(0, 0, 0, 50), newText: 'z' }]), 'z\r\nb', 'satır sonu aşılmaz');
eq(applyTextEdits('a', [{ range: R(5, 0, 5, 0), newText: '\nb' }]), 'a\nb', 'dosya sonundan ötesi');

eq([dirName('notes.txt'), dirName('src/a.ts'), dirName('C:\\x\\y.ts')], ['', 'src', 'C:\\x'], 'dirName');

// Proje araması / değiştir
const re = (q: Parameters<typeof searchRegex>[0]) => searchRegex(q) as RegExp;
eq('a.b axb A.B'.match(re({ pattern: 'a.b' })), ['a.b', 'A.B'], 'düz metin, harf duyarsız');
eq('a.b A.B'.match(re({ pattern: 'a.b', caseSensitive: true })), ['a.b'], 'harf duyarlı');
eq('ağaç ağaçlar çağaç'.match(re({ pattern: 'ağaç', word: true })), ['ağaç'], 'Türkçe tam kelime');
eq(typeof searchRegex({ pattern: '(', regex: true }), 'string', 'geçersiz regex hata metni');
eq(replaceText('x1 x2\r\nx3', re({ pattern: 'x(\\d)', regex: true }), 'y$1', true), 'y1 y2\r\ny3', 'regex grubu, CRLF korunur');
eq(replaceText('a b', re({ pattern: 'a' }), '$&$1'), '$&$1 b', 'düz değiştirmede $ düz karakter');
eq(replaceText('a\nb', re({ pattern: '\\s+', regex: true }), '_', true), 'a\nb', 'eşleşme satır sonunu aşmaz');

// git status --porcelain=v1 -z --branch
const st = parseGitStatus('## main...origin/main [ahead 2, behind 1]\0M  src/a.ts\0 M b.ts\0R  new.ts\0old.ts\0?? yeni dosya.txt\0UU c.ts\0');
eq([st.branch, st.upstream, st.ahead, st.behind, st.unborn], ['main', 'origin/main', 2, 1, false], 'dal satırı');
eq(
  st.files,
  [
    { x: 'M', y: ' ', path: 'src/a.ts' },
    { x: ' ', y: 'M', path: 'b.ts' },
    { x: 'R', y: ' ', path: 'new.ts', from: 'old.ts' },
    { x: '?', y: '?', path: 'yeni dosya.txt' },
    { x: 'U', y: 'U', path: 'c.ts' },
  ],
  'dosyalar, taşıma',
);
eq(parseGitStatus('## No commits yet on master\0A  x\0').unborn, true, 'ilk commit öncesi');
eq(parseGitStatus('## HEAD (no branch)\0').branch, 'HEAD (no branch)', 'ayrık HEAD');

eq(minimalEdit('const foo = foo + 1;', 'const bar = bar + 1;'), { start: 6, end: 15, text: 'bar = bar' }, 'en küçük düzenleme');
eq(minimalEdit('aa', 'aaa'), { start: 2, end: 2, text: 'a' }, 'tekrarlı ekleme');
eq(minimalEdit('x', 'x'), null, 'değişiklik yok');
eq(hunkText(['a', 'b', 'c'], ['a', 'B', 'c', 'd']), '@@ line 2\n-b\n+B\n@@ line 4\n+d', 'son düzenlemeler');

eq(fold('İSTANBUL Işık ŞEKER çağ'), 'istanbul isik seker cag', 'Türkçe harf/aksan katlama');
eq(fold('IDE Übung'), 'ide ubung', 'İngilizce/Almanca');
eq(fold('a😀B').length, 'a😀B'.length, 'uzunluk korunur');
{
  const msgs = [
    { role: 'user', content: 'Işık modülünü düzelt' },
    { role: 'tool', content: 'ışık ışık' },
    { role: 'assistant', content: 'x'.repeat(50) + ' ışık\n\nbitti ' + 'y'.repeat(100) },
    { role: 'assistant', content: 'başka ışık' },
  ];
  const r = searchChat(msgs, 'ISIK', 2);
  eq(r.count, 3, 'araç çıktısı hariç eşleşen mesaj sayısı');
  eq(
    r.hits.map(h => [h.index, h.match]),
    [
      [0, 'Işık'],
      [2, 'ışık'],
    ],
    'limit ve özgün yazım',
  );
  eq(r.hits[1].before, '…' + 'x'.repeat(39) + ' ', 'önce: 40 karakter, kırpıldı işareti');
  eq(r.hits[1].after, ' bitti ' + 'y'.repeat(72) + '…', 'sonra: satır sonları tek boşluk');
  eq(searchChat(msgs, '  ', 3), { hits: [], count: 0 }, 'boş sorgu');
}

console.log('paths: tamam');
