import { execFile, execFileSync } from 'node:child_process';
import { resolveAdbBinary } from '../mobile-verifier.js';

export interface AdbMirrorStatus {
  available: boolean;
  serial: string | null;
  model: string | null;
  width: number;
  height: number;
  summary: string;
}

export interface AdbTouchInput {
  serial?: string | null;
  kind: 'tap' | 'swipe' | 'longPress' | 'back' | 'home';
  xRatio?: number;
  yRatio?: number;
  endXRatio?: number;
  endYRatio?: number;
  width?: number;
  height?: number;
}

const SERIAL_RE = /^[A-Za-z0-9._:-]{1,80}$/;
const PNG_SIG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const inflightFrames = new Map<string, Promise<Buffer | null>>();

export function sanitizeAdbSerial(raw?: string | null): string | null {
  const s = (raw ?? '').trim();
  if (!s || s.startsWith('-') || !SERIAL_RE.test(s)) return null;
  return s;
}

function clampCoord(ratio: number | undefined, max: number): number {
  const safeMax = Math.max(100, Math.min(4096, Math.round(max)));
  const r = Number.isFinite(ratio) ? Math.max(0, Math.min(1, Number(ratio))) : 0.5;
  return Math.round(r * safeMax);
}

function listOnlineDevices(adbBin: string): string[] {
  try {
    const out = execFileSync(adbBin, ['devices'], { encoding: 'utf8', timeout: 2500, stdio: ['ignore', 'pipe', 'ignore'] });
    return out
      .split(/\r?\n/)
      .slice(1)
      .map((l) => l.trim())
      .filter((l) => /\tdevice\s*$/.test(l))
      .map((l) => l.split(/\t/)[0]!.trim())
      .filter((s) => Boolean(sanitizeAdbSerial(s)));
  } catch { return []; }
}

export function getAdbMirrorStatus(preferredEndpoint?: string | null): AdbMirrorStatus {
  const adbBin = resolveAdbBinary();
  if (!adbBin) {
    return { available: false, serial: null, model: null, width: 1080, height: 2400, summary: '未检测到 ADB 工具链（当前默认使用内置高拟真虚拟真机沙盒）' };
  }
  const preferred = sanitizeAdbSerial(preferredEndpoint);
  const online = listOnlineDevices(adbBin);
  const serial = (preferred && online.includes(preferred) ? preferred : online[0]) ?? null;
  if (!serial) {
    return { available: false, serial: null, model: null, width: 1080, height: 2400, summary: 'ADB 就绪，暂无在线 Android 真机 / ReDroid 容器' };
  }
  let width = 1080, height = 2400, model: string | null = null;
  try {
    const sz = execFileSync(adbBin, ['-s', serial, 'shell', 'wm', 'size'], { encoding: 'utf8', timeout: 2500, stdio: ['ignore', 'pipe', 'ignore'] });
    const m = sz.match(/(\d{3,4})x(\d{3,4})/);
    if (m?.[1] && m[2]) { width = Number(m[1]); height = Number(m[2]); }
  } catch { /* fallback default */ }
  try {
    const md = execFileSync(adbBin, ['-s', serial, 'shell', 'getprop', 'ro.product.model'], { encoding: 'utf8', timeout: 2000, stdio: ['ignore', 'pipe', 'ignore'] }).trim();
    if (md) model = md.slice(0, 48);
  } catch { /* optional */ }
  return {
    available: true,
    serial,
    model,
    width,
    height,
    summary: `已连接原生 Android 设备 ${model ? `${model} ` : ''}(${serial} · ${width}×${height})`,
  };
}

export function captureAdbScreenPng(requestedSerial?: string | null): Promise<Buffer | null> {
  const adbBin = resolveAdbBinary();
  if (!adbBin) return Promise.resolve(null);
  const serial = sanitizeAdbSerial(requestedSerial) ?? listOnlineDevices(adbBin)[0] ?? null;
  if (!serial) return Promise.resolve(null);
  const active = inflightFrames.get(serial);
  if (active) return active;

  const job = new Promise<Buffer | null>((resolve) => {
    execFile(
      adbBin,
      ['-s', serial, 'exec-out', 'screencap', '-p'],
      { encoding: 'buffer', maxBuffer: 8 * 1024 * 1024, timeout: 3500 },
      (err, stdout) => {
        if (err || !Buffer.isBuffer(stdout) || stdout.length < 16 || !stdout.subarray(0, 8).equals(PNG_SIG)) {
          resolve(null);
          return;
        }
        resolve(stdout);
      }
    );
  }).finally(() => { inflightFrames.delete(serial); });

  inflightFrames.set(serial, job);
  return job;
}

export async function dispatchAdbTouchOrKey(input: AdbTouchInput): Promise<{ ok: boolean; detail: string }> {
  const adbBin = resolveAdbBinary();
  if (!adbBin) return { ok: false, detail: '宿主机未安装 ADB' };
  const serial = sanitizeAdbSerial(input.serial) ?? listOnlineDevices(adbBin)[0] ?? null;
  if (!serial) return { ok: false, detail: '无在线 Android 设备或设备序列号非法' };

  const w = Math.max(100, Math.min(4096, Math.round(input.width ?? 1080)));
  const h = Math.max(100, Math.min(4096, Math.round(input.height ?? 2400)));
  let args: string[];
  if (input.kind === 'back') args = ['-s', serial, 'shell', 'input', 'keyevent', '4'];
  else if (input.kind === 'home') args = ['-s', serial, 'shell', 'input', 'keyevent', '3'];
  else if (input.kind === 'swipe') {
    const x1 = clampCoord(input.xRatio, w), y1 = clampCoord(input.yRatio, h);
    const x2 = clampCoord(input.endXRatio, w), y2 = clampCoord(input.endYRatio, h);
    args = ['-s', serial, 'shell', 'input', 'swipe', String(x1), String(y1), String(x2), String(y2), '260'];
  } else if (input.kind === 'longPress') {
    const x = clampCoord(input.xRatio, w), y = clampCoord(input.yRatio, h);
    args = ['-s', serial, 'shell', 'input', 'swipe', String(x), String(y), String(x), String(y), '650'];
  } else {
    const x = clampCoord(input.xRatio, w), y = clampCoord(input.yRatio, h);
    args = ['-s', serial, 'shell', 'input', 'tap', String(x), String(y)];
  }

  return new Promise((resolve) => {
    execFile(adbBin, args, { timeout: 3000 }, (err) => {
      if (err) resolve({ ok: false, detail: err.message });
      else resolve({ ok: true, detail: `已下发 ${input.kind} 指令至 ${serial}` });
    });
  });
}
