// Çalıştır: node electron/legacy.check.ts
import assert from 'node:assert/strict';
import { legacySections, stripLegacyTags } from '../src/legacy.ts';

assert.equal(stripLegacyTags('Bakıyorum.\n\n<list_dir></list_dir>\n<read_file>package.json</read_file>'), 'Bakıyorum.');
assert.equal(stripLegacyTags('Önce:\n<list_dir dir="Assets/Scripts" />\nsonra <task_done/>'), 'Önce:\nsonra');
// Kod bloğundaki etiket benzerleri ve save_file'ın içeriği kalır
const save = '<save_file>A.cs</save_file>\n```csharp\n/// <summary>\n/// x\n/// </summary>\n```';
assert.equal(stripLegacyTags(save), '```csharp\n/// <summary>\n/// x\n/// </summary>\n```');

const s = legacySections(
  [
    '[KLASÖR İÇERİĞİ - .]',
    '[KLASÖR] src',
    '[DOSYA] app.py',
    '',
    '[DOSYA İÇERİĞİ - package.json]',
    '{',
    '  "name": "x"',
    '}',
    '',
    "[HATA] Dosya okunamadı: ENOENT 'C:\\README.md'",
    '',
    '[SİSTEM UYARISI] - LLM boş yanıt verdi.',
    '[PROJE HARİTASI]',
    'a.py',
    'b.py',
  ].join('\n'),
);
assert.deepEqual(
  s.map(x => [x.verb, x.arg, x.error]),
  [
    ['List', '.', false],
    ['Read', 'package.json', false],
    ['Hata', "Dosya okunamadı: ENOENT 'C:\\README.md'", true],
    ['Uyarı', 'LLM boş yanıt verdi.', false],
    ['Proje haritası', '', false],
  ],
);
assert.equal(s[0].body, '[KLASÖR] src\n[DOSYA] app.py');
assert.equal(s[1].body, '{\n  "name": "x"\n}');
assert.equal(s[4].body, 'a.py\nb.py');
assert.deepEqual(legacySections('düz not\nikinci'), [{ verb: 'Sistem', arg: 'düz not', body: 'düz not\nikinci', error: false }]);
console.log('legacy.check: tamam');
