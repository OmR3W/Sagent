import React, { useEffect, useRef, useState } from 'react';
import { colorizeDiff, type monaco } from '../monaco';
import type { Message } from '../types';
import { countLines, hunkPatch, lineNumbers, parseDiff, type FileDiff } from '../hunks';
import { isAbs, joinPath, relPath } from '../paths';
import { t } from '../i18n';

type Scope = 'turn' | 'chat' | 'all';
type Entry = FileDiff & { untracked?: boolean };
type GitResult = { ok: boolean; out: string; err: string };
interface Comment {
  key: string;
  path: string;
  line: number;
  text: string;
}

interface Props {
  /** Ajanın çalıştığı klasör (worktree sohbetinde kopyası). */
  root: string | null;
  /** Panel görünürken farklar okunur; gizliyken yalnız sayı tutulur. */
  active: boolean;
  messages: Message[];
  onOpen: (path: string, at?: monaco.IRange) => void;
  /** Satır yorumlarını yazma kutusuna ekler. */
  onComments: (text: string) => void;
  onRunInTerminal: (cmd: string) => void;
  /** İncelenmemiş (hazırlanmamış) dosya sayısı: sekme rozeti. */
  onCount: (n: number) => void;
}

const EDIT_TOOLS = new Set(['edit_file', 'write_file', 'notebook_edit']);
const BIG = 400; // bundan uzun farklar kapalı başlar

/** Ajanın düzenlediği dosyalar (tam yol, tekrarsız); turn = son kullanıcı mesajından sonrası. */
export function agentEdits(messages: Message[], root: string, turn: boolean): string[] {
  const from = turn
    ? Math.max(
        0,
        messages.findLastIndex(m => m.role === 'user' && !m.summary),
      )
    : 0;
  const out = new Map<string, string>();
  for (const m of messages.slice(from))
    for (const c of m.toolCalls ?? [])
      if (EDIT_TOOLS.has(c.name) && typeof c.args.path === 'string') {
        const p = isAbs(c.args.path) ? c.args.path : joinPath(root, c.args.path);
        out.set(p.toLowerCase(), p);
      }
  return [...out.values()];
}

/** Kapsamdaki ajan düzenlemeleri: küçük harfli, depo köküne göre yol. */
const edited = (messages: Message[], root: string, top: string, scope: Scope) =>
  new Set(agentEdits(messages, root, scope === 'turn').map(p => relPath(top, p).toLowerCase()));

export const ChangesPane: React.FC<Props> = ({ root, active, messages, onOpen, onComments, onRunInTerminal, onCount }) => {
  /** undefined: yükleniyor, null: git deposu değil. */
  const [top, setTop] = useState<string | null | undefined>(undefined);
  const [files, setFiles] = useState<Entry[]>([]);
  const [staged, setStaged] = useState(0);
  const [scope, setScope] = useState<Scope>('all');
  const [toggled, setToggled] = useState<Set<string>>(new Set());
  const [comments, setComments] = useState<Comment[]>([]);
  const [form, setForm] = useState<{ key: string; path: string; line: number } | null>(null);
  const [draft, setDraft] = useState('');
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  /** Dosya → parça → satır HTML'i (editör renkleri); boş dizi: boyanıyor. */
  const colored = useRef(new WeakMap<Entry, string[][]>());
  const [, repaint] = useState(0);
  const countRef = useRef(onCount);
  countRef.current = onCount;
  const activeRef = useRef(active);
  activeRef.current = active;
  const seq = useRef(0);

  const gitAt = (dir: string, args: string[], input?: string): Promise<GitResult> => window.sagentAPI.git(dir, args, input);

  const load = async () => {
    const n = ++seq.current;
    if (!root) {
      setTop(null);
      setFiles([]);
      countRef.current(0);
      return;
    }
    const t = await gitAt(root, ['rev-parse', '--show-toplevel']);
    if (n !== seq.current) return;
    if (!t.ok) {
      setTop(null);
      setFiles([]);
      countRef.current(0);
      return;
    }
    // git Windows'ta da "C:/a/b" verir; kökün ayracına çevrilir.
    const tp = root.includes('\\') ? t.out.trim().replace(/\//g, '\\') : t.out.trim();
    if (!activeRef.current) {
      // gizliyken yalnız rozet
      const [d, u] = await Promise.all([gitAt(tp, ['diff', '--name-only', '-z']), gitAt(tp, ['ls-files', '--others', '--exclude-standard', '-z'])]);
      if (n === seq.current) countRef.current(new Set([...d.out.split('\0'), ...u.out.split('\0')].filter(Boolean)).size);
      return;
    }
    const [d, u, s] = await Promise.all([
      gitAt(tp, ['-c', 'core.quotepath=off', 'diff', '--no-color', '--no-ext-diff']),
      gitAt(tp, ['ls-files', '--others', '--exclude-standard', '-z']),
      gitAt(tp, ['diff', '--cached', '--name-only', '-z']),
    ]);
    // ponytail: izlenmeyen ilk 100 dosya okunur; daha fazlası Git panelinde.
    const news = await Promise.all(
      u.out
        .split('\0')
        .filter(Boolean)
        .slice(0, 100)
        .map(async (p): Promise<Entry> => {
          const r: { content?: string } = await window.sagentAPI.readFile(joinPath(tp, p));
          const lines = r.content?.replace(/\r?\n$/, '').split('\n');
          return {
            path: p,
            head: '',
            untracked: true,
            binary: !lines,
            hunks: lines ? [{ header: '@@ yeni dosya @@', lines: lines.map(l => '+' + l), oldStart: 0, newStart: 1 }] : [],
          };
        }),
    );
    if (n !== seq.current) return;
    const all = [...parseDiff(d.out), ...news];
    setTop(tp);
    setFiles(all);
    setStaged(s.out.split('\0').filter(Boolean).length);
    countRef.current(all.length);
  };

  useEffect(() => {
    let t: ReturnType<typeof setTimeout> | undefined;
    const later = () => {
      clearTimeout(t);
      t = setTimeout(load, 250);
    };
    load();
    const offs = ['git-changed', 'fs-changed'].map(ch => window.sagentAPI.on(ch, later));
    return () => {
      clearTimeout(t);
      offs.forEach(f => f());
    };
  }, [root, active]);

  useEffect(() => {
    setComments([]);
    setForm(null);
    setError('');
  }, [root]);

  const isOpen = (f: Entry) => toggled.has(f.path) !== f.hunks.reduce((n, h) => n + h.lines.length, 0) <= BIG;
  // Açık dosyaların farkı editörle aynı renklerle boyanır; boyanana kadar düz metin görünür.
  useEffect(() => {
    for (const f of files)
      if (!f.binary && isOpen(f) && !colored.current.has(f)) {
        colored.current.set(f, []);
        Promise.all(f.hunks.map(h => colorizeDiff(h.lines, f.path))).then(c => {
          colored.current.set(f, c);
          repaint(n => n + 1);
        });
      }
  }, [files, toggled]);

  const act = async (label: string, args: string[], input?: string) => {
    if (!top || busy) return false;
    setBusy(label);
    setError('');
    const r = await gitAt(top, args, input);
    setBusy('');
    if (!r.ok) setError(r.err.trim() || t('git {0} başarısız oldu.', args[0]));
    load();
    return r.ok;
  };

  if (!root) return <p className="pempty">{t('Değişiklikleri görmek için bir proje klasörü aç.')}</p>;
  if (top === undefined) return <p className="pempty">{t('Yükleniyor…')}</p>;
  if (top === null)
    return <p className="pempty">{t('Bu klasör bir git deposu değil. Ajanın değişikliklerini parça parça incelemek için Git sekmesinden depo oluştur.')}</p>;

  const scoped = scope === 'all' ? null : edited(messages, root, top, scope);
  const shown = scoped ? files.filter(f => scoped.has(f.path.toLowerCase())) : files;
  const total = countLines(shown.flatMap(f => f.hunks));
  const abs = (p: string) => joinPath(top, p);
  const spec = (p: string) => `:/${p}`;

  const acceptFile = (f: Entry) => act('accept', ['add', '--', spec(f.path)]);
  const revertFile = (f: Entry) => {
    if (
      !window.confirm(
        f.untracked
          ? t('{0} yeni bir dosya; silinsin mi? Geri alınamaz.', f.path)
          : t('{0} dosyasındaki hazırlanmamış değişiklikler geri alınsın mı? Geri alınamaz.', f.path),
      )
    )
      return;
    act('revert', f.untracked ? ['clean', '-f', '-q', '--', spec(f.path)] : ['restore', '--', spec(f.path)]);
  };
  const acceptAll = () => act('accept', ['add', '--', ...shown.map(f => spec(f.path))]);

  const commit = async () => {
    if (!staged) {
      if (!files.length) {
        setError(t('Commit edilecek değişiklik yok.'));
        return;
      }
      if (!window.confirm(t('Kabul edilmiş (hazırlanmış) değişiklik yok. Tüm değişiklikler kabul edilip commit edilsin mi?'))) return;
      if (!(await act('stage', ['add', '-A']))) return;
    }
    // Mesaj boşsa model yazar (hazırlanan değişikliklerden); yazamazsa hata burada görünür.
    const msg = message.trim() || (await writeMessage());
    if (msg && (await act('commit', ['commit', '-m', msg]))) setMessage('');
  };
  /** Commit mesajını model yazar ve kutuya koyar; hata olursa boş döner. */
  const writeMessage = async () => {
    setBusy('ai');
    setError('');
    const r = await window.sagentAPI.gitCommitMessage(top);
    setBusy('');
    if (r.error) {
      setError(r.error);
      return '';
    }
    setMessage(r.text);
    return r.text.trim();
  };

  const sendComments = () => {
    onComments(t('Değişiklikler hakkında yorumlarım:\n{0}', comments.map(c => `- ${c.path}:${c.line} — ${c.text}`).join('\n')));
    setComments([]);
  };
  const saveDraft = () => {
    if (form && draft.trim()) setComments(cs => [...cs, { ...form, text: draft.trim() }]);
    setForm(null);
    setDraft('');
  };

  const file = (f: Entry) => {
    const c = countLines(f.hunks),
      open = isOpen(f);
    return (
      <section key={f.path} className="file">
        <div className="fh">
          <button
            className="chevb"
            aria-expanded={open}
            onClick={() =>
              setToggled(t => {
                const n = new Set(t);
                if (!n.delete(f.path)) n.add(f.path);
                return n;
              })
            }
            aria-label={open ? t('Kapat') : t('Aç')}
          >
            <span className="chev">›</span>
          </button>
          <code title={f.path}>{f.path}</code>
          {f.untracked && <span className="chip">{t('yeni')}</span>}
          <span className="a">+{c.add}</span>
          <span className="r">−{c.del}</span>
          <span className="sp" />
          <button className="b xs ghost" onClick={() => onOpen(abs(f.path))}>
            {t('Aç')}
          </button>
          <button className="b xs" onClick={() => revertFile(f)} disabled={!!busy}>
            {t('Geri al')}
          </button>
          <button className="b xs" onClick={() => acceptFile(f)} disabled={!!busy}>
            {t('Kabul et')}
          </button>
        </div>
        {open && f.binary && <p className="fwhy">{t('İkili dosya; içeriği gösterilmiyor.')}</p>}
        {open &&
          f.hunks.map((h, hi) => {
            const nums = lineNumbers(h);
            return (
              <div key={hi} className="hunk">
                <div className="hh">
                  <span className="sp">{h.header.replace(/^(@@[^@]*@@).*/, '$1')}</span>
                  {!f.untracked && (
                    <span className="hact">
                      <button
                        className="b xs ghost"
                        onClick={() => act('revert', ['apply', '-R', '--whitespace=nowarn', '-'], hunkPatch(f, h))}
                        disabled={!!busy}
                        title={t('Bu parçayı diskten geri al')}
                      >
                        {t('Geri al')}
                      </button>
                      <button
                        className="b xs"
                        onClick={() => act('accept', ['apply', '--cached', '--whitespace=nowarn', '-'], hunkPatch(f, h))}
                        disabled={!!busy}
                        title={t('Bu parçayı kabul et (hazırla)')}
                      >
                        {t('Kabul et')}
                      </button>
                    </span>
                  )}
                </div>
                {h.lines.map((l, li) => {
                  const key = `${f.path}:${hi}:${li}`,
                    line = nums[li];
                  const kind = l[0] === '+' ? 'p' : l[0] === '-' ? 'm' : '';
                  const html = colored.current.get(f)?.[hi]?.[li];
                  return (
                    <React.Fragment key={li}>
                      <div className={`dl ${kind}`}>
                        {line > 0 && (
                          <button
                            className="addc"
                            onClick={() => {
                              setForm({ key, path: f.path, line });
                              setDraft('');
                            }}
                            title={t('{0}. satıra yorum ekle', line)}
                            aria-label={t('{0}. satıra yorum ekle', line)}
                          >
                            +
                          </button>
                        )}
                        <span className="ln">{line || ''}</span>
                        <code
                          onDoubleClick={() => line > 0 && onOpen(abs(f.path), { startLineNumber: line, startColumn: 1, endLineNumber: line, endColumn: 1 })}
                        >
                          <span className="dk">{l[0] || ' '}</span>
                          {html ? <span dangerouslySetInnerHTML={{ __html: html }} /> : l.slice(1).replace(/\r$/, '')}
                        </code>
                      </div>
                      {comments
                        .filter(c => c.key === key)
                        .map((c, ci) => (
                          <div key={ci} className="cmt">
                            <p>{c.text}</p>
                            <button className="link" onClick={() => setComments(cs => cs.filter(x => x !== c))}>
                              {t('Sil')}
                            </button>
                          </div>
                        ))}
                      {form?.key === key && (
                        <div className="cform">
                          <textarea
                            autoFocus
                            rows={2}
                            value={draft}
                            placeholder={t('{0}:{1} hakkında ne değişsin?', f.path, line)}
                            onChange={e => setDraft(e.target.value)}
                            onKeyDown={e => {
                              if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
                                e.preventDefault();
                                saveDraft();
                              }
                              if (e.key === 'Escape') {
                                e.preventDefault();
                                setForm(null);
                              }
                            }}
                          />
                          <div className="btns">
                            <button className="b xs ghost" onClick={() => setForm(null)}>
                              {t('Vazgeç')}
                            </button>
                            <button className="b xs pri" onClick={saveDraft} disabled={!draft.trim()}>
                              {t('Yorumu ekle')}
                            </button>
                          </div>
                        </div>
                      )}
                    </React.Fragment>
                  );
                })}
              </div>
            );
          })}
      </section>
    );
  };

  return (
    <div className="pbody">
      <div className="ptop">
        <span className="seg" role="group" aria-label={t('Kapsam')}>
          {(
            [
              ['turn', t('Son tur')],
              ['chat', t('Bu sohbet')],
              ['all', t('Tümü')],
            ] as const
          ).map(([k, label]) => (
            <button key={k} aria-pressed={scope === k} onClick={() => setScope(k)}>
              {label}
            </button>
          ))}
        </span>
        <span>
          {shown.length} {t('dosya')} <span className="a">+{total.add}</span> <span className="r">−{total.del}</span>
        </span>
        <span className="sp" />
        {shown.length > 0 && (
          <button className="b xs" onClick={acceptAll} disabled={!!busy}>
            {t('Tümünü kabul et')}
          </button>
        )}
      </div>
      {!shown.length && (
        <p className="pempty">
          {scope === 'all'
            ? t('İncelenecek değişiklik yok.')
            : scope === 'turn'
              ? t('Ajan son turda dosya değiştirmedi ya da değişiklikler kabul edildi.')
              : t('Bu sohbetin değiştirdiği dosyalarda bekleyen değişiklik yok.')}
          {staged > 0 && t(" Kabul edilen {0} dosya commit'e hazır.", staged)}
        </p>
      )}
      {shown.map(file)}
      <div className="pspace" />
      <div className="pdock">
        {comments.length > 0 && (
          <div className="pfoot pfoot--cmt">
            <span className="sp">
              {comments.length} {t('yorum gönderilmeyi bekliyor')}
            </span>
            <button className="b xs ghost" onClick={() => setComments([])}>
              {t('Temizle')}
            </button>
            <button className="b xs pri" onClick={sendComments} title={t('Yorumlar yazma kutusuna eklenir; gönder ile ajan düzeltir')}>
              {t('Sohbete ekle')}
            </button>
          </div>
        )}
        {error && (
          <pre className="mcp-error pferr" role="alert">
            {error}
          </pre>
        )}
        <div className="pfoot">
          <label htmlFor="commit-msg">{staged ? t("{0} dosya kabul edildi; commit'e hazır.", staged) : t('Kabul ettiğin değişiklikler commit edilir.')}</label>
          <input
            id="commit-msg"
            value={message}
            onChange={e => setMessage(e.target.value)}
            placeholder={t('Commit mesajı (boş bırakırsan model yazar)')}
            onKeyDown={e => {
              if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) commit();
            }}
          />
          <button className="ib" onClick={writeMessage} disabled={!!busy} title={t('Mesajı model yazsın')} aria-label={t('Commit mesajını model yazsın')}>
            ✨
          </button>
          <button className="b pri" onClick={commit} disabled={!!busy}>
            {busy === 'commit' ? t('Commit ediliyor…') : busy === 'ai' ? t('Mesaj yazılıyor…') : t('Commit et')}
          </button>
          <button className="b" onClick={() => act('push', ['push'])} disabled={!!busy} title={t('git push')}>
            {busy === 'push' ? t('Gönderiliyor…') : t('Push et')}
          </button>
          <button
            className="b ghost"
            onClick={() => onRunInTerminal('gh pr create --fill')}
            title={t("GitHub CLI ile PR açar (terminalde, Enter'a sen basarsın)")}
          >
            {t('PR aç')}
          </button>
        </div>
      </div>
    </div>
  );
};
