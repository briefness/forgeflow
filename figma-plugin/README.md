# ForgeFlow 1:1 Figma Bridge Plugin

**English** · **简体中文**

---

## English

Pixel-accurate **1:1 bidirectional import/export between ForgeFlow and Figma** (works on the free Figma Desktop app with zero external dependencies).

### 5-Second Setup
1. Open **Figma Desktop**.
2. Go to **`Plugins` → `Development` → `Import plugin from manifest...`**.
3. Select `manifest.json` inside this directory.

### Usage
- **ForgeFlow → Figma (1:1)**: Export or copy `.figma-scene.json` from ForgeFlow (**Design Studio → Figma 1:1 Bridge**), switch to **Import to Figma** in the plugin, and paste or choose the file. Frames, vector SVGs, gradients, shadows, blur/glassmorphism, text styles, and W3C Variables are reconstructed natively.
- **Figma → ForgeFlow (1:1)**: Select an artboard in Figma, click **Capture Selected Frame** in the plugin, then copy the JSON back into ForgeFlow (or push directly to the local ForgeFlow endpoint). ForgeFlow compiles it 1:1 into `.pipeline/design-prototype.html`, `design-tokens.css`, and the S5 visual verification baseline.

---

## 简体中文

实现 **ForgeFlow ↔ Figma 像素级 1:1 双向导入导出**（免费版 Figma 桌面端即可使用，零外部依赖）。

### 5 秒安装方法
1. 打开 **Figma Desktop**；
2. 顶部菜单选择 **`Plugins` → `Development` → `Import plugin from manifest...`**；
3. 选择本目录下的 `manifest.json` 即可。

### 使用方式
- **ForgeFlow → Figma (1:1)**：在 ForgeFlow「设计工作室 → Figma 1:1 桥接」导出或复制 `.figma-scene.json`，在插件中切到「导入到 Figma」粘贴/选择文件，自动还原全部画板、矢量 SVG、渐变、阴影、毛玻璃、文字与 Variables。
- **Figma → ForgeFlow (1:1)**：在 Figma 中选中画板，在插件中点击「抓取当前选中画板」，复制 JSON 粘贴回 ForgeFlow 或直推到本地 ForgeFlow 接口，系统自动 1:1 编译为 `.pipeline/design-prototype.html` + `design-tokens.css` + 视觉验收基准图。
