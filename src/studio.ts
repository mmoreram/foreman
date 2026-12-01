import { spawn, type ChildProcess } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { findChrome } from './browser.ts';
import { fromEnv } from './config.ts';

/**
 * The browser of the plugins that publish with the person's own session (specs/plugins.md:
 * TikTok, YouTube, X): the real Chrome of this computer, with a profile of its own per project and
 * platform where the person signed in herself, in a window she can see, driven over the DevTools
 * protocol with Node's WebSocket (no dependencies). Chrome is started by Foreman, not by a test
 * framework, so it carries no automation flag (navigator.webdriver is false as it is), and it never
 * turns on the protocol's Runtime domain, which a page can notice (it evaluates without it). It acts
 * as a person would, at a person's pace: the mouse travels to what it clicks, the video goes in
 * through the file chooser its button opens, the text is typed key by key, and it stops (and says why, with a screenshot) as soon as the page isn't
 * what it expects, rather than clicking where it shouldn't. What each platform looks for in its
 * pages (its finders) comes from its driver (tiktok-browser.ts, youtube.ts, x.ts).
 */

/** For the tests: how fast the human pauses go (1 = a person's pace), and headless Chrome. */
export const studioTesting = { speed: 1, headless: false };

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
/** A person's pause: somewhere between `min` and `max` ms. */
export const pause = (min: number, max: number) => sleep((min + Math.random() * (max - min)) * studioTesting.speed);

export class StudioError extends Error {
  /** Where the screen was when it stopped, if a screenshot was taken. */
  shot: string | null = null;
}

/**
 * Runs in the page (and in same-origin frames): the helpers every platform's finders use, the
 * finders they share, and the platform's own (`extra`, entries of an object literal: later keys win).
 */
export const finders = (extra: string) => `(() => {
  const docs = () => { const out = [document]; for (const f of document.querySelectorAll('iframe')) { try { if (f.contentDocument) out.push(f.contentDocument); } catch {} } return out; };
  const all = (sel) => docs().flatMap((d) => [...d.querySelectorAll(sel)]);
  const deep = (sel) => { const out = []; const walk = (root) => { out.push(...root.querySelectorAll(sel)); for (const el of root.querySelectorAll('*')) if (el.shadowRoot) walk(el.shadowRoot); }; for (const d of docs()) walk(d); return out; };
  const visible = (el) => { const r = el.getBoundingClientRect(); const s = getComputedStyle(el); return r.width > 0 && r.height > 0 && s.visibility !== 'hidden' && s.display !== 'none'; };
  const text = (el) => (el.innerText || el.textContent || '').replace(/\\s+/g, ' ').trim();
  const enabled = (el) => !el.disabled && el.getAttribute('aria-disabled') !== 'true' && !/(^|\\s)disabled/i.test(el.className || '');
  const F = {
    // The helpers, for the expressions evaluated in the page (only F is in scope there).
    all, deep, visible, text,
    body: () => docs().map((d) => d.body ? d.body.innerText : '').join('\\n'),
    // A count as the platforms write it: «1.234», «1,234», «1,2 K», «12.3K», «1,5 mil», «2 M», «3 mill.». Null if there is no number.
    count: (s) => {
      const m = String(s ?? '').replace(/ /g, ' ').match(/(\\d[\\d.,\\s]*)\\s*(k|mil|m|mill\\.?|millones|b)?\\b/i);
      if (!m) return null;
      let num = m[1].trim().replace(/\\s+/g, '');
      const unit = (m[2] || '').toLowerCase();
      const mult = unit === 'k' || unit === 'mil' ? 1e3 : unit.startsWith('m') ? 1e6 : unit === 'b' ? 1e9 : 1;
      if (mult === 1) return Number(num.replace(/[.,]/g, '')) || 0;
      return Math.round(Number(num.replace(/\\./g, '#').replace(/,/g, '.').replace(/#/g, num.includes(',') ? '' : '.')) * mult);
    },
    fileInput: () => all('input[type=file]').sort((a, b) => (/video/.test(b.accept) ? 1 : 0) - (/video/.test(a.accept) ? 1 : 0))[0] || null,
    captcha: () => false,
    suggestions: () => false,
    postNow: () => null,
    ${extra}
  };
  return F;
})()`;

const KEY: Record<string, { code: string; key: string; vk: number }> = {
  Enter: { code: 'Enter', key: 'Enter', vk: 13 },
  Escape: { code: 'Escape', key: 'Escape', vk: 27 },
  Backspace: { code: 'Backspace', key: 'Backspace', vk: 8 },
  End: { code: 'End', key: 'End', vk: 35 },
  Tab: { code: 'Tab', key: 'Tab', vk: 9 },
  a: { code: 'KeyA', key: 'a', vk: 65 },
};

/** One Chrome with a project's profile for a platform, in a window (headless only in the tests). */
export class StudioBrowser {
  private chrome: ChildProcess | null = null;
  private ws: WebSocket | null = null;
  private session = '';
  private seq = 0;
  private pending = new Map<number, { resolve: (v: any) => void; reject: (e: Error) => void }>();
  private profile: string;
  private find: string;
  /** The platform's name, for what the person reads. */
  private name: string;
  private loadWaiters: (() => void)[] = [];
  private chooserWaiters: ((backendNodeId: number | null) => void)[] = [];
  /** Where the mouse is (it travels from here to the next click). */
  private mouse = { x: 640, y: 300 };
  /** Chrome closed (by the person, or by a crash). */
  onExit: () => void = () => {};
  closed = false;
  private closing = false;

  constructor(profile: string, opts: { name: string; finders: string }) {
    this.profile = profile;
    this.name = opts.name;
    this.find = opts.finders;
  }

  async start(url: string) {
    const bin = findChrome();
    if (!bin) throw new StudioError('No encuentro Google Chrome en este ordenador (FOREMAN_CHROME).');
    const headless = studioTesting.headless || fromEnv('STUDIO_HEADLESS') === '1' || fromEnv('TIKTOK_HEADLESS') === '1';
    if (!headless && process.platform === 'linux' && !process.env.DISPLAY && !process.env.WAYLAND_DISPLAY)
      throw new StudioError(`No hay pantalla: ${this.name} se publica con Chrome en una ventana, y este Foreman no corre en una sesión de escritorio (falta DISPLAY).`);
    this.chrome = spawn(
      bin,
      [
        `--user-data-dir=${this.profile}`, '--remote-debugging-port=0', '--no-first-run', '--no-default-browser-check',
        '--window-size=1280,900', '--lang=es-ES', '--password-store=basic',
        ...(headless ? ['--headless=new'] : []),
        'about:blank',
      ],
      { stdio: ['ignore', 'ignore', 'pipe'], detached: false },
    );
    const wsUrl = await new Promise<string>((resolve, reject) => {
      let err = '';
      const t = setTimeout(() => reject(new StudioError(`Chrome no arranca: ${err.slice(-300)}`)), 30_000);
      this.chrome!.stderr!.on('data', (d) => {
        err += d;
        const m = err.match(/DevTools listening on (ws:\/\/\S+)/);
        if (m) clearTimeout(t), resolve(m[1]);
      });
      this.chrome!.on('exit', (code) => {
        clearTimeout(t);
        // Another Chrome holds the profile (it is open elsewhere): it hands the URL over and exits.
        reject(new StudioError(code === 0 ? `Chrome ya está abierto con el perfil de ${this.name}: ciérralo y vuelve a probar.` : `Chrome se cerró al arrancar (${code}): ${err.slice(-300)}`));
      });
    });
    this.chrome.stderr!.removeAllListeners('data');
    this.chrome.stderr!.on('data', () => {});
    this.chrome.removeAllListeners('exit');
    this.chrome.on('exit', () => this.gone());
    this.ws = new WebSocket(wsUrl);
    await new Promise<void>((resolve, reject) => {
      this.ws!.onopen = () => resolve();
      this.ws!.onerror = () => reject(new StudioError('No puedo hablar con Chrome'));
    });
    this.ws.onmessage = (e) => this.onMessage(JSON.parse(String(e.data)));
    this.ws.onclose = () => this.gone();
    // The tab Chrome opened (a window: a person sees one tab, the one being used).
    const { targetInfos } = await this.send('Target.getTargets', {}, false);
    let target = targetInfos.find((t: any) => t.type === 'page')?.targetId;
    if (!target) target = (await this.send('Target.createTarget', { url: 'about:blank' }, false)).targetId;
    this.session = (await this.send('Target.attachToTarget', { targetId: target, flatten: true }, false)).sessionId;
    // No Runtime.enable: a page can tell it is on (it is how automation gets noticed), and
    // Runtime.evaluate doesn't need it.
    await this.send('Page.enable');
    await this.send('Network.enable');
    await this.goto(url);
  }

  private gone() {
    if (this.closed) return;
    this.closed = true;
    this.ws = null;
    for (const p of this.pending.values()) p.reject(new StudioError('Chrome se ha cerrado'));
    this.pending.clear();
    if (!this.closing) this.onExit();
  }

  private send(method: string, params: Record<string, unknown> = {}, inSession = true): Promise<any> {
    if (!this.ws) return Promise.reject(new StudioError('Chrome está cerrado'));
    const id = ++this.seq;
    this.ws.send(JSON.stringify({ id, method, params, ...(inSession ? { sessionId: this.session } : {}) }));
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => this.pending.delete(id) && reject(new StudioError(`${method}: Chrome no contesta`)), 60_000);
      this.pending.set(id, { resolve: (v) => (clearTimeout(timer), resolve(v)), reject: (e) => (clearTimeout(timer), reject(e)) });
    });
  }

  private onMessage(msg: any) {
    if (msg.id) {
      const p = this.pending.get(msg.id);
      if (!p) return;
      this.pending.delete(msg.id);
      if (msg.error) p.reject(new StudioError(String(msg.error.message)));
      else p.resolve(msg.result);
      return;
    }
    if (msg.method === 'Page.loadEventFired') for (const w of this.loadWaiters.splice(0)) w();
    if (msg.method === 'Page.fileChooserOpened') for (const w of this.chooserWaiters.splice(0)) w(msg.params?.backendNodeId ?? null);
  }

  async goto(url: string) {
    const loaded = new Promise<void>((r) => this.loadWaiters.push(r));
    await this.send('Page.navigate', { url });
    await Promise.race([loaded, sleep(45_000)]);
  }

  /** Runs `expr` in the page with F (the finders above) in scope; gives back its value. */
  async eval<T = unknown>(expr: string): Promise<T> {
    const r = await this.send('Runtime.evaluate', { expression: `(() => { const F = ${this.find}; return (${expr}); })()`, returnByValue: true, awaitPromise: true });
    if (r.exceptionDetails) throw new StudioError(`en la página: ${r.exceptionDetails.exception?.description ?? r.exceptionDetails.text}`);
    return r.result.value as T;
  }

  /** Waits until `expr` is true (checked every second), up to `ms`. */
  async until(expr: string, ms: number): Promise<boolean> {
    const end = Date.now() + ms;
    while (Date.now() < end) {
      if (await this.eval<boolean>(`!!(${expr})`).catch(() => false)) return true;
      await sleep(Math.max(100, 1000 * Math.min(1, studioTesting.speed * 10)));
    }
    return false;
  }

  /** A person's click on what `expr` finds: the mouse goes there, presses and lets go. */
  async click(expr: string, opts: { unobstructed?: boolean } = {}): Promise<boolean> {
    // With `unobstructed`, only where nothing covers it (a menu, a list of suggestions): a click there would be lost, or worse.
    const at = await this.eval<{ x: number; y: number } | null>(`(() => {
      const el = ${expr};
      if (!el) return null;
      el.scrollIntoView({ block: 'center' });
      const r = el.getBoundingClientRect();
      const point = () => ({ x: r.left + r.width * (0.3 + Math.random() * 0.4), y: r.top + r.height * (0.3 + Math.random() * 0.4) });
      if (!${!!opts.unobstructed}) return point();
      for (let i = 0; i < 6; i++) {
        const p = point();
        let hit = document.elementFromPoint(p.x, p.y);
        while (hit && hit.shadowRoot && hit.shadowRoot.elementFromPoint(p.x, p.y) && hit.shadowRoot.elementFromPoint(p.x, p.y) !== hit) hit = hit.shadowRoot.elementFromPoint(p.x, p.y);
        if (hit && (hit === el || el.contains(hit))) return p;
      }
      return null;
    })()`);
    if (!at) return false;
    await this.clickAt(at.x, at.y);
    return true;
  }

  /** A click at a point of the page (CSS pixels of the viewport), moving the mouse there as a person would. */
  async clickAt(x: number, y: number) {
    const at = { x, y };
    await this.moveTo(at.x, at.y);
    await pause(60, 160);
    await this.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: at.x, y: at.y, button: 'left', clickCount: 1 });
    await pause(40, 110);
    await this.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: at.x, y: at.y, button: 'left', clickCount: 1 });
  }

  /**
   * The mouse travels from where it is to (x, y) as a hand moves it: a slight curve, fast in the
   * middle and slow at the ends, a few pixels off the line, and a stop just short of it first.
   */
  private async moveTo(x: number, y: number) {
    const from = { ...this.mouse };
    const dist = Math.hypot(x - from.x, y - from.y);
    const steps = Math.max(4, Math.min(18, Math.round(dist / 45)));
    // The curve: a control point off the straight line, to one side or the other.
    const bend = (Math.random() - 0.5) * Math.min(120, dist * 0.3);
    const cx = (from.x + x) / 2 - ((y - from.y) / (dist || 1)) * bend;
    const cy = (from.y + y) / 2 + ((x - from.x) / (dist || 1)) * bend;
    for (let i = 1; i <= steps; i++) {
      const t = i / steps;
      const e = t < 0.5 ? 2 * t * t : 1 - (-2 * t + 2) ** 2 / 2;
      const last = i === steps;
      const px = (1 - e) ** 2 * from.x + 2 * (1 - e) * e * cx + e * e * x + (last ? 0 : (Math.random() - 0.5) * 3);
      const py = (1 - e) ** 2 * from.y + 2 * (1 - e) * e * cy + e * e * y + (last ? 0 : (Math.random() - 0.5) * 3);
      await this.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: px, y: py });
      await pause(8, 22);
    }
    this.mouse = { x, y };
  }

  /**
   * Puts the cursor inside what `expr` finds, as a person would: a click, and a look at where the
   * cursor went (the page may move under the mouse while it loads), up to `tries` clicks. Only then
   * is it safe to select all or type: elsewhere, Ctrl+A selects the whole page.
   */
  async focus(expr: string, tries = 4): Promise<boolean> {
    const inside = `(() => { const el = ${expr}; let f = document.activeElement; while (f && f.shadowRoot && f.shadowRoot.activeElement) f = f.shadowRoot.activeElement; return !!el && !!f && (el === f || el.contains(f)); })()`;
    for (let i = 0; i < tries; i++) {
      if (!(await this.click(expr))) return false;
      await pause(400, 800);
      if (await this.eval<boolean>(inside).catch(() => false)) return true;
    }
    return false;
  }

  async key(name: keyof typeof KEY, modifiers = 0) {
    const k = KEY[name];
    // Enter carries its text (it is what makes the new line); Ctrl/Cmd+A, the editing command itself.
    const extra =
      name === 'Enter' && !modifiers
        ? { text: '\r', unmodifiedText: '\r' }
        : name === 'a' && modifiers
          ? { commands: ['selectAll'] }
          : name === 'End'
            ? { commands: [modifiers ? 'moveToEndOfDocument' : 'moveToEndOfLine'] }
            : {};
    await this.send('Input.dispatchKeyEvent', { type: 'keyDown', key: k.key, code: k.code, windowsVirtualKeyCode: k.vk, modifiers, ...extra });
    await this.send('Input.dispatchKeyEvent', { type: 'keyUp', key: k.key, code: k.code, windowsVirtualKeyCode: k.vk, modifiers });
  }

  /**
   * Types like a person: one character (a whole emoji counts as one) at a time, 60–140 ms apart,
   * each one a key pressed and let go (an emoji goes in as the emoji picker puts it, without keys).
   * A new line closes the suggestions a platform opens for # and @ first, so Enter doesn't pick one.
   * With `keepAtEnd` (what finds the box), it looks before each character that the cursor is still
   * at the end of the box, and takes it back there (Ctrl+End) if the page moved it: TikTok's editor
   * can put it at the start while it settles, and the rest would be written before what was typed.
   */
  async type(text: string, opts: { closeSuggestions?: () => Promise<void>; closeAtEnd?: boolean; keepAtEnd?: string } = {}) {
    const close = opts.closeSuggestions ?? (() => this.key('Escape'));
    const graphemes = [...new Intl.Segmenter('es', { granularity: 'grapheme' }).segment(text)].map((g) => g.segment);
    for (const g of graphemes) {
      if (opts.keepAtEnd && !(await this.caretAtEnd(opts.keepAtEnd))) {
        await this.key('End', process.platform === 'darwin' ? 4 : 2);
        await pause(150, 350);
      }
      if (g === '\n') {
        if (await this.eval<boolean>('F.suggestions()').catch(() => false)) await close();
        await this.key('Enter');
      } else await this.char(g);
      await pause(60, 140);
    }
    await pause(400, 900);
    if (opts.closeAtEnd !== false && (await this.eval<boolean>('F.suggestions()').catch(() => false))) await close();
  }

  /** One character, as its key gives it: pressed (with Shift for a capital) and let go. */
  private async char(g: string) {
    const cp = g.codePointAt(0)!;
    // An emoji, a flag, anything made of several code points: no key gives it.
    if (g.length !== 1 || /\p{Extended_Pictographic}/u.test(g)) return void (await this.send('Input.insertText', { text: g }));
    const upper = g.toUpperCase();
    const letter = /^[a-z]$/i.test(g);
    const digit = /^[0-9]$/.test(g);
    const code = letter ? `Key${upper}` : digit ? `Digit${g}` : g === ' ' ? 'Space' : '';
    const vk = letter ? upper.charCodeAt(0) : digit || g === ' ' ? cp : 0;
    const modifiers = letter && g === upper ? 8 : 0;
    await this.send('Input.dispatchKeyEvent', { type: 'keyDown', key: g, code, windowsVirtualKeyCode: vk, text: g, unmodifiedText: letter ? g.toLowerCase() : g, modifiers });
    await pause(20, 60);
    await this.send('Input.dispatchKeyEvent', { type: 'keyUp', key: g, code, windowsVirtualKeyCode: vk, modifiers });
  }

  /** Whether the cursor is at the end of what `expr` finds (nothing but empty lines after it). */
  async caretAtEnd(expr: string): Promise<boolean> {
    return this.eval<boolean>(`(() => {
      const el = ${expr};
      if (!el) return true;
      const root = el.getRootNode();
      const sel = (root.getSelection && root.getSelection()) || el.ownerDocument.getSelection();
      if (!sel || !sel.rangeCount) return false;
      const r = sel.getRangeAt(0);
      if (!el.contains(r.endContainer)) return false;
      const rest = el.ownerDocument.createRange();
      rest.selectNodeContents(el);
      rest.setStart(r.endContainer, r.endOffset);
      return rest.toString().replace(/[\u200b\ufeff\s]/g, '') === '';
    })()`).catch(() => true);
  }

  /** Text as it is, at once (no pauses): a space to end a word, for one. */
  async typeText(text: string) {
    await this.send('Input.insertText', { text });
  }

  /** Hands the file to the page's file input, as choosing it would (no system dialog). */
  async setFile(path: string, input = 'F.fileInput()'): Promise<boolean> {
    const r = await this.send('Runtime.evaluate', { expression: `(() => { const F = ${this.find}; return ${input}; })()` });
    if (!r.result?.objectId) return false;
    await this.send('DOM.setFileInputFiles', { files: [path], objectId: r.result.objectId });
    return true;
  }

  /**
   * Chooses a file as a person does: a click on the page's button opens the file chooser, and the
   * file is picked there (Foreman catches the chooser, so no system dialog opens). If the click
   * opens none, it hands the file to `input` as before.
   */
  async chooseFile(path: string, button: string, input = 'F.fileInput()'): Promise<boolean> {
    await this.send('Page.setInterceptFileChooserDialog', { enabled: true });
    try {
      const opened = new Promise<number | null | undefined>((r) => this.chooserWaiters.push(r));
      if (await this.click(button)) {
        const node = await Promise.race([opened, sleep(Math.max(1500, 8000 * Math.min(1, studioTesting.speed * 10))).then(() => undefined)]);
        if (node) {
          await pause(800, 2000);
          await this.send('DOM.setFileInputFiles', { files: [path], backendNodeId: node });
          return true;
        }
      }
    } finally {
      this.chooserWaiters = [];
      await this.send('Page.setInterceptFileChooserDialog', { enabled: false }).catch(() => null);
    }
    return this.setFile(path, input);
  }

  async url(): Promise<string> {
    return this.eval<string>('location.href');
  }

  /** The platform's session in this profile: the first of its cookies (`names`) set for `url`. */
  async session_(url: string, names: string[]): Promise<{ expires: string | null } | null> {
    const { cookies } = await this.send('Network.getCookies', { urls: [url] });
    const c = (cookies as { name: string; value: string; expires: number }[]).find((x) => names.includes(x.name) && x.value);
    if (!c) return null;
    return { expires: c.expires > 0 ? new Date(c.expires * 1000).toISOString() : null };
  }

  /** The whole page, not only what fits in the window (up to 8.000 px tall): what it stopped at may be below. */
  async screenshot(file: string): Promise<string | null> {
    try {
      const m = await this.send('Page.getLayoutMetrics').catch(() => null);
      const size = m?.cssContentSize ?? m?.contentSize;
      const clip = size ? { x: 0, y: 0, width: Math.ceil(size.width), height: Math.min(8000, Math.ceil(size.height)), scale: 1 } : undefined;
      const { data } = await this.send('Page.captureScreenshot', { format: 'png', ...(clip ? { clip, captureBeyondViewport: true } : {}) });
      writeFileSync(file, Buffer.from(data, 'base64'));
      return file;
    } catch {
      return null;
    }
  }

  async close() {
    if (this.closed) return;
    this.closing = true;
    try {
      await this.send('Browser.close', {}, false);
    } catch {}
    await sleep(500);
    if (!this.closed) this.chrome?.kill('SIGTERM');
    this.closed = true;
  }
}
