/**
 * Zero-dependency QR Code SVG encoder (Byte mode, Versions 1–10, ECC Level L/M).
 * Produces crisp vector SVG or base64 data URLs suitable for `<img :src="...">` under strict CSP.
 */

export interface QrEncodeOptions {
  size?: number;
  margin?: number;
  dark?: string;
  light?: string;
  ecc?: 'L' | 'M';
}

interface VersionSpec {
  version: number;
  dataCodewords: number;
  ecPerBlock: number;
  blocks: number[]; // number of data codewords per block
  align: number[];
}

// ISO/IEC 18004 standard tables for Versions 1–10, ECC Level L and M.
const VERSION_SPECS: Record<'L' | 'M', VersionSpec[]> = {
  L: [
    { version: 1, dataCodewords: 19, ecPerBlock: 7, blocks: [19], align: [] },
    { version: 2, dataCodewords: 34, ecPerBlock: 10, blocks: [34], align: [6, 18] },
    { version: 3, dataCodewords: 55, ecPerBlock: 15, blocks: [55], align: [6, 22] },
    { version: 4, dataCodewords: 80, ecPerBlock: 20, blocks: [80], align: [6, 26] },
    { version: 5, dataCodewords: 108, ecPerBlock: 26, blocks: [108], align: [6, 30] },
    { version: 6, dataCodewords: 136, ecPerBlock: 18, blocks: [68, 68], align: [6, 34] },
    { version: 7, dataCodewords: 156, ecPerBlock: 20, blocks: [78, 78], align: [6, 22, 38] },
    { version: 8, dataCodewords: 194, ecPerBlock: 24, blocks: [97, 97], align: [6, 24, 42] },
    { version: 9, dataCodewords: 232, ecPerBlock: 30, blocks: [116, 116], align: [6, 26, 46] },
    { version: 10, dataCodewords: 274, ecPerBlock: 18, blocks: [68, 68, 69, 69], align: [6, 28, 50] },
  ],
  M: [
    { version: 1, dataCodewords: 16, ecPerBlock: 10, blocks: [16], align: [] },
    { version: 2, dataCodewords: 28, ecPerBlock: 16, blocks: [28], align: [6, 18] },
    { version: 3, dataCodewords: 44, ecPerBlock: 26, blocks: [44], align: [6, 22] },
    { version: 4, dataCodewords: 64, ecPerBlock: 18, blocks: [32, 32], align: [6, 26] },
    { version: 5, dataCodewords: 86, ecPerBlock: 24, blocks: [43, 43], align: [6, 30] },
    { version: 6, dataCodewords: 108, ecPerBlock: 16, blocks: [27, 27, 27, 27], align: [6, 34] },
    { version: 7, dataCodewords: 124, ecPerBlock: 18, blocks: [31, 31, 31, 31], align: [6, 22, 38] },
    { version: 8, dataCodewords: 154, ecPerBlock: 22, blocks: [38, 38, 39, 39], align: [6, 24, 42] },
    { version: 9, dataCodewords: 182, ecPerBlock: 22, blocks: [36, 36, 36, 37, 37], align: [6, 26, 46] },
    { version: 10, dataCodewords: 216, ecPerBlock: 26, blocks: [43, 43, 43, 43, 44], align: [6, 28, 50] },
  ],
};

// GF(256) with primitive polynomial 0x11d (QR standard).
const GF_EXP = new Uint8Array(512);
const GF_LOG = new Uint8Array(256);
(() => {
  let x = 1;
  for (let i = 0; i < 255; i++) {
    GF_EXP[i] = x;
    GF_LOG[x] = i;
    x <<= 1;
    if (x & 0x100) x ^= 0x11d;
  }
  for (let i = 255; i < 512; i++) GF_EXP[i] = GF_EXP[i - 255]!;
})();

const gfMul = (a: number, b: number) => (a === 0 || b === 0 ? 0 : GF_EXP[GF_LOG[a]! + GF_LOG[b]!]!);

function rsGenerator(degree: number): Uint8Array {
  let poly = new Uint8Array([1]);
  for (let i = 0; i < degree; i++) {
    const next = new Uint8Array(poly.length + 1);
    const root = GF_EXP[i]!;
    for (let j = 0; j < poly.length; j++) {
      next[j] = next[j]! ^ poly[j]!;
      next[j + 1] = next[j + 1]! ^ gfMul(poly[j]!, root);
    }
    poly = next;
  }
  return poly;
}

function rsRemainder(data: Uint8Array, ecLen: number): Uint8Array {
  const gen = rsGenerator(ecLen);
  const rem = new Uint8Array(ecLen);
  for (let i = 0; i < data.length; i++) {
    const factor = data[i]! ^ rem[0]!;
    rem.copyWithin(0, 1);
    rem[ecLen - 1] = 0;
    for (let j = 0; j < ecLen; j++) rem[j] = rem[j]! ^ gfMul(gen[j + 1]!, factor);
  }
  return rem;
}

function selectSpec(byteLen: number, ecc: 'L' | 'M'): VersionSpec {
  const specs = VERSION_SPECS[ecc];
  for (const s of specs) {
    const ccBits = s.version <= 9 ? 8 : 16;
    const neededBits = 4 + ccBits + byteLen * 8;
    if (neededBits <= s.dataCodewords * 8) return s;
  }
  throw new Error(`QR_PAYLOAD_TOO_LONG: ${byteLen} bytes exceeds version 10 capacity (ECC ${ecc})`);
}

function buildCodewords(bytes: Uint8Array, spec: VersionSpec): Uint8Array {
  const bits: number[] = [];
  const pushBits = (val: number, len: number) => {
    for (let i = len - 1; i >= 0; i--) bits.push((val >>> i) & 1);
  };
  pushBits(0b0100, 4); // Byte mode
  pushBits(bytes.length, spec.version <= 9 ? 8 : 16);
  for (const b of bytes) pushBits(b, 8);
  const maxBits = spec.dataCodewords * 8;
  const terminator = Math.min(4, maxBits - bits.length);
  for (let i = 0; i < terminator; i++) bits.push(0);
  while (bits.length % 8 !== 0) bits.push(0);
  const data = new Uint8Array(spec.dataCodewords);
  for (let i = 0; i < bits.length / 8; i++) {
    let byte = 0;
    for (let b = 0; b < 8; b++) byte = (byte << 1) | bits[i * 8 + b]!;
    data[i] = byte;
  }
  const pads = [0xec, 0x11];
  for (let i = bits.length / 8, p = 0; i < spec.dataCodewords; i++, p++) data[i] = pads[p % 2]!;

  const dataBlocks: Uint8Array[] = [];
  const ecBlocks: Uint8Array[] = [];
  let offset = 0;
  let maxDataLen = 0;
  for (const len of spec.blocks) {
    const slice = data.subarray(offset, offset + len);
    offset += len;
    dataBlocks.push(slice);
    ecBlocks.push(rsRemainder(slice, spec.ecPerBlock));
    if (len > maxDataLen) maxDataLen = len;
  }

  const out = new Uint8Array(spec.dataCodewords + spec.blocks.length * spec.ecPerBlock);
  let pos = 0;
  for (let i = 0; i < maxDataLen; i++) {
    for (const blk of dataBlocks) if (i < blk.length) out[pos++] = blk[i]!;
  }
  for (let i = 0; i < spec.ecPerBlock; i++) {
    for (const blk of ecBlocks) out[pos++] = blk[i]!;
  }
  return out;
}

function createMatrix(size: number): { grid: Uint8Array; fixed: Uint8Array } {
  return { grid: new Uint8Array(size * size), fixed: new Uint8Array(size * size) };
}

function setModule(grid: Uint8Array, fixed: Uint8Array, size: number, r: number, c: number, dark: boolean, isFixed = true): void {
  if (r < 0 || c < 0 || r >= size || c >= size) return;
  const idx = r * size + c;
  grid[idx] = dark ? 1 : 0;
  if (isFixed) fixed[idx] = 1;
}

function placeFinder(grid: Uint8Array, fixed: Uint8Array, size: number, top: number, left: number): void {
  for (let dr = -1; dr <= 7; dr++) {
    for (let dc = -1; dc <= 7; dc++) {
      const r = top + dr, c = left + dc;
      if (r < 0 || c < 0 || r >= size || c >= size) continue;
      const inOuter = dr >= 0 && dr <= 6 && dc >= 0 && dc <= 6;
      const dark = inOuter && (dr === 0 || dr === 6 || dc === 0 || dc === 6 || (dr >= 2 && dr <= 4 && dc >= 2 && dc <= 4));
      setModule(grid, fixed, size, r, c, dark, true);
    }
  }
}

function placeAlignment(grid: Uint8Array, fixed: Uint8Array, size: number, centerR: number, centerC: number): void {
  for (let dr = -2; dr <= 2; dr++) {
    for (let dc = -2; dc <= 2; dc++) {
      const dist = Math.max(Math.abs(dr), Math.abs(dc));
      setModule(grid, fixed, size, centerR + dr, centerC + dc, dist === 2 || dist === 0, true);
    }
  }
}

function bchEncode(value: number, poly: number, dataBits: number, totalBits: number): number {
  let v = value << (totalBits - dataBits);
  const polyDegree = totalBits - dataBits;
  for (let i = totalBits - 1; i >= polyDegree; i--) {
    if ((v >>> i) & 1) v ^= poly << (i - polyDegree);
  }
  return (value << polyDegree) | v;
}

function placeFormatInfo(grid: Uint8Array, fixed: Uint8Array, size: number, ecc: 'L' | 'M', mask: number): void {
  const eccBits = ecc === 'L' ? 0b01 : 0b00;
  const raw = bchEncode((eccBits << 3) | mask, 0b10100110111, 5, 15) ^ 0b101010000010010;
  for (let i = 0; i < 15; i++) {
    const bit = ((raw >>> i) & 1) === 1;
    // Vertical copy (ISO/IEC 18004 Figure 25): i=0..6 bottom-left up, i=7..14 top-left up
    if (i < 7) setModule(grid, fixed, size, size - 1 - i, 8, bit, true);
    else if (i < 9) setModule(grid, fixed, size, 15 - i, 8, bit, true);
    else setModule(grid, fixed, size, 14 - i, 8, bit, true);
    // Horizontal copy: i=0..7 top-right left, i=8..14 top-left left
    if (i < 8) setModule(grid, fixed, size, 8, size - 1 - i, bit, true);
    else if (i < 9) setModule(grid, fixed, size, 8, 15 - i, bit, true);
    else setModule(grid, fixed, size, 8, 14 - i, bit, true);
  }
  setModule(grid, fixed, size, size - 8, 8, true, true); // dark module
}

function placeVersionInfo(grid: Uint8Array, fixed: Uint8Array, size: number, version: number): void {
  if (version < 7) return;
  const raw = bchEncode(version, 0b1111100100101, 6, 18);
  for (let i = 0; i < 18; i++) {
    const bit = ((raw >>> i) & 1) === 1;
    const a = size - 11 + (i % 3);
    const b = Math.floor(i / 3);
    setModule(grid, fixed, size, a, b, bit, true);
    setModule(grid, fixed, size, b, a, bit, true);
  }
}

function maskBit(mask: number, r: number, c: number): boolean {
  switch (mask) {
    case 0: return (r + c) % 2 === 0;
    case 1: return r % 2 === 0;
    case 2: return c % 3 === 0;
    case 3: return (r + c) % 3 === 0;
    case 4: return (Math.floor(r / 2) + Math.floor(c / 3)) % 2 === 0;
    case 5: return ((r * c) % 2) + ((r * c) % 3) === 0;
    case 6: return (((r * c) % 2) + ((r * c) % 3)) % 2 === 0;
    default: return (((r + c) % 2) + ((r * c) % 3)) % 2 === 0;
  }
}

function computePenalty(grid: Uint8Array, size: number): number {
  let score = 0;
  for (let r = 0; r < size; r++) {
    let run = 1;
    for (let c = 1; c < size; c++) {
      if (grid[r * size + c] === grid[r * size + c - 1]) run++;
      else { if (run >= 5) score += 3 + (run - 5); run = 1; }
    }
    if (run >= 5) score += 3 + (run - 5);
  }
  for (let c = 0; c < size; c++) {
    let run = 1;
    for (let r = 1; r < size; r++) {
      if (grid[r * size + c] === grid[(r - 1) * size + c]) run++;
      else { if (run >= 5) score += 3 + (run - 5); run = 1; }
    }
    if (run >= 5) score += 3 + (run - 5);
  }
  for (let r = 0; r < size - 1; r++) {
    for (let c = 0; c < size - 1; c++) {
      const v = grid[r * size + c];
      if (v === grid[r * size + c + 1] && v === grid[(r + 1) * size + c] && v === grid[(r + 1) * size + c + 1]) score += 3;
    }
  }
  let dark = 0;
  for (let i = 0; i < grid.length; i++) if (grid[i]) dark++;
  score += Math.floor(Math.abs((dark * 100) / grid.length - 50) / 5) * 10;
  return score;
}

function buildQrMatrix(text: string, ecc: 'L' | 'M'): { grid: Uint8Array; size: number } {
  const bytes = new TextEncoder().encode(text);
  const spec = selectSpec(bytes.length, ecc);
  const codewords = buildCodewords(bytes, spec);
  const size = 17 + spec.version * 4;
  const { grid: baseGrid, fixed } = createMatrix(size);

  placeFinder(baseGrid, fixed, size, 0, 0);
  placeFinder(baseGrid, fixed, size, 0, size - 7);
  placeFinder(baseGrid, fixed, size, size - 7, 0);
  for (let i = 8; i < size - 8; i++) {
    setModule(baseGrid, fixed, size, 6, i, i % 2 === 0, true);
    setModule(baseGrid, fixed, size, i, 6, i % 2 === 0, true);
  }
  for (const r of spec.align) {
    for (const c of spec.align) {
      if ((r === 6 && c === 6) || (r === 6 && c === size - 7) || (r === size - 7 && c === 6)) continue;
      placeAlignment(baseGrid, fixed, size, r, c);
    }
  }
  placeVersionInfo(baseGrid, fixed, size, spec.version);
  // Reserve format info slots so data zig-zag skips them.
  placeFormatInfo(baseGrid, fixed, size, ecc, 0);

  let bitIdx = 0;
  const totalBits = codewords.length * 8;
  let upward = true;
  for (let rightCol = size - 1; rightCol >= 1; rightCol -= 2) {
    if (rightCol === 6) rightCol = 5;
    for (let step = 0; step < size; step++) {
      const r = upward ? size - 1 - step : step;
      for (let dc = 0; dc < 2; dc++) {
        const c = rightCol - dc;
        if (fixed[r * size + c]) continue;
        const bit = bitIdx < totalBits ? ((codewords[bitIdx >>> 3]! >>> (7 - (bitIdx & 7))) & 1) === 1 : false;
        baseGrid[r * size + c] = bit ? 1 : 0;
        bitIdx++;
      }
    }
    upward = !upward;
  }

  let bestMask = 0;
  let bestScore = Number.POSITIVE_INFINITY;
  let bestGrid = baseGrid;
  for (let mask = 0; mask < 8; mask++) {
    const candidate = new Uint8Array(baseGrid);
    for (let r = 0; r < size; r++) {
      for (let c = 0; c < size; c++) {
        if (!fixed[r * size + c] && maskBit(mask, r, c)) {
          const idx = r * size + c;
          candidate[idx] = (candidate[idx] ?? 0) ^ 1;
        }
      }
    }
    placeFormatInfo(candidate, new Uint8Array(size * size), size, ecc, mask);
    const sc = computePenalty(candidate, size);
    if (sc < bestScore) { bestScore = sc; bestMask = mask; bestGrid = candidate; }
  }
  void bestMask;
  return { grid: bestGrid, size };
}

const SAFE_COLOR_RE = /^(?:#[0-9a-fA-F]{3,8}|[a-zA-Z]{3,20})$/;

export function encodeQrSvg(text: string, options?: QrEncodeOptions): string {
  const ecc = options?.ecc ?? 'M';
  const sizePx = Math.max(96, Math.min(1024, Math.round(options?.size ?? 240)));
  const margin = Math.max(1, Math.min(8, Math.round(options?.margin ?? 3)));
  const dark = options?.dark && SAFE_COLOR_RE.test(options.dark) ? options.dark : '#0f172a';
  const light = options?.light && SAFE_COLOR_RE.test(options.light) ? options.light : '#ffffff';
  const { grid, size } = buildQrMatrix(text, ecc);
  const viewSize = size + margin * 2;
  const parts: string[] = [];
  for (let r = 0; r < size; r++) {
    let c = 0;
    while (c < size) {
      if (!grid[r * size + c]) { c++; continue; }
      const start = c;
      while (c < size && grid[r * size + c]) c++;
      parts.push(`M${start + margin},${r + margin}h${c - start}v1h-${c - start}z`);
    }
  }
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${sizePx}" height="${sizePx}" viewBox="0 0 ${viewSize} ${viewSize}" shape-rendering="crispEdges"><rect width="${viewSize}" height="${viewSize}" fill="${light}"/><path d="${parts.join('')}" fill="${dark}"/></svg>`;
}

export function encodeQrDataUrl(text: string, options?: QrEncodeOptions): string {
  const svg = encodeQrSvg(text, options);
  return `data:image/svg+xml;base64,${Buffer.from(svg, 'utf8').toString('base64')}`;
}
