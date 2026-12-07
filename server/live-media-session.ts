import { randomUUID } from 'node:crypto';
import type {
  LiveMediaOpenOptions,
  LiveMediaSession,
  LiveMediaSessionAdapter,
  LiveMediaSessionEvent,
  LiveMediaSessionEventInput,
  LiveMediaSessionProvider,
  LiveMediaSessionState,
  LiveMediaTransportConnection,
  LiveMediaTransportContext,
} from '../shared/media-contract.js';

const identifier = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,199}$/;

function validIdentity(value: unknown): value is string {
  return typeof value === 'string' && identifier.test(value);
}

function validInput(event: LiveMediaSessionEventInput): boolean {
  if (!event || typeof event !== 'object' || !validIdentity(event.eventId)
    || !Number.isFinite(event.timestampMs) || event.timestampMs < 0
    || (event.sourceSequence !== undefined && (!Number.isSafeInteger(event.sourceSequence) || event.sourceSequence < 0))) return false;
  switch (event.type) {
    case 'state':
      return ['listening', 'thinking', 'speaking', 'reconnecting'].includes(event.phase)
        && ((event.phase === 'reconnecting' && (event.turnId === undefined || validIdentity(event.turnId)))
          || (event.phase !== 'reconnecting' && validIdentity(event.turnId)));
    case 'transcript':
      return validIdentity(event.turnId) && validIdentity(event.speakerId) && typeof event.text === 'string'
        && event.text.length <= 100_000 && typeof event.final === 'boolean'
        && Number.isFinite(event.startMs) && Number.isFinite(event.endMs)
        && event.startMs >= 0 && event.endMs >= event.startMs;
    case 'interrupted':
    case 'turn-cancelled':
      return validIdentity(event.turnId) && (event.reason === undefined || typeof event.reason === 'string');
    case 'closed':
      return event.reason === undefined || typeof event.reason === 'string';
    default:
      return false;
  }
}

class ManagedLiveMediaSession implements LiveMediaSession {
  readonly id: string;
  readonly signal: AbortSignal;
  #abortController = new AbortController();
  #state: LiveMediaSessionState = { phase: 'idle', connectionGeneration: 0, sequence: 0 };
  #connection: LiveMediaTransportConnection | undefined;
  #listeners = new Set<(event: LiveMediaSessionEvent) => void>();
  #eventIds = new Set<string>();
  #lastSourceSequence = new Map<number, number>();
  #closed: Promise<void> | undefined;
  #reconnecting: Promise<void> | undefined;
  #localEventSequence = 0;
  #detachAbort: (() => void) | undefined;

  constructor(id: string, private readonly adapter: LiveMediaSessionAdapter) {
    this.id = id;
    this.signal = this.#abortController.signal;
  }

  get state(): Readonly<LiveMediaSessionState> { return this.#state; }

  async start(): Promise<void> {
    if (this.signal.aborted) throw this.signal.reason ?? new Error('Live media session was cancelled.');
    const connection = await this.adapter.open(this.#context(this.#state.connectionGeneration));
    if (this.signal.aborted) {
      await connection.close('cancelled during open');
      throw this.signal.reason ?? new Error('Live media session was cancelled.');
    }
    this.#connection = connection;
  }

  attachAbort(signal: AbortSignal | undefined): void {
    if (!signal) return;
    const abort = () => { void this.close('open cancelled').catch(() => undefined); };
    if (signal.aborted) {
      abort();
      return;
    }
    signal.addEventListener('abort', abort, { once: true });
    this.#detachAbort = () => signal.removeEventListener('abort', abort);
  }

  subscribe(listener: (event: LiveMediaSessionEvent) => void): () => void {
    if (typeof listener !== 'function') throw new TypeError('A session event listener is required.');
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }

  async interrupt(turnId = this.#state.turnId, reason?: string): Promise<boolean> {
    const connection = this.#connection;
    if (this.signal.aborted || !connection || !turnId || turnId !== this.#state.turnId
      || this.#state.phase !== 'speaking') return false;
    const generation = this.#state.connectionGeneration;
    await connection.interrupt(turnId, reason);
    if (this.#state.phase === 'speaking' && this.#state.turnId === turnId && this.#state.connectionGeneration === generation) {
      this.#accept({ type: 'interrupted', eventId: this.#localEventId(), timestampMs: Date.now(), turnId, reason }, generation);
    }
    return true;
  }

  async cancelTurn(turnId: string, reason?: string): Promise<boolean> {
    if (!validIdentity(turnId)) throw new TypeError('A valid turn id is required.');
    const connection = this.#connection;
    if (this.signal.aborted || !connection || turnId !== this.#state.turnId) return false;
    const generation = this.#state.connectionGeneration;
    await connection.cancelTurn(turnId, reason);
    if (this.#state.turnId === turnId && this.#state.connectionGeneration === generation) {
      this.#accept({ type: 'turn-cancelled', eventId: this.#localEventId(), timestampMs: Date.now(), turnId, reason }, generation);
    }
    return true;
  }

  reconnect(): Promise<void> {
    if (this.signal.aborted) return Promise.resolve();
    if (this.#reconnecting) return this.#reconnecting;
    this.#reconnecting = this.#doReconnect().finally(() => { this.#reconnecting = undefined; });
    return this.#reconnecting;
  }

  async #doReconnect(): Promise<void> {
    if (this.signal.aborted) return;
    const oldConnection = this.#connection;
    const generation = this.#state.connectionGeneration + 1;
    this.#state = { ...this.#state, phase: 'reconnecting', connectionGeneration: generation, sequence: this.#state.sequence + 1 };
    this.#publish({
      sessionId: this.id, eventId: `${this.id}:reconnect:${generation}`, sequence: this.#state.sequence,
      connectionGeneration: generation, timestampMs: Date.now(), type: 'state', phase: 'reconnecting',
    });
    this.#connection = undefined;
    if (!this.adapter.reconnect && oldConnection) await oldConnection.close('reconnecting');
    if (this.signal.aborted) return;
    const context = this.#context(generation);
    const nextConnection = this.adapter.reconnect
      ? await this.adapter.reconnect(context)
      : await this.adapter.open(context);
    if (this.signal.aborted || generation !== this.#state.connectionGeneration) {
      await nextConnection.close('superseded reconnect');
      return;
    }
    this.#connection = nextConnection;
  }

  close(reason?: string): Promise<void> {
    if (this.#closed) return this.#closed;
    this.#detachAbort?.();
    this.#detachAbort = undefined;
    this.#abortController.abort(reason ?? 'session closed');
    const connection = this.#connection;
    this.#connection = undefined;
    this.#state = { phase: 'closed', connectionGeneration: this.#state.connectionGeneration, sequence: this.#state.sequence + 1 };
    const event: LiveMediaSessionEvent = {
      sessionId: this.id, eventId: `${this.id}:closed`, sequence: this.#state.sequence,
      connectionGeneration: this.#state.connectionGeneration, timestampMs: Date.now(), type: 'closed', reason,
    };
    this.#closed = Promise.resolve().then(() => connection?.close(reason));
    this.#publish(event);
    return this.#closed;
  }

  #context(generation: number): LiveMediaTransportContext {
    return {
      sessionId: this.id,
      connectionGeneration: generation,
      signal: this.signal,
      emit: (event) => this.#accept(event, generation),
    };
  }

  #localEventId(): string {
    let id: string;
    do { id = `${this.id}:local:${++this.#localEventSequence}`; } while (this.#eventIds.has(id));
    return id;
  }

  #accept(event: LiveMediaSessionEventInput, generation: number): boolean {
    if (this.signal.aborted || this.#state.phase === 'closed' || generation !== this.#state.connectionGeneration
      || !validInput(event) || this.#eventIds.has(event.eventId)) return false;
    if (event.type === 'state' && event.phase !== 'listening' && event.phase !== 'reconnecting'
      && event.turnId !== this.#state.turnId) return false;
    if (event.type !== 'state' && event.type !== 'closed' && event.turnId !== this.#state.turnId) return false;
    if (event.sourceSequence !== undefined) {
      const previous = this.#lastSourceSequence.get(generation) ?? -1;
      if (event.sourceSequence <= previous) return false;
      this.#lastSourceSequence.set(generation, event.sourceSequence);
    }
    this.#eventIds.add(event.eventId);
    let next: LiveMediaSessionState = { ...this.#state, sequence: this.#state.sequence + 1 };
    if (event.type === 'state') {
      next = { ...next, phase: event.phase, ...(event.turnId ? { turnId: event.turnId } : {}) };
      if (event.phase === 'listening' && event.turnId && event.turnId !== this.#state.turnId) next = { ...next, turnId: event.turnId };
    } else if (event.type === 'interrupted') {
      next = { ...next, phase: 'listening' };
    } else if (event.type === 'turn-cancelled') {
      next = { phase: 'idle', connectionGeneration: generation, sequence: next.sequence };
    } else if (event.type === 'closed') {
      next = { phase: 'closed', connectionGeneration: generation, sequence: next.sequence };
    }
    this.#state = next;
    const emitted: LiveMediaSessionEvent = {
      ...event,
      sessionId: this.id,
      sequence: next.sequence,
      connectionGeneration: generation,
    };
    this.#publish(emitted);
    if (event.type === 'closed') {
      this.#detachAbort?.();
      this.#detachAbort = undefined;
      this.#abortController.abort(event.reason ?? 'transport closed');
      const connection = this.#connection;
      this.#connection = undefined;
      this.#closed = Promise.resolve().then(() => connection?.close(event.reason));
    }
    return true;
  }

  #publish(event: LiveMediaSessionEvent): void {
    for (const listener of this.#listeners) {
      try { listener(event); } catch { /* A consumer cannot disrupt transport dispatch. */ }
    }
  }
}

/**
 * Builds a provider-neutral session controller around a transport adapter.
 * This controller does not provide audio capture, speech recognition, or TTS.
 */
export function createLiveMediaSessionProvider(adapter: LiveMediaSessionAdapter): LiveMediaSessionProvider {
  return {
    async open(options: LiveMediaOpenOptions = {}): Promise<LiveMediaSession> {
      if (options.signal?.aborted) throw options.signal.reason ?? new Error('Live media session was cancelled.');
      const id = options.sessionId ?? `media-${randomUUID()}`;
      if (!validIdentity(id)) throw new TypeError('A valid live media session id is required.');
      const session = new ManagedLiveMediaSession(id, adapter);
      session.attachAbort(options.signal);
      try {
        await session.start();
        return session;
      } catch (error) {
        await session.close('session open failed');
        throw error;
      }
    },
  };
}

/** Deterministic transport fixture for tests and local contract work only. */
export function createFixtureLiveMediaProvider() {
  const contexts: LiveMediaTransportContext[] = [];
  const calls: Array<{ operation: 'interrupt' | 'cancel' | 'close'; sessionId: string; turnId?: string }> = [];
  const connection = (context: LiveMediaTransportContext): LiveMediaTransportConnection => {
    contexts.push(context);
    return {
      async interrupt(turnId) { calls.push({ operation: 'interrupt', sessionId: context.sessionId, turnId }); },
      async cancelTurn(turnId) { calls.push({ operation: 'cancel', sessionId: context.sessionId, turnId }); },
      async close() { calls.push({ operation: 'close', sessionId: context.sessionId }); },
    };
  };
  const provider = createLiveMediaSessionProvider({ open: async (context) => connection(context), reconnect: async (context) => connection(context) });
  return {
    provider,
    /** Contexts are exposed only to deterministically drive the test fixture. */
    contexts,
    calls,
  };
}
