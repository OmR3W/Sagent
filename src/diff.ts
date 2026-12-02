/** a[a0..a1) satırları b[b0..b1) ile değişti (0 tabanlı, sonu hariç). */
export interface LineHunk {
  a0: number;
  a1: number;
  b0: number;
  b1: number;
}

/** Satır farkı: ortak baş ve son kırpılır, kalan orta kısım LCS ile hizalanır. */
export function diffLines(a: string[], b: string[], cap = 4_000_000): LineHunk[] {
  let s = 0;
  while (s < a.length && s < b.length && a[s] === b[s]) s++;
  let e = 0;
  while (e < a.length - s && e < b.length - s && a[a.length - 1 - e] === b[b.length - 1 - e]) e++;
  const n = a.length - s - e,
    m = b.length - s - e;
  if (!n && !m) return [];
  if (!n || !m || n * m > cap) return [{ a0: s, a1: s + n, b0: s, b1: s + m }]; // ponytail: çok büyük farkta tek parça; Myers gerekirse

  const w = m + 1,
    lcs = new Uint32Array((n + 1) * w);
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      lcs[i * w + j] = a[s + i] === b[s + j] ? lcs[(i + 1) * w + j + 1] + 1 : Math.max(lcs[(i + 1) * w + j], lcs[i * w + j + 1]);
    }
  }
  const out: LineHunk[] = [];
  let i = 0,
    j = 0,
    cur: LineHunk | null = null;
  while (i < n || j < m) {
    if (i < n && j < m && a[s + i] === b[s + j]) {
      if (cur) out.push(cur);
      cur = null;
      i++;
      j++;
      continue;
    }
    cur ??= { a0: s + i, a1: s + i, b0: s + j, b1: s + j };
    if (j < m && (i === n || lcs[i * w + j + 1] >= lcs[(i + 1) * w + j])) cur.b1 = s + ++j;
    else cur.a1 = s + ++i;
  }
  if (cur) out.push(cur);
  return out;
}

/** old → next arasındaki tek parça değişiklik (ortak baş/son kırpılır); fark yoksa null. */
export function minimalEdit(old: string, next: string): { start: number; end: number; text: string } | null {
  if (old === next) return null;
  let s = 0;
  while (s < old.length && s < next.length && old[s] === next[s]) s++;
  let e = 0;
  while (e < old.length - s && e < next.length - s && old[old.length - 1 - e] === next[next.length - 1 - e]) e++;
  return { start: s, end: old.length - e, text: next.slice(s, next.length - e) };
}

/** Bağlamsız kısa fark metni: son düzenlemeleri modele göstermek için. */
export const hunkText = (a: string[], b: string[]) =>
  diffLines(a, b)
    .map(h => [`@@ line ${h.b0 + 1}`, ...a.slice(h.a0, h.a1).map(l => `-${l}`), ...b.slice(h.b0, h.b1).map(l => `+${l}`)].join('\n'))
    .join('\n');
