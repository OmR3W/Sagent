import React, { useEffect, useRef, useState } from 'react';
import type { Checkpoint, Message } from '../types';
import type { RewindMode } from '../hooks/useChat';
import { t } from '../i18n';

interface Props {
  messages: Message[];
  /** Kullanıcı mesajı başına ajanın değiştirdiği dosyalar (kronolojik); null = yükleniyor. */
  files: Checkpoint[] | null;
  running: boolean;
  onGo: (index: number) => void;
  onFork: (messageId: string) => void;
  onRewind: (messageId: string, how: RewindMode) => void;
  onClose: () => void;
}

/** Esc Esc: önceki istemler; seçilene git, oradan dallan ya da konuşmayı / kodu geri al. */
export const Timeline: React.FC<Props> = ({ messages, files, running, onGo, onFork, onRewind, onClose }) => {
  const prompts = messages.map((m, index) => ({ m, index })).filter(({ m }) => m.role === 'user' && m.id && !m.summary);
  const [sel, setSel] = useState(prompts.length - 1);
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    ref.current?.focus();
  }, []);
  // Esc her yerde önce çizelgeyi kapatır (ajanı durdurma / ikinci Esc sayılmaz).
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        onClose();
      }
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [onClose]);

  const onKeyDown = (e: React.KeyboardEvent) => {
    if (e.target !== ref.current) return; // eylem düğmeleri kendi Enter'ını kullanır
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      setSel(i => Math.min(prompts.length - 1, Math.max(0, i + (e.key === 'ArrowDown' ? 1 : -1))));
    }
    if (e.key === 'Enter' && prompts[sel]) {
      e.preventDefault();
      onGo(prompts[sel].index);
    }
  };

  // Kontrol noktası sırası esas: yalnız konuşması geri alınmış mesajların dosya değişiklikleri de geri alınır.
  const at = (id: string) => files?.findIndex(c => c.messageId === id) ?? -1;
  const fromHere = (id: string) => (at(id) < 0 ? [] : [...new Set(files!.slice(at(id)).flatMap(c => c.files))]);

  return (
    <div className="timeline-anchor">
      <div className="timeline" ref={ref} tabIndex={-1} onKeyDown={onKeyDown} role="dialog" aria-label={t('Zaman çizelgesi')}>
        <div className="timeline-head">
          <span>{t('Zaman çizelgesi')}</span>
          <span className="timeline-hint">{t('↑↓ seç · Enter git · Esc kapat')}</span>
          <button onClick={onClose} title={t('Kapat (Esc)')} aria-label={t('Kapat')}>
            ✕
          </button>
        </div>
        {!prompts.length && <div className="timeline-empty">{t('Bu sohbette henüz mesaj yok.')}</div>}
        <div className="timeline-list">
          {prompts.map(({ m, index }, i) => {
            const changed = files?.[at(m.id!)]?.files ?? [];
            const restorable = fromHere(m.id!);
            return (
              <div
                key={m.id}
                className={`timeline-item ${i === sel ? 'timeline-item--active' : ''}`}
                onClick={() => setSel(i)}
                ref={i === sel ? el => el?.scrollIntoView({ block: 'nearest' }) : undefined}
              >
                <div className="timeline-row">
                  <span className="timeline-n">{i + 1}</span>
                  <span className="timeline-text">{m.content}</span>
                  {changed.length > 0 && (
                    <span className="timeline-files" title={changed.join('\n')}>
                      {changed.length} {t('dosya')}
                    </span>
                  )}
                </div>
                {i === sel && (
                  <div className="timeline-actions">
                    <button onClick={() => onGo(index)}>{t('Buraya git')}</button>
                    <button
                      onClick={() => onFork(m.id!)}
                      title={t('Bu mesajdan öncesiyle yeni sohbet; mesaj düzenlenmek üzere giriş kutusuna gelir. Asıl sohbet ve dosyalar değişmez.')}
                    >
                      {t('Buradan dallandır')}
                    </button>
                    <button
                      disabled={running}
                      onClick={() => onRewind(m.id!, 'both')}
                      title={t('Sonraki konuşmayı sil ve ajanın bu mesajdan sonraki dosya değişikliklerini geri al')}
                    >
                      {t('Konuşma + kodu geri al')}
                    </button>
                    <button disabled={running} onClick={() => onRewind(m.id!, 'conversation')} title={t('Sonraki konuşmayı sil; dosyalar kalır')}>
                      {t('Yalnız konuşma')}
                    </button>
                    <button
                      disabled={running || !restorable.length}
                      onClick={() => onRewind(m.id!, 'code')}
                      title={
                        restorable.length
                          ? t('Konuşma kalır; geri alınacak dosyalar:\n{0}', restorable.join('\n'))
                          : t('Bu mesajdan sonra ajanın değiştirdiği dosya yok')
                      }
                    >
                      {t('Yalnız kod')}
                      {restorable.length ? ` (${restorable.length})` : ''}
                    </button>
                  </div>
                )}
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
};
