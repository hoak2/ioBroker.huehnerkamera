'use strict';

/**
 * Count chickens in a JPEG image via the Blablador OpenAI-compatible API
 * (multimodal model, e.g. alias-qwen4-35b) as an alternative to the local ONNX model.
 */

const PROMPT =
  'You label a fixed camera view inside a chicken coop (night vision IR or daylight). ' +
  'Count every visible chicken, including partially visible birds cut off at the top edge ' +
  '(only part of the body visible). Do not count the same chicken twice. ' +
  'Return ONLY strict JSON: {"count": integer, "boxes": [[x1,y1,x2,y2], ...]} ' +
  'with integer coordinates in 0..1000 (x and y from top-left).';

/**
 * @param {object} opts - options
 * @param {string} [opts.baseUrl] - Blablador base URL
 * @param {string} opts.apiKey - Blablador API token
 * @param {string} [opts.model] - model alias (must be multimodal, e.g. alias-qwen4-35b)
 * @param {Buffer} opts.jpegBuffer - JPEG snapshot
 * @param {number} [opts.timeoutMs] - request timeout
 * @param {number} [opts.maxTokens] - max response tokens
 * @returns {Promise<{count: number, boxes: Array<number[]>, model: string}>} result
 */
async function countWithBlablador({
  baseUrl = 'https://api.blablador.fz-juelich.de',
  apiKey,
  model = 'alias-qwen4-35b',
  jpegBuffer,
  timeoutMs = 120000,
  maxTokens = 3000
}) {
  if (!apiKey) {
    throw new Error('Kein Blablador-API-Key konfiguriert');
  }
  if (!Buffer.isBuffer(jpegBuffer) || !jpegBuffer.length) {
    throw new Error('Kein JPEG-Bild für die Zählung übergeben');
  }
  const apiBase = String(baseUrl || 'https://api.blablador.fz-juelich.de').replace(/\/+$/, '');
  const modelName = String(model || 'alias-qwen4-35b').trim();
  const url = `${apiBase}/v1/chat/completions`;
  const body = {
    model: modelName,
    temperature: 0,
    max_tokens: Math.max(100, Math.round(maxTokens)),
    messages: [
      {
        role: 'user',
        content: [
          { type: 'text', text: PROMPT },
          {
            type: 'image_url',
            image_url: { url: `data:image/jpeg;base64,${jpegBuffer.toString('base64')}` }
          }
        ]
      }
    ]
  };

  const doRequest = () =>
    fetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${apiKey}`
      },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(timeoutMs)
    });

  let res = await doRequest();
  if (res.status === 429) {
    const retryHeader = String(res.headers.get('retry-after') || '').trim();
    const retryAfter = Number(retryHeader);
    if (retryHeader !== '' && Number.isFinite(retryAfter) && retryAfter > 0 && retryAfter <= 60) {
      await new Promise(resolve => setTimeout(resolve, retryAfter * 1000 + 500));
      res = await doRequest();
    }
  }
  if (!res.ok) {
    const text = await res.text().catch(() => '');
    throw new Error(`Blablador HTTP ${res.status}${text ? `: ${text.slice(0, 200)}` : ''}`);
  }

  let data;
  try {
    data = await res.json();
  } catch (err) {
    throw new Error(`Blablador-Antwort ist kein gültiges JSON: ${err.message}`);
  }
  const content = data && data.choices && data.choices[0] && data.choices[0].message
    ? data.choices[0].message.content
    : null;
  if (!content) {
    throw new Error('Blablador lieferte keine Antwort');
  }
  const start = content.indexOf('{');
  const end = content.lastIndexOf('}');
  if (start === -1 || end === -1) {
    throw new Error('Blablador-Antwort enthält kein JSON');
  }
  let parsed;
  try {
    parsed = JSON.parse(content.slice(start, end + 1));
  } catch (err) {
    throw new Error(`Blablador-JSON nicht lesbar: ${err.message}`);
  }
  const count = Number(parsed.count);
  if (!Number.isInteger(count) || count < 0 || count > 500) {
    throw new Error(`Ungültige Zählung von Blablador: ${parsed.count}`);
  }
  const boxes = [];
  if (Array.isArray(parsed.boxes)) {
    for (const box of parsed.boxes) {
      if (!Array.isArray(box) || box.length < 4) {
        continue;
      }
      const nums = box.slice(0, 4).map(Number);
      if (!nums.every(v => Number.isFinite(v) && v >= 0 && v <= 1000)) {
        continue;
      }
      boxes.push(nums);
    }
  }
  return {
    count,
    boxes,
    model: modelName
  };
}

module.exports = { countWithBlablador, PROMPT };
