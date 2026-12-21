/**
 * Production Multi-Step UX Flow Blueprints (`src/core/design/ux-flow-patterns.ts`).
 * Isomorphic (browser- and Node-safe, zero `node:*` imports).
 * Distilled from real Mobbin / Pageflows end-to-end journeys across Mobile, Mini-Program, and Web SaaS.
 */

export type UxFlowPatternId =
  | 'mobile-search-filter-skeleton-empty'
  | 'mobile-bottom-sheet-checkout'
  | 'mobile-progressive-onboarding'
  | 'mobile-tabbar-detail-continuity'
  | 'mobile-account-settings-safety'
  | 'web-master-detail-drawer'
  | 'web-url-synced-faceted-filter'
  | 'web-optimistic-mutation-undo'
  | 'web-kpi-drilldown-ledger'
  | 'web-editorial-chapter-discovery';

export interface UxFlowPattern {
  id: UxFlowPatternId;
  name: string;
  shortName: string;
  terminalScope: 'mobile' | 'web' | 'all';
  sourceBenchmark: 'Mobbin' | 'Pageflows';
  steps: readonly string[];
  requiredStates: readonly ('idle' | 'loading' | 'ready' | 'empty' | 'error')[];
  verificationChecks: readonly string[];
  keywords: RegExp;
}

export const UX_FLOW_PATTERNS: readonly UxFlowPattern[] = [
  {
    id: 'mobile-search-filter-skeleton-empty',
    name: '移动端搜索防抖 + 骨架屏 + 空态回退流',
    shortName: '移动检索闭环',
    terminalScope: 'mobile',
    sourceBenchmark: 'Mobbin',
    steps: ['顶部 44px 搜索框 250ms 防抖', '分类胶囊切换 + 骨架屏过渡', '命中渲染虚拟列表 / 无结果展示重置筛选 CTA', '异常态展示一键重试'],
    requiredStates: ['idle', 'loading', 'ready', 'empty', 'error'],
    verificationChecks: ['搜索防抖不抖动闪烁', '空态包含可点击重置筛选按钮', '错误态提供重试按钮'],
    keywords: /搜索|筛选|目录|列表|点单|咖啡|商品|行情|search|filter|catalog|menu|shop|market/i,
  },
  {
    id: 'mobile-bottom-sheet-checkout',
    name: '底部 Sheet 确认 + 幂等下单 + 凭证回显流',
    shortName: '移动确认下单',
    terminalScope: 'mobile',
    sourceBenchmark: 'Mobbin',
    steps: ['列表项点击弹出 Bottom Sheet 规格确认', '实时汇总金额与费用明细（tabular-nums）', '提交携带幂等键并锁定按钮防重复点击', '成功切换凭证态并提供查看订单入口'],
    requiredStates: ['idle', 'loading', 'ready', 'error'],
    verificationChecks: ['主确认按钮提交中 disabled', '底部 Sheet 支持关闭与 Safe Area 留白', '金额数字等宽对齐'],
    keywords: /下单|支付|预约|订单|购物车|兑换|交易|checkout|cart|order|booking|swap|pay/i,
  },
  {
    id: 'mobile-progressive-onboarding',
    name: '免登可浏览首屏 + 按需授权渐进引导流',
    shortName: '渐进免登引导',
    terminalScope: 'mobile',
    sourceBenchmark: 'Pageflows',
    steps: ['首屏允许游客直接浏览核心内容', '触发写操作或个人中心时弹出轻量化授权抽屉', '隐私协议复选框默认未勾选', '授权取消可平滑回到原浏览位置'],
    requiredStates: ['idle', 'ready', 'error'],
    verificationChecks: ['禁止强制全屏登录墙拦截游客', '隐私勾选框默认 unchecked', '返回不丢失列表滚动状态'],
    keywords: /注册|登录|授权|引导|社交|会员|onboarding|auth|login|guest|privacy/i,
  },
  {
    id: 'mobile-tabbar-detail-continuity',
    name: '底部 TabBar + 详情页连续状态流',
    shortName: 'Tab 连续导航',
    terminalScope: 'mobile',
    sourceBenchmark: 'Mobbin',
    steps: ['底部 3–5 项固定 TabBar 切换主视图', '点击条目进入详情页并保留返回栈与筛选上下文', '详情内变更收藏/状态实时同步回列表项'],
    requiredStates: ['idle', 'ready', 'empty'],
    verificationChecks: ['Tab 热区 >= 44px', '切换不丢失输入状态', 'Home Indicator 安全区无遮挡'],
    keywords: /小程序|app|tab|移动|导航|详情|收藏|miniprogram|mobile|ios|android|expo/i,
  },
  {
    id: 'mobile-account-settings-safety',
    name: '个人中心 + 隐私撤回 + 账号注销合规流',
    shortName: '账号安全设置',
    terminalScope: 'mobile',
    sourceBenchmark: 'Mobbin',
    steps: ['清晰的设置分组列表', '隐私政策与权限状态查看入口', '高危操作（注销/清空）二次确认对话框'],
    requiredStates: ['idle', 'loading', 'ready', 'error'],
    verificationChecks: ['存在注销账号入口', '高危操作拒绝静默执行'],
    keywords: /设置|账号|个人|注销|隐私|权限|account|settings|delete|profile/i,
  },
  {
    id: 'web-master-detail-drawer',
    name: 'Web 列表-右侧滑出详情抽屉审阅流',
    shortName: '主从详情抽屉',
    terminalScope: 'web',
    sourceBenchmark: 'Pageflows',
    steps: ['主表保持筛选上下文不变', '点击行项平滑滑出右侧详情与操作抽屉', 'Esc 或点击遮罩关闭并自动归位键盘焦点至触发行', '支持抽屉内就地状态流转并同步列表'],
    requiredStates: ['idle', 'loading', 'ready', 'empty', 'error'],
    verificationChecks: ['Esc 键可关闭抽屉', '关闭后焦点归位', '列表状态即时同步'],
    keywords: /详情|抽屉|工单|客户|crm|审批|看板|订单|列表|drawer|detail|ticket|kanban|table/i,
  },
  {
    id: 'web-url-synced-faceted-filter',
    name: 'URL 同步多维分面筛选 + FLIP 零跳变流',
    shortName: 'URL 分面筛选',
    terminalScope: 'web',
    sourceBenchmark: 'Pageflows',
    steps: ['顶部搜索 + `[data-ff-tabs]` 滑动胶囊 + 下拉筛选', '筛选条件同步写入 URL query 支持刷新恢复与分享', '列表重排走 `animateFlipLayout()` 保持视觉锚点', '无结果展示空态插图与一键清空筛选'],
    requiredStates: ['idle', 'loading', 'ready', 'empty', 'error'],
    verificationChecks: ['刷新页面保留筛选条件', '无结果时显示清空筛选按钮', '筛选切换无硬闪跳'],
    keywords: /筛选|检索|分类|目录|画廊|商城|搜索|filter|facet|search|gallery|catalog/i,
  },
  {
    id: 'web-optimistic-mutation-undo',
    name: '乐观更新 + 底部可撤销 Toast 微反馈流',
    shortName: '乐观更新撤销',
    terminalScope: 'web',
    sourceBenchmark: 'Mobbin',
    steps: ['非破坏性变更 <50ms 乐观更新 UI', '底部非阻塞 Toast 提示并附带 5s「撤销」按钮', '后端失败自动回滚状态并给出可执行错误重试'],
    requiredStates: ['idle', 'loading', 'ready', 'error'],
    verificationChecks: ['禁止用 window.confirm 打断非破坏性操作', '失败状态能回滚恢复'],
    keywords: /收藏|标记|归档|切换|编辑|任务|看板|保存|favorite|archive|toggle|undo|toast/i,
  },
  {
    id: 'web-kpi-drilldown-ledger',
    name: 'KPI 指标下钻 + 等宽精密台账审计流',
    shortName: 'KPI 下钻台账',
    terminalScope: 'web',
    sourceBenchmark: 'Pageflows',
    steps: ['顶部 4 列发丝线 KPI 指标卡（点击即下钻过滤）', '高密度 1px 网格台账全部 `tabular-nums` 对齐', '支持状态徽标区分、排序与导出摘要'],
    requiredStates: ['idle', 'loading', 'ready', 'empty', 'error'],
    verificationChecks: ['点击 KPI 卡联动过滤下方台账', '金额与时间等宽对齐'],
    keywords: /财务|报销|对账|账单|报表|erp|监控|运维|指标|kpi|ledger|billing|ops|analytics/i,
  },
  {
    id: 'web-editorial-chapter-discovery',
    name: '章节叙事发现 + 悬停微缩预览 + 沉浸阅读流',
    shortName: '章节叙事发现',
    terminalScope: 'web',
    sourceBenchmark: 'Pageflows',
    steps: ['开篇强排版主张 + 逐行裁切入场（`[data-ff-line-mask]`）', '目录索引悬停跟手预览（`[data-ff-hover-preview]`）', '滚动章节自动同步右侧舞台（`[data-ff-chapter-stage]`）', '底部清晰单行行动召唤'],
    requiredStates: ['idle', 'ready'],
    verificationChecks: ['reduced-motion 下全文即时可读', '悬停预览不遮挡点击目标'],
    keywords: /官网|品牌|画册|杂志|故事|作品集|展览|时尚|建筑|editorial|showcase|landing|portfolio|story/i,
  },
];

function isMobileFormFactor(formFactor?: string): boolean {
  const ff = (formFactor ?? '').toLowerCase();
  return ff === 'miniprogram' || ff === 'mobile-cross' || ff === 'native-ios' || ff === 'native-android' || ff === 'hybrid-mobile';
}

export function resolveUxFlowBlueprints(requirement: string, formFactor?: string): readonly UxFlowPattern[] {
  const isMob = isMobileFormFactor(formFactor);
  const text = requirement.toLowerCase();
  const pool = UX_FLOW_PATTERNS.filter((p) => (isMob ? p.terminalScope !== 'web' : p.terminalScope !== 'mobile'));
  const scored = pool
    .map((pattern) => ({ pattern, score: pattern.keywords.test(text) ? 2 : 0 }))
    .sort((a, b) => b.score - a.score);
  const matched = scored.filter((x) => x.score > 0).map((x) => x.pattern);
  const selected = matched.length >= 2 ? matched.slice(0, 3) : pool.slice(0, 2);
  return selected;
}

export function formatUxFlowContractBlock(flows: readonly UxFlowPattern[]): string {
  if (!flows.length) return '';
  return flows
    .map((f, idx) => `  ${idx + 1}. [${f.id}] ${f.steps.slice(0, 3).join(' → ')} (${f.requiredStates.join('/')})`)
    .join('\n');
}
