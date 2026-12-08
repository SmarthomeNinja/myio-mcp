/**
 * A vezerlo HTTP-API-ja az otthoni halon (V3 es V4) - a MyIOClient alapertelmezett transzportja.
 * (A 0. kor 2026-10-25 kodja, 2026-11-15-en valtozatlanul atkoltoztetve a MyIOClient-bol: CLOUD_MCP_PLAN.md 11. fej.)
 *
 * - node:http (a regi curl+execSync ut kivezetve: a fejlec-case hiba 2026-07-18 ota javitva a fw-ben, a node:http a
 *   fejlec-neveket ugy kuldi, ahogy adjuk - regi fw-nek is jo -, es insecureHTTPParser-rel a kezzel irt fw-valaszokat is elfogadja).
 * - EGY keres egyszerre vezerlonkent (a vezerlon 3 listen-socket van), Connection: close.
 * - [1.8.0, fw 4.42.9+] HTTPS kulcs-pinnel: a semat (http / https) es a pint a DeviceHttp kezeli (tls_pin.ts) - a regi fw es a
 *   Due marad http-n, a HTTPS-es vezerlore a belepes csak ellenorzott csatornan megy ki, es onnan nincs visszaeses http-re.
 */
import { DeviceHttp, TlsPinError, defaultTlsStore } from './tls_pin.js';
import { HttpResult, MyIOError, RawResult, RequestOpts, ServerConfig, Transport } from './transport.js';

export class HttpTransport implements Transport {
  readonly url: URL;
  readonly authHint = 'check MYIO_USERNAME / MYIO_PASSWORD';
  private readonly name: string;
  readonly timeoutMs: number;
  private readonly minGapMs: number;
  private readonly dev: DeviceHttp;
  private lastDone = 0;
  private chain: Promise<unknown> = Promise.resolve();
  requests = 0;

  constructor(cfg: ServerConfig) {
    this.name = cfg.name;
    this.url = new URL(cfg.baseUrl.includes('://') ? cfg.baseUrl : 'http://' + cfg.baseUrl);
    if (!this.url.pathname.endsWith('/')) this.url.pathname += '/';
    this.timeoutMs = cfg.timeoutMs ?? 10_000;
    this.minGapMs = cfg.minGapMs ?? 150;
    this.dev = new DeviceHttp({
      name: cfg.name, baseUrl: this.url,
      auth: cfg.username ? 'Basic ' + Buffer.from(`${cfg.username}:${cfg.password ?? ''}`).toString('base64') : undefined,
      pin: cfg.tlsPin, forget: cfg.tlsForget, store: cfg.tlsStore ?? defaultTlsStore(), timeoutMs: this.timeoutMs, insecureParser: cfg.insecureParser ?? true,
      log: m => console.error(m),
      resetHint: 'set the new fingerprint as the pin (MYIO_TLS_PIN, or "tlsPin" in MYIO_SERVERS); to start over with a replaced controller, set the pin to "reset" for one start',
    });
  }

  /** a tenyleges cim: a HTTPS-re atallt vezerlonel https://... */
  get origin(): string { return this.dev.origin; }
  /** HTTPS-nel a kulcs ujjlenyomata es a bizalom forrasa (eszkoz-listakhoz) */
  get security(): string | undefined { return this.dev.security; }

  /** sorba allitott keres: egyszerre egy megy ki a vezerlore; olvaso (GET) keresnel egy ujraproba kapcsolat-elutasitasra/-megszakadasra
   *  (a Due HTTP-je sorozatos keresek utan atmenetileg elutasit) - POST-ot NEM ismetlunk (egy billeno parancs ketszer = visszabillen) */
  request(method: string, path: string, body?: string | Buffer, contentType?: string, opts: RequestOpts = {}): Promise<HttpResult> {
    return this.enqueue(async () => {
      const once = async () => {
        try { return await this.rawRequest(method, path, body, contentType, opts); }
        catch (e) {
          const msg = (e as Error).message;
          if (method === 'GET' && !/TLS KEY MISMATCH/.test(msg) && /ECONNREFUSED|ECONNRESET|socket hang up/.test(msg)) { await new Promise(r => setTimeout(r, 1500)); return this.rawRequest(method, path, body, contentType, opts); }
          throw e;
        }
      };
      let r = await once();
      // WAN-fek (fw 4.8.10+ / Due 3.12.27+): mas alhalozatbol (port-forward, DDNS) jovo kliens nehez GET-jere 503 + Retry-After;
      // kivarjuk es ujraprobaljuk, legfeljebb ketszer, legfeljebb 10 s-ot (a sorban: kozben mas keres sem megy ki erre a vezerlore)
      for (let i = 0; i < 2 && method === 'GET' && r.status === 503; i++) {
        const ra = Number(r.headers['retry-after']);
        const s = Number.isFinite(ra) && ra >= 0 ? ra : 3;
        if (s > 10) break;
        await new Promise(res => setTimeout(res, s * 1000 + 100));
        r = await once();
      }
      return r;
    });
  }

  private enqueue<T>(fn: () => Promise<T>): Promise<T> {
    const run = async () => {
      const wait = this.lastDone + this.minGapMs - Date.now();
      if (wait > 0) await new Promise(r => setTimeout(r, wait));
      try { return await fn(); } finally { this.lastDone = Date.now(); }
    };
    const p = this.chain.then(run, run);
    this.chain = p.catch(() => undefined);
    return p;
  }

  private async rawRequest(method: string, path: string, body?: string | Buffer, contentType?: string, opts: RequestOpts = {}): Promise<HttpResult> {
    const u = new URL(path.replace(/^\//, ''), this.url);
    const headers: Record<string, string> = { Connection: 'close', Accept: '*/*' };
    if (body !== undefined) {
      headers['Content-Type'] = contentType ?? 'application/x-www-form-urlencoded';
      headers['Content-Length'] = String(Buffer.byteLength(body));
    }
    this.requests++;
    try {
      const r = await this.dev.request(method, u.pathname + u.search, headers, body, opts.timeoutMs ?? this.timeoutMs);
      return { status: r.status, headers: r.headers, text: r.body.toString('utf8'), body: r.body };
    } catch (e) { throw this.wrap(e as Error); }
  }

  /** a szallitas hibai egyseges, a vezerlot megnevezo uzenettel; a kulcs-elteres szovege valtozatlan (magaban is teljes) */
  private wrap(e: Error): MyIOError {
    if (e instanceof MyIOError) return e;
    if (e instanceof TlsPinError) return new MyIOError(e.message);
    if (/^(timeout after|response error)/.test(e.message)) return new MyIOError(`${this.name}: ${e.message}`);
    return new MyIOError(`${this.name}: cannot reach ${this.dev.origin} (${e.message}) - is the controller on and the URL right?`);
  }

  /**
   * Nyers GET: a fw egyes vegpontjai (req*.js var-blokkok) HTTP-fejlec NELKUL valaszolnak, amit az http-parser eldob.
   * Ha van fejlec, levagjuk es a statuszt visszaadjuk; ha nincs, headerless es a torzs ugy, ahogy jott.
   */
  rawGet(path: string): Promise<RawResult> {
    return this.enqueue(async () => {
      const u = new URL(path.replace(/^\//, ''), this.url);
      let buf: Buffer;
      try { buf = await this.dev.rawGet(u.pathname + u.search, this.timeoutMs); } catch (e) { throw this.wrap(e as Error); }
      this.requests++;
      const all = buf.toString('utf8');
      if (all.startsWith('HTTP/')) {
        const m = /^HTTP\/\d\.\d (\d{3})/.exec(all); const code = m ? parseInt(m[1], 10) : 0;
        const sep = all.indexOf('\r\n\r\n'); const sep2 = all.indexOf('\n\n');
        const body = sep >= 0 ? all.slice(sep + 4) : sep2 >= 0 ? all.slice(sep2 + 2) : '';
        return { status: code, text: body, headerless: false };
      }
      return { status: 0, text: all, headerless: true };
    });
  }
}
