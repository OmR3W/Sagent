// Repo haritası: kaynak dosyalar ve tanımlarının imza satırları; başka dosyalarda en çok anılanlar önce, bütçeye sığdığı kadar.
// Sohbet başında bir kez kurulur (prompt önbelleği bozulmaz); küçük modeller projeyi daha az aramayla tanır.
// ponytail: tanımlar regex ile bulunur (dil sunucusu gerekmez, her dilde anında); çok satırlı imzalar ve iç içe
// tanımlar kaçabilir, sıralama ad eşleşmesiyle (aynı adlı başka şeyler de sayılır). Gerekirse LSP documentSymbol + referans grafiği.
import fs from 'node:fs/promises';
import path from 'node:path';
import { decode, listProjectFiles } from './tools.ts';

/** local: başka dosyadan kullanılamaz (TS/JS'te dışa aktarılmamış üst düzey ya da private, Python'da _ad); sıralamada puan almaz. */
export interface Def {
  name: string;
  line: number;
  text: string;
  local: boolean;
}

const ID = '[A-Za-z_$][\\w$]*';
const MOD = (words: string) => `(?:(?:${words})\\s+)*`;
const KEYWORDS = new Set([
  'if',
  'for',
  'while',
  'switch',
  'catch',
  'return',
  'function',
  'constructor',
  'else',
  'do',
  'try',
  'with',
  'new',
  'await',
  'typeof',
  'super',
  'this',
]);

const TS = [
  new RegExp(`^\\s*${MOD('export|default|declare|async')}function\\s*\\*?\\s*(${ID})`),
  new RegExp(`^\\s*${MOD('export|default|declare|abstract')}class\\s+(${ID})`),
  new RegExp(`^\\s*${MOD('export|declare|const')}(?:interface|type|enum|namespace)\\s+(${ID})`),
  new RegExp(`^${MOD('export')}(?:const|let|var)\\s+(${ID})\\s*(?::[^=]*)?=\\s*(?:async\\s+)?(?:\\([^)]*\\)|${ID})\\s*(?::[^=]*)?=>`),
  new RegExp(`^export\\s+(?:const|let|var)\\s+(${ID})`),
  new RegExp(
    `^(?: {2}| {4}|\\t)${MOD('public|private|protected|static|readonly|async|override|abstract|get|set')}(#?${ID})\\s*(?:<[^>]*>)?\\(.*\\)\\s*(?::.*)?\\{\\s*$`,
  ),
];
const PY = [/^(?: {4})?(?:async\s+)?def\s+(\w+)/, /^(?: {4})?class\s+(\w+)/];
const GO = [/^func\s+(?:\([^)]*\)\s*)?(\w+)/, /^type\s+(\w+)/];
const RS = [
  /^\s*(?:pub(?:\([^)]*\))?\s+)?(?:const\s+)?(?:async\s+)?(?:unsafe\s+)?(?:fn|struct|enum|trait|type|mod|union)\s+(\w+)/,
  /^impl(?:<[^>]*>)?\s+(?:[\w:<>, ]+\s+for\s+)?(\w+)/,
  /^macro_rules!\s+(\w+)/,
];
const JVM_MOD =
  'public|private|protected|internal|static|final|abstract|sealed|partial|open|data|override|async|virtual|synchronized|suspend|inline|readonly|unsafe|extern|new';
const JVM = [
  new RegExp(`^\\s*${MOD(JVM_MOD)}(?:class|interface|enum|record|struct|object|trait|protocol|extension)\\s+(\\w+)`),
  new RegExp(`^\\s+${MOD(JVM_MOD)}(?:fun|func|def)\\s+(?:<[^>]*>\\s*)?(?:[\\w.]+\\.)?(\\w+)\\s*[(<]`),
  new RegExp(`^\\s+(?:(?:${JVM_MOD})\\s+)+[\\w<>\\[\\],.? ]+?\\s+(\\w+)\\s*\\(`),
  /^(?:fun|func)\s+(?:<[^>]*>\s*)?(?:[\w.]+\.)?(\w+)\s*[(<]/,
];
const C = [
  /^\s*(?:typedef\s+)?(?:struct|class|enum(?:\s+class)?|union|namespace)\s+(\w+)(?![^;{]*;)/,
  /^(?![\s#])(?!(?:return|if|for|while|switch|else|do)\b)[\w:*&<>,\s]+?[\s*&]([A-Za-z_]\w*(?:::~?\w+)?)\s*\([^;]*$/,
];
const RB = [/^\s*(?:def|class|module)\s+(?:self\.)?([\w:]+[?!]?)/];
const PHP = [/^\s*(?:(?:public|private|protected|static|abstract|final|readonly)\s+)*(?:function|class|interface|trait|enum)\s+(\w+)/];
const LUA = [/^\s*(?:local\s+)?function\s+([\w.:]+)/];

const LANGS: Record<string, RegExp[]> = {};
for (const [exts, res] of [
  ['ts tsx mts cts js jsx mjs cjs vue svelte', TS],
  ['py pyi', PY],
  ['go', GO],
  ['rs', RS],
  ['java kt kts cs swift scala dart', JVM],
  ['c h cc cpp cxx hpp hh m mm', C],
  ['rb', RB],
  ['php', PHP],
  ['lua', LUA],
] as const)
  for (const e of exts.split(' ')) LANGS['.' + e] = res as RegExp[];

/** İmza satırı: gövde ve açılan parantez atılır. */
const signature = (l: string) => {
  const s = l
    .replace(/\t/g, '  ')
    .trimEnd()
    .replace(/\s*[{:]$/, '')
    .replace(/(=>)\s.*$/, '$1');
  return s.length > 100 ? s.slice(0, 97) + '...' : s;
};

/** Dosyadaki tanımlar (satır numarası 1'den). */
export function definitions(file: string, text: string): Def[] {
  const res = LANGS[path.extname(file).toLowerCase()];
  if (!res) return [];
  const out: Def[] = [];
  text.split(/\r?\n/).forEach((l, i) => {
    if (l.length > 300) return;
    for (const re of res) {
      const name = re.exec(l)?.[1];
      if (!name || KEYWORDS.has(name)) continue;
      const local = res === TS ? /^(?!export\b)\S/.test(l) || /^\s+(?:.*\s)?(?:private\s|#)/.test(l) : res === PY && name.startsWith('_');
      out.push({ name, line: i + 1, text: signature(l), local });
      break;
    }
  });
  return out;
}

const MAX_FILES = 5000,
  MAX_BYTES = 256 * 1024;

/** chars bütçesine sığan harita; kaynak dosya yoksa boş. */
export async function repoMap(root: string, chars: number): Promise<string> {
  const files = (await listProjectFiles(root)).filter(f => LANGS[path.extname(f).toLowerCase()]).slice(0, MAX_FILES);
  const parsed: { file: string; defs: Def[] }[] = [];
  // df: adı içeren dosya sayısı; defFiles: adı tanımlayan dosya sayısı; defs: toplam tanım sayısı (aynı ad puanı paylaşır).
  const df = new Map<string, number>(),
    defFiles = new Map<string, number>(),
    defCount = new Map<string, number>();
  const inc = (m: Map<string, number>, k: string) => m.set(k, (m.get(k) ?? 0) + 1);
  for (let i = 0; i < files.length; i += 64) {
    await Promise.all(
      files.slice(i, i + 64).map(async file => {
        const buf = await fs.readFile(path.join(root, file)).catch(() => null);
        if (!buf || buf.length > MAX_BYTES || buf.subarray(0, 8000).includes(0)) return;
        const text = decode(buf).text;
        const defs = definitions(file, text);
        for (const id of new Set(text.match(/[A-Za-z_$][\w$]*/g))) inc(df, id);
        for (const name of new Set(defs.map(d => d.name))) inc(defFiles, name);
        for (const d of defs) if (!d.local) inc(defCount, d.name);
        parsed.push({ file, defs });
      }),
    );
  }
  // Tanımın puanı: onu anan (tanımlamayan) dosya sayısı, aynı adın tanımları arasında paylaşılır.
  const score = (d: Def) =>
    d.local || d.name.length < 3 ? 0 : Math.max(0, (df.get(d.name.split(/[.:]/).at(-1)!) ?? 0) - (defFiles.get(d.name) ?? 1)) / (defCount.get(d.name) ?? 1);
  const ranked = parsed
    .map(p => {
      const defs = p.defs.map(d => ({ ...d, score: score(d) }));
      return { file: p.file, defs, total: defs.reduce((s, d) => s + d.score, 0) };
    })
    .filter(p => p.defs.length)
    .sort((a, b) => b.total - a.total || a.file.localeCompare(b.file));
  if (!ranked.length) return '';

  let out =
    '# Repository map\nSource files and the definitions in them (line: signature), most used across the project first. It is a starting point, not the whole code: read a file before editing it.\n';
  let shown = 0;
  for (const p of ranked) {
    const top = new Set([...p.defs].sort((a, b) => b.score - a.score).slice(0, 8));
    const lines = p.defs.filter(d => top.has(d)).map(d => `  ${d.line}: ${d.text}`);
    const block = `\n${p.file}\n${lines.join('\n')}${p.defs.length > top.size ? `\n  … ${p.defs.length - top.size} more` : ''}`;
    if (out.length + block.length > chars - 70) break; // sondaki "… more source files" satırına yer
    out += block;
    shown++;
  }
  if (!shown) return '';
  return shown < ranked.length ? `${out}\n\n(${ranked.length - shown} more source files not shown; use glob/grep.)` : out;
}
