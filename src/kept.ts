/**
 * A plugin's connection that the person disconnected but didn't delete: the key, token or session
 * stays on this computer (`off`, when it was disconnected) so she can connect it again later without
 * pasting it or logging in again. For everything that uses it, it isn't there.
 */
export type Kept = { off?: string | null };

/** The connection as Foreman uses it: none while it is disconnected. */
export const live = <T extends Kept>(s: T | null): T | null => (s && !s.off ? s : null);
