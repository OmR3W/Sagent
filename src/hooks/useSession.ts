import { useState, useEffect, useRef } from 'react';
import type { Message, SessionSummary } from '../types';

const WELCOME_MSG: Message = {
  role: 'assistant',
  content: 'Merhaba! Ben Sagent. Projeni analiz etmeye ve geliştirmeye hazırım. Klasörünü seçtikten sonra komutlarını bekliyorum.',
};

export function useSession() {
  const [sessions, setSessions] = useState<SessionSummary[]>([]);
  const [currentSessionId, setCurrentSessionId] = useState<string | null>(null);
  const currentSessionIdRef = useRef<string | null>(null);

  const loadSessions = async () => {
    try {
      if (window.sagentAPI.getSessions) {
        const s = await window.sagentAPI.getSessions();
        setSessions(s);
      }
    } catch { /* ignore */ }
  };

  useEffect(() => { loadSessions(); }, []);

  const saveCurrentSession = async (history: Message[]) => {
    try {
      if (!window.sagentAPI?.saveSession) return;

      const realMessages = history.filter(
        m => !(m.role === 'system' && m.content.includes('Sen Sagent adında')) && !(m.role === 'assistant' && m.content === WELCOME_MSG.content)
      );
      if (realMessages.length === 0) return;

      let id = currentSessionIdRef.current;
      let title = 'Yeni Sohbet';
      let createdAt = new Date().toISOString();

      if (!id) {
        id = Date.now().toString();
        currentSessionIdRef.current = id;
        setCurrentSessionId(id);
        const firstUser = realMessages.find(m => m.role === 'user');
        if (firstUser?.content) {
          title = firstUser.content.substring(0, 30) + (firstUser.content.length > 30 ? '...' : '');
        }
      } else {
        const existing = sessions.find(s => s.id === id);
        if (existing) {
          title = existing.title;
          createdAt = existing.createdAt || createdAt;
        }
      }

      const totalChars = history.reduce((acc, m) => acc + (m.content?.length || 0), 0);
      const sessionData = {
        id,
        title,
        createdAt,
        updatedAt: new Date().toISOString(),
        totalTokens: Math.ceil(totalChars / 4),
        messages: history,
      };

      const res = await window.sagentAPI.saveSession(sessionData);
      if (res?.error) console.error('Save Session Error:', res.error);
      loadSessions();
    } catch (e) {
      console.error('saveCurrentSession crash:', e);
    }
  };

  const handleSelectSession = async (id: string) => {
    const session = await window.sagentAPI.getSession(id);
    if (session) {
      setCurrentSessionId(id);
      currentSessionIdRef.current = id;
      return session.messages as Message[];
    }
    return null;
  };

  const handleNewChat = (): Message[] => {
    setCurrentSessionId(null);
    currentSessionIdRef.current = null;
    return [WELCOME_MSG];
  };

  const handleDeleteSession = async (id: string) => {
    await window.sagentAPI.deleteSession(id);
    loadSessions();
    return currentSessionId === id;
  };

  return {
    sessions,
    currentSessionId,
    setCurrentSessionId,
    saveCurrentSession,
    handleSelectSession,
    handleNewChat,
    handleDeleteSession,
    WELCOME_MSG,
  };
}
