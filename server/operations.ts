import type { FastifyInstance } from 'fastify';
import { performance } from 'node:perf_hooks';
import { ProviderError } from './providers.js';

const stages = new Set(['interview-opening', 'interview-turn', 'coaching', 'diagnostic', 'assessment', 'media']);
const providers = new Set(['codex', 'claude', 'opencode', 'antigravity', 'local']);
const increment = (value: number, amount = 1) => Math.min(Number.MAX_SAFE_INTEGER, value + amount);
interface Bucket {
  stage: string; provider: string; modelResolution: 'declared-unverified'|'unresolved-default';
  requests: number; succeeded: number; failed: number; timedOut: number; cancelled: number; rejected: number;
  totalLatencyMs: number; maxLatencyMs: number; usageReported: number; usageUnknown: number;
  inputTokens: number; outputTokens: number;
}
interface OwnerState { buckets: Map<string, Bucket>; active: number; failedAssessments: number; planChanges: number; mediaFailures: number }
export interface OperationsOptions { maxConcurrent?: number; timeoutMs?: number; maxOwners?: number }

/** Process-local, bounded metadata only. No disk, network, automatic alerts or provisioning. */
export function createOperationsMonitor(options: OperationsOptions = {}) {
  const maxConcurrent = options.maxConcurrent ?? 2, timeoutMs = options.timeoutMs ?? 90_000, maxOwners = options.maxOwners ?? 128;
  for (const [name, value, max] of [['maxConcurrent',maxConcurrent,32],['timeoutMs',timeoutMs,90_000],['maxOwners',maxOwners,1024]] as const) {
    if (!Number.isSafeInteger(value) || value < 1 || value > max) throw new Error(`Invalid operations ${name}.`);
  }
  const owners = new Map<string, OwnerState>();
  let active = 0;
  function stateFor(owner: string): OwnerState {
    let state = owners.get(owner);
    if (state) return state;
    if (owners.size >= maxOwners) {
      const disposable = [...owners].find(([, candidate]) => candidate.active === 0);
      if (disposable) owners.delete(disposable[0]);
      else throw new ProviderError('BUSY', 'Local monitoring capacity is busy. Wait and retry.');
    }
    state = { buckets: new Map(), active: 0, failedAssessments: 0, planChanges: 0, mediaFailures: 0 }; owners.set(owner, state); return state;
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
    void pending.then(() => {active--;state.active--;}, () => {active--;state.active--;});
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
    const state=owners.get(owner), buckets=[...(state?.buckets.values()??[])].map(bucket=>({...bucket}));
    const alerts: string[]=[];
    if(buckets.some(bucket=>bucket.rejected>0))alerts.push('capacity-rejected');
    if(buckets.some(bucket=>bucket.timedOut>0))alerts.push('operation-timeout');
    if(buckets.some(bucket=>bucket.failed>=3))alerts.push('repeated-operation-failure');
    if(buckets.some(bucket=>bucket.maxLatencyMs>=30_000))alerts.push('slow-operation');
    if((state?.failedAssessments??0)>=3)alerts.push('repeated-assessment-failure');
    if((state?.planChanges??0)>=5)alerts.push('frequent-plan-change');
    if((state?.mediaFailures??0)>=3)alerts.push('repeated-media-failure');
    return {version:'local-operations-v1',retention:'process-memory-only',active:state?.active??0,limits:{maxConcurrent,timeoutMs,maxOwners},buckets,events:{failedAssessments:state?.failedAssessments??0,planChanges:state?.planChanges??0,mediaFailures:state?.mediaFailures??0},alerts,providerVersion:'unverified',capacity:'Local concurrency limits only; cloud account tier, quota and billing are not checked.',usage:'Reported tokens only; unknown or partial usage is explicit. No price or cost estimate.',quality:'Synthetic contract checks do not establish model quality or authorize rollout.'};
  }
  /** Semantic events do not increment inference requests, latency or token usage. */
  function note(owner: string, event: 'failed-assessment'|'plan-changed'|'media-failed'): boolean {
    if(!['failed-assessment','plan-changed','media-failed'].includes(event))return false;
    let state: OwnerState;
    try {state=stateFor(owner);} catch {return false;}
    if(event==='failed-assessment')state.failedAssessments=increment(state.failedAssessments);
    if(event==='plan-changed')state.planChanges=increment(state.planChanges);
    if(event==='media-failed')state.mediaFailures=increment(state.mediaFailures);
    return true;
  }
  return {run,snapshot,note,clear(owner:string){owners.delete(owner);}};
}
export type OperationsMonitor = ReturnType<typeof createOperationsMonitor>;
/** Register after the application's existing authentication boundary. */
export async function registerOperationsRoutes(app: FastifyInstance, monitor: OperationsMonitor) {
  app.get('/api/operations',async(request,reply)=>{
    if(!request.ownerId)return reply.code(401).send({error:'Sign in to view operations.'});
    return monitor.snapshot(request.ownerId);
  });
}
