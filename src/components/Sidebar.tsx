import React, { useEffect, useState } from 'react';
import type { SessionHit, SessionSummary } from '../types';
import { baseName, samePath } from '../paths';
import { FileTree } from './FileTree';
import type { Git } from '../hooks/useGit';
import { t } from '../i18n';

export type SideTab = 'chats' | 'files' | 'search' | 'git' | 'tests';

interface SidebarProps {
  tab: SideTab;
  onTab: (tab: SideTab) => void;
  /** Sekme ipucundaki kısayollar (kullanıcı değiştirebilir). */
  keys: Partial<Record<SideTab, string>>;
  /** Ara ve Git panelleri: gizliyken de bağlı kalır (sonuçlar, commit mesajı kaybolmasın). */
  search: React.ReactNode;
  git: React.ReactNode;
  tests: React.ReactNode;
  gitCount: number;
  sessions: SessionSummary[];
  /** Klasör ağacının kökleri: eklenen klasörler, açık klasör ve sohbeti olan klasörler. */
  folders: string[];
  currentSessionId: string | null;
  /** Çalışan (run) ya da onay bekleyen (ask) sohbetler. */
  busy: Record<string, 'run' | 'ask'>;
  root: string | null;
  activeFile: string | null;
  contextFiles: string[];
  /** Ajanın değiştirdiği, henüz commit edilmemiş dosyalar: küçük harfli tam yol → sohbet adı. */
  marks: Map<string, string>;
  /** Dosya ağacındaki git durum renkleri. */
  gitStatus: Git['status'];
  onSelectSession: (id: string) => void;
  onDeleteSession: (id: string) => void;
  /** Arama sonucu: sohbeti açar, index'teki mesaja gider (-1 = yalnız başlık eşleşti). */
  onOpenHit: (id: string, index: number, query: string) => void;
  onNewChat: (folder?: string) => void;
  onNewWorktreeChat: () => void;
  onAddFolder: () => void;
  /** Çalışma alanına eklenen ek klasörler (dosya sekmesinde ana klasörün altında). */
  extraRoots: string[];
  onAddRoot: () => void;
  onRemoveRoot: (dir: string) => void;
  onOpenFile: (path: string) => void;
  onToggleContext: (path: string) => void;
  onSettings: () => void;
  onShortcuts: () => void;
}

const PLUS = (
  <svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="1.6" aria-hidden="true">
    <path d="M8 3v10M3 8h10" />
  </svg>
);
const BRANCH = (
  <svg viewBox="0 0 16 16" width="15" height="15" fill="none" stroke="currentColor" strokeWidth="1.6" aria-hidden="true">
    <circle cx="4" cy="3.5" r="1.8" />
    <circle cx="4" cy="12.5" r="1.8" />
    <circle cx="12" cy="5" r="1.8" />
    <path d="M4 5.3v5.4M12 6.8c0 3.2-8 1.6-8 3.9" />
  </svg>
);
const SHOW = 5; // klasör başına ilk 5 sohbet, kalanı "n sohbet daha"

const ago = (iso: string) => {
  const m = Math.round((Date.now() - new Date(iso).getTime()) / 60000);
  return m < 1 ? t('şimdi') : m < 60 ? t('{0} dk', m) : m < 1440 ? t('{0} sa', Math.round(m / 60)) : t('{0} gün', Math.round(m / 1440));
};

export const Sidebar: React.FC<SidebarProps> = ({
  tab,
  onTab,
  keys,
  search,
  git,
  tests,
  gitCount,
  sessions,
  folders,
  currentSessionId,
  busy,
  root,
  activeFile,
  contextFiles,
  marks,
  gitStatus,
  onSelectSession,
  onDeleteSession,
  onOpenHit,
  onNewChat,
  onNewWorktreeChat,
  onAddFolder,
  extraRoots,
  onAddRoot,
  onRemoveRoot,
  onOpenFile,
  onToggleContext,
  onSettings,
  onShortcuts,
}) => {
  const [query, setQuery] = useState('');
  const [results, setResults] = useState<SessionHit[] | null>(null);
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set());
  const [more, setMore] = useState<Set<string>>(new Set());
  // Yazmayı bitirince ara; oturumlar değişince (kayıt, silme) sonuçlar tazelenir.
  useEffect(() => {
    if (!query.trim()) {
      setResults(null);
      return;
    }
    let live = true;
    const t = setTimeout(
      () =>
        window.sagentAPI.searchSessions(query).then((r: SessionHit[]) => {
          if (live) setResults(r);
        }),
      200,
    );
    return () => {
      live = false;
      clearTimeout(t);
    };
  }, [query, sessions]);

  const flip = (set: Set<string>, key: string) => {
    const n = new Set(set);
    if (!n.delete(key)) n.add(key);
    return n;
  };

  const row = (s: SessionSummary) => {
    const b = busy[s.id];
    const why = b === 'ask' ? t('Seni bekliyor: izin ya da cevap') : b === 'run' ? t('Çalışıyor') : '';
    return (
      <div key={s.id} className="sitem">
        <button
          className={`ses ${b === 'ask' ? 'wait' : ''} ${s.id === currentSessionId ? 'on' : ''}`}
          onClick={() => onSelectSession(s.id)}
          title={why || s.title}
        >
          <span className="tt">{s.title}</span>
          {b ? (
            <>
              <i className={`ic ${b === 'ask' ? 'wait' : 'run'}`} aria-hidden="true" />
              <span className="sr">{why}</span>
            </>
          ) : (
            <time>{ago(s.updatedAt)}</time>
          )}
        </button>
        <button className="tx sdel" onClick={() => onDeleteSession(s.id)} title={t('Sohbeti sil')} aria-label={t('{0} sohbetini sil', s.title)}>
          ✕
        </button>
      </div>
    );
  };

  // Klasörler son hareket sırasıyla (sohbetler zaten yeniden eskiye gelir); sohbetsiz klasörler sonda.
  const groups = folders.map(f => ({ key: f, name: baseName(f), title: f, chats: sessions.filter(s => s.project && samePath(s.project, f)) }));
  groups.sort((a, b) => (b.chats[0]?.updatedAt ?? '').localeCompare(a.chats[0]?.updatedAt ?? ''));
  const loose = sessions.filter(s => !s.project);
  if (loose.length) groups.push({ key: '', name: t('Klasörsüz'), title: t('Klasör bilgisi olmayan eski sohbetler'), chats: loose });

  const tree = groups.map(g => {
    const open = !collapsed.has(g.key);
    const waits = g.chats.filter(s => busy[s.id] === 'ask').length;
    const agg = open ? null : waits ? (
      <>
        <i className="ic wait" aria-hidden="true" />
        {waits}
        <span className="sr"> {t('sohbet seni bekliyor')}</span>
      </>
    ) : g.chats.some(s => busy[s.id]) ? (
      <>
        <i className="ic run" aria-hidden="true" />
        <span className="sr">{t('Çalışan sohbet var')}</span>
      </>
    ) : (
      g.chats.length || null
    );
    const shown = more.has(g.key) ? g.chats : g.chats.slice(0, SHOW);
    const current = !!root && !!g.key && samePath(g.key, root);
    return (
      <div key={g.key || '-'} className="fold">
        <div className="fhead">
          <button
            className={`fbtn ${current ? 'cur' : ''}`}
            aria-expanded={open}
            onClick={() => setCollapsed(c => flip(c, g.key))}
            title={current ? t('{0} (açık klasör)', g.title) : g.title}
          >
            <span className="chev">›</span>
            <span className="tt">{g.name}</span>
            <span className="agg">{agg}</span>
          </button>
          {g.key && (
            <button
              className="ib fadd"
              onClick={() => onNewChat(g.key)}
              title={t('{0} klasöründe yeni sohbet', g.name)}
              aria-label={t('{0} klasöründe yeni sohbet', g.name)}
            >
              {PLUS}
            </button>
          )}
        </div>
        {open && (
          <div className="tree">
            {shown.map(row)}
            {g.chats.length > shown.length && (
              <button className="more" onClick={() => setMore(m => flip(m, g.key))}>
                {g.chats.length - shown.length} {t('sohbet daha')}
              </button>
            )}
            {!g.chats.length && (
              <button className="more" onClick={() => onNewChat(g.key)}>
                {t('Bu klasörde sohbet başlat')}
              </button>
            )}
          </div>
        )}
      </div>
    );
  });

  const tabs: [SideTab, string, string][] = [
    ['chats', t('Sohbet'), ''],
    ['files', t('Dosya'), keys.files ?? ''],
    ['search', t('Ara'), keys.search ?? ''],
    ['git', 'Git', keys.git ?? ''],
    ['tests', 'Test', ''],
  ];

  return (
    <>
      <div className="tabs" role="tablist">
        {tabs.map(([k, label, key]) => (
          <button
            key={k}
            className="tab"
            role="tab"
            aria-selected={tab === k}
            onClick={() => onTab(k)}
            title={key || undefined}
            ref={el => {
              if (el && tab === k) el.scrollIntoView({ block: 'nearest', inline: 'nearest' });
            }}
          >
            {label}
            {k === 'git' && gitCount > 0 && <span className="n w">{gitCount}</span>}
          </button>
        ))}
      </div>

      <div className="sview" hidden={tab !== 'chats'}>
        <div className="sbox">
          <label className="search">
            <svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="1.6" aria-hidden="true">
              <circle cx="7" cy="7" r="4.5" />
              <path d="m10.5 10.5 3.5 3.5" />
            </svg>
            <input
              type="search"
              placeholder={t('Sohbetlerde ara')}
              aria-label={t('Sohbetlerde ara')}
              value={query}
              onChange={e => setQuery(e.target.value)}
              onKeyDown={e => {
                if (e.key === 'Escape' && query) {
                  e.preventDefault();
                  setQuery('');
                }
              }}
            />
          </label>
        </div>
        <div className="navs">
          <button className="row" onClick={() => onNewChat()}>
            {PLUS}
            <span className="tt">{t('Yeni sohbet')}</span>
            <kbd>{t('Ctrl N')}</kbd>
          </button>
          {root && (
            <button
              className="row"
              onClick={onNewWorktreeChat}
              title={t('Projenin ayrı bir kopyasında (git worktree) çalışır; paralel ajanlar birbirine dokunmaz')}
            >
              {BRANCH}
              <span className="tt">{t("Worktree'de yeni sohbet")}</span>
            </button>
          )}
        </div>
        <nav className="list" aria-label={t('Sohbetler')}>
          {results ? (
            <>
              <div className="lhead">
                <span>{t('Arama sonuçları')}</span>
              </div>
              {!results.length && <p className="lempty">{t('Eşleşen sohbet yok.')}</p>}
              {results.map(r => (
                <div key={r.id} className="hit">
                  <button className={`ses ${currentSessionId === r.id ? 'on' : ''}`} onClick={() => onOpenHit(r.id, r.hits[0]?.index ?? -1, query)}>
                    <span className="tt">{r.title}</span>
                    {r.count > 0 && (
                      <time>
                        {r.count} {t('mesaj')}
                      </time>
                    )}
                  </button>
                  {r.hits.map(h => (
                    <button key={h.index} className="hitline" onClick={() => onOpenHit(r.id, h.index, query)}>
                      {h.before}
                      <mark>{h.match}</mark>
                      {h.after}
                    </button>
                  ))}
                </div>
              ))}
            </>
          ) : (
            <>
              <div className="lhead">
                <span>{t('Klasörler')}</span>
                <button className="ib" onClick={onAddFolder} title={t('Klasör ekle ve aç')} aria-label={t('Klasör ekle')}>
                  {PLUS}
                </button>
              </div>
              {tree.length ? tree : <p className="lempty">{t('Bir klasör ekle; sohbetler o klasörün altında toplanır.')}</p>}
            </>
          )}
        </nav>
      </div>

      <div className={`sview ${extraRoots.length ? 'sview--multi' : ''}`} hidden={tab !== 'files'}>
        {root ? (
          <>
            <div className="lhead lhead--files" title={root}>
              <span className="tt">{baseName(root)}</span>
              <button className="ib" onClick={onAddRoot} title={t('Çalışma alanına klasör ekle')} aria-label={t('Çalışma alanına klasör ekle')}>
                {PLUS}
              </button>
              <button className="ib" onClick={onAddFolder} title={t('Başka klasör aç')} aria-label={t('Başka klasör aç')}>
                ⇄
              </button>
            </div>
            <nav className="list ftree" aria-label={t('Dosyalar')}>
              <FileTree
                root={root}
                activeFile={activeFile}
                contextFiles={contextFiles}
                marks={marks}
                gitStatus={gitStatus}
                onOpen={onOpenFile}
                onToggleContext={onToggleContext}
              />
            </nav>
            {extraRoots.map(d => (
              <React.Fragment key={d}>
                <div className="lhead lhead--files" title={d}>
                  <span className="tt">{baseName(d)}</span>
                  <button
                    className="ib"
                    onClick={() => onRemoveRoot(d)}
                    title={t('Çalışma alanından çıkar (klasör silinmez)')}
                    aria-label={t('{0} klasörünü çalışma alanından çıkar', baseName(d))}
                  >
                    ✕
                  </button>
                </div>
                <nav className="list ftree" aria-label={t('{0} dosyaları', baseName(d))}>
                  <FileTree
                    root={d}
                    activeFile={activeFile}
                    contextFiles={contextFiles}
                    marks={marks}
                    gitStatus={null}
                    onOpen={onOpenFile}
                    onToggleContext={onToggleContext}
                  />
                </nav>
              </React.Fragment>
            ))}
          </>
        ) : (
          <p className="lempty">
            <button className="b" onClick={onAddFolder}>
              {t('Proje klasörü aç')}
            </button>
          </p>
        )}
      </div>

      {(['search', 'git', 'tests'] as const).map(k => (
        <div key={k} className="sview spane" hidden={tab !== k}>
          {root ? (
            { search, git, tests }[k]
          ) : (
            <p className="lempty">
              <button className="b" onClick={onAddFolder}>
                {t('Proje klasörü aç')}
              </button>
            </p>
          )}
        </div>
      ))}

      <div className="foot">
        <button className="link" onClick={onSettings}>
          {t('Ayarlar')}
        </button>
        <button className="link" onClick={onShortcuts}>
          {t('Kısayollar')}
        </button>
      </div>
    </>
  );
};
