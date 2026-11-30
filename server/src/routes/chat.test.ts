import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

const TEST_DATA_DIR = await vi.hoisted(async () => {
  const { mkdtempSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const dir = mkdtempSync(join(tmpdir(), 'ath-chat-runs-'));
  process.env.AI_TASK_HUB_DATA_DIR = dir;
  return dir;
});

import { rmSync } from 'node:fs';
import { eq } from 'drizzle-orm';
import { nanoid } from 'nanoid';
import { Hono } from 'hono';
import { DOC_DELIMITER, SUFFICIENT_YES, type ChatRun, type Todo } from '@ai-task-hub/shared';
import { db, runMigrations } from '../db';
import { chatRuns, messages, projects, todos } from '../db/schema';
import { ApiError } from '../lib/errors';
import { activeChats } from '../services/active-chats';
import { getChatRun, recoverInterruptedChats, stopChatRun } from '../services/chat-runs';
import { writeSettings } from '../services/settings';
import { confirmTodo } from '../services/todos';
import { chatRoutes } from './chat';
import { projectRoutes } from './projects';
import { projectTodoRoutes, todoRoutes } from './todos';

interface Upstream {
  signal: AbortSignal;
  emit: (text: string) => void;
  finish: () => void;
  fail: () => void;
}
const upstreams: Upstream[] = [];
const ids: string[] = [];
const app = new Hono();
app.onError((error, c) => {
  if (error instanceof ApiError) return c.json({ error: { code: error.code } }, error.status);
  throw error;
});
app.route('/todos', chatRoutes);
app.route('/todos', todoRoutes);
app.route('/projects', projectRoutes);
app.route('/projects', projectTodoRoutes);

beforeAll(() => {
  runMigrations();
  writeSettings({ baseUrl: 'https://model.test/v1', apiKey: 'secret-test-key', model: 'mock' });
});

afterEach(async () => {
  for (const id of ids) {
    if (activeChats.has(id)) await stopChatRun(id, getChatRun(id)!.id);
  }
  upstreams.length = 0;
  writeSettings({ baseUrl: 'https://model.test/v1', apiKey: 'secret-test-key', model: 'mock' });
  vi.unstubAllGlobals();
});

afterAll(() => {
  db.$client.close();
  rmSync(TEST_DATA_DIR, { recursive: true, force: true });
});

function seed() {
  const projectId = nanoid();
  db.insert(projects).values({ id: projectId, name: '后台生成测试', todoSeq: 1 }).run();
  const id = nanoid();
  db.insert(todos)
    .values({
      id,
      projectId,
      number: 1,
      title: '任务',
      originalDescription: '描述',
      requirementDoc: '# 旧文档',
    })
    .run();
  ids.push(id);
  return { id, projectId };
}

function mockModel() {
  vi.stubGlobal(
    'fetch',
    vi.fn<typeof fetch>().mockImplementation(async (_url, init) => {
      const signal = init!.signal as AbortSignal;
      return new Response(
        new ReadableStream<Uint8Array>({
          start(controller) {
            const emit = (text: string) =>
              controller.enqueue(
                new TextEncoder().encode(
                  `data: ${JSON.stringify({ choices: [{ delta: { content: text } }] })}\n\n`,
                ),
              );
            const abort = () => controller.error(new DOMException('Aborted', 'AbortError'));
            signal.addEventListener('abort', abort, { once: true });
            upstreams.push({
              signal,
              emit,
              finish: () => {
                emit(`\n${DOC_DELIMITER}\n# 完整文档\n${SUFFICIENT_YES}`);
                controller.enqueue(
                  new TextEncoder().encode(
                    'data: {"choices":[{"delta":{},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n',
                  ),
                );
                controller.close();
                signal.removeEventListener('abort', abort);
              },
              fail: () => controller.error(new Error('Model disconnected')),
            });
          },
        }),
      );
    }),
  );
}

async function start(id: string, signal?: AbortSignal): Promise<ChatRun> {
  const response = await app.request(`/todos/${id}/chat`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ content: '请整理需求' }),
    signal,
  });
  expect(response.status).toBe(202);
  return response.json() as Promise<ChatRun>;
}
const stored = (id: string) => db.select().from(chatRuns).where(eq(chatRuns.todoId, id)).get()!;
const history = (id: string) => db.select().from(messages).where(eq(messages.todoId, id)).all();

async function terminal(id: string, status: ChatRun['status']) {
  await vi.waitFor(() => expect(getChatRun(id)?.status).toBe(status));
  expect(activeChats.has(id)).toBe(false);
  expect(stored(id).status).toBe(status);
}

describe('server-owned chat runs', () => {
  it('creating a Todo starts one background turn using the saved original description', async () => {
    mockModel();
    const { projectId } = seed();
    const response = await app.request(`/projects/${projectId}/todos`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        title: '自动开始',
        originalDescription: '  第一条原始描述  ',
        requirementDoc: '# 导入草稿',
      }),
    });
    expect(response.status).toBe(201);
    const todo = (await response.json()) as Todo;
    ids.push(todo.id);
    expect(todo.requirementStatus).toBe('polishing');
    expect(history(todo.id)).toHaveLength(1);
    expect(history(todo.id)[0]).toMatchObject({ role: 'user', content: '第一条原始描述' });
    expect(getChatRun(todo.id)).toMatchObject({
      status: 'running',
      userMessageId: history(todo.id)[0].id,
      userContent: '第一条原始描述',
    });
    expect(upstreams).toHaveLength(1);
    const requestBody = JSON.parse(vi.mocked(fetch).mock.calls[0][1]!.body as string);
    expect(requestBody.messages.filter((m: { role: string }) => m.role === 'user')).toEqual([
      { role: 'user', content: '第一条原始描述' },
    ]);
    expect(requestBody.messages[0].content).toContain('# 导入草稿');
    upstreams[0].emit('首轮分析');
    upstreams[0].finish();
    await terminal(todo.id, 'completed');
    for (let i = 0; i < 2; i++) {
      expect((await app.request(`/todos/${todo.id}`)).status).toBe(200);
      expect((await app.request(`/todos/${todo.id}/chat`)).status).toBe(200);
    }
    expect(history(todo.id)).toHaveLength(2);
    expect(history(todo.id).filter((m) => m.role === 'user')).toHaveLength(1);
    expect(upstreams).toHaveLength(1);
  });

  it('creating without configured AI saves the first message and keeps the Todo available', async () => {
    mockModel();
    writeSettings({ baseUrl: '', apiKey: '', model: '' });
    const { projectId } = seed();
    const response = await app.request(`/projects/${projectId}/todos`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ title: '暂未配置', originalDescription: '保留原始想法' }),
    });
    expect(response.status).toBe(201);
    const todo = (await response.json()) as Todo;
    expect(todo.requirementStatus).toBe('pending');
    expect(history(todo.id)).toMatchObject([{ role: 'user', content: '保留原始想法' }]);
    expect(getChatRun(todo.id)).toBeNull();
    expect(upstreams).toHaveLength(0);
  });

  it('failure of the automatic first turn preserves the created Todo and original message', async () => {
    mockModel();
    const { projectId } = seed();
    const response = await app.request(`/projects/${projectId}/todos`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ title: '首轮失败', originalDescription: '不要丢失的想法' }),
    });
    expect(response.status).toBe(201);
    const todo = (await response.json()) as Todo;
    ids.push(todo.id);
    upstreams[0].fail();
    await terminal(todo.id, 'failed');
    expect((await app.request(`/todos/${todo.id}`)).status).toBe(200);
    expect(history(todo.id)).toMatchObject([{ role: 'user', content: '不要丢失的想法' }]);
    const retry = await start(todo.id);
    await stopChatRun(todo.id, retry.id);
  });

  it('request abort and SSE unsubscribe do not cancel generation; reconnect returns a full snapshot', async () => {
    mockModel();
    const { id } = seed();
    const request = new AbortController();
    const run = await start(id, request.signal);
    request.abort();
    const events = await app.request(`/todos/${id}/chat/${run.id}/events`);
    const reader = events.body!.getReader();
    await reader.read();
    await reader.cancel();
    expect(upstreams[0].signal.aborted).toBe(false);
    expect(() => confirmTodo(id)).toThrow(ApiError);

    upstreams[0].emit('完整的对话');
    await vi.waitFor(() => expect(stored(id).text).toBe('完整的对话'));
    const reconnected = await app.request(`/todos/${id}/chat/${run.id}/events`);
    const reconnectReader = reconnected.body!.getReader();
    const first = new TextDecoder().decode((await reconnectReader.read()).value);
    expect(first).toContain('完整的对话');
    expect(first).toContain(`"id":"${run.id}"`);
    await reconnectReader.cancel();
    upstreams[0].finish();
    await terminal(id, 'completed');
    expect(
      history(id)
        .map((m) => m.role)
        .sort(),
    ).toEqual(['assistant', 'user']);
    expect(history(id).find((m) => m.role === 'user')?.id).toBe(run.userMessageId);
    expect(history(id).find((m) => m.role === 'assistant')?.content).toBe('完整的对话');
    expect(db.select().from(todos).where(eq(todos.id, id)).get()?.requirementDoc).toBe(
      '# 完整文档',
    );
    const finalEvents = await app.request(`/todos/${id}/chat/${run.id}/events`);
    expect(await finalEvents.text()).toContain('"status":"completed"');
    expect(confirmTodo(id).requirementStatus).toBe('confirmed');
  });

  it('rejects duplicate turns, runs different Todos concurrently, and stops only the requested run', async () => {
    mockModel();
    const a = seed().id;
    const b = seed().id;
    const runA = await start(a);
    const duplicate = await app.request(`/todos/${a}/chat`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ content: '重复' }),
    });
    expect(duplicate.status).toBe(409);
    expect(history(a)).toHaveLength(1);
    await start(b);
    upstreams[0].emit('部分内容');
    const wrongRun = await app.request(`/todos/${a}/chat/wrong-id/stop`, { method: 'POST' });
    expect(wrongRun.status).toBe(404);
    expect(upstreams[0].signal.aborted).toBe(false);
    const stop = await app.request(`/todos/${a}/chat/${runA.id}/stop`, { method: 'POST' });
    expect(((await stop.json()) as ChatRun).status).toBe('cancelled');
    await terminal(a, 'cancelled');
    expect(stored(a).text).toBe('部分内容');
    expect(history(a)).toHaveLength(1);
    expect(upstreams[0].signal.aborted).toBe(true);
    expect(upstreams[1].signal.aborted).toBe(false);
    upstreams[1].emit('B 完成');
    upstreams[1].finish();
    await terminal(b, 'completed');
    const replacement = await start(a);
    expect(replacement.id).not.toBe(runA.id);
    expect((await app.request(`/todos/${a}/chat/${runA.id}/stop`, { method: 'POST' })).status).toBe(
      404,
    );
    expect(upstreams[2].signal.aborted).toBe(false);
    await stopChatRun(a, replacement.id);
  });

  it('persists upstream failures and clears the lock so sending again is possible', async () => {
    mockModel();
    const { id } = seed();
    await start(id);
    upstreams[0].emit('保留的部分内容');
    upstreams[0].fail();
    await terminal(id, 'failed');
    expect(stored(id)).toMatchObject({ text: '保留的部分内容', error: 'Model disconnected' });
    const retry = await start(id);
    await stopChatRun(id, retry.id);
  });

  it('marks persisted running tasks interrupted on startup while preserving text and completed tasks', async () => {
    mockModel();
    const { id } = seed();
    const run = await start(id);
    upstreams[0].emit('重启前内容');
    await stopChatRun(id, run.id);
    db.update(chatRuns).set({ status: 'running' }).where(eq(chatRuns.id, run.id)).run();
    const complete = seed().id;
    await start(complete);
    upstreams[1].finish();
    await terminal(complete, 'completed');
    recoverInterruptedChats();
    expect(stored(id)).toMatchObject({
      status: 'failed',
      text: '重启前内容',
      error: expect.stringContaining('重启'),
    });
    expect(stored(complete).status).toBe('completed');
    const retry = await start(id);
    await stopChatRun(id, retry.id);
  });

  it('deleting a Todo or its project cancels the upstream and cleans up the active task', async () => {
    mockModel();
    for (const deleteProject of [false, true]) {
      const { id, projectId } = seed();
      await start(id);
      const upstream = upstreams.at(-1)!;
      const response = await app.request(
        deleteProject ? `/projects/${projectId}` : `/todos/${id}`,
        { method: 'DELETE' },
      );
      expect(response.status).toBe(200);
      await vi.waitFor(() => expect(activeChats.has(id)).toBe(false));
      expect(upstream.signal.aborted).toBe(true);
      expect(stored(id)).toBeUndefined();
    }
  });
});
