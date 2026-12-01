/**
 * Provider-neutral contract for the live-media spike.
 *
 * This deliberately describes capabilities rather than claiming that any
 * configured provider implements them. The live path must pass this contract
 * before it can be advertised as a spoken interview.
 */
export interface MediaCapabilities {
  provider: string;
  transport: 'websocket' | 'webrtc' | 'http-batch';
  streamingAudioIn: boolean;
  streamingAudioOut: boolean;
  streamingTranscript: boolean;
  semanticTurnDetection: boolean;
  bargeIn: boolean;
  cancellation: boolean;
  reconnect: boolean;
  languages: string[];
  voices: string[];
  maxSessionSeconds: number;
  maxConcurrentSessions: number;
  audioDestination: 'device' | 'companion' | 'hosted-provider';
  transcriptDestination: 'device' | 'companion' | 'hosted-api';
  recording: 'disabled' | 'explicit-consent';
}

export type MediaEvent =
  | { type: 'prepare' }
  | { type: 'listen'; turnId: string }
  | { type: 'transcript'; turnId: string; text: string; final: boolean }
  | { type: 'think'; turnId: string }
  | { type: 'speak'; turnId: string }
  | { type: 'barge-in'; turnId: string }
  | { type: 'cancel'; reason: string }
  | { type: 'reconnect' }
  | { type: 'close' };

export type MediaState = {
  phase: 'idle' | 'preparing' | 'listening' | 'thinking' | 'speaking' | 'reconnecting' | 'closed';
  turnId?: string;
  transcript: string;
  cancelled: boolean;
  sequence: number;
};

export const initialMediaState = (): MediaState => ({ phase: 'idle', transcript: '', cancelled: false, sequence: 0 });

export function validateMediaCapabilities(value: MediaCapabilities): string[] {
  const errors: string[] = [];
  if (!value.provider.trim()) errors.push('provider is required');
  if (value.transport === 'http-batch' && (value.streamingAudioIn || value.streamingAudioOut || value.streamingTranscript)) errors.push('http-batch cannot claim streaming media');
  if (value.bargeIn && (!value.streamingAudioOut || !value.cancellation)) errors.push('barge-in requires streaming audio out and cancellation');
  if (value.semanticTurnDetection && !value.streamingTranscript) errors.push('semantic turn detection requires streaming transcripts');
  if (!Number.isInteger(value.maxSessionSeconds) || value.maxSessionSeconds < 1) errors.push('maxSessionSeconds must be positive');
  if (!Number.isInteger(value.maxConcurrentSessions) || value.maxConcurrentSessions < 1) errors.push('maxConcurrentSessions must be positive');
  if (!value.languages.length) errors.push('at least one language is required');
  if (!value.voices.length) errors.push('at least one voice is required');
  return errors;
}

/** Pure state reducer used by the no-credential spike and future transports. */
export function reduceMediaEvent(state: MediaState, event: MediaEvent): MediaState {
  if (state.phase === 'closed') return state;
  if (state.cancelled && event.type !== 'prepare' && event.type !== 'close') return state;
  if (event.type === 'close' || event.type === 'cancel') return { ...state, phase: event.type === 'close' ? 'closed' : 'idle', cancelled: event.type === 'cancel', sequence: state.sequence + 1 };
  if (event.type === 'prepare') return { ...state, phase: 'preparing', cancelled: false, sequence: state.sequence + 1 };
  if (event.type === 'reconnect') return { ...state, phase: 'reconnecting', sequence: state.sequence + 1 };
  if (event.type === 'listen') return { ...state, phase: 'listening', turnId: event.turnId, transcript: '', sequence: state.sequence + 1 };
  if (event.type === 'transcript' && event.turnId === state.turnId) return { ...state, transcript: event.final ? `${state.transcript}${event.text}` : state.transcript, sequence: state.sequence + 1 };
  if (event.type === 'think' && event.turnId === state.turnId) return { ...state, phase: 'thinking', sequence: state.sequence + 1 };
  if (event.type === 'speak' && event.turnId === state.turnId) return { ...state, phase: 'speaking', sequence: state.sequence + 1 };
  if (event.type === 'barge-in' && event.turnId === state.turnId) return { ...state, phase: 'listening', sequence: state.sequence + 1 };
  return state;
}

