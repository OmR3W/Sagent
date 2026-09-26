import React, { useEffect, useImperativeHandle, useRef, useState } from 'react';
import { monaco } from '../monaco';
import { baseName, relPath, samePath } from '../paths';
import type { IdeContext } from '../types';

export interface EditorHandle {
  open(path: string): Promise<void>;
  /** Açık dosyanın içeriğini değiştirir (geri alınabilir, kaydedilmez). Açık dosya yoksa false. */
  applyCode(code: string): boolean;
  context(): IdeContext | null;
  /** Kaydedilmemiş değişiklik varsa sorar; kullanıcı vazgeçerse false. */
  closeAll(): boolean;
}

interface Tab { path: string; dirty: boolean; conflict: boolean }

interface Props {
  ref: React.Ref<EditorHandle>;
  root: string | null;
  onContextChange: (ctx: IdeContext | null) => void;
  onError: (message: string) => void;
}

const MAX_SELECTION = 20_000;
const modelOf = (p: string) => monaco.editor.getModel(monaco.Uri.file(p));

/** Diskteki yeni içeriği sadece değişen aralığı değiştirerek uygular: imleç ve kaydırma yerinde kalır, Ctrl+Z çalışır. */
function applyDiskText(m: monaco.editor.ITextModel, text: string) {
  const old = m.getValue();
  let s = 0;
  while (s < old.length && s < text.length && old[s] === text[s]) s++;
  let e = 0;
  while (e < old.length - s && e < text.length - s && old[old.length - 1 - e] === text[text.length - 1 - e]) e++;
  const range = monaco.Range.fromPositions(m.getPositionAt(s), m.getPositionAt(old.length - e));
  m.pushEditOperations([], [{ range, text: text.slice(s, text.length - e) }], () => null);
}

export const Editor: React.FC<Props> = ({ ref, root, onContextChange, onError }) => {
  const [tabs, setTabs] = useState<Tab[]>([]);
  const [active, setActive] = useState<string | null>(null);
  const box = useRef<HTMLDivElement>(null);
  const editor = useRef<monaco.editor.IStandaloneCodeEditor | null>(null);
  const activeRef = useRef<string | null>(null);
  const tabsRef = useRef(tabs);
  tabsRef.current = tabs;
  /** Diskteki son bilinen içerik ve kaydedildiği andaki sürüm: kirli mi, dışarıdan mı değişti? */
  const disk = useRef(new Map<string, { text: string; version: number }>());
  const views = useRef(new Map<string, monaco.editor.ICodeEditorViewState | null>());
  const cb = useRef({ onContextChange, onError });
  cb.current = { onContextChange, onError };
  const lastReport = useRef('');

  const isDirty = (p: string) => {
    const m = modelOf(p);
    return !!m && m.getAlternativeVersionId() !== disk.current.get(p)?.version;
  };
  const patchTab = (p: string, patch: Partial<Tab>) =>
    setTabs(ts => ts.map(t => (t.path === p && Object.entries(patch).some(([k, v]) => t[k as keyof Tab] !== v) ? { ...t, ...patch } : t)));

  const context = (): IdeContext | null => {
    const p = activeRef.current;
    const sel = editor.current?.getSelection();
    const m = p && modelOf(p);
    if (!p || !m) return null;
    if (!sel || sel.isEmpty()) return { path: p };
    return { path: p, startLine: sel.startLineNumber, endLine: sel.endLineNumber, text: m.getValueInRange(sel).slice(0, MAX_SELECTION) };
  };
  const report = () => {
    const c = context();
    const key = c ? `${c.path}:${c.startLine ?? ''}-${c.endLine ?? ''}` : '';
    if (key === lastReport.current) return;
    lastReport.current = key;
    cb.current.onContextChange(c && { path: c.path, startLine: c.startLine, endLine: c.endLine });
  };

  const activate = (p: string | null) => {
    const ed = editor.current!;
    if (activeRef.current) views.current.set(activeRef.current, ed.saveViewState());
    ed.setModel(p ? modelOf(p) : null);
    const vs = p && views.current.get(p);
    if (vs) ed.restoreViewState(vs);
    activeRef.current = p;
    setActive(p);
    report();
    if (p) ed.focus();
  };

  const open = async (p: string) => {
    if (!modelOf(p)) {
      const res = await window.sagentAPI.readFile(p);
      if (res.error) { cb.current.onError(`${baseName(p)} açılamadı: ${res.error}`); return; }
      if (!modelOf(p)) { // okurken ikinci kez açılmış olabilir
        const m = monaco.editor.createModel(res.content, undefined, monaco.Uri.file(p));
        disk.current.set(p, { text: res.content, version: m.getAlternativeVersionId() });
        setTabs(ts => [...ts, { path: p, dirty: false, conflict: false }]);
      }
    }
    activate(p);
  };

  const dispose = (p: string) => {
    modelOf(p)?.dispose();
    disk.current.delete(p);
    views.current.delete(p);
  };

  const close = (p: string) => {
    if (isDirty(p) && !window.confirm(`${baseName(p)} kaydedilmedi. Değişiklikler atılsın mı?`)) return;
    const list = tabsRef.current;
    const i = list.findIndex(t => t.path === p);
    const rest = list.filter(t => t.path !== p);
    if (activeRef.current === p) {
      activeRef.current = null; // kapanan modelin görünüm durumu saklanmasın
      activate(rest[Math.min(i, rest.length - 1)]?.path ?? null);
    }
    dispose(p);
    setTabs(rest);
  };

  const closeAll = () => {
    const dirty = tabsRef.current.filter(t => isDirty(t.path));
    if (dirty.length && !window.confirm(`Kaydedilmemiş dosyalar var (${dirty.map(t => baseName(t.path)).join(', ')}). Değişiklikler atılsın mı?`)) return false;
    activeRef.current = null;
    activate(null);
    tabsRef.current.forEach(t => dispose(t.path));
    setTabs([]);
    return true;
  };

  const save = async () => {
    const p = activeRef.current;
    const m = p && modelOf(p);
    if (!p || !m) return;
    if (tabsRef.current.find(t => t.path === p)?.conflict
      && !window.confirm(`${baseName(p)} bu arada diskte değişti (ajan ya da başka bir program). Senin sürümün üzerine yazılsın mı?`)) return;
    const text = m.getValue();
    const version = m.getAlternativeVersionId();
    const prev = disk.current.get(p);
    disk.current.set(p, { text, version }); // izleyiciden gelecek kendi değişikliğimizi yok say
    const res = await window.sagentAPI.writeFile(p, text);
    if (res.error) {
      if (prev) disk.current.set(p, prev);
      cb.current.onError(`${baseName(p)} kaydedilemedi: ${res.error}`);
      return;
    }
    patchTab(p, { dirty: isDirty(p), conflict: false });
  };

  useImperativeHandle(ref, () => ({
    open,
    closeAll,
    context,
    applyCode(code) {
      const ed = editor.current;
      const m = ed?.getModel();
      if (!ed || !m) return false;
      ed.pushUndoStop();
      ed.executeEdits('sagent', [{ range: m.getFullModelRange(), text: code }]);
      ed.pushUndoStop();
      ed.focus();
      return true;
    },
  }));

  useEffect(() => {
    const ed = monaco.editor.create(box.current!, {
      model: null,
      theme: 'sagent',
      automaticLayout: true,
      fontFamily: "'JetBrains Mono', 'Cascadia Code', Consolas, monospace",
      fontSize: 13,
      minimap: { enabled: false },
      scrollBeyondLastLine: false,
      smoothScrolling: true,
      renderWhitespace: 'selection',
      fixedOverflowWidgets: true,
    });
    editor.current = ed;
    const known = disk.current;
    ed.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyCode.KeyS, () => { save(); });
    const subs = [
      ed.onDidChangeModelContent(() => { if (activeRef.current) patchTab(activeRef.current, { dirty: isDirty(activeRef.current) }); }),
      ed.onDidChangeCursorSelection(report),
    ];
    return () => {
      subs.forEach(s => s.dispose());
      ed.dispose();
      monaco.editor.getModels().forEach(m => m.dispose());
      known.clear();
      editor.current = null;
    };
  }, []);

  // Ajan ya da başka bir program açık dosyayı değiştirdi: kaydedilmemiş değişiklik yoksa yeniden yükle.
  useEffect(() => window.sagentAPI.on('fs-changed', async (paths: string[]) => {
    for (const { path: p } of tabsRef.current) {
      if (!paths.some(c => samePath(c, p))) continue;
      const res = await window.sagentAPI.readFile(p);
      const known = disk.current.get(p);
      const m = modelOf(p);
      if (res.error || !known || !m || res.content === known.text) continue; // ponytail: silinen dosyanın sekmesi açık kalır; kaydetmek yeniden oluşturur
      if (isDirty(p)) {
        disk.current.set(p, { ...known, text: res.content });
        patchTab(p, { conflict: true });
      } else {
        applyDiskText(m, res.content);
        disk.current.set(p, { text: res.content, version: m.getAlternativeVersionId() });
        patchTab(p, { dirty: false, conflict: false });
      }
    }
  }), []);

  return (
    <div className="editor">
      {tabs.length > 0 && (
        <div className="editor-tabs">
          {tabs.map(t => (
            <div
              key={t.path}
              className={`editor-tab ${t.path === active ? 'editor-tab--active' : ''}`}
              title={relPath(root, t.path)}
              onClick={() => activate(t.path)}
              onAuxClick={e => { if (e.button === 1) close(t.path); }}
            >
              <span className="editor-tab-name">{baseName(t.path)}</span>
              {t.conflict && <span className="editor-tab-conflict" title="Diskte değişti; kaydedersen üzerine yazılır">⚠</span>}
              <button className={`editor-tab-close ${t.dirty ? 'editor-tab-close--dirty' : ''}`} onClick={e => { e.stopPropagation(); close(t.path); }} title="Kapat">
                {t.dirty ? '●' : '✕'}
              </button>
            </div>
          ))}
        </div>
      )}
      {active && <div className="editor-breadcrumb">{relPath(root, active)}</div>}
      <div className="editor-body" ref={box} style={{ display: active ? 'block' : 'none' }} />
      {!active && (
        <div className="editor-empty">
          <div className="editor-empty-logo">Sagent</div>
          <div className="editor-empty-keys">
            <span>Dosya aç</span><kbd>Ctrl</kbd><kbd>P</kbd>
            <span>Terminal</span><kbd>Ctrl</kbd><kbd>`</kbd>
            <span>Kaydet</span><kbd>Ctrl</kbd><kbd>S</kbd>
            <span>Ajan modu</span><kbd>Shift</kbd><kbd>Tab</kbd>
          </div>
        </div>
      )}
    </div>
  );
};
