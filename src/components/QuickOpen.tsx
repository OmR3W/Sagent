import React, { useEffect, useMemo, useState } from 'react';
import { baseName, dirName, rankFiles } from '../paths';
import { listWorkspaceFiles } from '../hooks/useProject';
import { fold } from '../text';
import { t } from '../i18n';

export interface PaletteCommand {
  label: string;
  keys?: string;
  run: () => void;
}

interface Props {
  /** Çalışma alanı kökleri (ilki ana klasör); boşsa yalnız komutlar. */
  roots: string[];
  /** "> " ile başlarsa komut paleti olarak açılır (Ctrl+Shift+P). */
  initial: string;
  commands: PaletteCommand[];
  onOpen: (path: string) => void;
  onClose: () => void;
}

/** Ctrl+P: proje dosyalarında ada göre ara ve aç. ">" ile başlayan sorgu komutlarda arar (VS Code gibi). */
export const QuickOpen: React.FC<Props> = ({ roots, initial, commands, onOpen, onClose }) => {
  const [files, setFiles] = useState<Map<string, string>>(new Map());
  const root = roots[0];
  const [query, setQuery] = useState(initial);
  const [sel, setSel] = useState(0);
  const cmdMode = query.startsWith('>');

  useEffect(() => {
    if (roots.length) listWorkspaceFiles(roots).then(setFiles);
  }, [roots.join('\n')]);
  const fileHits = useMemo(() => (cmdMode || !root ? [] : rankFiles([...files.keys()], query)), [files, query, cmdMode, root]);
  const cmdHits = useMemo(() => {
    if (!cmdMode) return [];
    const words = fold(query.slice(1)).split(/\s+/).filter(Boolean);
    return commands.filter(c => {
      const l = fold(c.label);
      return words.every(w => l.includes(w));
    });
  }, [commands, query, cmdMode]);
  const count = cmdMode ? cmdHits.length : fileHits.length;

  const pick = (i: number) => {
    onClose();
    if (cmdMode) cmdHits[i].run();
    else onOpen(files.get(fileHits[i])!);
  };

  const onKey = (e: React.KeyboardEvent) => {
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      setSel(i => Math.min(i + 1, count - 1));
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setSel(i => Math.max(i - 1, 0));
    } else if (e.key === 'Enter' && sel < count) {
      e.preventDefault();
      pick(sel);
    } else if (e.key === 'Escape') {
      e.preventDefault();
      onClose();
    }
  };

  const row = (key: string, i: number, main: React.ReactNode, side?: React.ReactNode) => (
    <div
      key={key}
      className={`quick-open-item ${i === sel ? 'quick-open-item--active' : ''}`}
      onMouseEnter={() => setSel(i)}
      onMouseDown={() => pick(i)}
      ref={i === sel ? el => el?.scrollIntoView({ block: 'nearest' }) : undefined}
    >
      <span>{main}</span>
      {side && <span className="quick-open-dir">{side}</span>}
    </div>
  );

  return (
    <div className="quick-open-overlay" onMouseDown={onClose}>
      <div className="quick-open" onMouseDown={e => e.stopPropagation()}>
        <input
          autoFocus
          className="quick-open-input"
          value={query}
          onChange={e => {
            setQuery(e.target.value);
            setSel(0);
          }}
          onKeyDown={onKey}
          placeholder={root ? t('Dosya adı yaz… (> ile komutlar)') : t('> Komut yaz…')}
          aria-label={cmdMode ? t('Komut ara') : t('Dosya ara')}
          spellCheck={false}
        />
        <div className="quick-open-list" role="listbox">
          {cmdMode ? cmdHits.map((c, i) => row(c.label, i, c.label, c.keys)) : fileHits.map((f, i) => row(f, i, baseName(f), dirName(f)))}
          {!count && (
            <div className="quick-open-empty">
              {cmdMode
                ? t('Eşleşen komut yok')
                : !root
                  ? t('Dosya aramak için bir klasör aç; komutlar için > yaz')
                  : files.size
                    ? t('Eşleşen dosya yok')
                    : t('Yükleniyor…')}
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
