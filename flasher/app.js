import { ESPLoader, Transport } from './vendor/esptool-js.bundle.js';
import {
  buildRetryBaudLadder,
  classifySerialPort,
  flashSizeToBytes,
  fmtBytes,
  fmtEta,
  fmtSpeed,
  formatHexOffset,
  isChipCompatible,
  makeBlankOtaData,
  md5Uint8Array,
  parseEspBinary,
  parseHexOffset,
  validateFlashPlan,
} from './flasher_core.js';

const $ = (id) => document.getElementById(id);

const els = {
  envBadge: $('envBadge'),
  connBadge: $('connBadge'),
  browserWarn: $('browserWarn'),
  connectBtn: $('connectBtn'),
  disconnectBtn: $('disconnectBtn'),
  resetDevBtn: $('resetDevBtn'),
  eraseAllBtn: $('eraseAllBtn'),
  baudMode: $('baudMode'),
  resetMode: $('resetMode'),
  statChip: $('statChip'),
  statFlash: $('statFlash'),
  statMac: $('statMac'),
  statBridge: $('statBridge'),
  tabOnlineBtn: $('tabOnlineBtn'),
  tabLocalBtn: $('tabLocalBtn'),
  onlinePane: $('onlinePane'),
  localPane: $('localPane'),
  projSelect: $('projSelect'),
  verSelect: $('verSelect'),
  onlineMode: $('onlineMode'),
  onPreview: $('onPreview'),
  onCover: $('onCover'),
  onTitle: $('onTitle'),
  onDesc: $('onDesc'),
  onHwLink: $('onHwLink'),
  onChip: $('onChip'),
  onSize: $('onSize'),
  onSha: $('onSha'),
  onOffset: $('onOffset'),
  onModeHint: $('onModeHint'),
  onNotes: $('onNotes'),
  chkResetOtaData: $('chkResetOtaData'),
  dropZone: $('dropZone'),
  fileInput: $('fileInput'),
  partList: $('partList'),
  clearFilesBtn: $('clearFilesBtn'),
  chkCompress: $('chkCompress'),
  chkAutoReset: $('chkAutoReset'),
  chkEraseAll: $('chkEraseAll'),
  chkAllowMismatch: $('chkAllowMismatch'),
  flashBtn: $('flashBtn'),
  flashStatusText: $('flashStatusText'),
  progFill: $('progFill'),
  progStage: $('progStage'),
  progBytes: $('progBytes'),
  progSpeed: $('progSpeed'),
  progEta: $('progEta'),
  flashBanner: $('flashBanner'),
  tabLogBtn: $('tabLogBtn'),
  tabMonBtn: $('tabMonBtn'),
  logPane: $('logPane'),
  monPane: $('monPane'),
  copyLogBtn: $('copyLogBtn'),
  clearLogBtn: $('clearLogBtn'),
  flashLog: $('flashLog'),
  monBaud: $('monBaud'),
  monToggleBtn: $('monToggleBtn'),
  monResetBtn: $('monResetBtn'),
  monAutoScroll: $('monAutoScroll'),
  monClearBtn: $('monClearBtn'),
  monOutput: $('monOutput'),
};

const state = {
  activeSourceTab: 'online',
  projects: [],
  manifests: new Map(),
  downloadCache: new Map(),
  localFiles: [],
  port: null,
  transport: null,
  loader: null,
  portClass: null,
  chip: '',
  flashSize: '',
  mac: '',
  baudrate: 0,
  busy: false,
  monRunning: false,
  monReader: null,
  monAbort: false,
  logBuf: '[ready] 甘草 ESP32 网页高速烧录器已就绪（内核 esptool-js@0.7.1）。\n',
  terminalLine: '',
};

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function ts() {
  return new Date().toTimeString().slice(0, 8);
}

function appendLog(line) {
  const text = `[${ts()}] ${line}\n`;
  state.logBuf += text;
  if (state.logBuf.length > 180000) {
    state.logBuf = state.logBuf.slice(-140000);
  }
  els.flashLog.textContent = state.logBuf;
  els.flashLog.scrollTop = els.flashLog.scrollHeight;
}

function setBanner(text, level = 'ok') {
  if (!text) {
    els.flashBanner.hidden = true;
    return;
  }
  els.flashBanner.hidden = false;
  els.flashBanner.textContent = text;
  els.flashBanner.className = level === 'err' ? 'msg err' : level === 'warn' ? 'msg warn' : 'msg';
}

function setProgress(pct, stage, bytesLabel = '', speedLabel = '速率：--', etaLabel = '剩余：--') {
  const clamped = Math.max(0, Math.min(100, pct));
  els.progFill.style.width = `${clamped.toFixed(1)}%`;
  els.progStage.textContent = stage;
  if (bytesLabel) els.progBytes.textContent = bytesLabel;
  els.progSpeed.textContent = speedLabel;
  els.progEta.textContent = etaLabel;
}

const loaderTerminal = {
  clean() {
    state.terminalLine = '';
  },
  writeLine(data) {
    const line = (state.terminalLine + String(data || '')).trim();
    state.terminalLine = '';
    if (line) appendLog(line);
  },
  write(data) {
    const chunk = String(data || '');
    const parts = (state.terminalLine + chunk).split(/\r?\n/);
    state.terminalLine = parts.pop() || '';
    for (const p of parts) {
      if (p.trim()) appendLog(p.trim());
    }
  },
};

function updateUiLocks() {
  const webSerialOk = 'serial' in navigator && window.isSecureContext;
  const connected = Boolean(state.loader);
  const locked = state.busy;

  els.connectBtn.disabled = !webSerialOk || locked || state.monRunning;
  els.disconnectBtn.disabled = locked || !connected;
  els.resetDevBtn.disabled = locked || !connected;
  els.eraseAllBtn.disabled = locked || !connected;
  els.flashBtn.disabled = !webSerialOk || locked || state.monRunning;
  els.baudMode.disabled = locked;
  els.resetMode.disabled = locked;
  els.monToggleBtn.disabled = !webSerialOk || locked || connected;
  els.monResetBtn.disabled = !state.monRunning;

  if (!connected) {
    els.connBadge.className = 'tag';
    els.connBadge.textContent = state.monRunning ? '串口监视中' : '未连接设备';
    els.statChip.textContent = '--';
    els.statFlash.textContent = '--';
    els.statMac.textContent = '--';
    els.statBridge.textContent = state.portClass
      ? `${state.portClass.bridgeLabel}（未连接）`
      : '未连接';
  } else {
    els.connBadge.className = 'tag ok';
    els.connBadge.textContent = `已连接 ${state.chip || 'ESP32'}`;
    els.statChip.textContent = state.chip || '--';
    els.statFlash.textContent = state.flashSize || '未识别';
    els.statMac.textContent = state.mac || '--';
    const chan = state.portClass ? state.portClass.bridgeLabel : '串口';
    els.statBridge.textContent = `${chan} · ${state.baudrate} bps`;
  }
}

async function disconnectLoader(quiet = false) {
  const tr = state.transport;
  const port = state.port;
  state.loader = null;
  state.transport = null;
  state.chip = '';
  state.flashSize = '';
  state.mac = '';
  state.baudrate = 0;
  try {
    if (tr) await tr.disconnect();
  } catch (_) {
    // Ignore close errors if port already dropped.
  }
  try {
    if (port && port.readable) await port.close();
  } catch (_) {
    // Ignore if already closed.
  }
  if (!quiet) appendLog('[serial] 已断开烧录器串口连接。');
  updateUiLocks();
}

async function ensurePortSelected() {
  if (state.port) return state.port;
  const port = await navigator.serial.requestPort();
  state.port = port;
  state.portClass = classifySerialPort(port.getInfo ? port.getInfo() : {});
  appendLog(`[serial] 已选择串口：${state.portClass.bridgeLabel}`);
  return port;
}

async function connectLoaderAtBaud(port, baudrate, romBaudrate, resetMode) {
  await disconnectLoader(true);
  const transport = new Transport(port, false);
  transport.setDeviceLostCallback(() => {
    appendLog('[warn] USB/串口设备已物理断开。');
    state.loader = null;
    state.transport = null;
    updateUiLocks();
  });

  const loader = new ESPLoader({
    transport,
    baudrate,
    romBaudrate,
    serialOptions: { bufferSize: 65536 },
    terminal: loaderTerminal,
  });

  try {
    const chip = await loader.main(resetMode);
    let flashSize = '';
    try {
      flashSize = (await loader.detectFlashSize()) || '';
    } catch (_) {
      flashSize = '';
    }
    let mac = '';
    try {
      if (!loader.secureDownloadMode && loader.chip && loader.chip.readMac) {
        mac = await loader.chip.readMac(loader);
      }
    } catch (_) {
      mac = '';
    }

    state.transport = transport;
    state.loader = loader;
    state.chip = chip || (loader.chip && loader.chip.CHIP_NAME) || 'ESP32';
    state.flashSize = flashSize;
    state.mac = mac;
    state.baudrate = loader.baudrate || baudrate;
    updateUiLocks();
    return loader;
  } catch (err) {
    try {
      await transport.disconnect();
    } catch (_) {
      // Ignore cleanup error.
    }
    throw err;
  }
}

async function connectWithStrategy(forcePickPort = false) {
  if (state.monRunning) await stopMonitor();
  if (forcePickPort || !state.port) {
    await disconnectLoader(true);
    state.port = await navigator.serial.requestPort();
  }
  const info = state.port.getInfo ? state.port.getInfo() : {};
  state.portClass = classifySerialPort(info);
  const ladder = buildRetryBaudLadder(els.baudMode.value, state.portClass.isUsbJtag);
  const targetBaud = ladder[0];
  const romBaud = state.portClass.skipBaudReopen ? targetBaud : 115200;
  const rMode = els.resetMode.value || 'default_reset';

  appendLog(`[connect] 通道=${state.portClass.bridgeLabel}, 目标速率=${targetBaud}, romBaud=${romBaud}, reset=${rMode}`);
  setProgress(0, `正在握手 ${state.portClass.bridgeLabel}…`);
  await connectLoaderAtBaud(state.port, targetBaud, romBaud, rMode);
  setProgress(0, `已连接 ${state.chip}（${state.flashSize || 'Flash未知'}）`);
  return ladder;
}

function isWebSerialProject(p) {
  if (!p) return false;
  if (Array.isArray(p.capabilities)) {
    return p.capabilities.includes('web_serial');
  }
  const plat = String(p.platform || '').toLowerCase();
  if (plat && plat !== 'esp32') return false;
  return String(p.chip || 'esp32').toLowerCase().startsWith('esp32');
}

async function fetchProjectsAndManifest() {
  let allProjects = [];
  try {
    const res = await fetch('../projects.json', { cache: 'no-store' });
    if (!res.ok) throw new Error('HTTP ' + res.status);
    const data = await res.json();
    allProjects = Array.isArray(data.projects) ? data.projects : [];
    state.projects = allProjects.filter(isWebSerialProject);
  } catch (err) {
    appendLog(`[warn] 读取 ../projects.json 失败：${err.message || err}`);
    els.projSelect.innerHTML = '<option value="">无法读取项目列表（请使用本地 .bin）</option>';
    return;
  }

  els.projSelect.innerHTML = '';
  for (const p of state.projects) {
    const opt = document.createElement('option');
    opt.value = p.slug;
    opt.textContent = `${p.title || p.project || p.slug} (${(p.chip || 'esp32').toUpperCase()} · v${p.version})`;
    els.projSelect.appendChild(opt);
  }

  const params = new URLSearchParams(location.search);
  const reqProj = params.get('project');
  const reqVer = params.get('version');
  if (reqProj && state.projects.some((p) => p.slug === reqProj)) {
    els.projSelect.value = reqProj;
  } else if (reqProj) {
    const nonEsp = allProjects.find((p) => p.slug === reqProj);
    if (nonEsp) {
      const targetUrl = nonEsp.console_url || nonEsp.page_url || `../${encodeURIComponent(nonEsp.slug)}/`;
      setBanner(`项目「${nonEsp.title || reqProj}」(${(nonEsp.chip || '').toUpperCase()}) 不支持 ESP32 USB 串口烧录，请前往其蓝牙 OTA 控制台或项目页：${targetUrl}`, 'warn');
      appendLog(`[info] 已跳过非 ESP32 项目 ${reqProj}，请使用 ${targetUrl}`);
    }
  }
  await onProjectChange(reqVer || '');
}

function getSelectedOnlineItem() {
  const slug = els.projSelect.value;
  const m = state.manifests.get(slug);
  if (!m) return null;
  const ver = els.verSelect.value;
  const history = Array.isArray(m.history) ? m.history : [];
  const projMeta = state.projects.find((p) => p.slug === slug);
  const item = history.find((h) => h.version === ver) || m;
  const sameAsTop = item.version === m.version;
  return {
    slug,
    project: m.project || slug,
    title: (projMeta && projMeta.title) || m.title || m.project || slug,
    description: m.description || (projMeta && projMeta.description) || '',
    hardwareUrl: m.hardware_url || (projMeta && projMeta.hardware_url) || '',
    hardwareSummary: m.hardware_summary || (projMeta && projMeta.hardware_summary) || '',
    image: m.image || (projMeta && projMeta.image) || `../${encodeURIComponent(slug)}/cover.jpg`,
    chip: m.chip || '',
    version: item.version || m.version,
    url: item.url || m.url,
    size: item.size || m.size || 0,
    sha256: item.sha256 || m.sha256 || '',
    fullUrl: item.full_url || (sameAsTop ? m.full_url : '') || '',
    fullSize: item.full_size || (sameAsTop ? m.full_size : 0) || 0,
    fullSha256: item.full_sha256 || (sameAsTop ? m.full_sha256 : '') || '',
    notes: item.notes || m.notes || '',
  };
}

function getSelectedOnlinePayload(item) {
  if (!item) return null;
  const wantFull = Boolean(item.fullUrl) && els.onlineMode.value === 'full';
  if (wantFull) {
    return {
      isFull: true,
      project: item.project,
      version: item.version,
      url: item.fullUrl,
      size: item.fullSize || 0,
      sha256: item.fullSha256 || '',
      address: 0x0,
      filename: `${item.project}-${item.version}-full.bin`,
    };
  }
  return {
    isFull: false,
    project: item.project,
    version: item.version,
    url: item.url,
    size: item.size || 0,
    sha256: item.sha256 || '',
    address: 0x10000,
    filename: `${item.project}-${item.version}.bin`,
  };
}

function applyDefaultOnlineMode(preferApp = false) {
  const item = getSelectedOnlineItem();
  const hasFull = Boolean(item && item.fullUrl);
  els.onlineMode.value = hasFull && !preferApp ? 'full' : 'app';
}

function updateOnlineCover(item) {
  if (!els.onPreview || !els.onCover) return;
  if (!item || !item.image) {
    els.onPreview.hidden = true;
    return;
  }
  const targetSrc = item.image;
  if (els.onCover.dataset.src !== targetSrc) {
    els.onPreview.hidden = true;
    els.onCover.dataset.src = targetSrc;
    els.onCover.onload = () => {
      if (els.onCover.dataset.src === targetSrc) {
        els.onPreview.hidden = false;
      }
    };
    els.onCover.onerror = () => {
      if (els.onCover.dataset.src === targetSrc) {
        els.onPreview.hidden = true;
      }
    };
    els.onCover.src = targetSrc;
  }
  els.onCover.alt = `${item.title || item.project} 实物图`;
  if (els.onTitle) els.onTitle.textContent = item.title || item.project;
  if (els.onDesc) els.onDesc.textContent = item.hardwareSummary || item.description || `${(item.chip || 'esp32').toUpperCase()} (${item.slug})`;
  if (els.onHwLink) {
    if (item.hardwareUrl) {
      els.onHwLink.href = item.hardwareUrl;
      els.onHwLink.hidden = false;
    } else {
      els.onHwLink.hidden = true;
    }
  }
}

function renderSelectedOnlineInfo() {
  const item = getSelectedOnlineItem();
  const fullOpt = els.onlineMode.querySelector('option[value="full"]');
  if (!item) {
    if (fullOpt) {
      fullOpt.disabled = true;
      fullOpt.textContent = '完整出厂包 0x0（当前版本未提供）';
    }
    updateOnlineCover(null);
    els.onlineMode.value = 'app';
    els.onChip.textContent = '--';
    els.onSize.textContent = '--';
    els.onSha.textContent = '--';
    els.onOffset.textContent = '0x10000 (app0)';
    els.onModeHint.textContent = '请选择项目与版本。';
    els.chkResetOtaData.disabled = false;
    els.onNotes.hidden = true;
    return;
  }

  const hasFull = Boolean(item.fullUrl);
  if (fullOpt) {
    fullOpt.disabled = !hasFull;
    fullOpt.textContent = hasFull
      ? '完整出厂包 (0x0 · 支持全新空白板)'
      : '完整出厂包 0x0（该版本未推送，请切本地 .bin）';
  }
  if (!hasFull && els.onlineMode.value === 'full') {
    els.onlineMode.value = 'app';
  }

  const payload = getSelectedOnlinePayload(item);
  updateOnlineCover(item);
  els.onChip.textContent = `${(item.chip || 'esp32').toUpperCase()} · ${item.project}`;
  els.onSize.textContent = fmtBytes(payload.size);
  els.onSha.textContent = payload.sha256 ? `${payload.sha256.slice(0, 14)}…` : '--';
  els.onOffset.textContent = payload.isFull ? '0x0 (完整出厂包)' : '0x10000 (app0)';
  els.chkResetOtaData.disabled = payload.isFull;
  if (payload.isFull) {
    els.onModeHint.textContent = '完整出厂包（0x0）：含 Bootloader + 分区表 + otadata + App，可直接刷入全新空白芯片（会重置 otadata；如需保留旧配网请选「仅更新应用」）。';
  } else if (hasFull) {
    els.onModeHint.textContent = '仅更新应用（0x10000）：适合已刷过固件的设备快速升级/回退，保留 NVS 配网与 LittleFS 文件系统。';
  } else {
    els.onModeHint.textContent = '该历史版本仅包含纯应用固件（0x10000）；全新空白芯片请选择带完整包的版本，或切换到「本地 .bin 烧录」刷入 *_full.bin（0x0）。';
  }

  if (item.notes) {
    els.onNotes.hidden = false;
    els.onNotes.textContent = `更新说明 (v${item.version})：${item.notes}`;
  } else {
    els.onNotes.hidden = true;
  }
}

function fmtLocalDateTime(iso) {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso.slice(0, 10);
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

async function onProjectChange(preferredVer = '') {
  const slug = els.projSelect.value;
  if (!slug) return;
  let manifest = state.manifests.get(slug);
  if (!manifest) {
    try {
      const res = await fetch(`../${encodeURIComponent(slug)}/manifest.json`, { cache: 'no-store' });
      if (!res.ok) throw new Error('HTTP ' + res.status);
      manifest = await res.json();
      state.manifests.set(slug, manifest);
    } catch (err) {
      appendLog(`[error] 读取 ${slug}/manifest.json 失败：${err.message || err}`);
      els.verSelect.innerHTML = '<option value="">读取失败</option>';
      return;
    }
  }

  const list = Array.isArray(manifest.history) && manifest.history.length > 0
    ? manifest.history
    : [manifest];

  els.verSelect.innerHTML = '';
  list.forEach((it, idx) => {
    const opt = document.createElement('option');
    opt.value = it.version;
    const tag = idx === 0 ? ' [最新]' : '';
    const localDt = fmtLocalDateTime(it.published_at);
    const dt = localDt ? ` · ${localDt}` : '';
    opt.textContent = `v${it.version}${tag}${dt} (${fmtBytes(it.size || 0)})`;
    els.verSelect.appendChild(opt);
  });
  if (preferredVer && list.some((it) => it.version === preferredVer)) {
    els.verSelect.value = preferredVer;
  }
  const preferApp = new URLSearchParams(location.search).get('mode') === 'app';
  applyDefaultOnlineMode(preferApp);
  renderSelectedOnlineInfo();
}

async function fetchVerifiedOnlineBinary(payload) {
  if (!payload || !payload.url) throw new Error('未选择有效在线固件');
  const fileLabel = payload.filename || `${payload.project}-${payload.version}.bin`;
  const cacheKey = `${payload.url}#${payload.sha256 || payload.version}`;
  if (state.downloadCache.has(cacheKey)) {
    appendLog(`[cache] 命中本地缓存 ${fileLabel}`);
    return state.downloadCache.get(cacheKey);
  }

  const resolvedUrl = new URL(payload.url, location.href).href;
  appendLog(`[fetch] 正在下载 ${resolvedUrl}`);
  setProgress(0, `正在下载 ${fileLabel}…`, `0 B / ${fmtBytes(payload.size)}`);

  const res = await fetch(resolvedUrl, { cache: 'no-store' });
  if (!res.ok) throw new Error(`下载固件失败 HTTP ${res.status}`);

  const total = Number(res.headers.get('content-length')) || Number(payload.size) || 0;
  let u8;
  if (res.body && res.body.getReader) {
    const reader = res.body.getReader();
    const chunks = [];
    let received = 0;
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      chunks.push(value);
      received += value.byteLength;
      const pct = total > 0 ? (received / total) * 100 : 50;
      setProgress(pct, '正在下载在线固件…', `${fmtBytes(received)} / ${fmtBytes(total || received)}`);
    }
    u8 = new Uint8Array(received);
    let offset = 0;
    for (const c of chunks) {
      u8.set(c, offset);
      offset += c.byteLength;
    }
  } else {
    u8 = new Uint8Array(await res.arrayBuffer());
  }

  if (payload.size && u8.byteLength !== Number(payload.size)) {
    throw new Error(`文件长度不匹配 (${u8.byteLength} != ${payload.size})`);
  }
  if (payload.sha256 && window.crypto && window.crypto.subtle) {
    setProgress(100, '正在校验 SHA-256 摘要…');
    const digest = await window.crypto.subtle.digest('SHA-256', u8);
    const hex = Array.from(new Uint8Array(digest)).map((b) => b.toString(16).padStart(2, '0')).join('');
    if (hex !== payload.sha256.toLowerCase()) {
      throw new Error(`SHA-256 校验失败 (${hex.slice(0, 12)} != ${payload.sha256.slice(0, 12)})`);
    }
    appendLog(`[ok] SHA-256 校验通过 (${hex.slice(0, 16)}…)`);
  }

  state.downloadCache.set(cacheKey, u8);
  return u8;
}

function renderLocalFiles() {
  els.partList.innerHTML = '';
  if (state.localFiles.length === 0) {
    const empty = document.createElement('div');
    empty.className = 'hint';
    empty.textContent = '暂未添加本地文件。';
    els.partList.appendChild(empty);
    return;
  }

  state.localFiles.forEach((f, idx) => {
    const row = document.createElement('div');
    row.className = 'part-row';

    const meta = document.createElement('div');
    meta.className = 'part-meta';
    const title = document.createElement('strong');
    title.textContent = `${f.name} (${fmtBytes(f.data.byteLength)})`;
    const sub = document.createElement('span');
    sub.className = 'hint';
    const p = f.parsed;
    const chipStr = p.chip ? p.chip.toUpperCase() : '通用';
    const projStr = p.project ? ` · ${p.project}${p.version ? ' v' + p.version : ''}` : '';
    sub.textContent = `${p.label} · ${chipStr}${projStr}`;
    meta.append(title, sub);

    const addrInput = document.createElement('input');
    addrInput.type = 'text';
    addrInput.className = 'offset';
    addrInput.value = f.offsetText;
    addrInput.title = '烧录十六进制地址（如 0x0 或 0x10000）';
    addrInput.addEventListener('input', () => {
      f.offsetText = addrInput.value.trim();
    });

    const delBtn = document.createElement('button');
    delBtn.type = 'button';
    delBtn.className = 'secondary mini';
    delBtn.textContent = '移除';
    delBtn.addEventListener('click', () => {
      state.localFiles.splice(idx, 1);
      renderLocalFiles();
    });

    row.append(meta, addrInput, delBtn);
    els.partList.appendChild(row);
  });
}

async function addLocalFiles(fileList) {
  for (const file of fileList) {
    const u8 = new Uint8Array(await file.arrayBuffer());
    const parsed = parseEspBinary(u8, file.name);
    state.localFiles.push({
      name: file.name,
      data: u8,
      parsed,
      offsetText: formatHexOffset(parsed.suggestedOffset),
    });
    appendLog(`[local] 添加 ${file.name} (${fmtBytes(u8.byteLength)}) -> ${parsed.label} @ ${formatHexOffset(parsed.suggestedOffset)}`);
  }
  renderLocalFiles();
}

function buildErrorHint(err) {
  const msg = String((err && err.message) || err || '');
  if (/No port selected/i.test(msg) || /NotFoundError/i.test(msg)) {
    return '未选择串口设备。';
  }
  if (/Failed to execute 'open'|already open|Access denied/i.test(msg)) {
    return '串口被其它程序占用，请关闭 Arduino / IDF Monitor / 串口助手后重试。';
  }
  if (/Failed to connect|Timed out waiting for packet header/i.test(msg)) {
    return '握手超时：请按住 BOOT → 点按 RST → 松开 BOOT，再切为 no_reset 重试。';
  }
  return msg;
}

function shouldRetryLowerBaud(err) {
  const msg = String((err && err.message) || err || '');
  if (err && err.fatalNoRetry) return false;
  if (/CHIP_MISMATCH|INVALID_PLAN|NotFoundError|USER_ABORT/i.test(msg)) return false;
  return true;
}

async function runFlash() {
  if (state.busy) return;
  if (state.monRunning) await stopMonitor();

  state.busy = true;
  setBanner('');
  updateUiLocks();

  let wakeLock = null;
  const beforeUnload = (e) => {
    e.preventDefault();
    e.returnValue = '';
  };
  window.addEventListener('beforeunload', beforeUnload);

  try {
    if (navigator.wakeLock && navigator.wakeLock.request) {
      try {
        wakeLock = await navigator.wakeLock.request('screen');
      } catch (_) {
        wakeLock = null;
      }
    }

    let entries = [];
    let expectedChip = '';

    if (state.activeSourceTab === 'online') {
      const item = getSelectedOnlineItem();
      const payload = getSelectedOnlinePayload(item);
      if (!item || !payload) throw Object.assign(new Error('请先在项目下拉框选择有效固件'), { fatalNoRetry: true });
      const binData = await fetchVerifiedOnlineBinary(payload);
      const parsed = parseEspBinary(binData, payload.filename);
      expectedChip = item.chip || parsed.chip || '';
      entries.push({
        name: payload.filename,
        data: binData,
        address: payload.address,
      });
      if (!payload.isFull && els.chkResetOtaData.checked) {
        entries.push({
          name: 'otadata-reset.bin',
          data: makeBlankOtaData(),
          address: 0xe000,
        });
      }
    } else {
      if (state.localFiles.length === 0) {
        throw Object.assign(new Error('请先添加至少一个本地 .bin 固件文件'), { fatalNoRetry: true });
      }
      for (const f of state.localFiles) {
        const addr = parseHexOffset(f.offsetText);
        entries.push({ name: f.name, data: f.data, address: addr });
        if (!expectedChip && f.parsed && f.parsed.chip) {
          expectedChip = f.parsed.chip;
        }
      }
    }

    // Acquire port during/right after user action if not yet chosen.
    await ensurePortSelected();

    const rMode = els.resetMode.value || 'default_reset';
    if (!state.loader) {
      await connectWithStrategy(false);
    }

    if (!els.chkAllowMismatch.checked && expectedChip && !isChipCompatible(expectedChip, state.chip)) {
      throw Object.assign(
        new Error(`芯片型号不匹配：固件为 ${expectedChip.toUpperCase()}，当前设备为 ${state.chip}`),
        { fatalNoRetry: true }
      );
    }

    const flashCapBytes = flashSizeToBytes(state.flashSize);
    const plan = validateFlashPlan(entries, flashCapBytes);
    if (!plan.ok) {
      throw Object.assign(new Error(plan.errors.join('；')), { fatalNoRetry: true });
    }

    const fileArray = plan.sorted.map((s) => ({ data: s.data, address: s.address }));
    const totalBytes = plan.totalBytes;
    const compress = Boolean(els.chkCompress.checked);
    const eraseAll = Boolean(els.chkEraseAll.checked);
    const autoReset = Boolean(els.chkAutoReset.checked);

    const portClass = state.portClass || classifySerialPort(state.port.getInfo ? state.port.getInfo() : {});
    const ladder = buildRetryBaudLadder(els.baudMode.value, portClass.isUsbJtag);
    if (state.baudrate && !ladder.includes(state.baudrate)) {
      ladder[0] = state.baudrate;
    }

    let success = false;
    let lastErr = null;

    for (let attempt = 0; attempt < ladder.length; attempt += 1) {
      const targetBaud = ladder[attempt];
      const romBaud = portClass.skipBaudReopen ? targetBaud : 115200;

      try {
        if (!state.loader || state.baudrate !== targetBaud) {
          appendLog(`[flash] 尝试第 ${attempt + 1}/${ladder.length} 轮烧录（波特率 ${targetBaud} bps）…`);
          await connectLoaderAtBaud(state.port, targetBaud, romBaud, rMode);
        }

        const segStarts = [];
        let acc = 0;
        for (const s of fileArray) {
          segStarts.push(acc);
          acc += s.data.length;
        }

        const startMs = performance.now();
        let lastTickMs = startMs;
        let lastGlobal = 0;
        let emaBps = 0;

        els.flashStatusText.textContent = `正在以 ${targetBaud} bps 烧录 (${fileArray.length} 个分段)…`;
        appendLog(`[write] 开始写入 ${fileArray.length} 个分段，合计 ${fmtBytes(totalBytes)}，compress=${compress}, eraseAll=${eraseAll}`);

        await state.loader.writeFlash({
          fileArray,
          flashSize: 'keep',
          flashMode: 'keep',
          flashFreq: 'keep',
          eraseAll,
          compress,
          calculateMD5Hash: md5Uint8Array,
          reportProgress(fileIndex, written, _total) {
            const globalDone = Math.min(totalBytes, (segStarts[fileIndex] || 0) + written);
            const now = performance.now();
            const dt = (now - lastTickMs) / 1000;
            if (dt >= 0.25) {
              const instBps = (globalDone - lastGlobal) / dt;
              emaBps = emaBps > 0 ? emaBps * 0.6 + instBps * 0.4 : instBps;
              lastTickMs = now;
              lastGlobal = globalDone;
            }
            const elapsed = (now - startMs) / 1000;
            const avgBps = emaBps || (elapsed > 0.2 ? globalDone / elapsed : 0);
            const eta = avgBps > 0 ? (totalBytes - globalDone) / avgBps : -1;
            const pct = totalBytes > 0 ? (globalDone / totalBytes) * 100 : 100;
            const segAddr = formatHexOffset(fileArray[fileIndex].address);
            setProgress(
              pct,
              `写入分段 ${fileIndex + 1}/${fileArray.length} (${segAddr})`,
              `${fmtBytes(globalDone)} / ${fmtBytes(totalBytes)}`,
              `速率：${fmtSpeed(avgBps)}`,
              `剩余：${fmtEta(eta)}`
            );
          },
        });

        await state.loader.after(autoReset ? 'hard_reset' : 'no_reset');
        const totalSec = ((performance.now() - startMs) / 1000).toFixed(1);
        setProgress(
          100,
          '烧录与硬件 MD5 校验全部通过！',
          `${fmtBytes(totalBytes)} / ${fmtBytes(totalBytes)}`,
          `平均：${fmtSpeed(totalBytes / Math.max(0.1, Number(totalSec)))}`,
          `耗时：${totalSec} 秒`
        );
        appendLog(`[ok] 烧录成功！总耗时 ${totalSec} 秒，已执行 ${autoReset ? '硬复位' : '保持模式'}。`);
        setBanner(`烧录成功（耗时 ${totalSec} 秒，已通过 ESP32 硬件 SPI_FLASH_MD5 校验）。`, 'ok');
        els.flashStatusText.textContent = `最近烧录成功（${totalSec}s）`;
        await disconnectLoader(true);
        success = true;
        break;
      } catch (err) {
        lastErr = err;
        appendLog(`[error] 速率 ${targetBaud} 烧录失败：${err.message || err}`);
        await disconnectLoader(true);
        if (!shouldRetryLowerBaud(err) || attempt === ladder.length - 1) {
          throw err;
        }
        appendLog(`[retry] 即将自动降档波特率重试…`);
        await sleep(300);
      }
    }

    if (!success && lastErr) throw lastErr;
  } catch (err) {
    const msg = buildErrorHint(err);
    setProgress(0, '烧录失败');
    setBanner('烧录失败：' + msg, 'err');
    els.flashStatusText.textContent = '烧录失败，请查看日志。';
    appendLog('[fail] ' + msg);
  } finally {
    window.removeEventListener('beforeunload', beforeUnload);
    if (wakeLock) {
      try {
        await wakeLock.release();
      } catch (_) {
        // Ignore release error.
      }
    }
    state.busy = false;
    updateUiLocks();
  }
}

async function startMonitor() {
  if (state.busy || state.monRunning) return;
  if (state.loader) await disconnectLoader(true);
  try {
    const port = await ensurePortSelected();
    const baudRate = Number(els.monBaud.value) || 115200;
    await port.open({ baudRate, bufferSize: 65536 });
    state.monRunning = true;
    state.monAbort = false;
    els.monToggleBtn.textContent = '关闭串口监视';
    updateUiLocks();

    const decoder = new TextDecoder('utf-8', { fatal: false });
    els.monOutput.textContent += `\n--- 串口监视已打开 (${baudRate} bps) ---\n`;

    while (state.monRunning && !state.monAbort && port.readable) {
      const reader = port.readable.getReader();
      state.monReader = reader;
      try {
        while (!state.monAbort) {
          const { value, done } = await reader.read();
          if (done) break;
          if (value) {
            let txt = els.monOutput.textContent + decoder.decode(value, { stream: true });
            if (txt.length > 250000) txt = txt.slice(-200000);
            els.monOutput.textContent = txt;
            if (els.monAutoScroll.checked) {
              els.monOutput.scrollTop = els.monOutput.scrollHeight;
            }
          }
        }
      } finally {
        reader.releaseLock();
        state.monReader = null;
      }
    }
  } catch (err) {
    if (!state.monAbort) {
      els.monOutput.textContent += `\n[monitor error] ${buildErrorHint(err)}\n`;
    }
  } finally {
    await stopMonitor();
  }
}

async function stopMonitor() {
  state.monAbort = true;
  state.monRunning = false;
  try {
    if (state.monReader) await state.monReader.cancel();
  } catch (_) {
    // Ignore cancel error.
  }
  try {
    if (state.port && state.port.readable) await state.port.close();
  } catch (_) {
    // Ignore close error.
  }
  els.monToggleBtn.textContent = '打开串口监视';
  updateUiLocks();
}

function switchSourceTab(tab) {
  state.activeSourceTab = tab;
  const isOnline = tab === 'online';
  els.onlinePane.hidden = !isOnline;
  els.localPane.hidden = isOnline;
  els.tabOnlineBtn.classList.toggle('active', isOnline);
  els.tabLocalBtn.classList.toggle('active', !isOnline);
}

function switchConsoleTab(tab) {
  const isLog = tab === 'log';
  els.logPane.hidden = !isLog;
  els.monPane.hidden = isLog;
  els.tabLogBtn.classList.toggle('active', isLog);
  els.tabMonBtn.classList.toggle('active', !isLog);
}

function wireEvents() {
  els.tabOnlineBtn.addEventListener('click', () => switchSourceTab('online'));
  els.tabLocalBtn.addEventListener('click', () => switchSourceTab('local'));
  els.tabLogBtn.addEventListener('click', () => switchConsoleTab('log'));
  els.tabMonBtn.addEventListener('click', () => switchConsoleTab('mon'));

  els.projSelect.addEventListener('change', () => onProjectChange(''));
  els.verSelect.addEventListener('change', () => {
    applyDefaultOnlineMode(false);
    renderSelectedOnlineInfo();
  });
  els.onlineMode.addEventListener('change', renderSelectedOnlineInfo);

  els.connectBtn.addEventListener('click', async () => {
    if (state.busy) return;
    state.busy = true;
    setBanner('');
    updateUiLocks();
    try {
      await connectWithStrategy(true);
      setBanner(`已连接 ${state.chip}（Flash: ${state.flashSize || '未知'}，MAC: ${state.mac || '--'}）。`, 'ok');
    } catch (err) {
      const msg = buildErrorHint(err);
      setBanner('连接失败：' + msg, 'err');
      appendLog('[error] ' + msg);
      await disconnectLoader(true);
    } finally {
      state.busy = false;
      updateUiLocks();
    }
  });

  els.disconnectBtn.addEventListener('click', () => disconnectLoader(false));

  els.resetDevBtn.addEventListener('click', async () => {
    if (!state.loader || state.busy) return;
    state.busy = true;
    updateUiLocks();
    try {
      await state.loader.after('hard_reset');
      appendLog('[reset] 已触发硬件复位启动应用。');
      await disconnectLoader(true);
    } catch (err) {
      appendLog('[error] 复位失败：' + buildErrorHint(err));
    } finally {
      state.busy = false;
      updateUiLocks();
    }
  });

  els.eraseAllBtn.addEventListener('click', async () => {
    if (!state.loader || state.busy) return;
    if (!window.confirm('确认整片擦除 Flash？这将清空全部固件、NVS 配网信息与 LittleFS 数据！')) return;
    state.busy = true;
    updateUiLocks();
    try {
      setProgress(25, '正在整片擦除 Flash（请勿断电）…');
      appendLog('[erase] 开始整片擦除 Flash…');
      await state.loader.eraseFlash();
      setProgress(100, '整片擦除完成');
      appendLog('[ok] 整片擦除完成。');
      setBanner('整片 Flash 擦除完成。', 'ok');
    } catch (err) {
      setBanner('擦除失败：' + buildErrorHint(err), 'err');
      appendLog('[error] 擦除失败：' + buildErrorHint(err));
    } finally {
      state.busy = false;
      updateUiLocks();
    }
  });

  els.dropZone.addEventListener('click', () => els.fileInput.click());
  els.fileInput.addEventListener('change', (e) => {
    if (e.target.files && e.target.files.length) {
      addLocalFiles(e.target.files);
      e.target.value = '';
    }
  });
  els.dropZone.addEventListener('dragover', (e) => {
    e.preventDefault();
    els.dropZone.classList.add('over');
  });
  els.dropZone.addEventListener('dragleave', () => els.dropZone.classList.remove('over'));
  els.dropZone.addEventListener('drop', (e) => {
    e.preventDefault();
    els.dropZone.classList.remove('over');
    if (e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files.length) {
      addLocalFiles(e.dataTransfer.files);
    }
  });
  els.clearFilesBtn.addEventListener('click', () => {
    state.localFiles = [];
    renderLocalFiles();
  });

  els.flashBtn.addEventListener('click', runFlash);

  els.copyLogBtn.addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(state.logBuf);
      setBanner('已复制烧录日志到剪贴板。', 'ok');
    } catch (_) {
      setBanner('浏览器拒绝访问剪贴板，请手动选中复制。', 'warn');
    }
  });
  els.clearLogBtn.addEventListener('click', () => {
    state.logBuf = '';
    els.flashLog.textContent = '';
  });

  els.monToggleBtn.addEventListener('click', () => {
    if (state.monRunning) stopMonitor();
    else startMonitor();
  });
  els.monResetBtn.addEventListener('click', async () => {
    if (!state.monRunning || !state.port) return;
    try {
      await state.port.setSignals({ dataTerminalReady: false, requestToSend: true });
      await sleep(80);
      await state.port.setSignals({ dataTerminalReady: false, requestToSend: false });
    } catch (err) {
      els.monOutput.textContent += `\n[reset error] ${err.message || err}\n`;
    }
  });
  els.monClearBtn.addEventListener('click', () => {
    els.monOutput.textContent = '';
  });
}

function init() {
  const webSerialOk = 'serial' in navigator && window.isSecureContext;
  if (webSerialOk) {
    els.envBadge.className = 'tag ok';
    els.envBadge.textContent = 'Web Serial 就绪';
    els.browserWarn.hidden = true;
  } else {
    els.envBadge.className = 'tag err';
    els.envBadge.textContent = '需桌面 Chrome/Edge (HTTPS)';
    els.browserWarn.hidden = false;
  }

  const params = new URLSearchParams(location.search);
  if (params.get('mode') === 'local') {
    switchSourceTab('local');
  }

  wireEvents();
  updateUiLocks();
  fetchProjectsAndManifest();
}

init();
