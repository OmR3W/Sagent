import React, { useEffect, useImperativeHandle, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { monaco } from '../monaco';
import { baseName, relPath, samePath } from '../paths';
import { parseConflicts, resolution, type Pick } from '../conflicts';
import { diffLines, hunkText, minimalEdit, type LineHunk } from '../diff';
import { blameLine } from '../hunks';
import { autoImport, disposePreviews, installLsp, isPreview } from '../lsp';
import { recordTab } from '../tabStats';
import type { IdeContext } from '../types';
import { Markdown } from './MessageBubble';

import { t } from '../i18n';

export interface EditorHandle {
  /** at: açılınca seçilecek aralık (arama sonucu, sorun, tanım). */
  open(path: string, at?: monaco.IRange): Promise<void>;
  /** Dosya metnini dönüştürür: sekmede açıksa modelde (geri alınabilir; temizse kaydedilir), değilse diskte. Hata metni ya da null. */
  transform(path: string, fn: (text: string) => string): Promise<string | null>;
  /** Açık dosyanın içeriğini değiştirir (geri alınabilir, kaydedilmez). Açık dosya yoksa false. */
  applyCode(code: string): boolean;
  context(): IdeContext | null;
  /** Kaydedilmemiş değişiklik varsa sorar; kullanıcı vazgeçerse false. */
  closeAll(): boolean;
  /** İkinci editör grubunu açar / kapatır. */
  toggleSplit(): void;
  /** Ajanın değiştirdiği dosyaları tur öncesi hâline (text; null = yeni dosya) karşı satır içi farkla açar; farklı dosya sayısı. */
  review(files: { path: string; text: string | null }[]): Promise<number>;
}

interface Tab {
  path: string;
  dirty: boolean;
  conflict: boolean;
}

interface Props {
  ref: React.Ref<EditorHandle>;
  root: string | null;
  /** Çalışma alanı klasörleri (ilki root); dil sunucusu hepsinde çalışır. */
  roots: string[];
  /** Dosya sekmeleri sağ panelin sekme çubuğuna buraya çizilir. */
  tabsHost: HTMLElement | null;
  /** Editör sağ panelde görünüyor (sekme seçili görünsün). */
  shown: boolean;
  /** Dosya sekmesine tıklanınca editörü göster. */
  onShow: () => void;
  onContextChange: (ctx: IdeContext | null) => void;
  /** Etkin dosyada imleç (durum çubuğu için); null = açık dosya yok. */
  onCursor?: (c: { line: number; col: number; lang: string } | null) => void;
  onError: (message: string) => void;
  /** Ajan çalışıyor: açık dosyalardaki dış değişiklikler satır içi fark olarak gösterilir. */
  trackChanges: boolean;
  autocomplete: boolean;
  formatOnSave: boolean;
  vim: boolean;
  nextEdit: boolean;
  /** Hata ayıklama: dosya → kesme noktası satırları; duraklanan satır. */
  breakpoints: Record<string, number[]>;
  pausedAt: { file: string; line: number } | null;
  onBreakpoints: (file: string, lines: number[]) => void;
}

const MAX_SELECTION = 20_000;
const OPTIONS: monaco.editor.IStandaloneEditorConstructionOptions = {
  model: null,
  automaticLayout: true,
  fontFamily: "'Cascadia Mono', Consolas, monospace",
  fontSize: 13,
  minimap: { enabled: false },
  scrollBeyondLastLine: false,
  smoothScrolling: true,
  renderWhitespace: 'selection',
  fixedOverflowWidgets: true,
  inlineSuggest: { enabled: true },
  glyphMargin: true,
};
/** Ajan durduktan sonra izleyiciden geç gelen değişiklikler de farka girsin. */
const TRACK_GRACE_MS = 3000;
const isMd = (p: string | null) => !!p && /\.(md|markdown|mdx)$/i.test(p);
const modelOf = (p: string) => monaco.editor.getModel(monaco.Uri.file(p));
/** Fark için satırlar; boş dosya satırsız sayılır (yeni dosyada "silinen boş satır" görünmesin). */
const linesOf = (m: monaco.editor.ITextModel) => (m.getValueLength() ? m.getLinesContent() : []);
const lineRange = (m: monaco.editor.ITextModel, start: number, end: number) => new monaco.Range(start, 1, end, m.getLineMaxColumn(end));
const TRACK = { description: 'sagent-inline-edit', stickiness: monaco.editor.TrackedRangeStickiness.AlwaysGrowsWhenTypingAtEdges };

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

/** Görünüm bölgesine tıklamayı editör yakalamasın (imleci taşıyıp odağı çalmasın). */
function zoneNode(className: string) {
  const node = document.createElement('div');
  node.className = className;
  for (const ev of ['pointerdown', 'mousedown']) node.addEventListener(ev, e => e.stopPropagation());
  return node;
}

function button(text: string, onClick: () => void, title = '') {
  const b = document.createElement('button');
  b.textContent = text;
  b.title = title;
  b.onmousedown = e => e.preventDefault(); // editör odağı kalsın
  b.onclick = onClick;
  return b;
}

/** Silinen satırlar (kırmızı) ve parça düğmeleri; eklenen satırlar dekorasyonla yeşil. */
function hunkNode(removed: string[], font: monaco.editor.FontInfo, accept: () => void, reject: () => void) {
  const node = zoneNode('diff-zone');
  Object.assign(node.style, { fontFamily: font.fontFamily, fontSize: `${font.fontSize}px`, lineHeight: `${font.lineHeight}px` });
  for (const l of removed) {
    const row = document.createElement('div');
    row.className = 'diff-removed';
    row.textContent = l || ' ';
    node.append(row);
  }
  const bar = document.createElement('div');
  bar.className = 'diff-actions';
  bar.append(button(t('✓ Kabul'), accept), button(t('↶ Geri al'), reject));
  node.append(bar);
  return node;
}

export const Editor: React.FC<Props> = ({
  ref,
  root,
  roots,
  tabsHost,
  shown,
  onShow,
  onContextChange,
  onCursor,
  onError,
  trackChanges,
  autocomplete,
  nextEdit,
  formatOnSave,
  vim,
  breakpoints,
  pausedAt,
  onBreakpoints,
}) => {
  const [tabs, setTabs] = useState<Tab[]>([]);
  const [active, setActive] = useState<string | null>(null);
  const [diffCount, setDiffCount] = useState(0);
  /** İncelenmeyi bekleyen diğer dosyalar, etkin dosyadan sonra gelen sırayla. */
  const [others, setOthers] = useState<string[]>([]);
  /** Markdown dosyalarında yan önizleme; tick içerik değişince yeniden çizer. */
  const [mdPreview, setMdPreview] = useState(false);
  const [, setMdTick] = useState(0);
  const box = useRef<HTMLDivElement>(null);
  const editor = useRef<monaco.editor.IStandaloneCodeEditor | null>(null);
  const activeRef = useRef<string | null>(null);
  const tabsRef = useRef(tabs);
  tabsRef.current = tabs;
  /** Diskteki son bilinen içerik ve kaydedildiği andaki sürüm: kirli mi, dışarıdan mı değişti? */
  const disk = useRef(new Map<string, { text: string; version: number }>());
  const views = useRef(new Map<string, monaco.editor.ICodeEditorViewState | null>());
  const cb = useRef({
    onContextChange,
    onCursor,
    onError,
    root,
    trackChanges,
    autocomplete,
    nextEdit,
    formatOnSave,
    breakpoints,
    pausedAt,
    onBreakpoints,
    roots,
  });
  cb.current = { onContextChange, onCursor, onError, root, trackChanges, autocomplete, nextEdit, formatOnSave, breakpoints, pausedAt, onBreakpoints, roots };
  const lastReport = useRef('');
  /** Gözden geçirilmemiş değişikliklerin tabanı (satırlar); fark = taban → şimdiki içerik. */
  const bases = useRef(new Map<string, string[]>());
  const zones = useRef<string[]>([]);
  const conflictZones = useRef<string[]>([]);
  const conflictDecos = useRef<monaco.editor.IEditorDecorationsCollection | null>(null);
  const decos = useRef<monaco.editor.IEditorDecorationsCollection | null>(null);
  const closePrompt = useRef<(() => void) | null>(null);
  const trackEnded = useRef(0);
  const warned = useRef('');
  /** Sonraki düzenleme tahmini için: etkin dosyanın bu düzenleme oturumundan önceki hâli (base), son hâli (prev). */
  const hist = useRef({ path: '', base: '', prev: '', at: 0 });
  /** Git dizinindeki (index) hali, satırlar; null = depoda değil / izlenmiyor. Kenar çubuğu işaretleri buna göre. */
  const gitBase = useRef(new Map<string, string[] | null>());
  const gutter = useRef<monaco.editor.IEditorDecorationsCollection | null>(null);
  const bpDecos = useRef<monaco.editor.IEditorDecorationsCollection | null>(null);
  const pausedDeco = useRef<monaco.editor.IEditorDecorationsCollection | null>(null);
  /** Bölünmüş editör: false = kapalı, yoksa sağ grupta açık dosya (null = boş). */
  const [split, setSplit] = useState<string | null | false>(false);
  /** Odaktaki grup: dosya açma ve sekme tıklaması oraya gider. */
  const [group, setGroup] = useState<1 | 2>(1);
  const groupRef = useRef(group);
  groupRef.current = group;
  const box2 = useRef<HTMLDivElement>(null);
  const editor2 = useRef<monaco.editor.IStandaloneCodeEditor | null>(null);

  useEffect(() => {
    if (!trackChanges) trackEnded.current = Date.now();
  }, [trackChanges]);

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
    const pos = editor.current?.getPosition(),
      m = activeRef.current && modelOf(activeRef.current);
    cb.current.onCursor?.(pos && m ? { line: pos.lineNumber, col: pos.column, lang: m.getLanguageId() } : null);
    const c = context();
    const key = c ? `${c.path}:${c.startLine ?? ''}-${c.endLine ?? ''}` : '';
    if (key === lastReport.current) return;
    lastReport.current = key;
    cb.current.onContextChange(c && { path: c.path, startLine: c.startLine, endLine: c.endLine });
  };

  const renderDiff = () => {
    const ed = editor.current;
    const p = activeRef.current;
    const m = p ? modelOf(p) : null;
    const base = p ? bases.current.get(p) : undefined;
    if (!ed) return;
    const hunks = m && base ? diffLines(base, linesOf(m)) : [];
    if (p && base && !hunks.length) bases.current.delete(p);
    decos.current?.set(
      hunks
        .filter(h => h.b1 > h.b0)
        .map(h => ({
          range: new monaco.Range(h.b0 + 1, 1, h.b1, 1),
          options: { description: 'sagent-diff', isWholeLine: true, className: 'diff-added', linesDecorationsClassName: 'diff-added-gutter' },
        })),
    );
    const font = ed.getOption(monaco.editor.EditorOption.fontInfo);
    ed.changeViewZones(acc => {
      zones.current.forEach(z => acc.removeZone(z));
      zones.current = hunks.map((h, i) =>
        acc.addZone({
          afterLineNumber: h.b0,
          heightInLines: Math.max(1, h.a1 - h.a0),
          domNode: hunkNode(
            base!.slice(h.a0, h.a1),
            font,
            () => settle((_, k) => k === i, true),
            () => settle((_, k) => k === i, false),
          ),
        }),
      );
    });
    setDiffCount(hunks.length);
    const keys = [...bases.current.keys()],
      i = p ? keys.indexOf(p) : -1;
    setOthers(
      [...keys.slice(i + 1), ...keys.slice(0, Math.max(0, i))].filter(q => {
        const qm = modelOf(q);
        return qm && diffLines(bases.current.get(q)!, linesOf(qm)).length;
      }),
    );
  };

  /** Önceki / sonraki farka git; from verilirse o satırdan aranır (0 = ilk fark). */
  const jump = (dir: 1 | -1, from?: number) => {
    const ed = editor.current,
      p = activeRef.current,
      m = p ? modelOf(p) : null,
      base = p ? bases.current.get(p) : undefined;
    if (!ed || !m || !base) return;
    const line = from ?? ed.getPosition()?.lineNumber ?? 0;
    const at = diffLines(base, linesOf(m)).map(h => Math.max(1, h.b1 > h.b0 ? h.b0 + 1 : h.b0));
    const t = dir > 0 ? at.find(l => l > line) : at.findLast(l => l < line);
    if (t) {
      ed.setPosition({ lineNumber: t, column: 1 });
      ed.revealLineInCenter(t);
    }
  };
  const nextFile = () => {
    if (!others[0]) return;
    activate(others[0]);
    jump(1, 0);
  };

  const renderGutter = async () => {
    const p = activeRef.current;
    const r = cb.current.root;
    if (p && r && !gitBase.current.has(p)) {
      const res = await window.sagentAPI.git(r, ['show', `:./${relPath(r, p)}`]);
      gitBase.current.set(p, res.ok ? res.out.split(/\r?\n/) : null);
    }
    const m = activeRef.current ? modelOf(activeRef.current) : null;
    const base = activeRef.current ? gitBase.current.get(activeRef.current) : null;
    gutter.current?.set(
      m && base
        ? diffLines(base, m.getLinesContent()).map(h => ({
            range: h.b1 > h.b0 ? new monaco.Range(h.b0 + 1, 1, h.b1, 1) : new monaco.Range(Math.max(1, h.b0), 1, Math.max(1, h.b0), 1),
            options: { description: 'sagent-git', linesDecorationsClassName: h.a1 === h.a0 ? 'git-added' : h.b1 === h.b0 ? 'git-deleted' : 'git-modified' },
          }))
        : [],
    );
  };

  /** Merge conflict blokları: renkli bölümler ve her bloğun üstünde çözüm düğmeleri. */
  const renderConflicts = () => {
    const ed = editor.current,
      m = activeRef.current ? modelOf(activeRef.current) : null;
    if (!ed) return;
    const cs = m ? parseConflicts(m.getLinesContent()) : [];
    const deco = (from: number, to: number, className: string) =>
      to > from ? [{ range: new monaco.Range(from + 1, 1, to, 1), options: { description: 'sagent-conflict', isWholeLine: true, className } }] : [];
    conflictDecos.current?.set(
      cs.flatMap(c => [
        ...[c.start, c.mid, c.end, ...(c.base >= 0 ? [c.base] : [])].flatMap(l => deco(l, l + 1, 'cf-marker')),
        ...deco(c.start + 1, c.base >= 0 ? c.base : c.mid, 'cf-ours'),
        ...(c.base >= 0 ? deco(c.base + 1, c.mid, 'cf-base') : []),
        ...deco(c.mid + 1, c.end, 'cf-theirs'),
      ]),
    );
    ed.changeViewZones(acc => {
      conflictZones.current.forEach(z => acc.removeZone(z));
      conflictZones.current = cs.map((c, i) => {
        const node = zoneNode('cf-zone');
        node.append(
          button(t('Mevcut'), () => resolveConflict(i, 'ours'), t('Bizim taraf (<<<<<<< ile ======= arası) kalsın')),
          button(t('Gelen'), () => resolveConflict(i, 'theirs'), t('Gelen taraf (======= ile >>>>>>> arası) kalsın')),
          button(t('İkisi'), () => resolveConflict(i, 'both'), t('Önce bizim, sonra gelen')),
          button(t('AI ile çöz'), () => resolveConflict(i, 'ai', node), t('İki tarafı birleştirir; sonuç satır içi fark olarak gelir')),
        );
        return acc.addZone({ afterLineNumber: c.start, heightInLines: 1, domNode: node });
      });
    });
  };

  const resolveConflict = async (i: number, pick: Pick | 'ai', node?: HTMLElement) => {
    const ed = editor.current,
      p = activeRef.current,
      m = p ? modelOf(p) : null;
    const c = m && parseConflicts(m.getLinesContent())[i];
    if (!ed || !p || !m || !c) return;
    const block = m.getValueInRange(lineRange(m, c.start + 1, c.end + 1));
    let lines: string[];
    if (pick === 'ai') {
      node!.textContent = t('AI çözüyor…');
      const last = m.getLineCount();
      const res = await window.sagentAPI.inlineEdit({
        path: relPath(cb.current.root, p),
        language: m.getLanguageId(),
        before: m.getValueInRange(new monaco.Range(Math.max(1, c.start - 59), 1, c.start + 1, 1)).slice(-6000),
        selection: block,
        after: c.end + 1 < last ? m.getValueInRange(lineRange(m, c.end + 2, Math.min(last, c.end + 31))).slice(0, 3000) : '',
        instruction:
          'Resolve this git merge conflict. Keep the intent of both sides and remove every conflict marker line (<<<<<<<, |||||||, =======, >>>>>>>).',
      });
      const fresh = modelOf(p) === m ? parseConflicts(m.getLinesContent())[i] : undefined;
      const err =
        res.error ??
        (typeof res.text !== 'string'
          ? t('Durduruldu.')
          : parseConflicts(res.text.split(/\r?\n/)).length || /^(<{7}|={7}|>{7})/m.test(res.text)
            ? t('Model çakışma işaretlerini bırakmış; elle çöz ya da yeniden dene.')
            : null);
      if (err || !fresh || m.getValueInRange(lineRange(m, fresh.start + 1, fresh.end + 1)) !== block) {
        if (err) cb.current.onError(t('AI ile çözülemedi: {0}', err));
        renderConflicts();
        return;
      }
      if (!bases.current.has(p)) bases.current.set(p, linesOf(m)); // sonuç satır içi fark: Kabul / Geri al
      lines = res.text!.split(/\r?\n/);
    } else lines = resolution(m.getLinesContent(), c, pick);
    // Boş sonuçta satırlar da silinsin (son satır değilse)
    const range = lines.length || c.end + 1 >= m.getLineCount() ? lineRange(m, c.start + 1, c.end + 1) : new monaco.Range(c.start + 1, 1, c.end + 2, 1);
    ed.pushUndoStop();
    ed.executeEdits('sagent-conflict', [{ range, text: lines.join(m.getEOL()) }]);
    ed.pushUndoStop();
    renderConflicts();
    renderDiff();
  };

  const renderDebug = () => {
    const p = activeRef.current;
    const { breakpoints: bps, pausedAt: at } = cb.current;
    bpDecos.current?.set(
      (p ? (bps[p] ?? []) : []).map(line => ({
        range: new monaco.Range(line, 1, line, 1),
        options: { description: 'sagent-bp', glyphMarginClassName: 'debug-bp', stickiness: monaco.editor.TrackedRangeStickiness.NeverGrowsWhenTypingAtEdges },
      })),
    );
    pausedDeco.current?.set(
      p && at && samePath(at.file, p)
        ? [
            {
              range: new monaco.Range(at.line, 1, at.line, 1),
              options: { isWholeLine: true, className: 'debug-paused-line', glyphMarginClassName: 'debug-paused' },
            },
          ]
        : [],
    );
  };

  const toggleBreakpoint = (line: number) => {
    const p = activeRef.current;
    if (!p) return;
    const cur = cb.current.breakpoints[p] ?? [];
    cb.current.onBreakpoints(p, cur.includes(line) ? cur.filter(l => l !== line) : [...cur, line]);
  };

  /** Seçilen farkları kabul eder (tabana işler) ya da geri alır (içeriği tabana döndürür; dosya temizse kaydeder). */
  const settle = (pick: (h: LineHunk, i: number) => boolean, accept: boolean) => {
    const p = activeRef.current;
    const m = p ? modelOf(p) : null;
    const base = p ? bases.current.get(p) : undefined;
    if (!p || !m || !base) return;
    const cur = linesOf(m);
    const hs = diffLines(base, cur).filter(pick).reverse(); // sondan başa: önceki indeksler kaymaz
    if (accept) {
      bases.current.set(
        p,
        hs.reduce((b, h) => [...b.slice(0, h.a0), ...cur.slice(h.b0, h.b1), ...b.slice(h.a1)], base),
      );
    } else {
      const wasClean = !isDirty(p);
      applyDiskText(m, hs.reduce((c, h) => [...c.slice(0, h.b0), ...base.slice(h.a0, h.a1), ...c.slice(h.b1)], cur).join(m.getEOL()));
      if (wasClean) save();
    }
    renderDiff();
  };

  /** Ctrl+K: seçili satırların (ya da imleç satırının) üstünde talimat kutusu; sonuç satır içi fark olarak gelir. */
  const inlineEdit = () => {
    const ed = editor.current;
    const p = activeRef.current;
    const m = p ? modelOf(p) : null;
    if (!ed || !p || !m) return;
    if (closePrompt.current) {
      closePrompt.current();
      return;
    }
    const sel = ed.getSelection()!;
    const start = sel.startLineNumber;
    const end = Math.max(start, sel.endLineNumber - (sel.endColumn === 1 && sel.endLineNumber > start ? 1 : 0));
    const track = ed.createDecorationsCollection([{ range: lineRange(m, start, end), options: TRACK }]);
    let original: string | null = null; // son sonuçtan önceki metin (yeniden deneme / Esc için)
    let busy = false;

    const node = zoneNode('inline-edit');
    const input = document.createElement('input');
    input.className = 'inline-edit-input';
    input.placeholder = t('Ne değişsin? (Enter gönder · Esc kapat)');
    const hint = document.createElement('div');
    hint.className = 'inline-edit-hint';
    let zone = '';

    const replace = (text: string) => {
      const r = track.getRange(0)!;
      ed.pushUndoStop();
      ed.executeEdits('sagent-inline', [{ range: r, text }]);
      ed.pushUndoStop();
      track.set([{ range: lineRange(m, r.startLineNumber, r.startLineNumber + text.split('\n').length - 1), options: TRACK }]);
    };
    const revert = () => {
      if (original !== null) {
        replace(original);
        original = null;
      }
    };
    const close = () => {
      closePrompt.current = null;
      if (busy) window.sagentAPI.inlineEditStop();
      ed.changeViewZones(acc => acc.removeZone(zone));
      track.clear();
      renderDiff();
      ed.focus();
    };
    closePrompt.current = close;
    node.append(input, button('✕', close, t('Kapat (değişiklik farkta kalır)')), hint);
    ed.changeViewZones(acc => {
      zone = acc.addZone({ afterLineNumber: start - 1, heightInPx: 56, domNode: node });
    });

    input.addEventListener('keydown', async e => {
      e.stopPropagation(); // editörün kısayolları yazılanı yakalamasın
      if (e.key === 'Escape') {
        e.preventDefault();
        revert();
        close();
        return;
      }
      if (e.key !== 'Enter' || busy) return;
      e.preventDefault();
      const instruction = input.value.trim();
      if (!instruction) {
        // boş Enter: sonucu kabul et
        if (original === null) return;
        const r = track.getRange(0)!;
        settle(h => h.b0 < r.endLineNumber && Math.max(h.b1, h.b0 + 1) >= r.startLineNumber, true);
        close();
        return;
      }
      revert();
      const r = track.getRange(0)!;
      const last = m.getLineCount();
      busy = true;
      input.readOnly = true;
      hint.textContent = t('Düzenleniyor… (Esc iptal)');
      const res = await window.sagentAPI.inlineEdit({
        path: relPath(cb.current.root, p),
        language: m.getLanguageId(),
        before: m.getValueInRange(new monaco.Range(Math.max(1, r.startLineNumber - 60), 1, r.startLineNumber, 1)).slice(-6000),
        selection: m.getValueInRange(r),
        after: r.endLineNumber < last ? m.getValueInRange(lineRange(m, r.endLineNumber + 1, Math.min(last, r.endLineNumber + 30))).slice(0, 3000) : '',
        instruction,
      });
      busy = false;
      input.readOnly = false;
      if (closePrompt.current !== close) return; // bu arada kapatıldı
      if (res.error) {
        hint.textContent = res.error;
        return;
      }
      if (typeof res.text !== 'string') return;
      if (!bases.current.has(p)) bases.current.set(p, linesOf(m));
      original = m.getValueInRange(track.getRange(0)!);
      replace(res.text);
      input.value = '';
      hint.textContent = 'Enter: kabul · Esc: geri al · yeni talimat + Enter: yeniden dene';
      renderDiff();
    });
    requestAnimationFrame(() => input.focus());
  };

  const activate = (p: string | null) => {
    const ed = editor.current!;
    closePrompt.current?.();
    if (activeRef.current) views.current.set(activeRef.current, ed.saveViewState());
    ed.setModel(p ? modelOf(p) : null);
    zones.current = []; // görünüm bölgeleri model değişince silinir
    conflictZones.current = [];
    const vs = p && views.current.get(p);
    if (vs) ed.restoreViewState(vs);
    activeRef.current = p;
    if (p && hist.current.path !== p) hist.current = { path: p, base: '', prev: ed.getValue(), at: 0 };
    setActive(p);
    report();
    renderDiff();
    renderGutter();
    renderConflicts();
    renderDebug();
    if (p) requestAnimationFrame(() => ed.focus()); // panel bu karede gizli olabilir
  };

  /** Sağ grupta göster (Monaco aynı modeli iki editörde paylaşır). */
  const showRight = (p: string, at?: monaco.IRange) => {
    const ed = editor2.current!;
    ed.setModel(modelOf(p));
    setSplit(p);
    if (at) {
      ed.setSelection(at);
      ed.revealRangeInCenterIfOutsideViewport(at);
    }
    requestAnimationFrame(() => ed.focus());
  };

  /** Dosyayı sekme olarak yükler (etkinleştirmeden); açılamazsa null. */
  const load = async (path: string) => {
    const p = tabsRef.current.find(t => samePath(t.path, path))?.path ?? path;
    if (!modelOf(p) || isPreview(p)) {
      const res = await window.sagentAPI.readFile(p);
      if (res.error) {
        cb.current.onError(t('{0} açılamadı: {1}', baseName(p), res.error));
        return null;
      }
      if (!modelOf(p) || isPreview(p)) {
        // okurken ikinci kez açılmış olabilir
        modelOf(p)?.dispose(); // gözat penceresinin önizlemesi yerine gerçek sekme
        const m = monaco.editor.createModel(res.content, undefined, monaco.Uri.file(p));
        disk.current.set(p, { text: res.content, version: m.getAlternativeVersionId() });
        setTabs(ts => [...ts, { path: p, dirty: false, conflict: false }]);
      }
    }
    return p;
  };

  const open = async (path: string, at?: monaco.IRange) => {
    const p = await load(path);
    if (!p) return;
    if (groupRef.current === 2 && editor2.current) {
      showRight(p, at);
      return;
    }
    activate(p);
    if (at) {
      editor.current?.setSelection(at);
      editor.current?.revealRangeInCenterIfOutsideViewport(at);
    }
  };

  const dispose = (p: string) => {
    modelOf(p)?.dispose();
    disk.current.delete(p);
    views.current.delete(p);
    bases.current.delete(p);
  };

  const close = (p: string) => {
    if (isDirty(p) && !window.confirm(t('{0} kaydedilmedi. Değişiklikler atılsın mı?', baseName(p)))) return;
    const list = tabsRef.current;
    const i = list.findIndex(t => t.path === p);
    const rest = list.filter(t => t.path !== p);
    if (activeRef.current === p) {
      activeRef.current = null; // kapanan modelin görünüm durumu saklanmasın
      activate(rest[Math.min(i, rest.length - 1)]?.path ?? null);
    }
    if (split === p) setSplit(rest[Math.min(i, rest.length - 1)]?.path ?? null);
    dispose(p);
    setTabs(rest);
  };

  const closeAll = () => {
    const dirty = tabsRef.current.filter(t => isDirty(t.path));
    if (dirty.length && !window.confirm(t('Kaydedilmemiş dosyalar var ({0}). Değişiklikler atılsın mı?', dirty.map(t => baseName(t.path)).join(', '))))
      return false;
    activeRef.current = null;
    activate(null);
    tabsRef.current.forEach(t => dispose(t.path));
    disposePreviews();
    gitBase.current.clear();
    setTabs([]);
    setSplit(s => (s === false ? s : null));
    return true;
  };

  const save = async (p = activeRef.current) => {
    const m = p && modelOf(p);
    if (!p || !m) return;
    if (
      tabsRef.current.find(t => t.path === p)?.conflict &&
      !window.confirm(t('{0} bu arada diskte değişti (ajan ya da başka bir program). Senin sürümün üzerine yazılsın mı?', baseName(p)))
    )
      return;
    const text = m.getValue();
    const version = m.getAlternativeVersionId();
    const prev = disk.current.get(p);
    disk.current.set(p, { text, version }); // izleyiciden gelecek kendi değişikliğimizi yok say
    const res = await window.sagentAPI.writeFile(p, text);
    if (res.error) {
      if (prev) disk.current.set(p, prev);
      cb.current.onError(t('{0} kaydedilemedi: {1}', baseName(p), res.error));
      return;
    }
    patchTab(p, { dirty: isDirty(p), conflict: false });
  };

  const toggleSplit = () => {
    if (split !== false) {
      setSplit(false);
      setGroup(1);
      editor.current?.focus();
    } else {
      setSplit(activeRef.current);
      setGroup(2);
    }
  };

  useImperativeHandle(ref, () => ({
    open,
    closeAll,
    context,
    toggleSplit,
    async transform(path, fn) {
      const t = tabsRef.current.find(x => samePath(x.path, path));
      const m = t && modelOf(t.path);
      if (t && m) {
        const clean = !isDirty(t.path);
        applyDiskText(m, fn(m.getValue()));
        if (clean) await save(t.path);
        return null;
      }
      const res = await window.sagentAPI.readFile(path);
      return res.error ?? (await window.sagentAPI.writeFile(path, fn(res.content))).error ?? null;
    },
    applyCode(code) {
      const ed = editor.current;
      const m = ed?.getModel();
      const p = activeRef.current;
      if (!ed || !m || !p) return false;
      if (!bases.current.has(p)) bases.current.set(p, linesOf(m));
      ed.pushUndoStop();
      ed.executeEdits('sagent', [{ range: m.getFullModelRange(), text: code }]);
      ed.pushUndoStop();
      renderDiff();
      ed.focus();
      return true;
    },
    async review(files) {
      const ready: string[] = [];
      for (const f of files) {
        const p = await load(f.path);
        if (!p) continue;
        // Açıkken izlenen dosyanın tabanı zaten tur öncesinden; üzerine yazılmaz.
        // ponytail: yeni dosyada taban boş; geri al dosyayı silmez, boşaltır (silmek için Değişiklikler paneli).
        if (!bases.current.has(p)) bases.current.set(p, f.text ? f.text.split(/\r?\n/) : []);
        if (diffLines(bases.current.get(p)!, linesOf(modelOf(p)!)).length) ready.push(p);
        else bases.current.delete(p);
      }
      if (ready[0]) {
        activate(ready[0]);
        jump(1, 0);
      }
      return ready.length;
    },
  }));

  useEffect(() => {
    const ed = monaco.editor.create(box.current!, OPTIONS);
    editor.current = ed;
    decos.current = ed.createDecorationsCollection();
    gutter.current = ed.createDecorationsCollection();
    conflictDecos.current = ed.createDecorationsCollection();
    bpDecos.current = ed.createDecorationsCollection();
    pausedDeco.current = ed.createDecorationsCollection();
    ed.addCommand(monaco.KeyCode.F9, () => toggleBreakpoint(ed.getPosition()?.lineNumber ?? 1));
    const known = disk.current;
    ed.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyCode.KeyS, async () => {
      if (cb.current.formatOnSave) await ed.getAction('editor.action.formatDocument')?.run();
      save();
    });
    ed.addAction({
      id: 'sagent.mdPreview',
      label: t('Sagent: Markdown önizleme'),
      keybindings: [monaco.KeyMod.CtrlCmd | monaco.KeyMod.Shift | monaco.KeyCode.KeyV],
      run: () => setMdPreview(v => !v),
    });
    ed.addAction({
      id: 'sagent.inlineEdit',
      label: t('Sagent: Satır içi düzenle'),
      keybindings: [monaco.KeyMod.CtrlCmd | monaco.KeyCode.KeyK],
      run: inlineEdit,
    });
    let redraw: ReturnType<typeof setTimeout> | undefined,
      regutter: ReturnType<typeof setTimeout> | undefined,
      reblame: ReturnType<typeof setTimeout> | undefined;
    // Satır blame: imleç satırının sonunda soluk yazar · zaman · commit özeti (kaydedilmemiş metinle: --contents -).
    const blame = ed.createDecorationsCollection();
    let blameKey = '';
    const showBlame = async () => {
      const p = activeRef.current,
        m = ed.getModel(),
        line = ed.getPosition()?.lineNumber,
        r = cb.current.root;
      if (!p || !m || !line || !r) return;
      const key = `${p}:${line}:${m.getVersionId()}`;
      blameKey = key;
      const res = await window.sagentAPI.git(r, ['blame', '--porcelain', '-L', `${line},${line}`, '--contents', '-', '--', relPath(r, p)], m.getValue());
      if (blameKey !== key || !res.ok) return;
      const b = blameLine(res.out);
      const days = b && Math.floor((Date.now() - b.time) / 86_400_000);
      const text = !b
        ? t('Commit edilmemiş')
        : `${b.author}, ${days! < 1 ? t('bugün') : days! < 30 ? t('{0} gün önce', days) : new Date(b.time).toLocaleDateString()} · ${b.summary}`;
      const end = m.getLineMaxColumn(line);
      blame.set([
        {
          range: new monaco.Range(line, end, line, end),
          options: { showIfCollapsed: true, after: { content: `    ${text}`, inlineClassName: 'blame-ghost' } },
        },
      ]);
    };
    const nextEdit = new monaco.Emitter<void>();
    const subs = [
      nextEdit,
      ed.onDidChangeModelContent(() => {
        const p = activeRef.current;
        if (!p) return;
        // ponytail: her değişiklikte tam metin kopyası; çok büyük dosyada yavaşlarsa değişiklik olaylarından fark biriktir
        const h = hist.current,
          now = Date.now();
        if (now - h.at > 60_000) h.base = h.prev; // bir dakika sessizlik = yeni düzenleme oturumu
        h.prev = ed.getValue();
        h.at = now;
        if (bases.current.has(p)) {
          clearTimeout(redraw);
          redraw = setTimeout(renderDiff, 150);
        }
        clearTimeout(regutter);
        regutter = setTimeout(() => {
          renderGutter();
          renderConflicts();
          if (isMd(p)) setMdTick(n => n + 1);
        }, 250);
        // Satır eklenip silinince kesme noktaları dekorasyonla birlikte kayar
        const lines = [...new Set(bpDecos.current!.getRanges().map(r => r.startLineNumber))].sort((a, b) => a - b);
        if (lines.join() !== (cb.current.breakpoints[p] ?? []).join()) cb.current.onBreakpoints(p, lines);
      }),
      ed.onMouseDown(e => {
        if (e.target.type === monaco.editor.MouseTargetType.GUTTER_GLYPH_MARGIN && e.target.position) toggleBreakpoint(e.target.position.lineNumber);
      }),
      // Arka plandaki sekmeler de değişebilir (yeniden adlandırma, projede değiştir): kirli işareti her modelde.
      monaco.editor.onDidCreateModel(m =>
        m.onDidChangeContent(() => {
          const t = tabsRef.current.find(x => modelOf(x.path) === m);
          if (t) patchTab(t.path, { dirty: isDirty(t.path) });
        }),
      ),
      ed.onDidChangeCursorSelection(report),
      ed.onDidChangeCursorPosition(() => {
        blame.clear();
        blameKey = '';
        clearTimeout(reblame);
        reblame = setTimeout(showBlame, 400);
      }),
      ed.onDidFocusEditorText(() => setGroup(1)),
      // Tab önerisi: satır sonunda (ya da sadece kapanış karakterlerinden önce) yazmaya ara verince istenir.
      // Öneri yoksa ve dosyada yakın zamanda düzenleme yapıldıysa sonraki düzenleme tahmini (Monaco satır içi düzenleme görünümü).
      monaco.languages.registerInlineCompletionsProvider('*', {
        async provideInlineCompletions(m, pos, ctx, token) {
          const none = { items: [] };
          if (closePrompt.current) return none;
          const h = hist.current;
          const fim = ctx.includeInlineCompletions && cb.current.autocomplete && !/\w/.test(m.getLineContent(pos.lineNumber).slice(pos.column - 1));
          const nes =
            ctx.includeInlineEdits &&
            cb.current.nextEdit &&
            h.path === activeRef.current &&
            m === editor.current?.getModel() &&
            !!h.base &&
            h.base !== h.prev &&
            Date.now() - h.at < 60_000;
          if (!fim && !nes) return none;
          await new Promise(r => setTimeout(r, 300));
          if (token.isCancellationRequested) return none;
          if (fim) {
            const last = Math.min(m.getLineCount(), pos.lineNumber + 40);
            const prefix = m.getValueInRange(new monaco.Range(Math.max(1, pos.lineNumber - 100), 1, pos.lineNumber, pos.column)).slice(-6000);
            const suffix = m.getValueInRange(new monaco.Range(pos.lineNumber, pos.column, last, m.getLineMaxColumn(last))).slice(0, 2000);
            const t0 = performance.now();
            const res: { text: string; error?: string } = await window.sagentAPI.complete(prefix, suffix);
            if (res.error && res.error !== warned.current) {
              warned.current = res.error;
              cb.current.onError(res.error);
            }
            if (token.isCancellationRequested) return none;
            if (!res.error) recordTab('fim', { requests: 1, ms: performance.now() - t0 });
            if (res.text) return { items: [{ insertText: res.text, range: monaco.Range.fromPositions(pos) }] };
          }
          if (!nes) return none;
          // Bölge: imleç satırı ±10; bağlam: ±30 satır. Model yalnızca bölgeyi yeniden yazar.
          const n = m.getLineCount(),
            r0 = Math.max(1, pos.lineNumber - 10),
            r1 = Math.min(n, pos.lineNumber + 10);
          const c0 = Math.max(1, r0 - 20),
            c1 = Math.min(n, r1 + 20);
          const at = m.getOffsetAt(pos),
            start = m.getOffsetAt({ lineNumber: r0, column: 1 }),
            end = m.getOffsetAt({ lineNumber: r1, column: m.getLineMaxColumn(r1) });
          const text = m.getValue(),
            region = text.slice(start, end);
          const t0 = performance.now();
          const res: { text: string | null; error?: string } = await window.sagentAPI.predictEdit({
            path: relPath(cb.current.root, h.path),
            language: m.getLanguageId(),
            history: hunkText(h.base.split('\n'), text.split('\n')).slice(-3000),
            before: m.getValueInRange(new monaco.Range(c0, 1, r0, 1)),
            region: `${text.slice(start, at)}<|cursor|>${text.slice(at, end)}`,
            after: m.getValueInRange(new monaco.Range(r1, m.getLineMaxColumn(r1), c1, m.getLineMaxColumn(c1))),
          });
          if (res.error && res.error !== warned.current) {
            warned.current = res.error;
            cb.current.onError(res.error);
          }
          if (token.isCancellationRequested || res.text == null) return none;
          recordTab('nes', { requests: 1, ms: performance.now() - t0 });
          const e = minimalEdit(region.trimEnd(), res.text.trimEnd());
          // ponytail: büyük yeniden yazımlar atılır (model bölgeyi bozmuş olabilir); sınır ayar olursa Ayarlar'a taşı
          if (!e || e.text.length > 1500 || e.end - e.start > 1500 || e.text.split('\n').length > 15) return none;
          const range = monaco.Range.fromPositions(m.getPositionAt(start + e.start), m.getPositionAt(start + e.end));
          return { items: [{ insertText: e.text, range, isInlineEdit: true }] };
        },
        // Ölçüm; kabulde: yeni gelen tanımsız adlara tek seçenekli import, sonraki düzenleme hemen yeniden istenir (Tab ile ona atlanır)
        handleEndOfLifetime(_list, item, reason, life) {
          const kind = item.isInlineEdit ? 'nes' : 'fim',
            ok = reason.kind === monaco.languages.InlineCompletionEndOfLifeReasonKind.Accepted;
          if (life.shown || ok) recordTab(kind, { shown: 1, accepted: ok ? 1 : 0 });
          const m = editor.current?.getModel();
          if (!ok || !m || typeof item.insertText !== 'string' || !item.range) return;
          const s = monaco.Range.lift(item.range).getStartPosition(),
            lines = item.insertText.split('\n');
          autoImport(m, new monaco.Range(s.lineNumber, s.column, s.lineNumber + lines.length - 1, (lines.length > 1 ? 1 : s.column) + lines.at(-1)!.length));
          if (cb.current.nextEdit) setTimeout(() => nextEdit.fire(), 50);
        },
        onDidChangeInlineCompletions: nextEdit.event,
        disposeInlineCompletions() {},
      }),
      installLsp({ roots: () => cb.current.roots, open, onError: m => cb.current.onError(m) }),
    ];
    return () => {
      clearTimeout(redraw);
      clearTimeout(regutter);
      clearTimeout(reblame);
      subs.forEach(s => s.dispose());
      ed.dispose();
      monaco.editor.getModels().forEach(m => m.dispose());
      known.clear();
      editor.current = null;
    };
  }, []);

  // ponytail: sağ grup düz editör (Ctrl+S kaydeder); satır içi fark, git işaretleri, kesme noktaları ve Ctrl+K yalnız sol grupta.
  const splitOn = split !== false;
  useEffect(() => {
    if (!splitOn) return;
    const ed = monaco.editor.create(box2.current!, OPTIONS);
    editor2.current = ed;
    ed.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyCode.KeyS, () => {
      const p = tabsRef.current.find(t => modelOf(t.path) === ed.getModel())?.path;
      if (p) save(p);
    });
    const sub = ed.onDidFocusEditorText(() => setGroup(2));
    return () => {
      sub.dispose();
      ed.dispose();
      editor2.current = null;
    };
  }, [splitOn]);
  useEffect(() => {
    const ed = editor2.current;
    if (!ed || split === false) return;
    const m = split ? modelOf(split) : null;
    if (ed.getModel() !== m) {
      ed.setModel(m);
      if (m) requestAnimationFrame(() => ed.focus());
    }
  }, [split]);

  useEffect(renderDebug, [breakpoints, pausedAt?.file, pausedAt?.line]);

  // Vim tuşları yalnız sol grupta; mod ve : komut satırı editörün altındaki çubukta.
  const vimBar = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const ed = editor.current;
    if (!vim || !ed) return;
    let mode: { dispose(): void } | undefined,
      dead = false;
    import('monaco-vim').then(({ initVimMode, VimMode }) => {
      if (dead) return;
      (VimMode as any).Vim.defineEx('write', 'w', () => save());
      mode = initVimMode(ed, vimBar.current);
    });
    return () => {
      dead = true;
      mode?.dispose();
    };
  }, [vim]);

  useEffect(
    () =>
      window.sagentAPI.on('git-changed', () => {
        gitBase.current.clear();
        renderGutter();
      }),
    [],
  );

  // Ajan ya da başka bir program açık dosyayı değiştirdi: kaydedilmemiş değişiklik yoksa yeniden yükle.
  useEffect(
    () =>
      window.sagentAPI.on('fs-changed', async (paths: string[]) => {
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
            const tracking = cb.current.trackChanges || Date.now() - trackEnded.current < TRACK_GRACE_MS;
            if (tracking && !bases.current.has(p)) bases.current.set(p, linesOf(m));
            applyDiskText(m, res.content);
            disk.current.set(p, { text: res.content, version: m.getAlternativeVersionId() });
            patchTab(p, { dirty: false, conflict: false });
            if (p === activeRef.current) renderDiff();
          }
        }
      }),
    [],
  );

  const current = group === 2 && split !== false ? split : active;
  const pick = (p: string) => {
    onShow();
    if (group === 2 && editor2.current) showRight(p);
    else activate(p);
  };
  const fileTabs = tabs.map(tb => (
    <span
      key={tb.path}
      className="ftab"
      onAuxClick={e => {
        if (e.button === 1) close(tb.path);
      }}
    >
      <button className="tab" role="tab" aria-selected={shown && tb.path === current} onClick={() => pick(tb.path)} title={relPath(root, tb.path)}>
        {baseName(tb.path)}
        {tb.dirty && (
          <span className="dot" title={t('Kaydedilmedi')}>
            ●
          </span>
        )}
        {tb.conflict && (
          <span className="n w" title={t('Diskte değişti; kaydedersen üzerine yazılır')}>
            ⚠
          </span>
        )}
      </button>
      <button className="tx" onClick={() => close(tb.path)} title={t('Kapat')} aria-label={t('{0} kapat', baseName(tb.path))}>
        ✕
      </button>
    </span>
  ));

  return (
    <div className="editor">
      {tabsHost && createPortal(fileTabs, tabsHost)}
      {active && (diffCount > 0 || others.length > 0) && (
        <div className="edbar">
          <span className="sp">{diffCount ? t('Ajan bu dosyada {0} yeri değiştirdi', diffCount) : t('Bu dosyada incelenecek değişiklik kalmadı')}</span>
          {diffCount > 0 && (
            <>
              <button className="b xs ghost" onClick={() => jump(-1)} title={t('Önceki değişiklik')} aria-label={t('Önceki değişiklik')}>
                ‹
              </button>
              <button className="b xs ghost" onClick={() => jump(1)} title={t('Sonraki değişiklik')} aria-label={t('Sonraki değişiklik')}>
                ›
              </button>
              <button className="b xs ghost" onClick={() => settle(() => true, false)}>
                {t('Tümünü geri al')}
              </button>
              <button className="b xs" onClick={() => settle(() => true, true)}>
                {t('Tümünü kabul et')}
              </button>
            </>
          )}
          {others.length > 0 && (
            <button className="b xs ghost" onClick={nextFile} title={others.map(q => relPath(root, q)).join('\n')}>
              {t('Sonraki dosya (')}
              {others.length})
            </button>
          )}
        </div>
      )}
      <div className="edgroups">
        <div className={`edgroup ${splitOn && group === 1 ? 'focus' : ''}`}>
          {active && (
            <div className="edpath crumbs" title={active}>
              {relPath(root, active)
                .split(/[\\/]/)
                .map((s, i, all) =>
                  i < all.length - 1 ? (
                    <span key={i}>{s}</span>
                  ) : (
                    <button
                      key={i}
                      className="crumb"
                      onClick={() => {
                        editor.current?.focus();
                        editor.current?.getAction('editor.action.quickOutline')?.run();
                      }}
                      title={t('Dosyadaki semboller (Ctrl+Shift+O)')}
                    >
                      {s}
                    </button>
                  ),
                )}
              {isMd(active) && (
                <button
                  className={`edact ${mdPreview ? 'on' : ''}`}
                  aria-pressed={mdPreview}
                  onClick={() => setMdPreview(v => !v)}
                  title={t('Markdown önizleme (Ctrl+Shift+V)')}
                >
                  {t('Önizle')}
                </button>
              )}
              {/\.(html?|svg)$/i.test(active) && (
                <button
                  className="edact"
                  onClick={() => void window.sagentAPI.browserPreview(active)}
                  title={t('Tarayıcı panelinde canlı önizle: kaydettikçe yenilenir')}
                >
                  {t('Önizle')}
                </button>
              )}
            </div>
          )}
          <div className="edrow" style={{ display: active ? undefined : 'none' }}>
            <div className="editor-body" ref={box} />
            {/* ponytail: göreli resim yolları çözülmez, kaydırma eşlenmez; README'lerde gerekirse dosya köküne göre src çevir */}
            {mdPreview && isMd(active) && (
              <div className="md-preview assistant-text">
                <Markdown>{modelOf(active!)?.getValue() ?? ''}</Markdown>
              </div>
            )}
          </div>
          {vim && <div className="vim-bar" ref={vimBar} style={{ display: active ? undefined : 'none' }} />}
          {!active && (
            <div className="editor-empty">
              <div className="editor-empty-keys">
                {(
                  [
                    [t('Dosya aç'), 'Ctrl P'],
                    ['Terminal', 'Ctrl `'],
                    [t('Kaydet'), 'Ctrl S'],
                    [t('Satır içi düzenle'), 'Ctrl K'],
                    [t('Editörü böl'), 'Ctrl \\'],
                    [t('Projede ara'), 'Ctrl Shift F'],
                    ['Git', 'Ctrl Shift G'],
                  ] as const
                ).map(([label, keys]) => (
                  <React.Fragment key={label}>
                    <span>{label}</span>
                    <div>
                      {keys.split(' ').map(k => (
                        <kbd key={k}>{k}</kbd>
                      ))}
                    </div>
                  </React.Fragment>
                ))}
              </div>
            </div>
          )}
        </div>
        {splitOn && (
          <div className={`edgroup ${group === 2 ? 'focus' : ''}`}>
            <div className="edpath">
              <span className="sp" title={split || undefined}>
                {split ? relPath(root, split) : t('Bir sekme seç ya da Ctrl+P ile dosya aç')}
              </span>
              <button className="tx" onClick={toggleSplit} title={t('Bölmeyi kapat')} aria-label={t('Bölmeyi kapat')}>
                ✕
              </button>
            </div>
            <div className="editor-body" ref={box2} style={{ display: split ? 'block' : 'none' }} />
          </div>
        )}
      </div>
    </div>
  );
};
