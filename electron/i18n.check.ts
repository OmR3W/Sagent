// node electron/i18n.check.ts — arayüzdeki ve ana süreçteki her t('...') metninin İngilizce karşılığı var, {0} yer tutucuları korunmuş
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import en from '../src/i18n.en.ts';

const walk = (d: string): string[] =>
  fs
    .readdirSync(d, { withFileTypes: true })
    .flatMap(e => (e.isDirectory() ? walk(path.join(d, e.name)) : /(?<!\.check)\.tsx?$/.test(e.name) ? [path.join(d, e.name)] : []));
const keys = new Map<string, boolean>(); // metin → ana süreçte mi
for (const d of ['src', 'electron'])
  for (const f of walk(path.join(import.meta.dirname, '..', d)))
    for (const m of fs.readFileSync(f, 'utf-8').matchAll(/\bt\('((?:[^'\\]|\\.)*)'/g)) {
      const k = JSON.parse(`"${m[1].replace(/\\'/g, "'").replace(/"/g, '\\"')}"`);
      keys.set(k, keys.get(k) || d === 'electron');
    }
assert.ok(keys.size > 1000, `t() anahtarı bulunamadı (${keys.size})`);

// Arayüzde Türkçe harfsiz metin (ör. "GitHub") aynı kalabilir; ana süreç metinlerinin hepsi çevrilir.
const missing = [...keys].filter(([k, main]) => (main || /[çğıöşüÇĞİÖŞÜ]/.test(k)) && !(k in en)).map(([k]) => k);
assert.deepEqual(missing, [], 'src/i18n.en.ts içinde karşılığı olmayan metinler');
const holes = (s: string) =>
  [...s.matchAll(/\{\d+\}/g)]
    .map(m => m[0])
    .sort()
    .join();
for (const [k, v] of Object.entries(en)) assert.equal(holes(v), holes(k), `yer tutucular farklı: ${k}`);

// Ana süreç: dil sistemden/arayüzden gelir, gelene kadar Türkçe.
const main = await import('./i18n.ts');
assert.equal(main.t('{0} dosya', 3), '3 dosya');
main.setLang('en-US');
assert.equal(main.t('{0} dosya', 3), '3 files');
assert.equal(main.t('bilinmeyen metin'), 'bilinmeyen metin');
main.setLang('tr');
console.log('i18n.check: tamam');
