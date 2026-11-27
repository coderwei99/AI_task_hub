import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from '@playwright/test';
import { withServer } from '../scripts/production-server.mjs';

test('project description length does not move board actions', async ({ page }) => {
  const dataDir = mkdtempSync(join(tmpdir(), 'ath-board-layout-'));
  try {
    await withServer(dataDir, async (url: string) => {
      const projects = [];
      for (const description of ['简短说明', '较长的项目描述和迭代目标。'.repeat(100)]) {
        const response = await page.request.post(`${url}/api/projects`, {
          data: { name: '布局测试', description },
        });
        expect(response.ok()).toBe(true);
        projects.push(await response.json());
      }

      for (const width of [1280, 1024, 375]) {
        await page.setViewportSize({ width, height: 800 });
        const positions = [];
        for (const project of projects) {
          await page.goto(`${url}/projects/${project.id}`);
          const actions = ['Copy 项目', '下载 Markdown', '新建 Todo'].map((name) =>
            page.getByRole('button', { name, exact: true }),
          );
          const boxes = [];
          for (const action of actions) {
            await expect(action).toBeVisible();
            const box = (await action.boundingBox())!;
            expect(box.x).toBeGreaterThanOrEqual(0);
            expect(box.x + box.width).toBeLessThanOrEqual(width);
            boxes.push(box);
          }
          positions.push(boxes);
        }
        expect(positions[1]).toEqual(positions[0]);
      }
    });
  } finally {
    rmSync(dataDir, { recursive: true, force: true });
  }
});
