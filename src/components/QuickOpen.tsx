import React, { useEffect, useMemo, useState } from 'react';
import { baseName, dirName, joinPath, rankFiles } from '../paths';

interface Props {
  root: string;
  onOpen: (path: string) => void;
  onClose: () => void;
}

/** Ctrl+P: proje dosyalarında ada göre ara ve aç. */
export const QuickOpen: React.FC<Props> = ({ root, onOpen, onClose }) => {
  const [files, setFiles] = useState<string[]>([]);
  const [query, setQuery] = useState('');
  const [sel, setSel] = useState(0);

  useEffect(() => { window.sagentAPI.listFiles(root).then(setFiles); }, [root]);
  const matches = useMemo(() => rankFiles(files, query), [files, query]);

  const pick = (rel: string) => { onClose(); onOpen(joinPath(root, rel)); };

  const onKey = (e: React.KeyboardEvent) => {
    if (e.key === 'ArrowDown') { e.preventDefault(); setSel(i => Math.min(i + 1, matches.length - 1)); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); setSel(i => Math.max(i - 1, 0)); }
    else if (e.key === 'Enter' && matches[sel]) { e.preventDefault(); pick(matches[sel]); }
    else if (e.key === 'Escape') { e.preventDefault(); onClose(); }
  };

  return (
    <div className="quick-open-overlay" onMouseDown={onClose}>
      <div className="quick-open" onMouseDown={e => e.stopPropagation()}>
        <input
          autoFocus
          className="quick-open-input"
          value={query}
          onChange={e => { setQuery(e.target.value); setSel(0); }}
          onKeyDown={onKey}
          placeholder="Dosya adı yaz…"
          spellCheck={false}
        />
        <div className="quick-open-list">
          {matches.map((f, i) => (
            <div
              key={f}
              className={`quick-open-item ${i === sel ? 'quick-open-item--active' : ''}`}
              onMouseEnter={() => setSel(i)}
              onMouseDown={() => pick(f)}
            >
              <span>{baseName(f)}</span>
              <span className="quick-open-dir">{dirName(f)}</span>
            </div>
          ))}
          {!matches.length && <div className="quick-open-empty">{files.length ? 'Eşleşen dosya yok' : 'Yükleniyor…'}</div>}
        </div>
      </div>
    </div>
  );
};
