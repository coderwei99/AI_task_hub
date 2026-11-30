import { asc, desc, eq } from 'drizzle-orm';
import { Hono } from 'hono';
import { createTodoSchema, updateTodoSchema } from '@ai-task-hub/shared';
import { db } from '../db';
import { activities, messages, todos } from '../db/schema';
import { parseBody } from '../lib/validate';
import { exportTodoMarkdown } from '../services/export';
import { documentVersions, restoreDocument } from '../services/versions';
import { confirmTodo, createTodo, getTodoOrThrow, patchTodo } from '../services/todos';
import { activeChats } from '../services/active-chats';
import { requestLocale } from '../lib/errors';
import { startChatRun } from '../services/chat-runs';
import { isAiConfigured } from '../services/settings';

export const projectTodoRoutes = new Hono();

projectTodoRoutes.get('/:projectId/todos', (c) => {
  const list = db
    .select()
    .from(todos)
    .where(eq(todos.projectId, c.req.param('projectId')))
    .orderBy(desc(todos.updatedAt))
    .all();
  return c.json(list);
});

projectTodoRoutes.post('/:projectId/todos', async (c) => {
  const input = await parseBody(c, createTodoSchema);
  const todo = createTodo(c.req.param('projectId'), input);
  if (isAiConfigured()) {
    const initialMessage = db.select().from(messages).where(eq(messages.todoId, todo.id)).get()!;
    startChatRun(todo.id, todo.originalDescription, requestLocale(c), initialMessage.id);
  }
  return c.json(getTodoOrThrow(todo.id), 201);
});

export const todoRoutes = new Hono();

todoRoutes.get('/:id/versions', (c) => c.json(documentVersions(c.req.param('id'))));
todoRoutes.post('/:id/versions/:versionId/restore', (c) =>
  c.json(restoreDocument(c.req.param('id'), c.req.param('versionId'))),
);

todoRoutes.get('/:id', (c) => c.json(getTodoOrThrow(c.req.param('id'))));

todoRoutes.patch('/:id', async (c) => {
  const input = await parseBody(c, updateTodoSchema);
  return c.json(patchTodo(c.req.param('id'), input));
});

todoRoutes.post('/:id/confirm', (c) => c.json(confirmTodo(c.req.param('id'))));

todoRoutes.get('/:id/export', (c) =>
  c.text(exportTodoMarkdown(c.req.param('id')), 200, {
    'Content-Type': 'text/markdown; charset=utf-8',
  }),
);

todoRoutes.delete('/:id', (c) => {
  const id = c.req.param('id');
  getTodoOrThrow(id);
  activeChats.get(id)?.abort();
  db.delete(todos).where(eq(todos.id, id)).run();
  return c.json({ ok: true });
});

todoRoutes.get('/:id/activities', (c) => {
  const id = c.req.param('id');
  getTodoOrThrow(id);
  const list = db
    .select()
    .from(activities)
    .where(eq(activities.todoId, id))
    .orderBy(desc(activities.createdAt))
    .all();
  return c.json(
    list.map((a) => ({ ...a, payload: JSON.parse(a.payload) as Record<string, unknown> })),
  );
});

todoRoutes.get('/:id/messages', (c) => {
  const id = c.req.param('id');
  getTodoOrThrow(id);
  const list = db
    .select()
    .from(messages)
    .where(eq(messages.todoId, id))
    .orderBy(asc(messages.createdAt))
    .all();
  return c.json(list);
});
