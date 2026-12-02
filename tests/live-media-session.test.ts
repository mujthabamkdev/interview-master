import test from 'node:test';
import assert from 'node:assert/strict';
import { createFixtureLiveMediaProvider } from '../server/live-media-session.js';
import type { LiveMediaSessionEvent } from '../shared/media-contract.js';

function state(eventId: string, phase: 'listening' | 'thinking' | 'speaking', turnId: string, sourceSequence: number) {
  return { type: 'state' as const, eventId, phase, turnId, timestampMs: sourceSequence * 10, sourceSequence };
}

test('session stamps stable identities and ordered partial/final transcript and interruption events', async () => {
  const fixture = createFixtureLiveMediaProvider();
  const session = await fixture.provider.open({ sessionId: 'session-contract-1' });
  const events: LiveMediaSessionEvent[] = [];
  session.subscribe(event => events.push(event));
  const transport = fixture.contexts[0]!;

  assert.equal(transport.emit(state('listen-1', 'listening', 'turn-1', 1)), true);
  const partial = {
    type: 'transcript' as const, eventId: 'transcript-partial', turnId: 'turn-1', speakerId: 'candidate',
    text: 'I would validate', final: false, startMs: 10, endMs: 60, timestampMs: 60, sourceSequence: 2,
  };
  assert.equal(transport.emit(partial), true);
  assert.equal(transport.emit({ ...partial, text: 'duplicate replay' }), false);
  assert.equal(transport.emit({ ...partial, eventId: 'transcript-stale-turn', turnId: 'other-turn', sourceSequence: 3 }), false);
  const final = { ...partial, eventId: 'transcript-final', text: 'I would validate the request.', final: true, sourceSequence: 3, endMs: 110, timestampMs: 110 };
  assert.equal(transport.emit(final), true);
  assert.equal(transport.emit(state('think-1', 'thinking', 'turn-1', 4)), true);
  assert.equal(transport.emit(state('speak-1', 'speaking', 'turn-1', 5)), true);
  assert.equal(await session.interrupt('turn-1', 'candidate spoke'), true);
  assert.equal(session.state.phase, 'listening');
  assert.equal(await session.interrupt('turn-1'), false);

  assert.deepEqual(events.map(event => event.type), ['state', 'transcript', 'transcript', 'state', 'state', 'interrupted']);
  assert.ok(events.every((event, index) => event.sessionId === session.id && event.sequence === index + 1));
  assert.equal(events[1]!.turnId, 'turn-1');
  assert.equal(events[1]!.type === 'transcript' && events[1]!.speakerId, 'candidate');
  assert.equal(events[1]!.type === 'transcript' && events[1]!.final, false);
  assert.equal(events[1]!.type === 'transcript' && events[1]!.startMs, 10);
  assert.equal(events[1]!.type === 'transcript' && events[1]!.endMs, 60);
  assert.equal(events[2]!.type === 'transcript' && events[2]!.final, true);
  assert.deepEqual(fixture.calls[0], { operation: 'interrupt', sessionId: session.id, turnId: 'turn-1' });
});

test('source ordering is monotonic per connection and cancellation closes the session idempotently', async () => {
  const fixture = createFixtureLiveMediaProvider();
  const controller = new AbortController();
  const session = await fixture.provider.open({ sessionId: 'cancel-session', signal: controller.signal });
  const emitted: string[] = [];
  session.subscribe(event => emitted.push(event.type));
  const transport = fixture.contexts[0]!;
  assert.equal(transport.emit(state('listening', 'listening', 'turn-c', 5)), true);
  assert.equal(transport.emit(state('out-of-order', 'thinking', 'turn-c', 4)), false);
  controller.abort('user cancelled');
  await session.close('redundant close');
  await session.close('third close');
  assert.equal(session.signal.aborted, true);
  assert.equal(session.state.phase, 'closed');
  assert.equal(transport.emit({ ...state('late', 'speaking', 'turn-c', 6) }), false);
  assert.deepEqual(emitted, ['state', 'closed']);
  assert.deepEqual(fixture.calls, [{ operation: 'close', sessionId: session.id }]);
});

test('reconnect rejects events from the superseded connection and resets source sequence', async () => {
  const fixture = createFixtureLiveMediaProvider();
  const session = await fixture.provider.open({ sessionId: 'reconnect-session' });
  const oldTransport = fixture.contexts[0]!;
  assert.equal(oldTransport.emit(state('initial', 'listening', 'turn-r', 10)), true);
  await session.reconnect();
  assert.equal(session.state.phase, 'reconnecting');
  assert.equal(session.state.connectionGeneration, 1);
  const newTransport = fixture.contexts[1]!;
  assert.equal(oldTransport.emit(state('stale', 'speaking', 'turn-r', 11)), false);
  assert.equal(newTransport.emit(state('resumed', 'listening', 'turn-r', 1)), true);
  assert.equal(session.state.phase, 'listening');
  assert.equal(session.state.sequence, 3);
});

test('turn cancellation reaches the adapter, clears the active turn, and rejects late transcript', async () => {
  const fixture = createFixtureLiveMediaProvider();
  const session = await fixture.provider.open({ sessionId: 'turn-cancel-session' });
  const events: string[] = [];
  session.subscribe(event => events.push(event.type));
  const transport = fixture.contexts[0]!;
  assert.equal(transport.emit(state('start-turn', 'listening', 'turn-x', 1)), true);
  assert.equal(await session.cancelTurn('turn-x', 'candidate ended'), true);
  assert.equal(session.state.phase, 'idle');
  assert.equal(session.state.turnId, undefined);
  assert.equal(await session.cancelTurn('turn-x'), false);
  assert.equal(transport.emit({
    type: 'transcript', eventId: 'late-transcript', turnId: 'turn-x', speakerId: 'candidate',
    text: 'late', final: true, startMs: 1, endMs: 2, timestampMs: 2,
  }), false);
  assert.deepEqual(events, ['state', 'turn-cancelled']);
  assert.deepEqual(fixture.calls, [{ operation: 'cancel', sessionId: session.id, turnId: 'turn-x' }]);
  await session.close();
});

test('closed session events and a prior session transport cannot mutate a later session', async () => {
  const fixture = createFixtureLiveMediaProvider();
  const first = await fixture.provider.open({ sessionId: 'first-session' });
  const oldTransport = fixture.contexts[0]!;
  await first.close();
  const second = await fixture.provider.open({ sessionId: 'second-session' });
  assert.equal(oldTransport.emit(state('after-close', 'listening', 'old-turn', 1)), false);
  assert.equal(second.state.phase, 'idle');
  assert.equal(fixture.contexts[1]!.sessionId, 'second-session');
  await second.close();
});

test('an already-aborted open request does not create a session', async () => {
  const fixture = createFixtureLiveMediaProvider();
  const signal = AbortSignal.abort('cancelled before open');
  await assert.rejects(fixture.provider.open({ signal }), /cancelled before open/);
  assert.equal(fixture.contexts.length, 0);
});
