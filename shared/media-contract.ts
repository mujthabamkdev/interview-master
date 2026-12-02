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

/**
 * Provider-neutral live media session contract. This describes an adapter API,
 * not a claim that any configured provider currently supports live media.
 */
export type LiveMediaPhase = 'idle' | 'listening' | 'thinking' | 'speaking' | 'reconnecting' | 'closed';

export interface LiveMediaSessionState {
  phase: LiveMediaPhase;
  /** The turn currently owned by the session, when a turn is active. */
  turnId?: string;
  connectionGeneration: number;
  sequence: number;
}

interface LiveMediaEventIdentity {
  sessionId: string;
  /** Stable within a session; duplicates are ignored. */
  eventId: string;
  /** Monotonic order accepted by the session contract. */
  sequence: number;
  /** Monotonic generation used to reject events from superseded connections. */
  connectionGeneration: number;
  /** Timestamp supplied by the transport, in milliseconds. */
  timestampMs: number;
  /** Optional source order for detecting out-of-order transport events. */
  sourceSequence?: number;
}

export type LiveMediaSessionEvent = LiveMediaEventIdentity & (
  | { type: 'state'; phase: Exclude<LiveMediaPhase, 'idle' | 'closed'>; turnId?: string }
  | { type: 'transcript'; turnId: string; speakerId: string; text: string; final: boolean; startMs: number; endMs: number }
  | { type: 'interrupted'; turnId: string; reason?: string }
  | { type: 'turn-cancelled'; turnId: string; reason?: string }
  | { type: 'closed'; reason?: string }
);

/** Event fields a transport supplies; session identity and accepted sequence are stamped by the controller. */
type TransportEventFields<T> = T extends unknown ? Omit<T, keyof LiveMediaEventIdentity | 'connectionGeneration'> : never;
export type LiveMediaSessionEventInput = TransportEventFields<LiveMediaSessionEvent> & {
  eventId: string;
  timestampMs: number;
  sourceSequence?: number;
};

export interface LiveMediaOpenOptions {
  /** A caller-provided stable identifier, or a generated identifier when omitted. */
  sessionId?: string;
  signal?: AbortSignal;
}

export interface LiveMediaSession {
  readonly id: string;
  readonly state: Readonly<LiveMediaSessionState>;
  readonly signal: AbortSignal;
  subscribe(listener: (event: LiveMediaSessionEvent) => void): () => void;
  interrupt(turnId?: string, reason?: string): Promise<boolean>;
  cancelTurn(turnId: string, reason?: string): Promise<boolean>;
  reconnect(): Promise<void>;
  /** Safe to call repeatedly; all callers observe completion of the first close. */
  close(reason?: string): Promise<void>;
}

export interface LiveMediaTransportContext {
  readonly sessionId: string;
  readonly connectionGeneration: number;
  readonly signal: AbortSignal;
  /** Returns false for duplicate, invalid, out-of-order, superseded, or closed events. */
  emit(event: LiveMediaSessionEventInput): boolean;
}

export interface LiveMediaTransportConnection {
  interrupt(turnId: string | undefined, reason: string | undefined): Promise<void>;
  cancelTurn(turnId: string, reason: string | undefined): Promise<void>;
  close(reason: string | undefined): Promise<void>;
}

/** Implementations bridge an actual provider transport into the session contract. */
export interface LiveMediaSessionAdapter {
  open(context: LiveMediaTransportContext): Promise<LiveMediaTransportConnection>;
  /** Reconnect may be omitted when opening a fresh transport is the adapter's recovery path. */
  reconnect?(context: LiveMediaTransportContext): Promise<LiveMediaTransportConnection>;
}

export interface LiveMediaSessionProvider {
  open(options?: LiveMediaOpenOptions): Promise<LiveMediaSession>;
}

