// Çalıştır: node electron/preview.check.ts
import path from 'node:path';
import { previewPath, previewUrl } from './preview.ts';

function eq(actual: unknown, expected: unknown, name: string) {
  if (JSON.stringify(actual) !== JSON.stringify(expected)) throw new Error(`${name}: beklenen ${JSON.stringify(expected)}, gelen ${JSON.stringify(actual)}`);
}

const win = process.platform === 'win32';
const root = win ? 'C:\\Proje Klasörü\\çğüş' : '/home/u/Proje Klasörü/çğüş';
const file = path.join(root, 'sim #1', 'index.html');

const url = previewUrl(file);
eq(url.startsWith('sagent-preview://local/'), true, 'şema');
eq(/[ #çğ]/.test(url), false, 'yüzde kodlu');
eq(previewPath(url), file, 'gidiş-dönüş');
eq(previewPath(`${url}?t=1#x`), file, 'sorgu ve çapa yok sayılır');
// Göreli import tarayıcıda URL olarak çözülür; aynı klasöre düşmeli.
eq(previewPath(new URL('./app.js', url).href), path.join(root, 'sim #1', 'app.js'), 'göreli import');
eq(previewPath(new URL('../../x', url).href), path.join(path.dirname(root), 'x'), '.. normalize');
eq(previewPath('https://example.com/a'), null, 'başka şema');
eq(previewPath('sagent-preview://local/'), null, 'boş yol');

console.log('preview.check: tamam');
