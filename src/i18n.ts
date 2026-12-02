// Arayüz dili: kaynak metin Türkçe ve anahtar olarak da kullanılır (t('Kapat')); çevirisi yoksa Türkçe kalır.
// Dil localStorage'da tutulur ve modüller yüklenmeden okunur, böylece modül düzeyindeki sabitler de çevrilir; değişince pencere yenilenir.
import en from './i18n.en.ts';

export type Lang = 'tr' | 'en';
const saved = typeof localStorage === 'undefined' ? null : localStorage.getItem('sagent.lang');
const system = typeof navigator === 'undefined' || navigator.language.toLowerCase().startsWith('tr') ? 'tr' : 'en';
export const lang: Lang = saved === 'tr' || saved === 'en' ? saved : system;
if (typeof document !== 'undefined') document.documentElement.lang = lang;
// Ana süreç (hata, durum metinleri) arayüzle aynı dili konuşsun.
if (typeof window !== 'undefined') window.sagentAPI?.setLang?.(lang);
export const langSetting = (saved === 'tr' || saved === 'en' ? saved : 'auto') as Lang | 'auto';

export function setLang(l: Lang | 'auto') {
  if (l === 'auto') localStorage.removeItem('sagent.lang');
  else localStorage.setItem('sagent.lang', l);
  location.reload();
}

/** t('{0} dosya', n): {i} yer tutucuları sırayla doldurulur. */
export function t(s: string, ...a: unknown[]): string {
  const m = lang === 'en' ? (en[s] ?? s) : s;
  return a.length ? m.replace(/\{(\d+)\}/g, (k, i) => (+i < a.length ? String(a[+i]) : k)) : m;
}
