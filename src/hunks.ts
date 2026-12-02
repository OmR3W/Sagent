// git diff çıktısını dosya ve parçalara (hunk) böler; tek parça yaması git apply'a verilir (Değişiklikler paneli).
// Bağımlılıksız: electron/git.check.ts düz node ile de çalıştırır.

export interface Hunk {
  header: string;
  /** Önekli satırlar (' ', '+', '-', '\'); CRLF dosyada \r satırın içinde kalır. */
  lines: string[];
  oldStart: number;
  newStart: number;
}
export interface FileDiff {
  path: string;
  /** "diff --git" satırından ilk @@'a kadar; tek parça yaması bunun üstüne kurulur. */
  head: string;
  hunks: Hunk[];
  binary: boolean;
}

export function parseDiff(out: string): FileDiff[] {
  return out
    .split(/^(?=diff --git )/m)
    .filter(p => p.startsWith('diff --git '))
    .map(part => {
      const lines = part.split('\n');
      if (lines[lines.length - 1] === '') lines.pop();
      const first = lines.findIndex(l => l.startsWith('@@'));
      const headLines = first < 0 ? lines : lines.slice(0, first);
      const path = /^\+\+\+ b\/(.+?)\t?$/m.exec(headLines.join('\n'))?.[1] ?? /^diff --git a\/(.+) b\/\1$/.exec(lines[0])?.[1] ?? lines[0].slice(11);
      const hunks: Hunk[] = [];
      for (const l of first < 0 ? [] : lines.slice(first)) {
        const m = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(l);
        if (m) hunks.push({ header: l, lines: [], oldStart: +m[1], newStart: +m[2] });
        else hunks[hunks.length - 1]?.lines.push(l);
      }
      return { path, head: headLines.join('\n') + '\n', hunks, binary: headLines.some(l => l.startsWith('Binary files')) };
    });
}

/** Yalnız bu parçayı içeren yama: git apply --cached (kabul) ya da git apply -R (geri al). */
export const hunkPatch = (f: FileDiff, h: Hunk) => `${f.head}${h.header}\n${h.lines.join('\n')}\n`;

/** Satırın dosyadaki numarası: eklenen/aynı satırda yeni, silinende eski dosyadaki. */
export function lineNumbers(h: Hunk): number[] {
  let o = h.oldStart,
    n = h.newStart;
  return h.lines.map(l => (l[0] === '-' ? o++ : l[0] === '+' ? n++ : l[0] === '\\' ? 0 : (o++, n++)));
}

/** Eklenen / silinen satır sayısı. */
export const countLines = (hs: Hunk[]) =>
  hs.reduce(
    (a, h) => {
      for (const l of h.lines)
        if (l[0] === '+') a.add++;
        else if (l[0] === '-') a.del++;
      return a;
    },
    { add: 0, del: 0 },
  );

/** `git blame --porcelain -L n,n` çıktısından satır özeti; commit edilmemiş satırda null. */
export function blameLine(out: string): { author: string; time: number; summary: string } | null {
  if (!out || /^0{40} /.test(out)) return null;
  const f = (k: string) => out.match(new RegExp(`^${k} (.*)$`, 'm'))?.[1].trim() ?? '';
  return { author: f('author'), time: Number(f('author-time')) * 1000, summary: f('summary') };
}
