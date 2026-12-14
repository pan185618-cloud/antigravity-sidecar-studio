---
name: sidecar-studio
description: 打开与使用 Sidecar Studio 三合一侧边栏工作台（工作区文件树、Word/Excel/PPT/PDF/Markdown/MP4/图片预览、划词引用、对话轨迹查看及检查更新/升级）。当用户想预览文档、浏览文件、查看对话轨迹，或要求检查/升级 Sidecar Studio 更新时触发。
---

# Sidecar Studio

## 侧边栏与文件直达链接

- 打开工作台：`[在 Sidecar Studio 中预览](sidecar://antigravity-sidecar-studio/studio/)`
- 直达文件（`.docx`/`.xlsx`/`.xls`/`.csv`/`.pptx`/`.pdf`/`.md`/`.html`/`.htm`/`.mp4`/图片/代码）：
  `[在 Sidecar Studio 中打开 <文件名>](sidecar://antigravity-sidecar-studio/studio/?file=<URL编码后的绝对路径>)`
- 路径统一正斜杠 `/`，对空格 (`%20`)、`(` (`%28`)、`)` (`%29`)、`#` (`%23`) 做 percent-encoding。

## 检查更新与升级

用户要求检查或升级插件时，必须调用内置脚本 `sidecars/studio/scripts/update.mjs`（勿自行拼装下载解压）：
- 默认插件目录：`~/.gemini/config/plugins/antigravity-sidecar-studio`（Windows PowerShell：`$env:USERPROFILE\.gemini\config\plugins\antigravity-sidecar-studio`）
- 检查更新：`node "<插件目录>/sidecars/studio/scripts/update.mjs" --check --force`
- 一键升级：`node "<插件目录>/sidecars/studio/scripts/update.mjs" --apply`（网络受限时可附加 `--mirror <https-url>`）
- 更新后 Sidecar 数秒内自动热重启。
