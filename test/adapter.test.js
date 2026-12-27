'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const src = fs.readFileSync(path.join(__dirname, '..', 'main.js'), 'utf8');

test('adapter event handlers referenced in constructor are defined', () => {
  for (const name of ['onReady', 'onStateChange', 'onMessage', 'onUnload']) {
    assert.match(src, new RegExp(`^\\s+(async\\s+)?${name}\\s*\\(`, 'm'), `${name} must be defined`);
  }
});

test('critical lifecycle methods exist', () => {
  for (const name of [
    'performCheck', 'evaluateJpeg', 'callBlablador', 'handleFetchSnapshotMessage', 'handleCountSnapshotMessage', 'handleSaveActualCountMessage', 'runCycle', 'runPrecloseHold', 'checkDoorRules',
    'isManualDoorClose', 'isExternalLightSource', 'getLightLevelStateId', 'normalizeExternalLightLevel', 'readLightLevel',
    'resolveAutomationMode', 'persistAutomationMode', 'getAutomationMode', 'ensureAdapterDoorModes', 'restoreOmletDoorModes', 'loadDoorHistory',
    'formatDoorHistory', 'seedDoorHistoryFromOmlet', 'updateLastDoorTimes', 'markManualClosedToday', 'clearManualClosedToday', 'recordDoorEvent', 'statusLoop', 'updateAutomationStatus', 'runTraining', 'resolveTrainingScript', 'trainingPreconditions', 'getTrainingPython', 'setupTrainingDependencies',
    'ensureStates', 'loadDetector', 'migratePrefixedConfig', 'migrateDoorStateIds'
  ]) {
    assert.match(src, new RegExp(`^\\s+(async\\s+)?${name}\\s*\\(`, 'm'), `${name} must be defined`);
  }
});
