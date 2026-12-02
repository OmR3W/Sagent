// Tab önerisi ölçümü: tür başına (fim: satır içi tamamlama, nes: sonraki düzenleme) yanıt süresi, gösterilen ve kabul edilen sayısı.
// Yerel kalır (localStorage); Ayarlar → Editör'de gösterilir.
export type TabKind = 'fim' | 'nes';
export interface TabStat {
  requests: number;
  ms: number;
  shown: number;
  accepted: number;
}
export type TabStats = Record<TabKind, TabStat>;

const KEY = 'sagent.tabStats';
const empty = (): TabStats => ({ fim: { requests: 0, ms: 0, shown: 0, accepted: 0 }, nes: { requests: 0, ms: 0, shown: 0, accepted: 0 } });

export function tabStats(): TabStats {
  try {
    return { ...empty(), ...JSON.parse(localStorage.getItem(KEY) ?? '{}') };
  } catch {
    return empty();
  }
}
export function recordTab(kind: TabKind, s: Partial<TabStat>) {
  const all = tabStats(),
    cur = all[kind];
  for (const k of Object.keys(s) as (keyof TabStat)[]) cur[k] += s[k]!;
  localStorage.setItem(KEY, JSON.stringify(all));
}
export const resetTabStats = () => localStorage.removeItem(KEY);
