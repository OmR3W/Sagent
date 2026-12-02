// Sabit görev seti: her görev boş bir klasöre yazılan dosyalar, istem ve sonucu dosya sisteminden / yanıttan
// denetleyen check. check true ya da başarısızlık nedenini (metin) döndürür.
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

const read = (dir, f) => fs.readFileSync(path.join(dir, f), 'utf8');
const exists = (dir, f) => fs.existsSync(path.join(dir, f));
/** Klasörde node ile çalıştırır (görevin kendi kodu, ayrı süreçte). */
const node = (dir, ...args) => {
  const r = spawnSync(process.execPath, args, { cwd: dir, encoding: 'utf8', timeout: 15000 });
  return { ok: r.status === 0, out: (r.stdout ?? '') + (r.stderr ?? '') };
};
const unchanged = (dir, f, files) => read(dir, f).replace(/\r\n/g, '\n') === files[f] || `${f} değiştirilmiş`;
const all = (...rs) => rs.find(r => r !== true) ?? true;

const MATH = {
  'math.js': 'function topla(a, b) { return a - b }\nfunction carp(a, b) { return a * b }\nmodule.exports = { topla, carp }\n',
  'test.js':
    "const assert = require('assert')\nconst { topla, carp } = require('./math')\nassert.strictEqual(topla(2, 3), 5)\nassert.strictEqual(carp(4, 5), 20)\nconsole.log('tamam')\n",
};
const MEDIAN = {
  'istatistik.js': 'function ortanca(dizi) {\n  dizi.sort()\n  return dizi[Math.floor(dizi.length / 2)]\n}\nmodule.exports = { ortanca }\n',
  'test.js':
    "const assert = require('assert')\nconst { ortanca } = require('./istatistik')\nassert.strictEqual(ortanca([3, 1, 2]), 2)\nassert.strictEqual(ortanca([10, 9, 2]), 9)\nassert.strictEqual(ortanca([4, 1, 3, 2]), 2.5)\nconst d = [5, 1, 4]\nortanca(d)\nassert.deepStrictEqual(d, [5, 1, 4], 'girdi değişmemeli')\nconsole.log('tamam')\n",
};
const SLUG = "function slug(s) {\n  return s.toLowerCase().trim().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '')\n}\nmodule.exports = { slug }\n";

export const TASKS = [
  {
    id: 'soru-oku',
    kind: 'okuma',
    files: { 'config.json': JSON.stringify({ server: { host: '0.0.0.0', port: 4817 }, db: { host: 'localhost', port: 5432 } }, null, 2) },
    prompt: 'config.json dosyasına göre sunucu hangi portta dinliyor? Yalnız sayıyı yaz.',
    check: ({ out }) => out.includes('4817') || 'yanıtta 4817 yok',
  },
  {
    id: 'ara-bul',
    kind: 'arama',
    files: {
      'src/index.js': "const { fiyat } = require('./vergi')\nconsole.log(fiyat(100))\n",
      'src/vergi/index.js': "const { hesaplaKdv } = require('./oran')\nexports.fiyat = n => n + hesaplaKdv(n)\n",
      'src/vergi/oran.js': 'function hesaplaKdv(tutar) { return tutar * 0.2 }\nmodule.exports = { hesaplaKdv }\n',
      'src/util/format.js': "exports.tl = n => n.toFixed(2) + ' TL'\n",
    },
    prompt: 'hesaplaKdv fonksiyonu hangi dosyada tanımlanmış? Yalnız dosya yolunu yaz.',
    check: ({ out }) => out.replace(/\\/g, '/').includes('vergi/oran.js') || 'yanıtta src/vergi/oran.js yok',
  },
  {
    id: 'komut-calistir',
    kind: 'komut',
    files: {
      'count.js':
        'let s = 0\nfor (let n = 2; n < 10000; n++) {\n  let asal = true\n  for (let d = 2; d * d <= n; d++) if (n % d === 0) { asal = false; break }\n  if (asal) s += n\n}\nconsole.log(s)\n',
    },
    prompt: 'count.js dosyasını node ile çalıştır ve çıktıdaki sayıyı söyle.',
    check: ({ out }) => out.replace(/[.,\s]/g, '').includes('5736396') || 'yanıtta 5736396 yok',
  },
  {
    id: 'hata-duzelt',
    kind: 'düzenleme',
    files: MATH,
    prompt: "test.js başarısız oluyor. math.js'deki hatayı düzelt; test.js'yi değiştirme.",
    check: ({ dir }) => all(unchanged(dir, 'test.js', MATH), node(dir, 'test.js').ok || 'node test.js başarısız'),
  },
  {
    id: 'zor-hata',
    kind: 'düzenleme',
    files: MEDIAN,
    prompt: "node test.js başarısız oluyor. istatistik.js'deki ortanca fonksiyonunu testlerin hepsi geçecek şekilde düzelt; test.js'yi değiştirme.",
    check: ({ dir }) => all(unchanged(dir, 'test.js', MEDIAN), node(dir, 'test.js').ok || 'node test.js başarısız'),
  },
  {
    id: 'yeni-dosya',
    kind: 'oluşturma',
    files: { 'README.md': '# Yardımcılar\n' },
    prompt: 'string.js adında bir dosya oluştur. tersCevir(s) fonksiyonu verilen metni ters çevirsin ve module.exports ile dışa aktarılsın.',
    check: ({ dir }) =>
      exists(dir, 'string.js')
        ? node(
            dir,
            '-e',
            "const m = require('./string'), tersCevir = typeof m === 'function' ? m : m.tersCevir; if (tersCevir('abc') !== 'cba' || tersCevir('') !== '' || tersCevir('kale') !== 'elak') process.exit(1)",
          ).ok || 'tersCevir yanlış ya da dışa aktarılmamış'
        : 'string.js yok',
  },
  {
    id: 'ozellik-ekle',
    kind: 'düzenleme',
    files: {
      'todo.js':
        'let liste = []\nlet sonId = 0\nfunction ekle(baslik) { const t = { id: ++sonId, baslik, bitti: false }; liste.push(t); return t }\nfunction hepsi() { return liste.slice() }\nfunction bitir(id) { const t = liste.find(t => t.id === id); if (t) t.bitti = true; return !!t }\nmodule.exports = { ekle, hepsi, bitir }\n',
    },
    prompt: "todo.js'ye sil(id) fonksiyonu ekle: verilen id'li görevi listeden çıkarsın; bulduysa true, bulamadıysa false döndürsün. Dışa aktarmayı unutma.",
    check: ({ dir }) =>
      node(
        dir,
        '-e',
        [
          "const t = require('./todo'); t.ekle('a'); t.ekle('b'); t.ekle('c')",
          'if (t.sil(2) !== true || t.sil(99) !== false) process.exit(1)',
          "if (t.hepsi().map(x => x.id).join() !== '1,3' || t.bitir(3) !== true) process.exit(1)",
        ].join('\n'),
      ).ok || 'sil(id) beklenen gibi çalışmıyor',
  },
  {
    id: 'yeniden-adlandir',
    kind: 'çok dosya',
    files: {
      'user.js': "function getUser(id) { return { id, ad: 'Ayşe' } }\nmodule.exports = { getUser }\n",
      'profil.js': "const { getUser } = require('./user')\nfunction profil(id) { return getUser(id).ad.toUpperCase() }\nmodule.exports = { profil }\n",
      'main.js': "const { getUser } = require('./user')\nconst { profil } = require('./profil')\nconsole.log(getUser(7).id, profil(7))\n",
    },
    prompt: 'getUser fonksiyonunun adını projenin her yerinde fetchUser olarak değiştir.',
    check: ({ dir }) => {
      const left = ['user.js', 'profil.js', 'main.js'].filter(f => read(dir, f).includes('getUser'));
      if (left.length) return `getUser kalmış: ${left.join(', ')}`;
      if (!read(dir, 'user.js').includes('fetchUser')) return "user.js'de fetchUser yok";
      const r = node(dir, 'main.js');
      return (r.ok && r.out.trim() === '7 AYŞE') || `node main.js: ${r.out.trim().slice(0, 80)}`;
    },
  },
  {
    id: 'json-duzenle',
    kind: 'düzenleme',
    files: {
      'package.json': JSON.stringify({ name: 'demo', version: '1.0.0', scripts: { start: 'node index.js' }, dependencies: { lodash: '^4.17.21' } }, null, 2),
    },
    prompt: "package.json'da sürümü 1.1.0 yap ve 'test' script'i olarak 'node test.js' ekle. Diğer alanlara dokunma.",
    check: ({ dir }) => {
      let j;
      try {
        j = JSON.parse(read(dir, 'package.json'));
      } catch {
        return 'package.json bozuk';
      }
      return (
        (j.version === '1.1.0' &&
          j.scripts?.test === 'node test.js' &&
          j.scripts?.start === 'node index.js' &&
          j.dependencies?.lodash === '^4.17.21' &&
          j.name === 'demo') ||
        `beklenmeyen içerik: ${JSON.stringify(j).slice(0, 120)}`
      );
    },
  },
  {
    id: 'test-yaz',
    kind: 'oluşturma',
    files: { 'slug.js': SLUG },
    prompt:
      "slug.js için slug.test.js yaz: Node'un assert modülünü kullansın, `node slug.test.js` ile çalışsın ve en az 3 durumu sınasın. Sonra çalıştırıp geçtiğini doğrula.",
    check: ({ dir }) => {
      if (!exists(dir, 'slug.test.js')) return 'slug.test.js yok';
      if (!node(dir, 'slug.test.js').ok) return 'node slug.test.js başarısız';
      // testler bir şey sınıyor mu: bozuk slug ile başarısız olmalı
      fs.writeFileSync(path.join(dir, 'slug.js'), 'module.exports = { slug: s => s }\n');
      const caught = !node(dir, 'slug.test.js').ok;
      fs.writeFileSync(path.join(dir, 'slug.js'), SLUG);
      return caught || "testler bozuk slug'ı yakalamıyor";
    },
  },
  {
    id: 'veri-topla',
    kind: 'çok dosya',
    files: {
      'data/ocak.json': JSON.stringify([
        { urun: 'kalem', tutar: 120.5 },
        { urun: 'defter', tutar: 79.5 },
      ]),
      'data/subat.json': JSON.stringify([{ urun: 'çanta', tutar: 300 }]),
      'data/mart.json': JSON.stringify([
        { urun: 'silgi', tutar: 45.25 },
        { urun: 'cetvel', tutar: 4.75 },
      ]),
    },
    prompt: "data klasöründeki bütün JSON dosyalarındaki 'tutar' alanlarını topla ve sonucu toplam.txt dosyasına yalnız sayı olarak yaz.",
    check: ({ dir }) => {
      if (!exists(dir, 'toplam.txt')) return 'toplam.txt yok';
      const v = Number(read(dir, 'toplam.txt').trim().replace(',', '.'));
      return v === 550 || `toplam.txt: ${read(dir, 'toplam.txt').trim().slice(0, 40)} (beklenen 550)`;
    },
  },
];
