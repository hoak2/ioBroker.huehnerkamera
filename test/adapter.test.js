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

test('door safety guards are present', () => {
  assert.match(src, /isNightLockActive\s*\(/, 'night lock guard must exist');
  assert.match(src, /minutes >= earliest\s*&&\s*minutes <= morningLatest \+ morningLatestGraceMin/, 'morning rule must be bounded to its window with grace');
  assert.match(src, /Automatisches Öffnen blockiert/, 'central automatic open guard must exist');
  assert.match(src, /_manualClosedDay === this\.todayKey\(\)/, 'manual close must pause automation for the day');
});

test('critical lifecycle methods exist', () => {
  for (const name of [
    'performCheck', 'fetchCameraSnapshot', 'waitForDoorClosed', 'refreshSnapshotAfterClose', 'evaluateJpeg', 'callBlablador', 'handleFetchSnapshotMessage', 'handleCountSnapshotMessage', 'runCycle', 'runPrecloseHold', 'checkDoorRules',
    'isManualDoorClose', 'isExternalLightSource', 'getLightLevelStateId', 'normalizeExternalLightLevel', 'readLightLevel',
    'resolveAutomationMode', 'persistAutomationMode', 'getAutomationMode', 'ensureAdapterDoorModes', 'restoreOmletDoorModes', 'loadDoorHistory',
    'formatDoorHistory', 'formatDoorHistoryHtml', 'htmlEscape', 'updateOmletCardHtml', 'updateDoorConfigNoticeHtml', 'updateModelStatusHtml', 'updateAutomationCardHtml', 'updateOmletDetailsHtml', 'updateLastErrorHtml', 'seedDoorHistoryFromOmlet', 'updateLastDoorTimes', 'todayKey', 'markManualClosedToday', 'clearManualClosedToday', 'isNightLockActive', 'recordDoorEvent', 'statusLoop', 'updateCountDisplay', 'updateAutomationStatus', 'runTraining', 'resolveTrainingScript', 'trainingPreconditions', 'getTrainingPython', 'setupTrainingDependencies',
    'ensureStates', 'loadDetector', 'migratePrefixedConfig', 'migrateDoorStateIds'
  ]) {
    assert.match(src, new RegExp(`^\\s+(async\\s+)?${name}\\s*\\(`, 'm'), `${name} must be defined`);
  }
});

test('success messages wait for a closed door and take a fresh snapshot afterwards', () => {
  const waitAndSnapshot = /waitForDoorClosed\([^)]*\)[\s\S]*?refreshSnapshotAfterClose\(\)[\s\S]*?sendTelegram\(/g;
  assert.ok((src.match(waitAndSnapshot) || []).length >= 2, 'success paths must verify door closed and refresh snapshot before notifying');
  assert.doesNotMatch(src, /Tür geschlossen, Licht aus\.`, check && check\.snapshotPath/, 'success message must not reuse the open-door snapshot');
});
