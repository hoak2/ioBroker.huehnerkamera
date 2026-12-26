'use strict';

const test = require('node:test');
const assert = require('node:assert');
const { preprocess, parseDetections, nms } = require('../lib/detector');

test('preprocess letterboxes and normalizes RGB channels', () => {
  // 2x1 image: one red pixel, one green pixel
  const image = {
    width: 2,
    height: 1,
    data: new Uint8Array([255, 0, 0, 255, 0, 255, 0, 255])
  };
  const size = 4;
  const { tensorData, scale, padX, padY } = preprocess(image, size);
  assert.strictEqual(tensorData.length, 3 * size * size);
  // 2x1 fits 4x1? no: scale = min(4/2, 4/1) = 2 -> newW=4, newH=2, padY=1
  assert.strictEqual(scale, 2);
  assert.strictEqual(padX, 0);
  assert.strictEqual(padY, 1);
  const plane = size * size;
  // top row is padding 114/255
  assert.ok(Math.abs(tensorData[0] - 114 / 255) < 1e-6);
  // left pixel in row 1 is red
  const idxLeft = 1 * size + 0;
  assert.ok(Math.abs(tensorData[idxLeft] - 1) < 0.01);
  assert.ok(Math.abs(tensorData[plane + idxLeft]) < 0.01);
  // right pixel in row 1 is green
  const idxRight = 1 * size + 3;
  assert.ok(Math.abs(tensorData[plane + idxRight] - 1) < 0.01);
});

test('parseDetections counts boxes above threshold and applies NMS', () => {
  // channels=5 (4 box + 1 class), N=10
  const n = 10;
  const data = new Float32Array(5 * n);
  // box 0: center 100,100 size 40x40 score 0.9
  data[0 * n + 0] = 100;
  data[1 * n + 0] = 100;
  data[2 * n + 0] = 40;
  data[3 * n + 0] = 40;
  data[4 * n + 0] = 0.9;
  // box 1: heavily overlapping duplicate score 0.8
  data[0 * n + 1] = 102;
  data[1 * n + 1] = 101;
  data[2 * n + 1] = 40;
  data[3 * n + 1] = 40;
  data[4 * n + 1] = 0.8;
  // box 2: separate box score 0.7
  data[0 * n + 2] = 300;
  data[1 * n + 2] = 200;
  data[2 * n + 2] = 50;
  data[3 * n + 2] = 50;
  data[4 * n + 2] = 0.7;

  const detections = parseDetections({ dims: [1, 5, n], data }, { confThreshold: 0.35, iouThreshold: 0.45 });
  assert.strictEqual(detections.length, 2);
  assert.ok(detections[0].score >= detections[1].score);

  const lowConf = parseDetections({ dims: [1, 5, n], data }, { confThreshold: 0.85, iouThreshold: 0.45 });
  assert.strictEqual(lowConf.length, 1);
});

test('parseDetections supports channel-last output layout', () => {
  // dims [1, N=12, C=5]
  const data = new Float32Array(12 * 5).fill(0);
  data[0] = 50;
  data[1] = 60;
  data[2] = 20;
  data[3] = 20;
  data[4] = 0.8;
  data[5] = 200;
  data[6] = 200;
  data[7] = 30;
  data[8] = 30;
  data[9] = 0.6;
  const detections = parseDetections({ dims: [1, 12, 5], data }, { confThreshold: 0.35, iouThreshold: 0.45 });
  assert.strictEqual(detections.length, 2);
});

test('nms keeps non-overlapping boxes', () => {
  const kept = nms(
    [
      { x1: 0, y1: 0, x2: 10, y2: 10, score: 0.9, cls: 0 },
      { x1: 100, y1: 100, x2: 110, y2: 110, score: 0.8, cls: 0 }
    ],
    0.45
  );
  assert.strictEqual(kept.length, 2);
});
