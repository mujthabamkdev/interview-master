export const LIVE_VOICE_PROTOCOL = 'interview-voice';
export const LIVE_VOICE_SAMPLE_RATE = 24_000;
export const LIVE_VOICE_FRAME_MS = 80;
export const LIVE_VOICE_FRAME_BYTES = LIVE_VOICE_SAMPLE_RATE * LIVE_VOICE_FRAME_MS / 1000 * 2;
export const LIVE_VOICE_INPUT_BYTES = LIVE_VOICE_FRAME_BYTES + 1;
export const LIVE_VOICE_MAX_SECONDS = 120 * 60;
// Context preparation can exceed 30 seconds on a warm local worker.
export const LIVE_VOICE_PREPARATION_TIMEOUT_MS = 60_000;

export type LiveVoiceStatus = 'warming' | 'ready' | 'unavailable';

export type LiveVoiceEvent =
  | { type: 'ready' }
  | { type: 'candidate-activity'; speaking: boolean }
  | { type: 'caption'; text: string }
  | { type: 'candidate-caption'; text: string; final: boolean }
  | { type: 'error'; message: string };
