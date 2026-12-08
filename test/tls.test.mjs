// tls.test.mjs - 1.8.0: local HTTPS with key pinning (controller firmware 4.42.9+).
// A "new firmware" mock = an HTTPS server with a self-signed P-256 certificate + a plain port that only redirects (301);
// an "old firmware" mock = plain HTTP with Basic auth. What is checked: the scheme is found without sending the password
// in clear text, the key is pinned (first use / configured), a wrong key is refused before any request, and a controller
// that was once reached over HTTPS is never contacted over plain HTTP again.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import http from 'node:http';
import https from 'node:https';
import tls from 'node:tls';
import { MyIOClient } from '../dist/api.js';
import { parseServerConfigs } from '../dist/servers.js';
import { DeviceHttp, MemoryTlsStore, normalizePin, spkiSha256 } from '../dist/tls_pin.js';
import { CERT_A, CERT_B, KEY_A, KEY_B, PIN_A, PIN_B } from './tls_fixture.mjs';

const AUTH = 'Basic ' + Buffer.from('admin:secret').toString('base64');
const open = [];
after(() => { for (const s of open) { s.closeAllConnections?.(); s.close(); } });
const listen = srv => new Promise(r => { open.push(srv); srv.listen(0, '127.0.0.1', () => r(srv.address().port)); });

/** the API both mocks serve: 401 without the right password, otherwise JSON that echoes the request */
function api(seen, version) {
  return (req, res) => {
    let body = '';
    req.on('data', c => { body += c; });
    req.on('end', () => {
      seen.push({ method: req.method, url: req.url, auth: req.headers.authorization, body });
      if (req.headers.authorization !== AUTH) { res.writeHead(401, { 'WWW-Authenticate': 'Basic realm="Secure Area"', Connection: 'close' }); return res.end(); }
      const out = JSON.stringify({ info: { version }, url: req.url, body });
      res.writeHead(200, { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(out), Connection: 'close' });   // no chunking, like the firmware
      res.end(out);
    });
  };
}

/** firmware 4.42.9+: everything on HTTPS, the plain port only redirects. `fw.old = true` makes the plain port serve the API (before the update). */
async function controller({ key = KEY_A, cert = CERT_A } = {}) {
  const fw = { plain: [], tls: [], old: false };
  const tlsSrv = https.createServer({ key, cert, minVersion: 'TLSv1.2', maxVersion: 'TLSv1.2' }, api(fw.tls, '4.42.10'));
  fw.tlsPort = await listen(tlsSrv);
  const oldApi = api(fw.plain, '4.42.8');
  const plainSrv = http.createServer((req, res) => {
    if (fw.old) return oldApi(req, res);
    fw.plain.push({ method: req.method, url: req.url, auth: req.headers.authorization });
    req.resume();
    res.writeHead(301, { Location: `https://127.0.0.1:${fw.tlsPort}${req.url}`, Connection: 'close' });
    res.end();
  });
  fw.port = await listen(plainSrv);
  fw.url = `http://127.0.0.1:${fw.port}`;
  fw.key = `127.0.0.1:${fw.port}`;
  fw.stopTls = () => new Promise(r => { tlsSrv.closeAllConnections?.(); tlsSrv.close(r); });
  return fw;
}

const client = (fw, store, extra = {}) => new MyIOClient({ name: 't', baseUrl: fw.url, username: 'admin', password: 'secret', minGapMs: 0, tlsStore: store, ...extra });

test('fingerprint helpers', () => {
  assert.equal(spkiSha256(new crypto.X509Certificate(CERT_A).raw), PIN_A);
  assert.equal(spkiSha256(new crypto.X509Certificate(CERT_B).raw), PIN_B);
  assert.equal(normalizePin(PIN_A.toUpperCase()), PIN_A);
  assert.equal(normalizePin(PIN_A.match(/../g).join(':')), PIN_A);
  assert.equal(normalizePin('sha256:' + PIN_A), PIN_A);
  assert.equal(normalizePin('sha256//' + Buffer.from(PIN_A, 'hex').toString('base64')), PIN_A);
  assert.equal(normalizePin('abc'), '');
  assert.equal(normalizePin(undefined), '');
});

test('configuration: tlsPin / MYIO_TLS_PIN, a malformed pin is an error', () => {
  assert.equal(parseServerConfigs({ MYIO_BASE_URL: 'http://10.0.0.1', MYIO_TLS_PIN: PIN_A.toUpperCase() })[0].tlsPin, PIN_A);
  assert.equal(parseServerConfigs({ MYIO_BASE_URL: 'http://10.0.0.1', MYIO_TLS_PIN: '' })[0].tlsPin, undefined);
  assert.equal(parseServerConfigs({ MYIO_SERVERS: JSON.stringify([{ name: 'a', url: 'http://10.0.0.1', tlsPin: PIN_B }]) })[0].tlsPin, PIN_B);
  assert.equal(parseServerConfigs({ MYIO_BASE_URL: 'http://10.0.0.1', MYIO_TLS_PIN: 'reset' })[0].tlsForget, true);
  assert.throws(() => parseServerConfigs({ MYIO_BASE_URL: 'http://10.0.0.1', MYIO_TLS_PIN: 'not-a-pin' }), /fingerprint/);
  assert.throws(() => parseServerConfigs({ MYIO_SERVERS: JSON.stringify([{ name: 'a', url: 'http://10.0.0.1', tlsPin: '1234' }]) }), /fingerprint/);
});

test('old firmware stays on http, and the password is only sent after the controller answered in plain http', async () => {
  const fw = await controller(); fw.old = true;
  const c = client(fw, new MemoryTlsStore());
  assert.equal((await c.getJson('info.json')).info.version, '4.42.8');
  assert.equal(c.origin, fw.url);
  assert.equal(c.security, undefined);
  assert.deepEqual(fw.plain.map(r => r.auth), [undefined, AUTH]);      // the probe carries no credentials
  assert.equal(fw.tls.length, 0);
});

test('new firmware: switches to https, trusts the key on first use, the password never travels in clear text', async () => {
  const fw = await controller(); const store = new MemoryTlsStore();
  const c = client(fw, store);
  assert.equal((await c.getJson('info.json')).info.version, '4.42.10');
  assert.equal(c.origin, `https://127.0.0.1:${fw.tlsPort}`);
  assert.match(c.security, /trusted on first use/);
  assert.deepEqual(fw.plain.map(r => r.auth), [undefined]);
  assert.deepEqual(fw.tls.map(r => r.auth), [AUTH]);
  assert.deepEqual({ port: store.get(fw.key).port, pin: store.get(fw.key).pin, src: store.get(fw.key).src }, { port: fw.tlsPort, pin: PIN_A, src: 'tofu' });
  await c.command('r_ON=3');
  assert.deepEqual(fw.tls.at(-1), { method: 'POST', url: '/info.json', auth: AUTH, body: 'r_ON=3' });
  assert.equal(fw.plain.length, 1);

  // the next start goes straight to https with the remembered key: the plain port is not touched at all
  const c2 = client(fw, store);
  assert.equal((await c2.getJson('info.json')).info.version, '4.42.10');
  assert.equal(fw.plain.length, 1);
});

test('firmware updated while running: the redirected command is re-sent over https exactly once', async () => {
  const fw = await controller(); fw.old = true; const store = new MemoryTlsStore();
  const c = client(fw, store);
  await c.getJson('info.json');
  fw.old = false;                                                         // the update: the plain port only redirects from now on
  assert.equal((await c.request('POST', 'info.json', 'r_INV=5')).status, 200);   // the transport itself (command() reads info.json first)
  assert.equal(fw.tls.filter(r => r.method === 'POST' && r.body === 'r_INV=5').length, 1);
  assert.equal(fw.plain.filter(r => r.method === 'POST').length, 1);      // the one request that met the redirect
  assert.match(c.origin, /^https:/);
  await c.getJson('sens_out.json');
  assert.equal(fw.plain.filter(r => r.url === '/sens_out.json').length, 0);
});

test('a wrong key is refused before any request, and there is no fallback to http', async () => {
  const fw = await controller({ key: KEY_B, cert: CERT_B });              // the "attacker" (or a replaced unit) presents key B
  const store = new MemoryTlsStore();
  store.set(fw.key, { port: fw.tlsPort, pin: PIN_A, src: 'tofu', at: 'x' });
  await assert.rejects(client(fw, store).getJson('info.json'), /TLS KEY MISMATCH/);
  assert.equal(fw.tls.length, 0);
  assert.equal(fw.plain.length, 0);
  assert.equal(store.get(fw.key).pin, PIN_A);                             // the remembered key is not replaced

  // a configured pin: the right one works and is reported as such, a wrong one is refused on the very first connection
  const good = client(fw, new MemoryTlsStore(), { tlsPin: PIN_B });
  assert.equal((await good.getJson('info.json')).info.version, '4.42.10');
  assert.match(good.security, /pinned in the configuration/);
  const n = fw.tls.length;
  await assert.rejects(client(fw, new MemoryTlsStore(), { tlsPin: PIN_A }).getJson('info.json'), /TLS KEY MISMATCH/);
  assert.equal(fw.tls.length, n);
});

test('downgrade protection: once https, a plain-http answer on the same address is never used', async () => {
  const fw = await controller(); const store = new MemoryTlsStore();
  await client(fw, store).getJson('info.json');
  await fw.stopTls(); fw.old = true;                                      // 443 gone, the plain port offers the API again
  const before = fw.plain.length;
  await assert.rejects(client(fw, store).getJson('info.json'), /downgrade protection/);
  assert.equal(fw.plain.length, before);

  // the owner replaced the unit on purpose: "reset" clears the remembered state, and the old-firmware unit works again
  const fresh = client(fw, store, { tlsForget: true });
  assert.equal((await fresh.getJson('info.json')).info.version, '4.42.8');
  assert.equal(store.get(fw.key), undefined);
});

test('forwarded port that now points at the https port: tls is tried on the configured port', async () => {
  const fw = await controller(); const store = new MemoryTlsStore();
  const c = new MyIOClient({ name: 't', baseUrl: `http://127.0.0.1:${fw.tlsPort}`, username: 'admin', password: 'secret', minGapMs: 0, tlsStore: store });
  assert.equal((await c.getJson('info.json')).info.version, '4.42.10');
  assert.equal(c.origin, `https://127.0.0.1:${fw.tlsPort}`);
  assert.equal(store.get(`127.0.0.1:${fw.tlsPort}`).pin, PIN_A);
  assert.equal(fw.plain.length, 0);
});

test('explicit https:// URL, raw GET and session resumption', async () => {
  const fw = await controller(); const store = new MemoryTlsStore();
  const c = new MyIOClient({ name: 't', baseUrl: `https://127.0.0.1:${fw.tlsPort}`, username: 'admin', password: 'secret', minGapMs: 0, tlsStore: store });
  const raw = await c.transport.rawGet('info.json');
  assert.equal(raw.status, 200);
  assert.equal(JSON.parse(raw.text).info.version, '4.42.10');
  assert.equal(fw.plain.length, 0);

  const dev = new DeviceHttp({ name: 'd', baseUrl: new URL(`https://127.0.0.1:${fw.tlsPort}/`), auth: AUTH, store, timeoutMs: 5000 });
  for (let i = 0; i < 3; i++) assert.equal((await dev.request('GET', '/info.json', { Connection: 'close' })).status, 200);
  assert.equal(dev.handshakes.full + dev.handshakes.resumed, 3);
  assert.ok(dev.handshakes.resumed >= 1, `resumed handshakes: ${JSON.stringify(dev.handshakes)}`);
});

test('a controller that falls silent after the TLS handshake (it reboots mid-request) is a timeout, not a hang', async () => {
  // the handshake completes, the request is swallowed, nothing is ever answered
  const socks = [];
  const srv = tls.createServer({ key: KEY_A, cert: CERT_A, maxVersion: 'TLSv1.2' }, s => { socks.push(s); s.on('data', () => {}); s.on('error', () => {}); });
  const port = await listen(srv);
  const dev = new DeviceHttp({ name: 'd', baseUrl: new URL(`https://127.0.0.1:${port}/`), auth: AUTH, store: new MemoryTlsStore(), timeoutMs: 400 });
  const t0 = Date.now();
  await assert.rejects(dev.request('GET', '/sens_out.json', { Connection: 'close' }), /timeout after 400 ms \(GET \/sens_out\.json\)/);
  assert.ok(Date.now() - t0 < 3000, `gave up after ${Date.now() - t0} ms`);
  for (const s of socks) s.destroy();
});
