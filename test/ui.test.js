'use strict';

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const Module = require('node:module');
const { EventEmitter } = require('node:events');

const root = path.join(__dirname, '..');
const de = JSON.parse(fs.readFileSync(path.join(root, 'admin/i18n/de.json'), 'utf8'));
const en = JSON.parse(fs.readFileSync(path.join(root, 'admin/i18n/en.json'), 'utf8'));
const config = JSON.parse(fs.readFileSync(path.join(root, 'admin/jsonConfig.json'), 'utf8'));

class FakeAdapter extends EventEmitter {
  constructor(options = {}) {
    super();
    this.name = options.name;
    this.namespace = 'huehnerkamera.0';
    this.config = {};
    this.log = { info() {}, warn() {}, error() {}, debug() {} };
    this.states = {};
    this.writes = {};
  }
  async getStateAsync(id) {
    const key = id.replace(/^huehnerkamera\.0\./, '');
    return Object.prototype.hasOwnProperty.call(this.states, key) ? { val: this.states[key] } : null;
  }
  async setStateAsync(id, state) {
    const key = id.replace(/^huehnerkamera\.0\./, '');
    this.writes[key] = state.val;
    this.states[key] = state.val;
  }
  setState(id, state) {
    return this.setStateAsync(id, state);
  }
}

const originalLoad = Module._load;
Module._load = function load(request, parent, isMain) {
  if (request === '@iobroker/adapter-core') {
    return { Adapter: FakeAdapter, getAbsoluteInstanceDataDir: () => '/tmp' };
  }
  return originalLoad.call(this, request, parent, isMain);
};
const factory = require('../main');
Module._load = originalLoad;

function makeAdapter(language = 'de', adapterConfig = {}, states = {}) {
  const adapter = factory({});
  adapter._language = language;
  adapter.config = {
    targetCount: 6,
    automationMode: 'manual',
    cameraEnabled: false,
    omletEnabled: true,
    omletAutodoorEnabled: true,
    ...adapterConfig
  };
  adapter.states = { ...states };
  return adapter;
}

test('translation catalogs have identical keys and all used keys exist', () => {
  assert.deepStrictEqual(Object.keys(de).sort(), Object.keys(en).sort());
  const source = fs.readFileSync(path.join(root, 'main.js'), 'utf8');
  const directKeys = [...source.matchAll(/this\.t\('([^']+)'/g)].map(match => match[1]);
  const omletSource = fs.readFileSync(path.join(root, 'lib/omlet.js'), 'utf8');
  const omletKeys = [...omletSource.matchAll(/key:\s*'(ui[A-Za-z]+)'/g)].map(match => match[1]);
  for (const key of new Set([...directKeys, ...omletKeys])) {
    assert.ok(de[key], `German translation missing for ${key}`);
    assert.ok(en[key], `English translation missing for ${key}`);
  }
  const dynamicKeys = [
    'uiModelLoadedYes', 'uiModelLoadedNo', 'uiWifiConnected', 'uiWifiDisconnected',
    'uiPowerBattery', 'uiPowerMains', 'uiCountAllInside', 'uiCountNotAllInside',
    'backendLocal', 'backendBlablador'
  ];
  for (const key of dynamicKeys) {
    assert.ok(de[key] && en[key], `translation missing for ${key}`);
  }
});

test('jsonConfig static texts and visible counting fields are complete', () => {
  const refs = [];
  const visit = value => {
    if (Array.isArray(value)) {
      value.forEach(visit);
    } else if (value && typeof value === 'object') {
      for (const key of ['label', 'text', 'tooltip', 'validatorErrorText']) {
        if (typeof value[key] === 'string' && value[key]) refs.push(value[key]);
      }
      Object.values(value).forEach(visit);
    }
  };
  visit(config);
  for (const ref of refs) {
    assert.ok(de[ref] && en[ref], `config translation missing for ${ref}`);
  }
  const model = config.items.tabModel.items;
  for (const key of ['countingBackend', 'modelPath', 'autoDownloadModel', 'modelUrl', 'blabladorApiKey',
    'blabladorModel', 'blabladorBaseUrl', 'blabladorMaxRequestsPerMin']) {
    assert.ok(model[key], `${key} must stay present`);
    assert.strictEqual(model[key].hidden, undefined, `${key} must remain visible regardless of counting method`);
  }
  for (const key of ['_iCountHint', '_iModelStatusHint', '_iDoorManualHint', '_iDoorConfigSourceHint',
    '_iAutomationModeHint', '_iDoorRulesSafetyHint', '_iPrecloseHint', '_iFeederConfigHint', '_iNotificationsHint']) {
    const found = Object.values(config.items).some(tab => tab.items && tab.items[key] && tab.items[key].type === 'staticText');
    assert.ok(found, `${key} must provide a persistent visible hint`);
  }
  const door = config.items.tabDoor.items;
  for (const key of ['omlet_doortimeopen', 'omlet_doortimeclose']) {
    assert.strictEqual(door[key].placeholder, undefined, 'admin jsonConfig rejects placeholder on state items');
    assert.match(JSON.stringify(door[key].label), /HH:MM/);
  }
  for (const key of ['omlet_LightLevelopen', 'omlet_LightLevelclose']) {
    assert.strictEqual(door[key].control, 'number');
    assert.strictEqual(door[key].min, 0);
    assert.strictEqual(door[key].max, 100);
  }
  for (const key of ['omlet_Delayopen', 'omlet_Delayclose']) {
    assert.strictEqual(door[key].control, 'number');
    assert.strictEqual(door[key].min, 0);
    assert.strictEqual(door[key].max, 3600);
  }
  const feeder = config.items.tabFeeder.items;
  assert.strictEqual(feeder.omletFeeder_mode.control, 'select');
  assert.deepStrictEqual(feeder.omletFeeder_mode.options.map(option => option.value), ['time', 'light']);
});

test('dark-mode and responsive UI styles are theme-aware', () => {
  const { UI_STYLE, uiWrap } = require('../lib/ui-html');
  assert.match(UI_STYLE, /body:has\(\.iob-ani-theme-dark\)/);
  assert.match(UI_STYLE, /max-width:520px/);
  assert.match(UI_STYLE, /max-width:100%/);
  assert.match(UI_STYLE, /@media \(max-width:480px\)/);
  assert.match(UI_STYLE, /\.hk-disclosure>summary:focus-visible/);
  assert.match(uiWrap('<div>test</div>'), /class="hk-ui"/);
});

test('missing count is a neutral state instead of a false alarm', async () => {
  const adapter = makeAdapter('en', { targetCount: 6 }, { 'info.count': null, 'info.lastCheck': null });
  await adapter.updateCountDisplay();
  const html = adapter.writes['info.countHtml'];
  assert.match(html, /No check yet/);
  assert.match(html, /hk-text-neutral/);
  assert.doesNotMatch(html, /Not all chickens inside/);
  assert.match(html, /Last check: -/);

  adapter.states['info.count'] = 3;
  adapter.states['info.lastCheck'] = '2026-12-27T20:00:00.000Z';
  await adapter.updateCountDisplay();
  const mismatch = adapter.writes['info.countHtml'];
  assert.match(mismatch, /Not all chickens inside/);
  assert.match(mismatch, /hk-text-danger/);
});

test('model status separates active counting, local model and empty metrics', async () => {
  const adapter = makeAdapter('en', { countingBackend: 'blablador' }, {
    'info.modelLoaded': true,
    'info.modelVersion': 'Blablador · alias-qwen4-35b',
    'info.recognitionRate': 0,
    'info.vlmAgreementRate': 0,
    'info.evaluationCount': 0
  });
  await adapter.updateModelStatusHtml();
  const html = adapter.writes['info.modelStatusHtml'];
  assert.match(html, /Active counting: Blablador VLM API/);
  assert.match(html, /Local ONNX model/);
  assert.match(html, /Local model loaded/);
  assert.match(html, /No comparison measurements yet/);
  assert.doesNotMatch(html, /0 %/);
  assert.match(html, /Comparison metrics/);
});

test('unknown Omlet values stay unknown and details use accessible disclosure', async () => {
  const adapter = makeAdapter('en', {}, {
    'omlet.doorstate': '',
    'omlet.light': '',
    'omlet.connected': '',
    'omlet.battery': '',
    'omlet.powersource': ''
  });
  await adapter.updateOmletCardHtml();
  const html = adapter.writes['info.omletCardHtml'];
  assert.match(html, />Unknown</);
  assert.match(html, /Light unknown/);
  assert.match(html, /Wi-Fi status unknown/);
  assert.match(html, /Power source unknown/);
  assert.match(html, /Battery level unknown/);
  assert.match(html, /No door events yet/);
  assert.doesNotMatch(html, />Light off</);
  assert.match(html, /max-width:520px/);

  await adapter.updateOmletDetailsHtml();
  const details = adapter.writes['info.omletDetailsHtml'];
  assert.match(details, /<details class="hk-disclosure">/);
  assert.match(details, /<summary>Device details<\/summary>/);
  assert.match(details, /No device details available/);
  assert.doesNotMatch(details, /title="/);
});

test('door intermediate states do not count as a close and reopening aborts a manual-close cycle', async () => {
  const adapter = makeAdapter('de', {
    automationMode: 'adapter',
    doorStateId: 'huehnerkamera.0.omlet.doorstate'
  }, { 'info.manualClosedDay': '' });
  const cycles = [];
  adapter.recordDoorEvent = async () => {};
  adapter.updateAutomationStatus = async () => {};
  adapter.isManualDoorClose = async () => true;
  adapter.runCycle = async (...args) => { cycles.push(args); };
  adapter._lastDoorState = 'closed';

  await adapter.onStateChange('huehnerkamera.0.omlet.doorstate', { val: 'closepending', ack: true });
  await adapter.onStateChange('huehnerkamera.0.omlet.doorstate', { val: 'stopping', ack: true });
  await adapter.onStateChange('huehnerkamera.0.omlet.doorstate', { val: 'closed', ack: true });
  assert.strictEqual(adapter._lastDoorState, 'closed');
  assert.strictEqual(cycles.length, 0, 'closed after intermediate states must not start a check cycle');
  assert.strictEqual(adapter._manualClosedDay, '');

  adapter._cycleToken = {};
  adapter._cycleManualClose = true;
  adapter._lastDoorState = 'closed';
  await adapter.onStateChange('huehnerkamera.0.omlet.doorstate', { val: 'open', ack: true });
  assert.strictEqual(adapter._lastDoorState, 'open');
  assert.strictEqual(adapter._cycleToken, null);
  assert.strictEqual(adapter.writes['info.status'], 'idle');
});

test('manual-close guard overrides green readiness in the automation badge', async () => {
  const adapter = makeAdapter('en', { automationMode: 'adapter' }, {
    'info.count': 4,
    'info.lastCheck': '2026-12-27T20:00:00.000Z',
    'info.precloseStatus': 'idle',
    'info.lightLevelSummary': '0 % · Omlet (built-in)',
    'info.lastDoorOpen': '27.12.2026 21:13',
    'info.lastDoorClose': '27.12.2026 21:14'
  });
  adapter._manualClosedDay = adapter.todayKey();
  adapter._lastDoorState = 'closed';
  await adapter.updateAutomationStatus();
  const html = adapter.writes['info.automationCardHtml'];
  assert.match(html, /Manually paused/);
  assert.match(html, /hk-badge-warn/);
  assert.match(html, /Manually closed today/);
  assert.doesNotMatch(html, /Status: ready/);
  assert.match(adapter.writes['info.nextAction'], /door stays closed/);
});

test('German status cards use localized labels and localized empty-state text', async () => {
  const adapter = makeAdapter('de', { automationMode: 'adapter' }, {
    'info.modelLoaded': false,
    'info.modelVersion': 'Lokal (kein Modell)',
    'info.evaluationCount': 0
  });
  adapter._manualClosedDay = adapter.todayKey();
  adapter._lastDoorState = 'closed';
  await adapter.updateAutomationStatus();
  assert.match(adapter.writes['info.automationCardHtml'], /Manuell pausiert/);
  assert.match(adapter.writes['info.countHtml'], /Noch keine Prüfung/);
  assert.match(adapter.writes['info.modelStatusHtml'], /Aktive Zählung: Lokales ONNX-Modell/);
});

test('waitForDoorClosed waits until door is closed and optional light is off', async () => {
  const adapter = makeAdapter('de', {
    doorStateId: 'huehnerkamera.0.omlet.doorstate',
    lightControlId: 'huehnerkamera.0.omlet.light'
  });
  const sequence = [
    { door: 'open', light: true },
    { door: 'closepending', light: true },
    { door: 'closed', light: true },
    { door: 'closed', light: false }
  ];
  let index = 0;
  adapter.getAnyStateAsync = async id => {
    const entry = sequence[Math.min(index, sequence.length - 1)];
    if (id.endsWith('doorstate')) return { val: entry.door };
    if (id.endsWith('light')) return { val: entry.light };
    return null;
  };
  adapter.sleep = async () => { index++; };
  const result = await adapter.waitForDoorClosed({ requireLightOff: true, timeoutMs: 10000 });
  assert.deepStrictEqual(result, { ok: true, doorState: 'closed', lightOff: true });
  assert.strictEqual(index, 3);

  const openAdapter = makeAdapter('de', {
    doorStateId: 'huehnerkamera.0.omlet.doorstate'
  });
  openAdapter.getAnyStateAsync = async () => ({ val: 'open' });
  openAdapter.sleep = async () => {};
  const timedOut = await openAdapter.waitForDoorClosed({ timeoutMs: 0 });
  assert.strictEqual(timedOut.ok, false);
  assert.strictEqual(timedOut.doorState, 'open');
});
