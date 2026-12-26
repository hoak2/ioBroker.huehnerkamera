'use strict';

/**
 * Minimal HTTP client with Digest (and Basic fallback) authentication.
 * Used for Hikvision/Annke ISAPI snapshots.
 */

const crypto = require('node:crypto');
const http = require('node:http');

function md5(value) {
  return crypto.createHash('md5').update(value).digest('hex');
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
 *
 * @param {object} opts - options
 * @param {string} opts.username - user name
 * @param {string} opts.password - password
 * @param {string} opts.method - HTTP method (GET)
 * @param {string} opts.uri - request URI
 * @param {Record<string, string>} opts.challenge - parsed challenge
 * @returns {string} Authorization header value
 */
function buildDigestHeader({ username, password, method, uri, challenge }) {
  const realm = challenge.realm || '';
  const nonce = challenge.nonce || '';
  const opaque = challenge.opaque;
  const algorithm = (challenge.algorithm || 'MD5').toUpperCase();
  const qopList = (challenge.qop || '')
    .split(',')
    .map(s => s.trim().toLowerCase())
    .filter(Boolean);
  const useQop = qopList.includes('auth') ? 'auth' : null;

  let ha1 = md5(`${username}:${realm}:${password}`);
  const ha2 = md5(`${method}:${uri}`);
  const nc = '00000001';
  const cnonce = crypto.randomBytes(8).toString('hex');

  if (algorithm === 'MD5-SESS') {
    ha1 = md5(`${ha1}:${nonce}:${cnonce}`);
  }

  const response = useQop
    ? md5(`${ha1}:${nonce}:${nc}:${cnonce}:${useQop}:${ha2}`)
    : md5(`${ha1}:${nonce}:${ha2}`);

  const parts = [
    `username="${username}"`,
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
 * Small promise wrapper around http.request.
 *
 * @param {object} opts - request options
 * @param {string} opts.host - host or IP
 * @param {number} opts.port - port
 * @param {string} opts.path - request path
 * @param {Record<string, string>} [opts.headers] - request headers
 * @param {number} [opts.timeoutMs] - timeout in ms
 * @returns {Promise<{statusCode: number, headers: Record<string, any>, body: Buffer}>} response
 */
function httpGet({ host, port, path, headers, timeoutMs = 10000 }) {
  return new Promise((resolve, reject) => {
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
        res.on('data', chunk => chunks.push(chunk));
        res.on('end', () => {
          resolve({
            statusCode: res.statusCode || 0,
            headers: res.headers,
            body: Buffer.concat(chunks)
          });
        });
      }
    );

    req.setTimeout(timeoutMs, () => {
      req.destroy(new Error(`Timeout nach ${timeoutMs} ms`));
    });
    req.on('error', reject);
    req.end();
  });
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
 * @returns {Promise<Buffer>} image bytes
 */
async function fetchWithDigest({ host, port = 80, path, username, password, timeoutMs = 10000 }) {
  const first = await httpGet({ host, port, path, timeoutMs });
  if (first.statusCode === 200) {
    return first.body;
  }
  if (first.statusCode !== 401) {
    throw new Error(`HTTP ${first.statusCode} beim Abruf von ${path}`);
  }

  const www = String(first.headers['www-authenticate'] || '');
  if (/^digest/i.test(www)) {
    const challenge = parseDigestChallenge(www.slice(www.indexOf(' ') + 1));
    const authorization = buildDigestHeader({
      username,
      password,
      method: 'GET',
      uri: path,
      challenge
    });
    const second = await httpGet({ host, port, path, headers: { Authorization: authorization }, timeoutMs });
    if (second.statusCode !== 200) {
      throw new Error(`HTTP ${second.statusCode} nach Digest-Authentifizierung`);
    }
    return second.body;
  }

  if (/^basic/i.test(www)) {
    const token = Buffer.from(`${username}:${password}`).toString('base64');
    const second = await httpGet({ host, port, path, headers: { Authorization: `Basic ${token}` }, timeoutMs });
    if (second.statusCode !== 200) {
      throw new Error(`HTTP ${second.statusCode} nach Basic-Authentifizierung`);
    }
    return second.body;
  }

  throw new Error(`Nicht unterstützte Authentifizierung: ${www || '(kein Header)'}`);
}

module.exports = {
  md5,
  parseDigestChallenge,
  buildDigestHeader,
  fetchWithDigest
};
