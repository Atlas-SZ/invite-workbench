# 贡献指南

感谢你愿意改进邀请函工作台。这是一个刻意保持轻量的本地工具：没有构建步骤、没有前端框架、没有 ORM。改动越贴近现有结构，越容易被合并。

## 开发环境

- Node.js 16.17+（本分支用 `sql.js`，不依赖 `node:sqlite`）
- macOS 或 Windows；macOS 打包需要 Xcode Command Line Tools

```bash
git clone https://github.com/Atlas-SZ/invite-workbench.git
cd invite-workbench
npm install
npm start
```

页面在 <http://127.0.0.1:4173>，改完 `app.js` / `styles.css` 刷新即可，不需要重新构建。

## 目录速览

| 文件 | 负责什么 |
| --- | --- |
| `app.js` | 前端状态、渲染、预览、分享卡片、发布调用 |
| `server.mjs` | HTTP 路由、图片落盘、COS 上传、生命周期 |
| `db.mjs` | SQLite 表结构与 JSON 状态读写 |
| `share.mjs` | Open Graph 注入与属性转义 |
| `desktop/main.cjs` | Electron 主进程，拉起服务并加载页面 |
| `scripts/smoke-test.mjs` | 端到端冒烟测试 |

## 改动约定

- **不引入构建链**。如果某个改动必须有打包器才能完成，先在 Issue 里讨论。
- **数据库迁移必须幂等**。参考 `openDatabase`：先用 `PRAGMA table_info` 检查列，再 `ALTER TABLE`。
- **前端输出一律转义**。拼 HTML 时用 `escapeHtml`；用户富文本用 `sanitizeHtml` 后再插入。
- **界面文案用中文**，代码注释保持简短英文，与现有文件一致。
- **不要提交真实数据**：`.env.local`、`data/`、`seed/`、客人信息、真实菜单截图都在 `.gitignore` 里。提交前跑 `git status` 再确认一次。
- **格式**：2 空格缩进、双引号、分号；文件名保持现有的 kebab-case / camelCase 约定。

## 增加一套邀请函模板

1. 在 `app.js` 的 `renderCopyStep()` 模板数组里增加 `[key, 名称, 描述]`。
2. 在 `renderPhonePreview()` 输出的根节点上使用 `template-<key>` class。
3. 在 `styles.css` 补工作台预览样式，在 `buildInvitationHtml()` 的内联 CSS 里补导出样式。两处必须同步，否则预览和发布结果会不一致。
4. 用手机宽度（约 360–430px）检查长菜单、无图片、超长地址三种情况。

## 测试

```bash
npm test
```

冒烟测试会启动一个临时数据目录，验证：

- 工作区能写入并读回 SQLite
- 静态页面、发布记录、二维码接口可用
- 没有 COS 配置时发布会返回明确错误，而不是静默失败
- `/uploads` 路径穿越被拦截

涉及 COS 的改动无法在 CI 外自动验证，请在 PR 描述里写清楚你手动验证了哪些场景（测试桶、地域、对象 ACL、生命周期权限）。

## 提交 PR

1. 从 `main` 开分支，一个 PR 只做一件事。
2. 说明**为什么**改、**怎么验证**；附截图或录屏更佳。
3. 确保 `npm test` 通过，且 diff 中没有密钥、本地路径、真实客人信息。
4. 如果改了数据库结构或发布路径，请在 PR 里标明兼容性与迁移方式。

提交信息建议用 `feat:` / `fix:` / `docs:` / `refactor:` / `test:` / `chore:` 前缀。

## 报告问题

普通 Bug 请开 Issue，附上 Node 版本、操作系统、复现步骤和相关日志（记得打码密钥、客人和店铺信息）。安全问题请走 [SECURITY.md](SECURITY.md)，不要公开贴出利用细节。
