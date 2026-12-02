// Monaco'yu CDN'siz, yerel paketten yükler (çevrimdışı çalışsın).
import * as monaco from 'monaco-editor';
import EditorWorker from 'monaco-editor/editor/editor.worker?worker';
import JsonWorker from 'monaco-editor/language/json/json.worker?worker';
import CssWorker from 'monaco-editor/language/css/css.worker?worker';
import HtmlWorker from 'monaco-editor/language/html/html.worker?worker';
import TsWorker from 'monaco-editor/language/typescript/ts.worker?worker';
import { isLight, onThemeChange } from './theme';

self.MonacoEnvironment = {
  getWorker(_id, label) {
    if (label === 'json') return new JsonWorker();
    if (label === 'css' || label === 'scss' || label === 'less') return new CssWorker();
    if (label === 'html' || label === 'handlebars' || label === 'razor') return new HtmlWorker();
    if (label === 'typescript' || label === 'javascript') return new TsWorker();
    return new EditorWorker();
  },
};

// Editör projenin tamamını (node_modules, tsconfig) görmüyor; anlamsal hatalar her importu kırmızı çizerdi.
// ponytail: tip denetimi yok; proje farkındalığı LSP ile gelecek (Faz 5)
for (const d of [monaco.typescript.typescriptDefaults, monaco.typescript.javascriptDefaults]) {
  d.setDiagnosticsOptions({ noSemanticValidation: true });
  d.setCompilerOptions({
    target: monaco.typescript.ScriptTarget.ESNext,
    module: monaco.typescript.ModuleKind.ESNext,
    jsx: monaco.typescript.JsxEmit.Preserve,
    allowJs: true,
    allowNonTsExtensions: true,
  });
}

monaco.editor.defineTheme('sagent', {
  base: 'vs-dark',
  inherit: true,
  rules: [],
  colors: {
    'editor.background': '#131416',
    'editorGutter.background': '#131416',
    'editor.lineHighlightBackground': '#1b1d21',
    'editorLineNumber.foreground': '#6e717a',
    'editorLineNumber.activeForeground': '#a2a5ad',
    'editorCursor.foreground': '#7ea6ff',
    'editor.selectionBackground': '#7ea6ff40',
    'editorWidget.background': '#1f2125',
    'editorWidget.border': '#3a3c43',
  },
});
monaco.editor.defineTheme('sagent-light', {
  base: 'vs',
  inherit: true,
  rules: [],
  colors: {
    'editor.background': '#ffffff',
    'editorGutter.background': '#ffffff',
    'editor.lineHighlightBackground': '#f3f4f6',
    'editorLineNumber.foreground': '#858a94',
    'editorLineNumber.activeForeground': '#555a63',
    'editorCursor.foreground': '#2c5fd4',
    'editor.selectionBackground': '#2c5fd430',
    'editorWidget.background': '#f7f8fa',
    'editorWidget.border': '#cfd2d8',
  },
});
// Tema Monaco'da geneldir: editörler kendi temasını vermez, hepsi buradan izler.
const applyTheme = () => monaco.editor.setTheme(isLight() ? 'sagent-light' : 'sagent');
applyTheme();
onThemeChange(applyTheme);

/** Dosya adından Monaco dil kimliği (tanınmazsa plaintext). */
export function languageOf(path: string): string {
  const name = path.slice(Math.max(path.lastIndexOf('/'), path.lastIndexOf('\\')) + 1).toLowerCase();
  const ext = name.includes('.') ? name.slice(name.lastIndexOf('.')) : '';
  return (
    monaco.languages.getLanguages().find(l => l.filenames?.some(f => f.toLowerCase() === name) || (!!ext && l.extensions?.includes(ext)))?.id ?? 'plaintext'
  );
}

/**
 * Birleşik fark satırlarını ("+", "-", " " önekli) editörle aynı renklerle boyar: satır başına HTML (önek hariç), dil tanınmazsa boş.
 * Eski taraf (silinen + bağlam) ve yeni taraf (eklenen + bağlam) ayrı boyanır ki çok satırlı yorum ve dizeler doğru kalsın.
 * ponytail: parça dosyanın ortasından başlar; gömülü dilin (HTML içindeki script) başı parçada yoksa o kısım düz kalır.
 */
export async function colorizeDiff(lines: string[], path: string): Promise<string[]> {
  const lang = languageOf(path);
  const out: string[] = [];
  if (lang === 'plaintext') return out;
  for (const skip of ['+', '-']) {
    const idx = lines.flatMap((l, i) => (l[0] === skip ? [] : [i]));
    const html = (await monaco.editor.colorize(idx.map(i => lines[i].slice(1).replace(/\r$/, '')).join('\n'), lang, { tabSize: 4 }))
      .replace(/&#160;|\u00a0/g, ' ')
      .split('<br/>'); // kopyalanan kodda bölünmez boşluk kalmasın
    idx.forEach((i, k) => {
      if (skip === '-' || lines[i][0] === '-') out[i] = html[k];
    });
  }
  return out;
}

export { monaco };
