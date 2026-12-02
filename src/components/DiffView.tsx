import React, { useEffect, useRef } from 'react';
import { monaco } from '../monaco';
import { baseName } from '../paths';
import { t } from '../i18n';

export interface DiffSpec {
  path: string;
  title: string;
  original: string;
  modified: string;
}

let seq = 0;

/** Salt okunur yan yana fark (Git paneli: index ↔ çalışma ağacı ya da HEAD ↔ index). */
export const DiffView: React.FC<{ spec: DiffSpec; onOpen: () => void; onClose: () => void }> = ({ spec, onOpen, onClose }) => {
  const box = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const ed = monaco.editor.createDiffEditor(box.current!, {
      automaticLayout: true,
      readOnly: true,
      originalEditable: false,
      fontFamily: "'JetBrains Mono', 'Cascadia Code', Consolas, monospace",
      fontSize: 13,
      minimap: { enabled: false },
      scrollBeyondLastLine: false,
    });
    // Dil uzantıdan çıkarılsın diye dosya adıyla; "inmemory" şeması LSP'ye eşitlenmez.
    const model = (text: string) => monaco.editor.createModel(text, undefined, monaco.Uri.parse(`inmemory://diff/${++seq}/${baseName(spec.path)}`));
    const original = model(spec.original),
      modified = model(spec.modified);
    ed.setModel({ original, modified });
    return () => {
      ed.dispose();
      original.dispose();
      modified.dispose();
    };
  }, [spec]);

  return (
    <div className="diff-view">
      <div className="editor-breadcrumb">
        <span className="editor-breadcrumb-path">{spec.title}</span>
        <span className="editor-diffbar">
          <button onClick={onOpen}>{t('Dosyayı aç')}</button>
          <button onClick={onClose} title={t('Kapat')}>
            ✕
          </button>
        </span>
      </div>
      <div className="editor-body" ref={box} />
    </div>
  );
};
