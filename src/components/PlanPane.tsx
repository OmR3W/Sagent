import React, { useState } from 'react';
import type { Message, Todo } from '../types';
import { t } from '../i18n';

/** Sohbetteki son todo_write listesi (ajanın planı); yoksa null. */
export const latestTodos = (messages: Message[]): Todo[] | null => messages.findLast(m => m.role === 'tool' && m.meta?.todos)?.meta?.todos ?? null;

export const PlanPane: React.FC<{ todos: Todo[] | null; running: boolean }> = ({ todos, running }) => {
  if (!todos?.length)
    return <p className="pempty">{t('Ajan bu sohbette henüz plan yazmadı. Çok adımlı işlerde yapılacakları burada işaretleyerek ilerler.')}</p>;
  const done = todos.filter(td => td.status === 'completed').length;
  return (
    <div className="pbody">
      <div className="ptop">
        <span>
          {done} / {todos.length} {t('adım bitti')}
        </span>
        {running && <span className="chip run">{t('çalışıyor')}</span>}
      </div>
      <ol className="todo">
        {todos.map((td, i) => (
          <li key={i} className={td.status === 'completed' ? 'done' : td.status === 'in_progress' ? 'now' : ''}>
            <i className="ck" aria-hidden="true" />
            <span>{td.content}</span>
            <span className="sr">{td.status === 'completed' ? t('bitti') : td.status === 'in_progress' ? t('yapılıyor') : t('sırada')}</span>
          </li>
        ))}
      </ol>
    </div>
  );
};

/** Son kullanıcı mesajından sonra yazılan son plan: bu turun görevleri. */
export const turnTodos = (messages: Message[]): Todo[] | null => latestTodos(messages.slice(messages.findLastIndex(m => m.role === 'user') + 1));

/** Sohbetin altına sabitlenen görev kartı: bitenler işaretli, sıradaki dönen halkayla; başlığa tıklayınca kapanır. */
export const TodoCard: React.FC<{ todos: Todo[]; running: boolean }> = ({ todos, running }) => {
  const [open, setOpen] = useState(true);
  const done = todos.filter(td => td.status === 'completed').length;
  const now = todos.find(td => td.status === 'in_progress');
  return (
    <div className={`tcard${running ? ' tcard--run' : ''}`}>
      <button className="tch" onClick={() => setOpen(!open)} aria-expanded={open}>
        <b>{t('Görevler')}</b>
        <span className="tcn">
          {done}/{todos.length}
        </span>
        {!open && now && <span className="tcnow">{now.content}</span>}
        <span className="sp" />
        <span className="tchev" aria-hidden="true">
          {open ? '▾' : '▸'}
        </span>
      </button>
      {open && (
        <ol className="tcl">
          {todos.map((td, i) => (
            <li key={i} className={`tci tci--${td.status}`}>
              <i className="tco" aria-hidden="true" />
              <span>{td.content}</span>
              <span className="sr">{td.status === 'completed' ? t('bitti') : td.status === 'in_progress' ? t('yapılıyor') : t('sırada')}</span>
            </li>
          ))}
        </ol>
      )}
    </div>
  );
};
