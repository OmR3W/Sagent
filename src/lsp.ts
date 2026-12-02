// Editör ↔ dil sunucusu köprüsü. Monaco sağlayıcıları (hover, tanıma git, başvurular, yeniden adlandırma, hızlı düzeltme,
// biçimlendirme, tamamlama, anahat, imza yardımı, satır içi ipuçları, kod merceği) isteği ana sürece iletir; tanılar işaret olarak gelir. Bir dilde ilk LSP tanısı
// gelince o dilin sağlayıcıları kaydolur (TS/JS'de Monaco'nun proje görmeyen kendi özellikleri aynı anda kapanır).
import { monaco } from './monaco';
import { applyTextEdits, type LspRange, type LspTextEdit } from './text';
import { t } from './i18n';

type Model = monaco.editor.ITextModel;
export interface LspDiag {
  range: LspRange;
  severity?: number;
  message: string;
  source?: string;
  code?: string | number;
}

/** Monaco'nun fsPath'i sürücü harfini küçültür; ağaçtaki yollarla eşleşsin. */
export const fsPath = (uri: monaco.Uri | string) => (typeof uri === 'string' ? monaco.Uri.parse(uri) : uri).fsPath.replace(/^[a-z]:/, c => c.toUpperCase());
const toPos = (lineNumber: number, column: number) => ({ line: lineNumber - 1, character: column - 1 });
const toRange = (r: monaco.IRange): LspRange => ({ start: toPos(r.startLineNumber, r.startColumn), end: toPos(r.endLineNumber, r.endColumn) });
const fromRange = (r: LspRange) => new monaco.Range(r.start.line + 1, r.start.character + 1, r.end.line + 1, r.end.character + 1);
const edits = (es: LspTextEdit[] | undefined) => es?.map(e => ({ range: fromRange(e.range), text: e.newText }));
/** LSP önem derecesi (1 hata … 4 ipucu) → Monaco MarkerSeverity. */
const SEVERITY = [8, 8, 4, 2, 1];
/** LSP CompletionItemKind (1…25) → Monaco CompletionItemKind. */
const KIND = [18, 18, 0, 1, 2, 3, 4, 5, 7, 8, 9, 12, 13, 15, 17, 27, 19, 20, 21, 23, 16, 14, 6, 10, 11, 24];
const TRIGGERS = ['.', '"', "'", '/', '@', '<'];

type Json = any;

const md = (c: Json): monaco.IMarkdownString[] =>
  (Array.isArray(c) ? c : [c]).flatMap((x: Json) =>
    typeof x === 'string'
      ? x
        ? [{ value: x }]
        : []
      : x?.language !== undefined
        ? [{ value: `\`\`\`${x.language}\n${x.value}\n\`\`\`` }]
        : x?.value
          ? [{ value: x.value }]
          : [],
  );
const docs = (d: Json) => (typeof d === 'string' ? d : d?.value ? { value: d.value } : undefined);

let roots: () => string[] = () => [];
let open: (path: string, at?: monaco.IRange) => void = () => {};
let onError: (message: string) => void = () => {};
const enabled = new Set<string>();
/** Sunucuya en son gönderilen model sürümü: istek öncesi metin yalnız değiştiyse gider. */
const sent = new WeakMap<Model, number>();
/** Gözat/başvuru penceresi için diskten açılan salt önizleme modelleri (sekme değil, sunucuya eşitlenmez). */
const previews = new Set<string>();
/** İşaretlerin özgün LSP tanıları: hızlı düzeltme isteği bunları geri gönderir. */
const diagsOf = new Map<string, LspDiag[]>();

export const isPreview = (path: string) => previews.has(monaco.Uri.file(path).toString());
export const disposePreviews = () =>
  monaco.editor.getModels().forEach(m => {
    if (previews.has(m.uri.toString())) m.dispose();
  });

function track(m: Model) {
  if (m.uri.scheme !== 'file' || previews.has(m.uri.toString())) return;
  const push = (text: string | null) => {
    if (text !== null) sent.set(m, m.getVersionId());
    window.sagentAPI.lspSync(roots(), fsPath(m.uri), text);
  };
  let t: ReturnType<typeof setTimeout> | undefined;
  push(m.getValue());
  const sub = m.onDidChangeContent(() => {
    clearTimeout(t);
    t = setTimeout(() => push(m.getValue()), 300);
  });
  m.onWillDispose(() => {
    clearTimeout(t);
    sub.dispose();
    push(null);
  });
}

function req(m: Model, method: string, params: Json): Promise<Json> {
  if (m.uri.scheme !== 'file' || previews.has(m.uri.toString())) return Promise.resolve(null);
  const v = m.getVersionId();
  const text = sent.get(m) === v ? null : m.getValue();
  sent.set(m, v);
  return window.sagentAPI.lspRequest(roots(), fsPath(m.uri), method, params, text);
}
const doc = (p?: monaco.IPosition) => ({ textDocument: { uri: '' }, ...(p && { position: toPos(p.lineNumber, p.column) }) });
const call = (file: string, method: string, params: Json): Promise<Json> => window.sagentAPI.lspRequest(roots(), file, method, params, null);

async function preview(path: string) {
  const uri = monaco.Uri.file(path),
    key = uri.toString();
  if (monaco.editor.getModel(uri) && !previews.has(key)) return; // sekmede açık
  const res = await window.sagentAPI.readFile(path);
  if (res.error) return;
  const cur = monaco.editor.getModel(uri);
  if (cur) {
    if (previews.has(key) && cur.getValue() !== res.content) cur.setValue(res.content);
    return;
  }
  previews.add(key);
  monaco.editor.createModel(res.content, undefined, uri).onWillDispose(() => previews.delete(key));
}

async function locations(r: Json): Promise<monaco.languages.Location[]> {
  const list = (Array.isArray(r) ? r : r ? [r] : []).map((l: Json) => ({
    uri: monaco.Uri.file(fsPath(l.targetUri ?? l.uri)),
    range: fromRange(l.targetSelectionRange ?? l.range),
  }));
  await Promise.all([...new Set(list.map(l => fsPath(l.uri)))].map(preview));
  return list;
}

/** WorkspaceEdit: açık sekmelerdeki düzenlemeler modele (Ctrl+Z ile geri alınır, kaydedilmez), diğer dosyalarınki diske.
 * collect: sekme düzenlemeleri uygulanmaz, Monaco'ya döndürülür (yeniden adlandırma tek geri alma adımı olsun). */
async function applyWorkspaceEdit(edit: Json, collect = false): Promise<monaco.languages.IWorkspaceTextEdit[]> {
  const files = new Map<string, LspTextEdit[]>();
  const add = (uri: string, es: LspTextEdit[]) => files.set(fsPath(uri), [...(files.get(fsPath(uri)) ?? []), ...es]);
  for (const [uri, es] of Object.entries(edit?.changes ?? {})) add(uri, es as LspTextEdit[]);
  for (const c of edit?.documentChanges ?? []) if (c.edits) add(c.textDocument.uri, c.edits); // ponytail: dosya oluştur/taşı/sil işlemleri atlanır
  const out: monaco.languages.IWorkspaceTextEdit[] = [];
  for (const [p, es] of files) {
    const m = monaco.editor.getModel(monaco.Uri.file(p));
    if (m && !previews.has(m.uri.toString())) {
      const ops = edits(es)!;
      if (collect) out.push(...ops.map(textEdit => ({ resource: m.uri, textEdit, versionId: undefined })));
      else {
        m.pushStackElement();
        m.pushEditOperations([], ops, () => null);
        m.pushStackElement();
      }
      continue;
    }
    const res = await window.sagentAPI.readFile(p);
    const w = res.error ? res : await window.sagentAPI.writeFile(p, applyTextEdits(res.content, es));
    if (w.error) onError(t('{0} düzenlenemedi: {1}', p, w.error));
  }
  return out;
}

/** Tamamlama öğesinin kaynağı (dosya, LSP öğesi): completionItem/resolve belgeyi ve otomatik importu getirir. */
const origin = new WeakMap<monaco.languages.CompletionItem, [string, Json]>();

function completion(i: Json, file: string, word: monaco.IRange, defaults: Json): monaco.languages.CompletionItem {
  const range = (r: Json) => (r.insert ? { insert: fromRange(r.insert), replace: fromRange(r.replace) } : fromRange(r));
  const te = i.textEdit;
  const item: monaco.languages.CompletionItem = {
    label: i.labelDetails ? { label: i.label, detail: i.labelDetails.detail, description: i.labelDetails.description } : i.label,
    kind: KIND[i.kind] ?? 18,
    tags: i.deprecated || i.tags?.includes(1) ? [1] : undefined,
    detail: i.detail,
    documentation: docs(i.documentation),
    sortText: i.sortText,
    filterText: i.filterText,
    preselect: i.preselect,
    insertText: te?.newText ?? i.insertText ?? i.label,
    insertTextRules: (i.insertTextFormat ?? defaults?.insertTextFormat) === 2 ? monaco.languages.CompletionItemInsertTextRule.InsertAsSnippet : undefined,
    range: te ? range(te.range ?? te) : defaults?.editRange ? range(defaults.editRange) : word,
    commitCharacters: i.commitCharacters ?? defaults?.commitCharacters,
    additionalTextEdits: edits(i.additionalTextEdits),
  };
  origin.set(item, [file, i]);
  return item;
}

/** Çözülmemiş merceğin kaynağı (dosya, LSP CodeLens): codeLens/resolve başlığı ve komutu getirir. */
const lensOf = new WeakMap<monaco.languages.CodeLens, [string, Json]>();

/** VS Code'un istemci komutu showReferences (typescript-language-server): Monaco'nun gözatma penceresi; diğerleri sunucuda çalışır. */
async function lens(file: string, l: Json): Promise<monaco.languages.CodeLens> {
  const c = l.command;
  const out: monaco.languages.CodeLens = {
    range: fromRange(l.range),
    command: !c
      ? undefined
      : c.command === 'editor.action.showReferences'
        ? {
            id: c.command,
            title: c.title,
            arguments: [
              monaco.Uri.file(fsPath(c.arguments[0])),
              { lineNumber: c.arguments[1].line + 1, column: c.arguments[1].character + 1 },
              await locations(c.arguments[2]),
            ],
          }
        : { id: c.command ? 'sagent.lspCommand' : '', title: c.title, arguments: [file, c] },
  };
  if (!c) lensOf.set(out, [file, l]);
  return out;
}

function register(lang: string): monaco.IDisposable[] {
  const L = monaco.languages;
  // exclusive: bu dilde aynı özelliğin diğer sağlayıcıları (Monaco'nun yerleşik TS'i) susar, sonuçlar çift gelmez.
  const sel = { language: lang, exclusive: true };
  return [
    L.registerHoverProvider(sel, {
      async provideHover(m, pos) {
        const r = await req(m, 'textDocument/hover', doc(pos));
        const contents = r?.contents ? md(r.contents) : [];
        return contents.length ? { contents, range: r.range && fromRange(r.range) } : null;
      },
    }),
    L.registerDefinitionProvider(sel, { provideDefinition: async (m, pos) => locations(await req(m, 'textDocument/definition', doc(pos))) }),
    L.registerReferenceProvider(sel, {
      provideReferences: async (m, pos, ctx) =>
        locations(await req(m, 'textDocument/references', { ...doc(pos), context: { includeDeclaration: ctx.includeDeclaration } })),
    }),
    L.registerRenameProvider(sel, {
      async provideRenameEdits(m, pos, newName) {
        const r = await req(m, 'textDocument/rename', { ...doc(pos), newName });
        return r ? { edits: await applyWorkspaceEdit(r, true) } : { edits: [], rejectReason: t('Bu sembol yeniden adlandırılamıyor.') };
      },
    }),
    L.registerCodeActionProvider(sel, {
      async provideCodeActions(m, range, ctx) {
        const known = diagsOf.get(m.uri.toString()) ?? [];
        const diagnostics = ctx.markers.flatMap(k =>
          known.filter(d => d.message === k.message && d.range.start.line === k.startLineNumber - 1 && d.range.start.character === k.startColumn - 1),
        );
        const r: Json[] | null = await req(m, 'textDocument/codeAction', {
          ...doc(),
          range: toRange(range),
          context: { diagnostics, only: ctx.only ? [ctx.only] : undefined, triggerKind: ctx.trigger },
        });
        const file = fsPath(m.uri);
        return {
          actions: (r ?? []).map(a => ({
            title: a.title,
            kind: a.kind,
            isPreferred: a.isPreferred,
            disabled: a.disabled?.reason,
            command: { id: 'sagent.lspAction', title: a.title, arguments: [file, a] },
          })),
          dispose() {},
        };
      },
    }),
    L.registerDocumentFormattingEditProvider(sel, {
      provideDocumentFormattingEdits: async (m, o) =>
        edits(await req(m, 'textDocument/formatting', { ...doc(), options: { tabSize: o.tabSize, insertSpaces: o.insertSpaces } })) ?? [],
    }),
    L.registerCompletionItemProvider(sel, {
      triggerCharacters: TRIGGERS,
      async provideCompletionItems(m, pos, ctx) {
        const r = await req(m, 'textDocument/completion', {
          ...doc(pos),
          context: { triggerKind: ctx.triggerKind + 1, triggerCharacter: ctx.triggerCharacter },
        });
        const w = m.getWordUntilPosition(pos);
        const word = new monaco.Range(pos.lineNumber, w.startColumn, pos.lineNumber, w.endColumn);
        const file = fsPath(m.uri);
        return {
          incomplete: !!r?.isIncomplete,
          suggestions: (Array.isArray(r) ? r : (r?.items ?? [])).map((i: Json) => completion(i, file, word, r?.itemDefaults)),
        };
      },
      async resolveCompletionItem(item) {
        const o = origin.get(item);
        const r = o && (await call(o[0], 'completionItem/resolve', o[1]));
        if (!r) return item;
        return {
          ...item,
          detail: r.detail ?? item.detail,
          documentation: docs(r.documentation) ?? item.documentation,
          additionalTextEdits: edits(r.additionalTextEdits) ?? item.additionalTextEdits,
        };
      },
    }),
    L.registerSignatureHelpProvider(sel, {
      signatureHelpTriggerCharacters: ['(', ',', '<'],
      signatureHelpRetriggerCharacters: [')'],
      async provideSignatureHelp(m, pos, _t, ctx) {
        const r = await req(m, 'textDocument/signatureHelp', {
          ...doc(pos),
          context: { triggerKind: ctx.triggerKind, triggerCharacter: ctx.triggerCharacter, isRetrigger: ctx.isRetrigger },
        });
        if (!r?.signatures?.length) return null;
        const signatures = r.signatures.map((s: Json) => ({
          label: s.label,
          documentation: docs(s.documentation),
          activeParameter: s.activeParameter,
          parameters: (s.parameters ?? []).map((p: Json) => ({ label: p.label, documentation: docs(p.documentation) })),
        }));
        return { value: { signatures, activeSignature: r.activeSignature ?? 0, activeParameter: r.activeParameter ?? 0 }, dispose() {} };
      },
    }),
    L.registerInlayHintsProvider(sel, {
      async provideInlayHints(m, range) {
        const r: Json[] | null = await req(m, 'textDocument/inlayHint', { ...doc(), range: toRange(range) });
        return {
          hints: (r ?? []).map(h => ({
            label:
              typeof h.label === 'string'
                ? h.label
                : h.label.map((p: Json) => ({
                    label: p.value,
                    tooltip: docs(p.tooltip), // location: Ctrl+tık tanıma gider
                    location: p.location && { uri: monaco.Uri.file(fsPath(p.location.uri)), range: fromRange(p.location.range) },
                  })),
            position: { lineNumber: h.position.line + 1, column: h.position.character + 1 },
            kind: h.kind,
            tooltip: docs(h.tooltip),
            paddingLeft: h.paddingLeft,
            paddingRight: h.paddingRight,
          })),
          dispose() {},
        };
      },
    }),
    L.registerCodeLensProvider(sel, {
      async provideCodeLenses(m) {
        const r: Json[] | null = await req(m, 'textDocument/codeLens', doc());
        const file = fsPath(m.uri);
        return { lenses: await Promise.all((r ?? []).map(l => lens(file, l))), dispose() {} };
      },
      async resolveCodeLens(_m, l) {
        const o = lensOf.get(l);
        const r = o && (await call(o[0], 'codeLens/resolve', o[1]));
        return r ? lens(o[0], r) : l;
      },
    }),
    L.registerDocumentSymbolProvider(sel, {
      async provideDocumentSymbols(m) {
        const sym = (s: Json): monaco.languages.DocumentSymbol => {
          const range = fromRange(s.range ?? s.location.range);
          return {
            name: s.name,
            detail: s.detail ?? '',
            kind: (s.kind ?? 13) - 1,
            tags: [],
            containerName: s.containerName,
            range,
            selectionRange: s.selectionRange ? fromRange(s.selectionRange) : range,
            children: s.children?.map(sym),
          };
        };
        return ((await req(m, 'textDocument/documentSymbol', doc())) ?? []).map(sym);
      },
    }),
  ];
}

function enable(lang: string, subs: monaco.IDisposable[]) {
  if (enabled.has(lang)) return;
  enabled.add(lang);
  subs.push(...register(lang));
  const d = lang === 'typescript' ? monaco.typescript.typescriptDefaults : lang === 'javascript' ? monaco.typescript.javascriptDefaults : null;
  d?.setDiagnosticsOptions({ ...d.getDiagnosticsOptions(), noSyntaxValidation: true }); // tanılar artık sunucudan
}

async function runAction(file: string, a: Json) {
  if (typeof a.command === 'string') {
    await call(file, 'workspace/executeCommand', { command: a.command, arguments: a.arguments });
    return;
  }
  if (!a.edit && a.data !== undefined) a = (await call(file, 'codeAction/resolve', a)) ?? a;
  if (a.edit) await applyWorkspaceEdit(a.edit);
  if (a.command) await call(file, 'workspace/executeCommand', { command: a.command.command, arguments: a.command.arguments });
}

/** Kabul edilen Tab önerisinin getirdiği hatalar (tanımsız ad) için sunucu tek bir "import ekle" düzeltmesi sunuyorsa uygular.
 * Birden çok aday varsa (aynı ad iki modülde) tahmin edilmez, ampul menüsünde kalır. */
export async function autoImport(m: Model, range: monaco.IRange) {
  const key = m.uri.toString();
  if (!diagsOf.has(key)) return; // bu dilde LSP yok
  const [dec] = m.deltaDecorations([], [{ range, options: { stickiness: monaco.editor.TrackedRangeStickiness.NeverGrowsWhenTypingAtEdges } }]);
  const tried = new Set<string>();
  let last = diagsOf.get(key);
  try {
    for (let i = 0; i < 8; i++) {
      // eşitleme (300 ms) + analiz sonrası yeni tanı listesi gelene dek bekle
      for (let w = 0; w < 25 && diagsOf.get(key) === last; w++) await new Promise(r => setTimeout(r, 200));
      if (m.isDisposed() || diagsOf.get(key) === last) return;
      last = diagsOf.get(key);
      const at = m.getDecorationRange(dec);
      const d = at && last!.find(d => (d.severity ?? 1) === 1 && !tried.has(d.message) && monaco.Range.areIntersectingOrTouching(fromRange(d.range), at));
      if (!d) return;
      tried.add(d.message);
      const acts: Json[] =
        (await req(m, 'textDocument/codeAction', { ...doc(), range: d.range, context: { diagnostics: [d], only: ['quickfix'], triggerKind: 2 } })) ?? [];
      const imports = acts.filter(a => /import/i.test(a.title) && !/remove|delete|organi[sz]e|sil|kaldır/i.test(a.title) && !a.disabled);
      if (imports.length === 1) await runAction(fsPath(m.uri), imports[0]);
      else last = undefined; // düzenleme yok: sonraki hatayı beklemeden dene
    }
  } finally {
    if (!m.isDisposed()) m.deltaDecorations([dec], []);
  }
}

/** Editör açılınca bir kez: model eşitleme, tanılar, sağlayıcılar, dosyalar arası gezinme. */
export function installLsp(o: { roots: () => string[]; open: typeof open; onError: typeof onError }): monaco.IDisposable {
  ({ roots, open, onError } = o);
  window.sagentAPI.lspReset(); // yeniden yüklemeden kalan bayat belgeler; IPC sırası sonraki eşitlemelerden önce işlenmesini sağlar
  const subs: monaco.IDisposable[] = [
    monaco.editor.onDidCreateModel(track),
    monaco.editor.registerEditorOpener({
      openCodeEditor(source, resource, at) {
        if (resource.scheme !== 'file' || source.getModel()?.uri.toString() === resource.toString()) return false;
        open(fsPath(resource), at && ('lineNumber' in at ? monaco.Range.fromPositions(at) : at));
        return true;
      },
    }),
    monaco.editor.registerCommand('sagent.lspAction', (_acc, file: string, a: Json) => runAction(file, a)),
    monaco.editor.registerCommand('sagent.lspCommand', (_acc, file: string, c: Json) =>
      call(file, 'workspace/executeCommand', { command: c.command, arguments: c.arguments }),
    ),
  ];
  const offs = [
    window.sagentAPI.on('lsp-apply-edit', (edit: Json) => {
      applyWorkspaceEdit(edit);
    }),
    window.sagentAPI.on('lsp-diagnostics', (file: string, list: LspDiag[]) => {
      const m = monaco.editor.getModel(monaco.Uri.file(file));
      if (!m) return;
      enable(m.getLanguageId(), subs);
      diagsOf.set(m.uri.toString(), list);
      monaco.editor.setModelMarkers(
        m,
        'lsp',
        list.map(d => ({
          severity: SEVERITY[d.severity ?? 1] ?? 8,
          message: d.message,
          source: d.source,
          code: d.code === undefined ? undefined : String(d.code),
          startLineNumber: d.range.start.line + 1,
          startColumn: d.range.start.character + 1,
          endLineNumber: d.range.end.line + 1,
          endColumn: d.range.end.character + 1,
        })),
      );
    }),
  ];
  return {
    dispose() {
      subs.forEach(s => s.dispose());
      offs.forEach(f => f());
      enabled.clear();
    },
  };
}
