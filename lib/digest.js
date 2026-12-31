'use strict';

/**
 * Minimal HTTP client with Digest (and Basic fallback) authentication.
 * Used for Hikvision/Annke ISAPI snapshots.
 */

const crypto = require('node:crypto');
const http = require('node:http');

const DEFAULT_MAX_BYTES = 25 * 1024 * 1024;

function md5(value) {
  return crypto.createHash('md5').update(value, 'utf8').digest('hex');
}

function hashValue(algorithm, value) {
  const name = /^sha-?256/i.test(algorithm) ? 'sha256' : 'md5';
  return crypto.createHash(name).update(value, 'utf8').digest('hex');
}

/**
 * Parse a WWW-Authenticate Digest challenge header (everything after "Digest ").
 *
 * @param {string} header - header value without the leading "Digest " scheme
 * @returns {Record<string, string>} key/value map of challenge parameters
 */
function parseDigestChallenge(header) {
  const params = {};
  const re = /([a-zA-Z0-9_-]+)=(?:"([^"]*)"|([^,]*))/g;
  let m;
  while ((m = re.exec(header)) !== null) {
    params[m[1].toLowerCase()] = m[2] !== undefined ? m[2] : String(m[3]).trim();
  }
  return params;
}

/**
 * Build an Authorization header value for a Digest challenge.
 * Supports MD5, MD5-SESS, SHA-256 and SHA-256-SESS with qop=auth.
 *
 * @param {object} opts - options
 * @param {string} opts.username - user name
 * @param {string} opts.password - password
 * @param {string} opts.method - HTTP method (GET)
 * @param {string} opts.uri - request URI
 * @param {Record<string, string>} opts.challenge - parsed challenge
 * @param {string} [opts.nc] - nonce count (default 00000001)
 * @returns {string} Authorization header value
 */
function buildDigestHeader({ username, password, method, uri, challenge, nc = '00000001' }) {
  const realm = challenge.realm || '';
  const nonce = challenge.nonce || '';
  const opaque = challenge.opaque;
  const algorithm = String(challenge.algorithm || 'MD5').toUpperCase();
  const baseAlg = algorithm.endsWith('-SESS') ? algorithm.slice(0, -5) : algorithm;
  if (baseAlg !== 'MD5' && baseAlg !== 'SHA-256') {
    throw new Error(`Nicht unterstützter Digest-Algorithmus: ${algorithm}`);
  }
  const qopList = String(challenge.qop || '')
    .split(',')
    .map(s => s.trim().toLowerCase())
    .filter(Boolean);
  const useQop = qopList.includes('auth') ? 'auth' : null;

  let ha1 = hashValue(baseAlg, `${username}:${realm}:${password}`);
  const ha2 = hashValue(baseAlg, `${method}:${uri}`);
  const cnonce = crypto.randomBytes(8).toString('hex');

  if (algorithm.endsWith('-SESS')) {
    ha1 = hashValue(baseAlg, `${ha1}:${nonce}:${cnonce}`);
  }

  const response = useQop
    ? hashValue(baseAlg, `${ha1}:${nonce}:${nc}:${cnonce}:${useQop}:${ha2}`)
    : hashValue(baseAlg, `${ha1}:${nonce}:${ha2}`);

  const parts = [
    `username="${String(username).replace(/"/g, '')}"`,
    `realm="${realm}"`,
    `nonce="${nonce}"`,
    `uri="${uri}"`,
    `response="${response}"`
  ];
  if (challenge.algorithm) {
    parts.push(`algorithm=${challenge.algorithm}`);
  }
  if (useQop) {
    parts.push(`qop=${useQop}`, `nc=${nc}`, `cnonce="${cnonce}"`);
  }
  if (opaque) {
    parts.push(`opaque="${opaque}"`);
  }
  return `Digest ${parts.join(', ')}`;
}

/**
 * Small promise wrapper around http.request with body size limit.
 *
 * @param {object} opts - request options
 * @param {string} opts.host - host or IP
 * @param {number} opts.port - port
 * @param {string} opts.path - request path
 * @param {Record<string, string>} [opts.headers] - request headers
 * @param {number} [opts.timeoutMs] - timeout in ms
 * @param {number} [opts.maxBytes] - maximum response body size
 * @returns {Promise<{statusCode: number, headers: Record<string, any>, body: Buffer}>} response
 */
function httpGet({ host, port, path, headers, timeoutMs = 10000, maxBytes = DEFAULT_MAX_BYTES }) {
  return new Promise((resolve, reject) => {
    let settled = false;
    const finish = (err, value) => {
      if (settled) {
        return;
      }
      settled = true;
      if (err) {
        reject(err);
      } else {
        resolve(value);
      }
    };
    const req = http.request(
      {
        host,
        port,
        path,
        method: 'GET',
        headers: {
          Connection: 'close',
          ...(headers || {})
        }
      },
      res => {
        const chunks = [];
        let total = 0;
        res.on('data', chunk => {
          total += chunk.length;
          if (total > maxBytes) {
            const err = new Error(`Kameraantwort zu groß (Limit ${maxBytes} Bytes)`);
            finish(err);
            req.destroy(err);
            return;
          }
          chunks.push(chunk);
        });
        res.on('error', err => finish(err));
        res.on('aborted', () => finish(new Error('Kameraantwort abgebrochen')));
        res.on('end', () => {
          finish(null, {
            statusCode: res.statusCode || 0,
            headers: res.headers,
            body: Buffer.concat(chunks, total)
          });
        });
      }
    );

    req.setTimeout(timeoutMs, () => {
      req.destroy(new Error(`Timeout nach ${timeoutMs} ms`));
    });
    req.on('error', err => finish(err));
    req.end();
  });
}

async function httpGetWithRetry(opts) {
  try {
    return await httpGet(opts);
  } catch (err) {
    const code = err && err.code;
    const transient =
      ['ECONNRESET', 'ETIMEDOUT', 'EPIPE', 'ECONNREFUSED', 'ECONNABORTED', 'EAI_AGAIN'].includes(code) ||
      /Timeout|abgebrochen/i.test(String(err && err.message));
    if (!transient) {
      throw err;
    }
    await new Promise(resolve => setTimeout(resolve, 300));
    return httpGet(opts);
  }
}

/**
 * GET an image with HTTP Digest auth (or Basic fallback).
 *
 * @param {object} opts - request options
 * @param {string} opts.host - camera host
 * @param {number} [opts.port] - camera port
 * @param {string} opts.path - e.g. /ISAPI/Streaming/channels/101/picture
 * @param {string} opts.username - camera user
 * @param {string} opts.password - camera password
 * @param {number} [opts.timeoutMs] - timeout per request
 * @param {number} [opts.maxBytes] - maximum response body size
 * @returns {Promise<Buffer>} image bytes
 */
async function fetchWithDigest({
  host,
  port = 80,
  path,
  username,
  password,
  timeoutMs = 10000,
  maxBytes = DEFAULT_MAX_BYTES
}) {
  const first = await httpGetWithRetry({ host, port, path, timeoutMs, maxBytes });
  if (first.statusCode === 200) {
    return first.body;
  }
  if (first.statusCode !== 401) {
    throw new Error(`HTTP ${first.statusCode} beim Abruf von ${path}`);
  }

  const www = String(first.headers['www-authenticate'] || '');
  const digestMatch = /^digest\s+/i.exec(www);
  if (digestMatch) {
    const challenge = parseDigestChallenge(www.slice(digestMatch[0].length));
    const authorization = buildDigestHeader({
      username,
      password,
      method: 'GET',
      uri: path,
      challenge
    });
    const second = await httpGetWithRetry({
      host,
      port,
      path,
      headers: { Authorization: authorization },
      timeoutMs,
      maxBytes
    });
    if (second.statusCode !== 200) {
      throw new Error(`HTTP ${second.statusCode} nach Digest-Authentifizierung`);
    }
    return second.body;
  }

  if (/^basic\s+/i.test(www)) {
    const token = Buffer.from(`${username}:${password}`).toString('base64');
    const second = await httpGetWithRetry({
      host,
      port,
      path,
      headers: { Authorization: `Basic ${token}` },
      timeoutMs,
      maxBytes
    });
    if (second.statusCode !== 200) {
      throw new Error(`HTTP ${second.statusCode} nach Basic-Authentifizierung`);
    }
    return second.body;
  }

  throw new Error(
    www ? 'Nicht unterstützte Authentifizierung der Kamera' : 'Kamera lieferte keine Authentifizierungs-Challenge'
  );
}

module.exports = {
  md5,
  parseDigestChallenge,
  buildDigestHeader,
  httpGet,
  fetchWithDigest,
  DEFAULT_MAX_BYTES
};
