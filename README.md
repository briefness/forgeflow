# ForgeFlow — 本地 & 云端全自动 SDLC 研发与线上止损平台

[![CI](https://github.com/briefness/forgeflow/actions/workflows/ci.yml/badge.svg)](https://github.com/briefness/forgeflow/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](./LICENSE)

ForgeFlow 是一个可本地单机运行、也可直接部署至云端服务器的 **团队多用户全生命周期（S1–S6 + Day-2 Ops）自主研发编排平台**。内置多技术栈 Profile、6 层防死循环自愈引擎、Web/Mobile/API 多端真实验收（含无头 Chrome CDP 双端截图与 7 种移动端真机池适配）、多目标发布适配器、上线后 Watchdog 巡检 + 一键回滚 + AI 自动热修，以及开箱即用的 Vue 3 Web 控制台。

---

## 全生命周期架构

```mermaid
flowchart LR
  S1["S1 需求与栈识别"] --> G0{"Gate 0 PRD 边界确认（可选）"}
  G0 -->|通过| S2["S2 架构 Schema & AI 创意主创设计"]
  G0 -->|退回修订| S1
  S2 --> G1{"Gate 1 架构 + 交互原型 & Figma 导出拍板"}
  G1 -->|通过| S3["S3 任务拆解与 SHA-256 测试锁定"]
  G1 -->|退回修订| S2
  S3 --> G1B{"Gate 1.5 锁定验收用例确认（可选）"}
  G1B -->|通过| S4["S4 编码、高危 SQL 审批与 6 层防死循环自愈"]
  G1B -->|退回修订| S3
  S4 --> S5["S5 四维真实验收（Chrome CDP / VLM 视觉对齐 / DAST / 弱网 / 压测）"]
  S5 --> G2{"Gate 2 实时预发试玩 & 上线审批"}
  G2 -->|准予发布| S6["S6 多目标部署与 Release Tag"]
  S6 --> WD["Day-2 Watchdog 巡检 / Sentry & Alertmanager 接警"]
  WD -->|线上异常| RB["秒级回滚历史 Release Tag"]
  RB --> HF["一键 AI 热修 + 锁死回归测试 → 重走 S4-S6 自动结单"]
```

---

## 核心能力

### 1. S1–S6 全流程编排与防死循环自愈

- **6 层防死循环引擎**（`src/core/anti-loop.ts`）：爆炸半径拦截（`stop_blast_radius`）、空补丁拦截（`stop_no_op`）、归一化错误指纹去重（`stop_duplicate_error`）、工作区 Git 哈希 A↔B 振荡检测（`stop_oscillation`）、门禁倒退自动回滚（`revert_regression`）+ 失败记忆注入、SHA-256 锁定测试防篡改。
- **破坏性 SQL 迁移门禁与高危人工审批**（`src/core/migration-guard.ts`）：在执行 `migrate` 触碰数据库前自动拦截 `DROP TABLE`、`DROP COLUMN`、`TRUNCATE` 与无 `WHERE` 全表 `DELETE`，并转入 `GATE_DESTRUCTIVE_SQL` 高危人工审批（管理员授权方可放行，或一键打回改写为非破坏性兼容迁移）。
- **按需可配的人工审核矩阵**：支持 **卡点 0（S1 需求边界确认 `GATE_0_PRD`，可选）**、**卡点 1（S2 架构 Schema 与 UI 设计稿确认 `GATE_1_SPEC`，默认开启）**、**卡点 1.5（S3 任务切片与 SHA-256 锁定验收测试确认 `GATE_1B_TESTS`，可选）**、**卡点 2（S5 预发四维验收与上线放行 `GATE_2_RELEASE`，默认开启）**，审批卡片同屏聚合各阶段决策摘要与实时预发试玩入口；无人值守模式下高危风险（删表 SQL / 超预算 / 冻结窗 / 死循环）仍自动熔断保护。
- **多模型 / CLI Runner 接入**（`src/core/runners/`, `src/core/repo-map.ts`）：默认内置零成本 `builtin-sandbox` 用于演练验证；配置 `OPENAI_API_KEY` / `ANTHROPIC_API_KEY` / `GEMINI_API_KEY` 或本机 `claude` / `codex` CLI 后即可切换真实大模型写业务代码——支持 **Aider 式 `SEARCH/REPLACE` 精准局部补丁**、**结构化 Repo Map 符号索引**、自动读取仓库内 `AGENTS.md` / `CLAUDE.md`，并内置 `429`/`5xx` 指数退避重试与超时保护。
- **新旧项目双模、反 AI 味创意设计系统与 Figma 协同导出**（`src/core/design-system.ts`, `src/core/brownfield.ts`, `src/core/git.ts`）：
  - **新项目千人千面创意设计**：接入真实大模型时，S2 拆分独立 `creative-director` 艺术主创轮次（从产品本质推导感官隐喻与专属招牌交互载体，从零原创产出 `DESIGN.md`、物理同源 `.pipeline/design-tokens.css` 与沙箱可交互原型 `.pipeline/design-prototype.html`），并支持 **S2 无头 Chrome 真机渲染 → 多模态 VLM 艺术总监自审打磨闭环**；离线 `$0` 沙箱内置业务语义色彩衍生（强制 WCAG AA ≥ 4.5:1）、同心圆角、表面肌理、6 种业务/叙事官网拓扑、按区域混搭的模块化美学原语与 GPU 物理动效（含 `prefers-reduced-motion` 降级）；Gate 1 与文件浏览器支持全程沙箱 `<iframe sandbox="allow-scripts">` 实时交互预览。
  - **一键导出 Figma 可编辑设计文件**：自动同步产出 **Figma 多画板可编辑矢量分层稿（`.pipeline/design-figma.svg`，含设计系统色板画板 + Desktop `1440×900` + Mobile `390×844` 纯矢量图层与可编辑文本节点，支持一键复制后直接在 Figma 画布按 `⌘V` / `Ctrl+V` 粘贴为原生图层或拖入 `.svg`）** 以及 **W3C DTCG 标准 Figma Variables（`.pipeline/design-tokens.figma.json`，可直接导入 Figma Variables / Tokens Studio）**。
  - **新旧项目通用设计稿 & 情绪板导入**：支持上传最多 4 张 PNG / JPG / WebP（魔数校验）并区分「精确设计稿（按图还原）」与「风格情绪板（提取配色与气质）」，原生兼容粘贴 Figma Variables / W3C `$value` Design Tokens JSON 与 `:root` CSS 变量，配置 VLM 时自动提取视觉 DNA 写入 `DESIGN.md`，S5 自动执行双图还原度比对；同时内置 Anti-Slop 静态审美门禁（拦截廉价紫蓝渐变、悬浮光球、裸 `outline-none`、`transition: all` 与空泛占位文案）。
  - **存量旧项目（Brownfield）零打扰保原风**：克隆 `repoUrl` 后自动识别为 `preserve-existing`（扫描既有 UI 组件库、CSS 变量与根 `DESIGN.md`，**绝不乱出新设计稿或破坏原有视觉风格**）；**零配置自动探测** Node.js (`pnpm`/`yarn`/`npm`)、Python (`pytest`)、Go (`go test/vet/build`)、Rust (`cargo`)、Java (`mvn`/`gradle`) 原生命令（支持在项目设置中覆写 `customCommands` 与自定义多语言 Docker 沙箱镜像 `sandboxImage`）；自动切换 **Diff-Only 增量质量与安全门禁**；交付支持「直接推送 Release Tag」或 **「隔离分支 + 自动创建 GitHub PR（`gitDeliveryMode: pull-request`）」**。
- **独立对抗式 Code Review Agent**（`src/core/code-reviewer.ts`）：在 S5 验收阶段以完全独立的只读上下文审查 `git diff` 与规范（拦截 SQL 拼接、命令注入、DOM XSS、无条件全表删库及 AI 发现的越权/幂等/竞态高危问题），发现 Critical 漏洞直接自动回流 S4 修复重验。

### 2. 多端真实验收门禁（S5）

- **需求驱动的锁定式业务验收剧本引擎**（`src/core/acceptance-runner.ts`）：S3 自动生成并 **SHA-256 锁死** `.pipeline/acceptance-scenarios.json`（禁止 AI 偷改用例），S5 由真实无头 Chrome CDP 与接口引擎逐步执行 `goto` 路由跳转、`fill`/`select`/`click` 真实交互、`assert_url`/`assert_text`/`assert_absent`、`reload` 强制刷新验持久化、`api_assert` 业务规则与状态机流转，并实时拦截交互过程中任何非预期 API `4xx/5xx`；任何一步失败自动留存当前 URL、Console/网络异常列表与失败现场 PNG 截图。
- **任意公司仓库自定义起服探针**：项目配置支持填写 `appStartCommand`（如 `npm run start`）与 `appHealthPath`（如 `/healthz`），导入公司现有 Vue/React/Next.js/Express/Python 仓库同样可直接拉起跑真浏览器业务剧本与安全/压测门禁。
- **Web 真无头浏览器 CDP 验收与多模态 AI 视觉 QA**（`src/core/web-browser-verifier.ts`, `src/core/visual-qa.ts`）：零额外依赖直连 Chrome/Chromium CDP，自动执行 Desktop（1280×800）+ Mobile（390×844）真实填表点击、零 `console.error`/未捕获异常断言、CDP 真实断网 UI 提示与防卡死测试，并归档双端 PNG 截图至控制台预览；配置任意多模态模型（OpenAI / Anthropic / Gemini）后自动启用 **Midscene 式 VLM 视觉 QA**，直接看真实截图自动排查白屏、排版重叠、文字乱码与控件缺失（未配密钥时自动降级为 PNG 完整性校验不阻塞）。
- **移动端 7 种真机池策略（支持自选 + 自动兜底）**（`src/core/mobile-verifier.ts`）：
  - `auto`（真机优先自动降级兜底）、`local-usb`（本机 USB 真机 / iOS 模拟器）、`remote-adb`（GADS / Sonic / STF 远程 ADB 隧道 + logcat）、`appium-farm`（Appium Device Farm / Sonic / GADS HTTP API）、`cloud-farm`（BrowserStack / Firebase / Maestro Cloud）、`redroid-docker`（开源云手机容器）、`contract-only`（纯云端契约兜底），另支持 `mobileStrictRealDevice` 强制真机门禁开关。
  - 静态与运行时同步校验 Store 配置（`app.json` / `eas.json`）、Maestro 与 `testID` 100% 交叉匹配、SafeArea / `>=44pt` 触控热区、离线重试与明文密钥禁令。
- **API / 安全 / 弱网 / 混沌 / 性能 / 变异测试与像素对比全维实测**（`src/core/runtime-verifier.ts`, `src/core/mutation-tester.ts`, `src/core/shadow-replay.ts`）：
  - 子进程隔离起服，动态执行 SQLi / XSS / 路径穿越 / 畸形与超大包 DoS / 安全响应头检测（DAST）、Slow-3G 慢分片、半途断连与 **混沌故障注入（并发 TCP 闪断风暴 + 畸形冲击恢复）**、30 并发混合读写 P95 延迟与吞吐基线。
  - **Stryker 式增量变异测试**：自动向核心业务逻辑注入单点变异体并重跑锁定测试（`finally` 原子恢复原字节），测试无法击杀变异体直接暴露并拦截「AI 写水测试」。
  - **Argos 式版本间像素基线回归对比**：纯 Node 解码 PNG 逐像素对比上个稳定版截图基线（S6 发布后自动存档基线），精准拦截意外样式崩坏与分辨率突变。
  - **GoReplay 式只读影子流量回放**：当配置了 `productionUrl` 时，自动将只读请求同时回放至生产基线与预发候选实例，提前拦截状态码退化与 JSON 破坏性字段缺失。
- **Gate 2 临时在线实时预览环境**（`src/core/preview-manager.ts`）：类似 Vercel Preview / Uffizzi，在审批前一键拉起当前版本的隔离预览服务并通过 `/preview/:runId/` 反向代理直接点击体验真机效果，审批完成或空闲 15 分钟自动回收释放端口。

### 3. 本地 & 云端多目标发布与安全护栏（S6）

- **平台自身**：支持本地单机零登录模式（`local`）与云端团队多人 RBAC 模式（`team`，`admin` / `developer` / `viewer` + Personal API Token `ff_pat_*` + 登录限流 `429` + 包体上限 `413` + 完整 CSP/安全头）。
- **发布冻结窗 & OpenFeature 式特性开关**（`src/core/release-policy.ts`）：支持配置如 `Fri 17:00-23:59,Sat 00:00-23:59,Sun 00:00-23:59` 发布冻结窗（普通发布自动停在 `GATE_FREEZE_WINDOW` 等待管理员破窗，P0 事故热修自动放行）；内置项目级特性开关（`FF_FLAG_*` / `FORGEFLOW_FLAGS_JSON`），将「代码部署」与「功能放量」解耦，支持免发版秒级开关止血。
- **跨迭代踩坑免疫记忆库**（`src/core/lessons-memory.ts`）：借鉴航空黑匣子与 Mem0，自动把历史线上事故、人工卡点打回批注与团队铁律（带密钥脱敏与提示词注入准入拦截）沉淀至 `.pipeline/lessons-learned.md`，并在每次后续迭代自动注入 AI 提示词上下文，防止重蹈覆辙。
- **双向 ChatOps 群聊指令网关**（`src/core/chatops.ts`）：提供 `POST /api/chatops/webhook`（支持飞书 `url_verification` 握手、飞书机器人事件与 Slack/通用 Webhook），在群聊直接发送 `/build`、`/status`、`/approve`、`/incident`、`/rollback` 驱动全流程。
- **产物发布适配器与金丝雀灰度**（`src/core/deploy-adapter.ts`）：自由选择 `local-sandbox`（默认兜底）、`webhook-cd`（Vercel / Fly.io / GitHub Actions / ArgoCD，支持 Bearer + HMAC-SHA256 签名、自动回填 `productionUrl` 与 **Argo Rollouts 式 10% 金丝雀灰度观测 → 100% 全量放量 / 异常 0% 自动撤回**）、`ssh-docker`（远程 Linux SSH + Docker Compose）、`docker-local`（本机容器构建）、`eas-build`（Expo EAS 双端云打包）。回滚操作自动联动触发目标发布适配器把线上切回稳定版。

### 4. Day-2 线上巡检、止损回滚与 AI 自动热修

- **Production Watchdog**（`src/core/watchdog.ts`）：配置 `productionUrl` 后后台持续合成探活，连续失败达阈值后防风暴抑制并自动建单，可按项目开关自动回滚或自动热修。
- **一键回滚与故障接警**（`src/core/orchestrator.ts`）：支持控制台秒级回滚至任意历史 `release/v*` Tag；原生兼容 **Sentry Alert Webhook**、**Prometheus Alertmanager Webhook** 与人工报障，一键拉起 AI 热修（强制锁定回归测试并在 S6 发布完成后自动结单）。

### 5. Vue 3 Web 控制台（`web/`）

- **项目管理**：新建项目（含 Git 导入、设计稿/情绪板与 Design Tokens 导入、技术栈 Profile、部署目标、移动端真机策略、按需人工卡点配置、Watchdog 线上地址与止损策略）、在线修改项目配置、安全删除项目（中止运行中任务并清理磁盘）。
- **流水线实时工作台**：SSE 6 阶段进度追踪（带断网/断线提示与恢复自动重同步）、同屏聚合决策摘要的多级人工卡点（Gate 0 / Gate 1 / Gate 1.5 / Gate 2 及破坏性 SQL 等高危熔断审批）、一键复制/导出 Figma 可编辑矢量分层稿（`.svg`）与 Figma Variables（`.json`）、沙箱交互原型实时预览、纯 AST 零 `v-html` Markdown 安全产物预览、源码文件浏览器与一键 `.tar.gz` 源码归档下载。
- **四大运行面板**：**实时日志流终端（永久落盘 `.pipeline/logs/<runId>.jsonl`，重启不丢并支持一键下载 `.log`）**、**质量评分卡与四维验证看板（含业务剧本逐步明细、失败取证与桌面/移动/业务节点 PNG 截图画廊）**、**线上运维与止损台（探活、一键回滚、故障上报、AI 热修）**、**团队成员 RBAC 与 Personal API Token 管理**。

---

## 快速启动

### 本地开发 / 自用

```bash
pnpm install

# 开发模式（后端 API :4318 + Vite Web UI :5178）
pnpm dev

# 生产构建并启动统一服务（http://127.0.0.1:4318）
pnpm build && pnpm start
```

> 默认内置 `builtin-sandbox` 可零成本体验完整 S1–S6 + 真浏览器验收 + Day-2 运维闭环。如需真实 AI 编写业务代码，复制 `.env.example` 为 `.env` 并填入 `OPENAI_API_KEY` / `ANTHROPIC_API_KEY` / `GEMINI_API_KEY`（或在宿主机安装登录 `claude` / `codex` CLI）。

### 云端 Docker 一键部署

[Dockerfile](./Dockerfile) 默认内置 `git`、`docker-cli`、`openssh-client`、`chromium`（含中文字体与 512MB `/dev/shm`）与 `android-tools (adb)`，容器内开箱支持真实 Web 截图、`ssh-docker` 与 `remote-adb`/`redroid-docker`：

```bash
# 默认完整版（团队 RBAC 模式，首次打开页面注册首个 admin 账号）
FORGEFLOW_HOST_DATA_DIR=$(pwd)/data docker compose -f docker-compose.cloud.yml up -d --build

# 同时拉起开源云手机容器（ReDroid，适合无物理 USB 真机的 Linux 服务器）
FORGEFLOW_HOST_DATA_DIR=$(pwd)/data docker compose -f docker-compose.cloud.yml --profile mobile-redroid up -d --build

# 极简小镜像（不安装 Chromium 与 ADB，保留 HTTP DOM 与契约兜底）
FORGEFLOW_INSTALL_VERIFICATION_TOOLS=false docker compose -f docker-compose.cloud.yml up -d --build
```

---

## 生产环境上线检查清单

1. **开启团队认证、HTTPS Cookie 与密钥静态加密**：云端部署务必设置 `FORGEFLOW_AUTH_MODE=team`，在 HTTPS 反向代理后开启 `FORGEFLOW_COOKIE_SECURE=true`，并建议设置 `FORGEFLOW_MASTER_KEY` 启用项目密钥（`.env.local`）AES-256-GCM 静态加密落盘。服务已内置 `SIGTERM`/`SIGINT` 优雅停机（自动保存断点并安全关闭 SQLite）。
2. **反向代理关闭 SSE 缓冲**（Nginx 示例，保证实时日志流与状态推送不延迟）：
   ```nginx
   location / {
     proxy_pass http://127.0.0.1:4318;
     proxy_http_version 1.1;
     proxy_set_header Host $host;
     proxy_set_header X-Forwarded-Proto $scheme;
     proxy_set_header Connection "";
     proxy_buffering off;
     proxy_read_timeout 3600s;
   }
   ```
3. **接入真实 LLM Runner**：通过环境变量注入 `OPENAI_API_KEY` / `ANTHROPIC_API_KEY` / `GEMINI_API_KEY`（详见 [.env.example](./.env.example)），并在项目设置中切换目标 Runner 与单次成本预算上限。
4. **对接线上告警 Webhook**：在 Sentry / Prometheus Alertmanager 中将告警推送指向 `POST /api/projects/:projectId/incidents`（请求头携带 `Authorization: Bearer ff_pat_...` Personal API Token）。
5. **数据持久化与备份**：挂载并定期备份 `data/`（包含 SQLite 数据库 `forgeflow.sqlite` 与各项目工作区 Git 历史）。

---

## 本地验证命令

```bash
pnpm typecheck   # TypeScript 严格类型检查
pnpm test        # 62 项全链路 / 创意设计与 Figma 导出 / 多级卡点 / 防死循环 / 四维验收 / Day-2 运维测试
pnpm build       # 生产前端打包 + 服务端编译 + 类型校验
```
