// Ana süreç metinleri: arayüzle aynı sözlük (src/i18n.en.ts), anahtar Türkçe kaynak metin.
// Dil hazır olunca sistem dilinden, pencere açılınca arayüzün seçtiği dilden gelir; o zamana kadar Türkçe.
import en from '../src/i18n.en.ts';

let lang: 'tr' | 'en' = 'tr';
export const setLang = (l: string) => {
  lang = l.toLowerCase().startsWith('tr') ? 'tr' : 'en';
};

/** t('{0} dosya', n): {i} yer tutucuları sırayla doldurulur. */
export function t(s: string, ...a: unknown[]): string {
  const m = lang === 'en' ? (en[s] ?? s) : s;
  return a.length ? m.replace(/\{(\d+)\}/g, (k, i) => (+i < a.length ? String(a[+i]) : k)) : m;
}
