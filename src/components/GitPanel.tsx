import React, { useEffect, useState } from 'react';
import type { Git } from '../hooks/useGit';
import type { GitFile } from '../text';
import { baseName, dirName, joinPath } from '../paths';
import type { DiffSpec } from './DiffView';
import { t } from '../i18n';

interface Props {
  root: string;
  /** Çalışma alanı klasörleri; birden çoksa panelin başında depo seçilir. */
  roots: string[];
  onRoot: (root: string) => void;
  git: Git;
  onOpen: (path: string) => void;
  onDiff: (d: DiffSpec) => void;
  /** Metni yazma kutusuna ekler (issue, kırılan CI günlüğü). */
  onPrompt: (text: string) => void;
}

const conflict = (f: GitFile) => f.x === 'U' || f.y === 'U' || (f.x === f.y && 'AD'.includes(f.x));
const LABEL: Record<string, string> = {
  M: t('değiştirildi'),
  A: t('eklendi'),
  D: t('silindi'),
  R: t('taşındı'),
  C: t('kopyalandı'),
  T: t('türü değişti'),
  U: t('izlenmiyor'),
  '!': t('çakışma'),
};
const BUSY: Record<string, string> = {
  commit: t('Commit ediliyor…'),
  stash: t('Saklanıyor…'),
  push: t('Gönderiliyor…'),
  pull: t('Çekiliyor…'),
  ai: t('Mesaj yazılıyor…'),
  switch: t('Dal değiştiriliyor…'),
  branch: t('Dal oluşturuluyor…'),
};
const NEW = ' yeni'; // dal adı boşlukla başlayamaz
/** Yol belirteci depo köküne göre (proje alt klasör olsa da). */
const spec = (p: string) => `:/${p}`;

export const GitPanel: React.FC<Props> = ({ root, roots, onRoot, git, onOpen, onDiff, onPrompt }) => {
  const { status, run, refresh } = git;
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState('');
  const [branches, setBranches] = useState<string[]>([]);
  const [remote, setRemote] = useState(false);
  const [github, setGithub] = useState(false);
  const [newBranch, setNewBranch] = useState<string | null>(null);
  const [stashes, setStashes] = useState<{ ref: string; msg: string }[]>([]);
  const branch = status?.branch;

  useEffect(() => {
    if (!branch) return;
    window.sagentAPI.git(root, ['branch', '--format=%(refname:short)']).then((r: { out: string }) => setBranches(r.out.split('\n').filter(Boolean)));
    window.sagentAPI.git(root, ['remote', '-v']).then((r: { out: string }) => {
      setRemote(!!r.out.trim());
      setGithub(/github\.com[:/]/i.test(r.out));
    });
  }, [root, branch]);
  useEffect(() => {
    if (!status) return;
    window.sagentAPI.git(root, ['stash', 'list', '--format=%gd%x09%s']).then((r: { out: string }) =>
      setStashes(
        r.out
          .split('\n')
          .filter(Boolean)
          .map(l => {
            const [ref, ...m] = l.split('\t');
            return { ref, msg: m.join('\t') };
          }),
      ),
    );
  }, [root, status]);

  const act = async (label: string, args: string[]) => {
    setBusy(label);
    setError('');
    const r = await run(args);
    setBusy('');
    if (!r.ok) setError(r.err || t('git {0} başarısız oldu.', args[0]));
    return r.ok;
  };

  const picker = roots.length > 1 && (
    <select className="git-select git-root" value={root} title={t('Depo')} onChange={e => onRoot(e.target.value)}>
      {roots.map(r => (
        <option key={r} value={r}>
          {baseName(r)}
        </option>
      ))}
    </select>
  );

  if (status === undefined) return picker || null;
  if (status === null)
    return (
      <div className="git-empty">
        {picker}
        <p>{t('Bu klasör bir git deposu değil.')}</p>
        <button className="sidebar-btn-primary" onClick={() => act('init', ['init'])}>
          {t('Depo oluştur (git init)')}
        </button>
        {error && <div className="git-error">{error}</div>}
      </div>
    );

  const abs = (p: string) => joinPath(status.top, p);
  const staged = status.files.filter(f => !conflict(f) && !' ?'.includes(f.x));
  const changes = status.files.filter(f => f.y !== ' ');

  const showDiff = async (f: GitFile, inIndex: boolean) => {
    const show = (rev: string) => window.sagentAPI.git(root, ['show', rev]).then((r: { ok: boolean; out: string }) => (r.ok ? r.out : ''));
    const [original, modified] = await Promise.all(
      inIndex
        ? [show(`HEAD:${f.from ?? f.path}`), show(`:${f.path}`)]
        : [f.x === '?' ? '' : show(`:${f.path}`), f.y === 'D' ? '' : window.sagentAPI.readFile(abs(f.path)).then((r: { content?: string }) => r.content ?? '')],
    );
    onDiff({ path: abs(f.path), title: `${f.path} · ${inIndex ? t('hazırlanan (HEAD ↔ index)') : t('çalışma ağacı (index ↔ disk)')}`, original, modified });
  };

  const unstage = (paths: string[]) => act('unstage', status.unborn ? ['rm', '--cached', '-r', '-q', '--', ...paths] : ['restore', '--staged', '--', ...paths]);
  const discard = (f: GitFile) => {
    const untracked = f.x === '?';
    if (
      !window.confirm(
        untracked
          ? t('{0} izlenmiyor; kalıcı olarak silinsin mi?', f.path)
          : t('{0} dosyasındaki hazırlanmamış değişiklikler atılsın mı? Geri alınamaz.', f.path),
      )
    )
      return;
    act('discard', untracked ? ['clean', '-f', '-q', '--', spec(f.path)] : ['restore', '--', spec(f.path)]);
  };

  const commit = async () => {
    const msg = message.trim();
    if (!msg || busy) return;
    if (!staged.length) {
      if (!changes.length) {
        setError(t('Commit edilecek değişiklik yok.'));
        return;
      }
      if (!window.confirm(t('Hazırlanmış değişiklik yok. Tüm değişiklikler hazırlanıp commit edilsin mi?'))) return;
      if (!(await act('stage', ['add', '-A']))) return;
    }
    if (await act('commit', ['commit', '-m', msg])) setMessage('');
  };

  const writeMessage = async () => {
    setBusy('ai');
    setError('');
    const r = await window.sagentAPI.gitCommitMessage(root);
    setBusy('');
    if (r.error) setError(r.error);
    else setMessage(r.text);
  };

  const row = (f: GitFile, inIndex: boolean) => {
    const letter = inIndex ? f.x : f.x === '?' ? 'U' : conflict(f) ? '!' : f.y;
    return (
      <div
        key={f.path}
        className="git-file"
        title={`${f.from ? `${f.from} → ` : ''}${f.path} · ${LABEL[letter] ?? letter}`}
        onClick={() => showDiff(f, inIndex)}
      >
        <span className="git-file-name">{baseName(f.path)}</span>
        <span className="git-file-dir">{dirName(f.path)}</span>
        <span className="git-file-actions" onClick={e => e.stopPropagation()}>
          <button title={t('Dosyayı aç')} onClick={() => onOpen(abs(f.path))}>
            ↗
          </button>
          {!inIndex && (
            <button title={t('Değişiklikleri at')} onClick={() => discard(f)}>
              ↶
            </button>
          )}
          {inIndex ? (
            <button title={t('Hazırlıktan çıkar (unstage)')} onClick={() => unstage([spec(f.path), ...(f.from ? [spec(f.from)] : [])])}>
              −
            </button>
          ) : (
            <button title={t('Hazırla (stage)')} onClick={() => act('stage', ['add', '-A', '--', spec(f.path)])}>
              +
            </button>
          )}
        </span>
        <span className={`git-letter git-letter--${letter === '!' ? 'C' : letter}`}>{letter === '!' ? 'C' : letter}</span>
      </div>
    );
  };

  const group = (title: string, files: GitFile[], inIndex: boolean, all: React.ReactNode) =>
    files.length > 0 && (
      <div className="git-group">
        <div className="git-group-head">
          <span>{title}</span>
          <span className="git-count">{files.length}</span>
          <span className="git-file-actions git-file-actions--head">{all}</span>
        </div>
        {files.slice(0, 500).map(f => row(f, inIndex))}
        {files.length > 500 && (
          <div className="git-more">
            {t('… ve')} {files.length - 500} {t('dosya daha')}
          </div>
        )}
      </div>
    );

  return (
    <div className="git-panel">
      {picker}
      <div className="git-bar">
        <span className="git-branch-icon">⎇</span>
        {newBranch === null ? (
          <select
            className="git-select"
            value={status.branch}
            disabled={!!busy}
            title={t('Dal değiştir')}
            onChange={e => (e.target.value === NEW ? setNewBranch('') : act('switch', ['switch', e.target.value]))}
          >
            {!branches.includes(status.branch) && <option value={status.branch}>{status.branch}</option>}
            {branches.map(b => (
              <option key={b} value={b}>
                {b}
              </option>
            ))}
            <option value={NEW}>{t('+ Yeni dal…')}</option>
          </select>
        ) : (
          <input
            className="git-select"
            autoFocus
            placeholder={t('yeni-dal · Enter')}
            value={newBranch}
            onChange={e => setNewBranch(e.target.value)}
            onBlur={() => setNewBranch(null)}
            onKeyDown={async e => {
              if (e.key === 'Escape') setNewBranch(null);
              else if (e.key === 'Enter' && newBranch.trim() && (await act('branch', ['switch', '-c', newBranch.trim()]))) setNewBranch(null);
            }}
          />
        )}
        {status.upstream ? (
          <>
            <button
              className="git-icon-btn"
              disabled={!!busy}
              title={t('Çek (pull --ff-only) · {0}', status.upstream)}
              onClick={() => act('pull', ['pull', '--ff-only'])}
            >
              ↓{status.behind || ''}
            </button>
            <button className="git-icon-btn" disabled={!!busy} title={t('Gönder (push) · {0}', status.upstream)} onClick={() => act('push', ['push'])}>
              ↑{status.ahead || ''}
            </button>
          </>
        ) : (
          remote &&
          !status.unborn && (
            <button
              className="git-icon-btn"
              disabled={!!busy}
              title={t('Dalı uzak depoya yayınla (push -u origin)')}
              onClick={() => act('push', ['push', '-u', 'origin', 'HEAD'])}
            >
              ☁↑
            </button>
          )
        )}
        <button className="git-icon-btn" title={t('Yenile')} onClick={refresh}>
          ⟳
        </button>
      </div>

      <div className="git-commit">
        <textarea
          className="git-message"
          rows={3}
          placeholder={t('Commit mesajı ({0}) · Ctrl+Enter', status.branch)}
          value={message}
          onChange={e => setMessage(e.target.value)}
          onKeyDown={e => {
            if (e.key === 'Enter' && e.ctrlKey) {
              e.preventDefault();
              commit();
            }
          }}
        />
        <div className="git-commit-row">
          <button className="git-commit-btn" disabled={!message.trim() || !!busy} onClick={commit}>
            {t('✓ Commit')}
          </button>
          <button
            className="git-icon-btn"
            disabled={!!busy || !status.files.length}
            title={t('Mesajı model yazsın (değişikliklere bakarak)')}
            onClick={writeMessage}
          >
            ✨
          </button>
          <button
            className="git-icon-btn"
            disabled={!!busy || !status.files.length || status.unborn}
            title={t('Değişiklikleri sakla (stash, izlenmeyenler dahil); mesaj kutusu doluysa ad olur')}
            onClick={async () => {
              if (await act('stash', ['stash', 'push', '-u', ...(message.trim() ? ['-m', message.trim()] : [])])) setMessage('');
            }}
          >
            ⇣
          </button>
        </div>
        {busy && BUSY[busy] && <div className="git-busy">{BUSY[busy]}</div>}
        {error && (
          <div className="git-error" onClick={() => setError('')} title={t('Kapat')}>
            {error}
          </div>
        )}
      </div>

      <div className="git-files">
        {group(
          t('Hazırlanan değişiklikler'),
          staged,
          true,
          <button title={t('Tümünü hazırlıktan çıkar')} onClick={() => unstage([':/'])}>
            −
          </button>,
        )}
        {group(
          t('Değişiklikler'),
          changes,
          false,
          <button title={t('Tümünü hazırla')} onClick={() => act('stage', ['add', '-A'])}>
            +
          </button>,
        )}
        {!status.files.length && <div className="git-clean">{t('Değişiklik yok.')}</div>}
        {stashes.length > 0 && (
          <div className="git-group">
            <div className="git-group-head">
              <span>{t('Saklananlar')}</span>
              <span className="git-count">{stashes.length}</span>
            </div>
            {stashes.map(s => (
              <div key={s.ref} className="git-file" title={`${s.ref} · ${s.msg}`}>
                <span className="git-file-name">{s.msg}</span>
                <span className="git-file-actions">
                  <button title={t('Uygula ve listeden çıkar (pop)')} onClick={() => act('stash', ['stash', 'pop', '--index', s.ref])}>
                    ↥
                  </button>
                  <button title={t('Uygula, listede kalsın (apply)')} onClick={() => act('stash', ['stash', 'apply', '--index', s.ref])}>
                    ⧉
                  </button>
                  <button
                    title={t('Sil (drop)')}
                    onClick={() => window.confirm(t('"{0}" silinsin mi? Geri alınamaz.', s.msg)) && act('stash', ['stash', 'drop', s.ref])}
                  >
                    ×
                  </button>
                </span>
              </div>
            ))}
          </div>
        )}
        {github && !status.unborn && <GitHubSection root={root} top={status.top} branch={status.branch} onPrompt={onPrompt} />}
      </div>
    </div>
  );
};

type Gh<T> = { ok: true; data: T } | { ok: false; error: string };
type Check = { name: string; state: 'ok' | 'fail' | 'pending' | 'skip'; url: string; job?: string };
type Pr = { number: number; title: string; url: string; state: string; draft: boolean; review: string; checks: Check[] };
const CHECK_ICON = { ok: '✓', fail: '✗', pending: '●', skip: '–' };
const REVIEW: Record<string, string> = { APPROVED: t('onaylandı'), CHANGES_REQUESTED: t('değişiklik istendi'), REVIEW_REQUIRED: t('inceleme bekliyor') };

/** Dalın PR'ı ve CI durumu, açık issue'lar; hepsi gh CLI ile. Açılınca yüklenir, CI sürerken 30 sn'de bir yenilenir. */
const GitHubSection: React.FC<{ root: string; top: string; branch: string; onPrompt: (t: string) => void }> = ({ root, top, branch, onPrompt }) => {
  const [open, setOpen] = useState(() => localStorage.getItem('sagent.ghOpen') === '1');
  const [pr, setPr] = useState<Pr | null | undefined>(undefined);
  const [issues, setIssues] = useState<{ number: number; title: string; labels: string[] }[] | null>(null);
  const [error, setError] = useState('');
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState('');
  const [tick, setTick] = useState(0);
  const pending = !!pr?.checks.some(c => c.state === 'pending');

  useEffect(() => {
    if (!open) return;
    let live = true;
    window.sagentAPI.ghPr(root).then((r: Gh<Pr | null>) => {
      if (!live) return;
      if (r.ok) {
        setPr(r.data);
        setError('');
      } else {
        setPr(undefined);
        setError(r.error);
      }
    });
    return () => {
      live = false;
    };
  }, [open, root, branch, tick]);
  useEffect(() => {
    if (!open || !pending) return;
    const t = setInterval(() => setTick(n => n + 1), 30_000);
    return () => clearInterval(t);
  }, [open, pending]);

  const toggle = () => {
    localStorage.setItem('sagent.ghOpen', open ? '0' : '1');
    setOpen(!open);
  };
  const call = async <T,>(label: string, p: Promise<Gh<T>>, then: (d: T) => void) => {
    setBusy(label);
    setError('');
    setNote('');
    const r = await p;
    setBusy('');
    if (r.ok) then(r.data);
    else setError(r.error);
  };
  const toAgent = (label: string, p: Promise<Gh<string>>) => call(label, p, onPrompt);

  return (
    <div className="git-group">
      <div className="git-group-head git-group-head--btn" onClick={toggle} role="button" aria-expanded={open}>
        <span>
          {open ? '▾' : '▸'} {t('GitHub')}
        </span>
        {pr && <span className="git-count">#{pr.number}</span>}
        {open && (
          <span className="git-file-actions git-file-actions--head" onClick={e => e.stopPropagation()}>
            <button title={t('Yenile')} onClick={() => setTick(n => n + 1)}>
              ⟳
            </button>
          </span>
        )}
      </div>
      {open && (
        <>
          {pr === null && <div className="git-clean">{t("Bu dalın açık PR'ı yok.")}</div>}
          {pr && (
            <>
              <a className="git-file gh-pr" href={pr.url} target="_blank" rel="noreferrer" title={pr.url}>
                <span className="git-file-name">
                  #{pr.number} {pr.title}
                </span>
                <span className="git-file-dir">
                  {[pr.draft ? t('taslak') : pr.state === 'OPEN' ? '' : pr.state.toLowerCase(), REVIEW[pr.review]].filter(Boolean).join(' · ')}
                </span>
              </a>
              {!pr.checks.length && <div className="git-more">{t('CI denetimi yok.')}</div>}
              {pr.checks.map(c => (
                <div key={c.name + c.url} className="git-file" title={c.url} onClick={() => c.url && window.open(c.url)}>
                  <span className={`gh-check gh-check--${c.state}`}>{CHECK_ICON[c.state]}</span>
                  <span className="git-file-name">{c.name}</span>
                  {c.state === 'fail' && (
                    <span className="git-file-actions gh-always" onClick={e => e.stopPropagation()}>
                      <button
                        title={t('Kırılan adımın günlüğünü yazma kutusuna ekle; gönderince ajan düzeltir')}
                        disabled={!!busy}
                        onClick={() => toAgent('log', window.sagentAPI.ghFailedLog(root, c))}
                      >
                        {t('Ajana ver')}
                      </button>
                    </span>
                  )}
                </div>
              ))}
            </>
          )}
          <div className="git-commit-row gh-row">
            <button className="git-icon-btn" disabled={!!busy} onClick={() => call('issues', window.sagentAPI.ghIssues(root), setIssues)}>
              {busy === 'issues' ? t('Yükleniyor…') : t("Açık issue'lar")}
            </button>
            <button
              className="git-icon-btn"
              disabled={!!busy}
              title={t("Her PR'da farkı Sagent'la inceleyip yorum yazan GitHub Action'ı .github/workflows/sagent-review.yml olarak ekler")}
              onClick={() =>
                call('action', window.sagentAPI.ghInstallReview(top), (f: string) =>
                  setNote(t("Eklendi: {0} — commit edip push'la; depo ayarlarına SAGENT_BASE_URL, SAGENT_API_KEY ve SAGENT_MODEL gir.", f)),
                )
              }
            >
              {t("PR inceleme Action'ı")}
            </button>
          </div>
          {busy === 'log' && <div className="git-busy">{t('Günlük indiriliyor…')}</div>}
          {note && <div className="git-more">{note}</div>}
          {error && (
            <div className="git-error" onClick={() => setError('')} title={t('Kapat')}>
              {error}
            </div>
          )}
          {issues && !issues.length && <div className="git-clean">{t('Açık issue yok.')}</div>}
          {issues?.map(i => (
            <div
              key={i.number}
              className="git-file"
              title={t('#{0} {1}{2} — tıkla: yazma kutusuna ekle', i.number, i.title, i.labels.length ? ` · ${i.labels.join(', ')}` : '')}
              onClick={() => !busy && toAgent('issue', window.sagentAPI.ghIssuePrompt(root, i.number))}
            >
              <span className="git-file-name">
                #{i.number} {i.title}
              </span>
              <span className="git-file-dir">{i.labels.join(', ')}</span>
            </div>
          ))}
        </>
      )}
    </div>
  );
};
