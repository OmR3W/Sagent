import type { Message, Todo } from './types.ts';

/** Sohbetteki son todo_write listesi (ajanın planı); yoksa null. */
export const latestTodos = (messages: Message[]): Todo[] | null => messages.findLast(m => m.role === 'tool' && m.meta?.todos)?.meta?.todos ?? null;

/** Son kullanıcı mesajından sonra yazılan son plan: bu turun görevleri. */
export const turnTodos = (messages: Message[]): Todo[] | null => latestTodos(messages.slice(messages.findLastIndex(m => m.role === 'user') + 1));
