import { once } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import { createServer, type ServerResponse } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from '@playwright/test';
import { withServer } from '../scripts/production-server.mjs';

// Gate the mock model explicitly so navigation/refresh happen while generation is still running.
for (const viewport of [
  { width: 1280, height: 800 },
  { width: 390, height: 844 },
]) {
  test.describe(`${viewport.width}px`, () => {
    test.use({ viewport });
    test('切换会话与刷新后恢复生成，关闭页面后继续完成，主动停止可再次发送', async ({
      page,
      context,
    }) => {
      const responses = new Map<string, ServerResponse>();
      const calls: string[] = [];
      const aborted = new Set<string>();
      const emit = (response: ServerResponse, content: string) =>
        response.write(`data: ${JSON.stringify({ choices: [{ delta: { content } }] })}\n\n`);
      const finish = (name: string) => {
        const response = responses.get(name)!;
        emit(
          response,
          ` 完成。\n===REQUIREMENT_DOC===\n## 验收标准\n\n- ${name} 的文档\n===SUFFICIENT: YES===`,
        );
        response.end('data: {"choices":[{"delta":{},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n');
      };
      const model = createServer(async (request, response) => {
        let body = '';
        request.on('data', (chunk) => {
          body += chunk;
        });
        await once(request, 'end');
        const input = JSON.parse(body) as { messages: { role: string; content: string }[] };
        const name = input.messages.filter((m) => m.role === 'user').at(-1)!.content;
        responses.set(name, response);
        calls.push(name);
        response.on('close', () => {
          if (!response.writableEnded) aborted.add(name);
        });
        response.writeHead(200, { 'Content-Type': 'text/event-stream' });
        emit(response, `${name} 正在生成`);
      });
      const dataDir = mkdtempSync(join(tmpdir(), 'ath-background-'));
      try {
        model.listen(0, '127.0.0.1');
        await once(model, 'listening');
        const address = model.address();
        if (!address || typeof address === 'string') throw new Error('Missing model address');
        await withServer(dataDir, async (url: string) => {
          expect(
            (
              await page.request.put(`${url}/api/settings`, {
                data: {
                  baseUrl: `http://127.0.0.1:${address.port}/v1`,
                  apiKey: 'test-key',
                  model: 'mock',
                },
              })
            ).ok(),
          ).toBe(true);
          const project = await (
            await page.request.post(`${url}/api/projects`, { data: { name: '后台生成项目' } })
          ).json();
          const tasks = await Promise.all(
            ['任务 A', '任务 B'].map(async (title) =>
              (
                await page.request.post(`${url}/api/projects/${project.id}/todos`, {
                  data: { title, originalDescription: '验证后台生成' },
                })
              ).json(),
            ),
          );
          const taskUrl = (id: string) => `${url}/projects/${project.id}/todos/${id}`;
          const input = page.getByPlaceholder('继续补充需求', { exact: false });
          const send = page.getByRole('button', { name: '发送', exact: true });
          const stop = page.getByRole('button', { name: '停止', exact: true });
          const latest = async (id: string) =>
            (await page.request.get(`${url}/api/todos/${id}/chat`)).json();

          await page.goto(taskUrl(tasks[0].id));
          await input.fill('请求 A');
          await send.click();
          await expect(page.getByText('请求 A 正在生成', { exact: true })).toBeVisible();
          await page
            .getByRole('link', { name: /后台生成项目/ })
            .first()
            .click();
          await page.getByText('任务 B', { exact: true }).click();
          await input.fill('请求 B');
          await send.click();
          await expect(page.getByText('请求 B 正在生成', { exact: true })).toBeVisible();
          expect(aborted.has('请求 A')).toBe(false);

          // Return through the SPA, then reload the page while A is still generating.
          await page
            .getByRole('link', { name: /后台生成项目/ })
            .first()
            .click();
          await page.getByText('任务 A', { exact: true }).click();
          await expect(page.getByText('请求 A 正在生成', { exact: true })).toBeVisible();
          await page.reload();
          await expect(page.getByText('请求 A 正在生成', { exact: true })).toBeVisible();
          await expect(stop).toBeEnabled();
          await expect(input).toBeDisabled();
          if (viewport.width < 768) {
            await page.getByRole('tab', { name: '需求文档', exact: true }).click();
            await expect(
              page.getByRole('button', { name: '确认需求', exact: true }).first(),
            ).toBeDisabled();
            await page.getByRole('tab', { name: '对话', exact: true }).click();
            await expect(page.getByText('请求 A 正在生成', { exact: true })).toBeVisible();
            await expect(stop).toBeEnabled();
          }
          expect(calls.filter((name) => name === '请求 A')).toHaveLength(1);
          expect(aborted.size).toBe(0);

          // A completes with no page watching it; B can still be explicitly stopped.
          await page.goto(taskUrl(tasks[1].id));
          finish('请求 A');
          await expect.poll(async () => (await latest(tasks[0].id)).status).toBe('completed');
          await stop.click();
          await expect(input).toBeEnabled();
          await expect(page.getByText('已停止生成', { exact: true })).toBeVisible();
          await expect.poll(() => aborted.has('请求 B')).toBe(true);
          await input.fill('请求 B2');
          await send.click();
          await expect(page.getByText('请求 B2 正在生成', { exact: true })).toBeVisible();

          // Closing the generating page also only removes its subscription.
          const otherPage = await context.newPage();
          await page.close();
          finish('请求 B2');
          await expect
            .poll(async () =>
              (await context.request.get(`${url}/api/todos/${tasks[1].id}/chat`))
                .json()
                .then((run) => run.status),
            )
            .toBe('completed');
          await otherPage.goto(taskUrl(tasks[0].id));
          await expect(otherPage.getByText('请求 A 正在生成 完成。', { exact: true })).toHaveCount(
            1,
          );
          await expect(otherPage.getByText('请求 A', { exact: true })).toHaveCount(1);
          if (viewport.width < 768)
            await otherPage.getByRole('tab', { name: '需求文档', exact: true }).click();
          await expect(otherPage.getByText('请求 A 的文档', { exact: true })).toBeVisible();
          await otherPage.goto(taskUrl(tasks[1].id));
          await expect(otherPage.getByText('请求 B2 正在生成 完成。', { exact: true })).toHaveCount(
            1,
          );
          if (viewport.width < 768)
            await otherPage.getByRole('tab', { name: '需求文档', exact: true }).click();
          await expect(otherPage.getByText('请求 B2 的文档', { exact: true })).toBeVisible();
          expect(calls).toEqual(['请求 A', '请求 B', '请求 B2']);
          expect(aborted.has('请求 A')).toBe(false);
          expect(aborted.has('请求 B2')).toBe(false);
        });
      } finally {
        const closed = new Promise<void>((resolve) => model.close(() => resolve()));
        model.closeAllConnections();
        await closed;
        rmSync(dataDir, { recursive: true, force: true });
      }
    });
  });
}
