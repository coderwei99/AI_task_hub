# 贡献指南

安装 Node.js 22 和仓库指定版本的 pnpm 后运行 `pnpm install`，安装依赖并启用提交前检查。

使用仓库的 Prettier 规则统一格式，包括两个空格缩进、分号、单引号和 LF 换行。VS Code 安装推荐扩展后可在保存时自动格式化。

- `pnpm format:check` 检查格式。
- `pnpm format` 格式化仓库。
- `pnpm lint` 检查代码质量与 React Hooks。

提交前检查只处理暂存文件。提交信息统一使用英文，标题遵循 `type(scope): Description` 格式。类型和范围使用小写英文，说明以大写字母开头，使用简洁的祈使句描述改动，例如：

- `feat(chat): Continue generation when switching conversations`
- `fix(chat): Prevent IME confirmation from sending messages`
- `docs(readme): Update setup instructions`

一个提交只做一件事。全仓格式化单独提交，可将其提交 SHA 写入 `.git-blame-ignore-revs`。

GitHub Actions 验证格式、Lint、类型、测试和构建。维护者可通过分支保护将 CI 设为合并前必需检查。
