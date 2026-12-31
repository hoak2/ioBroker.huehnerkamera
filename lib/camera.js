'use strict';

const { fetchWithDigest } = require('./digest');

/**
 * Fetch a JPEG snapshot from the Annke/Hikvision camera.
 *
 * @param {object} opts - connection options
 * @param {string} opts.host - camera IP/host
 * @param {number} [opts.port] - HTTP port (default 80)
 * @param {string} [opts.channel] - stream channel (101 main, 102 sub)
 * @param {string} opts.username - camera user
 * @param {string} opts.password - camera password
 * @param {number} [opts.timeoutMs] - timeout per request
 * @returns {Promise<Buffer>} JPEG image bytes
 */
async function fetchSnapshot({
  host,
  port = 80,
  channel = '101',
  username,
  password,
  timeoutMs = 10000
}) {
  if (!host) {
    throw new Error('Keine Kamera-IP konfiguriert');
  }
  const channelStr = String(channel ?? '101').trim();
  if (!/^\d{1,4}$/.test(channelStr)) {
    throw new Error(`Ungültiger Kamera-Kanal: ${channelStr}`);
  }
  const path = `/ISAPI/Streaming/channels/${channelStr}/picture`;
  const body = await fetchWithDigest({ host, port, path, username, password, timeoutMs });
  if (!body || body.length < 4 || body[0] !== 0xff || body[1] !== 0xd8) {
    throw new Error('Kameraantwort ist kein JPEG-Bild');
  }
  return body;
}

module.exports = { fetchSnapshot };
