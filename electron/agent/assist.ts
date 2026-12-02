// Editör yardımları: Tab tamamlama (FIM) ve Ctrl+K satır içi düzenleme için prompt/çıktı işleme.

/** Ham /v1/completions için FIM şablonu; model adından tahmin edilir, bilinmeyenler Qwen biçimini alır. */
export function fimPrompt(model: string, prefix: string, suffix: string): string {
  if (/deepseek/i.test(model)) return `<｜fim▁begin｜>${prefix}<｜fim▁hole｜>${suffix}<｜fim▁end｜>`;
  if (/codellama/i.test(model)) return `<PRE> ${prefix} <SUF>${suffix} <MID>`;
  if (/starcoder|stable-?code|granite/i.test(model)) return `<fim_prefix>${prefix}<fim_suffix>${suffix}<fim_middle>`;
  if (/codestral/i.test(model)) return `[SUFFIX]${suffix}[PREFIX]${prefix}`;
  return `<|fim_prefix|>${prefix}<|fim_suffix|>${suffix}<|fim_middle|>`;
}

export const FIM_STOP = ['<|endoftext|>', '<|fim_pad|>', '<|file_sep|>', '<|im_end|>', '<|fim_prefix|>', '<EOT>', '<｜end▁of▁sentence｜>', '\n\n\n'];

const indentOf = (l: string) => /^[ \t]*/.exec(l)![0].length;
/** İmleç boş satırdaysa ya da blok açan bir şeyden (`{ ( [ :` `=>`) sonraysa çok satırlı öneri istenir. */
export const fimMultiline = (prefix: string) => /^[ \t]*$|(?:[{([:]|=>)[ \t]*$/.test(prefix.slice(prefix.lastIndexOf('\n') + 1));

/** Satır ortasında tek satıra, blokta bloğun sonuna keser; model imlecin sonrasındaki satırı tekrar yazdıysa oradan keser; sondaki boşlukları atar. */
export function cleanCompletion(text: string, suffix: string, prefix = ''): string {
  let out = text;
  // imleçten önce boşluk varsa modelin başa koyduğu boşluk çift olur ("return ␣␣a")
  if (/[ \t]$/.test(prefix)) out = out.replace(/^[ \t]+/, '');
  for (const s of FIM_STOP) {
    const i = out.indexOf(s);
    if (i >= 0) out = out.slice(0, i);
  }
  const line = prefix.slice(prefix.lastIndexOf('\n') + 1),
    base = indentOf(line);
  const next = suffix
    .split('\n')
    .find(l => l.trim())
    ?.trim();
  if (!fimMultiline(prefix))
    out = out.split('\n')[0]; // satır ortası: yalnız o satır
  else {
    // blok: imlecin girintisinin altına (boş satır) / açılan bloğun dışına (`{` `:` sonrası) çıkınca biter
    const opener = !!line.trim(),
      lines = out.split('\n');
    const end = lines.findIndex((l, k) => k > 0 && l.trim() && (opener ? indentOf(l) <= base : indentOf(l) < base));
    // kapanış dahil; editör onu zaten eklediyse (sonek aynı kapanışla başlıyor) tekrar yazılmaz
    if (end > 0) out = lines.slice(0, end + (opener && /^\s*[}\])]/.test(lines[end]) && lines[end].trim() !== next ? 1 : 0)).join('\n');
  }
  if (next && next.length > 2) {
    const lines = out.split('\n');
    const i = lines.findIndex((l, k) => k > 0 && l.trim() === next);
    if (i > 0) out = lines.slice(0, i).join('\n');
  }
  return out.replace(/\s+$/, '');
}

export const COMPLETE_SYSTEM =
  'You are a code completion engine. The user sends a file with <CURSOR> marking the cursor. Reply with only the text to insert at the cursor: no explanations, no markdown fences, and do not repeat the code around the cursor. Reply with nothing if no completion is needed.';

export const EDIT_SYSTEM = `You are a code editing engine inside an IDE. The user selected some code and gave an instruction.
Reply with ONLY the code that replaces the selection: no explanations, no markdown fences, no line numbers.
Keep the indentation and style of the surrounding code. If the selection is empty, reply with the code to insert there.`;

export interface InlineEditRequest {
  path: string;
  language: string;
  before: string;
  selection: string;
  after: string;
  instruction: string;
}

export const editPrompt = (r: InlineEditRequest) => `File: ${r.path} (${r.language})

Code before the selection:
<before>
${r.before}
</before>

Selection to rewrite:
<selection>
${r.selection}
</selection>

Code after the selection:
<after>
${r.after}
</after>

Instruction: ${r.instruction}`;

export const COMMIT_SYSTEM = `You write git commit messages. Reply with ONLY the commit message: a short subject line (imperative, at most 72 characters),
then optionally a blank line and a few "- " bullet lines for the important changes. No markdown fences, no quotes, no preamble.
Write in the same language and style as the recent commit subjects you are shown.`;

export const commitPrompt = (status: string, diff: string, log: string) => `Recent commit subjects (match their language and style):
${log.trim() || '(none yet)'}

Changed files (git status --short):
${status.trim()}

Diff:
${diff.length > 12_000 ? `${diff.slice(0, 12_000)}\n… (diff truncated)` : diff}`;

/** Modelin sardığı ``` bloğunu ve <selection> etiketini soyar; ilk satırın girintisi korunur. */
export function stripFence(s: string): string {
  let t = s.replace(/^\s*\n/, '').replace(/\s+$/, '');
  const f = /^\s*```[\w+#.-]*\n([\s\S]*?)\n?```$/.exec(t);
  if (f) t = f[1];
  return t.replace(/^<selection>\n?/, '').replace(/\n?<\/selection>$/, '');
}

export const NEXT_EDIT_SYSTEM = `You predict the developer's next edit inside an IDE. You are shown their recent edits as a diff and an excerpt of the current file.
Rewrite ONLY the text between <|region_start|> and <|region_end|>, applying the edit the developer most likely makes next (e.g. finishing a rename, updating call sites, adding the matching change). <|cursor|> marks the cursor.
Reply with the rewritten region only: no markers, no explanations, no markdown fences. If no edit is needed, reply with the region unchanged.`;

export interface NextEditRequest {
  path: string;
  language: string;
  history: string;
  before: string;
  region: string;
  after: string;
}

export const nextEditPrompt = (r: NextEditRequest) => `File: ${r.path} (${r.language})

Recent edits:
${r.history}

Current file excerpt:
${r.before}<|region_start|>
${r.region}
<|region_end|>${r.after}`;

/** Tahmin çıktısından çit, işaret satırları ve imleç işaretini atar. */
export const cleanNextEdit = (s: string) =>
  stripFence(s)
    .replace(/^[^\n]*<\|region_start\|>[^\n]*\n?/, '')
    .replace(/\n?[^\n]*<\|region_end\|>[^\n]*$/, '')
    .replaceAll('<|cursor|>', '');
