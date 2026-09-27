import React from 'react';
import type { BestOf } from '../hooks/useChat';

interface Props {
  group: BestOf;
  busy: Record<string, 'run' | 'ask'>;
  /** Görünen sohbet (o deneme vurgulanır). */
  current: string;
  onOpen: (id: string) => void;
  onPick: (id: string) => void;
  onCancel: () => void;
}

/** /best-of-n: denemelerin durumu, değişiklik özeti ve son yanıtı; biri seçilince projeye alınır. */
export const BestOfPanel: React.FC<Props> = ({ group, busy, current, onOpen, onPick, onCancel }) => {
  const running = group.attempts.some(a => a.state === 'run');
  return (
    <div className="bestof">
      <div className="bestof-head">
        <span>⚖ Best-of-{group.attempts.length}</span>
        <span className="bestof-prompt" title={group.prompt}>{group.prompt}</span>
        <button onClick={onCancel} title="Tüm denemeleri durdur; worktree'leri ve sohbetleri sil">Vazgeç</button>
      </div>
      {group.attempts.map((a, i) => (
        <div key={a.id} className={`bestof-row ${a.id === current ? 'bestof-row--current' : ''}`}>
          <span className="bestof-n">{i + 1}</span>
          <span className="bestof-state">
            {a.state === 'run' ? (busy[a.id] === 'ask' ? 'onay bekliyor' : 'çalışıyor…')
              : a.state === 'error' ? 'hata' : a.stat?.split('\n').at(-1)?.trim() || 'değişiklik yok'}
          </span>
          <span className="bestof-reply" title={[a.stat, a.reply].filter(Boolean).join('\n\n')}>{a.reply?.replace(/\s+/g, ' ').slice(0, 160)}</span>
          <button onClick={() => onOpen(a.id)} disabled={a.id === current}>Aç</button>
          <button onClick={() => onPick(a.id)} disabled={running} title={running ? 'Tüm denemelerin bitmesini bekle' : 'Bu denemeyi projeye al, diğerlerini sil'}>Seç</button>
        </div>
      ))}
    </div>
  );
};
