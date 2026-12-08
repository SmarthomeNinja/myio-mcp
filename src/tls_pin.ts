/**
 * Helyi HTTPS a vezerlo fele kulcs-pinnel [HTTPS F3, 2026-12-08; fw 4.42.9+ (GIGA) / 4.42.10+ (Opta)]. HTTPS_PLAN.md 18.
 *
 * A V4 fw 4.42.9-tol a web-API csak https://<ip>:443-on megy: eszkozon generalt P-256 kulcs, onalairt tanusitvany; a 80-as
 * port mindenre 301-et ad. A kliens a KULCSOT ellenorzi (pin = SHA-256(SubjectPublicKeyInfo), 64 hex - ugyanaz, amit az
 * info.json tls_spki, a kijelzo Diag-lapja es a soros ?tls. mutat), nem a CA-lancot; a tanusitvany evenkenti ujraalairasa
 * a pint nem valtoztatja.
 *
 * DeviceHttp = egy vezerlo HTTP(S)-elerese, a sema automatikus felismeresevel:
 *   - ismeretlen sema: hitelesites NELKULI GET /info.json a http-porton (a jelszo ne menjen ki nyiltan egy HTTPS-es eszkozre);
 *     https-atiranyitas = atallas; barmi mas valasz = regi fw / Due, marad a http;
 *   - http-uzemben kapott https-atiranyitas (fw-frissites menet kozben) = atallas, a kerest HTTPS-en megismetli
 *     (a 80-as port a kerest nem hajtotta vegre);
 *   - HTTPS: elobb a kezfogas + pin-ellenorzes, a keres (a belepessel) csak UTANA megy ki;
 *   - pin: konfig > a korabban megjegyzett > elso kapcsolat (TOFU, figyelmeztetessel);
 *   - RAGADOS: ha egy vezerlo egyszer HTTPS-en ment, http-re nincs visszaeses (leminosites-vedelem); pin-elteres = hiba.
 * Port-tovabbitott (DDNS) eleres: a 80-as port atiranyitasa a LAN-cimre mutat -> a routeren a celt 443-ra kell allitani;
 * a kliens a beallitott (nem 80-as) porton maga probal TLS-t, ha a sima HTTP-re nem jon ertelmes valasz.
 *
 * Ezt a fajlt a matterbridge-myio VALTOZATLANUL atveszi (src/myio/tls_pin.ts) - a ketto egyezzen.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import tls from 'node:tls';

/** kulcs-elteres vagy hasznalhatatlan tanusitvany - erre SOHA nincs ujraproba / http-visszaeses */
export class TlsPinError extends Error {
  constructor(message: string) { super(message); this.name = 'TlsPinError'; }
}

const HEX64 = /^[0-9a-f]{64}$/;

/** pin barmely szokasos alakbol 64 hex-re: "ab12...", "AB:12:...", "sha256:ab12...", curl "sha256//<base64>"; ervenytelen -> '' */
export function normalizePin(p: unknown): string {
  const raw = String(p ?? '').trim();
  const b64 = /^sha256\/\/([A-Za-z0-9+/]{43}=?)$/.exec(raw);
  if (b64) { const hex = Buffer.from(b64[1], 'base64').toString('hex'); return HEX64.test(hex) ? hex : ''; }
  const s = raw.toLowerCase().replace(/^sha-?256[:/ ]+/, '').replace(/[\s:]/g, '');
  return HEX64.test(s) ? s : '';
}

/** ujjlenyomat olvashato alakban: "ab12 cd34 ..." (16 x 4 hex) */
export function formatPin(pin: string): string { return pin.replace(/(.{4})(?=.)/g, '$1 '); }

/** X.509 DER -> SHA-256(SubjectPublicKeyInfo) hex (= a fw ?tls. pinje / curl --pinnedpubkey) */
export function spkiSha256(der: Uint8Array): string {
  const tlv = (i: number) => {
    let len = der[i + 1], j = i + 2;
    if (len & 0x80) { const k = len & 0x7f; len = 0; for (let n = 0; n < k; n++) len = len * 256 + der[j + n]; j += k; }
    if (!(j + len <= der.length)) throw new Error('truncated certificate');
    return { tag: der[i], start: j, end: j + len };
  };
  let i = tlv(tlv(0).start).start;                 // Certificate -> tbsCertificate -> elso mezo
  if (der[i] === 0xa0) i = tlv(i).end;             // [0] version
  for (let n = 0; n < 5; n++) i = tlv(i).end;      // serial, signature, issuer, validity, subject
  const spki = tlv(i);
  if (spki.tag !== 0x30) throw new Error('no SubjectPublicKeyInfo in the certificate');
  return crypto.createHash('sha256').update(der.subarray(i, spki.end)).digest('hex');
}

// ---- a megjegyzett allapot (ragados HTTPS + pin) -----------------------------------------------------------------------

export interface TlsEntry { port: number; pin: string; src: 'config' | 'tofu'; at: string; }
export interface TlsStore {
  /** hol el az allapot (fajl-ut vagy "memory") - a hibauzenetekhez */
  readonly where: string;
  get(key: string): TlsEntry | undefined;
  set(key: string, entry: TlsEntry): void;
  delete(key: string): void;
}

export class MemoryTlsStore implements TlsStore {
  readonly where = 'memory';
  private readonly map = new Map<string, TlsEntry>();
  get(key: string): TlsEntry | undefined { return this.map.get(key); }
  set(key: string, entry: TlsEntry): void { this.map.set(key, entry); }
  delete(key: string): void { this.map.delete(key); }
}

/** JSON-fajl: { "controllers": { "<host>:<port>": { port, pin, src, at } } }. Ha nem irhato, a memoriaban el tovabb (egyszer szol). */
export class FileTlsStore implements TlsStore {
  private readonly mem = new Map<string, TlsEntry>();
  private warned = false;
  constructor(readonly where: string, private readonly warn: (msg: string) => void = m => console.error(m)) {}

  private load(): Record<string, TlsEntry> {
    try {
      const j = JSON.parse(fs.readFileSync(this.where, 'utf8')) as { controllers?: Record<string, TlsEntry> };
      return j && typeof j.controllers === 'object' && j.controllers ? j.controllers : {};
    } catch { return {}; }
  }

  get(key: string): TlsEntry | undefined {
    const e = this.mem.get(key) ?? this.load()[key];
    return e && normalizePin(e.pin) && Number.isInteger(e.port) ? e : undefined;
  }

  set(key: string, entry: TlsEntry): void { this.mem.set(key, entry); this.save(all => { all[key] = entry; }); }
  delete(key: string): void { this.mem.delete(key); this.save(all => { delete all[key]; }); }

  private save(change: (all: Record<string, TlsEntry>) => void): void {
    try {
      const all = this.load();
      change(all);
      fs.mkdirSync(path.dirname(this.where), { recursive: true });
      const tmp = `${this.where}.${process.pid}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify({
        note: 'myIO controllers that were reached over HTTPS: the TLS key fingerprint (pin) each one presented. A controller listed here is never contacted over plain HTTP again. Delete an entry only if that controller was replaced or factory-reset on purpose.',
        controllers: all,
      }, null, 2) + '\n', { mode: 0o600 });
      fs.renameSync(tmp, this.where);
    } catch (e) {
      if (!this.warned) { this.warned = true; this.warn(`myIO: cannot save the HTTPS state to ${this.where} (${(e as Error).message}) - it is kept in memory only, so the controller's key is trusted again on the next start`); }
    }
  }
}

/** alap allapot-tar: MYIO_TLS_STATE = fajl-ut | "off" (csak memoria); kulonben ~/.myio-mcp/tls-state.json */
let sharedStore: TlsStore | undefined;
export function defaultTlsStore(env: NodeJS.ProcessEnv = process.env): TlsStore {
  if (sharedStore) return sharedStore;
  const v = (env.MYIO_TLS_STATE ?? '').trim();
  sharedStore = /^(off|none|memory|0)$/i.test(v) ? new MemoryTlsStore() : new FileTlsStore(v || path.join(os.homedir(), '.myio-mcp', 'tls-state.json'));
  return sharedStore;
}

// ---- egy vezerlo HTTP(S)-elerese ---------------------------------------------------------------------------------------

export interface DeviceHttpOptions {
  /** a vezerlo cimkeje a hibauzenetekben */
  name: string;
  /** http(s)://host[:port]/ - https:// eseten nincs felismeres, rogton HTTPS */
  baseUrl: URL;
  /** "Basic ..." - CSAK ellenorzott csatornan megy ki (a sema-proba nelkule megy) */
  auth?: string;
  /** konfiguralt pin (barmely alakban; ervenytelen = nincs) */
  pin?: string;
  store?: TlsStore;
  timeoutMs: number;
  insecureParser?: boolean;
  /** figyelmeztetesek: elso kapcsolat (TOFU), atallas HTTPS-re */
  log?: (msg: string) => void;
  /** mit tegyen a user jogos kulcscserenel / eszkozcserenel (a hibauzenet vege) */
  resetHint?: string;
  /** a megjegyzett allapot torlese indulaskor (szandekos eszkozcsere / gyari visszaallitas utan, a user keresere) */
  forget?: boolean;
}

export interface DeviceResponse { status: number; headers: http.IncomingHttpHeaders; body: Buffer; }

const bare = (h: string) => h.replace(/^\[|\]$/g, '').toLowerCase();

function httpsRedirect(r: DeviceResponse): URL | undefined {
  if (![301, 302, 303, 307, 308].includes(r.status)) return undefined;
  const loc = String(r.headers.location ?? '');
  if (!/^https:\/\//i.test(loc)) return undefined;
  try { return new URL(loc); } catch { return undefined; }
}

export class DeviceHttp {
  private readonly name: string;
  private readonly host: string;              // zarojel nelkul (net / tls)
  private readonly urlHost: string;           // URL-alak (IPv6: zarojellel)
  private readonly httpPort: number;
  private readonly explicitHttps: boolean;
  private readonly key: string;               // az allapot-tar kulcsa: a BEALLITOTT cim
  private readonly auth?: string;
  private readonly store: TlsStore;
  private readonly timeoutMs: number;
  private readonly insecure: boolean;
  private readonly log: (msg: string) => void;
  private readonly resetHint: string;
  private state: 'unknown' | 'http' | 'https' = 'unknown';
  private tlsPort = 443;
  private pin = '';
  private pinSrc: 'config' | 'tofu' = 'tofu';
  private session?: Buffer;
  private spare?: tls.TLSSocket;
  private detecting?: Promise<void>;
  /** teljes / rovid (session-folytatasos) kezfogasok szama - diag, teszt */
  readonly handshakes = { full: 0, resumed: 0 };

  constructor(o: DeviceHttpOptions) {
    this.name = o.name;
    this.urlHost = o.baseUrl.hostname;
    this.host = bare(o.baseUrl.hostname);
    this.explicitHttps = o.baseUrl.protocol === 'https:';
    this.httpPort = this.explicitHttps ? 80 : Number(o.baseUrl.port) || 80;
    this.key = `${this.host}:${Number(o.baseUrl.port) || (this.explicitHttps ? 443 : 80)}`;
    this.auth = o.auth;
    this.store = o.store ?? new MemoryTlsStore();
    this.timeoutMs = o.timeoutMs;
    this.insecure = o.insecureParser ?? true;
    this.log = o.log ?? (() => undefined);
    this.resetHint = o.resetHint ?? `remove the "${this.key}" entry from the saved HTTPS state (${this.store.where})`;
    if (o.forget) {
      this.store.delete(this.key);
      this.log(`${this.name}: the saved HTTPS state of ${this.key} was cleared on request - the controller's key is trusted on first use again`);
    }
    // https://host a konfigban: a korabban http://host-kent megjegyzett (a 443-ra atallt) bejegyzes pinje is ervenyes
    const viaHttp = this.explicitHttps ? this.store.get(`${this.host}:80`) : undefined;
    const saved = this.store.get(this.key) ?? (viaHttp && viaHttp.port === (Number(o.baseUrl.port) || 443) ? viaHttp : undefined);
    const cfgPin = normalizePin(o.pin);
    if (cfgPin) { this.pin = cfgPin; this.pinSrc = 'config'; }
    else if (saved) { this.pin = normalizePin(saved.pin); this.pinSrc = saved.src === 'config' ? 'config' : 'tofu'; }
    if (this.explicitHttps) { this.state = 'https'; this.tlsPort = Number(o.baseUrl.port) || 443; }
    else if (saved) { this.state = 'https'; this.tlsPort = saved.port; }      // ragados: egyszer HTTPS = mindig HTTPS
  }

  /** a tenyleges cim: https://host[:port] vagy http://host[:port] */
  get origin(): string {
    return this.state === 'https'
      ? `https://${this.urlHost}${this.tlsPort === 443 ? '' : `:${this.tlsPort}`}`
      : `http://${this.urlHost}${this.httpPort === 80 ? '' : `:${this.httpPort}`}`;
  }

  /** a kapcsolat vedelme egy sorban (eszkoz-listakhoz); http-n undefined */
  get security(): string | undefined {
    if (this.state !== 'https') return undefined;
    if (!this.pin) return 'HTTPS (no connection yet)';
    return `HTTPS, key fingerprint ${formatPin(this.pin)} (${this.pinSrc === 'config' ? 'pinned in the configuration' : 'trusted on first use - compare it with the controller'})`;
  }

  /** keres a vezerlore; a `path` vezeto /-rel, lekerdezessel. A belepest (auth) a csatorna szerint maga teszi ra. */
  async request(method: string, reqPath: string, headers: Record<string, string>, body?: string | Buffer, timeoutMs = this.timeoutMs): Promise<DeviceResponse> {
    if (this.state === 'unknown') await this.detect(timeoutMs);
    const h = this.auth ? { ...headers, Authorization: this.auth } : headers;
    if (this.state === 'http') {
      const r = await this.plain(method, reqPath, h, body, timeoutMs);
      const loc = httpsRedirect(r);
      if (!loc) return r;
      this.state = 'unknown';                       // a kovetkezo keres mar ne vigyen jelszot a sima portra
      await this.switchToHttps(loc, timeoutMs);     // a 80-as port a kerest nem hajtotta vegre: HTTPS-en megismeteljuk
    }
    return this.over(await this.takeTls(timeoutMs), method, reqPath, h, body, timeoutMs);
  }

  /** nyers GET: minden bajt, ami a kapcsolat zarasaig jon (a fw egyes vegpontjai HTTP-fejlec nelkul valaszolnak) */
  async rawGet(reqPath: string, timeoutMs = this.timeoutMs): Promise<Buffer> {
    if (this.state === 'unknown') await this.detect(timeoutMs);
    for (let round = 0; ; round++) {
      const secure = this.state === 'https';
      const sock: net.Socket = secure ? await this.takeTls(timeoutMs) : net.connect({ host: this.host, port: this.httpPort });
      const all = await new Promise<Buffer>((resolve, reject) => {
        const chunks: Buffer[] = [];
        const send = () => sock.write(`GET ${reqPath} HTTP/1.1\r\nHost: ${this.hostHeader(secure)}\r\n${this.auth ? `Authorization: ${this.auth}\r\n` : ''}Connection: close\r\n\r\n`);
        sock.setTimeout(timeoutMs, () => sock.destroy(new Error(`timeout after ${timeoutMs} ms (raw GET ${reqPath})`)));
        sock.on('data', (c: Buffer) => chunks.push(c));
        sock.on('error', reject);
        sock.on('close', () => resolve(Buffer.concat(chunks)));
        if (secure) send(); else sock.once('connect', send);
      });
      if (secure || round > 0) return all;
      // http-n: a fw kozben HTTPS-re valthatott (301 -> https)
      const head = all.subarray(0, 1024).toString('latin1');
      const m = /^HTTP\/\d\.\d (30[12378])[^\r\n]*\r?\n[\s\S]*?^location:\s*(https:\/\/\S+)/im.exec(head);
      if (!m) return all;
      let loc: URL; try { loc = new URL(m[2]); } catch { return all; }
      this.state = 'unknown';
      await this.switchToHttps(loc, timeoutMs);
    }
  }

  // ---- sema-felismeres ----

  private detect(timeoutMs: number): Promise<void> {
    this.detecting ??= this.doDetect(timeoutMs).finally(() => { this.detecting = undefined; });
    return this.detecting;
  }

  private async doDetect(timeoutMs: number): Promise<void> {
    let r: DeviceResponse;
    try { r = await this.plain('GET', '/info.json', { Connection: 'close', Accept: '*/*' }, undefined, Math.min(timeoutMs, 8000)); }   // belepes NELKUL
    catch (e) {
      // egy tovabbitott kulso port mogott mar a vezerlo 443-a ulhet (router: 82 -> 443): a sima HTTP-t a TLS-szerver eldobja
      if (this.httpPort !== 80 && /ECONNRESET|socket hang up|Parse Error|HPE_|EPROTO/i.test(`${(e as NodeJS.ErrnoException).code ?? ''} ${(e as Error).message}`)) {
        try { await this.adoptTls(this.httpPort, timeoutMs); return; }
        catch (e2) { if (e2 instanceof TlsPinError) throw e2; }
      }
      throw e;
    }
    const loc = httpsRedirect(r);
    if (loc) await this.switchToHttps(loc, timeoutMs);
    else this.state = 'http';
  }

  private async switchToHttps(loc: URL, timeoutMs: number): Promise<void> {
    let port: number;
    if (bare(loc.hostname) === this.host) port = Number(loc.port) || 443;
    else if (this.httpPort === 80) port = 443;       // a vezerlo a Host-ot nem tekintette helyinek (sajat DNS-nev): ugyanazon a cimen a 443
    else throw new Error(`http://${this.urlHost}:${this.httpPort} redirects to ${loc.origin}: the controller serves HTTPS only now (firmware 4.42.9+), and that address is not reachable from here. Forward the router port to the controller's port 443 instead of 80 - the URL configured here can stay as it is.`);
    await this.adoptTls(port, timeoutMs);
  }

  /** atallas HTTPS-re a megadott porton: csak sikeres (pin-ellenorzott / TOFU) kezfogas utan valik ragadossa */
  private async adoptTls(port: number, timeoutMs: number): Promise<void> {
    const prev = this.tlsPort;
    this.tlsPort = port;
    try { this.spare = await this.connectTls(timeoutMs); }
    catch (e) { this.tlsPort = prev; throw e; }
    this.state = 'https';
    this.persist();
    this.log(`${this.name}: the controller serves HTTPS now - switched to ${this.origin}`);
  }

  private persist(): void {
    if (this.pin) this.store.set(this.key, { port: this.tlsPort, pin: this.pin, src: this.pinSrc, at: new Date().toISOString() });
  }

  // ---- szallitas ----

  private hostHeader(secure: boolean): string {
    const port = secure ? this.tlsPort : this.httpPort;
    return port === (secure ? 443 : 80) ? this.urlHost : `${this.urlHost}:${port}`;
  }

  private plain(method: string, reqPath: string, headers: Record<string, string>, body: string | Buffer | undefined, timeoutMs: number): Promise<DeviceResponse> {
    return this.send(http.request({ host: this.host, port: this.httpPort, method, path: reqPath, headers: this.withBody(headers, body, false),
      timeout: timeoutMs, insecureHTTPParser: this.insecure }), method, reqPath, body, timeoutMs);
  }

  private over(sock: tls.TLSSocket, method: string, reqPath: string, headers: Record<string, string>, body: string | Buffer | undefined, timeoutMs: number): Promise<DeviceResponse> {
    return this.send(http.request({ createConnection: () => sock, host: this.host, port: this.tlsPort, method, path: reqPath,
      headers: this.withBody(headers, body, true), timeout: timeoutMs, insecureHTTPParser: this.insecure }), method, reqPath, body, timeoutMs);
  }

  private withBody(headers: Record<string, string>, body: string | Buffer | undefined, secure: boolean): Record<string, string> {
    const h: Record<string, string> = { Host: this.hostHeader(secure), ...headers };
    if (body !== undefined && h['Content-Length'] === undefined) h['Content-Length'] = String(Buffer.byteLength(body));
    return h;
  }

  private send(req: http.ClientRequest, method: string, reqPath: string, body: string | Buffer | undefined, timeoutMs: number): Promise<DeviceResponse> {
    return new Promise((resolve, reject) => {
      req.on('response', res => {
        const chunks: Buffer[] = [];
        res.on('data', (c: Buffer) => chunks.push(c));
        res.on('end', () => resolve({ status: res.statusCode ?? 0, headers: res.headers, body: Buffer.concat(chunks) }));
        res.on('error', e => reject(new Error(`response error: ${e.message}`)));
      });
      // the handshake cleared the socket timeout (takeTls: setTimeout(0)), and the `timeout` option of http.request does not arm one on a
      // socket that is already connected (createConnection) - without this a request that never gets an answer (the controller reboots
      // mid-request) would wait forever
      req.setTimeout(timeoutMs);
      req.on('timeout', () => req.destroy(new Error(`timeout after ${timeoutMs} ms (${method} ${reqPath.split('?')[0]})`)));
      req.on('error', reject);
      if (body !== undefined) req.write(body);
      req.end();
    });
  }

  /** ellenorzott TLS-kapcsolat: az atallaskor nyitott tartalek, vagy uj kezfogas */
  private async takeTls(timeoutMs: number): Promise<tls.TLSSocket> {
    const s = this.spare;
    this.spare = undefined;
    if (s && !s.destroyed && s.writable) return s;
    try { return await this.connectTls(timeoutMs); }
    catch (e) {
      if (e instanceof TlsPinError || this.explicitHttps) throw e;
      throw new Error(`${(e as Error).message} - this controller was reached over HTTPS before, so plain HTTP is not tried (downgrade protection); if it was replaced by an older unit on purpose, ${this.resetHint}`);
    }
  }

  /** TLS-kezfogas + pin-ellenorzes. A hivo csak ELLENORZOTT kapcsolatot kap vissza; pin nelkul az elso kulcsot megjegyzi (TOFU). */
  private connectTls(timeoutMs: number): Promise<tls.TLSSocket> {
    return new Promise((resolve, reject) => {
      const sock = tls.connect({ host: this.host, port: this.tlsPort, rejectUnauthorized: false, minVersion: 'TLSv1.2', session: this.session });
      let settled = false;
      const fail = (e: Error) => { if (settled) return; settled = true; sock.destroy(); reject(e); };
      sock.setTimeout(timeoutMs, () => fail(new Error(`timeout after ${timeoutMs} ms (TLS handshake with ${this.urlHost}:${this.tlsPort})`)));
      sock.once('error', fail);
      sock.on('session', (s: Buffer) => { this.session = s; });
      sock.once('secureConnect', () => {
        if (settled) return;
        let got = '';
        try { const cert = sock.getPeerCertificate(); if (cert && cert.raw) got = spkiSha256(cert.raw); } catch { /* lent kezeljuk */ }
        const resumed = sock.isSessionReused();
        // rovid kezfogasnal a kulcsot az a korabbi, ellenorzott kapcsolat igazolja, amelybol a session szarmazik
        if (!got && !(resumed && this.pin)) return fail(new TlsPinError(`${this.name}: https://${this.urlHost}:${this.tlsPort} did not present a usable certificate`));
        if (got && this.pin && got !== this.pin) {
          return fail(new TlsPinError(`${this.name}: TLS KEY MISMATCH at https://${this.urlHost}:${this.tlsPort} - the controller presented the key ${formatPin(got).slice(0, 19)}..., but ${formatPin(this.pin).slice(0, 19)}... is expected (${this.pinSrc === 'config' ? 'configured pin' : 'the key seen on first use'}). Either the connection is being intercepted, or the controller's key changed (factory reset, replaced unit). No request was sent, and plain HTTP is not tried. If the change is intended: compare the fingerprint on the controller (display: Diag page; USB serial: ?tls.), then ${this.resetHint}.`));
        }
        if (got && !this.pin) {
          this.pin = got; this.pinSrc = 'tofu';
          this.log(`${this.name}: first HTTPS connection to ${this.urlHost}:${this.tlsPort} - trusting the controller's key on first use. SHA-256 fingerprint: ${formatPin(got)}. Compare it with the controller (display: Diag page "TLS"; USB serial: ?tls.) and configure it as the pin to make the check explicit.`);
          if (this.state === 'https') this.persist();
        }
        settled = true;
        sock.removeListener('error', fail);
        sock.setTimeout(0);
        if (resumed) this.handshakes.resumed++; else this.handshakes.full++;
        const sess = sock.getSession();
        if (sess) this.session = sess;
        resolve(sock);
      });
    });
  }
}
