import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

/**
 * Foreman's browser (specs/qa.md): a headless Chrome an agent with `browser: true` drives with the
 * browse tool, to try the product as a person would and leave screenshots as evidence. It talks
 * to Chrome over the DevTools protocol with Node's own WebSocket: no Playwright, no download.
 * Each call is a fresh Chrome with an empty profile, closed at the end: nothing carries over.
 */

export type BrowseStep = {
  action: 'click' | 'fill' | 'press' | 'wait' | 'wait_for' | 'goto' | 'scroll' | 'select';
  /** CSS selector, or «text=…» for the element whose visible text contains it. */
  target?: string;
  /** What to type (fill), the option (select), the key (press), ms (wait), the URL (goto). */
  value?: string;
};

export type BrowseInput = { url: string; steps?: BrowseStep[]; width?: number; height?: number; fullPage?: boolean };

export type BrowseResult = {
  url: string;
  title: string;
  /** The visible text at the end, cut to BROWSE_LIMITS.text. */
  text: string;
  /** Buttons, links and fields on the page at the end, to aim the next steps. */
  controls: string[];
  /** What happened step by step. */
  log: string[];
  /** console.error and uncaught exceptions. */
  errors: string[];
  /** Requests that failed or came back 4xx/5xx. */
  failed: string[];
  screenshot: Buffer | null;
};

export const BROWSE_LIMITS = { steps: 30, text: 6000, controls: 60, totalMs: 120_000, stepMs: 15_000, loadMs: 30_000 };
export const BROWSE_ACTIONS = ['click', 'fill', 'press', 'wait', 'wait_for', 'goto', 'scroll', 'select'] as const;

/** The Chrome to use: FOREMAN_CHROME, or the first one found. Null without any. */
export function findChrome(): string | null {
  const env = process.env.FOREMAN_CHROME;
  if (env) return existsSync(env) ? env : null;
  const candidates = [
    '/usr/bin/google-chrome',
    '/usr/bin/google-chrome-stable',
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser',
    '/snap/bin/chromium',
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/Applications/Chromium.app/Contents/MacOS/Chromium',
  ];
  return candidates.find((c) => existsSync(c)) ?? null;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Minimal DevTools client over one page's WebSocket. */
class Cdp {
  private ws: WebSocket;
  private seq = 0;
  private pending = new Map<number, { ok: (v: any) => void; ko: (e: Error) => void }>();
  private listeners: ((method: string, params: any) => void)[] = [];

  private constructor(ws: WebSocket) {
    this.ws = ws;
    ws.addEventListener('message', (ev) => {
      const msg = JSON.parse(String(ev.data));
      if (msg.id && this.pending.has(msg.id)) {
        const p = this.pending.get(msg.id)!;
        this.pending.delete(msg.id);
        if (msg.error) p.ko(new Error(msg.error.message));
        else p.ok(msg.result);
      } else if (msg.method) for (const l of this.listeners) l(msg.method, msg.params);
    });
    ws.addEventListener('close', () => {
      for (const p of this.pending.values()) p.ko(new Error('Chrome se ha cerrado'));
      this.pending.clear();
    });
  }

  static open(url: string): Promise<Cdp> {
    return new Promise((ok, ko) => {
      const ws = new WebSocket(url);
      ws.addEventListener('open', () => ok(new Cdp(ws)), { once: true });
      ws.addEventListener('error', () => ko(new Error('no he podido conectar con Chrome')), { once: true });
    });
  }

  send(method: string, params: Record<string, unknown> = {}, timeoutMs = BROWSE_LIMITS.stepMs): Promise<any> {
    const id = ++this.seq;
    this.ws.send(JSON.stringify({ id, method, params }));
    return new Promise((ok, ko) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        ko(new Error(`${method}: Chrome no ha respondido`));
      }, timeoutMs);
      this.pending.set(id, { ok: (v) => (clearTimeout(timer), ok(v)), ko: (e) => (clearTimeout(timer), ko(e)) });
    });
  }

  on(fn: (method: string, params: any) => void) {
    this.listeners.push(fn);
  }

  close() {
    try {
      this.ws.close();
    } catch {}
  }
}

/** Starts a headless Chrome and returns its page's DevTools URL. */
async function launch(chrome: string, width: number, height: number): Promise<{ child: ChildProcess; profile: string; pageWs: string }> {
  const profile = mkdtempSync(join(tmpdir(), 'foreman-browser-'));
  const child = spawn(
    chrome,
    [
      '--headless=new',
      '--disable-gpu',
      '--no-first-run',
      '--no-default-browser-check',
      '--disable-extensions',
      '--disable-background-networking',
      '--disable-sync',
      '--mute-audio',
      '--hide-scrollbars',
      `--window-size=${width},${height}`,
      '--remote-debugging-port=0',
      `--user-data-dir=${profile}`,
      'about:blank',
    ],
    { stdio: 'ignore', detached: true },
  );
  const portFile = join(profile, 'DevToolsActivePort');
  const until = Date.now() + 20_000;
  while (!existsSync(portFile) || !readFileSync(portFile, 'utf8').includes('\n')) {
    if (child.exitCode !== null) throw new Error(`Chrome no ha arrancado (salió con ${child.exitCode})`);
    if (Date.now() > until) throw new Error('Chrome no ha arrancado en 20 s');
    await sleep(100);
  }
  const port = readFileSync(portFile, 'utf8').split('\n')[0].trim();
  for (let i = 0; i < 50; i++) {
    try {
      const targets = (await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()) as { type: string; webSocketDebuggerUrl: string }[];
      const page = targets.find((t) => t.type === 'page');
      if (page) return { child, profile, pageWs: page.webSocketDebuggerUrl };
    } catch {}
    await sleep(100);
  }
  throw new Error('Chrome no ha abierto ninguna página');
}

/** Ends Chrome and everything it started, then removes its profile. */
async function stop(child: ChildProcess, profile: string) {
  const gone = child.exitCode !== null ? Promise.resolve() : new Promise<void>((r) => child.once('exit', () => r()));
  try {
    if (child.pid) process.kill(-child.pid, 'SIGKILL');
  } catch {
    child.kill('SIGKILL');
  }
  await Promise.race([gone, sleep(3000)]);
  for (let i = 0; i < 5; i++) {
    try {
      rmSync(profile, { recursive: true, force: true });
      return;
    } catch {
      await sleep(200);
    }
  }
}

/** Finds the element a step aims at, in the page. Returns an expression that evaluates to it or null. */
function finder(target: string): string {
  const t = JSON.stringify(target.startsWith('text=') ? target.slice(5).trim().toLowerCase() : target);
  if (!target.startsWith('text=')) return `document.querySelector(${t})`;
  // The smallest visible element whose text has it, preferring things you can click or type in.
  return `(() => {
    const want = ${t};
    const visible = (e) => { const r = e.getBoundingClientRect(); return r.width > 0 && r.height > 0; };
    const label = (e) => ((e.innerText || e.value || e.getAttribute('aria-label') || e.getAttribute('placeholder') || e.title || '') + '').trim().toLowerCase();
    const pool = [...document.querySelectorAll('button, a, [role=button], [role=link], [role=tab], [role=menuitem], input, textarea, select, label, summary, [onclick]')];
    const hit = pool.find((e) => visible(e) && label(e) === want) || pool.find((e) => visible(e) && label(e).includes(want));
    if (hit) return hit;
    let best = null;
    for (const e of document.querySelectorAll('body *')) {
      if (!visible(e) || !label(e).includes(want)) continue;
      if (!best || best.contains(e)) best = e;
    }
    return best;
  })()`;
}

/** Runs a function in the page with the target element. */
async function onElement(cdp: Cdp, target: string, body: string, arg = ''): Promise<string> {
  const expr = `(async () => { const el = ${finder(target)}; if (!el) return '__missing__'; el.scrollIntoView({ block: 'center' }); const value = ${JSON.stringify(arg)}; ${body} })()`;
  const r = await cdp.send('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true });
  if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description?.split('\n')[0] ?? 'error en la página');
  const v = String(r.result?.value ?? '');
  if (v === '__missing__') throw new Error(`no encuentro «${target}» en la página`);
  return v;
}

const KEYS: Record<string, { code: string; key: string; keyCode: number; text?: string }> = {
  enter: { code: 'Enter', key: 'Enter', keyCode: 13, text: '\r' },
  tab: { code: 'Tab', key: 'Tab', keyCode: 9 },
  escape: { code: 'Escape', key: 'Escape', keyCode: 27 },
  backspace: { code: 'Backspace', key: 'Backspace', keyCode: 8 },
  arrowdown: { code: 'ArrowDown', key: 'ArrowDown', keyCode: 40 },
  arrowup: { code: 'ArrowUp', key: 'ArrowUp', keyCode: 38 },
};

/** Opens a page, runs the steps and reports what is there at the end. Never leaves Chrome running. */
export async function browse(input: BrowseInput, chrome: string): Promise<BrowseResult> {
  const width = Math.min(2560, Math.max(320, Math.round(input.width ?? 1280)));
  const height = Math.min(2560, Math.max(320, Math.round(input.height ?? 800)));
  const steps = input.steps ?? [];
  if (steps.length > BROWSE_LIMITS.steps) throw new Error(`como mucho ${BROWSE_LIMITS.steps} pasos por llamada`);
  if (!/^(https?:|file:)/.test(input.url)) throw new Error('la dirección tiene que empezar por http://, https:// o file://');
  const started = Date.now();
  const { child, profile, pageWs } = await launch(chrome, width, height);
  const log: string[] = [];
  const errors: string[] = [];
  const failed: string[] = [];
  let cdp: Cdp | null = null;
  try {
    cdp = await Cdp.open(pageWs);
    let loads = 0;
    const requests = new Map<string, string>();
    cdp.on((method, p) => {
      if (method === 'Page.loadEventFired') loads++;
      else if (method === 'Runtime.consoleAPICalled' && p.type === 'error')
        errors.push(`console.error: ${p.args.map((a: any) => a.value ?? a.description ?? '').join(' ')}`.slice(0, 500));
      else if (method === 'Runtime.exceptionThrown') errors.push(`excepción: ${p.exceptionDetails?.exception?.description?.split('\n')[0] ?? p.exceptionDetails?.text}`.slice(0, 500));
      else if (method === 'Network.requestWillBeSent') requests.set(p.requestId, p.request.url);
      else if (method === 'Network.responseReceived' && p.response.status >= 400) failed.push(`${p.response.status} ${p.response.url}`.slice(0, 300));
      else if (method === 'Network.loadingFailed' && !p.canceled) failed.push(`${p.errorText} ${requests.get(p.requestId) ?? ''}`.slice(0, 300));
    });
    await Promise.all(['Page.enable', 'Runtime.enable', 'Network.enable'].map((m) => cdp!.send(m)));
    await cdp.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: width < 600 });
    const left = () => BROWSE_LIMITS.totalMs - (Date.now() - started);
    const settle = async (before: number, ms = 600) => {
      await sleep(ms);
      // A click that navigates: wait for the new page to load.
      const until = Date.now() + Math.min(BROWSE_LIMITS.loadMs, left());
      const navigating = await cdp!.send('Runtime.evaluate', { expression: 'document.readyState', returnByValue: true }).then((r) => r.result?.value !== 'complete').catch(() => true);
      while (navigating && loads === before && Date.now() < until) await sleep(100);
    };
    const go = async (url: string) => {
      const before = loads;
      const r = await cdp!.send('Page.navigate', { url }, BROWSE_LIMITS.loadMs);
      if (r.errorText) throw new Error(`no se ha podido abrir ${url}: ${r.errorText}`);
      const until = Date.now() + Math.min(BROWSE_LIMITS.loadMs, left());
      while (loads === before && Date.now() < until) await sleep(100);
      await sleep(500);
      log.push(`Abierta ${url}`);
    };
    await go(input.url);
    for (const [i, s] of steps.entries()) {
      if (left() <= 0) throw new Error(`se ha acabado el tiempo (${BROWSE_LIMITS.totalMs / 1000} s) en el paso ${i + 1}`);
      const n = `${i + 1}.`;
      const before = loads;
      const need = (k: 'target' | 'value') => {
        if (!s[k]) throw new Error(`paso ${i + 1} (${s.action}): falta «${k}»`);
        return s[k]!;
      };
      try {
        switch (s.action) {
          case 'goto':
            await go(need('value'));
            break;
          case 'click':
            await onElement(cdp, need('target'), 'el.click(); return "ok";');
            await settle(before);
            log.push(`${n} clic en «${s.target}»`);
            break;
          case 'fill':
            await onElement(
              cdp,
              need('target'),
              `el.focus();
               const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
               const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
               if (el.isContentEditable) el.textContent = value; else if (setter) setter.call(el, value); else el.value = value;
               el.dispatchEvent(new Event('input', { bubbles: true }));
               el.dispatchEvent(new Event('change', { bubbles: true }));
               return 'ok';`,
              s.value ?? '',
            );
            log.push(`${n} escrito en «${s.target}»`);
            break;
          case 'select':
            await onElement(
              cdp,
              need('target'),
              `const o = [...el.options].find((o) => o.value === value || o.text.trim() === value);
               if (!o) throw new Error('no hay la opción ' + value);
               el.value = o.value; el.dispatchEvent(new Event('change', { bubbles: true })); return 'ok';`,
              need('value'),
            );
            log.push(`${n} elegido «${s.value}» en «${s.target}»`);
            break;
          case 'press': {
            const k = KEYS[need('value').toLowerCase()];
            if (!k) throw new Error(`tecla desconocida «${s.value}» (${Object.keys(KEYS).join(', ')})`);
            const base = { code: k.code, key: k.key, windowsVirtualKeyCode: k.keyCode, nativeVirtualKeyCode: k.keyCode };
            await cdp.send('Input.dispatchKeyEvent', { type: 'keyDown', ...base, ...(k.text ? { text: k.text } : {}) });
            await cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', ...base });
            await settle(before);
            log.push(`${n} tecla ${k.key}`);
            break;
          }
          case 'wait': {
            const ms = Math.min(10_000, Math.max(0, Number(s.value ?? 1000)));
            await sleep(ms);
            log.push(`${n} esperado ${ms} ms`);
            break;
          }
          case 'wait_for': {
            const target = need('target');
            const until = Date.now() + Math.min(BROWSE_LIMITS.stepMs, left());
            let found = false;
            while (!found && Date.now() < until) {
              const r = await cdp.send('Runtime.evaluate', { expression: `!!(${finder(target)})`, returnByValue: true });
              found = !!r.result?.value;
              if (!found) await sleep(250);
            }
            if (!found) throw new Error(`«${target}» no ha aparecido en ${BROWSE_LIMITS.stepMs / 1000} s`);
            log.push(`${n} ha aparecido «${target}»`);
            break;
          }
          case 'scroll':
            if (s.target) await onElement(cdp, s.target, 'return "ok";');
            else await cdp.send('Runtime.evaluate', { expression: 'window.scrollBy(0, window.innerHeight * 0.9)' });
            await sleep(300);
            log.push(`${n} scroll${s.target ? ` hasta «${s.target}»` : ''}`);
            break;
          default:
            throw new Error(`acción desconocida «${(s as BrowseStep).action}» (${BROWSE_ACTIONS.join(', ')})`);
        }
      } catch (e) {
        log.push(`${n} ✗ ${(e as Error).message}`);
        log.push(`(paro aquí: los pasos que quedaban no se han hecho)`);
        break;
      }
    }
    const page = await cdp.send('Runtime.evaluate', {
      returnByValue: true,
      expression: `(() => {
        const visible = (e) => { const r = e.getBoundingClientRect(); return r.width > 0 && r.height > 0; };
        const controls = [...document.querySelectorAll('button, a[href], input, textarea, select, [role=button]')].filter(visible).slice(0, ${BROWSE_LIMITS.controls}).map((e) => {
          const tag = e.tagName.toLowerCase();
          const name = ((e.innerText || e.value || e.getAttribute('aria-label') || e.getAttribute('placeholder') || e.name || '') + '').trim().replace(/\\s+/g, ' ').slice(0, 60);
          const kind = tag === 'input' ? 'campo ' + (e.type || 'text') : tag === 'a' ? 'enlace' : tag === 'select' ? 'desplegable' : tag === 'textarea' ? 'texto' : 'botón';
          return kind + (name ? ' «' + name + '»' : '') + (e.id ? ' #' + e.id : '');
        });
        return { url: location.href, title: document.title, text: document.body ? document.body.innerText : '', controls };
      })()`,
    });
    const v = page.result?.value ?? { url: input.url, title: '', text: '', controls: [] };
    const shot = await cdp.send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: !!input.fullPage }, 30_000).catch(() => null);
    const text = String(v.text).replace(/\n{3,}/g, '\n\n').trim();
    return {
      url: v.url,
      title: v.title,
      text: text.length > BROWSE_LIMITS.text ? `${text.slice(0, BROWSE_LIMITS.text)}\n…(cortado)` : text,
      controls: v.controls,
      log,
      errors: [...new Set(errors)].slice(0, 30),
      failed: [...new Set(failed)].slice(0, 30),
      screenshot: shot?.data ? Buffer.from(shot.data, 'base64') : null,
    };
  } finally {
    cdp?.close();
    await stop(child, profile);
  }
}

/** The result in words for the agent. */
export function browseText(r: BrowseResult, screenshotPath: string | null): string {
  return [
    `Página: ${r.title || '(sin título)'} · ${r.url}`,
    r.log.length ? `Pasos:\n${r.log.map((l) => `- ${l}`).join('\n')}` : '',
    r.errors.length ? `Errores en la página:\n${r.errors.map((l) => `- ${l}`).join('\n')}` : 'Errores en la página: ninguno.',
    r.failed.length ? `Peticiones que han fallado:\n${r.failed.map((l) => `- ${l}`).join('\n')}` : '',
    screenshotPath ? `Captura guardada en el ticket (la persona la ve). Para mirarla tú, ábrela con Read: ${screenshotPath}` : '',
    r.controls.length ? `Controles visibles:\n${r.controls.map((l) => `- ${l}`).join('\n')}` : '',
    `Texto visible:\n${r.text || '(vacío)'}`,
  ]
    .filter(Boolean)
    .join('\n\n');
}
