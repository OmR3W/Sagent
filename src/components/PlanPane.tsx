import React from 'react';
import type { Message, Todo } from '../types';

/** Sohbetteki son todo_write listesi (ajanın planı); yoksa null. */
export const latestTodos = (messages: Message[]): Todo[] | null =>
  messages.findLast(m => m.role === 'tool' && m.meta?.todos)?.meta?.todos ?? null;

export const PlanPane: React.FC<{ todos: Todo[] | null; running: boolean }> = ({ todos, running }) => {
  if (!todos?.length) return <p className="pempty">Ajan bu sohbette henüz plan yazmadı. Çok adımlı işlerde yapılacakları burada işaretleyerek ilerler.</p>;
  const done = todos.filter(t => t.status === 'completed').length;
  return (
    <div className="pbody">
      <div className="ptop"><span>{done} / {todos.length} adım bitti</span>{running && <span className="chip run">çalışıyor</span>}</div>
      <ol className="todo">
        {todos.map((t, i) => (
          <li key={i} className={t.status === 'completed' ? 'done' : t.status === 'in_progress' ? 'now' : ''}>
            <i className="ck" aria-hidden="true" />
            <span>{t.content}</span>
            <span className="sr">{t.status === 'completed' ? 'bitti' : t.status === 'in_progress' ? 'yapılıyor' : 'sırada'}</span>
          </li>
        ))}
      </ol>
    </div>
  );
};
