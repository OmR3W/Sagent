// Canlı HTML önizleme adresi: sagent-preview://local/<yüzde kodlu mutlak yol>. Göreli import/fetch tarayıcıda URL olarak çözülür.
import path from 'node:path';

export const PREVIEW_SCHEME = 'sagent-preview';

export function previewUrl(abs: string): string {
  const segs = path
    .resolve(abs)
    .split(path.sep)
    .filter((s, i) => s || i === 0);
  const p = segs.map(s => encodeURIComponent(s).replace(/%3A/gi, ':')).join('/');
  return `${PREVIEW_SCHEME}://local/${p.replace(/^\//, '')}`;
}

/** Önizleme adresindeki dosya yolu; başka şema ya da geçersizse null. */
export function previewPath(url: string): string | null {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return null;
  }
  if (u.protocol !== `${PREVIEW_SCHEME}:`) return null;
  let p: string;
  try {
    p = decodeURIComponent(u.pathname);
  } catch {
    return null;
  }
  if (process.platform === 'win32') p = p.replace(/^\//, '');
  else if (!p.startsWith('/')) p = `/${p}`;
  p = path.normalize(p);
  return path.isAbsolute(p) && p !== path.parse(p).root ? p : null;
}
