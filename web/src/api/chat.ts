import type { ChatRun } from '@ai-task-hub/shared';
import { api } from './client';

export const getChatRun = (todoId: string) => api.get<ChatRun | null>(`/todos/${todoId}/chat`);
export const startChatRun = (todoId: string, content: string) =>
  api.post<ChatRun>(`/todos/${todoId}/chat`, { content });
export const stopChatRun = (todoId: string, runId: string) =>
  api.post<ChatRun>(`/todos/${todoId}/chat/${runId}/stop`);
