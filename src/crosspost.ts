import { randomBytes } from 'node:crypto';
import { BusError, type Bus } from './bus.ts';
import type { Config } from './config.ts';
import { VIDEO_DRIVERS } from './drivers.ts';
import { checkPost, readIgSecret, requestPost, type PostInput } from './instagram.ts';
import { Permissions } from './permissions.ts';
import { Approvals, type Approval } from './plugins.ts';
import { checkVideoPost, problemsText, readVideoSecret, requestVideo, videoLine, VT, type VideoPost } from './video.ts';

/**
 * One video, to several platforms (specs/plugins.md, «Un vídeo en varias plataformas»): the agent
 * hands it over once, with each platform's text, and Foreman asks for all of them together. The
 * person reviews them as one (a notice for the group, «Aprobar en todas»), and each plugin
 * publishes it its own way and at its own time: TikTok, YouTube and X at a random time in their
 * window, Instagram as a reel at its slot (or as soon as it is approved). The requests are the
 * plugins' own, tied by `payload.group`: everything else (never twice, the copy, what comes back
 * to the ticket) is each plugin's.
 */

export type Platform = 'tiktok' | 'youtube' | 'x' | 'instagram';
export const PLATFORMS: Platform[] = ['tiktok', 'youtube', 'x', 'instagram'];
export const PLATFORM_NAME: Record<Platform, string> = { tiktok: 'TikTok', youtube: 'YouTube', x: 'X', instagram: 'Instagram' };

/** The platforms an agent can publish a video to: the plugins it was given. */
export const platformsOf = (config: Config, agent: string): Platform[] => PLATFORMS.filter((p) => config.plugins?.[p]?.agents.includes(agent));

/** «TikTok, YouTube y X». */
export const listNames = (names: string[]) => (names.length > 1 ? `${names.slice(0, -1).join(', ')} y ${names.at(-1)}` : (names[0] ?? ''));

/** What each platform takes, besides the video (its own text). */
const PLATFORM_SCHEMA: Record<Platform, Record<string, unknown>> = {
  tiktok: { type: 'object', description: 'Para TikTok.', properties: { caption: { type: 'string', description: 'El texto exacto que se publica, hashtags incluidos (como mucho 2.200 caracteres).' } }, required: ['caption'] },
  youtube: {
    type: 'object',
    description: 'Para YouTube (un Short: vertical y de hasta 3 minutos).',
    properties: {
      video_title: { type: 'string', description: 'El título del Short, en una línea (como mucho 100 caracteres, sin < ni >).' },
      description: { type: 'string', description: 'La descripción, con hashtags si quieres (opcional, como mucho 5.000).' },
    },
    required: ['video_title'],
  },
  x: { type: 'object', description: 'Para X (el vídeo, de hasta 140 s).', properties: { text: { type: 'string', description: 'El texto exacto del post: como mucho 280, contando un enlace como 23 y un emoji como 2.' } }, required: ['text'] },
  instagram: {
    type: 'object',
    description: 'Para Instagram, como reel (MP4 o MOV).',
    properties: {
      caption: { type: 'string', description: 'El texto exacto que se publica, hashtags incluidos (como mucho 2.200 y 30 hashtags).' },
      slot: { type: 'string', description: 'Cuándo sale, ISO 8601 con desfase. Opcional: sin él, en cuanto se aprueba.' },
    },
    required: ['caption'],
  },
};

type Checked = { platform: Platform; video?: { driver: (typeof VIDEO_DRIVERS)[number]; post: VideoPost }; instagram?: PostInput };

/** Checks every platform's part against its standard; nothing is asked unless all of them are right. */
function checkAll(bus: Bus, agent: string, a: Record<string, any>): { parts: Checked[]; problems: string[] } {
  const config = bus.config;
  const mine = platformsOf(config, agent);
  const asked = PLATFORMS.filter((p) => a[p] && typeof a[p] === 'object');
  const problems: string[] = [];
  if (!asked.length) problems.push(`di en qué plataformas: un objeto por cada una (${mine.join(', ')}) con su texto`);
  const parts: Checked[] = [];
  const base = { title: a.title, video: a.video, ref: a.ref, cover: a.cover };
  for (const p of asked) {
    const tag = (x: string) => `${PLATFORM_NAME[p]}: ${x}`;
    if (!mine.includes(p)) {
      problems.push(tag(`no tienes el plugin de ${PLATFORM_NAME[p]} en este proyecto`));
      continue;
    }
    if (p === 'instagram') {
      const { post, problems: pr } = checkPost(config, { ...base, caption: a.instagram.caption, slot: a.instagram.slot });
      problems.push(...pr.filter((x) => !/^«title»|^falta «title»|^«ref»/.test(x) || p === asked[0]).map(tag));
      if (!readIgSecret(config)) problems.push(tag('la cuenta no está conectada (Configuración → Plugins → Instagram)'));
      parts.push({ platform: p, instagram: post });
      continue;
    }
    const driver = VIDEO_DRIVERS.find((d) => d.id === p)!;
    const { post, problems: pr } = checkVideoPost(driver, config, { ...base, day: a.day, ...a[p] });
    // What is common (the name, the ref) is said once, not once per platform.
    problems.push(...pr.filter((x) => !/^«title»|^falta «title»|^«ref»/.test(x) || p === asked[0]).map(tag));
    if (!readVideoSecret(config, driver.id)) problems.push(tag(`la cuenta no está conectada (Configuración → Plugins → ${driver.name})`));
    const missing = driver.notReady?.(config.plugins?.[driver.id] ?? null);
    if (missing) problems.push(tag(missing));
    parts.push({ platform: p, video: { driver, post } });
  }
  if (a.now === true && a.day) problems.push('con «now» no hace falta «day»: sale en cuanto la persona lo permita');
  if (a.now === true && a.instagram?.slot) problems.push('Instagram: con «now» no hace falta «slot»');
  return { parts, problems: [...new Set(problems)] };
}

export function crosspostTools(bus: Bus, agent: string, ticketId: number | null, chatMessageId: number | null) {
  const config = bus.config;
  const mine = platformsOf(config, agent);
  if (!mine.length) return [];
  const approvals = new Approvals(bus.db);
  const who = { agent, ticketId, chatMessageId };
  const waitsHere = ticketId ? ' Tu ticket espera a que lo conceda: termina tu turno ahora.' : ' Díselo en tu respuesta: su decisión te llegará a esta conversación.';
  return [
    {
      name: 'video_submit',
      description:
        `Pide a la persona que apruebe un vídeo para publicarlo en varias plataformas a la vez (las que tienes: ${listNames(mine.map((p) => PLATFORM_NAME[p]))}). ` +
        'Le pasas el vídeo una vez y, por cada plataforma, su texto. Ella lo revisa todo junto y lo aprueba de una vez; después cada una sale a su hora ' +
        '(TikTok, YouTube y X a una hora al azar en su franja; Instagram como reel a su hora o en cuanto se aprueba). Si algo no cumple en alguna, no se pide nada y te dice qué. ' +
        'Para una sola plataforma vale también su <plataforma>_submit. Tú no publicas nunca.',
      inputSchema: {
        type: 'object',
        properties: {
          title: { type: 'string', description: `Un nombre corto para reconocerlo en el panel (como mucho ${VT.title} caracteres). No se publica.` },
          video: { type: 'string', description: 'La ruta del vídeo en el proyecto (relativa a la raíz). MP4 vertical 9:16 (1080×1920), H.264 con audio AAC: lo aceptan todas. Para X, de hasta 140 s; para un Short, de hasta 3 minutos.' },
          ref: { type: 'string', description: 'Cómo lo llama tu proyecto (su carpeta, su id). Opcional; pedirlo otra vez con la misma ref sustituye lo que no ha salido.' },
          cover: {
            type: 'string',
            description:
              'La miniatura (opcional, pero cuídala): un JPEG del proyecto de hasta 2 MB, 1080×1920. La ponen TikTok e Instagram; YouTube, si YouTube Studio lo deja; X no deja poner miniatura.',
          },
          day: { type: 'string', description: 'El día en que debe salir en TikTok, YouTube y X (AAAA-MM-DD). Opcional.' },
          now: { type: 'boolean', description: 'true solo cuando la persona te ha ordenado expresamente publicarlo ya: Foreman le pide un permiso y, si lo concede, sale ya en todas.' },
          ...Object.fromEntries(mine.map((p) => [p, PLATFORM_SCHEMA[p]])),
        },
        required: ['title', 'video'],
      },
      call: (a: Record<string, any>) => {
        const { parts, problems } = checkAll(bus, agent, a);
        if (problems.length) throw new BusError(`${problemsText(problems)}\nNo se ha pedido nada: arréglalo y vuelve a llamarlo con todas.`);
        const group = `v${Date.now().toString(36)}${randomBytes(3).toString('hex')}`;
        const made: Approval[] = [];
        for (const part of parts) {
          if (part.video) made.push(requestVideo(bus, part.video.driver, part.video.post, { ...who, group }).approval);
          else made.push(requestPost(bus, part.instagram!, { ...who, group }).approval);
        }
        const list = made.map((x) => `${PLATFORM_NAME[x.plugin as Platform]} (petición ${x.id})`);
        if (a.now === true) {
          const p = new Permissions(bus).request({
            action: 'videos_publish_now',
            title: `Publicar ya «${String(a.title).trim()}» en ${listNames(made.map((x) => PLATFORM_NAME[x.plugin as Platform]))}`,
            detail: 'En cuanto lo concedas, Foreman lo publica en todas, fuera de su franja y del máximo al día.',
            payload: { group },
            ...who,
          });
          for (const x of made) approvals.set(x.id, x.status, { payload: { ...x.payload, permission: p.id } });
          return `Pedido a la persona el permiso P${p.id} para publicar ya «${a.title}» en ${listNames(list)}. Le sale un aviso con «Conceder»: en cuanto lo conceda, Foreman lo publica en todas.${waitsHere} No lo publiques tú.`;
        }
        const noCover = !a.cover ? ' Ojo: va sin miniatura; cada vídeo tiene que llevar la suya en «cover» (vuelve a pedirlo con ella y la misma ref).' : '';
        return `Pedida la aprobación de «${a.title}» en ${listNames(list)}.${noCover} La persona lo revisa todo junto en un aviso; si lo aprueba, cada plataforma lo publica a su hora. Te llegará lo que pase en cada una${ticketId ? ' en este ticket' : ''}. No lo publiques tú.`;
      },
    },
    {
      name: 'video_posts',
      description: 'Los vídeos pedidos a Foreman en todas tus plataformas, los más recientes primero, con en qué está cada uno. Con ref, solo los de esa ref.',
      inputSchema: { type: 'object', properties: { ref: { type: 'string', description: 'Solo los de esta ref (opcional).' } } },
      call: (a: Record<string, any>) => {
        const ref = typeof a.ref === 'string' ? a.ref.trim() : '';
        const found = mine.flatMap((p) =>
          approvals
            .list(p, { limit: 30 })
            .filter((x) => !ref || x.item === ref)
            .filter((x) => p !== 'instagram' || x.payload.video)
            .map((x) => ({ x, order: PLATFORMS.indexOf(p), line: `${PLATFORM_NAME[p]}: ${videoLine(x, config.timezone)}` })),
        );
        // The newest first, and what was asked together, together, in the platforms' order.
        const newest = new Map<string, number>();
        const key = (x: Approval) => String(x.payload.group ?? `#${x.id}`);
        for (const f of found) newest.set(key(f.x), Math.max(newest.get(key(f.x)) ?? 0, f.x.id));
        found.sort((a, b) => newest.get(key(b.x))! - newest.get(key(a.x))! || a.order - b.order);
        return found.map((f) => f.line).join('\n') || 'No hay ninguno.';
      },
    },
  ];
}

/** For an agent with more than one platform, in its prompt (tickets and the Chat). */
export function crosspostNote(config: Config, agent: string): string {
  const mine = platformsOf(config, agent);
  if (mine.length < 2) return '';
  const t = (n: string) => `mcp__${config.mcpName}__${n}`;
  return `
## Un vídeo en varias plataformas

Puedes publicar un mismo vídeo en ${listNames(mine.map((p) => PLATFORM_NAME[p]))}. Cuando la persona te pida un vídeo para sus redes, prepáralo una vez, con su miniatura (MP4 vertical 9:16, 1080×1920, H.264 con audio AAC${mine.includes('x') ? ', de hasta 140 s por X' : mine.includes('youtube') ? ', de hasta 3 minutos por YouTube' : ''}) y pídelo con ${t('video_submit')}: el vídeo, su miniatura en «cover» (un JPEG de 1080×1920 que se entienda en pequeño) y, por cada plataforma, su texto, escrito para ella (el tono y los hashtags de TikTok no son los de X, y YouTube lleva título y descripción). Ella lo revisa y lo aprueba todo junto; cada plataforma lo publica a su hora. ${t('video_posts')} dice en qué está cada uno.
`;
}

/** The approvals of a group as the panel shows them: one line per platform. */
export function groupView(bus: Bus, group: string) {
  const list = new Approvals(bus.db).group(group);
  if (!list.length) throw new BusError('ya no existe ese grupo de vídeos');
  return {
    group,
    title: list[0].title,
    items: list.map((a) => ({ plugin: a.plugin, name: PLATFORM_NAME[a.plugin as Platform] ?? a.plugin, id: a.id, status: a.status, slot: a.slot, url: ((a.result?.url ?? a.result?.permalink) as string | undefined) ?? null })),
  };
}
