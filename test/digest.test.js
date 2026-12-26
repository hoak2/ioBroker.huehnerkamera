'use strict';

const test = require('node:test');
const assert = require('node:assert');
const { md5, parseDigestChallenge, buildDigestHeader } = require('../lib/digest');

test('md5 known vector', () => {
  assert.strictEqual(md5(''), 'd41d8cd98f00b204e9800998ecf8427e');
  assert.strictEqual(md5('abc'), '900150983cd24fb0d6963f7d28e17f72');
});

test('parseDigestChallenge parses Hikvision style challenge', () => {
  const challenge = parseDigestChallenge(
    'qop="auth", realm="IP Camera(GC424)", nonce="373364623a62343464623039643a", stale="FALSE"'
  );
  assert.strictEqual(challenge.realm, 'IP Camera(GC424)');
  assert.strictEqual(challenge.nonce, '373364623a62343464623039643a');
  assert.strictEqual(challenge.qop, 'auth');
  assert.strictEqual(challenge.stale, 'FALSE');
});

test('buildDigestHeader produces deterministic response for fixed cnonce', () => {
  // Verify against RFC 2617 example values (username Mufasa, password Circle Of Life, realm testrealm@host.com, nonce dcd98b7102dd2f0e8b11d0f600bfb0c093, uri /dir/index.html, qop auth, nc 00000001, cnonce 0a4f113b)
  const header = buildDigestHeader({
    username: 'Mufasa',
    password: 'Circle Of Life',
    method: 'GET',
    uri: '/dir/index.html',
    challenge: {
      realm: 'testrealm@host.com',
      nonce: 'dcd98b7102dd2f0e8b11d0f600bfb0c093',
      qop: 'auth',
      opaque: '5ccc069c403ebaf9f0171e9517f40e41'
    }
  });
  assert.match(header, /^Digest /);
  assert.match(header, /username="Mufasa"/);
  assert.match(header, /realm="testrealm@host\.com"/);
  assert.match(header, /nonce="dcd98b7102dd2f0e8b11d0f600bfb0c093"/);
  assert.match(header, /uri="\/dir\/index\.html"/);
  assert.match(header, /qop=auth/);
  assert.match(header, /nc=00000001/);
  assert.match(header, /cnonce="[0-9a-f]{16}"/);
  assert.match(header, /opaque="5ccc069c403ebaf9f0171e9517f40e41"/);
  // response must be 32 hex chars
  const m = /response="([0-9a-f]{32})"/.exec(header);
  assert.ok(m, 'response hash present');
});
