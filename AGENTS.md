# AGENTS.md — ForgeFlow Core Engineering & Generation Rules

## P0 最高优先级铁律：生成项目的性能与安全是第一要素 (Performance & Security First)

无论生成任何形态的项目（全栈 Web、纯前端展示站、API 服务、移动端 App），**性能与安全永远是第一要素（P0 Non-Negotiable）**。任何视觉特效、动效、组件库或功能扩展，一旦与性能或安全冲突，必须无条件让位于性能与安全：

1. **安全底线（零容忍，P0 阻断）**：
   - 严禁 DOM XSS（禁止对不可信输入使用 `innerHTML` / `v-html` / `dangerouslySetInnerHTML`，严禁内联 `onclick=` 事件、`eval` / `new Function`）。
   - 严格 CSP、安全响应头（`X-Content-Type-Options: nosniff`、`X-Frame-Options: DENY`、`Referrer-Policy`）、路径穿越防护、SSRF 防护、参数化 SQL（100% 杜绝 SQL 拼接）、RBAC / 防 IDOR 越权、限流与请求体上限、密钥零硬编码与日志脱敏。
   - 外部/三方依赖遵循最小可信原则，沙盒预览与离线产物零外链 CDN 依赖，数据库/Redis/MQ 绝不裸露至 `0.0.0.0`。

2. **性能底线（零妥协，P0 阻断）**：
   - **前端 120fps / Core Web Vitals 预算**：仅动画化 GPU 合成属性（`transform` / `opacity`），严禁动画 `width`/`height`/`top`/`left`/`margin` 或常驻 `filter`；严禁在 `pointermove`/`scroll`/`requestAnimationFrame` 中触发布局抖动（`getBoundingClientRect`）；所有滚轮/指针监听必须 `{ passive: true }`；Canvas/WebGL 强制 `DPR <= 2`、离屏 `IntersectionObserver` 0% GPU 休眠、低功耗设备自动降级并支持 `prefers-reduced-motion`；控制 DOM 规模与包体积，静态资源启用压缩与缓存（ETag/304）。
   - **后端与数据层高性能**：禁止循环内 N+1 SQL 与 $O(n^2)$ 嵌套扫描（改用 `Map`/`Set` $O(1)$ 查找、复合索引与游标分页）；热点读路径配备有界缓存（LRU + TTL 抖动防雪崩 + Singleflight 防击穿 + 写后精准失效）；异步与外部 I/O 必配超时与熔断，严禁无界内存缓冲。

3. **与审美/交互/动效的协作原则**：
   - 在完全满足上述性能与安全底线的前提下，追求高水准审美、流畅交互与精致动效；任何时候不允许为了视觉效果牺牲 CSP 安全、引入主线程卡顿或制造内存/GPU 泄漏。
