// Eski sürüm (Eylül 2026 öncesi) oturumları: araçlar asistan metnine XML etiketiyle yazılırdı,
// çıktıları "[DOSYA İÇERİĞİ - yol]" başlıklı 'system' mesajlarında gelirdi. Diskteki kayıt değişmez; yalnız gösterim.

const TAGS =
  'read_file|list_dir|read_lines|read_outline|map_project|search|search_ext|search_block|save_file|append_file|replace|replace_block|rename_file|delete_file|restore_file|execute|spawn_command|send_input|delegate_task|web_search|view_window|read_browser|update_memory|rag_search|build_rag|lsp_check|task_done';
const TAG = new RegExp(`[ \\t]*<(${TAGS})\\b[^>\\n]*?(?:/>|>[^<\\n]*</\\1>)[ \\t]*\\n?`, 'g');

/** Asistan metnindeki eski araç etiketleri (çıktıları ayrı satırlarda gösterilir). */
export const stripLegacyTags = (text: string) =>
  text
    .replace(TAG, '')
    .replace(/\n{3,}/g, '\n\n')
    .trim();

const VERBS: Record<string, string> = {
  'DOSYA İÇERİĞİ': 'Read',
  'KLASÖR İÇERİĞİ': 'List',
  'DOSYA ÖZETİ': 'Outline',
  'ARAMA SONUÇLARI': 'Search',
  'PROJE HARİTASI': 'Proje haritası',
  HATA: 'Hata',
  'SİSTEM UYARISI': 'Uyarı',
  SİSTEM: 'Uyarı',
};
const HEAD = new RegExp(`^\\[(${Object.keys(VERBS).join('|')})(?: - ([^\\]\\n]*))?\\](?: - | )?(.*)$`);

export interface LegacySection {
  verb: string;
  arg: string;
  body: string;
  error: boolean;
}

/** 'system' mesajını araç çıktısı bölümlerine ayırır; başlıksız metin "Sistem" bölümü olur. */
export function legacySections(content: string): LegacySection[] {
  const out: LegacySection[] = [];
  let cur: LegacySection | null = null;
  for (const line of content.split('\n')) {
    const h = line.match(HEAD);
    if (h) {
      const error = h[1] === 'HATA',
        notice = error || h[1].startsWith('SİSTEM');
      cur = { verb: VERBS[h[1]], arg: notice ? h[3] : (h[2] ?? ''), body: h[3], error };
      out.push(cur);
    } else if (cur) cur.body += '\n' + line;
    else if (line.trim()) out.push((cur = { verb: 'Sistem', arg: line, body: line, error: false }));
  }
  for (const s of out) s.body = s.body.trim();
  return out;
}
