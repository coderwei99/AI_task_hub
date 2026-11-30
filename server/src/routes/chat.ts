import { Hono } from 'hono';
import { streamSSE } from 'hono/streaming';
import { chatInputSchema, type ChatRun } from '@ai-task-hub/shared';
import { notFound, requestLocale } from '../lib/errors';
import { parseBody } from '../lib/validate';
import { getChatRun, startChatRun, stopChatRun, subscribeChatRun } from '../services/chat-runs';

export const chatRoutes = new Hono();

chatRoutes.post('/:id/chat', async (c) => {
  const input = await parseBody(c, chatInputSchema);
  return c.json(startChatRun(c.req.param('id'), input.content, requestLocale(c)), 202);
});

chatRoutes.get('/:id/chat', (c) => c.json(getChatRun(c.req.param('id'))));

chatRoutes.post('/:id/chat/:runId/stop', async (c) =>
  c.json(await stopChatRun(c.req.param('id'), c.req.param('runId'))),
);

chatRoutes.get('/:id/chat/:runId/events', (c) => {
  const todoId = c.req.param('id');
  const runId = c.req.param('runId');
  const current = getChatRun(todoId);
  if (!current || current.id !== runId) throw notFound();

  return streamSSE(c, async (stream) => {
    let pending: ChatRun | undefined;
    let wake: (() => void) | undefined;
    let disconnected = c.req.raw.signal.aborted;
    const unsubscribe = subscribeChatRun(todoId, runId, (snapshot) => {
      // Only the newest full snapshot is needed, even when a consumer is slow.
      pending = snapshot;
      wake?.();
    });
    const disconnect = () => {
      disconnected = true;
      unsubscribe();
      wake?.();
    };
    stream.onAbort(disconnect);
    c.req.raw.signal.addEventListener('abort', disconnect);
    try {
      while (!disconnected) {
        if (pending) {
          const snapshot = pending;
          pending = undefined;
          await stream.writeSSE({
            event: 'snapshot',
            id: String(snapshot.revision),
            data: JSON.stringify(snapshot),
          });
          if (snapshot.status !== 'running') break;
        } else {
          let timer: ReturnType<typeof setTimeout> | undefined;
          await new Promise<void>((resolve) => {
            wake = resolve;
            timer = setTimeout(resolve, 15_000);
          });
          clearTimeout(timer);
          wake = undefined;
          if (!pending && !disconnected) await stream.write(': keep-alive\n\n');
        }
      }
    } catch {
      // Transport failures only detach this subscriber; the server task keeps running.
    } finally {
      unsubscribe();
      c.req.raw.signal.removeEventListener('abort', disconnect);
    }
  });
});
