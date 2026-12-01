<p align="center">
  <img src="web/public/brand/icon.svg" alt="AI Task Hub 项目图标" width="96" height="96" />
</p>

# AI Task Hub

[English](README.md) · 简体中文

本地单机的「需求打磨 + 任务管理」工作台，面向独立开发者：把模糊想法经过 AI 多轮澄清，变成一份可交付给本地 Coding Agent 的 Markdown 需求文档。

核心流程：**模糊想法 → AI 多轮澄清 → 用户手动确认 → Copy Markdown 交给 Coding Agent**。

> 重要规则：AI 只判断需求是否充分，**永远不会自动确认**。确认权始终在用户手里；已确认的需求一旦被修改，会回到「需重新确认」状态。本产品不执行任何代码。

AI Task Hub 运行在你自己的电脑上，不提供在线托管；项目、对话和 API Key 都保存在本地数据库。

## 界面演示

![按需求状态分列的项目看板](docs/screenshots/board.png)

![在左侧对话框中打磨需求，右侧实时查看 Markdown 文档](docs/screenshots/chat.png)

<p align="center">
  <img src="docs/screenshots/settings.png" alt="配置兼容 OpenAI 的 AI 模型" width="70%" />
</p>

## 目录结构

```
shared/   共享类型 / 枚举 / zod schema / 状态机 / Markdown 模板
server/   Hono API + SQLite(Drizzle) + AI 流式客户端
web/      React + Vite + Tailwind + shadcn/ui 前端
```

## 启动

环境要求：Node.js >= 22、pnpm >= 10。

```bash
pnpm install
```

### 开发模式

```bash
pnpm dev
```

- 前端：http://localhost:5173（Vite 热更新）
- API：http://127.0.0.1:8787

### 生产模式（单进程托管）

```bash
pnpm build   # 构建 web 到 web/dist
pnpm start   # server 同时托管 API 与前端静态资源
```

访问 http://127.0.0.1:8787。生产模式下端口可通过 `AI_TASK_HUB_PORT` 修改。启动时自动执行数据库 migration，无需手动建表。

## 配置

### AI 服务（必需，否则无法澄清）

启动后，在项目首页点击「去配置」或打开「设置」。使用 OpenAI 时，可选用页面内的预设并前往 OpenAI 平台创建 API Key。使用其他服务商时，填写服务商提供的三项配置（OpenAI 兼容接口）：

| 字段     | 说明                            | 示例                        |
| -------- | ------------------------------- | --------------------------- |
| Base URL | 兼容 `/chat/completions` 的地址 | `https://api.openai.com/v1` |
| API Key  | 密钥                            | `sk-...`                    |
| Model    | 模型名                          | `gpt-4o-mini`               |

填完点击「测试连接」验证模型能否返回流式文本，再点击「保存」。配置保存在本地 SQLite 中。已保存的 Key 可在 Base URL 相同的情况下留空沿用，更换地址时需重新输入。

> 安全说明：API Key 以明文存于本地数据库，设置接口仅向浏览器返回是否已保存 Key。使用 AI 时，服务端会用 Key 向你配置的服务商认证，并发送项目背景、当前需求文档和相关聊天内容。请勿把数据目录提交到 git 或分享给他人。

### 数据目录（可选）

默认数据目录为 `~/.ai-task-hub`。可用环境变量覆盖：

```bash
AI_TASK_HUB_DATA_DIR=/path/to/dir pnpm start
```

## AI 对话上下文

新建 Todo 时，原始描述会作为第一条用户消息保存；已配置 AI 服务时，会立即以该消息开始首轮分析，无需再次发送。未配置时仍可创建并保留首条消息。

完整聊天记录保存在本地数据库。发送给 AI 时，始终携带项目背景、当前需求文档和最新用户轮次，仅按预算携带最近的历史（默认最多 8 个用户轮次，包含当前轮次）。正常请求与格式补救请求均执行裁剪。

默认输入预算为约 24,000 Token，使用 UTF-8 字节数估算，并非模型精确计数；输出上限另设为 4,096 Token。固定背景、文档或当前消息过大时会优先完整保留，因此预算不是硬性上下文限制。使用小上下文模型时可调整 `server/src/ai/context.ts` 中的默认值。

当前未生成历史摘要，未写入需求文档的早期细节可能不再发送给 AI；重要决策请保留在需求文档中。

AI 生成由后端独立管理。切换 Todo、刷新或关闭浏览器页面后，只要本地服务仍在运行，生成会继续；重新打开该 Todo 会恢复已有内容和生成状态。不同 Todo 可以同时生成，同一 Todo 同时只允许一轮。点击「停止」才会主动取消该轮生成，删除 Todo 或项目也会取消相关生成。

最新一轮的状态和部分内容会定期保存到 SQLite。服务重启会将未完成的生成标记为中断并保留已保存的内容，需要重新发送消息继续；暂不支持跨服务重启自动续跑。

## 数据与备份

所有数据（项目 / Todo / 对话 / 活动记录 / 设置）都在一个 SQLite 文件里：

```
~/.ai-task-hub/data.db        # 主库
~/.ai-task-hub/data.db-wal    # WAL 日志
~/.ai-task-hub/data.db-shm    # WAL 共享内存
```

数据库运行在 WAL 模式。

### 备份

最稳妥的方式是**先停止服务**再复制整个数据目录：

```bash
cp -R ~/.ai-task-hub ~/backup/ai-task-hub-$(date +%Y%m%d)
```

不停机备份请使用 SQLite 在线备份（避免只拷主库而丢失 WAL 中未落盘的数据）：

```bash
sqlite3 ~/.ai-task-hub/data.db ".backup '/path/to/backup.db'"
```

### 恢复

停止服务后，把备份的 `data.db`（及 `-wal`/`-shm`，若存在）放回数据目录，再启动即可；启动时会自动补齐 migration。

## 测试与检查

```bash
pnpm -r test        # shared + server 单元/集成测试
pnpm typecheck      # 全包类型检查
pnpm build          # 以下测试使用生产构建
pnpm test:startup   # 空库启动、静态资源与旧库迁移
pnpm exec playwright install chromium
pnpm test:e2e       # 使用模拟模型验证浏览器流程，无需 API Key
```

## 状态机（需求状态）

`待打磨 → 打磨中 → AI 已完成分析 → 已确认`；只要需求文档非空且 AI 未在生成，用户也可从待打磨或打磨中直接确认，不受 AI 充分性判断限制。已确认后编辑文档 → `需重新确认` → 再次确认 → `已确认`；已确认后继续对话 → 回到 `打磨中`。

不变量：`已确认` 只能由用户确认动作到达，AI 的任何输出都不能直接产生 `已确认`（有单测覆盖）。

## 许可证

本项目采用 [MIT License](LICENSE)。
