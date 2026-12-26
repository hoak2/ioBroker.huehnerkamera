'use strict';

/*
 * ioBroker.huehnerkamera
 *
 * Beobachtet den Türstatus einer Omlet-Autodoor (bzw. eines beliebigen
 * Fremd-Datenpunkts), holt nach dem Schließen einen Snapshot der Stallkamera,
 * zählt Hühner per lokalem YOLO-ONNX-Modell, alarmiert per Telegram und kann
 * bei fehlenden Hühnern mit Licht + erneutem Öffnen nachhelfen.
 */

const fs = require('node:fs');
const path = require('node:path');
const utils = require('@iobroker/adapter-core');
const { fetchSnapshot } = require('./lib/camera');
const { ChickenDetector } = require('./lib/detector');

const STATE_DEFINITIONS = {
  'info.connection': {
    name: 'Kamera verbunden',
    type: 'boolean',
    role: 'indicator.connected',
    read: true,
    write: false
  },
  'info.status': {
    name: 'Prüfstatus',
    type: 'string',
    role: 'text',
    read: true,
    write: false
  },
  'info.count': {
    name: 'Gezählte Hühner',
    type: 'number',
    role: 'value',
    read: true,
    write: false
  },
  'info.allInside': {
    name: 'Alle Hühner im Stall',
    type: 'boolean',
    role: 'indicator',
    read: true,
    write: false
  },
  'info.modelLoaded': {
    name: 'Zählmodell geladen',
    type: 'boolean',
    role: 'indicator',
    read: true,
    write: false
  },
  'info.lastCheck': {
    name: 'Letzte Zählung',
    type: 'string',
    role: 'text',
    read: true,
    write: false
  },
  'info.lastSnapshot': {
    name: 'Letzter Snapshot (Pfad)',
    type: 'string',
    role: 'text',
    read: true,
    write: false
  },
  'info.lastError': {
    name: 'Letzter Fehler',
    type: 'string',
    role: 'text',
    read: true,
    write: false
  },
  'control.checkNow': {
    name: 'Jetzt prüfen',
    type: 'boolean',
    role: 'button',
    read: true,
    write: true
  }
};

const INITIAL_VALUES = {
  'info.connection': false,
  'info.status': 'idle',
  'info.count': 0,
  'info.allInside': false,
  'info.modelLoaded': false,
  'info.lastCheck': '',
  'info.lastSnapshot': '',
  'info.lastError': '',
  'control.checkNow': false
};

class Huehnerkamera extends utils.Adapter {
  /**
   * @param {Partial<utils.AdapterOptions>} [options] - Adapter options
   */
  constructor(options = {}) {
    super({
      ...options,
      name: 'huehnerkamera'
    });
    this.on('ready', this.onReady.bind(this));
    this.on('stateChange', this.onStateChange.bind(this));
    this.on('unload', this.onUnload.bind(this));

    this._timers = new Set();
    this._cycleToken = null;
    this._lastDoorState = null;
    this._expectedCloseUntil = 0;
    this._doorOpenedByAdapter = false;
    this._detector = null;
    this._instanceDir = '';
    this._modelPath = '';
    this._shuttingDown = false;
  }

  async onReady() {
    this._instanceDir = utils.getAbsoluteInstanceDataDir(this);
    await this.ensureStates();
    await this.loadDetector();

    const doorStateId = String(this.config.doorStateId || '').trim();
    if (doorStateId) {
      try {
        const current = await this.getForeignStateAsync(doorStateId);
        this._lastDoorState =
          current && current.val !== undefined && current.val !== null ? String(current.val).toLowerCase() : null;
        this.subscribeForeignStates(doorStateId);
        this.log.info(`Überwache Türstatus ${doorStateId} (aktuell: ${this._lastDoorState ?? 'unbekannt'})`);
      } catch (err) {
        this.log.warn(`Türstatus ${doorStateId} konnte nicht gelesen werden: ${err.message}`);
        this.subscribeForeignStates(doorStateId);
      }
    } else {
      this.log.warn('Kein Tür-Datenpunkt konfiguriert – Prüfung nur manuell über control.checkNow möglich');
    }

    this.subscribeStates('control.checkNow');
    await this.setStatus('idle');
    this.log.info('Hühnerkamera-Adapter gestartet');
  }

  async ensureStates() {
    for (const [id, common] of Object.entries(STATE_DEFINITIONS)) {
      await this.setObjectNotExistsAsync(id, {
        type: 'state',
        common,
        native: {}
      });
      const existing = await this.getStateAsync(id);
      if (existing === null || existing === undefined) {
        await this.setStateAsync(id, { val: INITIAL_VALUES[id], ack: true });
      }
    }
  }

  async loadDetector() {
    const configured = String(this.config.modelPath || '').trim();
    this._modelPath = configured || path.join(this._instanceDir, 'model.onnx');
    await this.setStateAsync('info.modelLoaded', { val: false, ack: true });

    if (!fs.existsSync(this._modelPath)) {
      this.log.warn(
        `Kein ONNX-Modell gefunden unter ${this._modelPath} – Snapshots funktionieren, die Zählung bleibt deaktiviert`
      );
      return;
    }

    try {
      this._detector = await ChickenDetector.create({
        modelPath: this._modelPath,
        inputSize: Math.round(this.num('modelInputSize', 640)),
        confThreshold: this.num('confThreshold', 0.35),
        iouThreshold: this.num('iouThreshold', 0.45)
      });
      await this.setStateAsync('info.modelLoaded', { val: true, ack: true });
      this.log.info(`Zählmodell geladen: ${this._modelPath}`);
    } catch (err) {
      this._detector = null;
      this.log.error(`Zählmodell konnte nicht geladen werden: ${err.message}`);
      await this.setStateAsync('info.lastError', { val: `Modellfehler: ${err.message}`, ack: true });
    }
  }

  /**
   * @param {string} id - State ID
   * @param {ioBroker.State | null | undefined} state - State
   */
  onStateChange(id, state) {
    if (!state) {
      return;
    }

    if (id === `${this.namespace}.control.checkNow`) {
      if (state.ack) {
        return;
      }
      if (state.val) {
        this.setState('control.checkNow', { val: false, ack: true });
        this.log.info('Manuelle Prüfung angefordert');
        this.runCycle('manuell', { firstDelayMs: 0 }).catch(err =>
          this.log.error(`Manuelle Prüfung fehlgeschlagen: ${err.message}`)
        );
      }
      return;
    }

    const doorStateId = String(this.config.doorStateId || '').trim();
    if (doorStateId && id === doorStateId) {
      const val = String(state.val ?? '').toLowerCase();
      const prev = this._lastDoorState;
      this._lastDoorState = val;

      if (val === 'closed' && prev !== 'closed') {
        if (this._expectedCloseUntil && Date.now() <= this._expectedCloseUntil) {
          this._expectedCloseUntil = 0;
          this.log.debug('Türschluss durch eigenen Retry – kein neuer Prüfzyklus');
          return;
        }
        if (this._cycleToken) {
          this.log.info('Tür geschlossen, aber Prüfzyklus läuft bereits – ignoriert');
          return;
        }
        this.log.info('Tür wurde geschlossen – starte Prüfzyklus');
        this.runCycle('Tür geschlossen').catch(err =>
          this.log.error(`Prüfzyklus fehlgeschlagen: ${err.message}`)
        );
      }
    }
  }

  /**
   * @param {string} reason - why the cycle started
   * @param {{firstDelayMs?: number}} [opts] - options
   */
  async runCycle(reason, opts = {}) {
    if (this._cycleToken) {
      this.log.info('Prüfzyklus läuft bereits – neuer Start ignoriert');
      return;
    }
    const token = {};
    this._cycleToken = token;
    const aborted = () => this._cycleToken !== token || this._shuttingDown;

    try {
      this.log.info(`Prüfzyklus gestartet (${reason})`);
      await this.setStatus('waiting');

      const firstDelayMs =
        opts.firstDelayMs !== undefined ? opts.firstDelayMs : this.num('checkDelayMin', 3) * 60000;
      this.log.debug(`Warte ${Math.round(firstDelayMs / 1000)} s bis zur ersten Zählung`);
      await this.sleep(firstDelayMs);
      if (aborted()) {
        return;
      }

      const target = Math.max(1, Math.round(this.num('targetCount', 6)));
      let check = await this.performCheck();
      if (aborted()) {
        return;
      }

      if (!check.ok) {
        await this.finishFailed(check.error || 'Prüfung fehlgeschlagen', check);
        return;
      }
      if (check.count === target) {
        await this.finishSuccess(check);
        return;
      }
      if (check.count > target) {
        await this.finishFailed(`Zählung unplausibel: ${check.count} erkannt, Sollzahl ist ${target}`, check);
        return;
      }

      // Zu wenige Hühner erkannt
      await this.setStateAsync('info.allInside', { val: false, ack: true });

      if (!this.config.retryEnabled) {
        await this.finishFailed(`Nur ${check.count} von ${target} Hühnern im Stall`, check);
        return;
      }

      const maxRetries = Math.max(0, Math.round(this.num('maxRetries', 2)));
      const retryDelayMs = this.num('retryDelayMin', 10) * 60000;
      const lightDurationMs = this.num('lightDurationMin', 5) * 60000;
      const settleDelayMs = this.num('settleDelayMin', 2) * 60000;

      for (let attempt = 1; attempt <= maxRetries; attempt++) {
        this.log.warn(`Versuch ${attempt}/${maxRetries}: nur ${check.count} von ${target} Hühnern im Stall`);
        await this.setStatus('waiting_retry');
        await this.sleep(retryDelayMs);
        if (aborted()) {
          return;
        }

        if (!this.withinRetryWindow()) {
          await this.finishFailed(
            `Nur ${check.count} von ${target} Hühnern im Stall – Retry-Zeitfenster (${this.config.retryWindowFrom || '?'}–${this.config.retryWindowTo || '?'}) verpasst`,
            check
          );
          return;
        }

        const doorControlId = String(this.config.doorControlId || '').trim();
        if (!doorControlId) {
          await this.finishFailed('Kein Tür-Steuer-Datenpunkt konfiguriert', check);
          return;
        }

        this.log.info(`Öffne Tür und schalte Licht (Versuch ${attempt}/${maxRetries})`);
        await this.setStatus('reopening');
        await this.setControl(this.config.lightControlId, true);
        await this.setControl(doorControlId, true);
        this._doorOpenedByAdapter = true;

        await this.sleep(lightDurationMs);
        if (aborted()) {
          await this.closeDoorAndLight();
          return;
        }

        await this.setStatus('verifying');
        await this.closeDoorAndLight();
        await this.sleep(settleDelayMs);
        if (aborted()) {
          return;
        }

        check = await this.performCheck();
        if (aborted()) {
          return;
        }
        if (!check.ok) {
          await this.finishFailed(check.error || 'Prüfung fehlgeschlagen', check);
          return;
        }
        if (check.count === target) {
          await this.finishSuccess(check);
          return;
        }
        if (check.count > target) {
          await this.finishFailed(`Zählung unplausibel: ${check.count} erkannt, Sollzahl ist ${target}`, check);
          return;
        }
      }

      await this.finishFailed(
        `Nach ${maxRetries} Versuch(en) nur ${check.count ?? '?'} von ${target} Hühnern im Stall`,
        check
      );
    } catch (err) {
      this.log.error(`Fehler im Prüfzyklus: ${err.message}`);
      await this.setStateAsync('info.lastError', { val: err.message, ack: true }).catch(() => {});
      try {
        if (this._doorOpenedByAdapter) {
          await this.closeDoorAndLight();
        }
      } catch (closeErr) {
        this.log.error(`Tür konnte nach Fehler nicht geschlossen werden: ${closeErr.message}`);
      }
      await this.setStatus('failed').catch(() => {});
    } finally {
      if (this._cycleToken === token) {
        this._cycleToken = null;
      }
    }
  }

  async performCheck() {
    const host = String(this.config.cameraHost || '').trim();
    if (!host) {
      return { ok: false, error: 'Keine Kamera-IP konfiguriert', snapshotPath: '' };
    }
    try {
      const jpeg = await fetchSnapshot({
        host,
        port: Math.round(this.num('cameraPort', 80)),
        channel: String(this.config.cameraChannel || '101').trim(),
        username: String(this.config.cameraUser || ''),
        password: String(this.config.cameraPassword || ''),
        timeoutMs: Math.max(1, this.num('cameraTimeoutSec', 10)) * 1000
      });

      const snapshotPath = await this.saveSnapshot(jpeg);
      await this.setStateAsync('info.connection', { val: true, ack: true });
      await this.setStateAsync('info.lastSnapshot', { val: snapshotPath, ack: true });

      if (!this._detector) {
        const error = `Kein Zählmodell geladen (${this._modelPath || 'model.onnx'} fehlt)`;
        await this.setStateAsync('info.lastError', { val: error, ack: true });
        return { ok: false, error, snapshotPath };
      }

      const result = await this._detector.detect(jpeg);
      const target = Math.max(1, Math.round(this.num('targetCount', 6)));
      await this.setStateAsync('info.count', { val: result.count, ack: true });
      await this.setStateAsync('info.lastCheck', { val: new Date().toISOString(), ack: true });
      await this.setStateAsync('info.allInside', { val: result.count === target, ack: true });
      await this.setStateAsync('info.lastError', { val: '', ack: true });
      this.log.info(`Zählung: ${result.count} Huhn/Hühner erkannt (Soll: ${target})`);
      return { ok: true, count: result.count, snapshotPath };
    } catch (err) {
      const message = err && err.message ? err.message : String(err);
      this.log.error(`Snapshot/Prüfung fehlgeschlagen: ${message}`);
      await this.setStateAsync('info.connection', { val: false, ack: true }).catch(() => {});
      await this.setStateAsync('info.lastError', { val: message, ack: true }).catch(() => {});
      return { ok: false, error: `Snapshot/Prüfung fehlgeschlagen: ${message}`, snapshotPath: '' };
    }
  }

  async saveSnapshot(buffer) {
    await fs.promises.mkdir(this._instanceDir, { recursive: true });
    const snapshotPath = path.join(this._instanceDir, 'snapshot.jpg');
    await fs.promises.writeFile(snapshotPath, buffer);
    return snapshotPath;
  }

  async finishSuccess(check) {
    await this.setStateAsync('info.allInside', { val: true, ack: true });
    await this.setStatus('done');
    this.log.info(`Alle Hühner im Stall (${check.count} gezählt)`);
    if (this.config.notifyOnSuccess) {
      this.sendTelegram(`🐔 Alle ${check.count} Hühner sind im Stall.`, check.snapshotPath);
    }
  }

  async finishFailed(message, check) {
    await this.setStatus('failed');
    await this.setStateAsync('info.lastError', { val: message, ack: true }).catch(() => {});
    this.log.warn(message);
    this.sendTelegram(`🐔 ${message}`, check && check.snapshotPath ? check.snapshotPath : '');
  }

  async setStatus(status) {
    await this.setStateAsync('info.status', { val: status, ack: true });
  }

  async setControl(id, value) {
    const target = String(id || '').trim();
    if (!target) {
      return;
    }
    await this.setForeignStateAsync(target, { val: value, ack: false });
    this.log.debug(`Setze ${target} = ${value}`);
  }

  async closeDoorAndLight() {
    this._expectedCloseUntil = Date.now() + 120000;
    await this.setControl(this.config.doorControlId, false);
    await this.setControl(this.config.lightControlId, false);
    this._doorOpenedByAdapter = false;
    this.log.info('Tür geschlossen, Licht aus');
  }

  sendTelegram(caption, snapshotPath) {
    const instance = String(this.config.telegramInstance || 'telegram.0').trim();
    const user = String(this.config.telegramUser || '').trim();
    const payload = {};
    if (snapshotPath) {
      payload.text = snapshotPath;
      payload.caption = caption;
    } else {
      payload.text = caption;
    }
    if (user) {
      payload.user = user;
    }
    try {
      this.sendTo(instance, 'send', payload, response =>
        this.log.debug(`Telegram-Antwort von ${instance}: ${JSON.stringify(response)}`)
      );
    } catch (err) {
      this.log.warn(`Telegram-Nachricht konnte nicht gesendet werden: ${err.message}`);
    }
  }

  withinRetryWindow() {
    const from = this.parseTime(this.config.retryWindowFrom);
    const to = this.parseTime(this.config.retryWindowTo);
    if (from === null || to === null || from === to) {
      return true;
    }
    const now = new Date();
    const minutes = now.getHours() * 60 + now.getMinutes();
    if (from < to) {
      return minutes >= from && minutes <= to;
    }
    return minutes >= from || minutes <= to;
  }

  /**
   * @param {string} value - HH:MM string
   * @returns {number|null} minutes since midnight
   */
  parseTime(value) {
    const m = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(String(value || '').trim());
    if (!m) {
      return null;
    }
    return Number(m[1]) * 60 + Number(m[2]);
  }

  /**
   * @param {string} key - config key
   * @param {number} fallback - default value
   * @returns {number} numeric config value
   */
  num(key, fallback) {
    const raw = this.config[key];
    if (raw === undefined || raw === null || raw === '') {
      return fallback;
    }
    const value = Number(raw);
    return Number.isFinite(value) ? value : fallback;
  }

  /**
   * @param {number} ms - duration
   * @returns {Promise<void>} resolves after timeout or on unload
   */
  sleep(ms) {
    return new Promise(resolve => {
      const entry = { resolve };
      entry.timer = setTimeout(() => {
        this._timers.delete(entry);
        resolve();
      }, Math.max(0, ms));
      this._timers.add(entry);
    });
  }

  clearTimers() {
    for (const entry of this._timers) {
      clearTimeout(entry.timer);
      entry.resolve();
    }
    this._timers.clear();
  }

  async onUnload(callback) {
    try {
      this._shuttingDown = true;
      this._cycleToken = null;
      this.clearTimers();
      if (this._doorOpenedByAdapter) {
        try {
          await this.setControl(this.config.doorControlId, false);
          await this.setControl(this.config.lightControlId, false);
        } catch (err) {
          this.log.warn(`Tür/Licht konnten beim Beenden nicht geschlossen werden: ${err.message}`);
        }
        this._doorOpenedByAdapter = false;
      }
    } catch (err) {
      this.log.error(`Fehler beim Beenden: ${err.message}`);
    } finally {
      callback();
    }
  }
}

if (require.main !== module) {
  /**
   * @param {Partial<utils.AdapterOptions>} [options] - Adapter options
   */
  module.exports = options => new Huehnerkamera(options);
} else {
  new Huehnerkamera();
}
