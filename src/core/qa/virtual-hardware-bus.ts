import fs from 'node:fs';
import path from 'node:path';
import type { TerminalFormFactor } from '../profiles/terminal-standards.js';

export interface HardwareCapabilityFlags {
  geolocation: boolean;
  bluetooth: boolean;
  cameraMedia: boolean;
  biometrics: boolean;
  sensors: boolean;
  anyHardware: boolean;
}

const CLIENT_EXTS = new Set(['.ts', '.tsx', '.js', '.jsx', '.mjs', '.vue', '.wxml', '.wxss', '.swift', '.kt', '.dart']);
const SKIP_DIRS = new Set(['node_modules', '.git', 'dist', '.pipeline', 'data', 'tests']);

function collectClientSourceText(workspacePath: string, requirement?: string): string {
  const parts: string[] = [];
  const prdPath = path.join(workspacePath, '.pipeline/01-prd.md');
  const rawPrd = fs.existsSync(prdPath) ? fs.readFileSync(prdPath, 'utf8').slice(0, 8000) : '';
  const strippedPrd = rawPrd.replace(/##\s*(?:首期克制边界|Restrained Non-Goals|Non-Goals)[\s\S]*?(?=\n##\s|$)/gi, '');
  if (requirement) parts.push(requirement);
  if (strippedPrd) parts.push(strippedPrd);

  const walk = (dir: string, depth: number) => {
    if (depth > 5 || !fs.existsSync(dir)) return;
    for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
      if (SKIP_DIRS.has(ent.name)) continue;
      const abs = path.join(dir, ent.name);
      if (ent.isDirectory()) walk(abs, depth + 1);
      else if (ent.isFile() && CLIENT_EXTS.has(path.extname(ent.name).toLowerCase())) {
        const rel = path.relative(workspacePath, abs).replace(/\\/g, '/');
        if (/(?:^|\/)(?:server|backend|api-server|service)\.(?:m?js|ts)$/i.test(rel)) continue;
        if (/public\/(?:ui-kit|motion-kit|globe-3d|webgl-stage)\.js$/i.test(rel)) continue;
        try { parts.push(fs.readFileSync(abs, 'utf8').slice(0, 16_000)); } catch { /* ignore unreadable */ }
      }
    }
  };
  for (const sub of ['src', 'app', 'pages', 'subpackages', 'public', 'lib']) walk(path.join(workspacePath, sub), 0);
  return parts.join('\n');
}

export function detectUsedHardwareCapabilities(workspacePath: string, requirement?: string): HardwareCapabilityFlags {
  const src = collectClientSourceText(workspacePath, requirement);
  const geolocation = /\b(?:navigator\.geolocation|wx\.(?:getLocation|startLocationUpdate|chooseLocation)|Taro\.getLocation|uni\.getLocation|expo-location|@capacitor\/geolocation)\b/i.test(src)
    || /定位|经纬度|\bgps\b|地图导航|附近门店|配送轨迹/i.test(requirement ?? '');
  const bluetooth = /\b(?:navigator\.bluetooth|wx\.(?:openBluetoothAdapter|startBluetoothDevicesDiscovery|createBLEConnection|writeBLECharacteristicValue)|ble-plx|bluetooth-le)\b/i.test(src)
    || /蓝牙|\bble\b|\bgatt\b|硬件配对/i.test(requirement ?? '');
  const cameraMedia = /\b(?:getUserMedia|wx\.(?:scanCode|chooseMedia|chooseImage|createCameraContext)|expo-camera|expo-barcode-scanner|@capacitor\/camera)\b/i.test(src)
    || /扫码|二维码|拍照|摄像头|相机/i.test(requirement ?? '');
  const biometrics = /\b(?:navigator\.credentials|PublicKeyCredential|wx\.startSoterAuthentication|expo-local-authentication)\b/i.test(src)
    || /指纹|面容|face\s*id|生物识别|webauthn|通行密钥/i.test(requirement ?? '');
  const sensors = /\b(?:DeviceMotionEvent|DeviceOrientationEvent|wx\.(?:onAccelerometerChange|onCompassChange|startAccelerometer)|expo-sensors)\b/i.test(src)
    || /摇一摇|陀螺仪|加速度计|罗盘/i.test(requirement ?? '');
  return {
    geolocation,
    bluetooth,
    cameraMedia,
    biometrics,
    sensors,
    anyHardware: geolocation || bluetooth || cameraMedia || biometrics || sensors,
  };
}

/**
 * Self-contained browser init script injecting:
 * - iOS WKWebView compatibility traps (non-ISO Date parsing, safe-area vars)
 * - Network / Slow-3G / Airplane Mode & 300px soft-keyboard simulation
 * - WeChat Mini-Program wx.* / Taro / uni host sandbox with 256KB setData & 10-req caps
 * - Stateful Virtual Hardware Peripheral Bus (GPS, BLE GATT w/ 20B MTU, Camera/QR, Biometrics, Sensors)
 * - Whitelisted postMessage controller (zero eval)
 */
export function buildVirtualDeviceTwinInitScript(opts: { terminalFormFactor: TerminalFormFactor }): string {
  const isMiniProgram = opts.terminalFormFactor === 'miniprogram';
  const cfg = JSON.stringify({
    terminalFormFactor: opts.terminalFormFactor,
    isMiniProgram,
    capsule: { width: 87, height: 32, top: 48, right: 378, bottom: 80, left: 291 },
    viewport: isMiniProgram ? { width: 390, height: 844 } : { width: 393, height: 852 },
  });

  return `(function(){
  if (window.__ffDeviceTwin) return;
  var CFG = ${cfg};
  var state = {
    terminalFormFactor: CFG.terminalFormFactor,
    networkMode: '5g',
    keyboardOpen: false,
    inBackground: false,
    permissionDenied: false,
    activeRequests: 0,
    maxConcurrentRequests: 0,
    setDataMaxBytes: 0,
    networkLogs: [],
    consoleLogs: [],
    webkitQuirkHits: [],
    quotaViolations: [],
    unhandledErrors: [],
    gps: { lat: 31.2304, lng: 121.4737, alt: 12, accuracy: 8, speed: 0, signalLost: false },
    ble: { adapterOpen: false, discovered: false, connected: false, mtu: 20, deviceId: 'FF-BLE-001', deviceName: 'ForgeFlow-BLE-Sensor', rssi: -58, services: ['0000FFE0-0000-1000-8000-00805F9B34FB'] },
    pageStack: ['/pages/index/index'],
    storage: Object.create(null),
    watchers: { gps: [], bleConn: [], bleFound: [], accel: [] }
  };
  window.__ffDeviceTwin = state;

  var postInspector = function(kind, payload){
    try {
      if (kind === 'network') { state.networkLogs.unshift(payload); if (state.networkLogs.length > 60) state.networkLogs.length = 60; }
      else if (kind === 'console') { state.consoleLogs.unshift(payload); if (state.consoleLogs.length > 60) state.consoleLogs.length = 60; }
      if (window.parent && window.parent !== window) {
        window.parent.postMessage({ source: 'ff-virtual-device-inspector', kind: kind, payload: payload }, '*');
      }
    } catch (_e) {}
  };
  window.__ffInspectorEmit = postInspector;
  var emitStorage = function(){
    var entries = Object.keys(state.storage).slice(0, 20).map(function(k){ return [k, String(state.storage[k]).slice(0, 120)]; });
    postInspector('storage', { pageStack: state.pageStack.slice(), storageEntries: entries, setDataMaxBytes: state.setDataMaxBytes, activeRequests: state.activeRequests });
  };
  ['error', 'warn', 'log'].forEach(function(lv){
    var orig = console[lv];
    if (typeof orig !== 'function') return;
    console[lv] = function(){
      try {
        var text = Array.prototype.map.call(arguments, function(a){ return typeof a === 'string' ? a : (a && a.message) || JSON.stringify(a); }).join(' ').slice(0, 260);
        postInspector('console', { id: 'c-' + Date.now() + '-' + Math.random().toString(36).slice(2, 6), level: lv === 'log' ? 'info' : lv, text: text, ts: new Date().toLocaleTimeString() });
      } catch (_e) {}
      return orig.apply(console, arguments);
    };
  });

  window.addEventListener('error', function(e){ var m = String((e && e.message) || 'error'); state.unhandledErrors.push(m); postInspector('console', { id: 'e-' + Date.now(), level: 'error', text: m, ts: new Date().toLocaleTimeString() }); });
  window.addEventListener('unhandledrejection', function(e){ var m = String((e && e.reason && e.reason.message) || (e && e.reason) || 'rejection'); state.unhandledErrors.push(m); postInspector('console', { id: 'p-' + Date.now(), level: 'error', text: 'UnhandledRejection: ' + m, ts: new Date().toLocaleTimeString() }); });

  var injectSafeCss = function(){
    if (document.getElementById('ff-device-twin-style')) return;
    var s = document.createElement('style');
    s.id = 'ff-device-twin-style';
    s.textContent = ':root{--ff-safe-top:47px;--ff-safe-bottom:34px;--ff-capsule-right:' + (CFG.isMiniProgram ? '104px' : '16px') + '}body{overscroll-behavior-y:contain;-webkit-tap-highlight-color:transparent;}body.ff-kbd-open{padding-bottom:300px !important;}#ff-virtual-kbd{position:fixed;left:0;right:0;bottom:0;height:300px;background:rgba(24,24,27,0.96);color:#e4e4e7;display:none;align-items:center;justify-content:center;flex-direction:column;gap:6px;font:600 12px/1.4 -apple-system,system-ui,sans-serif;z-index:2147483000;border-top:1px solid rgba(255,255,255,0.14);backdrop-filter:blur(12px);pointer-events:auto;}body.ff-kbd-open #ff-virtual-kbd{display:flex;}#ff-twin-toast{position:fixed;top:92px;left:50%;transform:translateX(-50%);background:rgba(15,23,42,0.92);color:#f8fafc;padding:8px 14px;border-radius:999px;font:500 12px/1.2 -apple-system,system-ui,sans-serif;z-index:2147483001;opacity:0;pointer-events:none;transition:opacity 180ms ease;}#ff-twin-toast.show{opacity:1;}@keyframes ff-ripple{0%{transform:translate(-50%,-50%) scale(0.4);opacity:1}100%{transform:translate(-50%,-50%) scale(1.9);opacity:0}}.ff-trace-dot{position:fixed;width:36px;height:36px;border-radius:999px;border:2.5px solid #38bdf8;background:rgba(56,189,248,0.28);pointer-events:none;z-index:2147483002;animation:ff-ripple 580ms ease-out forwards;}';
    (document.head || document.documentElement).appendChild(s);
  };
  if (document.head || document.documentElement) injectSafeCss();
  else document.addEventListener('DOMContentLoaded', injectSafeCss, { once: true });

  var showToast = function(msg){
    var el = document.getElementById('ff-twin-toast');
    if (!el && document.body) {
      el = document.createElement('div');
      el.id = 'ff-twin-toast';
      document.body.appendChild(el);
    }
    if (!el) return;
    el.textContent = String(msg || '');
    el.classList.add('show');
    clearTimeout(el._t);
    el._t = setTimeout(function(){ el.classList.remove('show'); }, 1800);
  };

  var setKeyboard = function(open){
    state.keyboardOpen = Boolean(open);
    if (!document.body) return;
    document.body.classList.toggle('ff-kbd-open', state.keyboardOpen);
    var kbd = document.getElementById('ff-virtual-kbd');
    if (!kbd && state.keyboardOpen) {
      kbd = document.createElement('div');
      kbd.id = 'ff-virtual-kbd';
      var lbl = document.createElement('div'); lbl.textContent = '虚拟软键盘已弹起 (300px)';
      var sub = document.createElement('div'); sub.textContent = '用于检测底部按钮与输入框防遮挡'; sub.style.opacity = '0.7'; sub.style.fontWeight = '400';
      kbd.appendChild(lbl); kbd.appendChild(sub);
      document.body.appendChild(kbd);
    }
    window.dispatchEvent(new Event('resize'));
    try { window.visualViewport && window.visualViewport.dispatchEvent(new Event('resize')); } catch (_e) {}
  };

  var setNetwork = function(mode){
    if (mode !== '5g' && mode !== 'slow-3g' && mode !== 'offline') return;
    var prev = state.networkMode;
    state.networkMode = mode;
    try { Object.defineProperty(navigator, 'onLine', { configurable: true, get: function(){ return state.networkMode !== 'offline'; } }); } catch (_e) {}
    if (mode === 'offline' && prev !== 'offline') window.dispatchEvent(new Event('offline'));
    if (mode !== 'offline' && prev === 'offline') window.dispatchEvent(new Event('online'));
    showToast(mode === 'offline' ? '已切换：飞行模式 (断网)' : mode === 'slow-3g' ? '已切换：弱网 Slow-3G' : '已切换：5G / Wi-Fi');
  };

  var toggleLifecycle = function(bg){
    state.inBackground = typeof bg === 'boolean' ? bg : !state.inBackground;
    try {
      Object.defineProperty(document, 'hidden', { configurable: true, get: function(){ return state.inBackground; } });
      Object.defineProperty(document, 'visibilityState', { configurable: true, get: function(){ return state.inBackground ? 'hidden' : 'visible'; } });
    } catch (_e) {}
    document.dispatchEvent(new Event('visibilitychange'));
    window.dispatchEvent(new Event(state.inBackground ? 'pagehide' : 'pageshow'));
    showToast(state.inBackground ? '模拟退至后台 (hidden)' : '模拟恢复前台 (visible)');
  };

  // iOS WKWebView non-ISO Date parsing trap
  var NON_ISO_DATE_RE = /^\\d{4}-\\d{1,2}-\\d{1,2}\\s+\\d{1,2}:\\d{2}/;
  var OrigDate = window.Date, origParse = OrigDate.parse;
  var checkDateStr = function(arg){
    if (typeof arg === 'string' && NON_ISO_DATE_RE.test(arg.trim())) {
      var msg = 'WKWebView Invalid Date: "' + arg.trim().slice(0, 32) + '"';
      state.webkitQuirkHits.push(msg);
      postInspector('console', { id: 'wk-' + Date.now(), level: 'trap', text: msg, ts: new Date().toLocaleTimeString() });
    }
  };
  var WrappedDate = function(){
    if (arguments.length === 1) checkDateStr(arguments[0]);
    if (!(this instanceof WrappedDate)) return OrigDate.apply(null, arguments);
    var a = arguments;
    if (a.length === 0) return new OrigDate();
    if (a.length === 1) return new OrigDate(a[0]);
    return new OrigDate(a[0], a[1], a[2] === undefined ? 1 : a[2], a[3] || 0, a[4] || 0, a[5] || 0, a[6] || 0);
  };
  WrappedDate.prototype = OrigDate.prototype;
  WrappedDate.now = OrigDate.now; WrappedDate.UTC = OrigDate.UTC;
  WrappedDate.parse = function(s){ checkDateStr(s); return origParse.call(OrigDate, s); };
  window.Date = WrappedDate;

  // Network-aware fetch wrapper with live inspector streaming
  var origFetch = typeof window.fetch === 'function' ? window.fetch.bind(window) : null;
  if (origFetch) {
    window.fetch = function(input, init){
      var method = String((init && init.method) || (input && input.method) || 'GET').toUpperCase();
      var urlStr = String(typeof input === 'string' ? input : (input && input.url) || '').slice(0, 140);
      var t0 = Date.now(), id = 'n-' + t0 + '-' + Math.random().toString(36).slice(2, 6);
      if (state.networkMode === 'offline') {
        postInspector('network', { id: id, method: method, url: urlStr, status: 0, ok: false, durationMs: 0, networkMode: 'offline', error: '飞行模式断网', ts: new Date().toLocaleTimeString() });
        return Promise.reject(new TypeError('Failed to fetch (Virtual Airplane Mode)'));
      }
      var run = function(){
        return origFetch(input, init).then(function(res){
          postInspector('network', { id: id, method: method, url: urlStr, status: res.status, ok: res.ok, durationMs: Date.now() - t0, networkMode: state.networkMode, ts: new Date().toLocaleTimeString() });
          return res;
        }, function(err){
          postInspector('network', { id: id, method: method, url: urlStr, status: 0, ok: false, durationMs: Date.now() - t0, networkMode: state.networkMode, error: String(err && err.message || err).slice(0, 80), ts: new Date().toLocaleTimeString() });
          throw err;
        });
      };
      if (state.networkMode === 'slow-3g') {
        var delay = 180 + Math.floor(Math.random() * 140);
        return new Promise(function(res, rej){ setTimeout(function(){ run().then(res, rej); }, delay); });
      }
      return run();
    };
  }

  // Stateful Virtual Hardware Peripheral Bus
  var gpsCoords = function(){ return { latitude: state.gps.lat, longitude: state.gps.lng, altitude: state.gps.alt, accuracy: state.gps.accuracy, speed: state.gps.speed, heading: 90 }; };
  var emitGps = function(){
    var pos = { coords: gpsCoords(), timestamp: Date.now() };
    state.watchers.gps.forEach(function(fn){ try { fn(pos); } catch (_e) {} });
  };
  var hwBus = {
    stepTrajectory: function(){
      state.gps.signalLost = false;
      state.gps.lat = Number((state.gps.lat + 0.005).toFixed(6));
      state.gps.lng = Number((state.gps.lng + 0.004).toFixed(6));
      state.gps.speed = 6.2;
      emitGps();
      window.dispatchEvent(new CustomEvent('ff:gps-update', { detail: gpsCoords() }));
      showToast('GPS 轨迹移动: ' + state.gps.lat + ', ' + state.gps.lng);
      return gpsCoords();
    },
    simulateSignalLoss: function(){ state.gps.signalLost = true; showToast('GPS 信号丢失 (隧道 TIMEOUT)'); },
    setPermissionDenied: function(denied){ state.permissionDenied = Boolean(denied); showToast(state.permissionDenied ? '系统权限已拒绝 (Chaos)' : '系统权限已恢复'); },
    bleDisconnect: function(){
      state.ble.connected = false;
      var evt = { deviceId: state.ble.deviceId, connected: false, errCode: 10006 };
      state.watchers.bleConn.forEach(function(fn){ try { fn(evt); } catch (_e) {} });
      window.dispatchEvent(new CustomEvent('ff:ble-state', { detail: evt }));
      showToast('蓝牙 BLE 意外断连 (errCode 10006)');
    },
    bleReset: function(){ state.ble.adapterOpen = true; state.ble.connected = false; state.ble.mtu = 20; },
    triggerShake: function(){
      var reading = { x: 2.4, y: 2.8, z: 0.5 };
      state.watchers.accel.forEach(function(fn){ try { fn(reading); } catch (_e) {} });
      window.dispatchEvent(new CustomEvent('ff:accel', { detail: reading }));
      try {
        var ev = new Event('devicemotion');
        ev.accelerationIncludingGravity = reading;
        window.dispatchEvent(ev);
      } catch (_e) {}
      showToast('触发摇一摇传感器 (IMU)');
    },
    runPermissionChaos: function(){
      state.permissionDenied = true;
      window.dispatchEvent(new CustomEvent('ff:permission-chaos', { detail: { denied: true } }));
      showToast('已触发权限拒绝混沌测试');
    }
  };
  window.__ffHardwareBus = hwBus;

  // Geolocation override
  if (navigator.geolocation) {
    var getPos = function(ok, fail){
      if (state.permissionDenied) { if (fail) fail({ code: 1, message: 'User denied Geolocation' }); return; }
      if (state.gps.signalLost) { if (fail) fail({ code: 3, message: 'Geolocation timeout (Tunnel)' }); return; }
      if (ok) ok({ coords: gpsCoords(), timestamp: Date.now() });
    };
    try {
      navigator.geolocation.getCurrentPosition = getPos;
      navigator.geolocation.watchPosition = function(ok, fail){
        state.watchers.gps.push(ok);
        setTimeout(function(){ getPos(ok, fail); }, 10);
        return state.watchers.gps.length;
      };
    } catch (_e) {}
  }

  // Web Bluetooth mock fallback
  if (!navigator.bluetooth) {
    try {
      Object.defineProperty(navigator, 'bluetooth', { configurable: true, value: {
        requestDevice: function(){
          if (state.permissionDenied) return Promise.reject(new DOMException('Permission denied', 'NotAllowedError'));
          return Promise.resolve({ id: state.ble.deviceId, name: state.ble.deviceName, gatt: { connected: false, connect: function(){ state.ble.connected = true; this.connected = true; return Promise.resolve(this); } } });
        }
      }});
    } catch (_e) {}
  }
  if (!navigator.getBattery) {
    try { navigator.getBattery = function(){ return Promise.resolve({ level: 0.15, charging: false, addEventListener: function(){} }); }; } catch (_e) {}
  }

  // Mini-Program wx.* / Taro / uni Host Sandbox
  var byteLen = function(str){ try { return new TextEncoder().encode(str).length; } catch (_e) { return str.length * 2; } };
  var wxObj = {
    getMenuButtonBoundingClientRect: function(){ return Object.assign({}, CFG.capsule); },
    getWindowInfo: function(){ return { windowWidth: CFG.viewport.width, windowHeight: CFG.viewport.height, pixelRatio: 3, statusBarHeight: 44, safeArea: { top: 44, bottom: CFG.viewport.height - 34, left: 0, right: CFG.viewport.width, width: CFG.viewport.width, height: CFG.viewport.height - 78 } }; },
    getSystemInfoSync: function(){ return Object.assign({ platform: 'devtools', brand: 'ForgeFlowTwin' }, wxObj.getWindowInfo()); },
    __ffAuditSetData: function(patch){
      var bytes = byteLen(JSON.stringify(patch || {}));
      if (bytes > state.setDataMaxBytes) state.setDataMaxBytes = bytes;
      if (bytes > 262144) {
        var msg = 'setData exceeded 256KB limit (' + bytes + ' bytes)';
        state.quotaViolations.push(msg);
        postInspector('console', { id: 'sd-' + Date.now(), level: 'trap', text: msg, ts: new Date().toLocaleTimeString() });
        emitStorage();
        throw new Error(msg);
      }
      emitStorage();
      return bytes;
    },
    request: function(opts){
      opts = opts || {};
      if (state.activeRequests >= 10) {
        state.quotaViolations.push('wx.request exceeded max concurrent task count 10');
        if (opts.fail) opts.fail({ errMsg: 'request:fail exceed max task count 10' });
        if (opts.complete) opts.complete();
        return;
      }
      state.activeRequests += 1;
      if (state.activeRequests > state.maxConcurrentRequests) state.maxConcurrentRequests = state.activeRequests;
      var method = String(opts.method || 'GET').toUpperCase();
      var hdrs = Object.assign({ 'content-type': 'application/json' }, opts.header || {});
      var init = { method: method, headers: hdrs };
      if (method !== 'GET' && method !== 'HEAD' && opts.data !== undefined) {
        init.body = typeof opts.data === 'string' ? opts.data : JSON.stringify(opts.data);
      }
      window.fetch(opts.url, init).then(function(r){
        return r.text().then(function(t){
          var parsed = t; try { parsed = JSON.parse(t); } catch (_e) {}
          if (opts.success) opts.success({ data: parsed, statusCode: r.status, header: {} });
        });
      }).catch(function(err){
        if (opts.fail) opts.fail({ errMsg: 'request:fail ' + String(err && err.message || err) });
      }).finally(function(){
        state.activeRequests = Math.max(0, state.activeRequests - 1);
        if (opts.complete) opts.complete();
      });
    },
    setStorageSync: function(k, v){
      var ser = JSON.stringify(v), total = byteLen(ser);
      Object.keys(state.storage).forEach(function(key){ if (key !== k) total += byteLen(state.storage[key]); });
      if (total > 10 * 1024 * 1024) { state.quotaViolations.push('storage exceeded 10MB limit'); postInspector('console', { id: 'st-' + Date.now(), level: 'trap', text: 'storage exceeded 10MB limit', ts: new Date().toLocaleTimeString() }); throw new Error('setStorageSync:fail exceed storage limit'); }
      state.storage[k] = ser;
      emitStorage();
    },
    getStorageSync: function(k){ return k in state.storage ? JSON.parse(state.storage[k]) : ''; },
    showToast: function(o){ showToast(o && o.title); if (o && o.success) o.success({}); },
    showModal: function(o){ if (o && o.success) o.success({ confirm: true, cancel: false }); },
    navigateTo: function(o){ state.pageStack.push((o && o.url) || '/pages/detail/index'); window.dispatchEvent(new CustomEvent('ff:wx-route', { detail: { action: 'push', url: state.pageStack[state.pageStack.length - 1] } })); emitStorage(); if (o && o.success) o.success({}); },
    switchTab: function(o){ state.pageStack = [(o && o.url) || '/pages/index/index']; window.dispatchEvent(new CustomEvent('ff:wx-route', { detail: { action: 'tab', url: state.pageStack[0] } })); emitStorage(); if (o && o.success) o.success({}); },
    navigateBack: function(){ if (state.pageStack.length > 1) state.pageStack.pop(); window.dispatchEvent(new CustomEvent('ff:wx-route', { detail: { action: 'back', url: state.pageStack[state.pageStack.length - 1] } })); emitStorage(); },
    getLocation: function(o){
      if (state.permissionDenied) { if (o && o.fail) o.fail({ errMsg: 'getLocation:fail auth deny' }); return; }
      if (state.gps.signalLost) { if (o && o.fail) o.fail({ errMsg: 'getLocation:fail timeout' }); return; }
      if (o && o.success) o.success(gpsCoords());
    },
    onLocationChange: function(fn){ state.watchers.gps.push(function(pos){ fn(pos.coords); }); },
    openBluetoothAdapter: function(o){ if (state.permissionDenied) { if (o && o.fail) o.fail({ errCode: 10001, errMsg: 'not available' }); return; } state.ble.adapterOpen = true; if (o && o.success) o.success({ errMsg: 'openBluetoothAdapter:ok' }); },
    startBluetoothDevicesDiscovery: function(o){
      if (!state.ble.adapterOpen) { if (o && o.fail) o.fail({ errCode: 10000, errMsg: 'not init' }); return; }
      state.ble.discovered = true;
      var dev = { devices: [{ deviceId: state.ble.deviceId, name: state.ble.deviceName, RSSI: state.ble.rssi }] };
      state.watchers.bleFound.forEach(function(fn){ try { fn(dev); } catch (_e) {} });
      if (o && o.success) o.success({ errMsg: 'startBluetoothDevicesDiscovery:ok' });
    },
    onBluetoothDeviceFound: function(fn){ state.watchers.bleFound.push(fn); },
    createBLEConnection: function(o){ state.ble.connected = true; if (o && o.success) o.success({ errMsg: 'createBLEConnection:ok' }); },
    setBLEMTU: function(o){ state.ble.mtu = Math.max(20, Math.min(512, Number((o && o.mtu) || 23))); if (o && o.success) o.success({ mtu: state.ble.mtu }); },
    getBLEDeviceServices: function(o){ if (o && o.success) o.success({ services: state.ble.services.map(function(u){ return { uuid: u, isPrimary: true }; }) }); },
    getBLEDeviceCharacteristics: function(o){ if (o && o.success) o.success({ characteristics: [{ uuid: '0000FFE1-0000-1000-8000-00805F9B34FB', properties: { read: true, write: true, notify: true } }] }); },
    writeBLECharacteristicValue: function(o){
      if (!state.ble.connected) { if (o && o.fail) o.fail({ errCode: 10006, errMsg: 'no connection' }); return; }
      var sz = o && o.value && o.value.byteLength ? o.value.byteLength : 0;
      if (sz > state.ble.mtu) { if (o && o.fail) o.fail({ errCode: 10008, errMsg: 'write size ' + sz + ' exceeds MTU ' + state.ble.mtu }); return; }
      if (o && o.success) o.success({ errMsg: 'writeBLECharacteristicValue:ok' });
    },
    notifyBLECharacteristicValueChange: function(o){ if (o && o.success) o.success({ errMsg: 'ok' }); },
    onBLEConnectionStateChange: function(fn){ state.watchers.bleConn.push(fn); },
    scanCode: function(o){ if (state.permissionDenied) { if (o && o.fail) o.fail({ errMsg: 'scanCode:fail cancel' }); return; } if (o && o.success) o.success({ result: 'ff://qr/verified-item-01', scanType: 'QR_CODE' }); },
    startSoterAuthentication: function(o){ if (state.permissionDenied) { if (o && o.fail) o.fail({ errCode: 90008, errMsg: 'auth cancel' }); return; } if (o && o.success) o.success({ authMode: 'fingerPrint', resultJSON: '{"verified":true}' }); },
    onAccelerometerChange: function(fn){ state.watchers.accel.push(fn); }
  };
  if (!window.wx) window.wx = wxObj;
  else Object.keys(wxObj).forEach(function(k){ if (!(k in window.wx)) window.wx[k] = wxObj[k]; });
  if (CFG.isMiniProgram && !window.Taro) window.Taro = wxObj;

  // Whitelisted postMessage control listener from VirtualDeviceEmulator.vue
  window.addEventListener('message', function(e){
    if (e.source !== window.parent || !e.data || e.data.source !== 'ff-virtual-device-ctrl') return;
    var cmd = e.data.cmd;
    if (cmd === 'set-network') setNetwork(e.data.mode);
    else if (cmd === 'set-keyboard') setKeyboard(e.data.open);
    else if (cmd === 'toggle-lifecycle') toggleLifecycle(e.data.inBackground);
    else if (cmd === 'gps-move') hwBus.stepTrajectory();
    else if (cmd === 'gps-deny') hwBus.setPermissionDenied(true);
    else if (cmd === 'gps-loss') hwBus.simulateSignalLoss();
    else if (cmd === 'ble-connect') { wxObj.openBluetoothAdapter({}); wxObj.createBLEConnection({}); showToast('蓝牙 BLE 外设已连接 (MTU=' + state.ble.mtu + 'B)'); }
    else if (cmd === 'ble-disconnect') hwBus.bleDisconnect();
    else if (cmd === 'trigger-shake') hwBus.triggerShake();
    else if (cmd === 'permission-chaos') hwBus.runPermissionChaos();
    else if (cmd === 'permission-reset') hwBus.setPermissionDenied(false);
    else if (cmd === 'set-font-scale') {
      var sc = e.data.scale === 1.3 ? 1.3 : 1;
      document.documentElement.style.fontSize = (sc * 100) + '%';
      document.documentElement.style.webkitTextSizeAdjust = (sc * 100) + '%';
      showToast('系统字号缩放: ' + sc + 'x');
    } else if (cmd === 'set-color-scheme') {
      var sch = e.data.scheme === 'light' ? 'light' : 'dark';
      document.documentElement.style.colorScheme = sch;
      document.documentElement.dataset.theme = sch;
      showToast('系统外观: ' + (sch === 'light' ? '浅色模式' : '深色模式'));
    } else if (cmd === 'nav-back') {
      if (state.pageStack.length > 1) wxObj.navigateBack();
      else try { history.back(); } catch (_e) {}
      showToast('触发返回键 (Back)');
    } else if (cmd === 'replay-step' && document.body) {
      var dot = document.createElement('div');
      dot.className = 'ff-trace-dot';
      dot.style.left = Math.round((Number(e.data.xRatio) || 0.5) * window.innerWidth) + 'px';
      dot.style.top = Math.round((Number(e.data.yRatio) || 0.5) * window.innerHeight) + 'px';
      document.body.appendChild(dot);
      setTimeout(function(){ if (dot.parentNode) dot.parentNode.removeChild(dot); }, 620);
      if (e.data.label) showToast(String(e.data.label).slice(0, 40));
    } else if (cmd === 'request-storage-snapshot') { emitStorage(); }
    try { window.parent.postMessage({ source: 'ff-virtual-device-telemetry', networkMode: state.networkMode, keyboardOpen: state.keyboardOpen, inBackground: state.inBackground, gps: state.gps, bleConnected: state.ble.connected, permissionDenied: state.permissionDenied }, '*'); } catch (_e) {}
  });
  setTimeout(emitStorage, 250);
})();`;
}
