// Merge conflict blokları (<<<<<<< / ||||||| / ======= / >>>>>>>): bul ve çöz. Satır indeksleri 0 tabanlı.
// Bağımlılıksız: electron/git.check.ts düz node ile de çalıştırır.

export interface Conflict {
  /** <<<<<<< satırı */
  start: number;
  /** diff3 biçiminde ||||||| satırı (ortak ata), yoksa -1 */
  base: number;
  /** ======= satırı */
  mid: number;
  /** >>>>>>> satırı */
  end: number;
}
export type Pick = 'ours' | 'theirs' | 'both';

export function parseConflicts(lines: string[]): Conflict[] {
  const out: Conflict[] = [];
  let c: Partial<Conflict> | null = null;
  lines.forEach((l, i) => {
    if (/^<{7}(\s|$)/.test(l)) c = { start: i, base: -1 };
    else if (!c) return;
    else if (/^\|{7}(\s|$)/.test(l) && c.mid === undefined) c.base = i;
    else if (/^={7}$/.test(l.trimEnd()) && c.mid === undefined) c.mid = i;
    else if (/^>{7}(\s|$)/.test(l) && c.mid !== undefined) {
      out.push({ ...c, end: i } as Conflict);
      c = null;
    }
  });
  return out;
}

export const ours = (lines: string[], c: Conflict) => lines.slice(c.start + 1, c.base >= 0 ? c.base : c.mid);
export const theirs = (lines: string[], c: Conflict) => lines.slice(c.mid + 1, c.end);

/** Bloğun yerine geçecek satırlar. */
export const resolution = (lines: string[], c: Conflict, pick: Pick) =>
  pick === 'ours' ? ours(lines, c) : pick === 'theirs' ? theirs(lines, c) : [...ours(lines, c), ...theirs(lines, c)];
