// Saf metin yardımcıları; editör ve ana süreç (proje araması) ortak kullanır.

export interface LspPos {
  line: number;
  character: number;
}
export interface LspRange {
  start: LspPos;
  end: LspPos;
}
export interface LspTextEdit {
  range: LspRange;
  newText: string;
}

/** LSP metin düzenlemelerini uygular (konumlar özgün metne göre; aynı yere eklemeler verilen sırada). */
export function applyTextEdits(text: string, edits: LspTextEdit[]): string {
  const starts = [0];
  for (let i = 0; i < text.length; i++) if (text[i] === '\n') starts.push(i + 1);
  const offset = (p: LspPos) => {
    if (p.line >= starts.length) return text.length;
    let end = p.line + 1 < starts.length ? starts[p.line + 1] - 1 : text.length;
    if (end > starts[p.line] && text[end - 1] === '\r') end--;
    return Math.min(starts[p.line] + p.character, end);
  };
  return edits
    .map((e, i) => ({ s: offset(e.range.start), e: offset(e.range.end), t: e.newText, i }))
    .sort((a, b) => b.s - a.s || b.i - a.i)
    .reduce((acc, x) => acc.slice(0, x.s) + x.t + acc.slice(x.e), text);
}

export interface SearchQuery {
  pattern: string;
  regex?: boolean;
  caseSensitive?: boolean;
  word?: boolean;
  /** Virgülle ayrılmış glob'lar: "*.ts, src" */
  include?: string;
  exclude?: string;
}

/** Arama kutusu → global RegExp; geçersiz regex'te hata metni. */
export function searchRegex(q: SearchQuery): RegExp | string {
  const src = q.regex ? q.pattern : q.pattern.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  try {
    // Kelime sınırı Türkçe harfleri de tanısın diye \b yerine Unicode harf/rakam kontrolü.
    return q.word
      ? new RegExp(`(?<![\\p{L}\\p{N}_])(?:${src})(?![\\p{L}\\p{N}_])`, `gmu${q.caseSensitive ? '' : 'i'}`)
      : new RegExp(src, `gm${q.caseSensitive ? '' : 'i'}`);
  } catch (e) {
    return (e as Error).message;
  }
}

/** Harf ve aksan duyarsız arama için katlar (İ/I/ı → i, Ş → s); uzunluk korunur, konumlar özgün metne denk gelir. */
export const fold = (s: string) =>
  s.replace(/[\u0080-￿]|[A-Z]/g, c => {
    const f = c.toLocaleLowerCase('tr').normalize('NFD')[0].replace('ı', 'i');
    return f.length === c.length ? f : c;
  });

export interface ChatHit {
  index: number;
  before: string;
  match: string;
  after: string;
}

/** Sohbette görünen metinde (kullanıcı, asistan, özet) arama: mesaj başına ilk eşleşme; count = eşleşen mesaj sayısı. */
export function searchChat(messages: { role: string; content?: string }[], query: string, limit: number): { hits: ChatHit[]; count: number } {
  const q = fold(query.trim()),
    hits: ChatHit[] = [];
  let count = 0;
  if (!q) return { hits, count };
  const flat = (s: string) => s.replace(/\s+/g, ' ');
  messages.forEach((m, index) => {
    const text = m.role === 'tool' ? '' : (m.content ?? '');
    const at = fold(text).indexOf(q);
    if (at < 0) return;
    if (++count > limit) return;
    const from = Math.max(0, at - 40),
      to = at + q.length;
    hits.push({
      index,
      before: (from ? '…' : '') + flat(text.slice(from, at)).trimStart(),
      match: text.slice(at, to),
      after: flat(text.slice(to, to + 80)) + (to + 80 < text.length ? '…' : ''),
    });
  });
  return { hits, count };
}

/** Değiştir kutusu: arama gibi satır satır (eşleşme satır sonunu aşmaz); regex kapalıyken "$" düz karakterdir. */
export const replaceText = (text: string, re: RegExp, replacement: string, regex?: boolean) =>
  text
    .split(/(\r?\n)/)
    .map((s, i) => (i % 2 ? s : s.replace(re, regex ? replacement : replacement.replace(/\$/g, '$$$$'))))
    .join('');

export interface GitFile {
  x: string;
  y: string;
  path: string;
  from?: string;
}
export interface GitStatus {
  branch: string;
  upstream?: string;
  ahead: number;
  behind: number;
  unborn: boolean;
  files: GitFile[];
}

/** `git status --porcelain=v1 -z --branch` çıktısı. Yollar depo köküne göredir; taşımada eski yol ayrı NUL alanında gelir. */
export function parseGitStatus(out: string): GitStatus {
  const s: GitStatus = { branch: '', ahead: 0, behind: 0, unborn: false, files: [] };
  const parts = out.split('\0');
  for (let i = 0; i < parts.length; i++) {
    const e = parts[i];
    if (e.startsWith('## ')) {
      const m = /^## (No commits yet on |Initial commit on )?(.+?)(?:\.\.\.(\S+))?(?: \[(.+)\])?$/.exec(e)!;
      Object.assign(s, {
        unborn: !!m[1],
        branch: m[2],
        upstream: m[3],
        ahead: Number(/ahead (\d+)/.exec(m[4] ?? '')?.[1] ?? 0),
        behind: Number(/behind (\d+)/.exec(m[4] ?? '')?.[1] ?? 0),
      });
    } else if (e.length > 3) {
      const f: GitFile = { x: e[0], y: e[1], path: e.slice(3) };
      if ('RC'.includes(f.x) || 'RC'.includes(f.y)) f.from = parts[++i];
      s.files.push(f);
    }
  }
  return s;
}
