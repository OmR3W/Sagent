import { useState, useEffect, useRef } from 'react';
import type { Message, SessionSummary } from '../types';

export function useSession() {
  const [sessions, setSessions] = useState<SessionSummary[]>([]);
  const sessionsRef = useRef<SessionSummary[]>([]);

  const loadSessions = async () => {
    try {
      const s: SessionSummary[] = await window.sagentAPI.getSessions();
      sessionsRef.current = s;
      setSessions(s);
    } catch { /* oturum dizini okunamadı */ }
  };

  useEffect(() => { loadSessions(); }, []);

  const saveSession = async (id: string, messages: Message[]) => {
    if (!messages.length) return;
    const existing = sessionsRef.current.find(s => s.id === id);
    const firstUser = messages.find(m => m.role === 'user' && !m.summary)?.content ?? 'Yeni Sohbet';
    const res = await window.sagentAPI.saveSession({
      id,
      title: existing?.title ?? (firstUser.length > 40 ? firstUser.slice(0, 40) + '…' : firstUser),
      createdAt: existing?.createdAt ?? new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      totalTokens: Math.ceil(messages.reduce((n, m) => n + (m.content?.length || 0), 0) / 4),
      messages,
    });
    if (res?.error) console.error('Oturum kaydedilemedi:', res.error);
    loadSessions();
  };

  const loadSession = async (id: string): Promise<Message[] | null> => {
    const session = await window.sagentAPI.getSession(id);
    return session ? (session.messages as Message[]) : null;
  };

  const deleteSession = async (id: string) => {
    await window.sagentAPI.deleteSession(id);
    loadSessions();
  };

  return { sessions, saveSession, loadSession, deleteSession };
}
