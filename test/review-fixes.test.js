'use strict';

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const crypto = require('node:crypto');
const { EventEmitter } = require('node:events');
const Module = require('node:module');

const root = path.join(__dirname, '..');

// --- Digest functional test against a local server ---
const { fetchWithDigest } = require('../lib/digest');
const { fetchSnapshot } = require('../lib/camera');
const { parseDetections } = require('../lib/detector');
const { OmletController } = require('../lib/omlet');

function md5(v) {
  return crypto.createHash('md5').update(v, 'utf8').digest('hex');
}

test('fetchWithDigest authenticates against a real Digest challenge and returns body', async () => {
  const nonce = 'abcdef123456';
  const realm = 'testrealm';
  const user = 'cam';
  const pass = 'secret';
  const server = http.createServer((req, res) => {
    const auth = req.headers.authorization;
    if (!auth) {
      res.writeHead(401, { 'WWW-Authenticate': `Digest realm="${realm}", nonce="${nonce}", qop="auth"` });
      res.end('unauthorized');
      return;
    }
    const get = k => {
      const m = new RegExp(`(?:^|[,\\s])${k}="?([^",]+)"?`).exec(auth.slice(7));
      return m ? m[1] : '';
    };
    const ha1 = md5(`${user}:${realm}:${pass}`);
    const ha2 = md5(`GET:${get('uri')}`);
    const expected = md5(`${ha1}:${nonce}:${get('nc')}:${get('cnonce')}:auth:${ha2}`);
    if (get('response') === expected) {
      res.writeHead(200, { 'Content-Type': 'image/jpeg' });
      res.end(Buffer.from([0xff, 0xd8, 0xff, 0xd9]));
    } else {
      res.writeHead(401, { 'WWW-Authenticate': `Digest realm="${realm}", nonce="${nonce}"` });
      res.end('bad digest');
    }
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;
  try {
    const body = await fetchWithDigest({
      host: '127.0.0.1',
      port,
      path: '/ISAPI/Streaming/channels/101/picture',
      username: user,
      password: pass,
      timeoutMs: 2000
    });
    assert.deepStrictEqual([...body], [0xff, 0xd8, 0xff, 0xd9]);
  } finally {
    await new Promise(resolve => server.close(resolve));
  }
});

test('fetchWithDigest rejects oversized responses', async () => {
  const server = http.createServer((req, res) => {
    res.writeHead(200);
    res.end(Buffer.alloc(2048));
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;
  try {
    await assert.rejects(
      () =>
        fetchWithDigest({
          host: '127.0.0.1',
          port,
          path: '/big',
          username: 'a',
          password: 'b',
          timeoutMs: 2000,
          maxBytes: 1000
        }),
      /zu groß/
    );
  } finally {
    await new Promise(resolve => server.close(resolve));
  }
});

test('fetchSnapshot rejects invalid channel', async () => {
  await assert.rejects(() => fetchSnapshot({ host: '127.0.0.1', channel: '../evil' }), /Ungültiger Kamera-Kanal/);
});

test('parseDetections rejects ambiguous square output dims', () => {
  assert.throws(
    () => parseDetections({ dims: [1, 8, 8], data: new Float32Array(64) }),
    /Mehrdeutige Modell-Ausgabedimensionen/
  );
});

// --- Omlet feeder door watcher must not trigger door open/close ---
test('Omlet processWatch ignores feeder door writes for device actions', async () => {
  const adapter = new EventEmitter();
  adapter.namespace = 'huehnerkamera.0';
  adapter.config = { omletEnabled: true, omletToken: 'x' };
  adapter.log = { info() {}, warn() {}, error() {}, debug() {} };
  const omlet = new OmletController(adapter);
  let actions = 0;
  let refreshes = 0;
  omlet.doDeviceAction = async () => {
    actions++;
    return true;
  };
  omlet.refreshDevice = async () => {
    refreshes++;
    return null;
  };
  await omlet.processWatch({ deviceId: 'f1', name: 'Feeder' }, 'huehnerkamera.0.omlet.feeder', 'feeder', 'door', true);
  assert.strictEqual(actions, 0);
  assert.strictEqual(refreshes, 1);
  await omlet.processWatch({ deviceId: 'd1', name: 'Door' }, 'huehnerkamera.0.omlet.tuer', 'autodoor', 'door', true);
  assert.strictEqual(actions, 1);
});

// --- Adapter instance tests with fake ioBroker core ---
class FakeAdapter extends EventEmitter {
  constructor() {
    super();
    this.namespace = 'huehnerkamera.0';
    this.config = {};
    this.log = { info() {}, warn() {}, error() {}, debug() {} };
    this.states = {};
  }
  async getStateAsync(id) {
    const key = id.replace(/^huehnerkamera\.0\./, '');
    return Object.prototype.hasOwnProperty.call(this.states, key) ? { val: this.states[key] } : null;
  }
  async setStateAsync(id, state) {
    const key = id.replace(/^huehnerkamera\.0\./, '');
    this.states[key] = state.val;
  }
  setState(id, state) {
    return this.setStateAsync(id, state);
  }
  subscribeStates() {}
  unsubscribeStates() {}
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

function makeAdapter(cfg = {}, states = {}) {
  const adapter = factory({});
  adapter._language = 'de';
  adapter.config = { targetCount: 6, automationMode: 'manual', omletEnabled: false, ...cfg };
  adapter.states = { ...states };
  return adapter;
}

test('waitForDoorClosed does not treat unknown light state as off', async () => {
  const adapter = makeAdapter({ doorStateId: 'huehnerkamera.0.omlet.doorstate', lightControlId: 'huehnerkamera.0.omlet.light' });
  adapter.getAnyStateAsync = async id => {
    if (id.endsWith('doorstate')) return { val: 'closed' };
    if (id.endsWith('light')) return { val: '' };
    return null;
  };
  adapter.sleep = async () => {};
  const result = await adapter.waitForDoorClosed({ requireLightOff: true, timeoutMs: 0 });
  assert.strictEqual(result.ok, false);
  assert.strictEqual(result.lightOff, false);
});

test('dataset pruning removes matching label files', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hk-prune-'));
  try {
    const adapter = makeAdapter({ datasetKeepDays: 1, datasetMaxMB: 0 });
    adapter._instanceDir = dir;
    const dirs = adapter.getDatasetDirs();
    fs.mkdirSync(dirs.images, { recursive: true });
    fs.mkdirSync(dirs.labels, { recursive: true });
    const old = new Date(Date.now() - 5 * 86400000);
    const img = path.join(dirs.images, 'snapshot_old.jpg');
    const lbl = path.join(dirs.labels, 'snapshot_old.txt');
    fs.writeFileSync(img, 'x');
    fs.writeFileSync(lbl, '0 0.5 0.5 0.1 0.1\n');
    fs.utimesSync(img, old, old);
    await adapter.pruneDataset(dirs.images);
    assert.strictEqual(fs.existsSync(img), false);
    assert.strictEqual(fs.existsSync(lbl), false);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('autoLabelSnapshot skips existing labels and filters malformed boxes', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hk-autolabel-'));
  try {
    const adapter = makeAdapter({ blabladorApiKey: 'test-key' });
    adapter._instanceDir = dir;
    const dirs = adapter.getDatasetDirs();
    fs.mkdirSync(dirs.labels, { recursive: true });
    adapter.updateLabeledCount = async () => 0;
    adapter.callBlablador = async () => ({
      count: 2,
      boxes: [[0, 0, 500, 500], ['NaN', 0, 10, 10], [100, 100, 300, 300]],
      model: 'x'
    });
    const img = path.join(dirs.images, 'snapshot_a.jpg');
    const label = path.join(dirs.labels, 'snapshot_a.txt');
    const res = await adapter.autoLabelSnapshot(img, Buffer.from('x'));
    assert.strictEqual(res.count, 2);
    const lines = fs.readFileSync(label, 'utf8').trim().split('\n');
    assert.strictEqual(lines.length, 2);
    assert.ok(lines.every(l => !l.includes('NaN')));
    // existing label must not be overwritten
    fs.writeFileSync(label, '0 0.1 0.1 0.1 0.1\n');
    await adapter.autoLabelSnapshot(img, Buffer.from('x'));
    assert.strictEqual(fs.readFileSync(label, 'utf8'), '0 0.1 0.1 0.1 0.1\n');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
