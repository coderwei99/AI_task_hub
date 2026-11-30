import { asc, eq } from 'drizzle-orm';
import { nanoid } from 'nanoid';
import {
  nextRequirementStatus,
  type AiSettings,
  type ChatDoneEvent,
  type Message,
  type Todo,
} from '@ai-task-hub/shared';
import { streamChatCompletion } from '../ai/client';
import { resolveAssistantOutput } from '../ai/parser';
import { buildMessages, buildSystemPrompt } from '../ai/prompt';
import { db } from '../db';
import { messages, projects, todos } from '../db/schema';
import { LocalizedError, notFound } from '../lib/errors';
import { logActivity } from './activities';

const UPSTREAM_IDLE_TIMEOUT_MS = 120_000;

export interface ChatTurnOptions {
  todoId: string;
  content: string;
  userMessageId?: string;
  cfg: AiSettings;
  signal: AbortSignal;
  onDelta: (text: string) => void | Promise<void>;
}

export async function runChatTurn(opts: ChatTurnOptions): Promise<ChatDoneEvent> {
  const { todoId, content, cfg, signal, onDelta } = opts;

  const todo = db.select().from(todos).where(eq(todos.id, todoId)).get();
  if (!todo) throw notFound('todoNotFound');
  const project = db.select().from(projects).where(eq(projects.id, todo.projectId)).get();
  if (!project) throw notFound('projectNotFound');

  const history = db.transaction((tx) => {
    const userMessage: Message = {
      id: opts.userMessageId ?? nanoid(),
      todoId,
      role: 'user',
      content,
      createdAt: Date.now(),
    };
    const existing = tx.select().from(messages).where(eq(messages.id, userMessage.id)).get();
    if (existing) {
      // A newly created Todo already contains its original description as the first message.
      if (existing.todoId !== todoId || existing.role !== 'user' || existing.content !== content) {
        throw new LocalizedError('invalidParams');
      }
    } else {
      tx.insert(messages).values(userMessage).run();
    }

    const nextStatus = nextRequirementStatus(todo.requirementStatus, 'user_message');
    if (nextStatus !== todo.requirementStatus) {
      tx.update(todos)
        .set({ requirementStatus: nextStatus, updatedAt: Date.now() })
        .where(eq(todos.id, todoId))
        .run();
      logActivity(
        todoId,
        'requirement_status_changed',
        { from: todo.requirementStatus, to: nextStatus, reason: 'chat' },
        tx,
      );
    }
    return tx
      .select()
      .from(messages)
      .where(eq(messages.todoId, todoId))
      .orderBy(asc(messages.createdAt))
      .all();
  });

  const { text, finishReason } = await streamChatCompletion(
    cfg,
    buildMessages(project, todo, history),
    {
      onDelta,
      signal,
      idleTimeoutMs: UPSTREAM_IDLE_TIMEOUT_MS,
    },
  );

  const resolved = await resolveAssistantOutput(cfg, history, text, finishReason, {
    signal,
    context: buildSystemPrompt(project, todo),
    baseDocument: todo.requirementDoc,
  });

  if (signal.aborted) throw new LocalizedError('chatAborted');

  return db.transaction((tx) => {
    const assistantMessage: Message = {
      id: nanoid(),
      todoId,
      role: 'assistant',
      content: resolved.chatBody,
      createdAt: Date.now(),
    };
    tx.insert(messages).values(assistantMessage).run();

    const current = tx.select().from(todos).where(eq(todos.id, todoId)).get()!;
    const updates: Partial<Todo> = { updatedAt: Date.now() };
    const stale = current.requirementDoc !== todo.requirementDoc;
    const document = stale ? null : resolved.document;
    const sufficient = stale ? null : resolved.sufficient;
    let docUpdated = false;

    if (document !== null && document !== current.requirementDoc) {
      updates.requirementDoc = document;
      docUpdated = true;
      logActivity(
        todoId,
        'doc_updated',
        { source: 'ai', prevDoc: current.requirementDoc, document },
        tx,
      );
    }

    let requirementStatus = current.requirementStatus;
    if (sufficient !== null) {
      const event = sufficient ? 'ai_sufficient' : 'ai_insufficient';
      const nextStatus = nextRequirementStatus(current.requirementStatus, event);
      if (nextStatus !== current.requirementStatus) {
        updates.requirementStatus = nextStatus;
        requirementStatus = nextStatus;
        logActivity(
          todoId,
          'requirement_status_changed',
          { from: current.requirementStatus, to: nextStatus, reason: event },
          tx,
        );
      }
    }

    tx.update(todos).set(updates).where(eq(todos.id, todoId)).run();

    return {
      assistantMessageId: assistantMessage.id,
      sufficient,
      requirementStatus,
      docUpdated,
      docRecovered: !stale && resolved.docRecovered,
      parseWarning: stale || resolved.parseWarning,
    };
  });
}
