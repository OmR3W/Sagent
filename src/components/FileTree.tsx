import React, { useEffect, useMemo, useRef, useState } from 'react';
import type { FileItem } from '../types';
import type { Git } from '../hooks/useGit';
import type { GitFile } from '../text';
import { dirName, joinPath, pathKey, samePath } from '../paths';
import { t } from '../i18n';

interface Props {
  root: string;
  activeFile: string | null;
  contextFiles: string[];
  /** Ajanın değiştirdiği dosyalar: küçük harfli tam yol → sohbet adı (turuncu nokta). */
  marks: Map<string, string>;
  gitStatus: Git['status'];
  onOpen: (path: string) => void;
  onToggleContext: (path: string) => void;
}

/** Dosya türü simgesi: [kısa işaret, renk]. Özel adlar uzantıdan önce bakılır. */
const NAMES: Record<string, [string, string]> = {
  'package.json': ['N', '#e5707a'],
  'package-lock.json': ['N', '#e5707a'],
  '.gitignore': ['G', '#f08a80'],
  '.gitattributes': ['G', '#f08a80'],
  dockerfile: ['D', '#5ca8e6'],
  license: ['§', '#a2a5ad'],
  '.env': ['$', '#e8c547'],
};
const EXTS: Record<string, [string, string]> = {};
for (const [exts, icon] of [
  ['ts tsx mts cts', ['TS', '#5b9cf2']],
  ['js jsx mjs cjs', ['JS', '#e8c547']],
  ['json jsonc', ['{}', '#e8c547']],
  ['css scss sass less', ['#', '#b48ef0']],
  ['html htm vue svelte', ['<>', '#f0915c']],
  ['md mdx', ['MD', '#7ea6ff']],
  ['py pyi', ['PY', '#5b9bd5']],
  ['rs', ['RS', '#e0875a']],
  ['go', ['GO', '#5ccfe6']],
  ['c h', ['C', '#8fa8c8']],
  ['cpp cc cxx hpp hh', ['C+', '#8fa8c8']],
  ['cs', ['C#', '#9b7fd4']],
  ['java kt', ['J', '#e0875a']],
  ['php', ['P', '#8f93d9']],
  ['rb', ['RB', '#e5707a']],
  ['sh bash zsh bat cmd ps1', ['>_', '#5fca8c']],
  ['yml yaml toml ini env', ['⚙', '#a2a5ad']],
  ['png jpg jpeg gif svg webp ico bmp', ['▣', '#c38fda']],
  ['lock', ['⊘', '#6e717a']],
  ['txt log', ['≡', '#6e717a']],
  ['sql', ['DB', '#e8c547']],
] as const)
  for (const e of exts.split(' ')) EXTS[e] = icon as unknown as [string, string];

const fileIcon = (name: string): [string, string] => {
  const l = name.toLowerCase();
  return NAMES[l] ?? (l.startsWith('.env') ? NAMES['.env'] : (EXTS[l.slice(l.lastIndexOf('.') + 1)] ?? ['·', '#6e717a']));
};

/** Git durumu → harf (VS Code gibi): U izlenmeyen, A eklendi, M değişti, R taşındı, D silindi, ! çakışma. */
const gitCode = (f: GitFile) =>
  f.x === '?'
    ? 'U'
    : f.x === 'U' || f.y === 'U' || (f.x === f.y && 'AD'.includes(f.x))
      ? '!'
      : f.x === 'A'
        ? 'A'
        : f.x === 'R' || f.y === 'R'
          ? 'R'
          : f.x === 'D' || f.y === 'D'
            ? 'D'
            : 'M';
const RANK = 'UARDM!'; // klasör en ağır çocuğun rengini alır
const GIT_TITLE: Record<string, string> = { U: t('izlenmiyor'), A: t('eklendi'), M: t('değişti'), R: t('taşındı'), D: t('silindi'), '!': t('çakışma') };

const sortItems = (items: FileItem[]) =>
  items.filter(f => f.name !== '.git').sort((a, b) => (a.isDirectory === b.isDirectory ? a.name.localeCompare(b.name) : a.isDirectory ? -1 : 1));

/** Proje ağacı: klasörler açıldıkça yüklenir; diskteki değişiklikler (ajan, terminal) izleyiciyle yansır. */
export const FileTree: React.FC<Props> = ({ root, activeFile, contextFiles, marks, gitStatus, onOpen, onToggleContext }) => {
  const [children, setChildren] = useState<Record<string, FileItem[]>>({});
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  const loaded = useRef(children);
  loaded.current = children;

  const load = async (dir: string) => {
    const res = await window.sagentAPI.listDir(dir);
    setChildren(c => {
      if (!Array.isArray(res)) {
        const { [dir]: _, ...rest } = c;
        return rest;
      } // klasör silinmiş
      return { ...c, [dir]: sortItems(res) };
    });
  };

  useEffect(() => {
    setChildren({});
    setExpanded(new Set());
    load(root);
  }, [root]);

  useEffect(
    () =>
      window.sagentAPI.on('fs-changed', (paths: string[]) => {
        const dirs = new Set(paths.map(p => dirName(p).toLowerCase()));
        for (const d of Object.keys(loaded.current)) if (dirs.has(d.toLowerCase())) load(d);
      }),
    [],
  );

  const toggle = (dir: string) => {
    const next = new Set(expanded);
    if (next.has(dir)) next.delete(dir);
    else {
      next.add(dir);
      if (!children[dir]) load(dir);
    }
    setExpanded(next);
  };

  // Dosya ve üst klasörleri → git harfi (anahtar: pathKey).
  const git = useMemo(() => {
    const m = new Map<string, string>();
    if (!gitStatus) return m;
    const top = pathKey(gitStatus.top);
    for (const f of gitStatus.files) {
      const code = gitCode(f);
      let k = pathKey(joinPath(gitStatus.top, f.path));
      m.set(k, code);
      while ((k = k.slice(0, k.lastIndexOf('/'))).length > top.length) {
        if (RANK.indexOf(m.get('d:' + k) ?? 'U') <= RANK.indexOf(code)) m.set('d:' + k, code);
        else break;
      }
    }
    return m;
  }, [gitStatus]);

  const keys = [...marks.keys()];
  const render = (dir: string): React.ReactNode =>
    children[dir]?.map(f => {
      const p = joinPath(dir, f.name),
        lp = pathKey(p);
      if (f.isDirectory) {
        const open = expanded.has(p);
        const inside = keys.some(k => k.startsWith(lp) && k[lp.length] === '/');
        const g = git.get('d:' + lp);
        return (
          <React.Fragment key={p}>
            <button
              className={`fbtn dir${g ? ` g${RANK.indexOf(g)}` : ''}`}
              aria-expanded={open}
              onClick={() => toggle(p)}
              title={inside ? t('{0}: içinde ajanın değiştirdiği dosyalar var', f.name) : p}
            >
              <span className="chev">›</span>
              <span className="tt">{f.name}</span>
              {inside && <i className="ic wait" aria-hidden="true" />}
            </button>
            {open && <div className="tree">{render(p)}</div>}
          </React.Fragment>
        );
      }
      const mark = marks.get(lp);
      const g = git.get(lp);
      const [glyph, color] = fileIcon(f.name);
      const inContext = contextFiles.some(c => samePath(c, p));
      return (
        <div key={p} className="sitem">
          <button
            className={`ses ${activeFile && samePath(activeFile, p) ? 'on' : ''}${g ? ` g${RANK.indexOf(g)}` : ''}`}
            onClick={() => onOpen(p)}
            title={mark ? t('"{0}" sohbeti değiştirdi; commit edilmedi', mark) : g ? `${p} · ${GIT_TITLE[g]}` : p}
          >
            <span className="fi" style={{ color }} aria-hidden="true">
              {glyph}
            </span>
            <span className="tt">{f.name}</span>
            {g && (
              <span className="gs" aria-label={GIT_TITLE[g]}>
                {g}
              </span>
            )}
            {mark && (
              <>
                <i className="ic wait" aria-hidden="true" />
                <span className="sr">
                  {mark} {t('sohbeti değiştirdi')}
                </span>
              </>
            )}
          </button>
          <button
            className={`tx fctx ${inContext ? 'on' : ''}`}
            onClick={() => onToggleContext(p)}
            title={inContext ? t('Sohbet bağlamından çıkar') : t('Sohbete ekle (@)')}
            aria-pressed={inContext}
          >
            @
          </button>
        </div>
      );
    });

  return <>{render(root)}</>;
};
