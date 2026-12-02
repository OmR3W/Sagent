/** Tarayıcı panelinde açılan bağlantı: diskteki dosya, canlı önizleme ya da bu makinedeki sunucu. */
export const PANEL_LINK = /^([a-z]:[\\/]|\/|file:|sagent-preview:|https?:\/\/(localhost|127\.0\.0\.1|\[::1\])([:/]|$))/i;
/** Baştan sona tek bir yerel adres (`file:///…` ya da `http://localhost…` kod olarak yazıldığında). */
export const LOCAL_URL = /^(file:\/\/\/|sagent-preview:\/\/|https?:\/\/(localhost|127\.0\.0\.1)\b)\S*$/i;
const BARE_LOCAL = /(^|\s)((?:file:\/\/\/|sagent-preview:\/\/|https?:\/\/(?:localhost|127\.0\.0\.1)\b)[^\s<>()`]*[^\s<>()`.,;:!?'"])/gim;
/** Metindeki çıplak yerel adresleri (file:///, sagent-preview://, localhost) <…> otomatik bağlantıya çevirir; kod blokları olduğu gibi kalır. */
export const linkBare = (md: string) =>
  md
    .split(/(```[\s\S]*?```)/)
    .map((s, i) => (i % 2 ? s : s.replace(BARE_LOCAL, '$1<$2>')))
    .join('');
