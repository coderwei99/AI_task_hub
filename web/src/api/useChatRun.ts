import { useEffect, useRef } from 'react';
import { useMutation, useQuery, useQueryClient, type QueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { toast } from 'sonner';
import type { ChatRun } from '@ai-task-hub/shared';
import { getChatRun, startChatRun, stopChatRun } from './chat';
import { queryKeys } from './hooks';

const runKey = (id: string) => ['chatRun', id] as const;

function refreshAfterTurn(qc: QueryClient, id: string) {
  for (const queryKey of [
    queryKeys.messages(id),
    queryKeys.todo(id),
    queryKeys.activities(id),
    ['todos'],
    ['tasks'],
    ['projects'],
    ['project'],
  ])
    void qc.invalidateQueries({ queryKey });
}

/** Lives with the detail page so mobile tab changes cannot reset generation state. */
export function useChatRun(todoId: string) {
  const qc = useQueryClient();
  const { t } = useTranslation();
  const handledTerminal = useRef<string | null>(null);
  const query = useQuery({
    queryKey: runKey(todoId),
    queryFn: async () => {
      const before = qc.getQueryData<ChatRun | null>(runKey(todoId));
      const fetched = await getChatRun(todoId);
      const current = qc.getQueryData<ChatRun | null>(runKey(todoId));
      // A delayed GET must not overwrite a newer POST response or SSE snapshot.
      if (
        current &&
        ((current !== before && current.id !== fetched?.id) ||
          (current.id === fetched?.id && current.revision > fetched.revision))
      )
        return current;
      return fetched;
    },
    enabled: !!todoId,
    refetchOnMount: 'always',
    refetchOnWindowFocus: true,
    // Also recovers from missed terminal events and temporary SSE/network failures.
    refetchInterval: (q) => (q.state.data?.status === 'running' ? 3000 : false),
  });
  const run = query.data;
  const runId = run?.id;
  const status = run?.status;

  useEffect(() => {
    if (!runId || status !== 'running') return;
    const source = new EventSource(`/api/todos/${todoId}/chat/${runId}/events`);
    const onSnapshot = (event: MessageEvent<string>) => {
      const snapshot = JSON.parse(event.data) as ChatRun;
      if (snapshot.id !== runId || snapshot.todoId !== todoId) return;
      qc.setQueryData<ChatRun | null>(runKey(todoId), (current) => {
        if (current && (current.id !== runId || current.revision > snapshot.revision))
          return current;
        return snapshot;
      });
      if (snapshot.status !== 'running') source.close();
    };
    source.addEventListener('snapshot', onSnapshot);
    return () => source.close(); // Unsubscribe only; the server keeps generating.
  }, [todoId, runId, status, qc]);

  useEffect(() => {
    if (!run || run.status === 'running') return;
    const key = `${run.id}:${run.status}`;
    if (handledTerminal.current === key) return;
    handledTerminal.current = key;
    refreshAfterTurn(qc, run.todoId);
    if (run.status === 'failed') toast.error(run.error ?? t('chat.failed'));
    else if (run.result?.parseWarning) toast.warning(t('chat.parseWarning'));
    else if (run.result?.docRecovered) toast.info(t('chat.docRecovered'));
  }, [run, qc, t]);

  const start = useMutation({
    mutationFn: (content: string) => startChatRun(todoId, content),
    onSuccess: (snapshot) => {
      qc.setQueryData(runKey(snapshot.todoId), snapshot);
      refreshAfterTurn(qc, snapshot.todoId);
    },
    // The server may have accepted a request whose response was lost. Discover it before retrying.
    onError: () => {
      void qc.invalidateQueries({ queryKey: runKey(todoId) });
    },
  });
  const stop = useMutation({
    mutationFn: (snapshot: ChatRun) => stopChatRun(snapshot.todoId, snapshot.id),
    onSuccess: (snapshot) => {
      qc.setQueryData<ChatRun | null>(runKey(snapshot.todoId), (current) =>
        current?.id === snapshot.id ? snapshot : current,
      );
    },
  });

  return {
    run,
    busy: query.isPending || start.isPending || run?.status === 'running',
    ready: query.isSuccess,
    starting: start.isPending,
    stopping: stop.isPending,
    start: start.mutateAsync,
    stop: () => (run ? stop.mutateAsync(run) : Promise.resolve()),
  };
}

export type ChatRunController = ReturnType<typeof useChatRun>;
