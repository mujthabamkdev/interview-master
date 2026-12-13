import type { FastifyInstance } from 'fastify';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { createLiveMediaSessionProvider } from './live-media-session.js';
import type { LiveMediaSession, LiveMediaSessionEvent, LiveMediaTransportContext } from '../shared/media-contract.js';
import type { Interview } from '../shared/types.js';
import type { VaultStore } from './store.js';

interface ManagedRecord {
  ownerId: string;
  interviewId: string;
  session: LiveMediaSession;
  context: LiveMediaTransportContext;
  eventCounter: number;
  unsubscribe: () => void;
  events: LiveMediaSessionEvent[];
}

export interface LiveSessionBridge {
  emitTurnPhase(ownerId: string, interviewId: string, phase: 'listening' | 'thinking' | 'speaking', turnId: string, questionText?: string): void;
  closeInterviewSession(ownerId: string, interviewId: string, reason?: string): Promise<void>;
  closeOwnerSessions(ownerId: string, reason?: string): Promise<void>;
  closeAll(reason?: string): Promise<void>;
}

/**
 * Registers owner-scoped live-media session control and SSE event routes
 * backed by the provider-neutral ManagedLiveMediaSession controller.
 */
export function registerLiveMediaRoutes(
  app: FastifyInstance,
  store: VaultStore,
  options: { cancelInterview?: (ownerId: string, interviewId: string) => void } = {},
): LiveSessionBridge {
  const records = new Map<string, ManagedRecord>();
  const byInterview = new Map<string, string>();
  const openingInterviews = new Map<string, { ownerId: string; valid: boolean }>();
  let stopped = false;
  const contexts = new Map<string, LiveMediaTransportContext>();

  const provider = createLiveMediaSessionProvider({
    open: async (context) => {
      contexts.set(context.sessionId, context);
      return {
        async interrupt() { /* Speaking interruption is handled by the session controller. */ },
        async cancelTurn(_turnId) { /* Cancellation hook handled by route/bridge. */ },
        async close() { contexts.delete(context.sessionId); },
      };
    },
    reconnect: async (context) => {
      contexts.set(context.sessionId, context);
      return {
        async interrupt() {},
        async cancelTurn() {},
        async close() { contexts.delete(context.sessionId); },
      };
    },
  });

  const nextEventId = (record: ManagedRecord) => `${record.session.id}:srv:${++record.eventCounter}`;
  const cleanup = async (sessionId: string, reason = 'closed') => {
    const record = records.get(sessionId);
    if (!record) return;
    records.delete(sessionId);
    const key = `${record.ownerId}:${record.interviewId}`;
    if (byInterview.get(key) === sessionId) byInterview.delete(key);
    record.unsubscribe();
    await record.session.close(reason);
  };

  app.post('/api/live-sessions', async (request, reply) => {
    const input = z.object({
      interviewId: z.string().trim().min(1).max(100),
      turnId: z.string().trim().min(1).max(100).optional(),
      phase: z.enum(['listening', 'speaking']).optional(),
    }).strict().parse(request.body);
    if (stopped) return reply.code(409).send({ error: 'Live sessions are shutting down.' });
    const interview = store.get<Interview>(request.ownerId, 'interviews', input.interviewId);
    if (!interview) return reply.code(404).send({ error: 'Interview not found.' });
    if (interview.status !== 'active') return reply.code(409).send({ error: 'This interview is complete.' });
    const key = `${request.ownerId}:${input.interviewId}`;
    if (openingInterviews.has(key)) return reply.code(409).send({ error: 'A live session is already opening for this interview.' });
    const pending = { ownerId: request.ownerId, valid: true };
    openingInterviews.set(key, pending);
    try {
      const existingId = byInterview.get(key);
      if (existingId) await cleanup(existingId, 'superseded');
      if (!pending.valid) return reply.code(409).send({ error: 'Live session opening was cancelled.' });
      const sessionId = `live-${randomUUID()}`;
      const session = await provider.open({ sessionId });
      // Teardown can run while the transport opens, before a record exists.
      // Close that transport instead of publishing a late session. Check the
      // token first because shutdown may already have closed the store.
      if (!pending.valid) {
        await session.close('opening cancelled');
        return reply.code(409).send({ error: 'Live session opening was cancelled.' });
      }
      const currentInterview = store.get<Interview>(request.ownerId, 'interviews', input.interviewId);
      if (!currentInterview || currentInterview.status !== 'active') {
        await session.close('interview no longer active');
        return reply.code(409).send({ error: 'This interview is no longer active.' });
      }
      const context = contexts.get(sessionId)!;
      const record: ManagedRecord = {
        ownerId: request.ownerId,
        interviewId: input.interviewId,
        session,
        context,
        eventCounter: 0,
        events: [],
        unsubscribe: () => {},
      };
      record.unsubscribe = session.subscribe(event => {
        record.events.push(event);
        if (record.events.length > 100) record.events.shift();
      });
      records.set(sessionId, record);
      byInterview.set(key, sessionId);
      const turnId = input.turnId ?? currentInterview.turns.at(-1)?.id ?? randomUUID();
      const initialPhase = input.phase ?? 'speaking';
      context.emit({ type: 'state', eventId: nextEventId(record), timestampMs: Date.now(), phase: 'listening', turnId });
      if (initialPhase === 'speaking') {
        context.emit({ type: 'state', eventId: nextEventId(record), timestampMs: Date.now(), phase: 'speaking', turnId });
      }
      return {
        sessionId,
        interviewId: input.interviewId,
        state: session.state,
        transport: 'sse-control',
      };
    } finally {
      openingInterviews.delete(key);
    }
  });

  app.get('/api/live-sessions/:id', async (request, reply) => {
    const { id } = request.params as { id: string };
    const record = records.get(id);
    if (!record || record.ownerId !== request.ownerId) return reply.code(404).send({ error: 'Live session not found.' });
    return { sessionId: id, interviewId: record.interviewId, state: record.session.state, recentEvents: record.events.slice(-20) };
  });

  app.get('/api/live-sessions/:id/events', async (request, reply) => {
    const { id } = request.params as { id: string };
    const record = records.get(id);
    if (!record || record.ownerId !== request.ownerId) return reply.code(404).send({ error: 'Live session not found.' });
    reply.hijack();
    reply.raw.writeHead(200, {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
    });
    const send = (payload: unknown) => {
      if (!reply.raw.writableEnded) reply.raw.write(`data: ${JSON.stringify(payload)}\n\n`);
    };
    send({ type: 'snapshot', sessionId: id, state: record.session.state });
    const unsub = record.session.subscribe(event => {
      send(event);
      if (event.type === 'closed' && !reply.raw.writableEnded) reply.raw.end();
    });
    const heartbeat = setInterval(() => {
      if (!reply.raw.writableEnded) reply.raw.write(': keepalive\n\n');
    }, 15_000);
    heartbeat.unref();
    reply.raw.once('close', () => {
      clearInterval(heartbeat);
      unsub();
    });
    return reply;
  });

  app.post('/api/live-sessions/:id/interrupt', async (request, reply) => {
    const { id } = request.params as { id: string };
    const input = z.object({ turnId: z.string().trim().min(1).max(100).optional(), reason: z.string().max(400).optional() }).strict().parse(request.body ?? {});
    const record = records.get(id);
    if (!record || record.ownerId !== request.ownerId) return reply.code(404).send({ error: 'Live session not found.' });
    const interrupted = await record.session.interrupt(input.turnId, input.reason);
    return { interrupted, state: record.session.state };
  });

  app.post('/api/live-sessions/:id/cancel', async (request, reply) => {
    const { id } = request.params as { id: string };
    const input = z.object({ turnId: z.string().trim().min(1).max(100), reason: z.string().max(400).optional() }).strict().parse(request.body);
    const record = records.get(id);
    if (!record || record.ownerId !== request.ownerId) return reply.code(404).send({ error: 'Live session not found.' });
    const cancelled = await record.session.cancelTurn(input.turnId, input.reason);
    if (cancelled) options.cancelInterview?.(record.ownerId, record.interviewId);
    return { cancelled, state: record.session.state };
  });

  app.post('/api/live-sessions/:id/reconnect', async (request, reply) => {
    const { id } = request.params as { id: string };
    const record = records.get(id);
    if (!record || record.ownerId !== request.ownerId) return reply.code(404).send({ error: 'Live session not found.' });
    await record.session.reconnect();
    const updated = contexts.get(id);
    if (updated) record.context = updated;
    const turnId = record.session.state.turnId;
    if (turnId) record.context.emit({ type: 'state', eventId: nextEventId(record), timestampMs: Date.now(), phase: 'listening', turnId });
    return { state: record.session.state };
  });

  app.delete('/api/live-sessions/:id', async (request, reply) => {
    const { id } = request.params as { id: string };
    const record = records.get(id);
    if (!record || record.ownerId !== request.ownerId) return reply.code(404).send({ error: 'Live session not found.' });
    await cleanup(id, 'client closed');
    return { ok: true };
  });

  const bridge: LiveSessionBridge = {
    emitTurnPhase(ownerId, interviewId, phase, turnId, questionText) {
      const sessionId = byInterview.get(`${ownerId}:${interviewId}`);
      if (!sessionId) return;
      const record = records.get(sessionId);
      if (!record || record.session.state.phase === 'closed') return;
      // Recovery from an old assessment cannot reactivate a cancelled turn or
      // replace a newer one. Starting a turn requires thinking/speaking.
      if (phase === 'listening' && turnId !== record.session.state.turnId) return;
      if (turnId !== record.session.state.turnId) {
        record.context.emit({ type: 'state', eventId: nextEventId(record), timestampMs: Date.now(), phase: 'listening', turnId });
      }
      if (phase !== 'listening' || record.session.state.phase !== 'listening') {
        record.context.emit({ type: 'state', eventId: nextEventId(record), timestampMs: Date.now(), phase, turnId });
      }
      if (phase === 'speaking' && questionText) {
        record.context.emit({
          type: 'transcript',
          eventId: nextEventId(record),
          timestampMs: Date.now(),
          turnId,
          speakerId: 'interviewer',
          text: questionText,
          final: true,
          startMs: 0,
          endMs: 0,
        });
      }
    },
    async closeInterviewSession(ownerId, interviewId, reason = 'interview closed') {
      const key = `${ownerId}:${interviewId}`;
      const pending = openingInterviews.get(key);
      if (pending) pending.valid = false;
      const id = byInterview.get(key);
      if (id) await cleanup(id, reason);
    },
    async closeOwnerSessions(ownerId, reason = 'owner data deleted') {
      for (const pending of openingInterviews.values()) if (pending.ownerId === ownerId) pending.valid = false;
      const ids = [...records.values()].filter(r => r.ownerId === ownerId).map(r => r.session.id);
      await Promise.all(ids.map(id => cleanup(id, reason)));
    },
    async closeAll(reason = 'server shutdown') {
      stopped = true;
      for (const pending of openingInterviews.values()) pending.valid = false;
      const ids = [...records.keys()];
      await Promise.all(ids.map(id => cleanup(id, reason)));
    },
  };

  app.addHook('preClose', async () => {
    await bridge.closeAll();
  });

  return bridge;
}
