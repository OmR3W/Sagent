// Monaco'yu CDN'siz, yerel paketten yükler (çevrimdışı çalışsın).
import * as monaco from 'monaco-editor';
import EditorWorker from 'monaco-editor/editor/editor.worker?worker';
import JsonWorker from 'monaco-editor/language/json/json.worker?worker';
import CssWorker from 'monaco-editor/language/css/css.worker?worker';
import HtmlWorker from 'monaco-editor/language/html/html.worker?worker';
import TsWorker from 'monaco-editor/language/typescript/ts.worker?worker';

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
    'editor.background': '#131418',
    'editorGutter.background': '#131418',
    'editor.lineHighlightBackground': '#1b1d23',
    'editorLineNumber.foreground': '#4b4b47',
    'editorLineNumber.activeForeground': '#97968f',
    'editorCursor.foreground': '#e0a458',
    'editor.selectionBackground': '#e0a45840',
    'editorWidget.background': '#1a1c22',
  },
});

export { monaco };
