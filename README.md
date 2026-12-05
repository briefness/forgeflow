# ForgeFlow — 团队多人 · 云端无人值守全自动研发平台

[![CI](https://github.com/briefness/forgeflow/actions/workflows/ci.yml/badge.svg)](https://github.com/briefness/forgeflow/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](./LICENSE)

ForgeFlow 是一个可本地运行也可直接部署至云端服务器的 **团队多用户 + 无人值守 SDLC 编排平台**，内置多技术栈 Profile、6 层防死循环自愈引擎、Docker 断网沙箱、RBAC 权限与 Personal API Token、Git 仓库导入与远程 Tag 发布、Webhook 告警及完整 Vue 3 Web 控制台。

## 核心能力

1. **团队多人、RBAC 鉴权与安全加固**（`src/core/auth.ts`, `src/server/index.ts`）
   - Node 原生 `scrypt` 密码哈希 + HttpOnly/Secure Session Cookie + Bearer Personal API Token（`ff_pat_*`）
   - 三级角色：`admin`（管理员 + 成员增删/角色调整/密码重置）、`developer`（建项目/调策略/迭代/审批/密钥）、`viewer`（只读审阅、下载源码包与审计报告）
   - 内置登录滑动窗口限流（防爆破）、JSON 请求体上限拦截（防 OOM）与项目删除自动中止任务+磁盘清理
2. **云端无人值守基础设施**
   - **并发调度队列**（`src/core/queue.ts`）：按 `FORGEFLOW_MAX_CONCURRENCY` 控制并发执行
   - **Docker 容器断网沙箱**（`src/core/sandbox.ts`）：支持 `--network=none --memory=512m --cpus=1 --pids-limit=128` 隔离执行，支持宿主机路径映射（`FORGEFLOW_HOST_DATA_DIR` / `FORGEFLOW_SANDBOX_VOLUMES_FROM`）与实时日志流
   - **Git 仓库导入与发布推送**（`src/core/git.ts`）：支持克隆已有 Git 仓库二次开发、阶段自动提交、生产真实 HTTP `/api/health` 探针与自动推送 Release Tag
   - **多目标真实发布适配器（Deploy Target）**（`src/core/deploy-adapter.ts`）：支持自由选择 `local-sandbox`（默认本地沙箱兜底）、`webhook-cd`（Vercel / Fly.io / GitHub Actions / ArgoCD 签名推送并自动回填线上巡检 URL）、`ssh-docker`（远程 Linux 主机 SSH + Docker Compose）、`docker-local`（本机容器构建）与 `eas-build`（Expo EAS 双端云打包）
   - **Web 真实无头浏览器 CDP 验收**（`src/core/web-browser-verifier.ts`）：零额外依赖直连本机 Chrome/Chromium CDP，自动执行桌面（1280×800）+ 移动视口（390×844）真实填表点击、零 `console.error`/异常断言、CDP 真实断网 UI 测试，并归档双端 PNG 截图至控制台预览（无浏览器容器自动降级 HTTP DOM 契约兜底）
   - **上线后运维止损与 AI 热修闭环（Day-2 Ops）**（`src/core/watchdog.ts`, `src/core/orchestrator.ts`）：支持配置生产探测地址 `productionUrl` 后台持续巡检（连续失败自动止损）、控制台一键秒级回滚任意历史 `release/v*` Tag、直接接收 Sentry / Prometheus Alertmanager / 人工报障 Webhook，以及「先回滚止损 → 一键拉起 AI 热修并锁死回归测试 → 验收重发后自动闭环销单」完整链路
   - **破坏性 SQL 迁移门禁**（`src/core/migration-guard.ts`）：自动拦截 `DROP TABLE`、`DROP COLUMN`、`TRUNCATE` 与无 `WHERE` 全表 `DELETE`
   - **无人值守 Webhook 通知**（`src/core/notifier.ts`）：支持飞书机器人 / Slack / 自定义 JSON Webhook + HMAC-SHA256 签名推送
   - **一键云端部署**：提供 [Dockerfile](./Dockerfile) 与 [docker-compose.cloud.yml](./docker-compose.cloud.yml)，默认内置 `git`、`docker-cli`、`openssh-client`、`chromium`（含中文字体与 512MB `/dev/shm`）、`android-tools (adb)` 及健康检查，容器内开箱即可执行 Web 真浏览器截图、`ssh-docker` 远程部署与 `remote-adb`/`redroid-docker` 移动端调试（如需精简镜像可传 `FORGEFLOW_INSTALL_VERIFICATION_TOOLS=false`）
3. **6 层防死循环自愈引擎、质量评分卡 & S5 四维实战验证**（`src/core/anti-loop.ts`, `src/core/quality-gate.ts`, `src/core/runtime-verifier.ts`）
   - 爆炸半径超标拦截（`stop_blast_radius`）、空补丁拦截（`stop_no_op`）、归一化错误指纹去重（`stop_duplicate_error`）、工作区 Git 状态哈希 A↔B 振荡检测（`stop_oscillation`）、门禁倒退自动回滚（`revert_regression`）+ 失败记忆注入、SHA-256 锁定测试防篡改
   - S5 预发阶段内置**四维动态实战门禁**：UI DOM 语义契约检查、动态安全渗透 DAST（SQLi / 存储型反射型 XSS / 路径穿越 / 畸形 JSON & 超大包 DoS / 安全响应头）、弱网慢分片与客户端半途断连自愈探针、30 并发读写 P95 延迟与吞吐压测基线
   - **全兼容移动端真机池适配器（支持自选 + 自动兜底）**（`src/core/mobile-verifier.ts`）：
     - 自动校验 `app.json`（iOS `bundleIdentifier` / Android `package` / `usesCleartextTraffic`）与 `eas.json`、Maestro UI 流与 React Native `testID` 100% 交叉匹配（含 `.maestro/offline-resilience.yaml` 飞行模式断网流）、安全区适配与 `>=44pt` 触控热区、弱网超时/防连点与 `AsyncStorage` 明文密钥禁令
     - 支持 7 种真机/云真机测试方式自由选择：`auto`（真机优先自动降级兜底）、`local-usb`（本机 USB 真机/iOS 模拟器）、`remote-adb`（兼容 GADS / Sonic / STF 远程 ADB 隧道 + logcat 采集）、`appium-farm`（Appium Device Farm / Sonic / GADS HTTP API）、`cloud-farm`（BrowserStack / Firebase / Maestro Cloud HTTP 调度）、`redroid-docker`（开源 Docker 云手机，支持 `docker compose -f docker-compose.cloud.yml --profile mobile-redroid up -d` 一键拉起）、`contract-only`（纯云端零设备兜底）；同时支持 `mobileStrictRealDevice` 开关选择“默认自动兜底”或“强制真机通过才放行”
4. **Vue 3 Web 控制台**（`web/`）
   - 实时 SSE 6 阶段进度追踪（含离线/弱网断连感知与恢复自动补拉）、实时日志流终端、质量评分卡与四维实战验证看板、纯 AST 零 `v-html` Markdown 安全预览、项目策略在线编辑、一键打包下载工作区源码（`.tar.gz`）与审计报告导出

## 快速启动

```bash
pnpm install

# 本地开发模式（API :4318 + Vite Web UI :5178）
pnpm dev

# 生产构建并启动统一服务（http://127.0.0.1:4318）
pnpm build && pnpm start

# 云端容器一键部署（默认开启团队 RBAC 模式）
# 如需在容器内开启 Docker 沙箱，请设置宿主机绝对路径：
# FORGEFLOW_HOST_DATA_DIR=$(pwd)/data docker compose -f docker-compose.cloud.yml up -d --build
docker compose -f docker-compose.cloud.yml up -d --build
```

## 验证命令

```bash
pnpm typecheck
pnpm test
pnpm build
```
