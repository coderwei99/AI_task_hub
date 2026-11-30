import { memo, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Link } from 'react-router';
import { Check, Loader2, Send, Settings2, Sparkles, Square } from 'lucide-react';
import { toast } from 'sonner';
import { useTranslation } from 'react-i18next';
import { DOC_DELIMITER, type RequirementStatus, type Todo } from '@ai-task-hub/shared';
import type { ChatRunController } from '@/api/useChatRun';
import { useMessages, useSettings } from '@/api/hooks';
import { Markdown } from '@/components/Markdown';
import { Button } from '@/components/ui/button';
import { Textarea } from '@/components/ui/textarea';
import { cn } from '@/lib/utils';

// 流式显示时分隔符可能只到达一半，需把结尾的部分分隔符也裁掉，避免 "===RE" 闪进气泡。
function splitChatStream(text: string): { body: string; docPhase: boolean } {
  const idx = text.indexOf(DOC_DELIMITER);
  if (idx >= 0) return { body: text.slice(0, idx), docPhase: true };
  for (let n = Math.min(DOC_DELIMITER.length - 1, text.length); n > 0; n--) {
    if (text.endsWith(DOC_DELIMITER.slice(0, n))) {
      return { body: text.slice(0, text.length - n), docPhase: false };
    }
  }
  return { body: text, docPhase: false };
}

interface ChatPanelProps {
  todo: Todo;
  onConfirm: () => void;
  chat: ChatRunController;
}

export function ChatPanel({ todo, onConfirm, chat }: ChatPanelProps) {
  const { t } = useTranslation();
  const { data: messages } = useMessages(todo.id);
  const { data: settings } = useSettings();
  const [input, setInput] = useState('');
  const [pendingUser, setPendingUser] = useState<string | null>(null);
  const sendingRef = useRef(false);
  const composingRef = useRef(false);
  const submittedRun = useRef<string | null>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const { run, busy: streaming } = chat;
  const streamText = run?.text ?? '';

  const configured = settings
    ? Boolean(settings.baseUrl && settings.hasApiKey && settings.model)
    : true;
  const list = messages ?? [];
  const { body: displayText, docPhase } = splitChatStream(streamText);
  const empty = list.length === 0 && !pendingUser && !run && !streaming;

  useLayoutEffect(() => {
    const el = inputRef.current;
    if (!el) return;
    const resize = () => {
      // Reset before measuring so deletion and clearing can shrink the input too.
      el.style.height = 'auto';
      // A wrapping placeholder must not increase the height of an empty input.
      if (!el.value) return;
      const border = el.offsetHeight - el.clientHeight;
      el.style.height = `${el.scrollHeight + border}px`;
    };
    resize();
    let width = el.getBoundingClientRect().width;
    const observer = new ResizeObserver(() => {
      const nextWidth = el.getBoundingClientRect().width;
      if (nextWidth === width) return;
      width = nextWidth;
      resize();
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, [input, configured]);

  useEffect(() => {
    const el = scrollRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [messages, streamText, pendingUser]);

  useEffect(() => {
    if (run?.status === 'failed' && submittedRun.current === run.id) {
      setInput(run.userContent);
      submittedRun.current = null;
    }
  }, [run]);

  async function send() {
    const content = input.trim();
    if (!content || sendingRef.current || streaming || !chat.ready || !configured) return;
    sendingRef.current = true;
    setInput('');
    setPendingUser(content);
    try {
      const snapshot = await chat.start(content);
      submittedRun.current = snapshot.id;
    } catch (e) {
      setInput(content);
      toast.error(e instanceof Error ? e.message : t('chat.failed'));
    } finally {
      sendingRef.current = false;
      setPendingUser(null);
    }
  }

  async function stop() {
    try {
      await chat.stop();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : t('chat.failed'));
    }
  }

  const pendingContent =
    run && !list.some((m) => m.id === run.userMessageId) ? run.userContent : pendingUser;
  const showOutput =
    run &&
    (run.status !== 'completed' || !list.some((m) => m.id === run.result?.assistantMessageId));

  const bannerStatus: RequirementStatus = streaming ? 'polishing' : todo.requirementStatus;

  return (
    <div className="flex w-full min-w-0 flex-col md:w-[55%] md:border-r">
      <div className="border-b px-4 py-2 text-sm font-medium">{t('chat.header')}</div>

      <div ref={scrollRef} className="min-h-0 flex-1 space-y-4 overflow-y-auto p-4">
        {empty ? (
          <div className="flex h-full flex-col items-center justify-center gap-2 text-center text-sm text-muted-foreground">
            <p>{t('chat.emptyTitle')}</p>
            <p className="text-xs">{t('chat.emptyHint')}</p>
          </div>
        ) : (
          <>
            {list.map((m) => (
              <Bubble key={m.id} role={m.role} content={m.content} />
            ))}
            {pendingContent && <Bubble role="user" content={pendingContent} />}
            {(showOutput || (streaming && !run)) && (
              <Bubble
                role="assistant"
                content={displayText}
                streaming={run?.status === 'running'}
                tail={streaming && docPhase ? t('chat.organizing') : undefined}
              />
            )}
          </>
        )}
        {run?.status === 'failed' && (
          <p role="alert" className="text-sm text-destructive">
            {run.error ?? t('chat.failed')}
          </p>
        )}
        {run?.status === 'cancelled' && (
          <p className="text-sm text-muted-foreground">{t('chat.stopped')}</p>
        )}
      </div>

      <StatusBanner status={bannerStatus} streaming={streaming} onConfirm={onConfirm} />

      <div className="border-t p-3">
        {configured ? (
          <div className="flex items-end gap-2">
            <Textarea
              ref={inputRef}
              value={input}
              onChange={(e) => setInput(e.target.value)}
              onCompositionStart={() => {
                composingRef.current = true;
              }}
              onCompositionEnd={() => {
                composingRef.current = false;
              }}
              onKeyDown={(e) => {
                // Let the IME confirm candidates/pinyin. Safari may report isComposing=false
                // for the confirming Enter, but still identifies it with keyCode 229.
                if (
                  composingRef.current ||
                  e.nativeEvent.isComposing ||
                  e.nativeEvent.keyCode === 229
                )
                  return;
                if (e.key === 'Enter' && !e.shiftKey) {
                  e.preventDefault();
                  send();
                }
              }}
              disabled={streaming || !chat.ready}
              placeholder={t('chat.placeholder')}
              className="field-sizing-fixed max-h-[calc(10lh+1rem+2px)] min-h-[44px] flex-1 resize-none"
              rows={1}
            />
            {streaming ? (
              <Button
                variant="outline"
                onClick={stop}
                disabled={!run || chat.starting || chat.stopping || run.status !== 'running'}
                className="shrink-0"
              >
                <Square /> {t('chat.stop')}
              </Button>
            ) : (
              <Button onClick={send} disabled={!input.trim() || !chat.ready} className="shrink-0">
                <Send /> {t('chat.send')}
              </Button>
            )}
          </div>
        ) : (
          <div className="flex items-center justify-between gap-3 rounded-md border border-dashed p-3 text-sm">
            <span className="text-muted-foreground">{t('chat.notConfigured')}</span>
            <Button variant="outline" size="sm" asChild>
              <Link to="/settings">
                <Settings2 /> {t('chat.goConfigure')}
              </Link>
            </Button>
          </div>
        )}
      </div>
    </div>
  );
}

const Bubble = memo(function Bubble({
  role,
  content,
  streaming,
  tail,
}: {
  role: 'user' | 'assistant';
  content: string;
  streaming?: boolean;
  tail?: string;
}) {
  const isUser = role === 'user';
  return (
    <div className={cn('flex', isUser ? 'justify-end' : 'justify-start')}>
      <div
        className={cn(
          'max-w-[85%] rounded-lg px-3 py-2 text-sm',
          isUser ? 'bg-primary text-primary-foreground' : 'bg-muted',
        )}
      >
        {isUser ? (
          <p className="whitespace-pre-wrap break-words">{content}</p>
        ) : (
          <Markdown content={content} className="text-sm" />
        )}
        {tail && (
          <p className="mt-1 flex items-center gap-1 text-xs text-muted-foreground">
            <Loader2 className="size-3 animate-spin" /> {tail}
          </p>
        )}
        {streaming && !tail && (
          <span className="ml-0.5 inline-block h-4 w-1.5 animate-pulse bg-foreground/60 align-middle" />
        )}
      </div>
    </div>
  );
});

function StatusBanner({
  status,
  streaming,
  onConfirm,
}: {
  status: RequirementStatus;
  streaming: boolean;
  onConfirm: () => void;
}) {
  const { t } = useTranslation();
  if (status === 'polishing') {
    return (
      <div className="flex items-center gap-2 border-t bg-muted/40 px-4 py-2 text-sm text-muted-foreground">
        {streaming && <Loader2 className="size-4 animate-spin" />}
        {streaming ? t('chat.polishing') : t('chat.needsInput')}
      </div>
    );
  }
  if (status === 'ai_ready' || status === 'reconfirm') {
    return (
      <div className="flex items-center justify-between gap-2 border-t bg-primary/5 px-4 py-2 text-sm">
        <span className="flex items-center gap-2">
          <Sparkles className="size-4 shrink-0 text-primary" />
          {status === 'ai_ready' ? t('chat.aiReady') : t('chat.reconfirm')}
        </span>
        <Button size="sm" onClick={onConfirm} disabled={streaming} className="shrink-0">
          <Check /> {t('todo.confirm')}
        </Button>
      </div>
    );
  }
  if (status === 'confirmed') {
    return (
      <div className="flex items-center gap-2 border-t bg-muted/40 px-4 py-2 text-sm text-muted-foreground">
        <Check className="size-4 text-green-600 dark:text-green-400" /> {t('chat.confirmedBanner')}
      </div>
    );
  }
  return null;
}
