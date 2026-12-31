'use strict';

/**
 * Local YOLO (ONNX) chicken detector.
 * Expects a standard YOLOv8/YOLO11 detection export:
 *   input:  float32 [1, 3, S, S], RGB, 0..1, letterboxed
 *   output: float32 [1, 4+nc, N] (channel-first) or [1, N, 4+nc] (channel-last)
 * Boxes are in input-pixel coordinates (cx, cy, w, h).
 */

const DEFAULT_INPUT_SIZE = 640;
const PAD_VALUE = 114;

/**
 * Bilinear resize + letterbox into a CHW float32 tensor buffer.
 *
 * @param {{width: number, height: number, data: Uint8Array}} image - decoded RGBA image
 * @param {number} size - target input size (square)
 * @returns {{tensorData: Float32Array, scale: number, padX: number, padY: number}} preprocessed tensor
 */
function preprocess(image, size = DEFAULT_INPUT_SIZE) {
  const { width, height, data } = image;
  const scale = Math.min(size / width, size / height);
  const newW = Math.max(1, Math.round(width * scale));
  const newH = Math.max(1, Math.round(height * scale));
  const padX = Math.floor((size - newW) / 2);
  const padY = Math.floor((size - newH) / 2);

  const plane = size * size;
  const out = new Float32Array(3 * plane);
  const pad = PAD_VALUE / 255;
  out.fill(pad);

  for (let y = 0; y < newH; y++) {
    const sy = (y + 0.5) / scale - 0.5;
    const y0 = Math.min(height - 1, Math.max(0, Math.floor(sy)));
    const y1 = Math.min(height - 1, y0 + 1);
    const fy = Math.min(1, Math.max(0, sy - y0));

    for (let x = 0; x < newW; x++) {
      const sx = (x + 0.5) / scale - 0.5;
      const x0 = Math.min(width - 1, Math.max(0, Math.floor(sx)));
      const x1 = Math.min(width - 1, x0 + 1);
      const fx = Math.min(1, Math.max(0, sx - x0));

      const i00 = (y0 * width + x0) * 4;
      const i10 = (y0 * width + x1) * 4;
      const i01 = (y1 * width + x0) * 4;
      const i11 = (y1 * width + x1) * 4;

      const w00 = (1 - fx) * (1 - fy);
      const w10 = fx * (1 - fy);
      const w01 = (1 - fx) * fy;
      const w11 = fx * fy;

      const r = data[i00] * w00 + data[i10] * w10 + data[i01] * w01 + data[i11] * w11;
      const g = data[i00 + 1] * w00 + data[i10 + 1] * w10 + data[i01 + 1] * w01 + data[i11 + 1] * w11;
      const b = data[i00 + 2] * w00 + data[i10 + 2] * w10 + data[i01 + 2] * w01 + data[i11 + 2] * w11;

      const idx = (y + padY) * size + (x + padX);
      out[idx] = r / 255;
      out[plane + idx] = g / 255;
      out[2 * plane + idx] = b / 255;
    }
  }

  return { tensorData: out, scale, padX, padY };
}

/**
 * Non-maximum suppression.
 *
 * @param {Array<{x1: number, y1: number, x2: number, y2: number, score: number, cls: number}>} boxes - candidates
 * @param {number} iouThreshold - IoU threshold
 * @returns {Array<object>} kept boxes
 */
function nms(boxes, iouThreshold) {
  const sorted = boxes.slice().sort((a, b) => b.score - a.score);
  const kept = [];
  while (sorted.length) {
    const best = sorted.shift();
    kept.push(best);
    for (let i = sorted.length - 1; i >= 0; i--) {
      const b = sorted[i];
      if (b.cls !== best.cls) {
        continue;
      }
      const ix1 = Math.max(best.x1, b.x1);
      const iy1 = Math.max(best.y1, b.y1);
      const ix2 = Math.min(best.x2, b.x2);
      const iy2 = Math.min(best.y2, b.y2);
      const iw = Math.max(0, ix2 - ix1);
      const ih = Math.max(0, iy2 - iy1);
      const inter = iw * ih;
      const areaA = Math.max(0, best.x2 - best.x1) * Math.max(0, best.y2 - best.y1);
      const areaB = Math.max(0, b.x2 - b.x1) * Math.max(0, b.y2 - b.y1);
      const iou = inter / (areaA + areaB - inter || 1);
      if (iou > iouThreshold) {
        sorted.splice(i, 1);
      }
    }
  }
  return kept;
}

/**
 * Parse YOLO detection output tensor into filtered boxes.
 *
 * @param {{dims: number[], data: Float32Array|number[]}} tensor - raw output tensor
 * @param {object} [opts] - thresholds
 * @param {number} [opts.confThreshold] - confidence threshold
 * @param {number} [opts.iouThreshold] - NMS IoU threshold
 * @returns {Array<{x1: number, y1: number, x2: number, y2: number, score: number, cls: number}>} detections
 */
function parseDetections(tensor, { confThreshold = 0.35, iouThreshold = 0.45 } = {}) {
  const dims = tensor.dims || [];
  const data = tensor.data;
  if (dims.length !== 3 || dims[0] !== 1) {
    throw new Error(`Unerwartete Modell-Ausgabedimensionen: ${JSON.stringify(dims)}`);
  }

  let channels;
  let count;
  let channelFirst;
  if (dims[1] === dims[2]) {
    throw new Error(`Mehrdeutige Modell-Ausgabedimensionen: ${JSON.stringify(dims)}`);
  }
  if (dims[1] < dims[2]) {
    channels = dims[1];
    count = dims[2];
    channelFirst = true;
  } else {
    channels = dims[2];
    count = dims[1];
    channelFirst = false;
  }
  if (channels < 5) {
    throw new Error(`Modell-Ausgabe hat zu wenige Kanäle: ${channels}`);
  }

  const at = channelFirst
    ? (c, i) => data[c * count + i]
    : (c, i) => data[i * channels + c];

  const candidates = [];
  for (let i = 0; i < count; i++) {
    let bestScore = -1;
    let bestCls = 0;
    for (let c = 4; c < channels; c++) {
      const score = at(c, i);
      if (score > bestScore) {
        bestScore = score;
        bestCls = c - 4;
      }
    }
    if (bestScore < confThreshold) {
      continue;
    }
    const cx = at(0, i);
    const cy = at(1, i);
    const w = at(2, i);
    const h = at(3, i);
    candidates.push({
      x1: cx - w / 2,
      y1: cy - h / 2,
      x2: cx + w / 2,
      y2: cy + h / 2,
      score: bestScore,
      cls: bestCls
    });
  }

  return nms(candidates, iouThreshold);
}

class ChickenDetector {
  /**
   * @param {object} session - onnxruntime InferenceSession
   * @param {typeof import('onnxruntime-node')} ort - onnxruntime module
   * @param {typeof import('jpeg-js')} jpeg - jpeg-js module
   * @param {object} opts - options
   * @param {number} opts.inputSize - model input size
   * @param {number} opts.confThreshold - confidence threshold
   * @param {number} opts.iouThreshold - NMS threshold
   */
  constructor(session, ort, jpeg, { inputSize = DEFAULT_INPUT_SIZE, confThreshold = 0.35, iouThreshold = 0.45 }) {
    this.session = session;
    this.ort = ort;
    this.jpeg = jpeg;
    this.inputSize = inputSize;
    this.confThreshold = confThreshold;
    this.iouThreshold = iouThreshold;
    this._queue = Promise.resolve();
  }

  /**
   * Load the optional native runtime and the ONNX model.
   *
   * @param {object} opts - options
   * @param {string} opts.modelPath - absolute path to ONNX file
   * @param {number} [opts.inputSize] - model input size
   * @param {number} [opts.confThreshold] - confidence threshold
   * @param {number} [opts.iouThreshold] - NMS threshold
   * @returns {Promise<ChickenDetector>} detector instance
   */
  static async create({ modelPath, inputSize = DEFAULT_INPUT_SIZE, confThreshold = 0.35, iouThreshold = 0.45 }) {
    let ort;
    try {
      // eslint-disable-next-line global-require
      ort = require('onnxruntime-node');
    } catch (err) {
      throw new Error(
        `onnxruntime-node ist nicht installiert (optionalDependency). Bitte im Adapterverzeichnis "npm install onnxruntime-node" ausführen oder Adapter neu installieren. (${err.message})`
      );
    }
    // eslint-disable-next-line global-require
    const jpeg = require('jpeg-js');
    const session = await ort.InferenceSession.create(modelPath);
    return new ChickenDetector(session, ort, jpeg, { inputSize, confThreshold, iouThreshold });
  }

  /**
   * Count chickens in a JPEG buffer.
   *
   * @param {Buffer} jpegBuffer - JPEG image
   * @returns {Promise<{count: number, detections: Array<object>, width: number, height: number}>} result
   */
  async detect(jpegBuffer) {
    const run = async () => {
      const image = this.jpeg.decode(jpegBuffer, { useTArray: true, formatAsRGBA: true, maxMemoryUsageInMB: 1024 });
      const { tensorData } = preprocess(image, this.inputSize);
      const inputName = this.session.inputNames[0];
      const outputName = this.session.outputNames[0];
      const tensor = new this.ort.Tensor('float32', tensorData, [1, 3, this.inputSize, this.inputSize]);
      const results = await this.session.run({ [inputName]: tensor });
      const output = results[outputName];
      const detections = parseDetections(output, {
        confThreshold: this.confThreshold,
        iouThreshold: this.iouThreshold
      });
      return {
        count: detections.length,
        detections,
        width: image.width,
        height: image.height
      };
    };
    const next = this._queue.then(run, run);
    this._queue = next.catch(() => {});
    return next;
  }
}

module.exports = {
  DEFAULT_INPUT_SIZE,
  preprocess,
  nms,
  parseDetections,
  ChickenDetector
};
