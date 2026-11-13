import { execFile } from 'node:child_process';
import { lookup, reverse } from 'node:dns/promises';
import { existsSync, readFileSync } from 'node:fs';
import { request as httpRequest } from 'node:http';
import { request as httpsRequest } from 'node:https';
import { connect, isIPv4 } from 'node:net';
import { hostname, networkInterfaces } from 'node:os';
import { BusError, type Bus } from './bus.ts';

/**
 * Red local: reading the home or office network from this machine, for the advisors and agents the
 * person allows (an advisor helping to set up a Raspberry Pi has to see whether it answers). A fixed
 * set of reads, enforced here: ping, finding the devices of a network, whether ports are open, what
 * a name resolves to, and a web page's status and title. Never internet (that is web_fetch), never
 * this machine itself or the cloud's metadata address, never sending anything. What comes back is
 * up/down, times, ports and names: nothing to leak, so it doesn't take the web from an advisor.
 */

export const LAN_LIMITS = { hostsPerScan: 1024, ports: 20, concurrency: 48, connectMs: 700, extra: 10 };
/** The ports a scan tries: SSH, web, file sharing, screen sharing, and the usual home-automation ones. */
export const SCAN_PORTS = [22, 80, 443, 445, 5900, 8080, 1883, 8123, 3000, 9000];
const PORT_NAMES: Record<number, string> = { 22: 'SSH', 80: 'web', 443: 'web segura', 445: 'carpetas compartidas', 5900: 'VNC', 8080: 'web', 1883: 'MQTT', 8123: 'Home Assistant', 3000: 'web', 9000: 'web' };
/** The first half of a Raspberry Pi's network card address (its maker's prefixes). */
const RASPBERRY = ['b8:27:eb', 'dc:a6:32', 'e4:5f:01', '28:cd:c1', 'd8:3a:dd', '2c:cf:67'];
const METADATA = '169.254.169.254';

/** For the tests: this machine's own loopback counts as a local network. */
export const lanTesting = { loopback: false };

export type LanNet = { cidr: string; base: number; bits: number; from: string };

const toInt = (ip: string) => ip.split('.').reduce((n, p) => n * 256 + Number(p), 0) >>> 0;
const toIp = (n: number) => [24, 16, 8, 0].map((s) => (n >>> s) & 255).join('.');
const maskOf = (bits: number) => (bits === 0 ? 0 : (0xffffffff << (32 - bits)) >>> 0);
const inNet = (ip: number, n: { base: number; bits: number }) => ((ip & maskOf(n.bits)) >>> 0) === n.base;

/** Private ranges (and link-local): the only ones a local network can be. */
const PRIVATE = [
  { base: toInt('10.0.0.0'), bits: 8 },
  { base: toInt('172.16.0.0'), bits: 12 },
  { base: toInt('192.168.0.0'), bits: 16 },
  { base: toInt('169.254.0.0'), bits: 16 },
  { base: toInt('100.64.0.0'), bits: 10 },
];
const isPrivate = (ip: number) => PRIVATE.some((p) => inNet(ip, p));

/** «192.168.1.0/24» → its base and bits, if it is a private network; else null. */
export function parseCidr(text: string): { base: number; bits: number } | null {
  const m = String(text).trim().match(/^(\d{1,3}(?:\.\d{1,3}){3})(?:\/(\d{1,2}))?$/);
  if (!m || !isIPv4(m[1])) return null;
  const bits = m[2] === undefined ? 32 : Number(m[2]);
  if (bits < 16 || bits > 32) return null;
  const base = (toInt(m[1]) & maskOf(bits)) >>> 0;
  return isPrivate(base) ? { base, bits } : null;
}

/** The extra networks the person added (settings), checked. */
export function lanExtra(bus: Bus): string[] {
  try {
    const raw = JSON.parse(bus.setting('lanExtra') ?? '[]');
    return Array.isArray(raw) ? raw.filter((c) => typeof c === 'string' && parseCidr(c)) : [];
  } catch {
    return [];
  }
}

export function setLanExtra(bus: Bus, list: unknown): string[] {
  const items = (Array.isArray(list) ? list : String(list ?? '').split(/[\s,]+/)).map((x) => String(x).trim()).filter(Boolean);
  const bad = items.filter((c) => !parseCidr(c));
  if (bad.length) throw new BusError(`no son redes privadas (como 192.168.1.0/24 o 10.0.0.5): ${bad.join(', ')}`);
  if (items.length > LAN_LIMITS.extra) throw new BusError(`como mucho ${LAN_LIMITS.extra} redes`);
  bus.setSetting('lanExtra', JSON.stringify(items));
  return items;
}

/**
 * The networks this machine is on (its private IPv4 interfaces), plus the extra ones. A big network
 * is cut to the /22 around this machine's address: a scan is of what's near, not a whole /16.
 */
export function lanNetworks(extra: string[] = []): LanNet[] {
  const out: LanNet[] = [];
  for (const [name, addrs] of Object.entries(networkInterfaces())) {
    for (const a of addrs ?? []) {
      if (a.family !== 'IPv4' || a.internal || !a.cidr) continue;
      const ip = toInt(a.address);
      if (!isPrivate(ip)) continue;
      const bits = Math.max(Number(a.cidr.split('/')[1]), 22);
      const base = (ip & maskOf(bits)) >>> 0;
      if (!out.some((n) => n.base === base && n.bits === bits)) out.push({ cidr: `${toIp(base)}/${bits}`, base, bits, from: `${name} (${a.address})` });
    }
  }
  for (const c of extra) {
    const n = parseCidr(c);
    if (n && !out.some((x) => x.base === n.base && x.bits === n.bits)) out.push({ cidr: `${toIp(n.base)}/${n.bits}`, ...n, from: 'añadida a mano' });
  }
  if (lanTesting.loopback) out.push({ cidr: '127.0.0.0/24', base: toInt('127.0.0.0'), bits: 24, from: 'pruebas' });
  return out;
}

/** This machine's own addresses: never a target (it's where Foreman runs). */
function ownAddresses(): Set<string> {
  const own = new Set<string>();
  for (const addrs of Object.values(networkInterfaces())) for (const a of addrs ?? []) if (a.family === 'IPv4') own.add(a.address);
  return own;
}

/** A host or IP to an IPv4 address of an allowed network, or why not. */
export async function lanTarget(host: string, nets: LanNet[]): Promise<string> {
  const h = String(host ?? '').trim().replace(/^\[|\]$/g, '');
  if (!h) throw new BusError('¿a qué IP o nombre?');
  let ip = h;
  if (!isIPv4(h)) {
    if (!/^[a-z0-9.-]+$/i.test(h)) throw new BusError(`«${h}» no es una IP ni un nombre`);
    try {
      ip = (await withTimeout(lookup(h, { family: 4 }), 4000)).address;
    } catch {
      throw new BusError(`no encuentro «${h}» en la red (no resuelve). Si es un aparato nuevo, prueba con lan_scan para ver qué hay.`);
    }
  }
  const n = toInt(ip);
  if (ip === METADATA) throw new BusError('esa dirección no es de tu red');
  if (ownAddresses().has(ip) && !lanTesting.loopback) throw new BusError(`${ip} es este mismo ordenador: aquí solo se mira el resto de la red`);
  if (!nets.some((x) => inNet(n, x))) {
    throw new BusError(
      `${h}${ip !== h ? ` (${ip})` : ''} no está en tu red local (${nets.map((x) => x.cidr).join(', ') || 'no veo ninguna'}). ` +
        'Si es de otra red privada tuya, la persona la puede añadir en la configuración del consejero (Red local).',
    );
  }
  return ip;
}

type PortState = 'abierto' | 'cerrado' | 'sin respuesta' | 'inalcanzable';

/** Whether a port takes a connection. «cerrado» still means the device is there. */
export function probe(ip: string, port: number, ms = LAN_LIMITS.connectMs): Promise<PortState> {
  return new Promise((done) => {
    const s = connect({ host: ip, port });
    const end = (r: PortState) => (s.destroy(), done(r));
    s.setTimeout(ms, () => end('sin respuesta'));
    s.once('connect', () => end('abierto'));
    s.once('error', (e: NodeJS.ErrnoException) => end(e.code === 'ECONNREFUSED' ? 'cerrado' : e.code === 'EHOSTUNREACH' || e.code === 'ENETUNREACH' ? 'inalcanzable' : 'sin respuesta'));
  });
}

/** The system's ping (it needs no special permission on most systems); null if there isn't one. */
function systemPing(ip: string): Promise<{ sent: number; got: number; avg: number | null } | null> {
  return new Promise((done) => {
    execFile('ping', ['-c', '3', '-i', '0.3', '-W', '1', ip], { timeout: 8000 }, (err, stdout) => {
      const out = String(stdout ?? '');
      const m = out.match(/(\d+) packets transmitted, (\d+) (?:packets )?received/);
      if (!m) return done(err && (err as NodeJS.ErrnoException).code === 'ENOENT' ? null : { sent: 3, got: 0, avg: null });
      const avg = out.match(/= [\d.]+\/([\d.]+)\//);
      done({ sent: Number(m[1]), got: Number(m[2]), avg: avg ? Number(avg[1]) : null });
    });
  });
}

/** The card address of a device this machine has talked to (the ARP table), lower case. */
function macOf(ip: string): string | null {
  try {
    for (const line of readFileSync('/proc/net/arp', 'utf8').split('\n').slice(1)) {
      const [addr, , flags, mac] = line.trim().split(/\s+/);
      if (addr === ip && flags !== '0x0' && mac && mac !== '00:00:00:00:00:00') return mac.toLowerCase();
    }
  } catch {}
  return null;
}

const kindOf = (mac: string | null) => (mac && RASPBERRY.includes(mac.slice(0, 8)) ? 'Raspberry Pi' : null);

/** Its name, if it says one: reverse DNS, or mDNS (avahi) for «raspberrypi.local» and the like. */
async function nameOf(ip: string): Promise<string | null> {
  const dns = await withTimeout(reverse(ip), 1500).catch(() => [] as string[]);
  if (dns[0]) return dns[0];
  return new Promise((done) => {
    execFile('avahi-resolve-address', [ip], { timeout: 2500 }, (err, stdout) => done(err ? null : String(stdout).trim().split(/\s+/)[1] ?? null));
  });
}

/** What a device is: its name, its maker (if a Raspberry Pi), its open ports. */
function deviceLine(ip: string, name: string | null, mac: string | null, open: number[]): string {
  const kind = kindOf(mac);
  const ports = open.length ? `puertos abiertos: ${open.map((p) => `${p} (${PORT_NAMES[p] ?? '?'})`).join(', ')}` : 'ningún puerto de los habituales abierto';
  return `- ${ip}${name ? ` · ${name}` : ''}${kind ? ` · **${kind}**` : ''}${mac ? ` · ${mac}` : ''} — ${ports}`;
}

export async function lanPing(ip: string): Promise<string> {
  const p = await systemPing(ip);
  if (p && p.got > 0) return `${ip} responde al ping: ${p.got} de ${p.sent}${p.avg !== null ? `, ${p.avg.toFixed(1)} ms de media` : ''}.`;
  // Many devices don't answer ping; a refused connection also says it's there.
  const states = await Promise.all([22, 80, 443].map((port) => probe(ip, port)));
  const there = states.some((s) => s === 'abierto' || s === 'cerrado') || !!macOf(ip);
  const how = p ? `No responde al ping (0 de ${p.sent})` : 'En esta máquina no hay ping';
  return there
    ? `${how}, pero está en la red: ${[22, 80, 443].map((port, i) => `${port} ${states[i]}`).join(', ')}.`
    : `${how}, y tampoco contesta en los puertos 22, 80 ni 443: o está apagado, o no está en esa IP, o no responde a nada.`;
}

export async function lanPorts(ip: string, ports: number[]): Promise<string> {
  const list = [...new Set(ports.map(Number).filter((p) => Number.isInteger(p) && p > 0 && p < 65536))].slice(0, LAN_LIMITS.ports);
  if (!list.length) throw new BusError('¿qué puertos? (números, como 22 o 80)');
  const states = await Promise.all(list.map((p) => probe(ip, p, 1500)));
  return `${ip}:\n${list.map((p, i) => `- ${p}${PORT_NAMES[p] ? ` (${PORT_NAMES[p]})` : ''}: ${states[i]}`).join('\n')}`;
}

export async function lanResolve(name: string, nets: LanNet[]): Promise<string> {
  const h = String(name ?? '').trim();
  if (!/^[a-z0-9.-]+$/i.test(h) || isIPv4(h)) throw new BusError('un nombre, como raspberrypi.local');
  let all: { address: string }[] = [];
  try {
    all = await withTimeout(lookup(h, { family: 4, all: true }), 4000);
  } catch {
    return `«${h}» no resuelve desde aquí. Si es un nombre .local, el aparato aún no lo anuncia (o esta máquina no tiene mDNS); prueba con lan_scan.`;
  }
  const local = all.filter((a) => nets.some((x) => inNet(toInt(a.address), x)));
  if (!local.length) return `«${h}» resuelve, pero fuera de tu red local: aquí solo se mira la red local.`;
  return `«${h}» es ${local.map((a) => a.address).join(', ')}.`;
}

/** Every device of a local network that answers, with its name, maker and usual ports. */
export async function lanScan(net: LanNet): Promise<string> {
  const size = 2 ** (32 - net.bits);
  if (size > LAN_LIMITS.hostsPerScan) throw new BusError(`${net.cidr} es demasiado grande para buscar entera (como mucho ${LAN_LIMITS.hostsPerScan} direcciones)`);
  const own = ownAddresses();
  const hosts: string[] = [];
  for (let i = size > 2 ? 1 : 0; i < (size > 2 ? size - 1 : size); i++) {
    const ip = toIp(net.base + i);
    if (ip !== METADATA && !(own.has(ip) && !lanTesting.loopback)) hosts.push(ip);
  }
  const found: { ip: string; open: number[] }[] = [];
  let next = 0;
  const worker = async () => {
    while (next < hosts.length) {
      const ip = hosts[next++];
      const states = await Promise.all(SCAN_PORTS.map((p) => probe(ip, p)));
      const open = SCAN_PORTS.filter((_, i) => states[i] === 'abierto');
      // Refused, or known to the card table after trying: it's there even with nothing open.
      if (open.length || states.includes('cerrado') || macOf(ip)) found.push({ ip, open });
    }
  };
  const started = Date.now();
  await Promise.all(Array.from({ length: Math.min(LAN_LIMITS.concurrency, hosts.length) }, worker));
  found.sort((a, b) => toInt(a.ip) - toInt(b.ip));
  const lines = await Promise.all(found.map(async (d) => deviceLine(d.ip, await nameOf(d.ip), macOf(d.ip), d.open)));
  const secs = ((Date.now() - started) / 1000).toFixed(0);
  if (!lines.length) return `En ${net.cidr} no responde nada en ${secs} s (aparte de este ordenador, ${hostname()}).`;
  const pis = lines.filter((l) => l.includes('Raspberry Pi')).length;
  return `En ${net.cidr} responden ${lines.length} aparatos (${secs} s; este ordenador, ${hostname()}, no sale)${pis ? `, ${pis === 1 ? 'uno es una Raspberry Pi' : `${pis} son Raspberry Pi`} (por el fabricante de su tarjeta de red)` : ''}:\n${lines.join('\n')}`;
}

/**
 * A device's web page: its status, its server and its title. Not its content, and always its front
 * page (/): a path or a query could do something on a cheap device (a GET that reboots it), and a
 * page with hidden instructions could ask an advisor for exactly that.
 */
export function lanHttp(url: string, nets: LanNet[]): Promise<string> {
  let u: URL;
  try {
    u = new URL(String(url));
  } catch {
    return Promise.reject(new BusError('esa dirección no se entiende (http://192.168.1.50/, por ejemplo)'));
  }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return Promise.reject(new BusError('solo http o https'));
  return lanTarget(u.hostname, nets).then(
    (ip) =>
      new Promise<string>((done, fail) => {
        const req = (u.protocol === 'https:' ? httpsRequest : httpRequest)(
          {
            host: ip,
            servername: isIPv4(u.hostname) ? undefined : u.hostname,
            port: u.port || (u.protocol === 'https:' ? 443 : 80),
            path: '/',
            method: 'GET',
            headers: { host: u.host, 'user-agent': 'Foreman (red local)' },
            // Devices at home have their own certificates: we only read the status.
            rejectUnauthorized: false,
            timeout: 5000,
          },
          (res) => {
            let body = '';
            res.setEncoding('utf8');
            res.on('data', (d) => {
              body += d;
              if (body.length > 65_536) res.destroy();
            });
            const finish = () => {
              const title = body.match(/<title[^>]*>([^<]{0,200})/i)?.[1]?.replace(/\s+/g, ' ').trim();
              const parts = [
                `${u.origin}/ contesta ${res.statusCode}${res.statusMessage ? ` ${res.statusMessage}` : ''}`,
                title ? `título «${title}»` : null,
                res.headers.server ? `servidor ${res.headers.server}` : null,
                // Where it sends you, without its path or query (they could carry anything).
                res.headers.location ? `redirige a ${(() => { try { return new URL(res.headers.location, u.origin).origin; } catch { return 'otra dirección'; } })()}` : null,
              ].filter(Boolean);
              done(`${parts.join(' · ')}.`);
            };
            res.on('end', finish);
            res.on('close', finish);
          },
        );
        req.on('timeout', () => req.destroy(new Error('no contesta en 5 s')));
        req.on('error', (e) => fail(new BusError(`${u.origin}/: ${(e as Error).message}`)));
        req.end();
      }),
  );
}

function withTimeout<T>(p: Promise<T>, ms: number): Promise<T> {
  return Promise.race([p, new Promise<T>((_, no) => setTimeout(() => no(new Error('tiempo')), ms).unref())]);
}

/** What an advisor or agent with the local network reads in its prompt. */
export function lanNote(tool: (name: string) => string): string {
  return `
## Red local

Puedes mirar la red local de este ordenador (la de la casa u oficina de la persona), solo para leer: ${tool('lan_networks')} (qué redes ves), ${tool('lan_scan')} (qué aparatos responden en una red, con su nombre, si es una Raspberry Pi y qué puertos tienen abiertos), ${tool('lan_ping')}, ${tool('lan_ports')}, ${tool('lan_resolve')} (un nombre como raspberrypi.local) y ${tool('lan_http')} (el estado y el título de la página de un aparato). No llega a internet ni a este mismo ordenador, y no envía nada: para entrar en un aparato, la persona lo añade como máquina con su operador. Úsalo para comprobar, no para recorrer la red sin motivo.
`;
}

const has = (v: unknown) => v !== undefined && v !== null && String(v).trim() !== '';

/** The tools, for an advisor or agent with the local network. */
export function lanTools(bus: Bus) {
  const nets = () => lanNetworks(lanExtra(bus));
  const noCall = () => {
    throw new BusError('esta herramienta espera a la red: llámala de forma normal');
  };
  const host = { type: 'string', description: 'La IP (192.168.1.50) o el nombre (raspberrypi.local).' };
  return [
    {
      name: 'lan_networks',
      description: 'Las redes locales que ves desde este ordenador: las suyas y las que la persona ha añadido.',
      inputSchema: { type: 'object', properties: {} },
      call: () => {
        const list = nets();
        return list.length ? `Redes locales:\n${list.map((n) => `- ${n.cidr} (${n.from})`).join('\n')}\nEste ordenador es ${hostname()}.` : 'Este ordenador no está en ninguna red local.';
      },
    },
    {
      name: 'lan_scan',
      description: 'Busca los aparatos que responden en una red local: su IP, su nombre si lo anuncia, si es una Raspberry Pi (por su tarjeta de red) y qué puertos de los habituales tiene abiertos (SSH, web, VNC…). Tarda unos segundos.',
      inputSchema: { type: 'object', properties: { network: { type: 'string', description: 'La red (192.168.1.0/24). Si no la das, la primera de lan_networks.' } } },
      call: noCall,
      run: async (a: Record<string, any>) => {
        const list = nets();
        if (!list.length) throw new BusError('este ordenador no está en ninguna red local');
        const want = has(a.network) ? parseCidr(String(a.network)) : null;
        if (has(a.network) && !want) throw new BusError('esa red no es privada (como 192.168.1.0/24)');
        const net = want ? list.find((n) => n.base === want.base && n.bits === want.bits) ?? list.find((n) => inNet(want.base, n) && want.bits >= n.bits) : list[0];
        if (!net) throw new BusError(`${a.network} no es una de tus redes (${list.map((n) => n.cidr).join(', ')})`);
        return lanScan(want && want.bits > net.bits ? { ...net, cidr: `${toIp(want.base)}/${want.bits}`, base: want.base, bits: want.bits } : net);
      },
    },
    {
      name: 'lan_ping',
      description: 'Si un aparato de la red local responde, y cuánto tarda. Si no responde al ping, mira también si está ahí por otros medios.',
      inputSchema: { type: 'object', properties: { host }, required: ['host'] },
      call: noCall,
      run: async (a: Record<string, any>) => lanPing(await lanTarget(a.host, nets())),
    },
    {
      name: 'lan_ports',
      description: 'Si unos puertos de un aparato de la red local están abiertos (abierto, cerrado o sin respuesta). Hasta 20.',
      inputSchema: { type: 'object', properties: { host, ports: { type: 'array', items: { type: 'integer' } } }, required: ['host', 'ports'] },
      call: noCall,
      run: async (a: Record<string, any>) => lanPorts(await lanTarget(a.host, nets()), Array.isArray(a.ports) ? a.ports : [a.ports]),
    },
    {
      name: 'lan_resolve',
      description: 'A qué IP de la red local corresponde un nombre (raspberrypi.local, el nombre de un aparato).',
      inputSchema: { type: 'object', properties: { name: { type: 'string' } }, required: ['name'] },
      call: noCall,
      run: (a: Record<string, any>) => lanResolve(a.name, nets()),
    },
    {
      name: 'lan_http',
      description: 'La portada web de un aparato de la red local: si contesta, con qué código, su servidor y su título (no su contenido). Siempre la portada (/): la ruta y los parámetros se ignoran.',
      inputSchema: { type: 'object', properties: { url: { type: 'string', description: 'El aparato y su puerto: http://192.168.1.50:8123/, por ejemplo.' } }, required: ['url'] },
      call: noCall,
      run: (a: Record<string, any>) => lanHttp(a.url, nets()),
    },
  ];
}

export const LAN_TOOLS = ['lan_networks', 'lan_scan', 'lan_ping', 'lan_ports', 'lan_resolve', 'lan_http'];
export const hasArpTable = () => existsSync('/proc/net/arp');
