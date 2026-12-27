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
const { spawn } = require('node:child_process');
const utils = require('@iobroker/adapter-core');
const { fetchSnapshot } = require('./lib/camera');
const { ChickenDetector } = require('./lib/detector');
const { countWithBlablador } = require('./lib/vlm');
const { OmletController } = require('./lib/omlet');

// Local model training is a development feature and needs a host with enough RAM.
const MIN_TRAINING_RAM_MB = 3000;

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
  'info.countHtml': {
    name: 'Erkannte Zahl (farbig, HTML)',
    type: 'string',
    role: 'html',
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
  'info.countingBackend': {
    name: 'Zählmethode',
    type: 'string',
    role: 'text',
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
  'info.modelPath': {
    name: 'Pfad des Zählmodells',
    type: 'string',
    role: 'text',
    read: true,
    write: false
  },
  'info.datasetDir': {
    name: 'Trainingsbilder-Verzeichnis',
    type: 'string',
    role: 'text',
    read: true,
    write: false
  },
  'info.datasetSizeMB': {
    name: 'Größe Trainingsbilder (MB)',
    type: 'number',
    role: 'value',
    unit: 'MB',
    read: true,
    write: false
  },
  'info.labeledCount': {
    name: 'Gelabelte Trainingsbilder',
    type: 'number',
    role: 'value',
    read: true,
    write: false
  },
  'info.lastTrainingCount': {
    name: 'Gelabelte Bilder beim letzten Training',
    type: 'number',
    role: 'value',
    read: true,
    write: false
  },
  'info.recognitionRate': {
    name: 'Erkennungsrate (Sollzahl-Treffer, %)',
    type: 'number',
    role: 'value',
    unit: '%',
    read: true,
    write: false
  },
  'info.vlmAgreementRate': {
    name: 'Übereinstimmung mit Blablador-Referenz (%)',
    type: 'number',
    role: 'value',
    unit: '%',
    read: true,
    write: false
  },
  'info.evaluationCount': {
    name: 'Prüfungen im aktuellen Modell',
    type: 'number',
    role: 'value',
    read: true,
    write: false
  },
  'info.modelVersion': {
    name: 'Aktive Modellversion',
    type: 'string',
    role: 'text',
    read: true,
    write: false
  },
  'info.metricsFile': {
    name: 'Messprotokoll (JSON)',
    type: 'string',
    role: 'text',
    read: true,
    write: false
  },
  'info.doorState': {
    name: 'Türstatus (Omlet)',
    type: 'string',
    role: 'text',
    read: true,
    write: false
  },
  'info.precloseStatus': {
    name: 'Status Türschließ-Verzögerung',
    type: 'string',
    role: 'text',
    read: true,
    write: false
  },
  'info.lightLevel': {
    name: 'Aktueller Lichtwert (Türregeln)',
    type: 'number',
    role: 'value',
    read: true,
    write: false
  },
  'info.lightLevelRaw': {
    name: 'Lichtwert Rohwert',
    type: 'number',
    role: 'value',
    read: true,
    write: false
  },
  'info.lightLevelSource': {
    name: 'Aktive Lichtquelle',
    type: 'string',
    role: 'text',
    read: true,
    write: false
  },
  'info.automationMode': {
    name: 'Aktiver Automatikmodus',
    type: 'string',
    role: 'text',
    read: true,
    write: false
  },
  'info.nextAction': {
    name: 'Nächste geplante Aktion',
    type: 'string',
    role: 'text',
    read: true,
    write: false
  },
  'info.doorHistory': {
    name: 'Letzte Türereignisse',
    type: 'string',
    role: 'text',
    read: true,
    write: false
  },
  'info.doorHistoryHtml': {
    name: 'Letzte Türereignisse (Hover)',
    type: 'string',
    role: 'html',
    read: true,
    write: false
  },
  'info.omletCardHtml': {
    name: 'Omlet-Autodoor-Karte (HTML)',
    type: 'string',
    role: 'html',
    read: true,
    write: false
  },
  'info.doorConfigNoticeHtml': {
    name: 'Hinweis zur Omlet-Konfiguration (HTML)',
    type: 'string',
    role: 'html',
    read: true,
    write: false
  },
  'info.modelStatusHtml': {
    name: 'Modellstatus (HTML)',
    type: 'string',
    role: 'html',
    read: true,
    write: false
  },
  'info.automationCardHtml': {
    name: 'Automatisierungs-Statuskarte (HTML)',
    type: 'string',
    role: 'html',
    read: true,
    write: false
  },
  'info.omletDetailsHtml': {
    name: 'Omlet-Gerätedetails (Hover)',
    type: 'string',
    role: 'html',
    read: true,
    write: false
  },
  'info.lastErrorHtml': {
    name: 'Letzter Fehler (HTML)',
    type: 'string',
    role: 'html',
    read: true,
    write: false
  },
  'info.lastDoorOpen': {
    name: 'Zuletzt geöffnet',
    type: 'string',
    role: 'text',
    read: true,
    write: false
  },
  'info.lastDoorClose': {
    name: 'Zuletzt geschlossen',
    type: 'string',
    role: 'text',
    read: true,
    write: false
  },
  'info.precloseStatusText': {
    name: 'Verzögerungsstatus (Text)',
    type: 'string',
    role: 'text',
    read: true,
    write: false
  },
  'info.lightLevelSummary': {
    name: 'Lichtwert (Zusammenfassung)',
    type: 'string',
    role: 'text',
    read: true,
    write: false
  },
  'info.omletModesSaved': {
    name: 'Gespeicherte Omlet-Türmodi',
    type: 'string',
    role: 'text',
    read: true,
    write: false
  },
  'info.manualClosedDay': {
    name: 'Manuell geschlossen am (Tag)',
    type: 'string',
    role: 'text',
    read: true,
    write: false
  },
  'info.trainingActive': {
    name: 'Modell-Training läuft',
    type: 'boolean',
    role: 'indicator',
    read: true,
    write: false
  },
  'info.trainingSetupActive': {
    name: 'Trainingsumgebung wird eingerichtet',
    type: 'boolean',
    role: 'indicator',
    read: true,
    write: false
  },
  'control.installTrainingDeps': {
    name: 'Trainingsumgebung einrichten',
    type: 'boolean',
    role: 'button',
    read: true,
    write: true
  },
  'control.checkNow': {
    name: 'Jetzt prüfen',
    type: 'boolean',
    role: 'button',
    read: true,
    write: true
  },
  'control.updateModel': {
    name: 'Zählmodell aktualisieren',
    type: 'boolean',
    role: 'button',
    read: true,
    write: true
  },
  'control.trainModel': {
    name: 'Modell trainieren',
    type: 'boolean',
    role: 'button',
    read: true,
    write: true
  },
  'control.door': {
    name: 'Tür steuern (true = auf)',
    type: 'boolean',
    role: 'switch',
    read: true,
    write: true
  },
  'control.light': {
    name: 'Licht steuern (true = an)',
    type: 'boolean',
    role: 'switch',
    read: true,
    write: true
  },
  'control.doorAutoMode': {
    name: 'Tür-Automatikmodus',
    type: 'string',
    role: 'text',
    read: true,
    write: true,
    states: {
      auto: 'Automatik (Regeln)',
      force_open: 'Dauer offen',
      force_close: 'Dauer zu',
      hold_open: 'Offen halten'
    }
  }
};

const INITIAL_VALUES = {
  'info.connection': false,
  'info.status': 'idle',
  'info.count': 0,
  'info.countHtml': '',
  'info.allInside': false,
  'info.modelLoaded': false,
  'info.countingBackend': 'local',
  'info.lastCheck': '',
  'info.lastSnapshot': '',
  'info.lastError': '',
  'info.modelPath': '',
  'info.datasetDir': '',
  'info.datasetSizeMB': 0,
  'info.labeledCount': 0,
  'info.lastTrainingCount': 0,
  'info.recognitionRate': 0,
  'info.vlmAgreementRate': 0,
  'info.evaluationCount': 0,
  'info.modelVersion': '',
  'info.metricsFile': '',
  'info.doorState': '',
  'info.precloseStatus': 'idle',
  'info.trainingActive': false,
  'info.trainingSetupActive': false,
  'control.installTrainingDeps': false,
  'control.checkNow': false,
  'control.updateModel': false,
  'control.trainModel': false,
  'control.door': false,
  'control.light': false,
  'control.doorAutoMode': 'auto',
  'info.lightLevel': 0,
  'info.lightLevelRaw': 0,
  'info.lightLevelSource': '',
  'info.automationMode': '',
  'info.nextAction': '',
  'info.doorHistory': '',
  'info.doorHistoryHtml': '',
  'info.omletCardHtml': '',
  'info.doorConfigNoticeHtml': '',
  'info.modelStatusHtml': '',
  'info.automationCardHtml': '',
  'info.omletDetailsHtml': '',
  'info.lastErrorHtml': '',
  'info.lastDoorOpen': '',
  'info.lastDoorClose': '',
  'info.precloseStatusText': '',
  'info.lightLevelSummary': '',
  'info.omletModesSaved': '',
  'info.manualClosedDay': ''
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
    this.on('message', this.onMessage.bind(this));
    this.on('unload', this.onUnload.bind(this));

    this._timers = new Set();
    this._cycleToken = null;
    this._lastDoorState = null;
    this._expectedCloseUntil = 0;
    this._doorOpenedByAdapter = false;
    this._detector = null;
    this._instanceDir = '';
    this._modelPath = '';
    this._trainProcess = null;
    this._trainSetupProcess = null;
    this._shuttingDown = false;
    this._precloseActive = false;
    this._precloseHolding = false;
    this._manualClosedDuringHold = false;
    this._manualClosedDuringCycle = false;
    this._lastDoorCommandAt = 0;
    this._lastDoorCommandVal = null;
    this._lastDoorCommandReason = '';
    this._persistAutomationMode = '';
    this._manualClosedDay = '';
    this._doorHistory = [];
    this._precloseHandledDate = '';
    this._lightPrecloseHandledDate = '';
    this._precloseOpts = {};
    this._rulePendingCloseAt = 0;
    this._ruleLightOn = false;
    this._ruleDayKey = '';
    this._ruleBusy = false;
    this._lastRuleOpenAt = 0;
    this._lastRuleCloseAt = 0;
    this._omlet = null;
    this._blabladorTimes = [];
    this._blabladorLastAt = 0;
  }

  onMessage(obj) {
    if (!obj || typeof obj !== 'object') {
      return;
    }
    if (obj.command === 'snapshot') {
      const snapshotPath = path.join(this._instanceDir, 'snapshot.jpg');
      let dataUrl = '';
      try {
        const buf = fs.readFileSync(snapshotPath);
        dataUrl = `data:image/jpeg;base64,${buf.toString('base64')}`;
      } catch {
        dataUrl = '';
      }
      if (obj.callback) {
        this.sendTo(obj.from, obj.command, dataUrl, obj.callback);
      }
      return;
    }
    if (obj.command === 'fetchSnapshot') {
      this.handleFetchSnapshotMessage(obj).catch(err => {
        this.log.warn(`Snapshot-Abruf aus Admin fehlgeschlagen: ${err.message}`);
        if (obj.callback) {
          this.sendTo(obj.from, obj.command, { result: `Fehler: ${err.message}` }, obj.callback);
        }
      });
      return;
    }
    if (obj.command === 'countSnapshot') {
      this.handleCountSnapshotMessage(obj).catch(err => {
        this.log.warn(`Auswertung des aktuellen Bildes fehlgeschlagen: ${err.message}`);
        if (obj.callback) {
          this.sendTo(obj.from, obj.command, { result: `Fehler: ${err.message}` }, obj.callback);
        }
      });
      return;
    }
    if (obj.command === 'installTrainingDeps') {
      const pre = this.trainingPreconditions();
      if (pre) {
        if (obj.callback) {
          this.sendTo(obj.from, obj.command, { result: pre }, obj.callback);
        }
        return;
      }
      if (this._trainSetupProcess) {
        if (obj.callback) {
          this.sendTo(obj.from, obj.command, { result: 'Einrichtung läuft bereits – Details im Log' }, obj.callback);
        }
        return;
      }
      this.setupTrainingDependencies().catch(err => this.log.error(`Training-Setup fehlgeschlagen: ${err.message}`));
      if (obj.callback) {
        this.sendTo(obj.from, obj.command, { result: 'Einrichtung der Trainingsumgebung gestartet – Details im Log' }, obj.callback);
      }
      return;
    }
    if (obj.command === 'trainModel') {
      const pre = this.trainingPreconditions();
      if (pre) {
        if (obj.callback) {
          this.sendTo(obj.from, obj.command, { result: pre }, obj.callback);
        }
        return;
      }
      const script = this.resolveTrainingScript();
      if (!script) {
        const configured = String(this.config.trainScript || '').trim();
        const message = configured
          ? `Trainingsskript nicht gefunden: ${configured}`
          : 'Trainingsskript tools/train.py nicht gefunden – bitte Adapter neu installieren oder trainScript im Tab „KI & Modell“ setzen';
        if (obj.callback) {
          this.sendTo(obj.from, obj.command, { result: message }, obj.callback);
        }
        return;
      }
      const dirs = this.getDatasetDirs();
      if (!fs.existsSync(dirs.labels)) {
        if (obj.callback) {
          this.sendTo(obj.from, obj.command, { result: 'Keine gelabelten Trainingsbilder gefunden – zuerst Bilder labeln (z. B. per Blablador-Vorlabeln)' }, obj.callback);
        }
        return;
      }
      if (this._trainProcess) {
        if (obj.callback) {
          this.sendTo(obj.from, obj.command, { result: 'Training läuft bereits – Details im Log' }, obj.callback);
        }
        return;
      }
      this.runTraining().catch(err => this.log.error(`Modell-Training fehlgeschlagen: ${err.message}`));
      if (obj.callback) {
        this.sendTo(obj.from, obj.command, { result: 'Training gestartet – Details im Log' }, obj.callback);
      }
    }
  }

  async handleFetchSnapshotMessage(obj) {
    const host = String(this.config.cameraHost || '').trim();
    if (!host) {
      throw new Error('Keine Kamera-IP konfiguriert');
    }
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
    this.log.info('Neues Kamerabild über Admin abgerufen (noch nicht ausgewertet)');
    if (obj.callback) {
      this.sendTo(obj.from, obj.command, { result: 'Neues Bild geladen – zum Anzeigen Tab wechseln', reloadBrowser: false }, obj.callback);
    }
  }

  async handleCountSnapshotMessage(obj) {
    const snapshotPath = path.join(this._instanceDir, 'snapshot.jpg');
    if (!fs.existsSync(snapshotPath)) {
      if (obj.callback) {
        this.sendTo(obj.from, obj.command, { result: 'Kein Bild vorhanden – bitte zuerst ein Bild abrufen' }, obj.callback);
      }
      return;
    }
    const jpeg = await fs.promises.readFile(snapshotPath);
    const res = await this.evaluateJpeg(jpeg, { snapshotPath });
    if (obj.callback) {
      const result = res.ok
        ? `${res.count} Huhn/Hühner auf dem aktuellen Bild erkannt`
        : `Zählung fehlgeschlagen: ${res.error || 'unbekannter Fehler'}`;
      this.sendTo(obj.from, obj.command, { result, reloadBrowser: false }, obj.callback);
    }
  }

  async callBlablador(jpegBuffer) {
    const maxPerMin = Math.max(1, Math.round(this.num('blabladorMaxRequestsPerMin', 16)));
    const minSpacingMs = Math.max(0, this.num('blabladorMinSpacingSec', 3) * 1000);
    const now = Date.now();
    this._blabladorTimes = this._blabladorTimes.filter(t => now - t < 60000);
    let waitMs = 0;
    if (this._blabladorLastAt && now - this._blabladorLastAt < minSpacingMs) {
      waitMs = Math.max(waitMs, minSpacingMs - (now - this._blabladorLastAt));
    }
    if (this._blabladorTimes.length >= maxPerMin) {
      waitMs = Math.max(waitMs, 60000 - (now - this._blabladorTimes[0]) + 500);
    }
    if (waitMs > 0) {
      this.log.info(`Blablador-Rate-Limit: warte ${Math.ceil(waitMs / 1000)} s`);
      await this.sleep(waitMs);
    }
    this._blabladorLastAt = Date.now();
    this._blabladorTimes.push(this._blabladorLastAt);
    return countWithBlablador({
      baseUrl: String(this.config.blabladorBaseUrl || 'https://api.blablador.fz-juelich.de'),
      apiKey: String(this.config.blabladorApiKey || ''),
      model: String(this.config.blabladorModel || 'alias-qwen4-35b'),
      jpegBuffer,
      timeoutMs: Math.max(10, this.num('blabladorTimeoutSec', 120)) * 1000,
      maxTokens: Math.round(this.num('blabladorMaxTokens', 3000))
    });
  }

  isOwnId(id) {
    return String(id || '').startsWith(`${this.namespace}.`);
  }

  async getAnyStateAsync(id) {
    return this.isOwnId(id) ? this.getStateAsync(id) : this.getForeignStateAsync(id);
  }

  subscribeAnyState(id) {
    if (this.isOwnId(id)) {
      this.subscribeStates(id);
    } else {
      this.subscribeForeignStates(id);
    }
  }

  migratePrefixedConfig() {
    for (const key of Object.keys(this.config || {})) {
      const m = /^(bl_|preclose_|doorRules_)(.+)$/.exec(key);
      if (!m) {
        continue;
      }
      const base = m[2];
      const current = this.config[base];
      if ((current === undefined || current === null || current === '') && this.config[key] !== undefined) {
        this.config[base] = this.config[key];
        this.log.info(`Konfigurationswert ${key} nach ${base} übernommen (Migrationshilfe)`);
      }
    }
  }

  migrateDoorStateIds() {
    if (!this.config.omletEnabled) {
      return;
    }
    const ns = `${this.namespace}.omlet.`;
    const map = {
      doorStateId: 'doorstate',
      doorControlId: 'door',
      lightControlId: 'light',
      lightLevelStateId: 'currentlightlevel',
      precloseCloseTimeStateId: 'doortimeclose'
    };
    for (const [key, suffix] of Object.entries(map)) {
      const cur = String(this.config[key] || '').trim();
      if (!cur || cur.startsWith('0_userdata.0.omlet.')) {
        this.config[key] = ns + suffix;
      }
    }
  }

  async onReady() {
    this._instanceDir = utils.getAbsoluteInstanceDataDir(this);
    this.migratePrefixedConfig();
    this.migrateDoorStateIds();
    await this.ensureStates();
    await this.resolveAutomationMode();
    await this.loadDoorHistory();
    this._omlet = new OmletController(this);
    await this._omlet.ensureMirrorStates().catch(() => {});
    if (this.config.omletEnabled) {
      try {
        await this._omlet.start();
      } catch (err) {
        this.log.warn(`Omlet-Controller konnte nicht gestartet werden: ${err.message}`);
      }
      if (this.getAutomationMode() === 'adapter') {
        await this.ensureAdapterDoorModes();
      } else {
        await this.restoreOmletDoorModes();
      }
      await this.seedDoorHistoryFromOmlet();
    }
    this._modelPath = this.resolveModelPath();
    const backend = this.getCountingBackend();
    await this.setStateAsync('info.countingBackend', { val: backend, ack: true });
    await this.setStateAsync('info.modelPath', { val: this._modelPath, ack: true });
    await this.setStateAsync('info.metricsFile', { val: path.join(this._instanceDir, 'metrics.json'), ack: true });
    await this.setModelVersionState().catch(() => {});
    await this.setStateAsync('info.datasetDir', {
      val: path.join(this._instanceDir, 'dataset', 'images'),
      ack: true
    });

    if (this.config.autoDownloadModel && !fs.existsSync(this._modelPath)) {
      await this.tryDownloadModel().catch(err =>
        this.log.info(`Kein Zählmodell verfügbar (${err.message}) – Snapshots laufen weiter, Zählung bleibt deaktiviert`)
      );
    }
    await this.loadDetector();

    const doorStateId = String(this.config.doorStateId || '').trim();
    if (doorStateId) {
      try {
        const current = await this.getAnyStateAsync(doorStateId);
        this._lastDoorState =
          current && current.val !== undefined && current.val !== null ? String(current.val).toLowerCase() : null;
        this.subscribeAnyState(doorStateId);
        await this.setStateAsync('info.doorState', { val: this._lastDoorState ?? '', ack: true });
        this.log.info(`Überwache Türstatus ${doorStateId} (aktuell: ${this._lastDoorState ?? 'unbekannt'})`);
      } catch (err) {
        this.log.warn(`Türstatus ${doorStateId} konnte nicht gelesen werden: ${err.message}`);
        this.subscribeAnyState(doorStateId);
      }
    } else {
      this.log.warn('Kein Tür-Datenpunkt konfiguriert – Prüfung nur manuell über control.checkNow möglich');
    }

    for (const controlState of [
      'control.checkNow',
      'control.updateModel',
      'control.trainModel',
      'control.door',
      'control.light',
      'control.doorAutoMode'
    ]) {
      this.subscribeStates(controlState);
    }
    await this.updateDatasetSize().catch(() => {});
    await this.updateLabeledCount().catch(() => {});
    await this.setStateAsync('info.precloseStatus', { val: 'idle', ack: true });
    const mode = this.getAutomationMode();
    if (mode === 'adapter') {
      this.log.info('Automatik-Modus: Adapter (Türregeln + Schließverzögerung, Omlet auf manuell)');
      this.doorRulesLoop().catch(err => this.log.debug(`Türregeln: ${err.message}`));
    } else if (mode === 'omlet') {
      this.log.info('Automatik-Modus: Omlet-Automatik + Sicherung (Preclose/Retry)');
      if (this.config.precloseHoldEnabled) {
        this.precloseSchedulerLoop().catch(err => this.log.debug(`Preclose-Scheduler: ${err.message}`));
      }
    } else {
      this.log.info('Automatik-Modus: Nur manuell (keine automatische Türsteuerung)');
    }
    await this.setStatus('idle');
    await this.checkCameraConnectionOnStart();
    await this.readLightLevel().catch(() => null);
    await this.updateAutomationStatus().catch(() => {});
    this.statusLoop().catch(err => this.log.debug(`Status-Loop: ${err.message}`));
    this.log.info(
      `Hühnerkamera-Adapter gestartet (Automatik: ${mode}; Benachrichtigungen: ${this.config.notificationsEnabled ? 'an' : 'aus'})`
    );
    await this.persistAutomationMode();
  }

  async resolveAutomationMode() {
    const current = String(this.config.automationMode || '').trim();
    if (['adapter', 'omlet', 'manual'].includes(current)) {
      return current;
    }
    let derived = 'manual';
    if (this.config.doorRulesEnabled) {
      derived = 'adapter';
    } else if (this.config.precloseHoldEnabled || this.config.retryEnabled) {
      derived = 'omlet';
    }
    this.config.automationMode = derived;
    this._persistAutomationMode = derived;
    this.log.info(`Automatik-Modus aus alter Konfiguration abgeleitet: ${derived}`);
    return derived;
  }

  async persistAutomationMode() {
    const mode = this._persistAutomationMode;
    if (!mode) {
      return;
    }
    this._persistAutomationMode = '';
    try {
      const obj = await this.getForeignObjectAsync(`system.adapter.${this.namespace}`);
      if (obj && obj.native) {
        obj.native.automationMode = mode;
        await this.setForeignObjectAsync(`system.adapter.${this.namespace}`, obj);
      }
    } catch (err) {
      this.log.debug(`Automatik-Modus konnte nicht gespeichert werden: ${err.message}`);
    }
  }

  getAutomationMode() {
    const mode = String(this.config.automationMode || '').trim();
    if (['adapter', 'omlet', 'manual'].includes(mode)) {
      return mode;
    }
    if (this.config.doorRulesEnabled) {
      return 'adapter';
    }
    if (this.config.precloseHoldEnabled || this.config.retryEnabled) {
      return 'omlet';
    }
    return 'manual';
  }

  async ensureAdapterDoorModes() {
    if (!this._omlet || !this._omlet.enabled) {
      return;
    }
    try {
      const savedState = await this.getStateAsync('info.omletModesSaved');
      const saved = savedState && savedState.val ? String(savedState.val) : '';
      if (!saved) {
        const previous = await this._omlet.setDoorModes({ openMode: 'manual', closeMode: 'manual' });
        if (previous) {
          await this.setStateAsync('info.omletModesSaved', { val: JSON.stringify(previous), ack: true });
          this.log.info('Automatik-Modus Adapter: Omlet-Tür-Automatik auf manuell gestellt');
        } else {
          this.log.warn('Omlet-Tür-Automatik konnte nicht auf manuell gestellt werden – bitte im Tab „Tür (Autodoor)“ prüfen');
        }
      } else {
        await this._omlet.setDoorModes({ openMode: 'manual', closeMode: 'manual' }).catch(() => {});
      }
    } catch (err) {
      this.log.warn(`Omlet-Tür-Automatik auf manuell stellen fehlgeschlagen: ${err.message}`);
    }
  }

  async restoreOmletDoorModes() {
    if (!this._omlet || !this._omlet.enabled) {
      return;
    }
    try {
      const savedState = await this.getStateAsync('info.omletModesSaved');
      if (!savedState || !savedState.val) {
        return;
      }
      const saved = JSON.parse(String(savedState.val));
      await this._omlet.setDoorModes(saved);
      await this.setStateAsync('info.omletModesSaved', { val: '', ack: true });
      this.log.info('Omlet-Tür-Automatik wiederhergestellt');
    } catch (err) {
      this.log.warn(`Omlet-Tür-Automatik wiederherstellen fehlgeschlagen: ${err.message}`);
    }
  }

  async loadDoorHistory() {
    try {
      const raw = await fs.promises.readFile(path.join(this._instanceDir, 'door_history.json'), 'utf8');
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) {
        this._doorHistory = parsed.slice(-8);
      }
    } catch {
      this._doorHistory = [];
    }
    const dayState = await this.getStateAsync('info.manualClosedDay').catch(() => null);
    this._manualClosedDay = dayState && dayState.val ? String(dayState.val) : '';
    await this.setStateAsync('info.doorHistory', { val: this.formatDoorHistory(), ack: true }).catch(() => {});
  }

  todayKey(date = new Date()) {
    return `${date.getFullYear()}-${date.getMonth() + 1}-${date.getDate()}`;
  }

  markManualClosedToday() {
    this._manualClosedDay = this.todayKey();
    this.setStateAsync('info.manualClosedDay', { val: this._manualClosedDay, ack: true }).catch(() => {});
  }

  clearManualClosedToday() {
    if (!this._manualClosedDay) {
      return;
    }
    this._manualClosedDay = '';
    this.setStateAsync('info.manualClosedDay', { val: '', ack: true }).catch(() => {});
  }

  /**
   * Nachtruhe: standardmäßig von eveningLatest (z. B. 22:00) bis morningEarliest (z. B. 06:00).
   * In diesem Fenster sind automatische Türöffnungen blockiert – nur manuelle Eingriffe öffnen.
   */
  isNightLockActive(now = new Date()) {
    const start = this.parseTime(this.config.eveningLatest) ?? 22 * 60;
    const end = this.parseTime(this.config.morningEarliest) ?? 6 * 60;
    if (start === end) {
      return false;
    }
    const minutes = now.getHours() * 60 + now.getMinutes();
    if (start > end) {
      return minutes >= start || minutes < end;
    }
    return minutes >= start && minutes < end;
  }

  formatDoorHistory() {
    return this._doorHistory
      .map(e => {
        const d = new Date(e.ts);
        const date = `${String(d.getDate()).padStart(2, '0')}.${String(d.getMonth() + 1).padStart(2, '0')}.`;
        const time = `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
        const label = e.state === 'open' ? 'geöffnet' : 'geschlossen';
        return `${date} ${time} ${label}${e.reason ? ` (${e.reason})` : ''}`;
      })
      .join(' | ');
  }

  htmlEscape(value) {
    return String(value ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  async updateModelStatusHtml() {
    const get = async id => {
      const st = await this.getStateAsync(id).catch(() => null);
      return st && st.val !== undefined && st.val !== null ? st.val : '';
    };
    const [loaded, version, rate, vlmRate, evalCount] = await Promise.all([
      get('info.modelLoaded'),
      get('info.modelVersion'),
      get('info.recognitionRate'),
      get('info.vlmAgreementRate'),
      get('info.evaluationCount')
    ]);
    const isLoaded = loaded === true || String(loaded).toLowerCase() === 'true';
    const stat = (title, value, color = '') =>
      '<div style="min-width:150px">' +
      `<div style="font-size:11px;color:rgba(0,0,0,0.55);line-height:1.3;margin-bottom:2px">${this.htmlEscape(title)}</div>` +
      `<div style="font-size:15px;font-weight:700;line-height:1.35;${color ? `color:${color};` : ''}">${value}</div>` +
      '</div>';
    const html =
      '<div style="display:flex;flex-wrap:wrap;gap:12px 26px;max-width:900px;background:rgba(0,0,0,0.03);border:1px solid rgba(0,0,0,0.08);border-radius:10px;padding:12px 14px;font-size:13px;line-height:1.4">' +
      stat('Modell geladen', isLoaded ? '✓ Ja' : '✗ Nein', isLoaded ? '#2e7d32' : '#c62828') +
      stat('Modellversion', this.htmlEscape(String(version || '–'))) +
      stat('Erkennungsrate (Sollzahl-Treffer)', `${rate === '' ? 0 : rate} %`) +
      stat('Übereinstimmung mit Blablador-Referenz', `${vlmRate === '' ? 0 : vlmRate} %`) +
      stat('Prüfungen der Modellversion', String(evalCount === '' ? 0 : evalCount)) +
      '</div>';
    await this.setStateAsync('info.modelStatusHtml', { val: html, ack: true }).catch(() => {});
  }

  async updateDoorConfigNoticeHtml() {
    const mode = this.getAutomationMode();
    let html;
    if (mode === 'adapter') {
      html =
        '<div style="display:flex;gap:10px;align-items:flex-start;max-width:900px;background:#fff3cd;border:1px solid #ffe08a;color:#5c4300;border-radius:8px;padding:10px 12px;font-size:13px;line-height:1.45">' +
        '<span style="font-size:16px">⚠️</span>' +
        '<span><b>Diese Einstellungen gelten nur, wenn Omlet die Tür steuert – nicht für die Adapter-Automatik.</b><br>' +
        'Im aktiven Modus „Adapter-Automatik“ sind sie <b>derzeit inaktiv</b> (Omlet-Türsteuerung ist auf manuell gestellt). Änderungen sind möglich, wirken aber erst, wenn Omlet wieder steuert (Modus „Omlet-Automatik + Sicherung“).</span>' +
        '</div>';
    } else if (mode === 'omlet') {
      html =
        '<div style="display:flex;gap:10px;align-items:flex-start;max-width:900px;background:#e8f5e9;border:1px solid #a5d6a7;color:#1b5e20;border-radius:8px;padding:10px 12px;font-size:13px;line-height:1.45">' +
        '<span style="font-size:16px">ℹ️</span>' +
        '<span><b>Diese Omlet-Einstellungen sind aktiv:</b> Im Modus „Omlet-Automatik + Sicherung“ steuert Omlet die Tür, der Adapter greift nur mit Schließverzögerung/Retry ein.</span>' +
        '</div>';
    } else {
      html =
        '<div style="display:flex;gap:10px;align-items:flex-start;max-width:900px;background:#e3f2fd;border:1px solid #90caf9;color:#0d3c61;border-radius:8px;padding:10px 12px;font-size:13px;line-height:1.45">' +
        '<span style="font-size:16px">ℹ️</span>' +
        '<span><b>Diese Einstellungen gelten, wenn Omlet die Tür steuert.</b> Die Adapter-Automatik ist derzeit aus; steuert Omlet die Tür nicht automatisch, bleiben diese Werte ohne Wirkung.</span>' +
        '</div>';
    }
    await this.setStateAsync('info.doorConfigNoticeHtml', { val: html, ack: true }).catch(() => {});
  }

  async updateOmletCardHtml() {
    const get = async id => {
      const st = await this.getStateAsync(id).catch(() => null);
      return st && st.val !== undefined && st.val !== null ? st.val : '';
    };
    const [doorState, doorFault, lightState, battery, connected] = await Promise.all([
      get('omlet.doorstate'),
      get('omlet.doorfault'),
      get('omlet.light'),
      get('omlet.battery'),
      get('omlet.connected')
    ]);
    let name = 'Omlet Autodoor';
    if (this._omlet && this._omlet.devices) {
      for (const entry of this._omlet.devices.values()) {
        if (entry.type === 'autodoor' && entry.device && entry.device.name) {
          name = String(entry.device.name);
          break;
        }
      }
    }
    const doorRaw = String(doorState || '').toLowerCase();
    const isOpen = doorRaw === 'open';
    const isClosed = doorRaw === 'closed';
    const doorLabel = isClosed ? 'Geschlossen' : isOpen ? 'Geöffnet' : doorRaw || 'Unbekannt';
    const doorColor = isClosed ? '#2e5d3a' : isOpen ? '#e07b00' : '#9e9e9e';
    const lightOn = lightState === true || String(lightState).toLowerCase() === 'on' || String(lightState) === '1';
    const lightLabel = lightOn ? 'Licht an' : 'Licht aus';
    const batteryText = battery !== '' ? `🔋 ${battery}%` : '';
    const wifiText = connected === true || String(connected) === '1' || String(connected).toLowerCase() === 'true' ? '📶' : '📵';
    const plugText = '🔌';
    const faultText = doorFault && String(doorFault).toLowerCase() !== 'none' ? String(doorFault) : '';
    const last = this._doorHistory.length ? this._doorHistory[this._doorHistory.length - 1] : null;
    let lastEvent = '';
    if (last) {
      const d = new Date(last.ts);
      const p = n => String(n).padStart(2, '0');
      const label = last.state === 'open' ? 'Geöffnet' : 'Geschlossen';
      lastEvent = `${p(d.getHours())}:${p(d.getMinutes())}: ${label}${last.reason ? ` (${last.reason})` : ''}`;
    }
    const html =
      '<div style="border:1px solid rgba(0,0,0,0.12);border-radius:14px;padding:16px 18px;background:#fff;color:#1f2d24;width:520px;max-width:100%;box-sizing:border-box">' +
      '<div style="display:flex;justify-content:space-between;align-items:center;gap:12px;margin-bottom:12px">' +
      `<div style="font-size:19px;font-weight:700">${this.htmlEscape(name)}</div>` +
      `<div style="font-size:18px;display:flex;gap:10px;align-items:center;white-space:nowrap">${plugText} ${wifiText} ${batteryText}</div>` +
      '</div>' +
      '<div style="display:flex;align-items:center;gap:10px;font-size:26px;font-weight:700;margin-bottom:10px">' +
      `<span style="display:inline-block;width:18px;height:18px;border-radius:3px;background:${doorColor};flex:0 0 auto"></span>${doorLabel}` +
      '</div>' +
      `<div style="display:flex;align-items:center;gap:10px;font-size:19px;font-weight:600;color:#4b4038;margin-bottom:12px">💡 ${lightLabel}</div>` +
      (faultText ? `<div style="font-size:14px;font-weight:700;color:#c62828;margin-bottom:10px">Türfehler: ${this.htmlEscape(faultText)}</div>` : '') +
      (lastEvent
        ? `<div style="display:flex;align-items:center;gap:10px;background:#f1efe8;border-radius:10px;padding:10px 12px;font-size:14px;color:#3b4a3f">🔔 <span>${this.htmlEscape(lastEvent)}</span></div>`
        : '') +
      '</div>';
    await this.setStateAsync('info.omletCardHtml', { val: html, ack: true }).catch(() => {});
  }

  async updateOmletDetailsHtml() {
    const get = async id => {
      const st = await this.getStateAsync(id).catch(() => null);
      return st && st.val !== undefined && st.val !== null ? st.val : '';
    };
    const [firmware, uptime, lastConnected, powerSource, deviceId, ssid, wifi, lastOpen, lastClose, lightLevel] = await Promise.all([
      get('omlet.firmware'),
      get('omlet.uptime'),
      get('omlet.lastconnected'),
      get('omlet.powersource'),
      get('omlet.deviceid'),
      get('omlet.ssid'),
      get('omlet.wifi'),
      get('omlet.lastopentime'),
      get('omlet.lastclosetime'),
      get('omlet.currentlightlevel')
    ]);
    const lines = [];
    if (lightLevel !== '') lines.push(`Aktueller Lichtwert: ${lightLevel}`);
    if (firmware) lines.push(`Firmware: ${firmware}`);
    if (uptime !== '' && Number.isFinite(Number(uptime))) {
      const sec = Math.max(0, Number(uptime));
      const days = Math.floor(sec / 86400);
      const hours = Math.floor((sec % 86400) / 3600);
      const mins = Math.floor((sec % 3600) / 60);
      lines.push(`Betriebszeit: ${days} Tage ${hours} Std.${days === 0 ? ` ${mins} Min.` : ''}`);
    }
    if (lastConnected) lines.push(`Zuletzt verbunden: ${lastConnected}`);
    if (lastOpen) lines.push(`Letzte Öffnung: ${lastOpen}`);
    if (lastClose) lines.push(`Letzte Schließung: ${lastClose}`);
    if (powerSource) lines.push(`Stromversorgung: ${powerSource}`);
    if (deviceId) lines.push(`Geräte-ID: ${deviceId}`);
    if (ssid) lines.push(`WLAN SSID: ${ssid}`);
    if (wifi !== '') lines.push(`WLAN Signal: ${wifi} %`);
    if (!lines.length) {
      await this.setStateAsync('info.omletDetailsHtml', { val: '', ack: true }).catch(() => {});
      return;
    }
    const tooltip = lines.map(line => this.htmlEscape(line)).join('&#10;');
    const html =
      `<span title="${tooltip}" style="cursor:help;font-size:13px;color:rgba(0,0,0,0.7);border-bottom:1px dotted rgba(0,0,0,0.4)">` +
      'Gerätedetails ⓘ</span>';
    await this.setStateAsync('info.omletDetailsHtml', { val: html, ack: true }).catch(() => {});
  }

  async updateLastErrorHtml() {
    const st = await this.getStateAsync('info.lastError').catch(() => null);
    const err = st && st.val ? String(st.val) : '';
    const html = err
      ? `<div style="font-size:13px;line-height:1.4;font-weight:600;color:#c62828">⚠ Letzter Fehler: ${this.htmlEscape(err)}</div>`
      : '';
    await this.setStateAsync('info.lastErrorHtml', { val: html, ack: true }).catch(() => {});
  }

  formatDoorHistoryHtml() {
    const entries = this._doorHistory.slice().reverse();
    if (!entries.length) {
      return '<span style="font-size:13px;color:rgba(0,0,0,0.6)">Letzte Türereignisse: keine</span>';
    }
    const lines = entries.map(e => {
      const d = new Date(e.ts);
      const date = `${String(d.getDate()).padStart(2, '0')}.${String(d.getMonth() + 1).padStart(2, '0')}.`;
      const time = `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
      const label = e.state === 'open' ? 'geöffnet' : 'geschlossen';
      return `${date} ${time} ${label}${e.reason ? ` (${e.reason})` : ''}`;
    });
    const tooltip = lines.map(line => this.htmlEscape(line)).join('&#10;');
    return (
      `<span title="${tooltip}" style="cursor:help;font-size:13px;color:rgba(0,0,0,0.7);border-bottom:1px dotted rgba(0,0,0,0.4)">` +
      `Letzte Türereignisse (${entries.length}) ⓘ</span>`
    );
  }

  async seedDoorHistoryFromOmlet() {
    if (this._doorHistory.length) {
      return;
    }
    try {
      const open = await this.getStateAsync('omlet.lastopentime').catch(() => null);
      const close = await this.getStateAsync('omlet.lastclosetime').catch(() => null);
      const parse = value => {
        const m = /^(\d{2})\.(\d{2})\.(\d{4}) (\d{2}):(\d{2})/.exec(String(value || ''));
        if (!m) {
          return null;
        }
        return new Date(Number(m[3]), Number(m[2]) - 1, Number(m[1]), Number(m[4]), Number(m[5])).toISOString();
      };
      const entries = [];
      if (open && open.val) {
        const ts = parse(open.val);
        if (ts) {
          entries.push({ ts, state: 'open', reason: 'Omlet' });
        }
      }
      if (close && close.val) {
        const ts = parse(close.val);
        if (ts) {
          entries.push({ ts, state: 'closed', reason: 'Omlet' });
        }
      }
      entries.sort((a, b) => new Date(a.ts) - new Date(b.ts));
      if (entries.length) {
        this._doorHistory = entries.slice(-8);
        await fs.promises
          .writeFile(path.join(this._instanceDir, 'door_history.json'), JSON.stringify(this._doorHistory, null, 2))
          .catch(() => {});
        await this.setStateAsync('info.doorHistory', { val: this.formatDoorHistory(), ack: true }).catch(() => {});
      }
    } catch (err) {
      this.log.debug(`Türhistorie konnte nicht aus Omlet übernommen werden: ${err.message}`);
    }
  }

  async updateLastDoorTimes() {
    let openVal = '';
    let closeVal = '';
    const open = await this.getStateAsync('omlet.lastopentime').catch(() => null);
    const close = await this.getStateAsync('omlet.lastclosetime').catch(() => null);
    if (open && open.val) {
      openVal = String(open.val).replace(/\s*Uhr$/, '');
    }
    if (close && close.val) {
      closeVal = String(close.val).replace(/\s*Uhr$/, '');
    }
    const formatEntry = e => {
      const d = new Date(e.ts);
      const pad = n => String(n).padStart(2, '0');
      return `${pad(d.getDate())}.${pad(d.getMonth() + 1)}.${d.getFullYear()} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
    };
    if (!openVal) {
      const lastOpen = [...this._doorHistory].reverse().find(e => e.state === 'open');
      if (lastOpen) {
        openVal = formatEntry(lastOpen);
      }
    }
    if (!closeVal) {
      const lastClose = [...this._doorHistory].reverse().find(e => e.state === 'closed');
      if (lastClose) {
        closeVal = formatEntry(lastClose);
      }
    }
    await this.setStateAsync('info.lastDoorOpen', { val: openVal, ack: true }).catch(() => {});
    await this.setStateAsync('info.lastDoorClose', { val: closeVal, ack: true }).catch(() => {});
  }

  async recordDoorEvent(doorState, reason) {
    this._doorHistory.push({ ts: new Date().toISOString(), state: doorState, reason: reason || '' });
    if (this._doorHistory.length > 8) {
      this._doorHistory = this._doorHistory.slice(-8);
    }
    try {
      await fs.promises.writeFile(
        path.join(this._instanceDir, 'door_history.json'),
        JSON.stringify(this._doorHistory, null, 2)
      );
    } catch {
      // ignore persistence errors
    }
    await this.setStateAsync('info.doorHistory', { val: this.formatDoorHistory(), ack: true }).catch(() => {});
    await this.updateLastDoorTimes().catch(() => {});
  }

  async updateAutomationCardHtml(modeLabel, statusText, nextAction) {
    const get = async id => {
      const st = await this.getStateAsync(id).catch(() => null);
      return st && st.val !== undefined && st.val !== null ? String(st.val) : '';
    };
    const [lightSummary, lastOpen, lastClose] = await Promise.all([
      get('info.lightLevelSummary'),
      get('info.lastDoorOpen'),
      get('info.lastDoorClose')
    ]);
    const statusRaw = await get('info.precloseStatus');
    const styleMap = {
      holding: ['#e65100', '#fff3e0'],
      checking: ['#0d47a1', '#e3f2fd'],
      timeout: ['#c62828', '#ffebee'],
      error: ['#c62828', '#ffebee'],
      released: ['#2e7d32', '#e8f5e9'],
      idle: ['#2e7d32', '#e8f5e9']
    };
    const [statusColor, statusBg] = styleMap[statusRaw] || ['#455a64', '#eceff1'];
    const nextIsNotice = /manuell geschlossen|nachtruhe/i.test(nextAction);
    const nextStyle = nextIsNotice
      ? 'background:#fff8e1;border:1px solid #ffe08a;color:#5c4300;border-radius:8px;padding:9px 11px;'
      : 'background:rgba(0,0,0,0.03);border:1px solid rgba(0,0,0,0.08);border-radius:8px;padding:9px 11px;color:#1f2d24;';
    const entries = this._doorHistory.slice().reverse();
    const histLines = entries.map(e => {
      const d = new Date(e.ts);
      const p = n => String(n).padStart(2, '0');
      const label = e.state === 'open' ? 'geöffnet' : 'geschlossen';
      return `${p(d.getDate())}.${p(d.getMonth() + 1)}. ${p(d.getHours())}:${p(d.getMinutes())} ${label}${e.reason ? ` (${e.reason})` : ''}`;
    });
    const histTitle = histLines.map(l => this.htmlEscape(l)).join('&#10;');
    const histLink = entries.length
      ? `<span title="${histTitle}" style="cursor:help;border-bottom:1px dotted rgba(0,0,0,0.4)">Türereignisse (${entries.length}) ⓘ</span>`
      : '<span>Türereignisse: keine</span>';
    const html =
      '<div style="border:1px solid rgba(0,0,0,0.12);border-radius:14px;padding:14px 16px;background:#fff;color:#1f2d24;max-width:820px;box-sizing:border-box">' +
      '<div style="display:flex;justify-content:space-between;align-items:center;gap:12px;flex-wrap:wrap;margin-bottom:10px">' +
      `<div style="font-size:15px;font-weight:700">${this.htmlEscape(modeLabel)}</div>` +
      `<div style="font-size:12px;font-weight:700;padding:3px 10px;border-radius:999px;background:${statusBg};color:${statusColor};white-space:nowrap">Status: ${this.htmlEscape(statusText)}</div>` +
      '</div>' +
      `<div style="display:flex;gap:8px;align-items:flex-start;font-size:14px;font-weight:600;line-height:1.4;margin-bottom:10px;${nextStyle}">` +
      `<span>⏭️</span><span>${this.htmlEscape(nextAction)}</span></div>` +
      `<div style="font-size:13px;color:rgba(0,0,0,0.72);margin-bottom:6px">💡 ${this.htmlEscape(lightSummary || 'Lichtwert: –')}</div>` +
      '<div style="display:flex;gap:16px;flex-wrap:wrap;font-size:13px;color:rgba(0,0,0,0.72)">' +
      `<span>Zuletzt geöffnet: <b>${this.htmlEscape(lastOpen || '–')}</b></span>` +
      `<span>Zuletzt geschlossen: <b>${this.htmlEscape(lastClose || '–')}</b></span>` +
      histLink +
      '</div>' +
      '</div>';
    await this.setStateAsync('info.automationCardHtml', { val: html, ack: true }).catch(() => {});
  }

  async statusLoop() {
    while (!this._shuttingDown) {
      await this.sleep(15000);
      if (this._shuttingDown) {
        return;
      }
      try {
        await this.readLightLevel();
        await this.updateAutomationStatus();
        if (this.getAutomationMode() === 'adapter' && this._omlet && this._omlet.enabled) {
          const openMode = await this.getStateAsync('omlet.doormodeopen').catch(() => null);
          const closeMode = await this.getStateAsync('omlet.doormodeclose').catch(() => null);
          const openModeVal = openMode && openMode.val !== null && openMode.val !== undefined ? String(openMode.val).toLowerCase() : '';
          const closeModeVal =
            closeMode && closeMode.val !== null && closeMode.val !== undefined ? String(closeMode.val).toLowerCase() : '';
          if ((openModeVal && openModeVal !== 'manual') || (closeModeVal && closeModeVal !== 'manual')) {
            this.log.warn('Omlet-Tür-Automatik war nicht auf manuell – stelle sie erneut auf manuell');
            await this.ensureAdapterDoorModes();
          }
        }
      } catch (err) {
        this.log.debug(`Status-Aktualisierung: ${err.message}`);
      }
    }
  }

  async updateCountDisplay() {
    const countState = await this.getStateAsync('info.count').catch(() => null);
    const count = countState && countState.val !== null && countState.val !== undefined ? Number(countState.val) : null;
    const target = Math.max(1, Math.round(this.num('targetCount', 6)));
    const ok = count !== null && count === target;
    const color = ok ? '#2e7d32' : '#c62828';
    const value = count === null || !Number.isFinite(count) ? '–' : String(count);
    const statusColor = ok ? '#2e7d32' : '#c62828';
    const statusText = ok ? 'Alle Hühner im Stall ✓' : 'Nicht alle Hühner im Stall ✗';
    const lastState = await this.getStateAsync('info.lastCheck').catch(() => null);
    let lastCheck = 'Letzte Prüfung –';
    if (lastState && lastState.val) {
      const d = new Date(String(lastState.val));
      if (!Number.isNaN(d.getTime())) {
        const p = n => String(n).padStart(2, '0');
        lastCheck = `Letzte Prüfung ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())} (${p(d.getDate())}.${p(d.getMonth() + 1)}.${String(d.getFullYear()).slice(-2)})`;
      }
    }
    const html =
      '<div style="display:grid;grid-template-columns:auto auto;column-gap:12px;row-gap:2px;align-items:start;justify-items:start;width:100%;text-align:left">' +
      '<div style="font-size:12px;color:rgba(0,0,0,0.6);line-height:1.2;white-space:nowrap">Erkannte Zahl (aktuelles Bild)</div>' +
      `<div style="font-size:12px;color:rgba(0,0,0,0.6);line-height:1.2;white-space:nowrap">${lastCheck}</div>` +
      `<div style="border-bottom:1px dotted rgba(0,0,0,0.42);padding:2px 0;font-size:17px;line-height:1.5;font-weight:700;color:${color}">${value}</div>` +
      `<div style="font-size:17px;font-weight:700;color:${statusColor};white-space:nowrap;line-height:1.5;padding:2px 0">${statusText}</div>` +
      '</div>';
    await this.setStateAsync('info.countHtml', { val: html, ack: true }).catch(() => {});
  }

  async updateAutomationStatus() {
    await this.updateCountDisplay().catch(() => {});
    const mode = this.getAutomationMode();
    const modeLabel =
      mode === 'adapter'
        ? 'Adapter-Automatik'
        : mode === 'omlet'
          ? 'Omlet-Automatik + Sicherung'
          : 'Nur manuell';
    const now = new Date();
    const minutes = now.getHours() * 60 + now.getMinutes();
    const doorState = String(this._lastDoorState || '').toLowerCase();
    let nextAction = '';
    const todayKey = this.todayKey(now);
    if (this._precloseHolding) {
      nextAction = `Tür wird offen gehalten (max. noch ${Math.max(1, Math.round(this.num('precloseHoldMin', 20)))} min, Prüfung alle ${this.num('precloseCheckIntervalMin', 1)} min)`;
    } else if (mode === 'adapter' && this._manualClosedDay === todayKey) {
      nextAction = 'Heute manuell geschlossen – Tür bleibt geschlossen, keine Automatik bis morgen';
    } else if (this.isNightLockActive(now)) {
      nextAction = 'Nachtruhe aktiv – automatische Türöffnung blockiert, nur manuelle Eingriffe öffnen';
    } else if (mode === 'adapter') {
      const notBefore = this.parseTime(this.config.eveningNotBefore);
      const latest = this.parseTime(this.config.eveningLatest);
      const earliest = this.parseTime(this.config.morningEarliest);
      const morningLatest = this.parseTime(this.config.morningLatest);
      const closePct = this.num('eveningCloseLightPct', 30);
      const openPct = this.num('morningOpenLightPct', 30);
      if (this._rulePendingCloseAt) {
        const d = new Date(this._rulePendingCloseAt);
        nextAction = `Schließen um ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')} (Türregel Abend)`;
      } else if (doorState === 'open') {
        if (this.config.eveningCloseEnabled && notBefore !== null && latest !== null) {
          if (minutes < notBefore) {
            nextAction = `Abends schließen ab ${this.config.eveningNotBefore}, sobald Licht ≤ ${closePct} % (spätestens ${this.config.eveningLatest})`;
          } else if (minutes <= latest) {
            nextAction = `Abends schließen, sobald Licht ≤ ${closePct} % (spätestens ${this.config.eveningLatest})`;
          } else {
            nextAction = 'Schließen sollte heute bereits erfolgt sein – warte auf nächsten Tag';
          }
        } else {
          nextAction = 'Keine Abend-Schließregel aktiv';
        }
      } else if (doorState === 'closed') {
        if (this.config.morningOpenEnabled && earliest !== null && morningLatest !== null) {
          if (minutes >= earliest && minutes <= morningLatest) {
            nextAction = `Morgens öffnen, sobald Licht ≥ ${openPct} % (spätestens ${this.config.morningLatest})`;
          } else if (minutes < earliest) {
            nextAction = `Morgens öffnen ab ${this.config.morningEarliest}, sobald Licht ≥ ${openPct} % (spätestens ${this.config.morningLatest})`;
          } else {
            nextAction = 'Tür ist geschlossen – nächste Aktion morgen früh';
          }
        } else {
          nextAction = 'Tür ist geschlossen – keine Öffnungsregel aktiv';
        }
      } else {
        nextAction = `Türregeln aktiv – abends schließen bei ≤ ${closePct} % (max. ${this.config.eveningLatest}), morgens öffnen bei ≥ ${openPct} % (max. ${this.config.morningLatest})`;
      }
    } else if (mode === 'omlet') {
      const parts = [];
      if (this.config.precloseHoldEnabled) {
        const closeMin = await this.getPlannedCloseMinutes();
        const lead = Math.max(0, Math.round(this.num('precloseLeadMin', 5)));
        if (closeMin !== null) {
          const closeStr = `${String(Math.floor(closeMin / 60)).padStart(2, '0')}:${String(closeMin % 60).padStart(2, '0')}`;
          const checkMin = (closeMin - lead + 1440) % 1440;
          parts.push(`Prüfung ab ${String(Math.floor(checkMin / 60)).padStart(2, '0')}:${String(checkMin % 60).padStart(2, '0')} vor Schließzeit ${closeStr}`);
        } else {
          parts.push(`Vor Schließzeit ${lead} min vorher prüfen (keine Schließzeit gefunden)`);
        }
        parts.push(`Hold max. ${Math.round(this.num('precloseHoldMin', 20))} min`);
      }
      if (this.config.retryEnabled) {
        parts.push(`Retry max. ${Math.round(this.num('maxRetries', 2))}×, Wartezeit ${this.num('retryDelayMin', 10)} min`);
      }
      nextAction = parts.length ? parts.join('; ') : 'Omlet-Automatik aktiv – Adapter greift nicht ein';
    } else {
      nextAction = 'Keine Automatik – Tür nur manuell über Tab „Tür (Autodoor)“ oder control.door';
    }
    const statusState = await this.getStateAsync('info.precloseStatus').catch(() => null);
    const statusRaw = statusState && statusState.val ? String(statusState.val) : 'idle';
    const statusLabels = {
      idle: 'bereit',
      checking: 'prüft Hühner',
      holding: 'Tür wird offen gehalten',
      released: 'Tür geschlossen / freigegeben',
      timeout: 'Zeit abgelaufen – Tür geschlossen',
      error: 'Fehler'
    };
    const statusText = statusLabels[statusRaw] || statusRaw;
    await this.setStateAsync('info.automationMode', { val: modeLabel, ack: true }).catch(() => {});
    await this.setStateAsync('info.nextAction', { val: nextAction, ack: true }).catch(() => {});
    await this.setStateAsync('info.precloseStatusText', { val: statusText, ack: true }).catch(() => {});
    await this.setStateAsync('info.doorHistoryHtml', { val: this.formatDoorHistoryHtml(), ack: true }).catch(() => {});
    await this.updateOmletCardHtml().catch(() => {});
    await this.updateDoorConfigNoticeHtml().catch(() => {});
    await this.updateModelStatusHtml().catch(() => {});
    await this.updateOmletDetailsHtml().catch(() => {});
    await this.updateLastErrorHtml().catch(() => {});
    await this.updateLastDoorTimes().catch(() => {});
    await this.updateAutomationCardHtml(modeLabel, statusText, nextAction).catch(() => {});
  }

  async checkCameraConnectionOnStart() {
    const host = String(this.config.cameraHost || '').trim();
    if (!host) {
      return;
    }
    try {
      await fetchSnapshot({
        host,
        port: Math.round(this.num('cameraPort', 80)),
        channel: String(this.config.cameraChannel || '101').trim(),
        username: String(this.config.cameraUser || ''),
        password: String(this.config.cameraPassword || ''),
        timeoutMs: Math.max(1, this.num('cameraTimeoutSec', 10)) * 1000
      });
      await this.setStateAsync('info.connection', { val: true, ack: true });
    } catch (err) {
      await this.setStateAsync('info.connection', { val: false, ack: true }).catch(() => {});
      this.log.warn(`Kamera beim Start nicht erreichbar: ${err.message}`);
    }
  }

  resolveModelPath() {
    const configured = String(this.config.modelPath || '').trim();
    return configured || path.join(this._instanceDir, 'model.onnx');
  }

  getCountingBackend() {
    return String(this.config.countingBackend || 'local').trim() === 'blablador' ? 'blablador' : 'local';
  }

  getModelVersion() {
    if (this.getCountingBackend() === 'blablador') {
      return `blablador:${String(this.config.blabladorModel || 'alias-qwen4-35b').trim()}`;
    }
    try {
      const stat = fs.statSync(this._modelPath || this.resolveModelPath());
      return `local:${stat.mtimeMs}:${stat.size}`;
    } catch {
      return 'local:none';
    }
  }

  async setModelVersionState() {
    const raw = this.getModelVersion();
    let display = raw;
    if (raw.startsWith('blablador:')) {
      display = `Blablador · ${raw.slice('blablador:'.length)}`;
    } else if (raw === 'local:none') {
      display = 'Lokal (kein Modell)';
    } else if (raw.startsWith('local:')) {
      const [, mtime, size] = raw.split(':');
      const ts = Number(mtime);
      display =
        Number.isFinite(ts) && ts > 0
          ? `Lokal · ${new Date(ts).toLocaleString('de-DE')} · ${Math.round(Number(size) / 1024)} KB`
          : 'Lokal';
    }
    await this.setStateAsync('info.modelVersion', { val: display, ack: true });
  }

  async tryDownloadModel() {
    const url = String(this.config.modelUrl || '').trim();
    if (!url) {
      throw new Error('Keine Modell-URL konfiguriert');
    }
    if (!/^https?:\/\//i.test(url)) {
      throw new Error(`Ungültige Modell-URL: ${url}`);
    }
    this.log.info(`Lade Zählmodell von ${url}`);
    const res = await fetch(url, { redirect: 'follow', signal: AbortSignal.timeout(120000) });
    if (!res.ok) {
      throw new Error(`HTTP ${res.status} beim Modell-Download`);
    }
    const buffer = Buffer.from(await res.arrayBuffer());
    if (buffer.length < 1024) {
      throw new Error('Modell-Datei ist zu klein/ungültig');
    }
    await fs.promises.mkdir(path.dirname(this._modelPath), { recursive: true });
    const tmpPath = `${this._modelPath}.download`;
    await fs.promises.writeFile(tmpPath, buffer);
    await fs.promises.rename(tmpPath, this._modelPath);
    this.log.info(`Zählmodell heruntergeladen (${(buffer.length / 1024 / 1024).toFixed(2)} MB) nach ${this._modelPath}`);
  }

  async updateModel() {
    const reason = 'Modell-Update angefordert';
    this.log.info(reason);
    this._detector = null;
    await this.setStateAsync('info.modelLoaded', { val: false, ack: true }).catch(() => {});
    try {
      this._modelPath = this.resolveModelPath();
      await this.setStateAsync('info.modelPath', { val: this._modelPath, ack: true });
      await this.tryDownloadModel();
      await this.loadDetector();
    } catch (err) {
      this.log.warn(`Modell-Update fehlgeschlagen: ${err.message}`);
      await this.setStateAsync('info.lastError', { val: `Modell-Update: ${err.message}`, ack: true }).catch(() => {});
      await this.loadDetector();
    }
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
    if (!this._modelPath) {
      this._modelPath = this.resolveModelPath();
    }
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
      await this.setStateAsync('info.lastError', { val: '', ack: true }).catch(() => {});
      await this.setModelVersionState().catch(() => {});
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

    if (this._omlet && this._omlet.isMirrorState(id)) {
      if (!state.ack) {
        this._omlet
          .forwardMirrorWrite(id, state)
          .catch(err => this.log.warn(`Omlet-Steuerung ${id}: ${err.message}`));
        return;
      }
      // ack=true mirror updates may be the configured doorStateId – continue below
    }

    if (this._omlet && this._omlet.handleStateChange(id, state)) {
      return;
    }

    if (id === `${this.namespace}.control.doorAutoMode`) {
      if (state.ack) {
        return;
      }
      const allowed = ['auto', 'force_open', 'force_close', 'hold_open'];
      const value = allowed.includes(String(state.val)) ? String(state.val) : 'auto';
      this.setState('control.doorAutoMode', { val: value, ack: true });
      this.log.info(`Tür-Automatikmodus: ${value}`);
      if (value !== 'auto' && this.getAutomationMode() === 'adapter') {
        this.checkDoorRules().catch(err => this.log.debug(`Türregeln: ${err.message}`));
      }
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

    if (id === `${this.namespace}.control.updateModel`) {
      if (state.ack) {
        return;
      }
      if (state.val) {
        this.setState('control.updateModel', { val: false, ack: true });
        this.updateModel().catch(err => this.log.error(`Modell-Update fehlgeschlagen: ${err.message}`));
      }
      return;
    }

    if (id === `${this.namespace}.control.trainModel`) {
      if (state.ack) {
        return;
      }
      if (state.val) {
        this.setState('control.trainModel', { val: false, ack: true });
        this.runTraining().catch(err => this.log.error(`Modell-Training fehlgeschlagen: ${err.message}`));
      }
      return;
    }

    if (id === `${this.namespace}.control.installTrainingDeps`) {
      if (state.ack) {
        return;
      }
      if (state.val) {
        this.setState('control.installTrainingDeps', { val: false, ack: true });
        this.setupTrainingDependencies().catch(err => this.log.error(`Training-Setup fehlgeschlagen: ${err.message}`));
      }
      return;
    }

    if (id === `${this.namespace}.control.door` || id === `${this.namespace}.control.light`) {
      if (state.ack) {
        return;
      }
      const isDoor = id.endsWith('.control.door');
      this.handleManualControl(isDoor ? 'door' : 'light', !!state.val, id).catch(err =>
        this.log.warn(`Manuelle Steuerung fehlgeschlagen: ${err.message}`)
      );
      return;
    }

    const doorStateId = String(this.config.doorStateId || '').trim();
    if (doorStateId && id === doorStateId) {
      const val = String(state.val ?? '').toLowerCase();
      const prev = this._lastDoorState;
      this._lastDoorState = val;
      this.setState('info.doorState', { val, ack: true }).catch(() => {});
      if ((val === 'open' || val === 'closed') && val !== prev) {
        let reason = 'Omlet/Extern';
        const expectedAdapterClose =
          val === 'closed' && this._expectedCloseUntil && Date.now() <= this._expectedCloseUntil;
        const recentlyCommanded =
          expectedAdapterClose ||
          (this._lastDoorCommandAt &&
            Date.now() - this._lastDoorCommandAt < 20000 &&
            this._lastDoorCommandVal === (val === 'open'));
        if (recentlyCommanded) {
          reason = this._lastDoorCommandReason || 'Adapter';
        } else if (
          val === 'closed' &&
          (this._precloseHolding ||
            this.getAutomationMode() === 'adapter' ||
            (this._doorOpenedByAdapter &&
              this._cycleToken &&
              !(this._expectedCloseUntil && Date.now() <= this._expectedCloseUntil)))
        ) {
          reason = 'Manuell';
        } else if (this._ruleBusy) {
          reason = 'Türregel';
        } else if (this._precloseActive) {
          reason = 'Verzögerung';
        }
        if (val === 'closed' && reason === 'Manuell') {
          this.markManualClosedToday();
        } else if (val === 'open') {
          this.clearManualClosedToday();
        }
        this.recordDoorEvent(val, reason).catch(() => {});
        this.updateAutomationStatus().catch(() => {});
      }

      if (val === 'closed' && prev !== 'closed') {
        if (this._precloseHolding) {
          this._manualClosedDuringHold = true;
          this.log.info('Türschluss während der Verzögerung erkannt – wird als manuell gewertet, Tür bleibt geschlossen');
          return;
        }
        if (this._precloseActive || this._ruleBusy) {
          this.log.debug('Türschluss während Preclose/Rule – ignoriert');
          return;
        }
        if (this._expectedCloseUntil && Date.now() <= this._expectedCloseUntil) {
          this._expectedCloseUntil = 0;
          this.log.debug('Türschluss durch eigenen Retry – kein neuer Prüfzyklus');
          return;
        }
        if (this._cycleToken) {
          if (this._doorOpenedByAdapter) {
            this._manualClosedDuringCycle = true;
            this.log.info('Türschluss während Retry erkannt – wird als manuell gewertet, Tür bleibt geschlossen');
          } else {
            this.log.info('Tür geschlossen, aber Prüfzyklus läuft bereits – ignoriert');
          }
          return;
        }
        this.isManualDoorClose()
          .then(manualClose => {
            if (manualClose) {
              this.markManualClosedToday();
            }
            if (this._cycleToken) {
              return;
            }
            this.log.info(`Tür wurde geschlossen – starte Prüfzyklus${manualClose ? ' (manuell erkannt – bleibt geschlossen)' : ''}`);
            return this.runCycle('Tür geschlossen', { manualClose });
          })
          .catch(err => this.log.error(`Prüfzyklus fehlgeschlagen: ${err.message}`));
      }
    }
  }

  /**
   * Heuristik: Omlet liefert keinen Grund für einen Türschluss. Wir leiten "manuell"
   * aus Modus/Lichtwert/Uhrzeit ab (nicht vom Adapter befohlen und nicht automatisch ausgelöst).
   *
   * @returns {Promise<boolean>} true wenn der Schluss wahrscheinlich manuell war
   */
  isExternalLightSource() {
    const source = String(this.config.lightLevelSource || 'omlet').trim().toLowerCase();
    return source === 'external' && !!String(this.config.lightLevelStateId || '').trim();
  }

  getLightLevelStateId() {
    if (this.isExternalLightSource()) {
      return String(this.config.lightLevelStateId || '').trim();
    }
    return `${this.namespace}.omlet.currentlightlevel`;
  }

  normalizeExternalLightLevel(raw) {
    const max = Math.max(1, this.num('lightLevelExternalMax', 1000));
    const pct = (Number(raw) / max) * 100;
    return Math.max(0, Math.min(100, Math.round(pct * 10) / 10));
  }

  async readLightLevel() {
    const lightStateId = this.getLightLevelStateId();
    const external = this.isExternalLightSource();
    const sourceLabel = external ? `Externer Datenpunkt (${lightStateId})` : 'Omlet (integriert)';
    await this.setStateAsync('info.lightLevelSource', { val: sourceLabel, ack: true }).catch(() => {});
    try {
      const state = await this.getAnyStateAsync(lightStateId);
      if (state && state.val !== null && state.val !== undefined && Number.isFinite(Number(state.val))) {
        const raw = Number(state.val);
        const lightLevel = external ? this.normalizeExternalLightLevel(raw) : raw;
        const summary = external
          ? `${lightLevel} % · Rohwert ${raw} (Max ${Math.max(1, this.num('lightLevelExternalMax', 1000))}) · ${sourceLabel}`
          : `${lightLevel} % · ${sourceLabel}`;
        await this.setStateAsync('info.lightLevelRaw', { val: raw, ack: true }).catch(() => {});
        await this.setStateAsync('info.lightLevel', { val: lightLevel, ack: true }).catch(() => {});
        await this.setStateAsync('info.lightLevelSummary', { val: summary, ack: true }).catch(() => {});
        return lightLevel;
      }
      await this.setStateAsync('info.lightLevelSummary', { val: `kein Wert · ${sourceLabel}`, ack: true }).catch(() => {});
    } catch (err) {
      this.log.debug(`Lichtwert ${lightStateId} nicht lesbar: ${err.message}`);
      await this.setStateAsync('info.lightLevelSummary', { val: `nicht lesbar · ${sourceLabel}`, ack: true }).catch(() => {});
    }
    return null;
  }

  async isManualDoorClose() {
    if (
      (this._lastDoorCommandVal === false && Date.now() - this._lastDoorCommandAt < 30000) ||
      (this._expectedCloseUntil && Date.now() <= this._expectedCloseUntil)
    ) {
      return false;
    }
    if (this.getAutomationMode() === 'adapter') {
      // Im Adapter-Modus ist die Omlet-Automatik auf manuell gestellt: jeder nicht vom Adapter befohlene Schluss ist manuell.
      return true;
    }
    const modeState = await this.getStateAsync('omlet.doormodeclose').catch(() => null);
    const closeMode = modeState && modeState.val ? String(modeState.val).toLowerCase() : '';
    if (closeMode === 'manual') {
      return true;
    }
    if (closeMode === 'time') {
      const stateId = String(this.config.precloseCloseTimeStateId || '').trim();
      const closeState = stateId ? await this.getAnyStateAsync(stateId).catch(() => null) : null;
      const closeMinutes = closeState
        ? this.parseTime(String(closeState.val || ''))
        : this.parseTime(this.config.precloseTime);
      if (closeMinutes === null) {
        return false;
      }
      const now = new Date();
      const nowMinutes = now.getHours() * 60 + now.getMinutes();
      let diff = nowMinutes - closeMinutes;
      if (diff < -720) {
        diff += 1440;
      } else if (diff > 720) {
        diff -= 1440;
      }
      return diff < -2 || diff > 15;
    }
    if (closeMode === 'light') {
      const thresholdState = await this.getStateAsync('omlet.LightLevelclose').catch(() => null);
      const threshold =
        thresholdState && thresholdState.val !== null && Number.isFinite(Number(thresholdState.val))
          ? Number(thresholdState.val)
          : null;
      const lightLevel = await this.readLightLevel();
      if (threshold !== null && lightLevel !== null) {
        return lightLevel > threshold;
      }
    }
    return false;
  }

  /**
   * @param {string} reason - why the cycle started
   * @param {{firstDelayMs?: number, manualClose?: boolean}} [opts] - options
   */
  async runCycle(reason, opts = {}) {
    if (this._cycleToken) {
      this.log.info('Prüfzyklus läuft bereits – neuer Start ignoriert');
      return;
    }
    const token = {};
    this._cycleToken = token;
    this._manualClosedDuringCycle = false;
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

      if (opts.manualClose) {
        await this.finishFailed(
          `Tür wurde manuell geschlossen – bleibt geschlossen (${check.count} von ${target} Hühnern im Stall)`,
          check
        );
        return;
      }

      const mode = this.getAutomationMode();
      if (mode !== 'manual' && this._manualClosedDay !== this.todayKey()) {
        const handled = await this.runPrecloseHold(null, {
          reason: `Tür geschlossen (${check.count} von ${target} Hühnern erkannt)`,
          lightOn: this.config.precloseLightOn !== false,
          closeWhenAllInside: false,
          initialCheck: check,
          doorClosed: true
        });
        if (handled) {
          return;
        }
      }

      if (mode !== 'omlet' || !this.config.retryEnabled) {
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

        if (this.isNightLockActive() || this._manualClosedDay === this.todayKey()) {
          await this.finishFailed(
            `Nur ${check.count} von ${target} Hühnern im Stall – automatisches Öffnen blockiert (Nachtruhe/manuell geschlossen)`,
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
        const opened = await this.setControl(doorControlId, true, `Retry: öffnen (Versuch ${attempt}/${maxRetries})`);
        if (!opened) {
          await this.setControl(this.config.lightControlId, false);
          await this.finishFailed(
            `Nur ${check.count} von ${target} Hühnern im Stall – automatisches Öffnen blockiert (Nachtruhe/manuell geschlossen)`,
            check
          );
          return;
        }
        this._doorOpenedByAdapter = true;

        await this.sleep(lightDurationMs);
        if (aborted()) {
          await this.closeDoorAndLight();
          return;
        }
        if (this._manualClosedDuringCycle) {
          this._manualClosedDuringCycle = false;
          this._doorOpenedByAdapter = false;
          this.markManualClosedToday();
          await this.setControl(this.config.lightControlId, false);
          await this.finishFailed(
            `Tür wurde manuell geschlossen – bleibt geschlossen (${check.count} von ${target} Hühnern im Stall)`,
            check
          );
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

      let vlmCount = null;
      if (this.config.collectSnapshots) {
        try {
          const trainingInfo = await this.saveTrainingSnapshot(jpeg);
          if (trainingInfo && trainingInfo.vlmCount !== null && trainingInfo.vlmCount !== undefined) {
            vlmCount = trainingInfo.vlmCount;
          }
        } catch (err) {
          this.log.warn(`Trainingsbild konnte nicht gespeichert werden: ${err.message}`);
        }
      }
      return await this.evaluateJpeg(jpeg, { snapshotPath, vlmCount });
    } catch (err) {
      const message = err && err.message ? err.message : String(err);
      this.log.error(`Snapshot/Prüfung fehlgeschlagen: ${message}`);
      await this.setStateAsync('info.connection', { val: false, ack: true }).catch(() => {});
      await this.setStateAsync('info.lastError', { val: message, ack: true }).catch(() => {});
      return { ok: false, error: `Snapshot/Prüfung fehlgeschlagen: ${message}`, snapshotPath: '' };
    }
  }

  async evaluateJpeg(jpeg, { snapshotPath = '', vlmCount = null } = {}) {
    try {
      const backend = this.getCountingBackend();
      let result;
      if (backend === 'blablador') {
        result = await this.callBlablador(jpeg);
      } else {
        if (!this._detector) {
          const error = `Kein Zählmodell geladen (${this._modelPath || 'model.onnx'} fehlt)`;
          await this.setStateAsync('info.lastError', { val: error, ack: true });
          return { ok: false, error, snapshotPath };
        }
        result = await this._detector.detect(jpeg);
      }
      const target = Math.max(1, Math.round(this.num('targetCount', 6)));
      await this.setStateAsync('info.count', { val: result.count, ack: true });
      await this.setStateAsync('info.lastCheck', { val: new Date().toISOString(), ack: true });
      await this.setStateAsync('info.allInside', { val: result.count === target, ack: true });
      await this.updateCountDisplay();
      await this.recordMetric({
        backend,
        modelVersion: this.getModelVersion(),
        count: result.count,
        target,
        vlmCount
      }).catch(err => this.log.debug(`Metrik konnte nicht gespeichert werden: ${err.message}`));
      await this.setStateAsync('info.lastError', { val: '', ack: true });
      this.log.info(
        `Zählung (${backend}${backend === 'blablador' ? `/${result.model || this.config.blabladorModel}` : ''}): ${result.count} Huhn/Hühner erkannt (Soll: ${target})`
      );
      return { ok: true, count: result.count, snapshotPath };
    } catch (err) {
      const message = err && err.message ? err.message : String(err);
      this.log.error(`Zählung fehlgeschlagen: ${message}`);
      await this.setStateAsync('info.lastError', { val: message, ack: true }).catch(() => {});
      return { ok: false, error: message, snapshotPath };
    }
  }

  async saveSnapshot(buffer) {
    await fs.promises.mkdir(this._instanceDir, { recursive: true });
    const snapshotPath = path.join(this._instanceDir, 'snapshot.jpg');
    await fs.promises.writeFile(snapshotPath, buffer);
    return snapshotPath;
  }

  getDatasetDirs() {
    const root = path.join(this._instanceDir, 'dataset');
    return {
      root,
      images: path.join(root, 'images'),
      labels: path.join(root, 'labels')
    };
  }

  async saveTrainingSnapshot(buffer) {
    const imagesDir = this.getDatasetDirs().images;
    await fs.promises.mkdir(imagesDir, { recursive: true });
    const now = new Date();
    const pad = n => String(n).padStart(2, '0');
    const stamp =
      `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}` +
      `_${pad(now.getHours())}-${pad(now.getMinutes())}-${pad(now.getSeconds())}`;
    let filePath = path.join(imagesDir, `snapshot_${stamp}.jpg`);
    let suffix = 1;
    while (fs.existsSync(filePath)) {
      filePath = path.join(imagesDir, `snapshot_${stamp}_${suffix++}.jpg`);
    }
    await fs.promises.writeFile(filePath, buffer);
    this.log.debug(`Trainingsbild gespeichert: ${filePath}`);
    let vlmCount = null;
    if (this.config.autoLabelSnapshots) {
      try {
        const labeled = await this.autoLabelSnapshot(filePath, buffer);
        if (labeled) {
          vlmCount = labeled.count;
        }
      } catch (err) {
        this.log.warn(`Auto-Labeling fehlgeschlagen: ${err.message}`);
      }
    }
    await this.pruneDataset(imagesDir).catch(() => {});
    await this.enforceDatasetLimit(imagesDir).catch(() => {});
    await this.updateDatasetSize().catch(() => {});
    this.maybeAutoTrain().catch(err => this.log.debug(`Auto-Training-Check: ${err.message}`));
    return { filePath, vlmCount };
  }

  async recordMetric({ backend, modelVersion, count, target, vlmCount }) {
    const metricsPath = path.join(this._instanceDir, 'metrics.json');
    let metrics = { entries: [] };
    try {
      const raw = await fs.promises.readFile(metricsPath, 'utf8');
      const parsed = JSON.parse(raw);
      if (parsed && Array.isArray(parsed.entries)) {
        metrics = parsed;
      }
    } catch {
      // first write
    }
    const entry = {
      ts: new Date().toISOString(),
      backend,
      modelVersion,
      count,
      target,
      vlmCount: vlmCount === null || vlmCount === undefined ? null : vlmCount,
      okTarget: count === target,
      okVlm: vlmCount === null || vlmCount === undefined ? null : count === vlmCount
    };
    metrics.entries.push(entry);
    if (metrics.entries.length > 500) {
      metrics.entries = metrics.entries.slice(-500);
    }
    await fs.promises.mkdir(this._instanceDir, { recursive: true });
    await fs.promises.writeFile(metricsPath, JSON.stringify(metrics, null, 2));

    const sameModel = metrics.entries.filter(e => e.modelVersion === modelVersion && e.backend === backend);
    const recent = sameModel.slice(-20);
    const rate = recent.length
      ? Math.round((recent.filter(e => e.okTarget).length / recent.length) * 1000) / 10
      : 0;
    const vlmRecent = sameModel.filter(e => e.okVlm !== null).slice(-50);
    const vlmRate = vlmRecent.length
      ? Math.round((vlmRecent.filter(e => e.okVlm).length / vlmRecent.length) * 1000) / 10
      : 0;
    await this.setStateAsync('info.modelVersion', { val: modelVersion, ack: true });
    await this.setStateAsync('info.evaluationCount', { val: sameModel.length, ack: true });
    await this.setStateAsync('info.recognitionRate', { val: rate, ack: true });
    await this.setStateAsync('info.vlmAgreementRate', { val: vlmRate, ack: true });
  }

  async autoLabelSnapshot(imagePath, buffer) {
    const apiKey = String(this.config.blabladorApiKey || '').trim();
    if (!apiKey) {
      this.log.warn('Auto-Labeling ist aktiv, aber kein Blablador-API-Key konfiguriert');
      return;
    }
    const result = await this.callBlablador(buffer);
    const labelsDir = this.getDatasetDirs().labels;
    await fs.promises.mkdir(labelsDir, { recursive: true });
    const stem = path.basename(imagePath, path.extname(imagePath));
    const lines = [];
    for (const box of result.boxes) {
      const [x1, y1, x2, y2] = box.map(v => Math.max(0, Math.min(1000, Number(v))));
      const bw = (x2 - x1) / 1000;
      const bh = (y2 - y1) / 1000;
      if (bw <= 0.002 || bh <= 0.002) {
        continue;
      }
      lines.push(`0 ${((x1 + x2) / 2000).toFixed(6)} ${((y1 + y2) / 2000).toFixed(6)} ${bw.toFixed(6)} ${bh.toFixed(6)}`);
    }
    await fs.promises.writeFile(path.join(labelsDir, `${stem}.txt`), lines.length ? `${lines.join('\n')}\n` : '');
    await this.updateLabeledCount();
    this.log.info(`Trainingsbild automatisch gelabelt: ${result.count} Huhn/Hühner erkannt (${stem})`);
    return { count: result.count, boxes: result.boxes };
  }

  async updateLabeledCount() {
    let count = 0;
    try {
      const entries = await fs.promises.readdir(this.getDatasetDirs().labels);
      count = entries.filter(name => name.endsWith('.txt')).length;
    } catch {
      count = 0;
    }
    await this.setStateAsync('info.labeledCount', { val: count, ack: true });
    return count;
  }

  async maybeAutoTrain() {
    if (!this.config.autoTrainEnabled || this._trainProcess || this.trainingPreconditions()) {
      return;
    }
    const script = this.resolveTrainingScript();
    if (!script) {
      return;
    }
    const everyN = Math.max(1, Math.round(this.num('autoTrainEveryN', 20)));
    const labeled = await this.updateLabeledCount();
    const lastState = await this.getStateAsync('info.lastTrainingCount');
    const last = lastState && lastState.val ? Number(lastState.val) || 0 : 0;
    if (labeled >= last + everyN) {
      this.log.info(`Auto-Training: ${labeled} gelabelte Bilder vorhanden (${labeled - last} neu) – starte Training`);
      await this.runTraining();
    }
  }

  async listSnapshotFiles(imagesDir) {
    let entries;
    try {
      entries = await fs.promises.readdir(imagesDir);
    } catch {
      return [];
    }
    const files = [];
    for (const name of entries) {
      if (!/^snapshot_.*\.jpg$/.test(name)) {
        continue;
      }
      const full = path.join(imagesDir, name);
      try {
        const stat = await fs.promises.stat(full);
        files.push({ full, size: stat.size, mtimeMs: stat.mtimeMs });
      } catch {
        // ignore individual file errors
      }
    }
    return files;
  }

  async pruneDataset(imagesDir) {
    const keepDays = this.num('datasetKeepDays', 90);
    if (keepDays <= 0) {
      return;
    }
    const cutoff = Date.now() - keepDays * 86400000;
    for (const file of await this.listSnapshotFiles(imagesDir)) {
      if (file.mtimeMs < cutoff) {
        await fs.promises.unlink(file.full).catch(() => {});
      }
    }
  }

  async enforceDatasetLimit(imagesDir) {
    const maxMB = this.num('datasetMaxMB', 200);
    if (maxMB <= 0) {
      return;
    }
    const maxBytes = maxMB * 1024 * 1024;
    const files = (await this.listSnapshotFiles(imagesDir)).sort((a, b) => a.mtimeMs - b.mtimeMs);
    let total = files.reduce((sum, f) => sum + f.size, 0);
    while (total > maxBytes && files.length) {
      const oldest = files.shift();
      await fs.promises.unlink(oldest.full).catch(() => {});
      total -= oldest.size;
      this.log.info(`Trainingsbilder-Limit (${maxMB} MB) erreicht – ältestes Bild entfernt: ${path.basename(oldest.full)}`);
    }
  }

  async updateDatasetSize() {
    const imagesDir = this.getDatasetDirs().images;
    const files = await this.listSnapshotFiles(imagesDir);
    const totalBytes = files.reduce((sum, f) => sum + f.size, 0);
    const sizeMB = Math.round((totalBytes / 1024 / 1024) * 10) / 10;
    await this.setStateAsync('info.datasetSizeMB', { val: sizeMB, ack: true });
    return sizeMB;
  }

  async handleManualControl(kind, value, stateId) {
    const isDoor = kind === 'door';
    const targetId = String((isDoor ? this.config.doorControlId : this.config.lightControlId) || '').trim();
    if (!targetId) {
      this.log.warn(`Kein ${isDoor ? 'Tür' : 'Licht'}-Steuer-Datenpunkt konfiguriert`);
      await this.setStateAsync(stateId, { val: false, ack: true }).catch(() => {});
      return;
    }
    this.log.info(`Manuelle Steuerung: ${isDoor ? 'Tür' : 'Licht'} = ${value}`);
    await this.setControl(targetId, value, `Manuell: ${isDoor ? 'Tür' : 'Licht'}`);
    await this.setStateAsync(stateId, { val: value, ack: true });
  }

  getSystemMemoryMB() {
    try {
      const meminfo = fs.readFileSync('/proc/meminfo', 'utf8');
      const match = meminfo.match(/^MemTotal:\s+(\d+)\s+kB$/m);
      return match ? Math.round(Number(match[1]) / 1024) : 0;
    } catch {
      return 0;
    }
  }

  trainingPreconditions() {
    if (!this.config.devTrainingEnabled) {
      return 'Training ist ein Entwicklungs-Feature – bitte zuerst im Tab „KI & Modell“ aktivieren';
    }
    const ramMB = this.getSystemMemoryMB();
    if (ramMB > 0 && ramMB < MIN_TRAINING_RAM_MB) {
      return `Zu wenig RAM für Training (${ramMB} MB erkannt, mindestens ${MIN_TRAINING_RAM_MB} MB nötig)`;
    }
    return '';
  }

  getTrainingPython() {
    const configured = String(this.config.trainPython || '').trim() || 'python3';
    const venvPython = path.join(this._instanceDir, 'training_venv', 'bin', 'python');
    if (configured === 'python3' && fs.existsSync(venvPython)) {
      return venvPython;
    }
    return configured;
  }

  async setupTrainingDependencies() {
    if (this._trainSetupProcess) {
      this.log.warn('Einrichtung der Trainingsumgebung läuft bereits');
      return;
    }
    const pre = this.trainingPreconditions();
    if (pre) {
      this.log.warn(pre);
      return;
    }
    const script = path.join(__dirname, 'tools', 'setup_training.sh');
    if (!fs.existsSync(script)) {
      this.log.warn(`Setup-Skript nicht gefunden: ${script}`);
      return;
    }
    const venvDir = path.join(this._instanceDir, 'training_venv');
    const args = [script, '--venv', venvDir, '--python', 'python3'];
    this.log.info(`Starte Einrichtung der Trainingsumgebung: bash ${args.join(' ')}`);
    await this.setStateAsync('info.trainingSetupActive', { val: true, ack: true });
    const child = spawn('bash', args, { cwd: path.dirname(script) });
    this._trainSetupProcess = child;
    const logChunk = (chunk, level) => {
      for (const line of String(chunk).split(/\r?\n/)) {
        if (line.trim()) {
          this.log[level](`[training-setup] ${line.trim()}`);
        }
      }
    };
    child.stdout.on('data', chunk => logChunk(chunk, 'info'));
    child.stderr.on('data', chunk => logChunk(chunk, 'warn'));
    child.on('error', err => {
      this.log.error(`Training-Setup konnte nicht gestartet werden: ${err.message}`);
    });
    child.on('close', async code => {
      this._trainSetupProcess = null;
      await this.setStateAsync('info.trainingSetupActive', { val: false, ack: true }).catch(() => {});
      if (this._shuttingDown) {
        return;
      }
      if (code === 0) {
        this.log.info('Trainingsumgebung eingerichtet – Abhängigkeiten installiert');
      } else {
        const message = `Einrichtung der Trainingsumgebung fehlgeschlagen (Exit-Code ${code}) – Details im Log`;
        this.log.error(message);
        await this.setStateAsync('info.lastError', { val: message, ack: true }).catch(() => {});
      }
    });
  }

  resolveTrainingScript() {
    const configured = String(this.config.trainScript || '').trim();
    const candidates = [];
    if (configured) {
      candidates.push(configured);
      if (!path.isAbsolute(configured)) {
        candidates.push(path.resolve(__dirname, configured));
      }
    } else {
      candidates.push(path.join(__dirname, 'tools', 'train.py'));
    }
    for (const candidate of candidates) {
      try {
        if (fs.statSync(candidate).isFile()) {
          return candidate;
        }
      } catch {
        // candidate does not exist – try next
      }
    }
    return '';
  }

  async runTraining() {
    if (this._trainProcess) {
      this.log.warn('Modell-Training läuft bereits');
      return;
    }
    const pre = this.trainingPreconditions();
    if (pre) {
      this.log.warn(pre);
      return;
    }
    const script = this.resolveTrainingScript();
    if (!script) {
      this.log.warn('Kein Trainingsskript gefunden (trainScript in der Konfiguration oder mitgeliefertes tools/train.py)');
      return;
    }
    const dirs = this.getDatasetDirs();
    if (!fs.existsSync(dirs.labels)) {
      this.log.warn(`Kein Label-Verzeichnis gefunden: ${dirs.labels} (zuerst Bilder labeln)`);
      return;
    }
    const python = this.getTrainingPython();
    const output = this._modelPath || this.resolveModelPath();
    const args = [
      script,
      '--images',
      dirs.images,
      '--labels',
      dirs.labels,
      '--output',
      output,
      '--epochs',
      String(Math.max(1, Math.round(this.num('trainEpochs', 80)))),
      '--imgsz',
      String(Math.max(128, Math.round(this.num('trainImgsz', 640)))),
      '--workdir',
      path.join(this._instanceDir, 'training_data')
    ];
    this.log.info(`Starte Modell-Training: ${python} ${args.join(' ')}`);
    const backupPath = `${output}.bak`;
    let backupCreated = false;
    if (fs.existsSync(output)) {
      await fs.promises.copyFile(output, backupPath).catch(() => {});
      backupCreated = fs.existsSync(backupPath);
    }
    await this.setStateAsync('info.trainingActive', { val: true, ack: true });
    await this.setStatus('training');

    const child = spawn(python, args, { cwd: path.dirname(script) });
    this._trainProcess = child;
    const logChunk = (chunk, level) => {
      for (const line of String(chunk).split(/\r?\n/)) {
        if (line.trim()) {
          this.log[level](`[training] ${line.trim()}`);
        }
      }
    };
    child.stdout.on('data', chunk => logChunk(chunk, 'info'));
    child.stderr.on('data', chunk => logChunk(chunk, 'debug'));
    child.on('error', err => {
      this.log.error(`Trainingsprozess konnte nicht gestartet werden: ${err.message}`);
    });
    child.on('close', async code => {
      this._trainProcess = null;
      await this.setStateAsync('info.trainingActive', { val: false, ack: true }).catch(() => {});
      if (this._shuttingDown) {
        return;
      }
      if (code === 0) {
        this.log.info(`Modell-Training abgeschlossen, lade ${output}`);
        await this.loadDetector();
        const labeled = await this.updateLabeledCount().catch(() => 0);
        await this.setStateAsync('info.lastTrainingCount', { val: labeled, ack: true }).catch(() => {});
        await this.setStatus('idle');
      } else {
        if (backupCreated) {
          await fs.promises.copyFile(backupPath, output).catch(() => {});
          await this.loadDetector().catch(() => {});
        }
        const message = `Modell-Training fehlgeschlagen (Exit-Code ${code})${backupCreated ? ' – vorheriges Modell wiederhergestellt' : ''}`;
        this.log.error(message);
        await this.setStateAsync('info.lastError', { val: message, ack: true }).catch(() => {});
        await this.setStatus('idle');
      }
    });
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

  async setControl(id, value, reason = '') {
    const target = String(id || '').trim();
    if (!target) {
      return false;
    }
    const doorControlId = String(this.config.doorControlId || '').trim();
    if (doorControlId && target === doorControlId) {
      if (value) {
        const reasonText = String(reason || 'Adapter');
        const explicitManual = /^Manuell/i.test(reasonText);
        if (!explicitManual) {
          if (this._manualClosedDay === this.todayKey()) {
            this.log.warn(`Automatisches Öffnen blockiert: Tür wurde heute manuell geschlossen (${reasonText})`);
            return false;
          }
          if (this.isNightLockActive()) {
            this.log.warn(`Automatisches Öffnen blockiert: Nachtruhe aktiv (${reasonText})`);
            return false;
          }
        }
      }
      this._lastDoorCommandAt = Date.now();
      this._lastDoorCommandVal = !!value;
      this._lastDoorCommandReason = reason || 'Adapter';
    }
    if (this.isOwnId(target)) {
      await this.setStateAsync(target, { val: value, ack: false });
    } else {
      await this.setForeignStateAsync(target, { val: value, ack: false });
    }
    this.log.debug(`Setze ${target} = ${value}`);
    return true;
  }

  async closeDoorAndLight() {
    this._expectedCloseUntil = Date.now() + 120000;
    await this.setControl(this.config.doorControlId, false, 'Adapter: schließen');
    await this.setControl(this.config.lightControlId, false);
    this._doorOpenedByAdapter = false;
    this.log.info('Tür geschlossen, Licht aus');
  }

  sendTelegram(caption, snapshotPath) {
    if (!this.config.notificationsEnabled) {
      this.log.debug('Benachrichtigungen sind deaktiviert – Telegram-Nachricht übersprungen');
      return;
    }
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

  async precloseSchedulerLoop() {
    while (!this._shuttingDown) {
      await this.sleep(30000);
      if (this._shuttingDown) {
        return;
      }
      try {
        await this.checkPrecloseSchedule();
        await this.checkLightPreclose();
      } catch (err) {
        this.log.debug(`Preclose-Scheduler Fehler: ${err.message}`);
      }
    }
  }

  /**
   * Erkennt eine bevorstehende Schließung über den Lichtsensor-Modus der Omlet-Tür:
   * closeMode = "light" und aktueller Lichtwert <= konfigurierte Schließ-Schwelle.
   * Stellt die Tür-Automatik auf manuell um und startet die Verlängerung.
   */
  async checkLightPreclose() {
    if (this._precloseActive || this._precloseHolding || this._shuttingDown) {
      return;
    }
    if (this.getAutomationMode() !== 'omlet' || !this.config.precloseHoldEnabled) {
      return;
    }
    const doorStateId = String(this.config.doorStateId || '').trim();
    if (!doorStateId) {
      return;
    }
    const doorState = await this.getAnyStateAsync(doorStateId).catch(() => null);
    if (!doorState || String(doorState.val || '').toLowerCase() !== 'open') {
      return;
    }
    const modeState = await this.getStateAsync('omlet.doormodeclose').catch(() => null);
    if (!modeState || String(modeState.val || '').toLowerCase() !== 'light') {
      return;
    }
    const thresholdState = await this.getStateAsync('omlet.LightLevelclose').catch(() => null);
    const threshold =
      thresholdState && thresholdState.val !== null && Number.isFinite(Number(thresholdState.val))
        ? Number(thresholdState.val)
        : null;
    const lightLevel = await this.readLightLevel();
    if (threshold === null || lightLevel === null || lightLevel > threshold) {
      return;
    }
    const now = new Date();
    const dateKey = `${now.getFullYear()}-${now.getMonth() + 1}-${now.getDate()}`;
    if (this._lightPrecloseHandledDate === dateKey) {
      return;
    }
    this._lightPrecloseHandledDate = dateKey;
    const reason = `Türschließung per Lichtsensor (Lichtwert ${lightLevel}, Schwelle ${threshold})`;
    this.log.info(`${reason} erkannt – verhindere Schließung und prüfe Hühner`);
    this.runPrecloseHold(null, {
      reason,
      lightOn: this.config.precloseLightOn !== false,
      closeWhenAllInside: true,
      doorClosed: false
    }).catch(err => {
      this.log.error(`Licht-Preclose fehlgeschlagen: ${err.message}`);
      this._precloseActive = false;
      this._precloseHolding = false;
    });
  }

  async getPlannedCloseMinutes() {
    const override = this.parseTime(this.config.precloseTime);
    if (override !== null) {
      return override;
    }
    const stateId = String(this.config.precloseCloseTimeStateId || '').trim();
    if (!stateId) {
      return null;
    }
    try {
      const st = await this.getAnyStateAsync(stateId);
      if (st && st.val !== undefined && st.val !== null) {
        return this.parseTime(String(st.val));
      }
    } catch (err) {
      this.log.debug(`Geplante Schließzeit ${stateId} nicht lesbar: ${err.message}`);
    }
    return null;
  }

  async checkPrecloseSchedule() {
    if (this._precloseActive || this._precloseHolding || this._shuttingDown) {
      return;
    }
    if (this.getAutomationMode() !== 'omlet' || !this.config.precloseHoldEnabled) {
      return;
    }
    const closeMinutes = await this.getPlannedCloseMinutes();
    if (closeMinutes === null) {
      return;
    }
    const now = new Date();
    const nowMinutes = now.getHours() * 60 + now.getMinutes();
    const leadMin = Math.max(0, Math.round(this.num('precloseLeadMin', 5)));
    const dateKey = `${now.getFullYear()}-${now.getMonth() + 1}-${now.getDate()}`;
    if (this._precloseHandledDate === dateKey) {
      return;
    }
    if (nowMinutes < closeMinutes - leadMin || nowMinutes > closeMinutes + 1) {
      return;
    }
    if (this._lastDoorState === 'closed') {
      return;
    }
    this._precloseHandledDate = dateKey;
    this.runPrecloseHold(closeMinutes).catch(err => {
      this.log.error(`Preclose-Hold fehlgeschlagen: ${err.message}`);
      this._precloseActive = false;
      this._precloseHolding = false;
      this.setStateAsync('info.precloseStatus', { val: 'error', ack: true }).catch(() => {});
    });
  }

  async runPrecloseHold(closeMinutes, opts = {}) {
    if (this._precloseActive) {
      return false;
    }
    this._precloseActive = true;
    this._manualClosedDuringHold = false;
    if (this._manualClosedDay === this.todayKey()) {
      this._precloseActive = false;
      this.log.info('Schließverzögerung übersprungen: Tür wurde heute manuell geschlossen');
      return true;
    }
    const target = Math.max(1, Math.round(this.num('targetCount', 6)));
    const holdMin = Math.max(1, this.num('precloseHoldMin', 20));
    const intervalMin = Math.max(0.25, this.num('precloseCheckIntervalMin', 1));
    const lightOn = opts.lightOn !== undefined ? !!opts.lightOn : this.config.precloseLightOn !== false;
    const closeWhenAllInside = !!opts.closeWhenAllInside;
    const closeLabel =
      closeMinutes === null || closeMinutes === undefined
        ? ''
        : `${String(Math.floor(closeMinutes / 60)).padStart(2, '0')}:${String(closeMinutes % 60).padStart(2, '0')}`;
    const reason = opts.reason || `Türschließung um ${closeLabel}`;
    const doorControlId = String(this.config.doorControlId || '').trim();
    let restoreModes = null;
    try {
      if (this._omlet && this._omlet.enabled) {
        try {
          restoreModes = await this._omlet.setDoorModes({ openMode: 'manual', closeMode: 'manual' });
          if (restoreModes) {
            this.log.info('Omlet-Tür-Automatik während der Verlängerung auf manuell gestellt (Lichtsensor kann die Tür nicht schließen)');
          } else {
            this.log.warn('Omlet-Tür-Automatik konnte nicht auf manuell gestellt werden – öffne bei Bedarf erneut');
          }
        } catch (err) {
          this.log.warn(`Omlet-Tür-Automatik konnte nicht auf manuell gestellt werden: ${err.message}`);
        }
      }
      this.log.info(`${reason}: prüfe, ob alle Hühner im Stall sind`);
      await this.setStateAsync('info.precloseStatus', { val: 'checking', ack: true });
      let check = opts.initialCheck || (await this.performCheck());
      if (this._shuttingDown) {
        return false;
      }
      if (!check.ok) {
        this.log.warn(`Preclose-Prüfung fehlgeschlagen: ${check.error}`);
        await this.setStateAsync('info.precloseStatus', { val: 'idle', ack: true });
        return false;
      }
      if (check.count === target) {
        if (closeWhenAllInside && doorControlId) {
          this._expectedCloseUntil = Date.now() + 120000;
          await this.setControl(doorControlId, false, 'Verzögerung: schließen');
          if (lightOn) {
            await this.setControl(this.config.lightControlId, false);
          }
          this.log.info(`Alle ${target} Hühner im Stall – Tür geschlossen, Licht aus`);
          this.sendTelegram(`🐔 Alle ${target} Hühner sind im Stall – Tür geschlossen, Licht aus.`, check && check.snapshotPath ? check.snapshotPath : '');
          await this.setStateAsync('info.precloseStatus', { val: 'released', ack: true });
          await this.setStatus('done');
          return true;
        }
        this.log.info(`Alle ${target} Hühner im Stall – ${reason} kann stattfinden`);
        await this.setStateAsync('info.precloseStatus', { val: 'idle', ack: true });
        return true;
      }

      if (!doorControlId) {
        this.log.warn('Kein Tür-Steuer-Datenpunkt konfiguriert – kann Schließung nicht verzögern');
        await this.setStateAsync('info.precloseStatus', { val: 'error', ack: true });
        return false;
      }
      if (this.isNightLockActive()) {
        this.log.warn(`Nachtruhe aktiv – Tür bleibt geschlossen (${check.count} von ${target} Hühnern im Stall)`);
        this._expectedCloseUntil = Date.now() + 120000;
        await this.setControl(doorControlId, false, 'Nachtruhe: schließen');
        if (lightOn) {
          await this.setControl(this.config.lightControlId, false);
        }
        this._precloseHolding = false;
        this._doorOpenedByAdapter = false;
        await this.setStateAsync('info.precloseStatus', { val: 'released', ack: true });
        await this.finishFailed(`Nachtruhe aktiv – nur ${check.count} von ${target} Hühnern im Stall, Tür bleibt geschlossen`, check);
        return true;
      }
      const holdMsg = opts.doorClosed
        ? `Tür wurde geschlossen, aber nur ${check.count} von ${target} Hühnern im Stall – öffne wieder und halte offen (max. ${Math.round(holdMin)} min${lightOn ? ', Licht an' : ''})`
        : `${reason}: nur ${check.count} von ${target} Hühnern im Stall – Türschließung wird verzögert (max. ${Math.round(holdMin)} min${lightOn ? ', Licht an' : ''})`;
      this.log.warn(holdMsg);
      this.sendTelegram(`🐔 ${holdMsg}`, check && check.snapshotPath ? check.snapshotPath : '');
      await this.setStateAsync('info.precloseStatus', { val: 'holding', ack: true });
      if (lightOn) {
        await this.setControl(this.config.lightControlId, true);
      }
      const opened = await this.setControl(doorControlId, true, 'Verzögerung: öffnen');
      if (!opened) {
        if (lightOn) {
          await this.setControl(this.config.lightControlId, false);
        }
        this._precloseHolding = false;
        this._doorOpenedByAdapter = false;
        await this.setStateAsync('info.precloseStatus', { val: 'released', ack: true });
        await this.finishFailed(
          `Nur ${check.count} von ${target} Hühnern im Stall – automatisches Öffnen blockiert (Nachtruhe/manuell geschlossen)`,
          check
        );
        return true;
      }
      this._precloseHolding = true;
      this._doorOpenedByAdapter = true;

      const start = Date.now();
      const holdMs = holdMin * 60000;
      let success = false;
      let manualClosed = false;
      while (!this._shuttingDown && Date.now() - start < holdMs) {
        await this.sleep(intervalMin * 60000);
        if (this._shuttingDown) {
          return;
        }
        if (this.isNightLockActive()) {
          this.log.warn('Nachtruhe aktiv – Schließverzögerung wird beendet, Tür wird geschlossen');
          break;
        }
        if (this._manualClosedDuringHold) {
          manualClosed = true;
          break;
        }
        // Während des Holds ist die Omlet-Automatik auf manuell gestellt – ein Türschluss kommt also von Hand.
        const doorStateId = String(this.config.doorStateId || '').trim();
        if (doorStateId) {
          try {
            const ds = await this.getAnyStateAsync(doorStateId);
            if (ds && String(ds.val || '').toLowerCase() === 'closed') {
              manualClosed = true;
              break;
            }
          } catch {
            // ignore
          }
        }
        check = await this.performCheck();
        if (this._shuttingDown) {
          return;
        }
        if (check.ok && check.count === target) {
          success = true;
          break;
        }
        if (check.ok) {
          this.log.info(`Hold läuft: ${check.count} von ${target} Hühnern im Stall (${Math.ceil((holdMs - (Date.now() - start)) / 60000)} min übrig)`);
        }
      }

      if (manualClosed) {
        this.log.info('Tür wurde während der Verzögerung manuell geschlossen – bleibt geschlossen, Verzögerung beendet');
        this.markManualClosedToday();
        this.sendTelegram('🐔 Tür wurde während der Verzögerung manuell geschlossen – bleibt geschlossen.', '');
        if (lightOn) {
          await this.setControl(this.config.lightControlId, false);
        }
        this._precloseHolding = false;
        this._doorOpenedByAdapter = false;
        await this.setStateAsync('info.precloseStatus', { val: 'released', ack: true });
        await this.setStatus('idle');
        return true;
      }

      this._expectedCloseUntil = Date.now() + 120000;
      await this.setControl(doorControlId, false, 'Verzögerung: schließen');
      if (lightOn) {
        await this.setControl(this.config.lightControlId, false);
      }
      this._precloseHolding = false;
      this._doorOpenedByAdapter = false;
      if (success) {
        const successMsg = `Alle ${target} Hühner sind im Stall – Tür geschlossen, Licht aus`;
        this.log.info(successMsg);
        this.sendTelegram(`🐔 ${successMsg}`, check && check.snapshotPath ? check.snapshotPath : '');
        await this.setStateAsync('info.precloseStatus', { val: 'released', ack: true });
        await this.setStatus('done');
        return true;
      }
      const message = `${reason}: um ${Math.round(holdMin)} min verzögert, aber nur ${check.ok ? check.count : '?'} von ${target} Hühnern erkannt – Tür jetzt geschlossen`;
      this.log.warn(message);
      await this.setStateAsync('info.precloseStatus', { val: 'timeout', ack: true });
      await this.finishFailed(message, check);
      return true;
    } finally {
      if (restoreModes && this._omlet && this._omlet.enabled) {
        try {
          await this._omlet.setDoorModes(restoreModes);
          this.log.info('Omlet-Tür-Automatik nach der Verlängerung wiederhergestellt');
        } catch (err) {
          this.log.warn(`Omlet-Tür-Automatik konnte nicht wiederhergestellt werden: ${err.message}`);
        }
      }
      this._precloseActive = false;
      this._precloseHolding = false;
    }
  }

  async doorRulesLoop() {
    await this.sleep(5000);
    while (!this._shuttingDown) {
      try {
        await this.checkDoorRules();
      } catch (err) {
        this.log.debug(`Türregeln Fehler: ${err.message}`);
      }
      await this.sleep(15000);
    }
  }

  async getDoorRuleInputs() {
    const doorStateId = String(this.config.doorStateId || '').trim();
    let doorState = null;
    if (doorStateId) {
      const st = await this.getAnyStateAsync(doorStateId);
      if (st && st.val !== undefined && st.val !== null) {
        doorState = String(st.val).toLowerCase();
      }
    }
    const lightLevel = await this.readLightLevel();
    const modeState = await this.getStateAsync('control.doorAutoMode');
    const mode = modeState && modeState.val ? String(modeState.val) : 'auto';
    const now = new Date();
    const minutes = now.getHours() * 60 + now.getMinutes();
    return { doorState, lightLevel, mode, now, minutes };
  }

  async checkDoorRules() {
    if (this.getAutomationMode() !== 'adapter' || this._shuttingDown) {
      return;
    }
    const doorControlId = String(this.config.doorControlId || '').trim();
    if (!doorControlId) {
      return;
    }
    const { doorState, lightLevel, mode, now, minutes } = await this.getDoorRuleInputs();
    if (!doorState) {
      return;
    }
    const isClosed = doorState === 'closed';
    const isOpen = doorState === 'open';

    if (mode === 'force_open' || mode === 'hold_open') {
      if (isClosed) {
        await this.ruleOpenDoor(mode === 'force_open' ? 'Manuell: Dauer offen' : 'Manuell: offen halten');
      }
      return;
    }
    if (mode === 'force_close') {
      if (isOpen) {
        await this.ruleCloseDoor('Manuell: Dauer zu');
        await this.setControl(this.config.lightControlId, false);
      }
      return;
    }
    if (mode !== 'auto') {
      return;
    }

    const dayKey = `${now.getFullYear()}-${now.getMonth() + 1}-${now.getDate()}`;
    if (this._ruleDayKey !== dayKey) {
      this._ruleDayKey = dayKey;
      this._ruleLightOn = false;
      this._rulePendingCloseAt = 0;
    }
    if (this._manualClosedDay === dayKey) {
      if (this._rulePendingCloseAt) {
        this._rulePendingCloseAt = 0;
        this._ruleLightOn = false;
      }
      return;
    }

    const notBefore = this.parseTime(this.config.eveningNotBefore);
    const latest = this.parseTime(this.config.eveningLatest);
    const earliest = this.parseTime(this.config.morningEarliest);
    const morningLatest = this.parseTime(this.config.morningLatest);
    const closePct = this.num('eveningCloseLightPct', 30);
    const openPct = this.num('morningOpenLightPct', 30);
    const lightBeforeMin = Math.max(0, this.num('eveningLightBeforeMin', 5));

    // Abend: schließen (Licht <= yy%, nicht vor xx, spätestens zz, Licht vorher N min an)
    if (this.config.eveningCloseEnabled && isOpen && notBefore !== null && latest !== null && !this._ruleBusy && !this._precloseActive) {
      const latestMs = new Date(now.getFullYear(), now.getMonth(), now.getDate(), Math.floor(latest / 60), latest % 60, 0, 0).getTime();
      const preLightStartMin = Math.max(notBefore, latest - lightBeforeMin);

      if (!this._rulePendingCloseAt) {
        const thresholdHit = lightLevel !== null && lightLevel <= closePct && minutes >= notBefore;
        if (thresholdHit) {
          if (lightBeforeMin > 0) {
            await this.ensureRuleLightOn();
            this._rulePendingCloseAt = Math.min(now.getTime() + lightBeforeMin * 60000, latestMs);
            this.log.info(
              `Türregel Abend: Licht ${lightLevel}% ≤ ${closePct}% – Licht an, schließe in ${lightBeforeMin} min (spätestens ${this.config.eveningLatest})`
            );
          } else {
            this._rulePendingCloseAt = now.getTime();
          }
        } else if (minutes >= preLightStartMin && minutes < latest) {
          if (lightBeforeMin > 0) {
            await this.ensureRuleLightOn();
            this._rulePendingCloseAt = latestMs;
            this.log.info(`Türregel Abend: späteste Schließzeit naht – Licht an, schließe um ${this.config.eveningLatest}`);
          }
        } else if (minutes >= latest) {
          this._rulePendingCloseAt = now.getTime();
        }
      }

      if (this._rulePendingCloseAt && now.getTime() >= this._rulePendingCloseAt) {
        this._ruleBusy = true;
        try {
          await this.runPrecloseHold(latest, {
            reason: 'Türregel Abend',
            lightOn: true,
            closeWhenAllInside: true
          });
        } finally {
          this._ruleBusy = false;
          this._rulePendingCloseAt = 0;
          this._ruleLightOn = false;
        }
        return;
      }
    }

    // Morgen: öffnen (Licht >= xx%, frühestens uu, spätestens oo) – nur innerhalb des Morgenfensters
    if (
      this.config.morningOpenEnabled &&
      isClosed &&
      earliest !== null &&
      morningLatest !== null &&
      earliest <= morningLatest &&
      minutes >= earliest &&
      minutes <= morningLatest &&
      !this._ruleBusy &&
      !this._precloseActive
    ) {
      if (minutes >= morningLatest) {
        await this.ruleOpenDoor(`Türregel Morgen: spätestens ${this.config.morningLatest} – öffne`);
        return;
      }
      if (lightLevel !== null && lightLevel >= openPct) {
        await this.ruleOpenDoor(`Türregel Morgen: Licht ${lightLevel}% ≥ ${openPct}% – öffne`);
      }
    }
  }

  async ensureRuleLightOn() {
    if (!this._ruleLightOn) {
      await this.setControl(this.config.lightControlId, true);
      this._ruleLightOn = true;
    }
  }

  async ruleOpenDoor(reason) {
    if (Date.now() - this._lastRuleOpenAt < 60000) {
      return;
    }
    this._lastRuleOpenAt = Date.now();
    const doorControlId = String(this.config.doorControlId || '').trim();
    if (!doorControlId) {
      return;
    }
    this.log.info(reason);
    const opened = await this.setControl(doorControlId, true, reason || 'Türregel: öffnen');
    if (!opened) {
      this.log.warn(`Türregel öffnen blockiert: ${reason}`);
      return false;
    }
    this._rulePendingCloseAt = 0;
    this._doorOpenedByAdapter = true;
    return true;
  }

  async ruleCloseDoor(reason) {
    if (Date.now() - this._lastRuleCloseAt < 60000) {
      return;
    }
    this._lastRuleCloseAt = Date.now();
    const doorControlId = String(this.config.doorControlId || '').trim();
    if (!doorControlId) {
      return;
    }
    this.log.info(reason);
    this._expectedCloseUntil = Date.now() + 120000;
    await this.setControl(doorControlId, false, reason || 'Türregel: schließen');
    this._doorOpenedByAdapter = false;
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
      if (this._omlet) {
        await this._omlet.stop().catch(() => {});
      }
      if (this._trainProcess) {
        try {
          this._trainProcess.kill('SIGTERM');
        } catch {
          // ignore
        }
        this._trainProcess = null;
      }
      if (this._trainSetupProcess) {
        try {
          this._trainSetupProcess.kill('SIGTERM');
        } catch {
          // ignore
        }
        this._trainSetupProcess = null;
      }
      if (this._doorOpenedByAdapter) {
        try {
          await this.setControl(this.config.doorControlId, false, 'Adapter: schließen');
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
