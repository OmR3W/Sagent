import React, { useEffect, useRef, useState } from 'react';
import type { FileItem } from '../types';
import { dirName, joinPath, pathKey, samePath } from '../paths';

interface Props {
  root: string;
  activeFile: string | null;
  contextFiles: string[];
  /** Ajanın değiştirdiği dosyalar: küçük harfli tam yol → sohbet adı (turuncu nokta). */
  marks: Map<string, string>;
  onOpen: (path: string) => void;
  onToggleContext: (path: string) => void;
}

const sortItems = (items: FileItem[]) =>
  items.filter(f => f.name !== '.git').sort((a, b) => (a.isDirectory === b.isDirectory ? a.name.localeCompare(b.name) : a.isDirectory ? -1 : 1));

/** Proje ağacı: klasörler açıldıkça yüklenir; diskteki değişiklikler (ajan, terminal) izleyiciyle yansır. */
export const FileTree: React.FC<Props> = ({ root, activeFile, contextFiles, marks, onOpen, onToggleContext }) => {
  const [children, setChildren] = useState<Record<string, FileItem[]>>({});
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  const loaded = useRef(children);
  loaded.current = children;

  const load = async (dir: string) => {
    const res = await window.sagentAPI.listDir(dir);
    setChildren(c => {
      if (!Array.isArray(res)) { const { [dir]: _, ...rest } = c; return rest; } // klasör silinmiş
      return { ...c, [dir]: sortItems(res) };
    });
  };

  useEffect(() => {
    setChildren({});
    setExpanded(new Set());
    load(root);
  }, [root]);

  useEffect(() => window.sagentAPI.on('fs-changed', (paths: string[]) => {
    const dirs = new Set(paths.map(p => dirName(p).toLowerCase()));
    for (const d of Object.keys(loaded.current)) if (dirs.has(d.toLowerCase())) load(d);
  }), []);

  const toggle = (dir: string) => {
    const next = new Set(expanded);
    if (next.has(dir)) next.delete(dir);
    else { next.add(dir); if (!children[dir]) load(dir); }
    setExpanded(next);
  };

  const keys = [...marks.keys()];
  const render = (dir: string): React.ReactNode =>
    children[dir]?.map(f => {
      const p = joinPath(dir, f.name), lp = pathKey(p);
      if (f.isDirectory) {
        const open = expanded.has(p);
        const inside = keys.some(k => k.startsWith(lp) && k[lp.length] === '/');
        return (
          <React.Fragment key={p}>
            <button className="fbtn dir" aria-expanded={open} onClick={() => toggle(p)} title={inside ? `${f.name}: içinde ajanın değiştirdiği dosyalar var` : p}>
              <span className="chev">›</span><span className="tt">{f.name}</span>{inside && <i className="ic wait" aria-hidden="true" />}
            </button>
            {open && <div className="tree">{render(p)}</div>}
          </React.Fragment>
        );
      }
      const mark = marks.get(lp);
      const inContext = contextFiles.some(c => samePath(c, p));
      return (
        <div key={p} className="sitem">
          <button className={`ses ${activeFile && samePath(activeFile, p) ? 'on' : ''}`} onClick={() => onOpen(p)} title={mark ? `"${mark}" sohbeti değiştirdi; commit edilmedi` : p}>
            <span className="tt">{f.name}</span>
            {mark && <><i className="ic wait" aria-hidden="true" /><span className="sr">{mark} sohbeti değiştirdi</span></>}
          </button>
          <button
            className={`tx fctx ${inContext ? 'on' : ''}`}
            onClick={() => onToggleContext(p)}
            title={inContext ? 'Sohbet bağlamından çıkar' : 'Sohbete ekle (@)'}
            aria-pressed={inContext}
          >
            @
          </button>
        </div>
      );
    });

  return <>{render(root)}</>;
};
