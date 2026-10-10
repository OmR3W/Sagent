import { useSyncExternalStore } from 'react';

/** Görünüm ayarı Electron'un nativeTheme'ini değiştirir; sayfa onu prefers-color-scheme ile görür. */
const QUERY = '(prefers-color-scheme: light)';
const light = matchMedia(QUERY);

// Ayrı nesneden okunur: aynı nesnenin .matches'ı okunursa Chromium değişikliği "görülmüş" sayar ve change olayı hiç gelmez.
export const isLight = () => matchMedia(QUERY).matches;

export function onThemeChange(fn: () => void) {
  light.addEventListener('change', fn);
  return () => light.removeEventListener('change', fn);
}

export const useLight = () => useSyncExternalStore(onThemeChange, isLight);

/** Ctrl ile basılan tuş → yakınlaştırma yönü (0 = sıfırla). */
export const ZOOM_KEYS: Record<string, number> = { '=': 1, '+': 1, '-': -1, '0': 0 };
/** Yarım düzeylik adım (~%10); %58 ile %250 arası. */
export const zoomStep = (z: number, dir: number) => Math.min(5, Math.max(-3, z + dir * 0.5));
export const zoomPercent = (z: number) => Math.round(1.2 ** z * 100);
