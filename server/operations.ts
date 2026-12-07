import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { performance } from 'node:perf_hooks';
import { ProviderError } from './providers.js';

export const journeyEvents=['setup-completed','first-question','session-completed','session-resumed','speech-permission-failed','transcription-failed','answer-retry','correction-started','retest-attempt'] as const;
export type JourneyEvent=typeof journeyEvents[number];
const emptyJourney=():Record<JourneyEvent,number>=>Object.fromEntries(journeyEvents.map(event=>[event,0])) as Record<JourneyEvent,number>;
const stages = new Set(['interview-opening', 'interview-turn', 'coaching', 'diagnostic', 'assessment', 'media']);
const providers = new Set(['codex', 'claude', 'opencode', 'antigravity', 'local']);
const increment = (value: number, amount = 1) => Math.min(Number.MAX_SAFE_INTEGER, value + amount);
interface Bucket {
  stage: string; provider: string; modelResolution: 'declared-unverified'|'unresolved-default';
  requests: number; succeeded: number; failed: number; timedOut: number; cancelled: number; rejected: number;
  totalLatencyMs: number; maxLatencyMs: number; usageReported: number; usageUnknown: number;
  inputTokens: number; outputTokens: number;
}
interface OwnerState { buckets: Map<string, Bucket>; active: number; failedAssessments: number; planChanges: number; mediaFailures: number; expiresAt: number; journey:Record<JourneyEvent,number> }
export interface OperationsOptions { maxConcurrent?: number; timeoutMs?: number; maxOwners?: number; retentionMs?: number }

/** Process-local, bounded metadata only. No disk, network, automatic alerts or provisioning. */
export function createOperationsMonitor(options: OperationsOptions = {}) {
  const maxConcurrent = options.maxConcurrent ?? 2, timeoutMs = options.timeoutMs ?? 90_000, maxOwners = options.maxOwners ?? 128, retentionMs = options.retentionMs ?? 86_400_000;
  for (const [name, value, max] of [['maxConcurrent',maxConcurrent,32],['timeoutMs',timeoutMs,90_000],['maxOwners',maxOwners,1024],['retentionMs',retentionMs,86_400_000]] as const) {
    if (!Number.isSafeInteger(value) || value < 1 || value > max) throw new Error(`Invalid operations ${name}.`);
  }
  const owners = new Map<string, OwnerState>();
  let active = 0;
  let expiryTimer:ReturnType<typeof setTimeout>|undefined;
  function scheduleExpiry(){
    clearTimeout(expiryTimer);
    const deadlines=[...owners.values()].filter(state=>state.active===0).map(state=>state.expiresAt);
    if(!deadlines.length){expiryTimer=undefined;return;}
    expiryTimer=setTimeout(()=>{expire();scheduleExpiry();},Math.max(1,Math.min(...deadlines)-Date.now()));expiryTimer.unref();
  }
  function expire() { for(const [owner,state] of owners) if(state.active===0 && state.expiresAt<=Date.now())owners.delete(owner); }
  function stateFor(owner: string): OwnerState {
    expire();
    let state = owners.get(owner);
    if (state) return state;
    if (owners.size >= maxOwners) {
      const disposable = [...owners].find(([, candidate]) => candidate.active === 0);
      if (disposable) owners.delete(disposable[0]);
      else throw new ProviderError('BUSY', 'Local monitoring capacity is busy. Wait and retry.');
    }
    state = { journey:emptyJourney(), buckets: new Map(), active: 0, failedAssessments: 0, planChanges: 0, mediaFailures: 0, expiresAt: Date.now()+retentionMs }; owners.set(owner, state); scheduleExpiry(); return state;
  }
  function bucketFor(state: OwnerState, stage: string, provider: string, model?: string): Bucket {
    const safeStage = stages.has(stage) ? stage : 'other', safeProvider = providers.has(provider) ? provider : 'other';
    const modelResolution = model ? 'declared-unverified' : 'unresolved-default';
    const key = `${safeStage}:${safeProvider}:${modelResolution}`;
    let bucket = state.buckets.get(key);
    if (!bucket) {
      bucket = {stage:safeStage,provider:safeProvider,modelResolution,requests:0,succeeded:0,failed:0,timedOut:0,cancelled:0,rejected:0,totalLatencyMs:0,maxLatencyMs:0,usageReported:0,usageUnknown:0,inputTokens:0,outputTokens:0};
      state.buckets.set(key,bucket);
    }
    return bucket;
  }
  async function run<T>(owner: string, stage: string, provider: string, model: string|undefined, operation: (signal: AbortSignal) => Promise<T>, signal?: AbortSignal): Promise<T> {
    const state = stateFor(owner), bucket = bucketFor(state,stage,provider,model);
    bucket.requests = increment(bucket.requests);
    if (active >= maxConcurrent) { bucket.rejected = increment(bucket.rejected); throw new ProviderError('BUSY','Local inference capacity is busy. Wait for an active request to finish.'); }
    if (signal?.aborted) { bucket.cancelled = increment(bucket.cancelled); throw new ProviderError('CANCELLED','The operation was cancelled.'); }
    active++; state.active++;
    const controller = new AbortController(), started = performance.now();
    let settled = false, timer: ReturnType<typeof setTimeout>|undefined;
    let interrupt: (error: ProviderError) => void = () => {};
    const interrupted = new Promise<never>((_, reject) => { interrupt = reject; });
    const stop = (code: 'TIMEOUT'|'CANCELLED') => {
      if (settled) return;
      controller.abort();
      interrupt(new ProviderError(code,code === 'TIMEOUT' ? 'The operation exceeded the local time limit. Retry when capacity is available.' : 'The operation was cancelled.'));
    };
    const onAbort = () => stop('CANCELLED');
    signal?.addEventListener('abort',onAbort,{once:true});
    const pending = Promise.resolve().then(() => {
      if (controller.signal.aborted) throw new ProviderError('CANCELLED','The operation was cancelled.');
      return operation(controller.signal);
    });
    // Keep the slot until the underlying work actually exits, including providers ignoring abort.
    void pending.then(() => {active--;state.active--;expire();scheduleExpiry();}, () => {active--;state.active--;expire();scheduleExpiry();});
    timer = setTimeout(() => stop('TIMEOUT'),timeoutMs);
    try {
      const result = await Promise.race([pending,interrupted]);
      bucket.succeeded = increment(bucket.succeeded);
      const usage = result && typeof result === 'object' && 'usage' in result ? (result as {usage?:{inputTokens?:unknown;outputTokens?:unknown}}).usage : undefined;
      const valid = (value: unknown): value is number => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
      if (usage && (valid(usage.inputTokens) || valid(usage.outputTokens))) {
        bucket.usageReported = increment(bucket.usageReported);
        if(valid(usage.inputTokens))bucket.inputTokens=increment(bucket.inputTokens,usage.inputTokens);
        if(valid(usage.outputTokens))bucket.outputTokens=increment(bucket.outputTokens,usage.outputTokens);
        // Partial usage is incomplete, never an assertion of zero missing tokens.
        if(!valid(usage.inputTokens)||!valid(usage.outputTokens))bucket.usageUnknown=increment(bucket.usageUnknown);
      } else bucket.usageUnknown = increment(bucket.usageUnknown);
      return result;
    } catch (error) {
      bucket.failed = increment(bucket.failed); bucket.usageUnknown = increment(bucket.usageUnknown);
      if(error instanceof ProviderError && error.code === 'TIMEOUT')bucket.timedOut=increment(bucket.timedOut);
      if(error instanceof ProviderError && error.code === 'CANCELLED')bucket.cancelled=increment(bucket.cancelled);
      throw error;
    } finally {
      settled=true;clearTimeout(timer);signal?.removeEventListener('abort',onAbort);
      const latency=Math.max(0,Math.round(performance.now()-started));
      bucket.totalLatencyMs=increment(bucket.totalLatencyMs,latency);bucket.maxLatencyMs=Math.max(bucket.maxLatencyMs,latency);
    }
  }
  function snapshot(owner: string) {
    expire();
    const state=owners.get(owner), buckets=[...(state?.buckets.values()??[])].map(bucket=>({...bucket}));
    const alerts: string[]=[];
    if(buckets.some(bucket=>bucket.rejected>0))alerts.push('capacity-rejected');
    if(buckets.some(bucket=>bucket.timedOut>0))alerts.push('operation-timeout');
    if(buckets.some(bucket=>bucket.failed>=3))alerts.push('repeated-operation-failure');
    if(buckets.some(bucket=>bucket.maxLatencyMs>=30_000))alerts.push('slow-operation');
    if((state?.failedAssessments??0)>=3)alerts.push('repeated-assessment-failure');
    if((state?.planChanges??0)>=5)alerts.push('frequent-plan-change');
    if((state?.mediaFailures??0)>=3)alerts.push('repeated-media-failure');
    return {version:'local-operations-v1',retention:'process-memory-only',retentionMs,expiresAt:state?new Date(state.expiresAt).toISOString():null,journey:{...(state?.journey??emptyJourney())},journeyCalculation:'Each accepted enum signal increments one occurrence for this owner; retries/repeated visits can count more than once. Counts are not unique people, verified outcomes or learning gains. No interview content or study outcomes are collected.',calculation:'Counters accumulate per owner until fixed expiry; active work retains its slot until exit. Inactive records may be evicted earlier at capacity.',active:state?.active??0,limits:{maxConcurrent,timeoutMs,maxOwners},buckets,events:{failedAssessments:state?.failedAssessments??0,planChanges:state?.planChanges??0,mediaFailures:state?.mediaFailures??0},alerts,providerVersion:'unverified',capacity:'Local concurrency limits only; cloud account tier, quota and billing are not checked.',usage:'Reported tokens only; unknown or partial usage is explicit. No price or cost estimate.',quality:'Synthetic contract checks do not establish model quality or authorize rollout.'};
  }
  /** Semantic events do not increment inference requests, latency or token usage. */
  function note(owner: string, event: 'failed-assessment'|'plan-changed'|'media-failed'|JourneyEvent): boolean {
    if(!['failed-assessment','plan-changed','media-failed',...journeyEvents].includes(event))return false;
    let state: OwnerState;
    try {state=stateFor(owner);} catch {return false;}
    if(event==='failed-assessment')state.failedAssessments=increment(state.failedAssessments);
    if(event==='plan-changed')state.planChanges=increment(state.planChanges);
    if(event==='media-failed')state.mediaFailures=increment(state.mediaFailures);
    if((journeyEvents as readonly string[]).includes(event)){const journeyEvent=event as JourneyEvent;state.journey[journeyEvent]=increment(state.journey[journeyEvent]);}
    return true;
  }
  return {run,snapshot,note,clear(owner:string){owners.delete(owner);scheduleExpiry();}};
}
export type OperationsMonitor = ReturnType<typeof createOperationsMonitor>;
/** Register after the application's existing authentication boundary. */
export async function registerOperationsRoutes(app: FastifyInstance, monitor: OperationsMonitor) {
  app.post('/api/operations/events',async(request,reply)=>{
    if(!request.ownerId)return reply.code(401).send({error:'Sign in to record a quality signal.'});
    const parsed=z.object({event:z.enum(journeyEvents)}).strict().safeParse(request.body);
    if(!parsed.success)return reply.code(400).send({error:'Choose one supported quality signal without interview content.'});
    if(!monitor.note(request.ownerId,parsed.data.event))return reply.code(429).send({error:'Local quality counters are unavailable. Continue without recording the signal.'});
    return {ok:true};
  });
  app.get('/api/operations',async(request,reply)=>{
    if(!request.ownerId)return reply.code(401).send({error:'Sign in to view operations.'});
    return monitor.snapshot(request.ownerId);
  });
}
