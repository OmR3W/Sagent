import React, { useEffect, useRef, useState } from 'react';
import type { FileItem } from '../types';
import { dirName, joinPath, samePath } from '../paths';

interface Props {
  root: string;
  activeFile: string | null;
  contextFiles: string[];
  onOpen: (path: string) => void;
  onToggleContext: (path: string) => void;
}

const sortItems = (items: FileItem[]) =>
  items.filter(f => f.name !== '.git').sort((a, b) => (a.isDirectory === b.isDirectory ? a.name.localeCompare(b.name) : a.isDirectory ? -1 : 1));

/** Proje ağacı: klasörler açıldıkça yüklenir; diskteki değişiklikler (ajan, terminal) izleyiciyle yansır. */
export const FileTree: React.FC<Props> = ({ root, activeFile, contextFiles, onOpen, onToggleContext }) => {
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

  const render = (dir: string, depth: number): React.ReactNode =>
    children[dir]?.map(f => {
      const p = joinPath(dir, f.name);
      const open = expanded.has(p);
      const inContext = contextFiles.some(c => samePath(c, p));
      return (
        <React.Fragment key={p}>
          <div
            className={`tree-item ${activeFile && samePath(activeFile, p) ? 'tree-item--active' : ''}`}
            style={{ paddingLeft: 8 + depth * 12 }}
            onClick={() => (f.isDirectory ? toggle(p) : onOpen(p))}
            title={p}
          >
            <span className="tree-twisty">{f.isDirectory ? (open ? '▾' : '▸') : ''}</span>
            <span className={`tree-name ${f.isDirectory ? 'tree-name--dir' : ''}`}>{f.name}</span>
            {!f.isDirectory && (
              <button
                className={`tree-context ${inContext ? 'tree-context--on' : ''}`}
                onClick={e => { e.stopPropagation(); onToggleContext(p); }}
                title={inContext ? 'Sohbet bağlamından çıkar' : 'Sohbete ekle (@)'}
              >
                @
              </button>
            )}
          </div>
          {f.isDirectory && open && render(p, depth + 1)}
        </React.Fragment>
      );
    });

  return <div className="tree">{render(root, 0)}</div>;
};
