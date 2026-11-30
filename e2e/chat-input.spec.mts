import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from '@playwright/test';
import { withServer } from '../scripts/production-server.mjs';

for (const viewport of [
  { width: 1280, height: 800 },
  { width: 390, height: 844 },
]) {
  test.describe(`${viewport.width}px`, () => {
    test.use({ viewport });
    test('对话输入框随换行和折行增高，最多十行，删除与发送后回缩', async ({ page }) => {
      const dataDir = mkdtempSync(join(tmpdir(), 'ath-chat-input-'));
      try {
        await withServer(dataDir, async (url: string) => {
          const project = await (
            await page.request.post(`${url}/api/projects`, { data: { name: '输入框测试' } })
          ).json();
          const todo = await (
            await page.request.post(`${url}/api/projects/${project.id}/todos`, {
              data: { title: '输入框自适应', originalDescription: '验证输入框高度' },
            })
          ).json();
          await page.request.put(`${url}/api/settings`, {
            data: {
              baseUrl: 'https://example.test/v1',
              apiKey: 'test-key',
              model: 'mock',
            },
          });
          // Keep the server and UI real; isolate only the generation request.
          const submissions: string[] = [];
          await page.route(`**/api/todos/${todo.id}/chat`, async (route) => {
            if (route.request().method() !== 'POST') return route.continue();
            submissions.push(route.request().postDataJSON().content);
            await route.fulfill({
              json: {
                id: 'test-run',
                todoId: todo.id,
                userMessageId: 'test-user',
                userContent: submissions.at(-1),
                status: 'cancelled',
                text: '',
                revision: 1,
                result: null,
                error: null,
                createdAt: Date.now(),
                updatedAt: Date.now(),
              },
            });
          });
          await page.goto(`${url}/projects/${project.id}/todos/${todo.id}`);
          const input = page.getByPlaceholder('继续补充需求', { exact: false });
          await expect(input).toBeEnabled();
          const dimensions = () =>
            input.evaluate((el) => {
              const style = getComputedStyle(el);
              return {
                height: el.getBoundingClientRect().height,
                clientHeight: el.clientHeight,
                scrollHeight: el.scrollHeight,
                lineHeight: parseFloat(style.lineHeight),
                chrome:
                  parseFloat(style.paddingTop) +
                  parseFloat(style.paddingBottom) +
                  parseFloat(style.borderTopWidth) +
                  parseFloat(style.borderBottomWidth),
              };
            });
          const baseline = await dimensions();
          expect(baseline.height).toBe(44);
          const lines = (count: number) =>
            Array.from({ length: count }, (_, n) => `第 ${n + 1} 行`).join('\n');

          await input.fill('第一行');
          await input.press('Shift+Enter');
          await page.keyboard.insertText('第二行');
          let size = await dimensions();
          expect(size.height).toBeCloseTo(size.lineHeight * 2 + size.chrome, 0);
          expect(size.scrollHeight).toBeLessThanOrEqual(size.clientHeight + 1);
          for (const count of [5, 10]) {
            await input.fill(lines(count));
            size = await dimensions();
            expect(size.height).toBeCloseTo(size.lineHeight * count + size.chrome, 0);
            expect(size.scrollHeight).toBeLessThanOrEqual(size.clientHeight + 1);
          }
          const maximum = size.height;
          for (const count of [11, 20]) {
            await input.fill(lines(count));
            size = await dimensions();
            expect(size.height).toBe(maximum);
            expect(size.scrollHeight).toBeGreaterThan(size.clientHeight);
          }
          // The existing textarea scroll lets users reach and edit the last line.
          await input.press('ControlOrMeta+End');
          await page.keyboard.insertText('：已编辑');
          await expect(input).toHaveValue(`${lines(20)}：已编辑`);
          expect(await input.evaluate((el) => el.scrollTop)).toBeGreaterThan(0);
          await input.fill(lines(3));
          size = await dimensions();
          expect(size.height).toBeCloseTo(size.lineHeight * 3 + size.chrome, 0);
          expect(size.scrollHeight).toBeLessThanOrEqual(size.clientHeight + 1);
          await input.fill('');
          expect((await dimensions()).height).toBe(baseline.height);

          // No explicit newlines: the text must wrap naturally at the available width.
          const wrapped = '自动折行内容'.repeat(12);
          await input.fill(wrapped);
          size = await dimensions();
          expect(size.height).toBeGreaterThan(baseline.height);
          expect(size.height).toBeLessThan(maximum);
          expect(size.scrollHeight).toBeLessThanOrEqual(size.clientHeight + 1);
          await input.fill(wrapped.repeat(8));
          size = await dimensions();
          expect(size.height).toBe(maximum);
          expect(size.scrollHeight).toBeGreaterThan(size.clientHeight);
          await input.fill(wrapped);
          const wrappedHeight = (await dimensions()).height;
          expect(wrappedHeight).toBeLessThan(maximum);

          // Changing available width must remeasure automatic wrapping as well.
          await page.setViewportSize({ width: viewport.width + 200, height: viewport.height });
          await expect.poll(async () => (await dimensions()).height).toBeLessThan(wrappedHeight);
          await page.setViewportSize(viewport);
          await input.fill(lines(4));
          await page.getByRole('button', { name: '发送', exact: true }).click();
          await expect(input).toHaveValue('');
          await expect.poll(async () => (await dimensions()).height).toBe(baseline.height);
          expect(submissions).toEqual([lines(4)]);
        });
      } finally {
        rmSync(dataDir, { recursive: true, force: true });
      }
    });
  });
}
