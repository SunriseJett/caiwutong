/**
 * Zero-dependency QR Code SVG encoder (ISO/IEC 18004 Byte mode, Versions 1-6, ECC Level L).
 * Produces scannable QR codes up to 134 UTF-8 bytes with minimal bundle footprint.
 */

interface VersionSpec {
  version: number;
  size: number;
  totalCodewords: number;
  dataCodewords: number;
  ecPerBlock: number;
  blocks: number;
  alignCenters: number[];
}

const VERSION_SPECS: readonly VersionSpec[] = [
  { version: 1, size: 21, totalCodewords: 26, dataCodewords: 19, ecPerBlock: 7, blocks: 1, alignCenters: [] },
  { version: 2, size: 25, totalCodewords: 44, dataCodewords: 34, ecPerBlock: 10, blocks: 1, alignCenters: [6, 18] },
  { version: 3, size: 29, totalCodewords: 70, dataCodewords: 55, ecPerBlock: 15, blocks: 1, alignCenters: [6, 22] },
  { version: 4, size: 33, totalCodewords: 100, dataCodewords: 80, ecPerBlock: 20, blocks: 1, alignCenters: [6, 26] },
  { version: 5, size: 37, totalCodewords: 134, dataCodewords: 108, ecPerBlock: 26, blocks: 1, alignCenters: [6, 30] },
  { version: 6, size: 41, totalCodewords: 172, dataCodewords: 136, ecPerBlock: 18, blocks: 2, alignCenters: [6, 34] },
];

const GF_EXP = new Uint8Array(512);
const GF_LOG = new Uint8Array(256);

(() => {
  let x = 1;
  for (let i = 0; i < 255; i += 1) {
    GF_EXP[i] = x;
    GF_LOG[x] = i;
    x <<= 1;
    if (x & 0x100) {
      x ^= 0x11d;
    }
  }
  for (let i = 255; i < 512; i += 1) {
    GF_EXP[i] = GF_EXP[i - 255]!;
  }
})();

function gfMul(a: number, b: number): number {
  if (a === 0 || b === 0) return 0;
  return GF_EXP[GF_LOG[a]! + GF_LOG[b]!]!;
}

function buildRsGenerator(degree: number): Uint8Array {
  let poly = new Uint8Array([1]);
  for (let i = 0; i < degree; i += 1) {
    const next = new Uint8Array(poly.length + 1);
    const factor = GF_EXP[i]!;
    for (let j = 0; j < poly.length; j += 1) {
      next[j]! ^= poly[j]!;
      next[j + 1]! ^= gfMul(poly[j]!, factor);
    }
    poly = next;
  }
  return poly;
}

function computeRsEc(data: Uint8Array, ecCount: number): Uint8Array {
  const gen = buildRsGenerator(ecCount);
  const rem = new Uint8Array(ecCount);
  for (let i = 0; i < data.length; i += 1) {
    const factor = data[i]! ^ rem[0]!;
    rem.copyWithin(0, 1);
    rem[ecCount - 1] = 0;
    if (factor !== 0) {
      for (let j = 0; j < ecCount; j += 1) {
        rem[j]! ^= gfMul(gen[j + 1]!, factor);
      }
    }
  }
  return rem;
}

function encodeDataCodewords(bytes: Uint8Array, dataCodewords: number): Uint8Array {
  const bits: number[] = [];
  const pushBits = (val: number, len: number) => {
    for (let i = len - 1; i >= 0; i -= 1) {
      bits.push((val >>> i) & 1);
    }
  };

  // Byte mode indicator (0100) + 8-bit character count (Versions 1..9)
  pushBits(0b0100, 4);
  pushBits(bytes.length, 8);
  for (let i = 0; i < bytes.length; i += 1) {
    pushBits(bytes[i]!, 8);
  }

  const maxBits = dataCodewords * 8;
  const terminatorLen = Math.min(4, maxBits - bits.length);
  for (let i = 0; i < terminatorLen; i += 1) {
    bits.push(0);
  }
  while (bits.length % 8 !== 0) {
    bits.push(0);
  }

  const out = new Uint8Array(dataCodewords);
  const byteLen = bits.length / 8;
  for (let i = 0; i < byteLen; i += 1) {
    let b = 0;
    for (let bit = 0; bit < 8; bit += 1) {
      b = (b << 1) | bits[i * 8 + bit]!;
    }
    out[i] = b;
  }

  const pads = [0xec, 0x11];
  for (let i = byteLen; i < dataCodewords; i += 1) {
    out[i] = pads[(i - byteLen) % 2]!;
  }
  return out;
}

function buildCodewords(bytes: Uint8Array, spec: VersionSpec): Uint8Array {
  const data = encodeDataCodewords(bytes, spec.dataCodewords);
  const blockDataLen = spec.dataCodewords / spec.blocks;
  const dataBlocks: Uint8Array[] = [];
  const ecBlocks: Uint8Array[] = [];

  for (let b = 0; b < spec.blocks; b += 1) {
    const slice = data.subarray(b * blockDataLen, (b + 1) * blockDataLen);
    dataBlocks.push(slice);
    ecBlocks.push(computeRsEc(slice, spec.ecPerBlock));
  }

  const result = new Uint8Array(spec.totalCodewords);
  let idx = 0;
  for (let i = 0; i < blockDataLen; i += 1) {
    for (let b = 0; b < spec.blocks; b += 1) {
      result[idx++] = dataBlocks[b]![i]!;
    }
  }
  for (let i = 0; i < spec.ecPerBlock; i += 1) {
    for (let b = 0; b < spec.blocks; b += 1) {
      result[idx++] = ecBlocks[b]![i]!;
    }
  }
  return result;
}

function drawFinder(modules: Int8Array, isFunction: Uint8Array, size: number, r0: number, c0: number): void {
  for (let dr = -1; dr <= 7; dr += 1) {
    for (let dc = -1; dc <= 7; dc += 1) {
      const r = r0 + dr;
      const c = c0 + dc;
      if (r < 0 || r >= size || c < 0 || c >= size) continue;
      const idx = r * size + c;
      isFunction[idx] = 1;
      const inOuter = dr >= 0 && dr <= 6 && dc >= 0 && dc <= 6;
      const onBorder = dr === 0 || dr === 6 || dc === 0 || dc === 6;
      const inInner = dr >= 2 && dr <= 4 && dc >= 2 && dc <= 4;
      modules[idx] = inOuter && (onBorder || inInner) ? 1 : 0;
    }
  }
}

function drawAlignment(modules: Int8Array, isFunction: Uint8Array, size: number, cr: number, cc: number): void {
  for (let dr = -2; dr <= 2; dr += 1) {
    for (let dc = -2; dc <= 2; dc += 1) {
      const idx = (cr + dr) * size + (cc + dc);
      isFunction[idx] = 1;
      const onBorder = Math.abs(dr) === 2 || Math.abs(dc) === 2;
      modules[idx] = onBorder || (dr === 0 && dc === 0) ? 1 : 0;
    }
  }
}

function computeFormatBits(mask: number): number {
  // ECC level L = 0b01
  const data = (0b01 << 3) | mask;
  let rem = data << 10;
  const poly = 0x537;
  for (let i = 4; i >= 0; i -= 1) {
    if ((rem >>> (i + 10)) & 1) {
      rem ^= poly << i;
    }
  }
  return ((data << 10) | rem) ^ 0x5412;
}

function drawFormatBits(modules: Int8Array, isFunction: Uint8Array, size: number, mask: number): void {
  const bits = computeFormatBits(mask);

  // Bit 14 (MSB) -> Bit 0 (LSB)
  for (let i = 0; i <= 5; i += 1) {
    const val = (bits >>> (14 - i)) & 1;
    modules[8 * size + i] = val;
    isFunction[8 * size + i] = 1;
  }
  modules[8 * size + 7] = (bits >>> 8) & 1;
  isFunction[8 * size + 7] = 1;
  modules[8 * size + 8] = (bits >>> 7) & 1;
  isFunction[8 * size + 8] = 1;
  modules[7 * size + 8] = (bits >>> 6) & 1;
  isFunction[7 * size + 8] = 1;
  for (let i = 0; i <= 5; i += 1) {
    modules[(5 - i) * size + 8] = (bits >>> (5 - i)) & 1;
    isFunction[(5 - i) * size + 8] = 1;
  }

  for (let i = 0; i <= 6; i += 1) {
    const r = size - 1 - i;
    modules[r * size + 8] = (bits >>> (14 - i)) & 1;
    isFunction[r * size + 8] = 1;
  }
  for (let i = 0; i <= 7; i += 1) {
    const c = size - 8 + i;
    modules[8 * size + c] = (bits >>> (7 - i)) & 1;
    isFunction[8 * size + c] = 1;
  }
}

function maskCondition(mask: number, r: number, c: number): boolean {
  switch (mask) {
    case 0:
      return (r + c) % 2 === 0;
    case 1:
      return r % 2 === 0;
    case 2:
      return c % 3 === 0;
    case 3:
      return (r + c) % 3 === 0;
    case 4:
      return (Math.floor(r / 2) + Math.floor(c / 3)) % 2 === 0;
    case 5:
      return ((r * c) % 2) + ((r * c) % 3) === 0;
    case 6:
      return (((r * c) % 2) + ((r * c) % 3)) % 2 === 0;
    default:
      return (((r + c) % 2) + ((r * c) % 3)) % 2 === 0;
  }
}

function computePenalty(modules: Int8Array, size: number): number {
  let penalty = 0;

  // N1: runs of >= 5 same-color modules
  for (let r = 0; r < size; r += 1) {
    let runColor = -1;
    let runLen = 0;
    for (let c = 0; c < size; c += 1) {
      const val = modules[r * size + c]!;
      if (val === runColor) {
        runLen += 1;
      } else {
        if (runLen >= 5) penalty += 3 + (runLen - 5);
        runColor = val;
        runLen = 1;
      }
    }
    if (runLen >= 5) penalty += 3 + (runLen - 5);
  }
  for (let c = 0; c < size; c += 1) {
    let runColor = -1;
    let runLen = 0;
    for (let r = 0; r < size; r += 1) {
      const val = modules[r * size + c]!;
      if (val === runColor) {
        runLen += 1;
      } else {
        if (runLen >= 5) penalty += 3 + (runLen - 5);
        runColor = val;
        runLen = 1;
      }
    }
    if (runLen >= 5) penalty += 3 + (runLen - 5);
  }

  // N2: 2x2 blocks
  for (let r = 0; r < size - 1; r += 1) {
    for (let c = 0; c < size - 1; c += 1) {
      const v = modules[r * size + c]!;
      if (
        v === modules[r * size + c + 1] &&
        v === modules[(r + 1) * size + c] &&
        v === modules[(r + 1) * size + c + 1]
      ) {
        penalty += 3;
      }
    }
  }

  // N4: dark ratio deviation from 50%
  let dark = 0;
  for (let i = 0; i < modules.length; i += 1) {
    if (modules[i] === 1) dark += 1;
  }
  const pct = (dark * 100) / (size * size);
  const steps = Math.floor(Math.abs(pct - 50) / 5);
  penalty += steps * 10;

  return penalty;
}

export interface QrMatrix {
  size: number;
  modules: Int8Array;
}

/**
 * Generates a scannable QR code module matrix for a UTF-8 string.
 */
export function encodeQrMatrix(text: string): QrMatrix {
  const bytes = new TextEncoder().encode(text);
  const spec =
    VERSION_SPECS.find((s) => bytes.length <= s.dataCodewords - 2) ??
    VERSION_SPECS[VERSION_SPECS.length - 1]!;

  const clipped =
    bytes.length > spec.dataCodewords - 2 ? bytes.subarray(0, spec.dataCodewords - 2) : bytes;

  const size = spec.size;
  const baseModules = new Int8Array(size * size);
  const isFunction = new Uint8Array(size * size);

  drawFinder(baseModules, isFunction, size, 0, 0);
  drawFinder(baseModules, isFunction, size, 0, size - 7);
  drawFinder(baseModules, isFunction, size, size - 7, 0);

  for (let i = 8; i < size - 8; i += 1) {
    const bit = i % 2 === 0 ? 1 : 0;
    baseModules[6 * size + i] = bit;
    isFunction[6 * size + i] = 1;
    baseModules[i * size + 6] = bit;
    isFunction[i * size + 6] = 1;
  }

  for (const r of spec.alignCenters) {
    for (const c of spec.alignCenters) {
      if ((r === 6 && c === 6) || (r === 6 && c === size - 7) || (r === size - 7 && c === 6)) {
        continue;
      }
      drawAlignment(baseModules, isFunction, size, r, c);
    }
  }

  // Dark module
  baseModules[(4 * spec.version + 9) * size + 8] = 1;
  isFunction[(4 * spec.version + 9) * size + 8] = 1;

  // Reserve format info cells before placing data
  drawFormatBits(baseModules, isFunction, size, 0);

  const codewords = buildCodewords(clipped, spec);
  const totalDataBits = codewords.length * 8;
  let bitIdx = 0;

  for (let right = size - 1; right >= 1; right -= 2) {
    if (right === 6) right = 5;
    for (let vert = 0; vert < size; vert += 1) {
      for (let j = 0; j < 2; j += 1) {
        const c = right - j;
        const upward = ((right + 1) & 2) === 0;
        const r = upward ? size - 1 - vert : vert;
        const idx = r * size + c;
        if (isFunction[idx]) continue;
        let bit = 0;
        if (bitIdx < totalDataBits) {
          bit = (codewords[bitIdx >>> 3]! >>> (7 - (bitIdx & 7))) & 1;
          bitIdx += 1;
        }
        baseModules[idx] = bit;
      }
    }
  }

  let bestMask = 0;
  let bestPenalty = Number.POSITIVE_INFINITY;
  let bestModules = baseModules;

  for (let mask = 0; mask < 8; mask += 1) {
    const candidate = new Int8Array(baseModules);
    for (let r = 0; r < size; r += 1) {
      for (let c = 0; c < size; c += 1) {
        const idx = r * size + c;
        if (!isFunction[idx] && maskCondition(mask, r, c)) {
          candidate[idx] = candidate[idx]! ^ 1;
        }
      }
    }
    drawFormatBits(candidate, isFunction, size, mask);
    const penalty = computePenalty(candidate, size);
    if (penalty < bestPenalty) {
      bestPenalty = penalty;
      bestMask = mask;
      bestModules = candidate;
    }
  }

  void bestMask;
  return { size, modules: bestModules };
}

export interface QrSvgData {
  viewBox: string;
  size: number;
  pathD: string;
}

/**
 * Computes SVG viewBox and path geometry for a QR code without HTML string interpolation.
 */
export function buildQrSvgData(text: string, quietZone = 2): QrSvgData {
  const { size, modules } = encodeQrMatrix(text);
  const fullSize = size + quietZone * 2;
  const pathParts: string[] = [];

  for (let r = 0; r < size; r += 1) {
    for (let c = 0; c < size; c += 1) {
      if (modules[r * size + c] === 1) {
        pathParts.push(`M${c + quietZone},${r + quietZone}h1v1h-1z`);
      }
    }
  }

  return {
    viewBox: `0 0 ${fullSize} ${fullSize}`,
    size: fullSize,
    pathD: pathParts.join(''),
  };
}

/**
 * Generates a self-contained SVG string with quiet zone for a QR code.
 */
export function renderQrCodeSvg(
  text: string,
  options: { quietZone?: number; pixelSize?: number; fg?: string; bg?: string } = {},
): string {
  const quiet = options.quietZone ?? 2;
  const pixelSize = options.pixelSize ?? 120;
  const fg = options.fg ?? '#1E3A5F';
  const bg = options.bg ?? '#FFFFFF';
  const { viewBox, size, pathD } = buildQrSvgData(text, quiet);

  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${viewBox}" width="${pixelSize}" height="${pixelSize}" shape-rendering="crispEdges" role="img" aria-label="扫码在手机打开链接"><rect width="${size}" height="${size}" fill="${bg}"/><path d="${pathD}" fill="${fg}"/></svg>`;
}
