> **⚠️ Windows 7 兼容分支（legacy-win7）**
>
> 这个分支只为 **Windows 7 x64** 存在：Electron 22.3.27 / Chromium 108（2022 年），数据库从 `node:sqlite` 换成了 `sql.js`。
> **默认不维护，不承诺安全更新，也不会同步主分支的新功能。**
> Windows 10/11 与 macOS 请使用 [`main`](https://github.com/Atlas-SZ/invite-workbench) 分支。

<div align="center">

# 邀请函工作台

**Invite Workbench** · 本地优先的宴请邀请函生成器

把一份邀请函，从「改 HTML」变成「填四个步骤」。

[![License: MIT](https://img.shields.io/badge/license-MIT-2c6e61.svg)](LICENSE)
[![Node](https://img.shields.io/badge/node-%E2%89%A516.17-339933?logo=node.js&logoColor=white)](https://nodejs.org)
[![Platform](https://img.shields.io/badge/platform-macOS%20%7C%20Windows-15243b.svg)](#桌面版)
[![CI](https://github.com/Atlas-SZ/invite-workbench/actions/workflows/ci.yml/badge.svg)](https://github.com/Atlas-SZ/invite-workbench/actions/workflows/ci.yml)
[![PRs Welcome](https://img.shields.io/badge/PRs-welcome-cf8d3d.svg)](CONTRIBUTING.md)

[功能](#功能) · [快速开始](#快速开始) · [配置-COS](#配置腾讯云-cos) · [架构](#架构) · [API](#http-api) · [FAQ](#常见问题)

</div>

![邀请函工作台：客人信息、实时预览与邀请函快照](docs/screenshots/workbench.jpg)

> 截图中的「云栖小馆」、菜单与客人信息均为虚构演示数据。

---

## 这个工具解决什么问题

餐厅做一份私宴邀请函，常见流程是：设计出一张长图 → 运营在微信里逐字改 → 再找人发到服务器。每来一桌客人就重复一次，改错一个字整张图重做。

邀请函工作台把重复的部分变成结构化数据：店铺信息、预设文案、菜品与套餐、客人信息各存一份，邀请函由模板实时渲染。发布时生成一个**自包含 HTML**，上传到腾讯云 COS，并顺手产出微信分享卡片和二维码。

它主要解决三件事：

- **菜单只维护一份**：一道菜可以同时属于多个套餐，改价对所有套餐生效。
- **每份邀请函有独立链接**：按客人信息生成哈希文件名，记录存本地，可查、可删、可过期。
- **运营自己就能改**：不用打开设计软件，换文案、换图、换模板都在工作台里完成。

这是一个**本地单用户工具**，不是 SaaS：没有账号系统，数据默认不出本机，只有你主动发布的 HTML 和分享卡片会去 COS。

## 功能

- **四步成稿**：店铺信息 → 预设文案 → 客人信息 → 预览发布，左侧编辑、右侧手机实时预览。
- **菜品库 + 套餐**：分类、搜索、分页、批量选菜；套餐价与单点价分开维护。套餐是可选模板：客人可以只选单点、套餐加点，或完全不带菜单。
- **三套模板**：雅致墨绿、暖金宴请、极简留白，切换即时生效。
- **图片自动压缩**：上传时按用途把长边压到 512/1280/1600/1920 px、JPEG 质量 0.82，透明图保留 PNG；canvas 重编码顺带剥离 EXIF/GPS。9 MB 的手机照片通常降到 0.3–0.7 MB。
- **自包含 H5**：发布前把同源图片转成 data URL，单个 HTML 文件即可打开，不依赖相对路径。
- **真实发布**：写腾讯云 COS，路径形如 `invitations/2026/<16位哈希>.html`。
- **微信分享卡片**：前端 Canvas 生成 1200×630 图片（含二维码），作为 `og:image` 一并上传。
- **自动过期**：按「过期月数」同步 COS 生命周期规则，清理旧邀请函。
- **发布进度**：上传时逐步显示压缩内联、分享卡、提交任务、COS 上传、过期规则、记录写入；失败会停在出错步骤并显示原因。
- **发布记录**：客人、套餐、链接、过期时间写入 SQLite，可翻页查看和删除。
- **本地优先**：SQLite（`sql.js` 内存库，写后导出）+ 本地上传目录；图片按内容哈希落盘，数据库保持轻量。
- **桌面版**：Electron 壳内置本地服务，打包 macOS DMG/ZIP 与 Windows ZIP。

## 界面

| 邀请函（手机端输出） | 微信分享卡片 |
| :---: | :---: |
| <img src="docs/screenshots/invitation.jpg" width="300" alt="手机邀请函" /> | <img src="docs/screenshots/share-card.jpg" width="620" alt="微信分享卡片" /> |

| 菜品管理 | 套餐管理 |
| :---: | :---: |
| <img src="docs/screenshots/dishes.jpg" width="620" alt="菜品管理" /> | <img src="docs/screenshots/packages.jpg" width="620" alt="套餐管理" /> |

| 预览并发布 | 工作台设置 |
| :---: | :---: |
| <img src="docs/screenshots/publish.jpg" width="620" alt="预览并发布" /> | <img src="docs/screenshots/settings.jpg" width="620" alt="工作台设置" /> |

发布过程中会逐步显示每个阶段，失败时停在出错步骤：

![发布进度](docs/screenshots/publish-progress.jpg)

## 快速开始

**环境要求**：本分支源码运行需要 Node.js **16.17+**（数据库用 `sql.js`，不再依赖 `node:sqlite`），npm；打包运行时由 Electron 22 内置 Node 16。发布功能需要腾讯云 COS，编辑和预览不需要。

```bash
git clone https://github.com/Atlas-SZ/invite-workbench.git
cd invite-workbench
npm install
npm start
```

打开 <http://127.0.0.1:4173>。首次启动是一个空工作台：

1. 在「工作台设置」里填餐厅名称、访问域名和 COS 信息。
2. 在「套餐管理」「菜品管理」里录入菜单。
3. 回到「邀请函生成」，按四个步骤填写客人信息。
4. 点「生成并上传」，拿到邀请函链接和分享卡片。

没有 COS 也能走完前三步并实时预览，只是最后一步不能上传。

```bash
npm test          # 端到端冒烟测试（临时数据库，不碰你的数据）
npm run desktop   # 以 Electron 窗口运行
```

## 配置腾讯云 COS

### 1. 准备存储桶

- 新建 COS 存储桶，记下**存储桶名称**、**地域**（如 `ap-shanghai`）和 **APPID**。
- 准备一个可访问的**域名**：COS 默认域名或已接入 CDN 的自定义域名。邀请函链接由它拼出来。
- 对象需要匿名可读。可以在桶上开公有读，也可以保持桶私有、由本工具给单个对象设置 `public-read`（更小权限）。
- 中国大陆的自定义域名通常需要完成 ICP 备案，COS 默认域名不受此限制。

### 2. 写入配置

复制 `.env.example` 为 `.env.local`：

```dotenv
COS_BUCKET=your-bucket-1250000000
COS_REGION=ap-shanghai
COS_PUBLIC_BASE_URL=https://invite.example.com
COS_PREFIX=invitations
COS_EXPIRY_MONTHS=6

TENCENT_SECRET_ID=
TENCENT_SECRET_KEY=
TENCENT_SESSION_TOKEN=
```

也可以直接在「工作台设置 → COS 访问密钥」里填写，保存后会以 `0600` 权限写入 `.env.local`。环境变量与服务内的 `settings` 同时存在时，以界面保存的值为准。

### 3. 最小权限

发布只需要三个动作：上传对象、读取生命周期、写入生命周期。推荐单独建一个子账号或角色，按前缀授权：

```json
{
  "version": "2.0",
  "statement": [
    {
      "effect": "allow",
      "action": ["cos:PutObject", "cos:GetBucketLifecycle", "cos:PutBucketLifecycle"],
      "resource": [
        "qcs::cos:ap-shanghai:uid/1250000000:your-bucket-1250000000/invitations/*",
        "qcs::cos:ap-shanghai:uid/1250000000:your-bucket-1250000000/"
      ]
    }
  ]
}
```

把地域、APPID、桶名、前缀替换成自己的。生命周期是桶级操作，所以资源里保留了桶本身。如果密钥没有生命周期权限，上传仍会成功，只是过期规则不会更新，界面会提示这一点。

### 4. 建议使用临时密钥

长期 SecretKey 放在本地文件里始终有风险。生产环境优先用 STS 临时密钥，把 `TENCENT_SESSION_TOKEN` 一起配置；服务端会把它传给 COS SDK。同时支持 `COS_SECRET_ID`、`COS_SECRET_KEY`、`COS_SESSION_TOKEN` 这组别名。

### 5. 测试连接

「工作台设置 → 测试 COS 连接」会向 `${prefix}/.healthcheck.txt` 写一个探针对象。它验证的是**写权限**，因为有些发布密钥能写对象却不能读桶元信息。看到成功提示即可发布。

## 使用流程

1. **店铺信息**：名称、分店、地址、交通、联系人、电话；上传 Logo、主视觉、背景图、环境图。地址留空时会用详细地址生成高德地图搜索链接；填了高德分享链接则优先使用。
2. **预设文案**：标题、称呼、正文（支持粗体/斜体/列表）、结尾文案，选择模板。文案存成模板，换客人时只改称呼和预约信息。
3. **客人信息**：姓名、预约日期、到店日期、到店时间、人数、包房/座位、备注，以及本次菜单。套餐可选：不选套餐可以只勾单点菜品；选了套餐还能额外勾菜（标记为「加点」）；两者都不选就发一张不带菜单的邀请函。
4. **预览并发布**：确认固定路径、COS 状态和过期日期，点「生成并上传」。

发布成功后可以复制链接、下载分享卡片、下载 HTML 留档。

### 发布时发生了什么

1. 根据「客人 + 日期 + 时间 + 人数 + 座位 + 套餐 + 加点菜品」算出 64 位哈希，得到路径 `invitations/<到店年份>/<hash>.html`。文件名不含客人姓名，链接可以放心转发；没有加点时哈希规则与旧版一致。
2. 把手机预览里的同源图片抓取下来，转成 data URL，拼成完整 HTML。
3. 生成 1200×630 分享卡片（背景图 + 餐厅信息 + 二维码），作为 `<hash>.jpg` 上传。
4. 在 `</head>` 前注入 Open Graph / description 标签，微信抓取的是绝对地址。
5. 以 `public-read` 上传 HTML，写入 `invite-expires-at` 元信息。
6. 尽力更新 COS 生命周期规则（`expiryMonths` 对应天数）；失败不影响已完成的发布。
7. 把这次发布写入本地 `publish_records`。

## 架构

```mermaid
flowchart LR
  subgraph Local["本机（仅监听 127.0.0.1）"]
    UI["浏览器 UI<br/>app.js + index.html"]
    API["Node HTTP 服务<br/>server.mjs"]
    DB[("SQLite<br/>data/workbench.db")]
    UP["图片文件<br/>data/uploads"]
    UI <-->|"/api/*"| API
    API <--> DB
    API <--> UP
  end
  API -->|"PutObject：HTML + 分享卡片"| COS["腾讯云 COS"]
  API -->|"PutBucketLifecycle"| COS
  COS -->|"https://域名/invitations/YYYY/hash.html"| WX["微信 / 浏览器"]
```

| 层 | 选型 | 说明 |
| --- | --- | --- |
| 前端 | 原生 JavaScript + CSS | 无构建步骤、无框架；`app.js` 负责渲染与交互 |
| 服务 | Node 内置 `http` | 单文件 API + 静态文件 + COS 发布 |
| 存储 | `sql.js` | 纯 WASM SQLite，整库导出落盘；为 Electron 22 / Win7 兼容而替换 `node:sqlite` |
| 对象存储 | `cos-nodejs-sdk-v5` | 上传、对象 ACL、生命周期 |
| 二维码 | `qrcode` | 服务端输出 PNG，供分享卡片与页面使用 |
| 桌面 | Electron | 主进程选空闲端口、拉起服务、加载本地页面 |

设计上有意保持「一层薄壳」：没有 ORM、没有打包器、没有前端路由。想改一个字段，从 `db.mjs` 到 `app.js` 看一遍就能找到。

### 数据表

| 表 | 作用 |
| --- | --- |
| `meta` | 工作区 JSON：店铺、文案、模板、客人、设置等 |
| `categories` / `dishes` | 菜品分类与菜品库 |
| `packages` / `package_dishes` | 套餐及其菜品关联 |
| `publish_records` | 每次发布的客人、路径、链接、过期时间快照 |

## 数据与备份

| 运行方式 | 数据位置 |
| --- | --- |
| `npm start` / `npm run desktop` | 仓库下的 `data/` |
| 打包后的 macOS 应用 | `~/Library/Application Support/invite-workbench/data` |
| 打包后的 Windows 应用 | `%APPDATA%\invite-workbench\data` |
| 自定义 | 设置 `INVITE_DATA_DIR` 指向任意可写目录 |

备份就是拷贝整个 `data/`：`workbench.db` 是数据库，`uploads/` 是图片。迁移到另一台机器时把 `data/` 复制到对应位置即可。

桌面版首次启动时，如果 `seed/` 存在且数据库为空，会把 `seed/` 里的工作区复制过去。这是给「开箱有演示数据」的私有构建用的；公开仓库里没有 `seed/`，也不应该提交真实密钥。

## 桌面版

```bash
npm run desktop   # 开发时以 Electron 窗口运行，共用仓库 data/
npm run dist:mac  # macOS arm64：DMG + ZIP
npm run dist:win  # Windows x64：ZIP
```

产物在 `dist/`。打包版把数据库和图片放在系统用户数据目录，升级应用不会丢数据。

- 本地服务意外退出时，主进程会自动重启服务并重新加载窗口；服务日志在数据目录的 `server.log`。
- macOS 本地构建没有 Developer ID，`scripts/after-pack.cjs` 会做 ad-hoc 签名，首次打开若提示「无法验证开发者」，右键 → 打开。
- Windows 包未签名，SmartScreen 可能提示，属正常现象；正式分发建议自备证书。
- `asar` 关闭，因为服务端需要在运行时从磁盘读取 `server.mjs`。

## Windows 7 兼容版

本分支只提供 Windows 7 兼容包：

```bash
npm install
npm run dist:win7   # dist/invite-workbench-0.1.5-win7.1-win-x64.zip
```

- 目标：**Windows 7 SP1 x64**。32 位 Win7 不在本分支的构建范围（Electron 22 虽然还有 ia32，但没有测试和提供）。
- 运行时：Electron 22.3.27 / Chromium 108 / Node 16.17；打包后不需要安装 Node。
- 数据库：`sql.js`（WebAssembly），保持原有 `data/workbench.db`、`uploads/` 布局。
- 数据迁移：先在主版本应用中正常退出，确认 `workbench.db-wal` 为 0 字节，再复制整个 `data` 目录；未合并的 WAL 会被拒绝启动，避免静默丢数据。
- 安全：Chromium 108 与 Windows 7 均已停止支持；只建议在本机内网使用，不要暴露服务端口。本分支不承诺后续更新。

## 项目结构

```text
.
├── app.js                     # 前端：状态、渲染、预览、分享卡片、发布
├── index.html                 # 工作台外壳
├── styles.css                 # 工作台与邀请函预览样式
├── server.mjs                 # HTTP 服务、上传、COS 发布
├── db.mjs                     # SQLite 表结构与读写
├── share.mjs                  # Open Graph 注入与属性转义
├── desktop/main.cjs           # Electron 主进程
├── scripts/
│   ├── launch-desktop.cjs     # 以 Electron 启动开发版
│   ├── after-pack.cjs         # macOS ad-hoc 签名
│   └── smoke-test.mjs         # 端到端冒烟测试
├── build/icon.png             # 应用图标
├── docs/screenshots/          # README 截图
├── .env.example
├── LICENSE
└── package.json
```

`data/`、`dist/`、`seed/`、真实图片素材都在 `.gitignore` 里，不会进入版本库。

## HTTP API

服务只监听 `127.0.0.1`，所有接口都没有鉴权。这是本地工具的设计前提，不是遗漏。

| 方法 | 路径 | 作用 |
| --- | --- | --- |
| `GET` | `/api/state` | 读取工作区、数据体积、发布记录数 |
| `PUT` / `POST` | `/api/state` | 保存整个工作区（图片 data URL 落盘为文件） |
| `GET` | `/api/records?page=1&pageSize=8` | 发布记录分页 |
| `DELETE` | `/api/records/:id` | 删除一条发布记录（不删 COS 对象） |
| `POST` | `/api/uploads` | 上传单张图片，返回 `/uploads/...` 路径 |
| `GET` | `/api/qrcode.png?data=...&size=360` | 生成二维码 PNG |
| `GET` | `/api/oss/status` | 检查 COS 配置是否完整 |
| `POST` | `/api/oss/credentials` | 写入 SecretId/SecretKey 到 `.env.local` |
| `POST` | `/api/oss/test` | 写入探针对象，验证 COS 连接 |
| `POST` | `/api/invitations/publish` | 注入分享 meta、上传 HTML 与封面、更新生命周期 |
| `GET` | `/uploads/*` | 提供本地上传的图片 |

请求体上限 32 MB；上传只接受 `data:image/*` 的 data URL。

## 环境变量

| 变量 | 默认值 | 说明 |
| --- | --- | --- |
| `PORT` | `4173` | 本地服务端口 |
| `INVITE_DATA_DIR` | `./data` | 数据库与上传目录；桌面版指向 userData |
| `INVITE_SKIP_SEED` | 空 | 设为 `1` 时不导入 `seed/`（测试用） |
| `COS_BUCKET` | 空 | 存储桶，如 `your-bucket-1250000000` |
| `COS_REGION` | `ap-shanghai` | 存储桶地域 |
| `COS_PUBLIC_BASE_URL` | 空 | 对外访问域名 |
| `COS_PREFIX` | `invitations` | 对象前缀，也是生命周期规则的作用范围 |
| `COS_EXPIRY_MONTHS` | `6` | 自动过期月数 |
| `TENCENT_SECRET_ID` / `TENCENT_SECRET_KEY` | 空 | COS 密钥；建议使用 STS |
| `TENCENT_SESSION_TOKEN` | 空 | STS 临时凭证 token |

## 设计取舍

- **本地优先**：客人姓名、电话、菜单成本都留在本机 SQLite。服务器只在你点发布时接触数据。
- **哈希文件名**：链接不暴露客人姓名；64 位哈希足够避免碰撞，但它不是访问控制，拿到链接的人就能看。
- **自包含 HTML**：图片内联，复制一个 HTML 就能打开，也方便换静态托管。上传与内联各压缩一次，避免把几 MB 的原图塞进页面。
- **生命周期而不是定时任务**：过期交给 COS，不需要常驻进程。代价是同一前缀共用一个过期天数。
- **无框架**：约 2000 行前端代码，读起来比配置一套构建工具快。代价是没有组件复用体系。
- **客户端出分享卡**：Canvas 直接画 1200×630，所见即所得，服务端不需要图像处理依赖。

## 已知限制

- **单用户、无鉴权**：只适合本机使用。不要把服务暴露到局域网或公网；如果确实需要，请自行加反向代理鉴权和 HTTPS。
- **只支持腾讯云 COS**：没有 S3/OSS 适配层，但发布逻辑集中在 `server.mjs` 的 `handlePublish`，替换不难。
- **界面只有中文**：文案和字段都是中文，邀请函输出也是中文。
- **微信缓存**：分享卡片的 `og:image` 会被微信缓存。换图后建议发布到新路径或换客人信息，让链接变化。
- **测试覆盖有限**：`npm test` 覆盖状态往返、静态页面、二维码、未配置 COS 的报错和路径穿越；没有浏览器级 E2E。
- **版本早期**：0.1.x，数据库结构和 API 仍可能调整；升级前备份 `data/`。

## 开发

```bash
npm install
npm start        # 服务 + 页面
npm run desktop  # Electron 窗口
npm test         # 冒烟测试
```

- 前端没有构建步骤，改完 `app.js` / `styles.css` 刷新即可。
- 增加一套模板：在 `renderCopyStep` 的模板列表里加一项，在 `renderPhonePreview` 输出对应的 `template-*` class，再在 `buildInvitationHtml` 的内联 CSS 里补样式。工作台预览样式在 `styles.css`，导出样式在 `buildInvitationHtml` 里，两处都要改。
- 数据库迁移是幂等的：`openDatabase` 里用 `PRAGMA table_info` 检查列后再 `ALTER TABLE`。
- 提交前请跑 `npm test`，并确认 `git status` 里没有 `.env.local`、`data/`、`seed/`。

## 常见问题

**启动报 sql.js / wasm 相关错误？**  
确认 `node_modules/sql.js/dist/sql-wasm.wasm` 存在，并且 Node 版本不低于 16.17。打包版里这个文件位于 `resources/app/node_modules/sql.js/dist/`。

**从主版本迁移数据时提示 WAL？**  
`sql.js` 不能读取未合并的 WAL。先在主版本应用中打开数据并正常退出，确认 `workbench.db-wal` 为 0 字节，再复制整个 `data` 目录到 Win7 机器。

**端口 4173 被占用？**  
`PORT=4310 npm start`，或关掉占用端口的进程。

**测试 COS 连接失败？**  
按顺序检查：桶名是否带 APPID 后缀、地域是否与桶一致、域名是否可访问、密钥是否有 `cos:PutObject` 权限、桶策略是否允许匿名读对象。报错里的 COS 错误码通常能直接定位问题。

**点「生成并上传」提示 `Failed to fetch`？**  
这不是 COS 报错，而是页面连不上本地 Node 服务。0.1.2 起，读取上传图片失败不会再让服务退出，桌面版也会自动重启服务并刷新页面。仍然出现时，重启应用，并查看数据目录下的 `server.log` 与 `startup.log`（Windows 为 `%APPDATA%\invite-workbench\data\`，macOS 为 `~/Library/Application Support/invite-workbench/data/`）；常见诱因是图片被其他程序占用、被杀毒软件锁定，或磁盘权限变化。

**套餐是必选的吗？**  
不是。三种菜单形态都支持：只选套餐；套餐 + 额外勾选的「加点」菜品；不选套餐、只勾单点菜品。也可以什么都不选，直接发一张不带菜单的邀请函，其余信息照常展示。菜品库为空时同样可以发布。

**发布时能看到进度吗？**  
点「生成并上传」会弹出进度窗口，依次显示：压缩并内联图片（n/m）、生成分享卡片、提交发布任务、上传分享卡片、上传邀请函 HTML、配置过期规则、保存记录。失败时窗口会停在出错步骤并显示原因，方便区分是图片、本地服务还是 COS 权限问题。

**发布时提示「有图片无法读取」？**  
邀请函发布前会把图片内联进 HTML；只要有图片读不到，就会停止发布，避免生成一张破图的邀请函。回到「店铺信息」重新上传对应图片（或从素材库移除）再试。

**发布成功但链接打不开？**  
多半是 `COS_PUBLIC_BASE_URL` 与对象实际域名不一致，或桶/对象不是公有读。先在 COS 控制台直接打开对象确认。

**微信分享没有缩略图或还是旧图？**  
微信会缓存 OG 信息。确认 `og:image` 是绝对地址、图片可匿名访问；换链接或等缓存过期再试。

**Windows 提示「已保护你的电脑」？**  
安装包未签名。点「更多信息 → 仍要运行」，或自行签名后再分发。

**图片很大，邀请函很慢？**  
上传时会自动压缩：照片长边压到 1600/1920 px、JPEG 质量 0.82，透明 PNG 保留透明通道；发布内联时还会再压一次，所以以前上传的大图也不用重新传。9 MB 的手机照片通常会降到 0.3–0.7 MB。原图仍建议不要超过 10 MB，过大的文件在浏览器里解码会慢。

## English

**Invite Workbench** is a local-first invitation builder for restaurants and private dining. Describe the venue, maintain a reusable dish/package library, fill in one guest's details, preview a mobile invitation, then publish a self-contained HTML page to Tencent Cloud COS together with a 1200×630 WeChat share card and QR code. Everything else stays on your machine in SQLite; only published pages leave it.

Requires Node.js 16.17+ (this branch uses `sql.js` instead of `node:sqlite`). Tencent COS credentials are needed only for publishing.

```bash
npm install
npm start        # http://127.0.0.1:4173
npm test
npm run desktop  # Electron shell
```

MIT licensed. UI is Chinese-only for now; the invitation output is plain HTML/CSS and easy to re-theme.

## 贡献

欢迎 Issue 和 PR。提交前请读 [CONTRIBUTING.md](CONTRIBUTING.md)，并确保 `npm test` 通过、没有把密钥或本地数据带进提交。参与本项目即表示同意遵守 [CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md)。

如果这个项目对你有帮助，点个 Star 就是最好的支持。

## 许可证

[MIT](LICENSE) © 2026 blueidt

代码、样式与应用图标以 MIT 协议开源。截图中的演示数据（云栖小馆、菜单、客人）均为虚构；第三方依赖遵循各自许可证。
