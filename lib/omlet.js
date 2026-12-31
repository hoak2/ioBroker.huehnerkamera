'use strict';

/**
 * Omlet Universal Controller (Autodoor + Feeder), ported from the ioBroker
 * JavaScript script. Keeps the same data point layout under BASE_DP
 * (default 0_userdata.0.omlet.<device>) so existing history/vis/automations
 * keep working. Optional: controlled by config.omletEnabled.
 */

function cleanId(input) {
  return String(input || 'unknown')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-zA-Z0-9_]+/g, '_')
    .replace(/_+/g, '_')
    .replace(/^_+|_+$/g, '');
}

function wifiToPercent(value) {
  if (typeof value !== 'number') {
    return 0;
  }
  let percent = Math.round((value + 100) * 2);
  if (percent < 0) {
    percent = 0;
  }
  if (percent > 100) {
    percent = 100;
  }
  return percent;
}

function isValidTime(value) {
  return /^(?:[01]\d|2[0-3]):[0-5]\d$/.test(String(value));
}

const DOOR_MODES = new Set(['manual', 'light', 'time']);
const FEEDER_MODES = new Set(['time', 'light']);

function finiteNumber(value) {
  if (value === '' || value === null || value === undefined || typeof value === 'boolean') {
    return null;
  }
  const number = Number(value);
  return Number.isFinite(number) ? number : null;
}

function parseBoolean(value) {
  if (typeof value === 'boolean') {
    return value;
  }
  if (typeof value === 'number') {
    if (value === 0) return false;
    if (value === 1) return true;
    return null;
  }
  const text = String(value ?? '').trim().toLowerCase();
  if (text === 'true' || text === '1' || text === 'on' || text === 'yes') {
    return true;
  }
  if (text === 'false' || text === '0' || text === 'off' || text === 'no' || text === '') {
    return false;
  }
  return null;
}

/**
 * Validate a writable Omlet value before forwarding it to a device.
 *
 * @param {'autodoor' | 'feeder'} type - device type
 * @param {string} suffix - state suffix below the device base
 * @param {unknown} value - raw value
 * @returns {{ok: true, value?: string | number | boolean} | {ok: false, key: string, params: Record<string, unknown>}} validation result
 */
function validateOmletValue(type, suffix, value) {
  const text = String(value ?? '').trim();
  if (type === 'autodoor') {
    if (suffix === 'door' || suffix === 'light' || suffix === 'doorstop' || suffix === 'refresh') {
      const bool = parseBoolean(value);
      return bool === null
        ? { ok: false, key: 'uiInvalidBooleanValue', params: { field: suffix, value: text } }
        : { ok: true, value: bool };
    }
    if (suffix === 'doortimeopen' || suffix === 'doortimeclose') {
      return isValidTime(text)
        ? { ok: true, value: text }
        : { ok: false, key: 'uiInvalidTimeValue', params: { value: text } };
    }
    if (suffix === 'doormode') {
      return DOOR_MODES.has(text)
        ? { ok: true, value: text }
        : { ok: false, key: 'uiInvalidModeValue', params: { field: suffix, value: text } };
    }
    if (suffix === 'doormodeopen' || suffix === 'doormodeclose') {
      return DOOR_MODES.has(text)
        ? { ok: true, value: text }
        : { ok: false, key: 'uiInvalidModeValue', params: { field: suffix, value: text } };
    }
    const numericRange = suffix === 'LightLevelopen' || suffix === 'LightLevelclose'
      ? { min: 0, max: 100 }
      : suffix === 'Delayopen' || suffix === 'Delayclose'
        ? { min: 0, max: 3600 }
        : null;
    if (numericRange) {
      const number = finiteNumber(value);
      if (number === null || number < numericRange.min || number > numericRange.max) {
        return {
          ok: false,
          key: 'uiInvalidNumberValue',
          params: { field: suffix, value: text, min: numericRange.min, max: numericRange.max }
        };
      }
      return { ok: true, value: number };
    }
    return { ok: true };
  }
  if (type === 'feeder') {
    if (suffix === 'mode') {
      return FEEDER_MODES.has(text)
        ? { ok: true, value: text }
        : { ok: false, key: 'uiInvalidModeValue', params: { field: suffix, value: text } };
    }
    if (/^(open|close)time[1-4]$/.test(suffix)) {
      return isValidTime(text)
        ? { ok: true, value: text }
        : { ok: false, key: 'uiInvalidTimeValue', params: { value: text } };
    }
    if (suffix === 'openlightlevel' || suffix === 'closelightlevel') {
      const number = finiteNumber(value);
      if (number === null || number < 0 || number > 100) {
        return {
          ok: false,
          key: 'uiInvalidNumberValue',
          params: { field: suffix, value: text, min: 0, max: 100 }
        };
      }
      return { ok: true, value: number };
    }
  }
  return { ok: true };
}

function formatDateTime(value) {
  if (!value) {
    return '';
  }
  const date = new Date(value);
  if (isNaN(date.getTime())) {
    return value;
  }
  const pad = n => String(n).padStart(2, '0');
  return `${pad(date.getDate())}.${pad(date.getMonth() + 1)}.${date.getFullYear()} ${pad(date.getHours())}:${pad(date.getMinutes())} Uhr`;
}

class OmletController {
  /**
   * @param {any} adapter - ioBroker adapter instance
   */
  constructor(adapter) {
    this.adapter = adapter;
    this.baseDp = `${adapter.namespace}.omlet`;
    this.baseUrl = String(adapter.config.omletBaseUrl || 'https://x107.omlet.co.uk/api/v1').replace(/\/+$/, '');
    this.token = String(adapter.config.omletToken || '').trim();
    this.refreshSec = Math.max(30, Number(adapter.config.omletRefreshSec) || 300);
    this.devices = new Map();
    this.watchers = new Map();
    this.subscribed = new Set();
    this.timer = null;
    this.configQueue = Promise.resolve();
    this.stopped = true;
    this.autodoorBase = '';
    this.feederBase = '';
    this.mirrorReady = false;
  }

  getMirrorDefs() {
    const text = (name, extra = {}) => ({ name, type: 'string', role: 'text', read: true, write: false, ...extra });
    const num = (name, extra = {}) => ({ name, type: 'number', role: 'value', read: true, write: false, ...extra });
    const bool = (name, extra = {}) => ({ name, type: 'boolean', role: 'indicator', read: true, write: false, ...extra });
    return {
      omlet: {
        door: bool('Tür geöffnet', { role: 'switch', write: true }),
        doorstate: text('Türstatus'),
        doorfault: text('Türfehler'),
        currentlightlevel: num('Lichtwert'),
        lightlevel: num('Lichtstärke'),
        light: bool('Licht', { role: 'switch', write: true }),
        doorstop: bool('Tür stoppen', { role: 'button', write: true }),
        refresh: bool('Gerät aktualisieren', { role: 'button', write: true }),
        doortimeopen: text('Öffnungszeit', { write: true }),
        doortimeclose: text('Schließzeit', { write: true }),
        doormodeopen: text('Öffnungsmodus', { write: true }),
        doormodeclose: text('Schließmodus', { write: true }),
        doormode: text('Öffnungs-/Schließmodus', { write: true }),
        LightLevelopen: num('Öffnen Lichtwert', { write: true }),
        LightLevelclose: num('Schließen Lichtwert', { write: true }),
        Delayopen: num('Öffnungsverzögerung', { write: true }),
        Delayclose: num('Schließverzögerung', { write: true }),
        lastopentime: text('Letzte Öffnung'),
        lastclosetime: text('Letzte Schließung'),
        battery: num('Batterie', { role: 'value.battery', unit: '%' }),
        firmware: text('Firmware'),
        firmwarelastcheck: text('Letzter Firmware-Check'),
        uptime: num('Betriebszeit'),
        lastconnected: text('Zuletzt verbunden'),
        wifi: num('WLAN Signal', { unit: '%' }),
        wifistrength: num('WLAN Signal dBm', { unit: 'dBm' }),
        connected: bool('WLAN verbunden', { role: 'indicator.connected' }),
        ssid: text('WLAN SSID'),
        powersource: text('Stromversorgung'),
        deviceid: text('Geräte-ID'),
        devicetype: text('Gerätetyp'),
        lightmode: text('Lichtautomatik-Modus')
      },
      omletFeeder: {
        feederstate: text('Feeder Status'),
        feedstatus: text('Futter Status'),
        feedlevel: num('Füllstand', { unit: '%' }),
        remainingdays: num('Verbleibende Tage'),
        needsrefill: bool('Nachfüllen erforderlich', { role: 'indicator.warning' }),
        lightlevel: num('Lichtwert'),
        mode: text('Betriebsmodus', { write: true }),
        opentime1: text('Öffnen Zeit 1', { write: true }),
        closetime1: text('Schließen Zeit 1', { write: true }),
        opentime2: text('Öffnen Zeit 2', { write: true }),
        closetime2: text('Schließen Zeit 2', { write: true }),
        opentime3: text('Öffnen Zeit 3', { write: true }),
        closetime3: text('Schließen Zeit 3', { write: true }),
        opentime4: text('Öffnen Zeit 4', { write: true }),
        closetime4: text('Schließen Zeit 4', { write: true }),
        openlightlevel: num('Öffnen Lichtwert', { write: true }),
        closelightlevel: num('Schließen Lichtwert', { write: true }),
        lastopentime: text('Letzte Öffnung'),
        lastclosetime: text('Letzte Schließung'),
        battery: num('Batterie', { role: 'value.battery', unit: '%' }),
        firmware: text('Firmware'),
        connected: bool('WLAN verbunden', { role: 'indicator.connected' }),
        ssid: text('WLAN SSID'),
        powersource: text('Stromversorgung'),
        deviceid: text('Geräte-ID'),
        devicetype: text('Gerätetyp')
      }
    };
  }

  async ensureMirrorStates() {
    if (this.mirrorReady) {
      return;
    }
    await this.ensureFolder(this.baseDp, 'Omlet');
    const defs = this.getMirrorDefs();
    for (const [prefix, states] of Object.entries(defs)) {
      for (const [key, common] of Object.entries(states)) {
        const id = `${prefix}.${key}`;
        await this.adapter.setObjectNotExistsAsync(id, { type: 'state', common, native: {} });
        if (common.write) {
          this.adapter.subscribeStates(id);
        }
      }
    }
    this.mirrorReady = true;
  }

  async mirrorStates(prefix, base, keys) {
    await this.ensureMirrorStates();
    for (const key of keys) {
      const st = await this.adapter.getStateAsync(`${base}.${key}`);
      if (st && st.val !== undefined && st.val !== null) {
        await this.adapter.setStateAsync(`${prefix}.${key}`, { val: st.val, ack: true }).catch(() => {});
      }
    }
  }

  isMirrorState(id) {
    const ns = `${this.adapter.namespace}.`;
    const defs = this.getMirrorDefs();
    if (id.startsWith(`${ns}omletFeeder.`)) {
      return Object.prototype.hasOwnProperty.call(defs.omletFeeder, id.slice(ns.length + 'omletFeeder.'.length));
    }
    if (id.startsWith(`${ns}omlet.`)) {
      return Object.prototype.hasOwnProperty.call(defs.omlet, id.slice(ns.length + 'omlet.'.length));
    }
    return false;
  }

  async forwardMirrorWrite(id, state) {
    if (!this.enabled) {
      this.log('warn', 'Omlet ist deaktiviert oder es fehlt ein API-Token – Schreibzugriff ignoriert');
      const cur = await this.adapter.getStateAsync(id);
      if (cur) {
        await this.adapter.setStateAsync(id, { val: cur.val, ack: true }).catch(() => {});
      }
      return;
    }
    const ns = `${this.adapter.namespace}.`;
    const isFeeder = id.startsWith(`${ns}omletFeeder.`);
    const prefix = isFeeder ? `${ns}omletFeeder.` : `${ns}omlet.`;
    const suffix = id.slice(prefix.length);
    const defs = this.getMirrorDefs();
    const def = isFeeder ? defs.omletFeeder[suffix] : defs.omlet[suffix];
    if (!def || !def.write) {
      const cur = await this.adapter.getStateAsync(id);
      if (cur) {
        await this.adapter.setStateAsync(id, { val: cur.val, ack: true }).catch(() => {});
      }
      return;
    }
    const base = isFeeder ? this.feederBase : this.autodoorBase;
    if (!base) {
      this.log('warn', `Kein Omlet-Gerät für ${id} bekannt – Schreibzugriff ignoriert`);
      return;
    }
    const validation = validateOmletValue(isFeeder ? 'feeder' : 'autodoor', suffix, state.val);
    if (!validation.ok) {
      const message =
        typeof this.adapter.t === 'function'
          ? this.adapter.t(validation.key, validation.params)
          : `${validation.key}: ${JSON.stringify(validation.params)}`;
      this.log('warn', message);
      await this.adapter.setStateAsync('info.lastError', { val: message, ack: true }).catch(() => {});
      if (typeof this.adapter.updateLastErrorHtml === 'function') {
        await this.adapter.updateLastErrorHtml().catch(() => {});
      }
      let previous = state.oldVal;
      if (previous === undefined) {
        const baseState = await this.adapter.getStateAsync(`${base}.${suffix}`).catch(() => null);
        if (baseState) {
          previous = baseState.val;
        }
      }
      if (previous !== undefined) {
        await this.adapter.setStateAsync(id, { val: previous, ack: true }).catch(() => {});
      }
      const entry = [...this.devices.values()].find(item => item.base === base);
      if (entry) {
        await this.refreshDevice(entry.device.deviceId).catch(() => {});
      }
      return;
    }
    const forwardValue = validation.value !== undefined ? validation.value : state.val;
    await this.adapter.setStateAsync(`${base}.${suffix}`, { val: forwardValue, ack: false });
    await this.adapter.setStateAsync(id, { val: forwardValue, ack: true }).catch(() => {});
  }

  get enabled() {
    return !!this.adapter.config.omletEnabled && !!this.token;
  }

  log(level, message) {
    const fn = this.adapter.log[level] || this.adapter.log.info;
    fn.call(this.adapter.log, `[Omlet] ${message}`);
  }

  async apiRequest(method, url, data) {
    const fullUrl = /^https?:\/\//i.test(url) ? url : `${this.baseUrl}/${String(url).replace(/^\/+/, '')}`;
    try {
      const res = await fetch(fullUrl, {
        method,
        headers: {
          Authorization: `Bearer ${this.token}`,
          'Content-Type': 'application/json'
        },
        body: data === undefined ? undefined : JSON.stringify(data),
        signal: AbortSignal.timeout(30000)
      });
      if (!res.ok) {
        const text = await res.text().catch(() => '');
        this.log('error', `Omlet ${method} ${url} -> HTTP ${res.status} ${text.slice(0, 150)}`);
        return null;
      }
      const text = await res.text();
      return text ? JSON.parse(text) : {};
    } catch (err) {
      this.log('error', `Omlet ${method} ${url} Fehler: ${err.message}`);
      return null;
    }
  }

  apiGet(url) {
    return this.apiRequest('GET', url);
  }

  apiPost(url) {
    return this.apiRequest('POST', url, {});
  }

  apiPatch(url, data) {
    return this.apiRequest('PATCH', url, data);
  }

  async start() {
    if (!this.enabled) {
      return;
    }
    if (!this.token) {
      this.log('warn', 'Omlet aktiviert, aber kein Token konfiguriert');
      return;
    }
    await this.ensureMirrorStates();
    this.stopped = false;
    this.log('info', `Omlet Controller startet (Objektbaum: ${this.baseDp}, Polling ${this.refreshSec}s)`);
    await this.refreshAllDevices();
    this.scheduleNext();
  }

  async stop() {
    this.stopped = true;
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    for (const id of this.subscribed) {
      try {
        if (typeof this.adapter.unsubscribeStates === 'function') {
          this.adapter.unsubscribeStates(id);
        }
      } catch {
        // ignore
      }
    }
    this.subscribed.clear();
    this.watchers.clear();
  }

  async withConfigLock(fn) {
    const run = this.configQueue.then(fn, fn);
    this.configQueue = run.catch(() => {});
    return run;
  }

  scheduleNext() {
    if (this.stopped) {
      return;
    }
    this.timer = setTimeout(async () => {
      try {
        await this.refreshAllDevices();
      } catch (err) {
        this.log('error', `Omlet Refresh: ${err.message}`);
      }
      this.scheduleNext();
    }, this.refreshSec * 1000);
  }

  getDeviceBase(device) {
    return `${this.baseDp}.${cleanId(device.name || device.deviceId)}`;
  }

  async ensureFolder(id, name) {
    if (!(await this.adapter.getObjectAsync(id))) {
      await this.adapter.setObjectAsync(id, {
        type: 'folder',
        common: { name },
        native: {}
      });
    }
  }

  async ensureState(id, value, common) {
    if (!(await this.adapter.getObjectAsync(id))) {
      await this.adapter.setObjectNotExistsAsync(id, {
        type: 'state',
        common,
        native: {}
      });
      await this.adapter.setStateAsync(id, { val: value, ack: true });
    }
  }

  async ensureInfoDatapoints(base) {
    const states = {
      battery: [0, { name: 'Batterie %', type: 'number', role: 'value.battery', read: true, write: false, unit: '%' }],
      firmwarelastcheck: ['', { name: 'Letzter Firmware Check', type: 'string', role: 'text', read: true, write: false }],
      firmware: ['', { name: 'Firmware', type: 'string', role: 'text', read: true, write: false }],
      deviceid: ['', { name: 'Geräte ID', type: 'string', role: 'text', read: true, write: false }],
      devicetype: ['', { name: 'Gerätetyp', type: 'string', role: 'text', read: true, write: false }],
      uptime: [0, { name: 'Betriebszeit', type: 'number', role: 'value', read: true, write: false }],
      lastconnected: ['', { name: 'Zuletzt verbunden', type: 'string', role: 'text', read: true, write: false }],
      wifi: [0, { name: 'WLAN Signal %', type: 'number', role: 'value', read: true, write: false, unit: '%' }],
      wifistrength: [0, { name: 'WLAN Signal dBm', type: 'number', role: 'value', read: true, write: false, unit: 'dBm' }],
      connected: [false, { name: 'WLAN verbunden', type: 'boolean', role: 'indicator.connected', read: true, write: false }],
      ssid: ['', { name: 'WLAN SSID', type: 'string', role: 'text', read: true, write: false }],
      powersource: ['', { name: 'Stromversorgung', type: 'string', role: 'text', read: true, write: false }]
    };
    for (const [key, [value, common]] of Object.entries(states)) {
      await this.ensureState(`${base}.${key}`, value, common);
    }
  }

  async ensureBaseDatapoints(device) {
    const base = this.getDeviceBase(device);
    await this.ensureFolder(this.baseDp, 'Omlet');
    await this.ensureFolder(base, device.name || device.deviceId);
    await this.ensureState(`${base}.devicedata`, '', {
      name: 'Device JSON Daten',
      type: 'string',
      role: 'json',
      read: true,
      write: false
    });
    await this.ensureState(`${base}.refresh`, false, {
      name: 'Refresh',
      type: 'boolean',
      role: 'button',
      read: true,
      write: true
    });
    await this.ensureInfoDatapoints(base);
  }

  async ensureAutodoorDatapoints(device) {
    const base = this.getDeviceBase(device);
    const states = {
      door: [false, { name: 'Tür geöffnet', type: 'boolean', role: 'switch', read: true, write: true }],
      currentlightlevel: [0, { name: 'Aktueller Lichtwert', type: 'number', role: 'value', read: true, write: false }],
      doorfault: ['', { name: 'Tür Fehlerstatus', type: 'string', role: 'text', read: true, write: false }],
      doorstop: [false, { name: 'Tür stoppen', type: 'boolean', role: 'button', read: true, write: true }],
      doorstate: ['', { name: 'Tür Status', type: 'string', role: 'text', read: true, write: false }],
      light: [false, { name: 'Licht', type: 'boolean', role: 'switch', read: true, write: true }],
      lightlevel: [0, { name: 'Lichtstärke', type: 'number', role: 'value', read: true, write: false }],
      doortimeopen: ['', { name: 'Öffnungszeit', type: 'string', role: 'text', read: true, write: true }],
      doortimeclose: ['', { name: 'Schließzeit', type: 'string', role: 'text', read: true, write: true }],
      doormodeopen: ['', { name: 'Öffnungsmodus', type: 'string', role: 'text', read: true, write: true }],
      doormodeclose: ['', { name: 'Schließmodus', type: 'string', role: 'text', read: true, write: true }],
      doormode: ['', { name: 'Öffnungs-/Schließmodus', type: 'string', role: 'text', read: true, write: true }],
      LightLevelopen: [0, { name: 'Öffnen Lichtwert', type: 'number', role: 'value', read: true, write: true }],
      LightLevelclose: [0, { name: 'Schließen Lichtwert', type: 'number', role: 'value', read: true, write: true }],
      Delayopen: [0, { name: 'Öffnungsverzögerung', type: 'number', role: 'value', read: true, write: true }],
      Delayclose: [0, { name: 'Schließverzögerung', type: 'number', role: 'value', read: true, write: true }],
      lightmode: ['', { name: 'Lichtautomatik-Modus', type: 'string', role: 'text', read: true, write: false }]
    };
    for (const [key, [value, common]] of Object.entries(states)) {
      await this.ensureState(`${base}.${key}`, value, common);
    }
  }

  async ensureFeederDatapoints(device) {
    const base = this.getDeviceBase(device);
    const states = {
      feederstate: ['', { name: 'Feeder Status', type: 'string', role: 'text', read: true, write: false }],
      feedstatus: ['', { name: 'Futter Status', type: 'string', role: 'text', read: true, write: false }],
      feedlevel: [0, { name: 'Füllstand', type: 'number', role: 'value', read: true, write: false, unit: '%' }],
      remainingdays: [0, { name: 'Verbleibende Tage', type: 'number', role: 'value', read: true, write: false }],
      needsrefill: [false, { name: 'Nachfüllen erforderlich', type: 'boolean', role: 'indicator.warning', read: true, write: false }],
      lightlevel: [0, { name: 'Aktueller Lichtwert', type: 'number', role: 'value', read: true, write: false }],
      mode: ['', { name: 'Betriebsmodus', type: 'string', role: 'text', read: true, write: true }],
      openlightlevel: [0, { name: 'Öffnen Lichtstärke', type: 'number', role: 'value', read: true, write: true }],
      closelightlevel: [0, { name: 'Schließen Lichtstärke', type: 'number', role: 'value', read: true, write: true }]
    };
    for (let i = 1; i <= 4; i++) {
      states[`opentime${i}`] = ['00:00', { name: `Öffnen Zeit ${i}`, type: 'string', role: 'text', read: true, write: true }];
      states[`closetime${i}`] = ['00:00', { name: `Schließen Zeit ${i}`, type: 'string', role: 'text', read: true, write: true }];
    }
    for (const [key, [value, common]] of Object.entries(states)) {
      await this.ensureState(`${base}.${key}`, value, common);
    }
  }

  async setState(id, val) {
    await this.adapter.setStateAsync(id, { val, ack: true }).catch(err => {
      this.log('debug', `State ${id} konnte nicht gesetzt werden: ${err.message}`);
    });
  }

  async updateAutodoor(device) {
    const base = this.getDeviceBase(device);
    await this.setState(`${base}.devicedata`, JSON.stringify(device, null, 2));
    const state = device.state || {};
    const door = state.door || {};
    const light = state.light || {};

    if (door.lightLevel !== undefined) {
      await this.setState(`${base}.currentlightlevel`, door.lightLevel);
      await this.setState(`${base}.lightlevel`, door.lightLevel);
    }
    if (door.fault) {
      await this.setState(`${base}.doorfault`, door.fault);
    }
    if (door.lastOpenTime) {
      await this.ensureState(`${base}.lastopentime`, '', {
        name: 'Letzte Öffnung',
        type: 'string',
        role: 'text',
        read: true,
        write: false
      });
      await this.setState(`${base}.lastopentime`, formatDateTime(door.lastOpenTime));
    }
    if (door.lastCloseTime) {
      await this.ensureState(`${base}.lastclosetime`, '', {
        name: 'Letzte Schließung',
        type: 'string',
        role: 'text',
        read: true,
        write: false
      });
      await this.setState(`${base}.lastclosetime`, formatDateTime(door.lastCloseTime));
    }
    if (door.state) {
      await this.setState(`${base}.door`, door.state === 'open');
      await this.setState(`${base}.doorstate`, door.state);
    }
    if (light.state) {
      await this.setState(`${base}.light`, light.state === 'on');
    }
    if (door.lightLevel !== undefined) {
      await this.setState(`${base}.lightlevel`, door.lightLevel);
    }
    const cfg = device.configuration && device.configuration.door;
    if (cfg) {
      await this.setState(`${base}.doortimeopen`, cfg.openTime || '');
      await this.setState(`${base}.doortimeclose`, cfg.closeTime || '');
      await this.setState(`${base}.doormodeopen`, cfg.openMode || '');
      await this.setState(`${base}.doormodeclose`, cfg.closeMode || '');
      await this.setState(`${base}.doormode`, cfg.openMode && cfg.openMode === cfg.closeMode ? cfg.openMode : '');
      await this.setState(`${base}.LightLevelopen`, cfg.openLightLevel ?? 0);
      await this.setState(`${base}.LightLevelclose`, cfg.closeLightLevel ?? 0);
      await this.setState(`${base}.Delayopen`, cfg.openDelay ?? 0);
      await this.setState(`${base}.Delayclose`, cfg.closeDelay ?? 0);
    }
    const lightCfg = device.configuration && device.configuration.light;
    if (lightCfg) {
      await this.setState(`${base}.lightmode`, lightCfg.mode || '');
    }
  }

  async updateFeeder(device) {
    const base = this.getDeviceBase(device);
    await this.setState(`${base}.devicedata`, JSON.stringify(device, null, 2));
    const state = device.state || {};
    const feeder = state.feeder || {};
    if (feeder.lastOpenTime) {
      await this.ensureState(`${base}.lastopentime`, '', {
        name: 'Letzte Öffnung',
        type: 'string',
        role: 'text',
        read: true,
        write: false
      });
      await this.setState(`${base}.lastopentime`, formatDateTime(feeder.lastOpenTime));
    }
    if (feeder.lastCloseTime) {
      await this.ensureState(`${base}.lastclosetime`, '', {
        name: 'Letzte Schließung',
        type: 'string',
        role: 'text',
        read: true,
        write: false
      });
      await this.setState(`${base}.lastclosetime`, formatDateTime(feeder.lastCloseTime));
    }
    if (feeder.state) {
      await this.setState(`${base}.feederstate`, feeder.state);
    }
    if (feeder.feedLevel !== undefined) {
      await this.setState(`${base}.feedlevel`, feeder.feedLevel);
    }
    if (feeder.lightLevel !== undefined) {
      await this.setState(`${base}.lightlevel`, feeder.lightLevel);
    }
    if (device.remainingDays !== undefined) {
      await this.setState(`${base}.remainingdays`, device.remainingDays);
      let status = '';
      let refill = false;
      if (device.remainingDays <= 0) {
        status = 'Jetzt nachfüllen';
        refill = true;
      } else if (device.remainingDays === 1) {
        status = 'Bald nachfüllen';
        refill = true;
      } else if (device.remainingDays >= 14) {
        status = 'Voll';
      } else {
        status = `${device.remainingDays} Tage Vorrat`;
      }
      await this.setState(`${base}.needsrefill`, refill);
      await this.setState(`${base}.feedstatus`, status);
    }
    const cfg = device.configuration && device.configuration.feeder;
    if (cfg) {
      await this.setState(`${base}.mode`, cfg.mode || '');
      for (let i = 1; i <= 4; i++) {
        await this.setState(`${base}.opentime${i}`, cfg[`openTime${i}`] || '00:00');
        await this.setState(`${base}.closetime${i}`, cfg[`closeTime${i}`] || '00:00');
      }
      await this.setState(`${base}.openlightlevel`, cfg.openLightLevel ?? 0);
      await this.setState(`${base}.closelightlevel`, cfg.closeLightLevel ?? 0);
    }
  }

  async updateGeneral(device) {
    const base = this.getDeviceBase(device);
    const state = device.state || {};
    const general = state.general || {};
    const connectivity = state.connectivity || {};
    await this.setState(`${base}.battery`, general.batteryLevel ?? 0);
    await this.setState(`${base}.firmware`, general.firmwareVersionCurrent || '');
    await this.setState(`${base}.uptime`, general.uptime ?? 0);
    await this.setState(`${base}.lastconnected`, formatDateTime(device.lastConnected));
    await this.setState(`${base}.firmwarelastcheck`, formatDateTime(general.firmwareLastCheck));
    await this.setState(`${base}.deviceid`, device.deviceId || '');
    await this.setState(`${base}.devicetype`, device.deviceType || '');
    await this.setState(`${base}.connected`, connectivity.connected ?? false);
    await this.setState(`${base}.ssid`, connectivity.ssid || '');
    await this.setState(`${base}.wifistrength`, connectivity.wifiStrength ?? 0);
    await this.setState(`${base}.wifi`, wifiToPercent(connectivity.wifiStrength));
    await this.setState(`${base}.powersource`, general.powerSource || '');
  }

  getDeviceType(device) {
    if (device.deviceType === 'Autodoor') {
      return 'autodoor';
    }
    if (device.deviceType === 'Feeder') {
      return 'feeder';
    }
    return 'unknown';
  }

  async refreshDevice(deviceId) {
    try {
      const device = await this.apiGet(`/device/${deviceId}`);
      if (!device || !device.deviceId) {
        return;
      }
      const base = this.getDeviceBase(device);
      await this.ensureBaseDatapoints(device);
      const type = this.getDeviceType(device);
      if (type === 'autodoor') {
        await this.ensureAutodoorDatapoints(device);
        await this.updateAutodoor(device);
      } else if (type === 'feeder') {
        await this.ensureFeederDatapoints(device);
        await this.updateFeeder(device);
      }
      await this.updateGeneral(device);
      if (type === 'autodoor') {
        this.autodoorBase = base;
        await this.mirrorStates('omlet', base, [
          'door', 'doorstate', 'doorfault', 'currentlightlevel', 'lightlevel', 'light', 'doorstop', 'refresh',
          'doortimeopen', 'doortimeclose', 'doormodeopen', 'doormodeclose', 'doormode', 'LightLevelopen', 'LightLevelclose',
          'Delayopen', 'Delayclose', 'lastopentime', 'lastclosetime', 'battery', 'firmware', 'firmwarelastcheck',
          'uptime', 'lastconnected', 'wifi', 'wifistrength', 'connected', 'ssid', 'powersource', 'deviceid', 'devicetype',
          'lightmode'
        ]);
      } else if (type === 'feeder') {
        this.feederBase = base;
        await this.mirrorStates('omletFeeder', base, [
          'feederstate', 'feedstatus', 'feedlevel', 'remainingdays', 'needsrefill', 'lightlevel', 'mode',
          'opentime1', 'closetime1', 'opentime2', 'closetime2', 'opentime3', 'closetime3', 'opentime4', 'closetime4',
          'openlightlevel', 'closelightlevel', 'lastopentime', 'lastclosetime', 'battery', 'firmware',
          'connected', 'ssid', 'powersource', 'deviceid', 'devicetype'
        ]);
      }
      this.devices.set(device.deviceId, { device, base, type });
      this.setupWatchers(device, base, type);
      return device;
    } catch (err) {
      this.log('error', `Refresh ${deviceId}: ${err.message}`);
      return null;
    }
  }

  async refreshAllDevices() {
    const devices = await this.apiGet('/device');
    if (!Array.isArray(devices)) {
      return;
    }
    for (const summary of devices) {
      if (summary && summary.deviceId) {
        await this.refreshDevice(summary.deviceId);
      }
    }
  }

  async getConfiguration(deviceId) {
    return this.apiGet(`/device/${deviceId}/configuration`);
  }

  async setConfiguration(deviceId, configuration) {
    return this.apiPatch(`/device/${deviceId}/configuration`, configuration);
  }

  getAutodoorDeviceId() {
    for (const entry of this.devices.values()) {
      if (entry.type === 'autodoor' && entry.device) {
        return entry.device.deviceId;
      }
    }
    return null;
  }

  /**
   * Change door automation mode(s) (e.g. openMode/closeMode to "manual") and
   * return the previous values so the caller can restore them later.
   * Returns null if no autodoor or the API call failed.
   */
  async setDoorModes(overrides) {
    const deviceId = this.getAutodoorDeviceId();
    if (!deviceId) {
      return null;
    }
    return this.withConfigLock(async () => {
      const configuration = await this.getConfiguration(deviceId);
      if (!configuration || !configuration.door) {
        return null;
      }
      const previous = {};
      for (const key of Object.keys(overrides)) {
        previous[key] = configuration.door[key];
        configuration.door[key] = overrides[key];
      }
      const result = await this.setConfiguration(deviceId, configuration);
      if (result === null) {
        return null;
      }
      await this.refreshDevice(deviceId);
      return previous;
    });
  }

  async updateDoorConfiguration(deviceId, key, value) {
    await this.withConfigLock(async () => {
      const configuration = await this.getConfiguration(deviceId);
      if (!configuration || !configuration.door) {
        return;
      }
      configuration.door[key] = value;
      await this.setConfiguration(deviceId, configuration);
    });
  }

  async updateFeederConfiguration(deviceId, key, value) {
    await this.withConfigLock(async () => {
      const configuration = await this.getConfiguration(deviceId);
      if (!configuration || !configuration.feeder) {
        return;
      }
      configuration.feeder[key] = value;
      await this.setConfiguration(deviceId, configuration);
    });
  }

  async doDeviceAction(deviceId, actionName) {
    const device = await this.apiGet(`/device/${deviceId}`);
    if (!device || !Array.isArray(device.actions)) {
      return false;
    }
    const actionGuards = {
      open: { section: 'door', target: 'open', stable: ['open', 'closed'], label: 'Tür' },
      close: { section: 'door', target: 'closed', stable: ['open', 'closed'], label: 'Tür' },
      on: { section: 'light', target: 'on', stable: ['on', 'off'], label: 'Licht' },
      off: { section: 'light', target: 'off', stable: ['on', 'off'], label: 'Licht' }
    };
    const guard = actionGuards[actionName];
    if (guard) {
      const currentState = String(device.state?.[guard.section]?.state || '').toLowerCase();
      if (currentState === guard.target) {
        this.log('debug', `Aktion ${actionName} nicht gesendet – ${guard.label} ist bereits ${currentState}`);
        return true;
      }
      if (currentState && !guard.stable.includes(currentState)) {
        this.log('warn', `Aktion ${actionName} nicht gesendet – ${guard.label} ist noch ${currentState}`);
        return false;
      }
    }
    const action = device.actions.find(a => a.actionName === actionName);
    if (!action) {
      this.log('warn', `Aktion ${actionName} nicht vorhanden`);
      return false;
    }
    this.log('info', `Aktion ${device.name || deviceId}: ${actionName}`);
    await this.apiPost(action.url);
    return true;
  }

  async subscribeForeign(id) {
    if (!this.subscribed.has(id)) {
      this.subscribed.add(id);
      this.adapter.subscribeStates(id);
    }
  }

  setupWatchers(device, base, type) {
    const id = device.deviceId;
    if (this.devices.has(id) && this.watchers.has(id)) {
      return;
    }
    this.devices.set(id, { device, base, type });
    this.watchers.set(id, { device, base, type });
    const ids = [`${base}.refresh`, `${base}.doorstop`];
    if (type === 'autodoor') {
      ids.push(
        `${base}.door`,
        `${base}.light`,
        `${base}.doortimeopen`,
        `${base}.doortimeclose`,
        `${base}.doormodeopen`,
        `${base}.doormodeclose`,
        `${base}.doormode`,
        `${base}.LightLevelopen`,
        `${base}.LightLevelclose`,
        `${base}.Delayopen`,
        `${base}.Delayclose`
      );
    }
    if (type === 'feeder') {
      ids.push(
        `${base}.door`,
        `${base}.mode`,
        `${base}.openlightlevel`,
        `${base}.closelightlevel`
      );
      for (let i = 1; i <= 4; i++) {
        ids.push(`${base}.opentime${i}`, `${base}.closetime${i}`);
      }
    }
    for (const stateId of ids) {
      this.subscribeForeign(stateId).catch(() => {});
    }
    this.log('info', `Watcher erstellt: ${device.name || id} (${type})`);
  }

  /**
   * Handle subscribed state changes; returns true when the state belongs to Omlet.
   *
   * @param {string} id - state id
   * @param {ioBroker.State} state - state object
   * @returns {boolean} handled
   */
  handleStateChange(id, state) {
    if (!this.watchers.size) {
      return false;
    }
    let entry = null;
    for (const w of this.watchers.values()) {
      if (id === `${w.base}.refresh` || id === `${w.base}.doorstop` ||
          (w.type === 'autodoor' && id.startsWith(`${w.base}.`) &&
            !id.endsWith('.doorstate') && !id.endsWith('.currentlightlevel') && !id.endsWith('.lightlevel')) ||
          (w.type === 'feeder' && id.startsWith(`${w.base}.`))) {
        if (id === `${w.base}.refresh` || id === `${w.base}.doorstop` ||
            (w.type === 'autodoor' && [
              `${w.base}.door`, `${w.base}.light`, `${w.base}.doortimeopen`, `${w.base}.doortimeclose`,
              `${w.base}.doormodeopen`, `${w.base}.doormodeclose`, `${w.base}.doormode`, `${w.base}.LightLevelopen`,
              `${w.base}.LightLevelclose`, `${w.base}.Delayopen`, `${w.base}.Delayclose`
            ].includes(id)) ||
            (w.type === 'feeder' && (
              id === `${w.base}.door` || id === `${w.base}.mode` || id === `${w.base}.openlightlevel` ||
              id === `${w.base}.closelightlevel` || /^\.(open|close)time[1-4]$/.test(id.slice(w.base.length))
            ))) {
          entry = w;
          break;
        }
      }
    }
    if (!entry) {
      return false;
    }
    if (!state || state.ack) {
      return true;
    }
    const { device, base, type } = entry;
    const suffix = id.slice(base.length + 1);
    this.processWatch(device, base, type, suffix, state.val).catch(err =>
      this.log('warn', `Watcher ${id}: ${err.message}`)
    );
    return true;
  }

  async processWatch(device, base, type, suffix, value) {
    const deviceId = device.deviceId;
    if (suffix === 'refresh') {
      await this.setState(`${base}.refresh`, false);
      await this.refreshDevice(deviceId);
      return;
    }
    if (suffix === 'doorstop') {
      await this.doDeviceAction(deviceId, 'stop');
      await this.setState(`${base}.doorstop`, false);
      await this.refreshDevice(deviceId);
      return;
    }
    if (suffix === 'door') {
      if (type === 'autodoor') {
        await this.doDeviceAction(deviceId, value ? 'open' : 'close');
      }
      await this.refreshDevice(deviceId);
      return;
    }
    if (suffix === 'light' && type === 'autodoor') {
      await this.doDeviceAction(deviceId, value ? 'on' : 'off');
      await this.refreshDevice(deviceId);
      return;
    }
    if (type === 'autodoor') {
      const validation = validateOmletValue(type, suffix, value);
      if (!validation.ok) {
        const message =
          typeof this.adapter.t === 'function'
            ? this.adapter.t(validation.key, validation.params)
            : `${validation.key}: ${JSON.stringify(validation.params)}`;
        this.log('warn', message);
        await this.adapter.setStateAsync('info.lastError', { val: message, ack: true }).catch(() => {});
        if (typeof this.adapter.updateLastErrorHtml === 'function') {
          await this.adapter.updateLastErrorHtml().catch(() => {});
        }
        await this.refreshDevice(deviceId);
        return;
      }
      const timeKeys = { doortimeopen: 'openTime', doortimeclose: 'closeTime' };
      if (timeKeys[suffix]) {
        await this.updateDoorConfiguration(deviceId, timeKeys[suffix], String(validation.value));
        await this.refreshDevice(deviceId);
        return;
      }
      if (suffix === 'doormode') {
        await this.withConfigLock(async () => {
          const configuration = await this.getConfiguration(deviceId);
          if (configuration && configuration.door) {
            configuration.door.openMode = String(validation.value);
            configuration.door.closeMode = String(validation.value);
            await this.setConfiguration(deviceId, configuration);
          }
        });
        await this.refreshDevice(deviceId);
        return;
      }
      const keys = {
        doormodeopen: 'openMode',
        doormodeclose: 'closeMode',
        LightLevelopen: 'openLightLevel',
        LightLevelclose: 'closeLightLevel',
        Delayopen: 'openDelay',
        Delayclose: 'closeDelay'
      };
      if (keys[suffix]) {
        await this.updateDoorConfiguration(deviceId, keys[suffix], validation.value);
        await this.refreshDevice(deviceId);
      }
      return;
    }
    if (type === 'feeder') {
      const validation = validateOmletValue(type, suffix, value);
      if (!validation.ok) {
        const message =
          typeof this.adapter.t === 'function'
            ? this.adapter.t(validation.key, validation.params)
            : `${validation.key}: ${JSON.stringify(validation.params)}`;
        this.log('warn', message);
        await this.adapter.setStateAsync('info.lastError', { val: message, ack: true }).catch(() => {});
        if (typeof this.adapter.updateLastErrorHtml === 'function') {
          await this.adapter.updateLastErrorHtml().catch(() => {});
        }
        await this.refreshDevice(deviceId);
        return;
      }
      if (suffix === 'mode') {
        await this.updateFeederConfiguration(deviceId, 'mode', String(validation.value));
        await this.refreshDevice(deviceId);
        return;
      }
      const m = /^(open|close)time([1-4])$/.exec(suffix);
      if (m) {
        await this.updateFeederConfiguration(deviceId, `${m[1]}Time${m[2]}`, String(validation.value));
        await this.refreshDevice(deviceId);
        return;
      }
      if (suffix === 'openlightlevel') {
        await this.updateFeederConfiguration(deviceId, 'openLightLevel', validation.value);
        await this.refreshDevice(deviceId);
        return;
      }
      if (suffix === 'closelightlevel') {
        await this.updateFeederConfiguration(deviceId, 'closeLightLevel', validation.value);
        await this.refreshDevice(deviceId);
      }
    }
  }
}

module.exports = { OmletController, cleanId, isValidTime, validateOmletValue };
