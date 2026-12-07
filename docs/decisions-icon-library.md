# Decision Log: Icon Library Modernization (Material Symbols)

- **关联 Issue**: [burnerous/antigravity-sidecar-studio#8](https://github.com/burnerous/antigravity-sidecar-studio/issues/8)
- **拷打强度**: 3（细问：检查目标、约束、取舍和默认假设）
- **状态**: 已实现并通过全量测试、独立审计复核与实机验收

## 背景与已核对事实（源码核对）

- Issue #8 反馈当前图标不好看且与 Antigravity（AGY）宿主界面风格不搭。
- 现有实现全部为手写内联 SVG，未接入第三方图标库：
  - `sidecars/studio/public/icons.js` 含 15 个高饱和 iOS 渐变方块/macOS 文件夹图标（`SQUIRCLE_ICONS` + `drop-shadow`）与 33 个线宽不均（`1.55–2.1`）的手写线性 UI/导航图标。
  - `sidecars/studio/public/index.html` 另有 6 处未收口进 `WSIcons` 的散落内联 `<svg>`（侧栏切换、刷新×3、忽略目录眼睛、长按对勾）。
  - 外观偏好机制已由 `sidecars/studio/lib/ui-prefs.mjs`、`sidecars/studio/public/app.js` 与 `sidecars/studio/public/index.html` 首屏防闪烁脚本贯通。
- 工程约束：必须 100% 离线运行；`scripts/release.mjs` 打包离线 zip 时会自动执行 `npm prune --omit=dev` 剔除开发依赖；`scripts/check-file-size.mjs` 对单文本文件限制 20 KB（`.svg` 豁免）。

## 已定决策

### 1. 改造范围：工作台全部界面图标 + 收口散落 SVG，保留品牌 Logo（Q1A）
- **结论**：统一改造 `sidecars/studio/public/icons.js` 中所有 UI/导航/文件/文件夹/Hero 图标，并将 `sidecars/studio/public/index.html` 中 6 处散落内联 SVG 统一收口进 `WSIcons`；保持插件品牌图标 `assets/logo.svg` 不变。
- **理由**：彻底消除工作台内部拟物方块、粗糙线框与散落 SVG 的割裂感，同时避免无故变动插件品牌资产。

### 2. 主图标库：Google Material Symbols（Q2B）
- **结论**：采用 **Google Material Symbols**（Apache 2.0 协议）作为工作台统一图标库。
- **理由**：与 Google Antigravity 官方设计体系血统一致，视觉融入度高且开源协议清晰。

### 3. 新版文件/文件夹图标风格：Material Symbols + 低饱和语义色（Q3A）
- **结论**：新版默认彻底移除高饱和 iOS 渐变圆角方块与阴影，改用 Material Symbols 图标配低饱和 CSS 语义色（区分文件夹、Word/Excel/PPT/PDF/MD、代码大类、媒体，普通文件跟随 `--ws-muted`），并适配默认皮肤与 `obsidian-prism` 4 套色板及明暗主题。
- **理由**：全站 100% 同一设计语言，兼顾侧边栏多文档快速扫视辨识度与双皮肤配色协调性。

### 4. 造型与字重：Rounded + Weight 400（Q4A）
- **结论**：选用 **Material Symbols Rounded**、标准字重 **400**。
- **理由**：在 12–17px 主力控件尺寸及 Windows 100%/125% 与 macOS 高分屏下清晰度最稳，微圆润端头贴合现代圆角 UI 与 `obsidian-prism` 皮肤。

### 5. 旧版去留：默认新版，允许在外观设置中切回旧版（Q5B）
- **结论**：默认启用新版 Material Symbols，同时在「外观与语言」面板新增持久化偏好项（走 `localStorage` + `/api/ui/prefs` + 首屏属性注入），允许用户切回旧版风格。
- **理由**：直接回应 Issue #8 改善默认观感，同时兼顾偏好旧风格的老用户。

### 6. 旧版切换范围：仅切换文件/文件夹与空态 Hero 图标（Q6A）
- **结论**：顶部栏、工具栏、菜单与弹窗里的线性 UI 图标始终统一使用新版 Material Symbols；切换开关仅控制**文件、文件夹与空态 Hero 图标**（新版 Material 简约 ↔ 经典彩色方块）。
- **理由**：保留老用户最在意的彩色拟物文件图标，同时避免工具栏 UI 图标双轨维护负担。

### 7. 离线工程接入：开发期脚本按清单提取精简离线 SVG Sprite（Q7A）
- **结论**：在 `sidecars/studio` 的 `devDependencies` 引入官方 Material Symbols SVG 数据包（如 `@material-symbols/svg-400`），维护图标映射清单并用脚本自动提取实际用到的图标生成精简离线 SVG Sprite（按职责拆分以符合 20 KB 单文件检查），附带 Apache-2.0 许可与来源声明。
- **理由**：借助 `release.mjs` 的 `npm prune --omit=dev`，最终离线发布包零新增运行依赖、体积增幅极小，且图标来源 100% 官方可复现、后续增删图标自动化无误。

### 8. 新版文件树视觉层次：文件夹柔和实心 + 文件镂空线框（Q8A）
- **结论**：新版文件树中，文件夹（`folder` / `folder_open`）使用柔和低饱和实心样式（Material `fill=1`），各类文件使用标准镂空线框（`fill=0`）。
- **理由**：在较窄侧边栏与多层级目录中，实心与线框的视觉重量差能快速建立目录锚点，贴合 Google Drive / ChromeOS Files 的原生观感。

## 暂未确定

- 实施期按实机效果微调低饱和语义色值（默认暗/亮主题 + `obsidian-prism` 四色板）。
- 52px 空态 `hero-workspace` 在新版下采用柔和圆角底板承托 Material 图标，避免细线硬放大发虚。
- 偏好字段采用 `fileIconStyle: 'material' | 'classic'`。

## 实施与验收要点

1. 在 `sidecars/studio` 接入 `@material-symbols/svg-400`（`devDependencies`），建立图标清单与提取脚本，产出精简离线 SVG Sprite、独立经典文件图标模块与 Apache-2.0 许可声明。
2. 改造 `WSIcons`、收口 `index.html` 6 处散落内联 SVG；在 `ui-prefs.mjs`、`app.js`、中英文 i18n、外观面板与样式表中接入 `fileIconStyle` 切换、低饱和语义色与动效适配。
3. 补充自动化测试，执行 `npm --prefix sidecars/studio test`、`npm --prefix sidecars/studio run test:prop` 及离线/明暗主题/切换实机验收。
