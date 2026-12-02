import { useState, useEffect, useRef } from 'react';
import type { Goal, Message, SessionSummary, Worktree } from '../types';
import { t } from '../i18n';

/** Kenar çubuğu başlığı: en çok 40 karakter. */
export const cutTitle = (s: string) => (s.length > 40 ? s.slice(0, 40) + '…' : s);

export function useSession() {
  const [sessions, setSessions] = useState<SessionSummary[]>([]);
  const sessionsRef = useRef<SessionSummary[]>([]);

  const loadSessions = async () => {
    try {
      const s: SessionSummary[] = await window.sagentAPI.getSessions();
      sessionsRef.current = s;
      setSessions(s);
    } catch {
      /* oturum dizini okunamadı */
    }
  };

  useEffect(() => {
    loadSessions();
  }, []);

  /** title: yeni sohbetin başlığı (dal, best-of-n denemesi); yoksa ilk kullanıcı mesajı. project: ilk kayıttaki proje klasörü kalır. */
  const saveSession = async (id: string, messages: Message[], worktree?: Worktree, title?: string, goal?: Goal, project?: string | null) => {
    const existing = sessionsRef.current.find(s => s.id === id);
    if (!messages.length && !existing) return; // kayıtlı sohbet boşaltılabilir (ilk mesaja geri alma)
    const firstUser = messages.find(m => m.role === 'user' && !m.summary)?.content ?? t('Yeni Sohbet');
    const res = await window.sagentAPI.saveSession({
      id,
      title: existing?.title ?? title ?? cutTitle(firstUser),
      createdAt: existing?.createdAt ?? new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      totalTokens: Math.ceil(messages.reduce((n, m) => n + (m.content?.length || 0), 0) / 4),
      messages,
      worktree,
      goal,
      project: existing?.project ?? worktree?.project ?? project ?? undefined,
    });
    if (res?.error) console.error('Oturum kaydedilemedi:', res.error);
    loadSessions();
  };

  const loadSession = async (id: string): Promise<{ messages: Message[]; worktree?: Worktree; goal?: Goal } | null> => {
    const session = await window.sagentAPI.getSession(id);
    return session ? { messages: session.messages, worktree: session.worktree, goal: session.goal } : null;
  };

  const deleteSession = async (id: string) => {
    await window.sagentAPI.deleteSession(id);
    loadSessions();
  };

  return { sessions, saveSession, loadSession, deleteSession };
}
