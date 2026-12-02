import { useEffect, useState } from 'react';
import type { LspDiag } from '../lsp';

/** küçük harfli yol → dosyanın dil sunucusu tanıları. */
export type Problems = Map<string, { path: string; diags: LspDiag[] }>;

/** Tüm tanılar: açık sekmeler ve ajanın düzenlediği dosyalar. İpuçları (önem 4, ör. "kullanılmıyor") listelenmez. */
export function useProblems(root: string | null): Problems {
  const [problems, setProblems] = useState<Problems>(new Map());
  useEffect(() => setProblems(new Map()), [root]);
  useEffect(
    () =>
      window.sagentAPI.on('lsp-diagnostics', (file: string, all: LspDiag[]) =>
        setProblems(prev => {
          const key = file.toLowerCase();
          const diags = all.filter(d => (d.severity ?? 1) < 4);
          if (!diags.length && !prev.has(key)) return prev;
          const next = new Map(prev);
          if (diags.length) next.set(key, { path: file.replace(/^[a-z]:/, c => c.toUpperCase()), diags });
          else next.delete(key);
          return next;
        }),
      ),
    [],
  );
  return problems;
}

export function countProblems(p: Problems) {
  let errors = 0,
    warnings = 0;
  for (const { diags } of p.values())
    for (const d of diags)
      if ((d.severity ?? 1) === 1) errors++;
      else warnings++;
  return { errors, warnings };
}
