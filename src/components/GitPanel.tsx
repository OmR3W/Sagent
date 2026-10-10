import React, { useEffect, useState } from 'react';
import type { Git } from '../hooks/useGit';
import type { GitFile } from '../text';
import { baseName, dirName, joinPath } from '../paths';
import type { DiffSpec } from './DiffView';

interface Props {
  root: string;
  git: Git;
  onOpen: (path: string) => void;
  onDiff: (d: DiffSpec) => void;
}

const conflict = (f: GitFile) => f.x === 'U' || f.y === 'U' || (f.x === f.y && 'AD'.includes(f.x));
const LABEL: Record<string, string> = {
  M: 'değiştirildi', A: 'eklendi', D: 'silindi', R: 'taşındı', C: 'kopyalandı', T: 'türü değişti', U: 'izlenmiyor', '!': 'çakışma',
};
const BUSY: Record<string, string> = {
  commit: 'Commit ediliyor…', stash: 'Saklanıyor…', push: 'Gönderiliyor…', pull: 'Çekiliyor…', ai: 'Mesaj yazılıyor…', switch: 'Dal değiştiriliyor…', branch: 'Dal oluşturuluyor…',
};
const NEW = ' yeni'; // dal adı boşlukla başlayamaz
/** Yol belirteci depo köküne göre (proje alt klasör olsa da). */
const spec = (p: string) => `:/${p}`;

export const GitPanel: React.FC<Props> = ({ root, git, onOpen, onDiff }) => {
  const { status, run, refresh } = git;
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState('');
  const [branches, setBranches] = useState<string[]>([]);
  const [remote, setRemote] = useState(false);
  const [newBranch, setNewBranch] = useState<string | null>(null);
  const [stashes, setStashes] = useState<{ ref: string; msg: string }[]>([]);
  const branch = status?.branch;

  useEffect(() => {
    if (!branch) return;
    window.sagentAPI.git(root, ['branch', '--format=%(refname:short)']).then((r: { out: string }) => setBranches(r.out.split('\n').filter(Boolean)));
    window.sagentAPI.git(root, ['remote']).then((r: { out: string }) => setRemote(!!r.out.trim()));
  }, [root, branch]);
  useEffect(() => {
    if (!status) return;
    window.sagentAPI.git(root, ['stash', 'list', '--format=%gd%x09%s']).then((r: { out: string }) =>
      setStashes(r.out.split('\n').filter(Boolean).map(l => { const [ref, ...m] = l.split('\t'); return { ref, msg: m.join('\t') }; })));
  }, [root, status]);

  const act = async (label: string, args: string[]) => {
    setBusy(label);
    setError('');
    const r = await run(args);
    setBusy('');
    if (!r.ok) setError(r.err || `git ${args[0]} başarısız oldu.`);
    return r.ok;
  };

  if (status === undefined) return null;
  if (status === null) return (
    <div className="git-empty">
      <p>Bu klasör bir git deposu değil.</p>
      <button className="sidebar-btn-primary" onClick={() => act('init', ['init'])}>Depo oluştur (git init)</button>
      {error && <div className="git-error">{error}</div>}
    </div>
  );

  const abs = (p: string) => joinPath(status.top, p);
  const staged = status.files.filter(f => !conflict(f) && !' ?'.includes(f.x));
  const changes = status.files.filter(f => f.y !== ' ');

  const showDiff = async (f: GitFile, inIndex: boolean) => {
    const show = (rev: string) => window.sagentAPI.git(root, ['show', rev]).then((r: { ok: boolean; out: string }) => (r.ok ? r.out : ''));
    const [original, modified] = await Promise.all(inIndex
      ? [show(`HEAD:${f.from ?? f.path}`), show(`:${f.path}`)]
      : [f.x === '?' ? '' : show(`:${f.path}`), f.y === 'D' ? '' : window.sagentAPI.readFile(abs(f.path)).then((r: { content?: string }) => r.content ?? '')]);
    onDiff({ path: abs(f.path), title: `${f.path} · ${inIndex ? 'hazırlanan (HEAD ↔ index)' : 'çalışma ağacı (index ↔ disk)'}`, original, modified });
  };

  const unstage = (paths: string[]) => act('unstage', status.unborn ? ['rm', '--cached', '-r', '-q', '--', ...paths] : ['restore', '--staged', '--', ...paths]);
  const discard = (f: GitFile) => {
    const untracked = f.x === '?';
    if (!window.confirm(untracked ? `${f.path} izlenmiyor; kalıcı olarak silinsin mi?` : `${f.path} dosyasındaki hazırlanmamış değişiklikler atılsın mı? Geri alınamaz.`)) return;
    act('discard', untracked ? ['clean', '-f', '-q', '--', spec(f.path)] : ['restore', '--', spec(f.path)]);
  };

  const commit = async () => {
    const msg = message.trim();
    if (!msg || busy) return;
    if (!staged.length) {
      if (!changes.length) { setError('Commit edilecek değişiklik yok.'); return; }
      if (!window.confirm('Hazırlanmış değişiklik yok. Tüm değişiklikler hazırlanıp commit edilsin mi?')) return;
      if (!await act('stage', ['add', '-A'])) return;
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
      <div key={f.path} className="git-file" title={`${f.from ? `${f.from} → ` : ''}${f.path} · ${LABEL[letter] ?? letter}`} onClick={() => showDiff(f, inIndex)}>
        <span className="git-file-name">{baseName(f.path)}</span>
        <span className="git-file-dir">{dirName(f.path)}</span>
        <span className="git-file-actions" onClick={e => e.stopPropagation()}>
          <button title="Dosyayı aç" onClick={() => onOpen(abs(f.path))}>↗</button>
          {!inIndex && <button title="Değişiklikleri at" onClick={() => discard(f)}>↶</button>}
          {inIndex
            ? <button title="Hazırlıktan çıkar (unstage)" onClick={() => unstage([spec(f.path), ...(f.from ? [spec(f.from)] : [])])}>−</button>
            : <button title="Hazırla (stage)" onClick={() => act('stage', ['add', '-A', '--', spec(f.path)])}>+</button>}
        </span>
        <span className={`git-letter git-letter--${letter === '!' ? 'C' : letter}`}>{letter === '!' ? 'C' : letter}</span>
      </div>
    );
  };

  const group = (title: string, files: GitFile[], inIndex: boolean, all: React.ReactNode) => files.length > 0 && (
    <div className="git-group">
      <div className="git-group-head">
        <span>{title}</span>
        <span className="git-count">{files.length}</span>
        <span className="git-file-actions git-file-actions--head">{all}</span>
      </div>
      {files.slice(0, 500).map(f => row(f, inIndex))}
      {files.length > 500 && <div className="git-more">… ve {files.length - 500} dosya daha</div>}
    </div>
  );

  return (
    <div className="git-panel">
      <div className="git-bar">
        <span className="git-branch-icon">⎇</span>
        {newBranch === null ? (
          <select
            className="git-select"
            value={status.branch}
            disabled={!!busy}
            title="Dal değiştir"
            onChange={e => (e.target.value === NEW ? setNewBranch('') : act('switch', ['switch', e.target.value]))}
          >
            {!branches.includes(status.branch) && <option value={status.branch}>{status.branch}</option>}
            {branches.map(b => <option key={b} value={b}>{b}</option>)}
            <option value={NEW}>+ Yeni dal…</option>
          </select>
        ) : (
          <input
            className="git-select"
            autoFocus
            placeholder="yeni-dal · Enter"
            value={newBranch}
            onChange={e => setNewBranch(e.target.value)}
            onBlur={() => setNewBranch(null)}
            onKeyDown={async e => {
              if (e.key === 'Escape') setNewBranch(null);
              else if (e.key === 'Enter' && newBranch.trim() && await act('branch', ['switch', '-c', newBranch.trim()])) setNewBranch(null);
            }}
          />
        )}
        {status.upstream ? (
          <>
            <button className="git-icon-btn" disabled={!!busy} title={`Çek (pull --ff-only) · ${status.upstream}`} onClick={() => act('pull', ['pull', '--ff-only'])}>↓{status.behind || ''}</button>
            <button className="git-icon-btn" disabled={!!busy} title={`Gönder (push) · ${status.upstream}`} onClick={() => act('push', ['push'])}>↑{status.ahead || ''}</button>
          </>
        ) : remote && !status.unborn && (
          <button className="git-icon-btn" disabled={!!busy} title="Dalı uzak depoya yayınla (push -u origin)" onClick={() => act('push', ['push', '-u', 'origin', 'HEAD'])}>☁↑</button>
        )}
        <button className="git-icon-btn" title="Yenile" onClick={refresh}>⟳</button>
      </div>

      <div className="git-commit">
        <textarea
          className="git-message"
          rows={3}
          placeholder={`Commit mesajı (${status.branch}) · Ctrl+Enter`}
          value={message}
          onChange={e => setMessage(e.target.value)}
          onKeyDown={e => { if (e.key === 'Enter' && e.ctrlKey) { e.preventDefault(); commit(); } }}
        />
        <div className="git-commit-row">
          <button className="git-commit-btn" disabled={!message.trim() || !!busy} onClick={commit}>✓ Commit</button>
          <button className="git-icon-btn" disabled={!!busy || !status.files.length} title="Mesajı model yazsın (değişikliklere bakarak)" onClick={writeMessage}>✨</button>
          <button className="git-icon-btn" disabled={!!busy || !status.files.length || status.unborn} title="Değişiklikleri sakla (stash, izlenmeyenler dahil); mesaj kutusu doluysa ad olur"
            onClick={async () => { if (await act('stash', ['stash', 'push', '-u', ...(message.trim() ? ['-m', message.trim()] : [])])) setMessage(''); }}>⇣</button>
        </div>
        {busy && BUSY[busy] && <div className="git-busy">{BUSY[busy]}</div>}
        {error && <div className="git-error" onClick={() => setError('')} title="Kapat">{error}</div>}
      </div>

      <div className="git-files">
        {group('Hazırlanan değişiklikler', staged, true,
          <button title="Tümünü hazırlıktan çıkar" onClick={() => unstage([':/'])}>−</button>)}
        {group('Değişiklikler', changes, false,
          <button title="Tümünü hazırla" onClick={() => act('stage', ['add', '-A'])}>+</button>)}
        {!status.files.length && <div className="git-clean">Değişiklik yok.</div>}
        {stashes.length > 0 && (
          <div className="git-group">
            <div className="git-group-head"><span>Saklananlar</span><span className="git-count">{stashes.length}</span></div>
            {stashes.map(s => (
              <div key={s.ref} className="git-file" title={`${s.ref} · ${s.msg}`}>
                <span className="git-file-name">{s.msg}</span>
                <span className="git-file-actions">
                  <button title="Uygula ve listeden çıkar (pop)" onClick={() => act('stash', ['stash', 'pop', '--index', s.ref])}>↥</button>
                  <button title="Uygula, listede kalsın (apply)" onClick={() => act('stash', ['stash', 'apply', '--index', s.ref])}>⧉</button>
                  <button title="Sil (drop)" onClick={() => window.confirm(`"${s.msg}" silinsin mi? Geri alınamaz.`) && act('stash', ['stash', 'drop', s.ref])}>×</button>
                </span>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
};
