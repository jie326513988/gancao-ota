// Pure helper module for 甘草酸不酸的OTA Web Serial ESP32 Flasher (zero DOM dependencies).

export const ESP_CHIP_ID_MAP = Object.freeze({
  0: 'esp32',
  2: 'esp32s2',
  5: 'esp32c3',
  9: 'esp32s3',
  12: 'esp32c2',
  13: 'esp32c6',
  16: 'esp32h2',
  18: 'esp32p4',
});

export const FLASH_SIZE_MAP = Object.freeze({
  '256KB': 256 * 1024,
  '512KB': 512 * 1024,
  '1MB': 1024 * 1024,
  '2MB': 2 * 1024 * 1024,
  '2MB-c1': 2 * 1024 * 1024,
  '4MB': 4 * 1024 * 1024,
  '4MB-c1': 4 * 1024 * 1024,
  '8MB': 8 * 1024 * 1024,
  '16MB': 16 * 1024 * 1024,
  '32MB': 32 * 1024 * 1024,
  '64MB': 64 * 1024 * 1024,
  '128MB': 128 * 1024 * 1024,
});

const MD5_SHIFTS = new Uint8Array([
  7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22,
  5, 9, 14, 20, 5, 9, 14, 20, 5, 9, 14, 20, 5, 9, 14, 20,
  4, 11, 16, 23, 4, 11, 16, 23, 4, 11, 16, 23, 4, 11, 16, 23,
  6, 10, 15, 21, 6, 10, 15, 21, 6, 10, 15, 21, 6, 10, 15, 21,
]);

const MD5_K = (() => {
  const table = new Uint32Array(64);
  for (let i = 0; i < 64; i += 1) {
    table[i] = Math.floor(Math.abs(Math.sin(i + 1)) * 0x100000000) >>> 0;
  }
  return table;
})();

function toHexLe32(word) {
  let out = '';
  for (let i = 0; i < 4; i += 1) {
    out += ((word >>> (i * 8)) & 0xff).toString(16).padStart(2, '0');
  }
  return out;
}

/**
 * Pure-JS RFC 1321 MD5 over Uint8Array -> 32-char lowercase hex.
 * Used as `calculateMD5Hash` in esptool-js writeFlash for hardware SPI_FLASH_MD5 verification.
 */
export function md5Uint8Array(data) {
  const u8 = data instanceof Uint8Array ? data : new Uint8Array(data || 0);
  const msgLen = u8.length;
  const bitLen = msgLen * 8;
  const paddedLen = (((msgLen + 8) >>> 6) + 1) << 6;
  const buf = new Uint8Array(paddedLen);
  buf.set(u8, 0);
  buf[msgLen] = 0x80;

  const dv = new DataView(buf.buffer);
  dv.setUint32(paddedLen - 8, bitLen >>> 0, true);
  dv.setUint32(paddedLen - 4, Math.floor(bitLen / 0x100000000) >>> 0, true);

  let a0 = 0x67452301;
  let b0 = 0xefcdab89;
  let c0 = 0x98badcfe;
  let d0 = 0x10325476;
  const M = new Uint32Array(16);

  for (let off = 0; off < paddedLen; off += 64) {
    for (let j = 0; j < 16; j += 1) {
      M[j] = dv.getUint32(off + j * 4, true);
    }
    let A = a0;
    let B = b0;
    let C = c0;
    let D = d0;

    for (let i = 0; i < 64; i += 1) {
      let F = 0;
      let g = 0;
      if (i < 16) {
        F = (B & C) | ((~B) & D);
        g = i;
      } else if (i < 32) {
        F = (D & B) | ((~D) & C);
        g = (5 * i + 1) % 16;
      } else if (i < 48) {
        F = B ^ C ^ D;
        g = (3 * i + 5) % 16;
      } else {
        F = C ^ (B | (~D));
        g = (7 * i) % 16;
      }
      const sum = (A + F + MD5_K[i] + M[g]) >>> 0;
      const s = MD5_SHIFTS[i];
      const rotated = ((sum << s) | (sum >>> (32 - s))) >>> 0;
      A = D;
      D = C;
      C = B;
      B = (B + rotated) >>> 0;
    }

    a0 = (a0 + A) >>> 0;
    b0 = (b0 + B) >>> 0;
    c0 = (c0 + C) >>> 0;
    d0 = (d0 + D) >>> 0;
  }

  return toHexLe32(a0) + toHexLe32(b0) + toHexLe32(c0) + toHexLe32(d0);
}

function readCString(u8, start, end) {
  const limit = Math.min(u8.length, end);
  let stop = start;
  while (stop < limit && u8[stop] !== 0) {
    stop += 1;
  }
  return new TextDecoder('utf-8', { fatal: false }).decode(u8.subarray(start, stop)).trim();
}

function readUint16Le(u8, off) {
  return u8[off] | (u8[off + 1] << 8);
}

function readUint32Le(u8, off) {
  return (u8[off] | (u8[off + 1] << 8) | (u8[off + 2] << 16) | (u8[off + 3] << 24)) >>> 0;
}

function hasPartitionMagicAt(u8, off) {
  return off >= 0 && off + 2 <= u8.length && u8[off] === 0xaa && u8[off + 1] === 0x50;
}

function tryReadImageHeader(u8, baseOffset) {
  if (baseOffset + 24 > u8.length) return null;
  if (u8[baseOffset] !== 0xe9) return null;
  const chipId = readUint16Le(u8, baseOffset + 12);
  const chip = ESP_CHIP_ID_MAP[chipId] || '';
  return { chipId, chip };
}

function tryReadAppDesc(u8, baseOffset) {
  const hdr = tryReadImageHeader(u8, baseOffset);
  if (!hdr) return null;
  const appOff = baseOffset + 24 + 8;
  if (appOff + 256 > u8.length) return { ...hdr, hasAppDesc: false, version: '', project: '' };
  const magicWord = readUint32Le(u8, appOff);
  if (magicWord !== 0xabcd5432) {
    return { ...hdr, hasAppDesc: false, version: '', project: '' };
  }
  const version = readCString(u8, appOff + 16, appOff + 48);
  const project = readCString(u8, appOff + 48, appOff + 80);
  return { ...hdr, hasAppDesc: true, version, project };
}

function findFirstAppOffsetInPartitionTable(u8, ptOffset) {
  for (let i = 0; i < 64; i += 1) {
    const entry = ptOffset + i * 32;
    if (entry + 32 > u8.length) break;
    if (!hasPartitionMagicAt(u8, entry)) break;
    const pType = u8[entry + 2];
    const pOffset = readUint32Le(u8, entry + 4);
    if (pType === 0x00 && pOffset > ptOffset) {
      return pOffset;
    }
  }
  return 0x10000;
}

function containsLittleFsMarker(u8) {
  const limit = Math.min(u8.length, 4096);
  const needle = 'littlefs';
  for (let i = 0; i <= limit - needle.length; i += 1) {
    let match = true;
    for (let j = 0; j < needle.length; j += 1) {
      if (u8[i + j] !== needle.charCodeAt(j)) {
        match = false;
        break;
      }
    }
    if (match) return true;
  }
  return false;
}

/**
 * Inspect an ESP binary buffer and classify type + metadata + suggested flash offset.
 */
export function parseEspBinary(u8, filename = '') {
  const bytes = u8 instanceof Uint8Array ? u8 : new Uint8Array(u8 || 0);
  const lowerName = String(filename || '').toLowerCase();

  // 1. Standalone application image at offset 0 (0xE9 + esp_app_desc_t)
  const rootDesc = tryReadAppDesc(bytes, 0);
  if (rootDesc && rootDesc.hasAppDesc) {
    return {
      kind: 'app',
      label: '应用固件 (App)',
      chip: rootDesc.chip,
      project: rootDesc.project,
      version: rootDesc.version,
      suggestedOffset: 0x10000,
    };
  }

  // 2. Merged factory image (partition table magic 0xAA 0x50 at 0x8000, bootloader at 0x0 or 0x1000)
  if (hasPartitionMagicAt(bytes, 0x8000)) {
    const boot0 = tryReadImageHeader(bytes, 0);
    const boot1000 = tryReadImageHeader(bytes, 0x1000);
    const appOff = findFirstAppOffsetInPartitionTable(bytes, 0x8000);
    const mergedApp = tryReadAppDesc(bytes, appOff) || tryReadAppDesc(bytes, 0x10000);
    const chip = (mergedApp && mergedApp.chip) || (boot0 && boot0.chip) || (boot1000 && boot1000.chip) || '';
    return {
      kind: 'merged',
      label: '整包镜像 (Merged)',
      chip,
      project: (mergedApp && mergedApp.project) || '',
      version: (mergedApp && mergedApp.version) || '',
      suggestedOffset: 0x0,
    };
  }

  // 3. Standalone partition table (0xAA 0x50 at offset 0)
  if (hasPartitionMagicAt(bytes, 0)) {
    return {
      kind: 'partition',
      label: '分区表 (Partition)',
      chip: '',
      project: '',
      version: '',
      suggestedOffset: 0x8000,
    };
  }

  // 4. Standalone bootloader (0xE9 at offset 0 without esp_app_desc_t)
  if (rootDesc && !rootDesc.hasAppDesc) {
    return {
      kind: 'bootloader',
      label: '引导程序 (Bootloader)',
      chip: rootDesc.chip,
      project: '',
      version: '',
      suggestedOffset: rootDesc.chip === 'esp32' ? 0x1000 : 0x0,
    };
  }

  // 5. LittleFS / Storage image heuristic
  if (containsLittleFsMarker(bytes) || lowerName.includes('storage') || lowerName.includes('littlefs')) {
    const isS3Storage = lowerName.includes('mini_2812') || lowerName.includes('s3');
    return {
      kind: 'littlefs',
      label: '文件系统 (LittleFS)',
      chip: '',
      project: '',
      version: '',
      suggestedOffset: isS3Storage ? 0x610000 : 0x3b0000,
    };
  }

  // 6. Unknown raw binary
  const looksMergedName = lowerName.includes('full') || lowerName.includes('merged');
  return {
    kind: 'unknown',
    label: '自定义二进制',
    chip: '',
    project: '',
    version: '',
    suggestedOffset: looksMergedName ? 0x0 : 0x10000,
  };
}

export function normalizeChipName(name) {
  const s = String(name || '').trim().toLowerCase();
  if (!s) return '';
  const m = s.match(/esp32-?(s2|s3|c2|c3|c5|c6|c61|h2|p4)?/);
  if (!m) return s.replace(/[^a-z0-9]/g, '');
  return m[1] ? `esp32${m[1]}` : 'esp32';
}

export function isChipCompatible(binChip, connectedChip) {
  const b = normalizeChipName(binChip);
  const c = normalizeChipName(connectedChip);
  if (!b || !c) return true;
  return b === c;
}

export function classifySerialPort(portInfo) {
  const info = portInfo || {};
  const vid = Number(info.usbVendorId || 0);
  const pid = Number(info.usbProductId || 0);

  if (vid === 0x303a && (pid === 0x1001 || pid === 0x1002)) {
    return {
      isUsbJtag: true,
      bridgeLabel: 'ESP USB-Serial/JTAG',
      recommendedRomBaud: 921600,
      recommendedFlashBaud: 921600,
      skipBaudReopen: true,
    };
  }
  if (vid === 0x303a) {
    return {
      isUsbJtag: true,
      bridgeLabel: 'Espressif 原生 USB',
      recommendedRomBaud: 921600,
      recommendedFlashBaud: 921600,
      skipBaudReopen: true,
    };
  }
  if (vid === 0x1a86) {
    return {
      isUsbJtag: false,
      bridgeLabel: 'WCH CH340/CH343',
      recommendedRomBaud: 115200,
      recommendedFlashBaud: 921600,
      skipBaudReopen: false,
    };
  }
  if (vid === 0x10c4) {
    return {
      isUsbJtag: false,
      bridgeLabel: 'Silicon Labs CP210x',
      recommendedRomBaud: 115200,
      recommendedFlashBaud: 921600,
      skipBaudReopen: false,
    };
  }
  if (vid === 0x0403) {
    return {
      isUsbJtag: false,
      bridgeLabel: 'FTDI UART',
      recommendedRomBaud: 115200,
      recommendedFlashBaud: 921600,
      skipBaudReopen: false,
    };
  }
  return {
    isUsbJtag: false,
    bridgeLabel: vid ? `USB-UART (0x${vid.toString(16).toUpperCase()})` : '标准串口',
    recommendedRomBaud: 115200,
    recommendedFlashBaud: 460800,
    skipBaudReopen: false,
  };
}

export function buildRetryBaudLadder(mode, isUsbJtag) {
  if (isUsbJtag) {
    if (mode && mode !== 'auto') {
      const fixed = Number(mode);
      if (Number.isFinite(fixed) && fixed > 0) return [fixed];
    }
    return [921600];
  }
  if (!mode || mode === 'auto') {
    return [921600, 460800, 115200];
  }
  const fixed = Number(mode);
  if (Number.isFinite(fixed) && fixed > 0) {
    return [fixed];
  }
  return [460800, 115200];
}

export function makeBlankOtaData() {
  const buf = new Uint8Array(8192);
  buf.fill(0xff);
  return buf;
}

export function parseHexOffset(text) {
  const raw = String(text ?? '').trim();
  if (!raw) return NaN;
  if (/^0x[0-9a-f]+$/i.test(raw)) {
    return Number.parseInt(raw, 16);
  }
  if (/^[0-9]+$/.test(raw)) {
    return Number.parseInt(raw, 10);
  }
  return NaN;
}

export function formatHexOffset(n) {
  const v = Number(n);
  if (!Number.isFinite(v) || v < 0) return '0x0';
  return '0x' + v.toString(16).toUpperCase();
}

export function flashSizeToBytes(flashSizeLabel) {
  return FLASH_SIZE_MAP[String(flashSizeLabel || '').trim()] || 0;
}

/**
 * Validate flash segments for empty list, bad offsets, alignment, overlaps, and flash capacity.
 */
export function validateFlashPlan(entries, flashSizeBytes = 0) {
  const errors = [];
  const warnings = [];
  if (!Array.isArray(entries) || entries.length === 0) {
    errors.push('未添加任何待烧录固件分段');
    return { ok: false, errors, warnings, totalBytes: 0, sorted: [] };
  }

  const normalized = [];
  let totalBytes = 0;

  for (let i = 0; i < entries.length; i += 1) {
    const item = entries[i] || {};
    const label = item.name || `分段 #${i + 1}`;
    if (!(item.data instanceof Uint8Array) || item.data.length === 0) {
      errors.push(`${label} 数据为空`);
      continue;
    }
    const address = typeof item.address === 'number' ? item.address : parseHexOffset(item.address);
    if (!Number.isInteger(address) || address < 0) {
      errors.push(`${label} 烧录地址无效`);
      continue;
    }
    if (address % 4096 !== 0) {
      errors.push(`${label} 地址 ${formatHexOffset(address)} 未按 4KB (0x1000) 对齐`);
      continue;
    }
    const end = address + item.data.length;
    if (flashSizeBytes > 0 && end > flashSizeBytes) {
      errors.push(
        `${label} 超出芯片 Flash 容量（结束 ${formatHexOffset(end)} > 容量 ${formatHexOffset(flashSizeBytes)}）`
      );
      continue;
    }
    totalBytes += item.data.length;
    normalized.push({ ...item, address, end });
  }

  const sorted = normalized.slice().sort((a, b) => a.address - b.address);
  for (let i = 1; i < sorted.length; i += 1) {
    const prev = sorted[i - 1];
    const curr = sorted[i];
    if (curr.address < prev.end) {
      errors.push(
        `分区地址重叠：${prev.name || formatHexOffset(prev.address)} (${formatHexOffset(prev.address)}~${formatHexOffset(prev.end)}) 与 ${curr.name || formatHexOffset(curr.address)} (${formatHexOffset(curr.address)}~${formatHexOffset(curr.end)})`
      );
    }
  }

  return {
    ok: errors.length === 0,
    errors,
    warnings,
    totalBytes,
    sorted,
  };
}

export function fmtBytes(n) {
  const v = Number(n || 0);
  if (!Number.isFinite(v) || v <= 0) return '0 B';
  if (v < 1024) return `${v} B`;
  if (v < 1048576) return `${(v / 1024).toFixed(1)} KB`;
  return `${(v / 1048576).toFixed(2)} MB`;
}

export function fmtSpeed(bps) {
  const v = Number(bps || 0);
  if (!Number.isFinite(v) || v <= 0) return '--';
  if (v < 1024) return `${Math.round(v)} B/s`;
  return `${(v / 1024).toFixed(1)} KB/s`;
}

export function fmtEta(sec) {
  const s = Number(sec);
  if (!Number.isFinite(s) || s < 0) return '--';
  if (s < 1) return '<1 秒';
  if (s < 60) return `${Math.ceil(s)} 秒`;
  const m = Math.floor(s / 60);
  const rem = Math.ceil(s % 60);
  return `${m}分${rem}秒`;
}
