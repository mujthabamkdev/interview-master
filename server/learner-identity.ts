import { createHash } from 'node:crypto';
import type { Profile } from '../shared/types.js';
/** Changing a learning target invalidates derived context, never the source records. */
export const goalFingerprint=(profile:Profile)=>createHash('sha256').update(JSON.stringify([profile.role,profile.goal,profile.stack,profile.company,profile.jobDescription])).digest('hex');
