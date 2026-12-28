'use strict';

const test = require('node:test');
const assert = require('node:assert');
const { OmletController, validateOmletValue } = require('../lib/omlet');
const { translate } = require('../lib/ui-i18n');

function makeController() {
  const writes = [];
  const states = {
    'huehnerkamera.0.omlet.doortimeopen': '25:00',
    '0_userdata.0.omlet.Lotta.doortimeopen': '06:30'
  };
  const adapter = {
    namespace: 'huehnerkamera.0',
    config: { omletEnabled: true, omletToken: 'dummy' },
    log: { info() {}, warn() {}, error() {}, debug() {} },
    t: (key, params) => translate('en', key, params),
    async getStateAsync(id) {
      return Object.prototype.hasOwnProperty.call(states, id) ? { val: states[id] } : null;
    },
    async setStateAsync(id, state) {
      states[id] = state.val;
      writes.push({ id, val: state.val, ack: state.ack });
    },
    async updateLastErrorHtml() {}
  };
  const controller = new OmletController(adapter);
  controller.autodoorBase = '0_userdata.0.omlet.Lotta';
  controller.devices.set('device-1', { device: { deviceId: 'device-1' }, base: controller.autodoorBase, type: 'autodoor' });
  let refreshes = 0;
  controller.refreshDevice = async () => {
    refreshes++;
    return null;
  };
  return { controller, states, writes, refreshes: () => refreshes };
}

test('door times and modes are validated', () => {
  assert.deepStrictEqual(validateOmletValue('autodoor', 'doortimeopen', '06:30'), { ok: true, value: '06:30' });
  assert.strictEqual(validateOmletValue('autodoor', 'doortimeclose', '24:00').ok, false);
  assert.strictEqual(validateOmletValue('autodoor', 'doortimeclose', '7:00').ok, false);
  assert.strictEqual(validateOmletValue('autodoor', 'doormode', '').ok, false);
  assert.deepStrictEqual(validateOmletValue('autodoor', 'doormode', 'manual'), { ok: true, value: 'manual' });
  assert.strictEqual(validateOmletValue('autodoor', 'doormodeopen', 'invalid').ok, false);
});

test('boolean door, light, stop and refresh values keep their truthiness', () => {
  for (const suffix of ['door', 'light', 'doorstop', 'refresh']) {
    assert.deepStrictEqual(validateOmletValue('autodoor', suffix, true), { ok: true, value: true });
    assert.deepStrictEqual(validateOmletValue('autodoor', suffix, false), { ok: true, value: false });
    assert.deepStrictEqual(validateOmletValue('autodoor', suffix, 'true'), { ok: true, value: true });
    assert.deepStrictEqual(validateOmletValue('autodoor', suffix, 'false'), { ok: true, value: false });
    assert.strictEqual(validateOmletValue('autodoor', suffix, 'vielleicht').ok, false);
  }
});

test('door light levels and delays enforce numeric ranges', () => {
  assert.deepStrictEqual(validateOmletValue('autodoor', 'LightLevelopen', '42'), { ok: true, value: 42 });
  assert.strictEqual(validateOmletValue('autodoor', 'LightLevelopen', '').ok, false);
  assert.strictEqual(validateOmletValue('autodoor', 'LightLevelclose', 101).ok, false);
  assert.strictEqual(validateOmletValue('autodoor', 'Delayopen', -1).ok, false);
  assert.strictEqual(validateOmletValue('autodoor', 'Delayclose', 3601).ok, false);
  assert.deepStrictEqual(validateOmletValue('autodoor', 'Delayclose', '15'), { ok: true, value: 15 });
});

test('feeder mode, times and light levels are validated', () => {
  assert.deepStrictEqual(validateOmletValue('feeder', 'mode', 'time'), { ok: true, value: 'time' });
  assert.deepStrictEqual(validateOmletValue('feeder', 'mode', 'light'), { ok: true, value: 'light' });
  assert.strictEqual(validateOmletValue('feeder', 'mode', 'manual').ok, false);
  assert.strictEqual(validateOmletValue('feeder', 'opentime3', '25:10').ok, false);
  assert.deepStrictEqual(validateOmletValue('feeder', 'closetime4', '18:45'), { ok: true, value: '18:45' });
  assert.strictEqual(validateOmletValue('feeder', 'openlightlevel', 101).ok, false);
  assert.deepStrictEqual(validateOmletValue('feeder', 'closelightlevel', '25'), { ok: true, value: 25 });
});

test('invalid mirror writes are rejected and restored without reaching the device base', async () => {
  const fixture = makeController();
  await fixture.controller.forwardMirrorWrite('huehnerkamera.0.omlet.doortimeopen', { val: '25:00', ack: false });
  assert.strictEqual(fixture.states['0_userdata.0.omlet.Lotta.doortimeopen'], '06:30');
  assert.ok(!fixture.writes.some(write => write.id.startsWith('0_userdata.0.omlet.Lotta.')));
  assert.strictEqual(fixture.states['huehnerkamera.0.omlet.doortimeopen'], '06:30');
  assert.match(fixture.states['info.lastError'], /Invalid time: 25:00/);
  assert.strictEqual(fixture.refreshes(), 1);
});

test('valid mirror writes are forwarded to the device base', async () => {
  const fixture = makeController();
  await fixture.controller.forwardMirrorWrite('huehnerkamera.0.omlet.doortimeopen', { val: '07:15', ack: false });
  assert.strictEqual(fixture.states['0_userdata.0.omlet.Lotta.doortimeopen'], '07:15');
  assert.ok(fixture.writes.some(write => write.id === '0_userdata.0.omlet.Lotta.doortimeopen' && write.val === '07:15'));
  assert.strictEqual(fixture.states['huehnerkamera.0.omlet.doortimeopen'], '07:15');
});

test('door commands are skipped while pending or when already in target state', async () => {
  const fixture = makeController();
  const posts = [];
  let doorState = 'closepending';
  fixture.controller.apiGet = async () => ({
    deviceId: 'device-1',
    name: "Lotta's autodoor",
    state: { door: { state: doorState } },
    actions: [
      { actionName: 'open', url: '/device/device-1/action/open' },
      { actionName: 'close', url: '/device/device-1/action/close' }
    ]
  });
  fixture.controller.apiPost = async url => { posts.push(url); };

  assert.strictEqual(await fixture.controller.doDeviceAction('device-1', 'open'), false);
  assert.deepStrictEqual(posts, []);

  doorState = 'closed';
  assert.strictEqual(await fixture.controller.doDeviceAction('device-1', 'close'), true);
  assert.deepStrictEqual(posts, []);

  assert.strictEqual(await fixture.controller.doDeviceAction('device-1', 'open'), true);
  assert.deepStrictEqual(posts, ['/device/device-1/action/open']);

  doorState = 'open';
  assert.strictEqual(await fixture.controller.doDeviceAction('device-1', 'open'), true);
  assert.deepStrictEqual(posts, ['/device/device-1/action/open']);
});

test('light commands are skipped while pending or when already in target state', async () => {
  const fixture = makeController();
  const posts = [];
  let lightState = 'onpending';
  fixture.controller.apiGet = async () => ({
    deviceId: 'device-1',
    name: "Lotta's autodoor",
    state: { door: { state: 'closed' }, light: { state: lightState } },
    actions: [
      { actionName: 'on', url: '/device/device-1/action/on' },
      { actionName: 'off', url: '/device/device-1/action/off' }
    ]
  });
  fixture.controller.apiPost = async url => { posts.push(url); };

  assert.strictEqual(await fixture.controller.doDeviceAction('device-1', 'on'), false);
  assert.deepStrictEqual(posts, []);

  lightState = 'off';
  assert.strictEqual(await fixture.controller.doDeviceAction('device-1', 'off'), true);
  assert.deepStrictEqual(posts, []);

  assert.strictEqual(await fixture.controller.doDeviceAction('device-1', 'on'), true);
  assert.deepStrictEqual(posts, ['/device/device-1/action/on']);

  lightState = 'on';
  assert.strictEqual(await fixture.controller.doDeviceAction('device-1', 'on'), true);
  assert.deepStrictEqual(posts, ['/device/device-1/action/on']);
});

test('door mirror writes forward the actual boolean value instead of undefined', async () => {
  const fixture = makeController();
  fixture.states['0_userdata.0.omlet.Lotta.door'] = false;
  await fixture.controller.forwardMirrorWrite('huehnerkamera.0.omlet.door', { val: true, ack: false });
  assert.strictEqual(fixture.states['0_userdata.0.omlet.Lotta.door'], true);
  assert.ok(fixture.writes.some(write => write.id === '0_userdata.0.omlet.Lotta.door' && write.val === true && write.ack === false));
  assert.strictEqual(fixture.states['huehnerkamera.0.omlet.door'], true);

  await fixture.controller.forwardMirrorWrite('huehnerkamera.0.omlet.door', { val: false, ack: false });
  assert.strictEqual(fixture.states['0_userdata.0.omlet.Lotta.door'], false);
  assert.ok(fixture.writes.some(write => write.id === '0_userdata.0.omlet.Lotta.door' && write.val === false && write.ack === false));
});
