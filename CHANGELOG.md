# Changelog

本项目遵循 [Semantic Versioning](https://semver.org/lang/zh-CN/)。

## 0.1.1 — 2026-11-30

首个公开版本。

- 四步邀请函流程：店铺信息、预设文案、客人信息、预览发布。
- 菜品库、分类、套餐与多套餐复用；改价全局生效。
- 三套邀请函模板：雅致墨绿、暖金宴请、极简留白。
- 实时手机预览、全屏预览、自包含 HTML 导出。
- 腾讯云 COS 发布：哈希路径、`og:image` 注入、对象 ACL、生命周期自动过期。
- 1200×630 微信分享卡片（含二维码）。
- 本地 SQLite 工作区与发布记录，图片按内容哈希落盘。
- Electron 桌面版，支持 macOS DMG/ZIP 与 Windows ZIP 打包。
- 端到端冒烟测试 `npm test`。
