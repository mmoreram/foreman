import type { Config } from './config.ts';
import { TIKTOK } from './tiktok.ts';
import { videoNote, type VideoDriver, type VideoPluginId } from './video.ts';
import { X } from './x.ts';
import { YOUTUBE } from './youtube.ts';

/** The video plugins that publish with Chrome and the person's session (video.ts), in the order the panel shows them. */
export const VIDEO_DRIVERS: VideoDriver[] = [TIKTOK, YOUTUBE, X];

export const driverOf = (id: VideoPluginId): VideoDriver => VIDEO_DRIVERS.find((d) => d.id === id)!;

/** For an agent with any of them, in its prompt (tickets and the Chat): one section per plugin it has. */
export const videoNotes = (config: Config, agent: string) => VIDEO_DRIVERS.map((d) => videoNote(config, d, agent)).join('');
