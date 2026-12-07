# Decision Log: Sticky Horizontal Scrollbar for Long Markdown Code Blocks

- **关联 Issue**: [burnerous/antigravity-sidecar-studio#7](https://github.com/burnerous/antigravity-sidecar-studio/issues/7)
- **拷打强度**: 3（细问：检查目标、约束、取舍和默认假设）
- **状态**: 已实现并通过全量测试与独立审计复核

## 背景与已确认事实（源码核对）

- Markdown 渲染共用 `renderMarkdownInto`（`sidecars/studio/public/previewers/text-viewer.js`），渲染到 3 个入口：`rendered`（滚 `.ws-preview-stage`）、`live` 非编辑态块（滚 `.ws-preview-stage`）、`split` 右栏（滚 `.ws-editor-pane`，输入 60ms 防抖全量重渲染）。
- 交互与样式约束：
  - `rendered` 双击直编与 `live` 单击编辑均过滤 `a, input, button`，实现时同步排除 sticky 滚动条托盘，避免拖动滚动条误切编辑态。
  - 外层容器须避免 `overflow: hidden`（会破坏 `position: sticky`），改用 `overflow: clip` 或分离上下圆角。
  - 须同时适配 `styles.css`、`themes/obsidian-prism.css` 与 `compact-chrome.css`（保留 `.ws-reader-paper pre` 等非 Markdown 样式不变）。
  - 须监听侧边栏/窗口尺寸变化（`ResizeObserver`）及 Markdown 字号变更回调，并在切换模式/销毁预览时完整释放监听器。

## 已定决策

### 1. 适用范围：Markdown `<pre>` 代码块，覆盖 `rendered` / `live` / `split`（Q1A）
- **结论**：仅针对 `.ws-md-body` 中的 `<pre>` 代码块，同时覆盖 `rendered`、`live` 预览态和 `split` 分栏右栏；不扩展至表格、公式或源码视图。
- **理由**：三个模式共用 `renderMarkdownInto` 出口，统一挂载成本低；不扩散到表格/公式可将回归面收敛到最小。

### 2. 核心路线：每块包裹 + `position: sticky` 镜像滚动条，隐藏 `<pre>` 原生横向滚动条（Q2A）
- **结论**：为代码块挂载镜像横向滚动条轨道并与 `<pre>` 双向同步 `scrollLeft`；隐藏 `<pre>` 原生横向滚动条（保留触控板、`Shift+滚轮` 与划词拖拽横向滚动），无横向溢出时不显示轨道（溢出判定留 `1px` 容差，避免 Windows 125%/150% 分数 DPI 缩放下的亚像素假溢出）。
- **理由**：原生 CSS `position: sticky` 吸底与回归底边零延迟无抖动，避免双滚动条与 JS 定位闪烁，同时保留长代码/目录树原生排版。

### 3. 视觉与 DOM 结构：一体框体 + 内嵌吸底托盘（Q3A）
- **结论**：由外层 wrapper 承担代码块的 `border`、`border-radius` 与背景色，`<pre>` 去边框只负责内容横向滚动；底部内嵌带代码框底色和顶部分隔线的紧凑托盘用于承载 sticky 横向滚动条。
- **理由**：吸底悬浮时托盘可遮挡下方代码文字避免滑块与字符重叠，滚回代码框底端时无缝融入一体框体；同步适配默认皮肤与 `obsidian-prism` 皮肤。

### 4. 短代码块策略：统一托盘外观 + 高度门槛启用 `sticky`（Q4A）
- **结论**：所有横向溢出的 `<pre>` 均显示底部托盘以保持视觉一致；仅当代码块高度达到阈值（默认 `>= 120px`）时启用 `position: sticky; bottom: 0`，更矮的短代码块保持静态贴底。
- **理由**：避免 1–3 行短代码块刚从视口底边露头时被吸底托盘遮盖可见行，且不破坏短/长代码块的视觉一致性。

### 5. 托盘尺寸与拖拽手感：紧凑可拖 12–14px（Q5A）
- **结论**：托盘总高约 `12–14px`，带代码框底色与 `1px` 顶部分隔线，内部横向滚动条保留 6–8px 滑块加少量上下留白、hover 时滑块提亮。
- **理由**：在保持全站细滚动条美学与最小代码遮挡的前提下，提供稳定的鼠标拖拽热区。

### 6. `split` 实时编辑横向滚动保持：按序恢复 `scrollLeft`（Q6A）
- **结论**：`split` 分栏 60ms 防抖重渲染右侧预览前，按顺序记录各 `<pre>` 的 `scrollLeft`，重渲染并挂载同步条后还原。
- **理由**：改动约 10 行代码，避免边看超宽代码块边在左侧编辑时每次输入都被弹回最左端。

## 暂未确定

- 无会改变架构方向的关键待定项（具体像素/阈值可在实测观感微调，例如 `120px` 门槛或 `12–14px` 托盘高度）。

## 下一步（待确认执行）

1. 在 `sidecars/studio/public/previewers/text-viewer.js` 实现代码块包裹、镜像 sticky 滚动条挂载/双向同步、`ResizeObserver` + 字号变更重算、资源释放、编辑点击/双击隔离与 `split` 的 `scrollLeft` 保持。
2. 在 `sidecars/studio/public/styles.css`、`sidecars/studio/public/themes/obsidian-prism.css` 与 `sidecars/studio/public/compact-chrome.css` 迁移一体框体与吸底托盘样式（使用 `overflow: clip` 保护 `sticky`）。
3. 补充自动化测试，并运行 `npm --prefix sidecars/studio test` 与 `npm --prefix sidecars/studio run test:prop` 验证；必要时在浏览器实测默认皮肤 + `obsidian-prism` 皮肤与暗/亮主题效果。
