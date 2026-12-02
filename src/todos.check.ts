import { test } from 'node:test';
import assert from 'node:assert/strict';
import { latestTodos, turnTodos } from './todos.ts';
import type { Message, Todo } from './types.ts';

const plan = (id: string, todos: Todo[]): Message[] => [
  { role: 'assistant', content: '', toolCalls: [{ id, name: 'todo_write', args: { todos } }] } as Message,
  { role: 'tool', content: 'ok', toolCallId: id, meta: { todos } } as Message,
];
const A: Todo[] = [{ content: 'a', status: 'completed' }];
const B: Todo[] = [{ content: 'b', status: 'in_progress' }];
const user = (content: string) => ({ role: 'user', content }) as Message;

test('latestTodos returns the last list', () => {
  assert.deepEqual(latestTodos([...plan('1', A), ...plan('2', B)]), B);
});
test('latestTodos returns null without todo_write', () => {
  assert.equal(latestTodos([user('hi')]), null);
});
test('turnTodos ignores lists from before the last user message', () => {
  assert.equal(turnTodos([...plan('1', A), user('next')]), null);
});
test('turnTodos returns the list written after the last user message', () => {
  assert.deepEqual(turnTodos([user('go'), ...plan('1', B)]), B);
});
