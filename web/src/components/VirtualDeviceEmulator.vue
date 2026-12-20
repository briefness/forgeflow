<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import type { LivePreviewInfo } from '../../../src/core/preview-manager.js';
import type { TerminalProfileSpec } from '../../../src/core/profiles/terminal-standards.js';
import type { RunDetail } from '../../../src/core/types.js';
import { api } from '../lib/api.js';
import VirtualDeviceInspector, { type ConsoleLogEntry, type NetworkLogEntry, type StorageSnapshot, type TraceStepVm } from './VirtualDeviceInspector.vue';

const props = defineProps<{
  runDetail: RunDetail | null; terminalSpec: TerminalProfileSpec; livePreview?: LivePreviewInfo | null;
  previewBusy?: boolean; canWrite?: boolean; preferPrototype?: boolean;
}>();
const emit = defineEmits<{ startPreview: []; stopPreview: [] }>();

interface DevicePreset { id: string; label: string; w: number; h: number }
const PRESETS: DevicePreset[] = [
  { id: 'iphone16', label: 'iPhone 16 Pro (393×852)', w: 344, h: 640 },
  { id: 'iphonese', label: 'iPhone SE 小屏 (375×667)', w: 320, h: 568 },
  { id: 'android360', label: 'Android 窄屏 (360×800)', w: 312, h: 620 },
  { id: 'foldable', label: '折叠屏展开 (673×841)', w: 460, h: 576 },
];

const iframeRef = ref<HTMLIFrameElement | null>(null);
const presetId = ref(props.terminalSpec.hasWechatCapsule ? 'iphone16' : 'iphone16');
const landscape = ref(false);
const fontScale = ref<1 | 1.3>(1);
const colorScheme = ref<'dark' | 'light'>('dark');
const networkMode = ref<'5g' | 'slow-3g' | 'offline'>('5g');
const keyboardOpen = ref(false);
const inBackground = ref(false);
const permissionDenied = ref(false);
const showSafeAreaRuler = ref(props.terminalSpec.hasWechatCapsule);
const bleConnected = ref(false);
const reloadSeq = ref(0);
const mirrorMode = ref<'twin' | 'adb'>('twin');
const adbStatus = ref<{ available: boolean; serial: string | null; model: string | null; width: number; height: number; summary: string } | null>(null);
const adbFrameTs = ref(0);
let adbTimer: ReturnType<typeof setInterval> | null = null;
let pointerDownPos: { x: number; y: number; t: number } | null = null;

const networkLogs = ref<NetworkLogEntry[]>([]);
const consoleLogs = ref<ConsoleLogEntry[]>([]);
const storageSnap = ref<StorageSnapshot>({ pageStack: ['/pages/index/index'], storageEntries: [], setDataMaxBytes: 0, activeRequests: 0 });
const traceSteps = ref<TraceStepVm[]>([]);
const replaying = ref(false);
const activeTraceIndex = ref(-1);
let replayTimer: ReturnType<typeof setTimeout> | null = null;
const lastEvent = ref('内置虚拟真机就绪 · 支持双线程沙盒、实时抓包与轨迹回放');

const isMiniProgram = computed(() => props.terminalSpec.hasWechatCapsule);
const curPreset = computed(() => PRESETS.find((p) => p.id === presetId.value) ?? PRESETS[0]!);
const frameStyle = computed(() => ({
  width: `${landscape.value ? Math.min(540, curPreset.value.h) : curPreset.value.w}px`,
  height: `${landscape.value ? Math.min(340, curPreset.value.w) : curPreset.value.h}px`,
}));
const activeUrl = computed(() => {
  const rd = props.runDetail; if (!rd) return null;
  const bust = reloadSeq.value > 0 ? `${rd.livePreview?.previewUrl?.includes('?') ? '&' : '?'}r=${reloadSeq.value}` : '';
  if (!props.preferPrototype && props.livePreview?.active && props.livePreview.previewUrl) return `${props.livePreview.previewUrl}${bust}`;
  if (rd.hasDesignPrototype) return api.designPrototypeUrl(rd.run.id, null, `${rd.designSpec?.generatedAt ?? ''}-${reloadSeq.value}`);
  return props.livePreview?.active && props.livePreview.previewUrl ? `${props.livePreview.previewUrl}${bust}` : null;
});
const deviceScreenshot = computed(() => (props.runDetail?.screenshots ?? []).find((s) => s.includes('miniprogram-device') || s.includes('mobile-device')) ?? null);
const vdevChecks = computed(() => (props.runDetail?.verificationReport?.checks ?? []).filter((c) => c.id.startsWith('VDEV_') || c.id.startsWith('MP_') || c.id.startsWith('MOBILE_')));
const activeTraceStep = computed(() => activeTraceIndex.value >= 0 ? traceSteps.value[activeTraceIndex.value] ?? null : null);

function postCtrl(cmd: string, payload?: Record<string, unknown>, label?: string) {
  const win = iframeRef.value?.contentWindow;
  if (!win) { if (label) lastEvent.value = '请先启动虚拟真机运行实例'; return; }
  win.postMessage({ source: 'ff-virtual-device-ctrl', cmd, ...payload }, '*');
  if (label) lastEvent.value = label;
}
function setNetwork(mode: '5g' | 'slow-3g' | 'offline') { networkMode.value = mode; postCtrl('set-network', { mode }, `网络模式：${mode}`); }
function toggleKeyboard() { keyboardOpen.value = !keyboardOpen.value; postCtrl('set-keyboard', { open: keyboardOpen.value }, keyboardOpen.value ? '软键盘弹起 (300px)' : '软键盘收起'); }
function toggleLifecycle() { inBackground.value = !inBackground.value; postCtrl('toggle-lifecycle', { inBackground: inBackground.value }, inBackground.value ? '后台挂起 (hidden)' : '恢复前台 (visible)'); }
function toggleFontScale() { fontScale.value = fontScale.value === 1 ? 1.3 : 1; postCtrl('set-font-scale', { scale: fontScale.value }, `系统字号缩放：${fontScale.value}x`); }
function toggleScheme() { colorScheme.value = colorScheme.value === 'dark' ? 'light' : 'dark'; postCtrl('set-color-scheme', { scheme: colorScheme.value }, `外观模式：${colorScheme.value}`); }
function triggerBack() {
  if (mirrorMode.value === 'adb' && props.runDetail) { void api.sendAdbInput(props.runDetail.run.id, { kind: 'back' }); return; }
  postCtrl('nav-back', undefined, '已触发返回键 (Back)');
}
function triggerHome() { if (props.runDetail) void api.sendAdbInput(props.runDetail.run.id, { kind: 'home' }); }
function toggleBle() { bleConnected.value = !bleConnected.value; postCtrl(bleConnected.value ? 'ble-connect' : 'ble-disconnect', undefined, bleConnected.value ? 'BLE 已连接 (MTU=20B)' : 'BLE 意外断连 (10006)'); }
function togglePerm() { permissionDenied.value = !permissionDenied.value; postCtrl(permissionDenied.value ? 'gps-deny' : 'permission-reset', undefined, permissionDenied.value ? '系统权限已拒绝' : '系统权限已恢复'); }
function triggerReload() { reloadSeq.value += 1; keyboardOpen.value = false; inBackground.value = false; lastEvent.value = '已重载虚拟真机'; }

function focusTraceStep(step: TraceStepVm, idx: number) {
  activeTraceIndex.value = idx;
  lastEvent.value = `回放 #${step.stepIndex}: ${step.label}`;
  postCtrl('replay-step', { xRatio: step.xRatio, yRatio: step.yRatio, endXRatio: step.endXRatio, endYRatio: step.endYRatio, action: step.action, label: step.label });
}
function replayTrace() {
  if (!traceSteps.value.length || replaying.value) return;
  replaying.value = true; activeTraceIndex.value = -1;
  const runNext = (i: number) => {
    if (i >= traceSteps.value.length) { replaying.value = false; setTimeout(() => { activeTraceIndex.value = -1; }, 900); return; }
    focusTraceStep(traceSteps.value[i]!, i);
    replayTimer = setTimeout(() => runNext(i + 1), 850);
  };
  runNext(0);
}

async function loadMetaForRun(runId: string) {
  try { const tr = await api.getVirtualDeviceTrace(runId); traceSteps.value = tr.steps ?? []; } catch { traceSteps.value = []; }
  try { adbStatus.value = await api.getAdbMirrorStatus(runId); } catch { adbStatus.value = null; }
}
watch(() => props.runDetail?.run.id, (id) => { if (id) void loadMetaForRun(id); }, { immediate: true });
watch(mirrorMode, (m) => {
  if (adbTimer) { clearInterval(adbTimer); adbTimer = null; }
  if (m === 'adb' && adbStatus.value?.available) {
    adbFrameTs.value = Date.now();
    adbTimer = setInterval(() => { adbFrameTs.value = Date.now(); }, 950);
  }
});

function onAdbPointerDown(ev: PointerEvent) {
  const el = ev.currentTarget as HTMLElement | null; if (!el) return;
  const r = el.getBoundingClientRect();
  pointerDownPos = { x: (ev.clientX - r.left) / Math.max(1, r.width), y: (ev.clientY - r.top) / Math.max(1, r.height), t: Date.now() };
}
function onAdbPointerUp(ev: PointerEvent) {
  if (!pointerDownPos || !props.runDetail) return;
  const el = ev.currentTarget as HTMLElement | null; if (!el) return;
  const r = el.getBoundingClientRect();
  const ex = (ev.clientX - r.left) / Math.max(1, r.width), ey = (ev.clientY - r.top) / Math.max(1, r.height);
  const dist = Math.hypot(ex - pointerDownPos.x, ey - pointerDownPos.y), dt = Date.now() - pointerDownPos.t;
  const start = pointerDownPos; pointerDownPos = null;
  if (dist > 0.06) void api.sendAdbInput(props.runDetail.run.id, { kind: 'swipe', xRatio: start.x, yRatio: start.y, endXRatio: ex, endYRatio: ey });
  else void api.sendAdbInput(props.runDetail.run.id, { kind: dt >= 550 ? 'longPress' : 'tap', xRatio: start.x, yRatio: start.y });
}

function onMessage(e: MessageEvent) {
  if (e.source !== iframeRef.value?.contentWindow || !e.data) return;
  if (e.data.source === 'ff-virtual-device-telemetry') {
    if (typeof e.data.networkMode === 'string') networkMode.value = e.data.networkMode;
    if (typeof e.data.keyboardOpen === 'boolean') keyboardOpen.value = e.data.keyboardOpen;
    if (typeof e.data.inBackground === 'boolean') inBackground.value = e.data.inBackground;
    if (typeof e.data.permissionDenied === 'boolean') permissionDenied.value = e.data.permissionDenied;
    if (typeof e.data.bleConnected === 'boolean') bleConnected.value = e.data.bleConnected;
  } else if (e.data.source === 'ff-virtual-device-inspector') {
    if (e.data.kind === 'network' && e.data.payload) { networkLogs.value = [e.data.payload, ...networkLogs.value].slice(0, 60); }
    else if (e.data.kind === 'console' && e.data.payload) { consoleLogs.value = [e.data.payload, ...consoleLogs.value].slice(0, 60); }
    else if (e.data.kind === 'storage' && e.data.payload) { storageSnap.value = { ...storageSnap.value, ...e.data.payload }; }
  }
}
onMounted(() => window.addEventListener('message', onMessage));
onBeforeUnmount(() => {
  window.removeEventListener('message', onMessage);
  if (adbTimer) clearInterval(adbTimer);
  if (replayTimer) clearTimeout(replayTimer);
});
const netBtnCls = (m: '5g' | 'slow-3g' | 'offline') => networkMode.value === m
  ? (m === 'offline' ? 'bg-rose-600 text-white' : m === 'slow-3g' ? 'bg-amber-500 text-zinc-950' : 'ff-btn-primary')
  : 'surface-subtle text-[var(--text-muted)] hover:text-[var(--text-primary)]';
</script>

<template>
  <section aria-label="内置高拟真虚拟真机" class="rounded-2xl surface-subtle p-4 space-y-3">
    <!-- Top Device Matrix & Actions Bar -->
    <div class="flex flex-wrap items-center justify-between gap-2">
      <div class="flex flex-wrap items-center gap-2 min-w-0">
        <span class="h-2 w-2 rounded-full shrink-0" :class="livePreview?.active || mirrorMode === 'adb' ? 'bg-emerald-500' : 'bg-blue-500'" />
        <select v-model="presetId" aria-label="选择虚拟真机机型" class="ff-input !h-7 !py-0 !px-2 !text-[11px] !w-auto font-medium">
          <option v-for="p in PRESETS" :key="p.id" :value="p.id">{{ p.label }}</option>
        </select>
        <button type="button" class="h-7 px-2 rounded-lg text-[11px] ff-press" :class="landscape ? 'ff-btn-primary' : 'surface-subtle'" @click="landscape = !landscape">{{ landscape ? '横屏' : '竖屏' }}</button>
        <button type="button" class="h-7 px-2 rounded-lg text-[11px] ff-press" :class="fontScale === 1.3 ? 'bg-amber-500 text-zinc-950 font-semibold' : 'surface-subtle'" @click="toggleFontScale">{{ fontScale === 1.3 ? '1.3x 大字' : '1.0x 字号' }}</button>
        <button type="button" class="h-7 px-2 rounded-lg text-[11px] ff-press surface-subtle" @click="toggleScheme">{{ colorScheme === 'dark' ? '深色' : '浅色' }}</button>
        <button v-if="adbStatus?.available" type="button" class="h-7 px-2.5 rounded-lg text-[11px] font-semibold ff-press" :class="mirrorMode === 'adb' ? 'bg-emerald-600 text-white' : 'surface-subtle'" @click="mirrorMode = mirrorMode === 'adb' ? 'twin' : 'adb'">
          {{ mirrorMode === 'adb' ? '原生 Android 投屏' : '切至 ADB 真机' }}
        </button>
      </div>
      <div class="flex items-center gap-1.5 shrink-0">
        <button v-if="canWrite && !livePreview?.active && mirrorMode === 'twin'" type="button" :disabled="previewBusy" class="h-7 px-3 rounded-lg text-[11px] font-semibold ff-btn-primary disabled:opacity-50" @click="emit('startPreview')">{{ previewBusy ? '启动中…' : '启动实时虚拟真机' }}</button>
        <button v-if="canWrite && livePreview?.active && mirrorMode === 'twin'" type="button" class="h-7 px-2.5 rounded-lg text-[11px] font-medium text-rose-600 dark:text-rose-400 hover:bg-rose-500/10" @click="emit('stopPreview')">回收实例</button>
        <button v-if="activeUrl && mirrorMode === 'twin'" type="button" class="h-7 px-2 rounded-lg text-[11px] font-medium ff-btn-ghost" @click="triggerReload">刷新 ↻</button>
      </div>
    </div>

    <div class="grid grid-cols-1 xl:grid-cols-[auto_minmax(0,1fr)] gap-4 items-start">
      <!-- Realistic Scaled Bezel -->
      <div class="mx-auto relative rounded-[38px] bg-zinc-950 p-2.5 shadow-2xl ring-1 ring-black/20 dark:ring-white/15 select-none transition-[width,height] duration-200">
        <div class="relative rounded-[28px] overflow-hidden bg-zinc-900 flex flex-col" :style="frameStyle">
          <div class="shrink-0 h-10 px-4 flex items-center justify-between text-[11px] font-semibold text-zinc-100 bg-zinc-950/90 relative z-20">
            <span class="tabular-nums">09:41</span>
            <span v-if="!isMiniProgram && !landscape" aria-hidden="true" class="w-20 h-5 rounded-full bg-black ring-1 ring-white/10" />
            <span v-else class="text-[10px] text-zinc-400">{{ mirrorMode === 'adb' ? (adbStatus?.model || 'Android ADB') : isMiniProgram ? '小程序双线程' : '横屏模式' }}</span>
            <span class="tabular-nums text-[10px] flex items-center gap-1">
              <span :class="networkMode === 'offline' ? 'text-rose-400' : networkMode === 'slow-3g' ? 'text-amber-400' : 'text-emerald-400'">{{ networkMode === 'offline' ? '✈' : networkMode === 'slow-3g' ? '3G' : '5G' }}</span><span>92%</span>
            </span>
          </div>

          <div v-if="isMiniProgram && showSafeAreaRuler && mirrorMode === 'twin'" aria-hidden="true" class="pointer-events-none absolute top-[44px] right-[10px] w-[78px] h-[28px] rounded-full border border-dashed border-emerald-400/80 bg-zinc-950/65 text-[9px] text-emerald-300 flex items-center justify-center tracking-widest z-30">••• | ◉</div>

          <!-- Native Android ADB / ReDroid Screen Stream -->
          <div v-if="mirrorMode === 'adb' && runDetail && adbStatus?.available" class="relative flex-1 bg-black cursor-crosshair overflow-hidden" @pointerdown="onAdbPointerDown" @pointerup="onAdbPointerUp">
            <img :src="api.adbFrameUrl(runDetail.run.id, adbFrameTs)" alt="原生 Android 真机实时投屏" draggable="false" class="w-full h-full object-contain pointer-events-none" />
          </div>

          <!-- Built-in High-Fidelity Virtual Twin -->
          <template v-else>
            <iframe v-if="activeUrl" ref="iframeRef" :src="activeUrl" title="虚拟真机屏幕" sandbox="allow-scripts allow-forms" class="flex-1 w-full border-0 bg-white" />
            <div v-else-if="deviceScreenshot && runDetail" class="flex-1 bg-zinc-950 overflow-y-auto scroller">
              <img :src="api.getScreenshotUrl(runDetail.run.id, deviceScreenshot)" alt="虚拟真机截图" class="w-full block" />
            </div>
            <div v-else class="flex-1 flex flex-col items-center justify-center gap-3 p-6 text-center text-zinc-400 text-xs">
              <p class="m-0 leading-relaxed">点击右上角「启动实时虚拟真机」直接在当前设备框内运行 App / 小程序。</p>
              <button v-if="canWrite" type="button" :disabled="previewBusy" class="h-8 px-4 rounded-lg text-xs font-semibold ff-btn-primary" @click="emit('startPreview')">{{ previewBusy ? '启动中…' : '立即开机' }}</button>
            </div>
          </template>

          <!-- Trace Replay Ripple Overlay -->
          <div v-if="activeTraceStep" class="pointer-events-none absolute inset-0 z-30">
            <span class="absolute w-9 h-9 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-sky-400 bg-sky-400/25 animate-ping" :style="{ left: `${activeTraceStep.xRatio * 100}%`, top: `${activeTraceStep.yRatio * 100}%` }" />
            <div class="absolute bottom-8 left-1/2 -translate-x-1/2 px-2.5 py-1 rounded-full bg-zinc-950/90 text-sky-300 text-[10px] font-mono whitespace-nowrap ring-1 ring-sky-400/40">
              #{{ activeTraceStep.stepIndex }} {{ activeTraceStep.label }}
            </div>
          </div>

          <!-- Navigation Footer -->
          <div class="shrink-0 h-7 bg-zinc-950/95 flex items-center justify-center gap-6 text-[11px] text-zinc-400">
            <button type="button" class="hover:text-white px-2" @click="triggerBack">◁</button>
            <button v-if="mirrorMode === 'adb'" type="button" class="hover:text-white px-2" @click="triggerHome">○</button>
            <span v-else class="w-24 h-1 rounded-full bg-white/30" />
          </div>
        </div>
      </div>

      <!-- Hardware Console + Non-Intrusive DevTools Inspector -->
      <div class="space-y-3 min-w-0">
        <div class="rounded-xl p-3 bg-black/[0.025] dark:bg-white/[0.03] space-y-2">
          <div class="flex flex-wrap gap-1.5">
            <button type="button" class="h-7 px-2.5 rounded-lg text-[11px] font-semibold ff-press" :class="netBtnCls('5g')" @click="setNetwork('5g')">5G</button>
            <button type="button" class="h-7 px-2.5 rounded-lg text-[11px] font-semibold ff-press" :class="netBtnCls('slow-3g')" @click="setNetwork('slow-3g')">弱网 3G</button>
            <button type="button" class="h-7 px-2.5 rounded-lg text-[11px] font-semibold ff-press" :class="netBtnCls('offline')" @click="setNetwork('offline')">飞行断网</button>
            <button type="button" class="h-7 px-2.5 rounded-lg text-[11px] ff-press" :class="keyboardOpen ? 'bg-blue-600 text-white' : 'surface-subtle'" @click="toggleKeyboard">软键盘</button>
            <button type="button" class="h-7 px-2.5 rounded-lg text-[11px] ff-press" :class="inBackground ? 'bg-amber-500 text-zinc-950' : 'surface-subtle'" @click="toggleLifecycle">{{ inBackground ? '回前台' : '切后台' }}</button>
            <button type="button" class="h-7 px-2.5 rounded-lg text-[11px] ff-press surface-subtle" @click="postCtrl('gps-move', undefined, 'GPS 轨迹 +0.005°')">GPS 轨迹</button>
            <button type="button" class="h-7 px-2.5 rounded-lg text-[11px] ff-press" :class="permissionDenied ? 'bg-rose-600 text-white' : 'surface-subtle'" @click="togglePerm">{{ permissionDenied ? '恢复权限' : '拒绝权限' }}</button>
            <button type="button" class="h-7 px-2.5 rounded-lg text-[11px] ff-press" :class="bleConnected ? 'bg-indigo-600 text-white' : 'surface-subtle'" @click="toggleBle">{{ bleConnected ? '断开 BLE' : '连 BLE' }}</button>
            <button type="button" class="h-7 px-2.5 rounded-lg text-[11px] ff-press surface-subtle" @click="postCtrl('trigger-shake', undefined, '摇一摇脉冲')">摇一摇</button>
            <button v-if="isMiniProgram" type="button" class="h-7 px-2.5 rounded-lg text-[11px] ff-press" :class="showSafeAreaRuler ? 'bg-emerald-600 text-white' : 'surface-subtle'" @click="showSafeAreaRuler = !showSafeAreaRuler">胶囊标尺</button>
          </div>
          <div class="text-[11px] font-mono text-[var(--text-muted)] truncate">{{ lastEvent }}</div>
        </div>

        <VirtualDeviceInspector
          :network-logs="networkLogs" :console-logs="consoleLogs" :storage="storageSnap"
          :vdev-checks="vdevChecks" :trace-steps="traceSteps" :replaying="replaying" :active-trace-index="activeTraceIndex"
          @clear-network="networkLogs = []" @clear-console="consoleLogs = []"
          @refresh-storage="postCtrl('request-storage-snapshot')"
          @replay-trace="replayTrace" @focus-trace-step="focusTraceStep"
        />
      </div>
    </div>
  </section>
</template>
