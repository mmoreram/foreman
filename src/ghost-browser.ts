import { spawn, type ChildProcess } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { findChrome } from './browser.ts';

/**
 * A ghost's browser (Fantasmas, specs/fantasmas.md). Unlike the agents' `browse` (browser.ts: one
 * call, several steps, a fresh Chrome each time), a ghost keeps one Chrome for its whole visit and
 * acts one step at a time, like a person: a headless Chrome of its own, driven over the
 * DevTools protocol with Node's WebSocket, no dependencies. It shows the page as a person would
 * read it (what's visible, in order, with a number on everything that can be touched), acts like
 * one (real mouse and key events), and keeps apart what a person wouldn't see: console errors,
 * exceptions and failed requests, for the report.
 */

export type Device = 'mobile' | 'desktop';
export type NetworkSpeed = 'normal' | 'slow';
export type BrowserOptions = {
  /** Origins it may load pages from: the product's. Other sites' resources (fonts, CDNs) load. */
  allow: string[];
  device?: Device;
  network?: NetworkSpeed;
  /** Accept-Language and navigator.language, e.g. «es-ES». */
  language?: string;
  chrome?: string;
  /** «Móvil viejo»: the CPU four times slower. */
  slowCpu?: boolean;
  /** «Baja visión»: 2 is the page at 200 % (half of it fits). */
  zoom?: number;
  /** «Temblor»: how far, in CSS px, a click may land from where it aimed. 0, none. */
  tremor?: number;
  /** «Solo teclado»: the screen marks what has the focus. */
  keyboardOnly?: boolean;
  /** For tests: the randomness of the tremor. */
  random?: () => number;
};
/** What a person wouldn't see, gathered since the last step. */
export type Tech = { kind: 'console' | 'exception' | 'http' | 'failed' | 'blocked' | 'dialog'; text: string };

const VIEWPORT: Record<Device, { width: number; height: number; mobile: boolean }> = {
  desktop: { width: 1366, height: 820, mobile: false },
  mobile: { width: 390, height: 780, mobile: true },
};
const MOBILE_UA = 'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Mobile Safari/537.36';
const KEYS: Record<string, { code: string; key: string; vk: number; text?: string; modifiers?: number }> = {
  Enter: { code: 'Enter', key: 'Enter', vk: 13, text: '\r' },
  Tab: { code: 'Tab', key: 'Tab', vk: 9 },
  'Mayús+Tab': { code: 'Tab', key: 'Tab', vk: 9, modifiers: 8 },
  Escape: { code: 'Escape', key: 'Escape', vk: 27 },
  Backspace: { code: 'Backspace', key: 'Backspace', vk: 8 },
  ArrowDown: { code: 'ArrowDown', key: 'ArrowDown', vk: 40 },
  ArrowUp: { code: 'ArrowUp', key: 'ArrowUp', vk: 38 },
  ArrowLeft: { code: 'ArrowLeft', key: 'ArrowLeft', vk: 37 },
  ArrowRight: { code: 'ArrowRight', key: 'ArrowRight', vk: 39 },
  Space: { code: 'Space', key: ' ', vk: 32, text: ' ' },
};
export const KEY_NAMES = Object.keys(KEYS);

export const originOf = (url: string): string | null => {
  try {
    const u = new URL(url);
    return u.protocol === 'http:' || u.protocol === 'https:' ? u.origin : null;
  } catch {
    return null;
  }
};

/**
 * Runs in the page: numbers what can be touched (data-ghost-ref) and returns the page as lines,
 * marking where the screen ends. Hidden things don't appear; a password's value never does.
 */
const SNAPSHOT = (markFocus: boolean) => `(() => {
  const MARK_FOCUS = ${markFocus};
  const vh = innerHeight;
  document.querySelectorAll('[data-ghost-ref]').forEach((e) => e.removeAttribute('data-ghost-ref'));
  const INTER = 'a[href],button,input,select,textarea,summary,[role=button],[role=link],[role=tab],[role=checkbox],[role=radio],[role=menuitem],[role=switch],[role=option],[contenteditable=""],[contenteditable=true],[onclick]';
  const BLOCK = /^(block|flex|grid|list-item|table|table-row|flow-root)$/;
  const clean = (s) => (s || '').replace(/\\s+/g, ' ').trim();
  const cut = (s, n) => (s.length > n ? s.slice(0, n - 1) + '…' : s);
  const lines = [];
  let line = '';
  let fold = false;
  let n = 0;
  const flush = () => { if (line.trim()) lines.push(line.trim()); line = ''; };
  const below = (el) => el.getBoundingClientRect().top >= vh;
  const markFold = (el) => {
    if (!fold && below(el)) { flush(); lines.push('— (lo que sigue está más abajo: tendrías que desplazarte) —'); fold = true; }
  };
  const labelOf = (el) => {
    const byId = el.id ? document.querySelector('label[for="' + CSS.escape(el.id) + '"]') : null;
    return cut(clean(el.getAttribute('aria-label') || (byId && byId.innerText) || (el.closest('label') && el.closest('label').innerText) || el.getAttribute('placeholder') || el.getAttribute('title') || el.getAttribute('name') || ''), 80);
  };
  const describe = (el) => {
    const tag = el.tagName;
    const role = el.getAttribute('role');
    const off = el.disabled || el.getAttribute('aria-disabled') === 'true' ? ' (desactivado)' : '';
    const text = cut(clean(el.innerText || el.getAttribute('aria-label') || el.getAttribute('title') || (el.querySelector('img') && el.querySelector('img').alt) || ''), 80);
    if (tag === 'A' || role === 'link') return 'enlace «' + (text || el.getAttribute('href')) + '»' + off;
    if (tag === 'SELECT') {
      const opts = [...el.options].map((o) => clean(o.text)).filter(Boolean);
      const chosen = el.selectedOptions[0] ? clean(el.selectedOptions[0].text) : '';
      return 'desplegable «' + labelOf(el) + '»' + (chosen ? ', elegido «' + chosen + '»' : '') + '; opciones: ' + cut(opts.join(' | '), 200) + off;
    }
    if (tag === 'TEXTAREA') return 'área de texto «' + labelOf(el) + '»' + (el.value ? ': «' + cut(el.value, 60) + '»' : ' (vacía)') + off;
    if (tag === 'INPUT') {
      const t = (el.type || 'text').toLowerCase();
      if (t === 'checkbox' || t === 'radio') return (t === 'radio' ? 'opción' : 'casilla') + ' «' + labelOf(el) + '» (' + (el.checked ? 'marcada' : 'sin marcar') + ')' + off;
      if (t === 'submit' || t === 'button' || t === 'reset') return 'botón «' + clean(el.value || labelOf(el)) + '»' + off;
      if (t === 'file') return 'selector de archivo «' + labelOf(el) + '» (no puedes subir archivos)';
      if (t === 'hidden') return null;
      const value = t === 'password' ? (el.value ? '•••' : '') : el.value;
      return 'campo «' + labelOf(el) + '»' + (t !== 'text' ? ' (' + t + ')' : '') + (value ? ': «' + cut(value, 60) + '»' : ' (vacío)') + off;
    }
    if (el.isContentEditable) return 'campo de texto «' + (labelOf(el) || text) + '»' + (clean(el.innerText) ? ': «' + cut(clean(el.innerText), 60) + '»' : ' (vacío)');
    if (role === 'checkbox' || role === 'switch' || role === 'radio') return 'casilla «' + text + '» (' + (el.getAttribute('aria-checked') === 'true' ? 'marcada' : 'sin marcar') + ')' + off;
    if (role === 'tab') return 'pestaña «' + text + '»' + (el.getAttribute('aria-selected') === 'true' ? ' (abierta)' : '') + off;
    return 'botón «' + (text || '(sin texto)') + '»' + off;
  };
  const walk = (node) => {
    for (const c of node.childNodes) {
      if (c.nodeType === 3) { const t = clean(c.textContent); if (t) line += ' ' + t; continue; }
      if (c.nodeType !== 1) continue;
      const el = c;
      const name = el.localName;
      if (['script', 'style', 'noscript', 'template', 'svg', 'head', 'iframe'].includes(name)) continue;
      if (el.getAttribute('aria-hidden') === 'true' && !el.matches(INTER)) continue;
      const s = getComputedStyle(el);
      if (s.display === 'none' || s.visibility === 'hidden' || Number(s.opacity) === 0) continue;
      const r = el.getBoundingClientRect();
      const block = BLOCK.test(s.display);
      if (el.matches(INTER)) {
        if (r.width === 0 && r.height === 0 && !(name === 'input' && (el.type === 'checkbox' || el.type === 'radio'))) continue;
        const d = describe(el);
        if (!d) continue;
        markFold(el);
        flush();
        n++;
        el.setAttribute('data-ghost-ref', String(n));
        lines.push('[' + n + '] ' + d + (MARK_FOCUS && el === document.activeElement ? ' [foco]' : ''));
        continue;
      }
      if (/^h[1-6]$/.test(name)) {
        const t = clean(el.innerText);
        if (t) { markFold(el); flush(); lines.push('#'.repeat(Number(name[1])) + ' ' + cut(t, 160)); }
        if (!el.querySelector(INTER)) continue;
      }
      if (name === 'img') { const alt = clean(el.getAttribute('alt')); if (alt) line += ' [imagen: ' + cut(alt, 60) + ']'; continue; }
      if (block) { markFold(el); flush(); }
      walk(el);
      if (el.shadowRoot) walk(el.shadowRoot);
      if (block || name === 'br') flush();
    }
  };
  walk(document.body || document.documentElement);
  flush();
  const dialog = document.querySelector('dialog[open], [role=dialog]:not([aria-hidden=true]), [aria-modal=true]');
  return { title: document.title, url: location.href, text: lines.join('\\n'), refs: n, dialog: !!dialog };
})()`;

/** Where to click an element: scrolled into view, its center, and what is really there. */
const LOCATE = (ref: number) => `(() => {
  const el = document.querySelector('[data-ghost-ref="${ref}"]');
  if (!el) return null;
  el.scrollIntoView({ block: 'center', inline: 'center' });
  const r = el.getBoundingClientRect();
  const x = r.left + r.width / 2, y = r.top + r.height / 2;
  const top = document.elementFromPoint(x, y);
  const covered = !!top && top !== el && !el.contains(top) && !top.contains(el);
  return { x, y, covered, coveredBy: covered ? (top.innerText || top.getAttribute('aria-label') || top.tagName).replace(/\\s+/g, ' ').trim().slice(0, 60) : null, tag: el.tagName, editable: el.isContentEditable || ['INPUT', 'TEXTAREA'].includes(el.tagName) };
})()`;

type Pending = { resolve: (v: any) => void; reject: (e: Error) => void };

export class GhostBrowser {
  private chrome: ChildProcess | null = null;
  private ws: WebSocket | null = null;
  private session = '';
  private seq = 0;
  private pending = new Map<number, Pending>();
  private profile = '';
  private tech: Tech[] = [];
  private lastNetwork = 0;
  private opts: BrowserOptions;
  /** What it could not open: another site (the tool tells the ghost). */
  blocked: string | null = null;
  constructor(opts: BrowserOptions) {
    this.opts = opts;
  }

  /** Its Chrome's process, while it runs. */
  get pid(): number | null {
    return this.chrome?.pid ?? null;
  }

  async start() {
    const bin = this.opts.chrome ?? findChrome();
    if (!bin) throw new Error('No encuentro Chrome en esta máquina (FOREMAN_CHROME).');
    this.profile = mkdtempSync(join(tmpdir(), 'foreman-ghost-'));
    const vp = VIEWPORT[this.opts.device ?? 'desktop'];
    this.chrome = spawn(
      bin,
      [
        '--headless=new', '--remote-debugging-port=0', `--user-data-dir=${this.profile}`, '--no-first-run', '--no-default-browser-check',
        '--disable-gpu', '--disable-dev-shm-usage', '--disable-extensions', '--mute-audio', '--hide-scrollbars', '--disable-background-networking',
        '--disable-sync', '--metrics-recording-only', '--password-store=basic', `--window-size=${vp.width},${vp.height}`, 'about:blank',
      ],
      { stdio: ['ignore', 'ignore', 'pipe'] },
    );
    const url = await new Promise<string>((resolve, reject) => {
      let err = '';
      const t = setTimeout(() => reject(new Error(`Chrome no arranca: ${err.slice(-400)}`)), 20_000);
      this.chrome!.stderr!.on('data', (d) => {
        err += d;
        const m = err.match(/DevTools listening on (ws:\/\/\S+)/);
        if (m) {
          clearTimeout(t);
          resolve(m[1]);
        }
      });
      this.chrome!.on('exit', (code) => (clearTimeout(t), reject(new Error(`Chrome se cerró al arrancar (${code}): ${err.slice(-400)}`))));
    });
    this.chrome.stderr!.removeAllListeners('data');
    this.chrome.stderr!.on('data', () => {});
    this.ws = new WebSocket(url);
    await new Promise<void>((resolve, reject) => {
      this.ws!.onopen = () => resolve();
      this.ws!.onerror = () => reject(new Error('No puedo hablar con Chrome'));
    });
    this.ws.onmessage = (e) => this.onMessage(JSON.parse(String(e.data)));
    // Chrome gone (a crash): what was waiting on it fails now, not after its timeout.
    this.ws.onclose = () => {
      this.ws = null;
      for (const p of this.pending.values()) p.reject(new Error('Chrome se ha cerrado'));
      this.pending.clear();
    };
    const { targetId } = await this.send('Target.createTarget', { url: 'about:blank' }, false);
    this.session = (await this.send('Target.attachToTarget', { targetId, flatten: true }, false)).sessionId;
    await this.send('Page.enable');
    await this.send('Runtime.enable');
    await this.send('Network.enable');
    await this.send('Fetch.enable', { patterns: [{ urlPattern: '*', resourceType: 'Document', requestStage: 'Request' }] });
    // One tab: what would open another opens here (a ghost doesn't see other tabs).
    await this.send('Page.addScriptToEvaluateOnNewDocument', {
      source: `document.addEventListener('click', (e) => { const a = e.target && e.target.closest && e.target.closest('a[target]'); if (a) a.removeAttribute('target'); }, true);
        window.open = (u) => { if (u) location.href = u; return window; };`,
    });
    const css = this.viewport();
    await this.send('Emulation.setDeviceMetricsOverride', { width: css.width, height: css.height, deviceScaleFactor: css.zoom, mobile: vp.mobile });
    if (this.opts.slowCpu) await this.send('Emulation.setCPUThrottlingRate', { rate: 4 });
    if (vp.mobile) await this.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 });
    const language = this.opts.language ?? 'es-ES';
    const ua = vp.mobile ? MOBILE_UA : (await this.send('Browser.getVersion', {}, false)).userAgent.replace('HeadlessChrome', 'Chrome');
    await this.send('Emulation.setUserAgentOverride', { userAgent: ua, acceptLanguage: `${language},${language.split('-')[0]};q=0.9` });
    await this.send('Emulation.setLocaleOverride', { locale: language }).catch(() => {});
    if (this.opts.network === 'slow')
      await this.send('Network.emulateNetworkConditions', { offline: false, latency: 400, downloadThroughput: 60_000, uploadThroughput: 25_000 });
  }

  private send(method: string, params: Record<string, unknown> = {}, inSession = true): Promise<any> {
    if (!this.ws) return Promise.reject(new Error('el navegador está cerrado'));
    const id = ++this.seq;
    this.ws.send(JSON.stringify({ id, method, params, ...(inSession ? { sessionId: this.session } : {}) }));
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => this.pending.delete(id) && reject(new Error(`${method}: Chrome no contesta`)), 30_000);
      const done = () => clearTimeout(timer);
      this.pending.set(id, { resolve: (v) => (done(), resolve(v)), reject: (e) => (done(), reject(e)) });
    });
  }

  private onMessage(msg: any) {
    if (msg.id) {
      const p = this.pending.get(msg.id);
      if (!p) return;
      this.pending.delete(msg.id);
      if (msg.error) p.reject(new Error(`${msg.error.message}`));
      else p.resolve(msg.result);
      return;
    }
    const p = msg.params ?? {};
    switch (msg.method) {
      case 'Fetch.requestPaused': {
        const origin = originOf(p.request.url);
        const ok = p.request.url.startsWith('about:') || p.request.url.startsWith('data:') || (origin !== null && this.opts.allow.includes(origin));
        if (ok) this.send('Fetch.continueRequest', { requestId: p.requestId }).catch(() => {});
        else {
          this.blocked = p.request.url;
          this.tech.push({ kind: 'blocked', text: `Intentó abrir otra web: ${p.request.url}` });
          this.send('Fetch.failRequest', { requestId: p.requestId, errorReason: 'BlockedByClient' }).catch(() => {});
        }
        break;
      }
      case 'Runtime.consoleAPICalled':
        if (p.type === 'error' || p.type === 'assert')
          this.tech.push({ kind: 'console', text: (p.args ?? []).map((a: any) => a.value ?? a.description ?? '').join(' ').slice(0, 500) });
        break;
      case 'Runtime.exceptionThrown':
        this.tech.push({ kind: 'exception', text: String(p.exceptionDetails?.exception?.description ?? p.exceptionDetails?.text ?? '').slice(0, 500) });
        break;
      case 'Network.requestWillBeSent':
        if (p.type !== 'EventSource' && p.type !== 'WebSocket') this.lastNetwork = Date.now();
        break;
      case 'Network.loadingFinished':
        this.lastNetwork = Date.now();
        break;
      case 'Network.responseReceived':
        if (p.response?.status >= 400 && ['Document', 'XHR', 'Fetch'].includes(p.type))
          this.tech.push({ kind: 'http', text: `${p.response.status} ${p.response.url}`.slice(0, 300) });
        break;
      case 'Network.loadingFailed':
        if (!p.canceled && p.blockedReason === undefined && p.errorText !== 'net::ERR_BLOCKED_BY_CLIENT' && ['Document', 'XHR', 'Fetch', 'Script', 'Stylesheet'].includes(p.type))
          this.tech.push({ kind: 'failed', text: `${p.errorText} (${p.type})` });
        break;
      case 'Page.javascriptDialogOpening':
        this.tech.push({ kind: 'dialog', text: `${p.type}: ${p.message}` });
        this.dialog = p.message;
        this.send('Page.handleJavaScriptDialog', { accept: true, promptText: '' }).catch(() => {});
        break;
    }
  }

  /** The text of the last alert/confirm the page showed (accepted), for the ghost. */
  dialog: string | null = null;

  /** What a person wouldn't see, since the last call. */
  takeTech(): Tech[] {
    const t = this.tech;
    this.tech = [];
    return t;
  }

  private async evaluate<T>(expression: string): Promise<T> {
    const r = await this.send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text);
    return r.result.value as T;
  }

  /**
   * After an action: the page has loaded and the network has been quiet for a moment. If it tried
   * to leave the product, it is back where it was.
   */
  async settle(minMs = 500, maxMs = 8000) {
    const start = Date.now();
    await sleep(minMs);
    while (Date.now() - start < maxMs) {
      const ready = await this.evaluate<string>('document.readyState').catch(() => 'loading');
      if (ready === 'complete' && Date.now() - this.lastNetwork > 500) break;
      await sleep(200);
    }
    if (this.blocked) await this.recover();
  }

  /** Off the error page Chrome shows for a blocked site, to the last page of the product. */
  private async recover() {
    const h = await this.send('Page.getNavigationHistory').catch(() => null);
    if (!h) return;
    const inside = (url: string) => {
      const o = originOf(url);
      return o !== null && this.opts.allow.includes(o);
    };
    if (inside(String(h.entries[h.currentIndex]?.url ?? ''))) return;
    const good = [...h.entries.slice(0, h.currentIndex)].reverse().find((e: any) => inside(String(e.url)));
    if (good) {
      await this.send('Page.navigateToHistoryEntry', { entryId: good.id }).catch(() => {});
      await sleep(300);
      for (let i = 0; i < 25 && (await this.evaluate<string>('document.readyState').catch(() => 'loading')) !== 'complete'; i++) await sleep(200);
    }
  }

  async goto(url: string) {
    const origin = originOf(url);
    if (!origin || !this.opts.allow.includes(origin)) throw new Error('Eso es otra web: aquí solo puedes usar el producto.');
    this.blocked = null;
    const r = await this.send('Page.navigate', { url });
    if (r.errorText && r.errorText !== 'net::ERR_ABORTED') throw new Error(`La página no carga (${r.errorText}).`);
    await this.settle(300, 15_000);
  }

  snapshot(): Promise<{ title: string; url: string; text: string; refs: number; dialog: boolean }> {
    return this.evaluate(SNAPSHOT(!!this.opts.keyboardOnly));
  }

  /** The viewport in CSS px: at 200 %, half of the screen's. */
  private viewport() {
    const vp = VIEWPORT[this.opts.device ?? 'desktop'];
    const zoom = this.opts.zoom && this.opts.zoom > 1 ? this.opts.zoom : 1;
    return { width: Math.round(vp.width / zoom), height: Math.round(vp.height / zoom), mobile: vp.mobile, zoom };
  }

  private async locate(ref: number) {
    const at = await this.evaluate<{ x: number; y: number; covered: boolean; coveredBy: string | null; tag: string; editable: boolean } | null>(LOCATE(ref));
    if (!at) throw new Error(`No encuentro [${ref}] en la página: mírala otra vez (mirar), los números cambian.`);
    await sleep(150);
    return at;
  }

  private async mouse(x: number, y: number) {
    await this.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y });
    await this.send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', clickCount: 1 });
    await this.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', clickCount: 1 });
  }

  /** Clicks where the element is: if something covers it, that is what gets the click, as for a person. */
  async click(ref: number): Promise<string | null> {
    const at = await this.locate(ref);
    const tremor = this.opts.tremor ?? 0;
    if (tremor > 0) {
      // The hand shakes: the click lands somewhere around the aim, and whatever is there gets it.
      const random = this.opts.random ?? Math.random;
      const x = at.x + (random() * 2 - 1) * tremor;
      const y = at.y + (random() * 2 - 1) * tremor;
      const hit = await this.evaluate<string | null>(`(() => { const el = document.elementFromPoint(${x}, ${y}); const r = el && el.closest('[data-ghost-ref]'); return r ? r.getAttribute('data-ghost-ref') : null; })()`);
      await this.mouse(x, y);
      await this.settle();
      if (hit !== String(ref)) return hit ? `Te ha temblado la mano: has pulsado [${hit}] en vez de [${ref}].` : `Te ha temblado la mano: has pulsado fuera de [${ref}].`;
      return null;
    }
    await this.mouse(at.x, at.y);
    await this.settle();
    return at.covered ? `Algo tapaba [${ref}] («${at.coveredBy}»): el clic fue a eso.` : null;
  }

  /** Types into a field by its number or, with `null` (keyboard only), into what has the focus. */
  async type(ref: number | null, text: string, submit: boolean) {
    if (ref === null) {
      const editable = await this.evaluate<boolean>(`(() => { const el = document.activeElement; return !!el && (el.isContentEditable || el.tagName === 'TEXTAREA' || (el.tagName === 'INPUT' && !['checkbox', 'radio', 'submit', 'button', 'reset', 'file', 'hidden'].includes((el.type || '').toLowerCase()))); })()`);
      if (!editable) throw new Error('No hay ningún campo con el foco: muévete con Tab hasta uno.');
    } else {
      const at = await this.locate(ref);
      if (!at.editable) throw new Error(`[${ref}] no es un campo donde se pueda escribir.`);
      await this.mouse(at.x, at.y);
    }
    // What it had is replaced, as when a person selects it all and types.
    await this.evaluate(`(() => { const el = document.activeElement; if (el && el.select) el.select(); else if (el && el.isContentEditable) document.execCommand('selectAll'); })()`);
    await this.send('Input.insertText', { text });
    if (submit) await this.key('Enter');
    else await this.settle(300, 3000);
  }

  async choose(ref: number, option: string): Promise<string> {
    const r = await this.evaluate<string | null>(`(() => {
      const el = document.querySelector('[data-ghost-ref="${ref}"]');
      if (!el || el.tagName !== 'SELECT') return null;
      const want = ${JSON.stringify(option.toLowerCase().trim())};
      const o = [...el.options].find((o) => o.text.toLowerCase().trim() === want) || [...el.options].find((o) => o.text.toLowerCase().includes(want));
      if (!o) return '';
      el.scrollIntoView({ block: 'center' });
      el.value = o.value;
      el.dispatchEvent(new Event('input', { bubbles: true }));
      el.dispatchEvent(new Event('change', { bubbles: true }));
      return o.text.trim();
    })()`);
    if (r === null) throw new Error(`[${ref}] no es un desplegable.`);
    if (r === '') throw new Error(`[${ref}] no tiene la opción «${option}».`);
    await this.settle();
    return r;
  }

  async key(name: string) {
    const k = KEYS[name];
    if (!k) throw new Error(`Tecla desconocida: ${name} (${KEY_NAMES.join(', ')}).`);
    const base = { key: k.key, code: k.code, windowsVirtualKeyCode: k.vk, nativeVirtualKeyCode: k.vk, ...(k.modifiers ? { modifiers: k.modifiers } : {}) };
    await this.send('Input.dispatchKeyEvent', { type: k.text ? 'keyDown' : 'rawKeyDown', ...base, ...(k.text ? { text: k.text, unmodifiedText: k.text } : {}) });
    await this.send('Input.dispatchKeyEvent', { type: 'keyUp', ...base });
    await this.settle();
  }

  async scroll(direction: 'abajo' | 'arriba') {
    const vp = this.viewport();
    await this.send('Input.dispatchMouseEvent', { type: 'mouseWheel', x: vp.width / 2, y: vp.height / 2, deltaX: 0, deltaY: (direction === 'abajo' ? 1 : -1) * vp.height * 0.8 });
    await this.settle(400, 3000);
  }

  async back() {
    await this.evaluate('history.back()');
    await this.settle(500, 10_000);
  }

  /** A JPEG of what the screen shows. */
  async screenshot(): Promise<Buffer> {
    const r = await this.send('Page.captureScreenshot', { format: 'jpeg', quality: 60 });
    return Buffer.from(r.data, 'base64');
  }

  close() {
    try {
      this.ws?.close();
    } catch {}
    this.ws = null;
    for (const p of this.pending.values()) p.reject(new Error('el navegador se ha cerrado'));
    this.pending.clear();
    if (this.chrome && this.chrome.exitCode === null) this.chrome.kill('SIGKILL');
    this.chrome = null;
    if (this.profile) {
      // Chrome may still be letting go of its files.
      const dir = this.profile;
      this.profile = '';
      setTimeout(() => rmSync(dir, { recursive: true, force: true }), 500).unref?.();
      try {
        rmSync(dir, { recursive: true, force: true });
      } catch {}
    }
  }
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
