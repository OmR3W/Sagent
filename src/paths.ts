// Renderer'da node:path yok; proje kökünün ayracını (\ ya da /) koruyan küçük yardımcılar.

export const baseName = (p: string) => p.split(/[\\/]/).pop() ?? p;

export const dirName = (p: string) => p.slice(0, Math.max(0, p.lastIndexOf('\\'), p.lastIndexOf('/')));

export function joinPath(dir: string, rel: string): string {
  const sep = dir.includes('\\') ? '\\' : '/';
  return dir.replace(/[\\/]+$/, '') + sep + rel.split(/[\\/]/).join(sep);
}

export function relPath(root: string | null, abs: string): string {
  const r = root?.replace(/[\\/]+$/, '');
  if (!r || !abs.toLowerCase().startsWith(r.toLowerCase()) || !/^[\\/]/.test(abs.slice(r.length))) return abs;
  return abs.slice(r.length + 1).replace(/\\/g, '/');
}

export const samePath = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

export const isAbs = (p: string) => /^([a-zA-Z]:)?[\\/]/.test(p);

/** Karşılaştırma anahtarı: küçük harf, / ayraç (git "C:/x", Node "C:\x" verir). */
export const pathKey = (p: string) => p.toLowerCase().replace(/\\/g, '/');

/** "App.tsx" ya da seçim varsa "App.tsx:12-18". */
export const ideLabel = (c: { path: string; startLine?: number; endLine?: number }) =>
  baseName(c.path) + (c.startLine ? `:${c.startLine}${c.endLine !== c.startLine ? `-${c.endLine}` : ''}` : '');

/** Hızlı açma / @ menüsü: dosya adında geçenler önce, sonra yolda geçenler, sonra adında harf sırasıyla geçenler. */
export function rankFiles(files: string[], query: string, limit = 50): string[] {
  const q = query.toLowerCase().replace(/\\/g, '/');
  if (!q) return files.slice(0, limit);
  const scored: [number, string][] = [];
  for (const f of files) {
    const l = f.toLowerCase();
    let score = baseName(l).includes(q) ? 0 : l.includes(q) ? 1 : -1;
    if (score < 0) {
      let i = 0;
      for (const ch of baseName(l)) if (ch === q[i]) i++;
      if (i < q.length) continue;
      score = 2;
    }
    scored.push([score * 1000 + Math.min(l.length, 999), f]);
  }
  return scored
    .sort((a, b) => a[0] - b[0])
    .slice(0, limit)
    .map(s => s[1]);
}
