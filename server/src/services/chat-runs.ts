import { eq } from 'drizzle-orm';
import { nanoid } from 'nanoid';
import { DEFAULT_LOCALE, formatMessage, type ChatRun, type Locale } from '@ai-task-hub/shared';
import { db } from '../db';
import { chatRuns } from '../db/schema';
import { badRequest, conflict, localizeError, notFound } from '../lib/errors';
import { activeChats } from './active-chats';
import { runChatTurn } from './chat';
import { isAiConfigured, readSettings } from './settings';
import { getTodoOrThrow } from './todos';

interface ActiveRun {
  snapshot: ChatRun;
  listeners: Set<(snapshot: ChatRun) => void>;
  timer?: ReturnType<typeof setTimeout>;
  finished?: Promise<void>;
}

const runs = new Map<string, ActiveRun>();
const SNAPSHOT_INTERVAL_MS = 50;

function publish(run: ActiveRun) {
  clearTimeout(run.timer);
  run.timer = undefined;
  run.snapshot = { ...run.snapshot, revision: run.snapshot.revision + 1, updatedAt: Date.now() };
  db.update(chatRuns).set(run.snapshot).where(eq(chatRuns.id, run.snapshot.id)).run();
  for (const listener of run.listeners) {
    // A broken subscriber must never interrupt generation or other subscribers.
    try {
      listener(run.snapshot);
    } catch {
      run.listeners.delete(listener);
    }
  }
}

export function getChatRun(todoId: string): ChatRun | null {
  getTodoOrThrow(todoId);
  return (
    runs.get(todoId)?.snapshot ??
    db.select().from(chatRuns).where(eq(chatRuns.todoId, todoId)).get() ??
    null
  );
}

export function startChatRun(
  todoId: string,
  content: string,
  locale: Locale,
  userMessageId = nanoid(),
): ChatRun {
  getTodoOrThrow(todoId);
  const cfg = readSettings();
  if (!isAiConfigured(cfg)) throw badRequest('aiNotConfigured');
  if (activeChats.has(todoId)) throw conflict('chatInProgress');

  const now = Date.now();
  const snapshot: ChatRun = {
    id: nanoid(),
    todoId,
    userMessageId,
    userContent: content,
    status: 'running',
    text: '',
    revision: 0,
    result: null,
    error: null,
    createdAt: now,
    updatedAt: now,
  };
  db.insert(chatRuns)
    .values(snapshot)
    .onConflictDoUpdate({ target: chatRuns.todoId, set: snapshot })
    .run();
  const controller = new AbortController();
  const run: ActiveRun = { snapshot, listeners: new Set() };
  activeChats.set(todoId, controller);
  runs.set(todoId, run);

  // This promise belongs to the server, never to an HTTP response or SSE connection.
  run.finished = (async () => {
    try {
      const result = await runChatTurn({
        todoId,
        content,
        cfg,
        userMessageId: snapshot.userMessageId,
        signal: controller.signal,
        onDelta: (text) => {
          run.snapshot = { ...run.snapshot, text: run.snapshot.text + text };
          run.timer ??= setTimeout(() => publish(run), SNAPSHOT_INTERVAL_MS);
        },
      });
      run.snapshot = { ...run.snapshot, status: 'completed', result };
    } catch (error) {
      run.snapshot = {
        ...run.snapshot,
        status: controller.signal.aborted ? 'cancelled' : 'failed',
        error: controller.signal.aborted
          ? null
          : localizeError(error, locale, 'aiCallFailed').replaceAll(cfg.apiKey, '[redacted]'),
      };
    } finally {
      try {
        publish(run);
      } finally {
        runs.delete(todoId);
        activeChats.delete(todoId);
        run.listeners.clear();
      }
    }
  })();
  // Consume unexpected persistence errors as well; detached work must not reject unhandled.
  void run.finished.catch((error: unknown) => console.error('Could not persist chat run', error));
  return snapshot;
}

export function subscribeChatRun(
  todoId: string,
  runId: string,
  listener: (snapshot: ChatRun) => void,
): () => void {
  const snapshot = getChatRun(todoId);
  if (!snapshot || snapshot.id !== runId) throw notFound();
  const run = runs.get(todoId);
  run?.listeners.add(listener);
  listener(snapshot);
  return () => {
    run?.listeners.delete(listener);
  };
}

export async function stopChatRun(todoId: string, runId: string): Promise<ChatRun> {
  const snapshot = getChatRun(todoId);
  if (!snapshot || snapshot.id !== runId) throw notFound();
  const run = runs.get(todoId);
  activeChats.get(todoId)?.abort();
  await run?.finished;
  return run?.snapshot ?? snapshot;
}

/** Called once after migrations. Upstream requests cannot survive a server restart. */
export function recoverInterruptedChats() {
  db.update(chatRuns)
    .set({
      status: 'failed',
      error: formatMessage(DEFAULT_LOCALE, 'chatServerRestarted'),
      updatedAt: Date.now(),
    })
    .where(eq(chatRuns.status, 'running'))
    .run();
}
