import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import ts from 'typescript';

const source = readFileSync('src/app/app.component.ts', 'utf8');
const body = source.match(/async reviewNativeCall\(session: Session, action: 'review' \| 'cancel' \| 'status' = 'review'\): Promise<void> \{([\s\S]*?)\n  \}/)![1]!;
const javascript = ts.transpile(`async function review(session:any, action = 'review') {${body}}`, {target:ts.ScriptTarget.ES2022});
const review = new Function(`${javascript}; return review;`)();
function deferred() {
  let resolve!: (value:any) => void;
  const promise = new Promise<any>(done => { resolve = done; });
  return {promise, resolve};
}
function fixture() {
  const post = deferred(), status = deferred();
  const state:any = {
    accessToken:'owner', postCallReviewOperations:{}, terminalPostCallReviews:new Set(), postCallReviewBusyId:'', postCallReviewCompetencies:{},
    current:undefined, learningRefreshes:0,
    request(_path:string, options:any) { return options?.method === 'POST' ? post.promise : status.promise; },
    updateReportSession(saved:any) { this.current = saved; }, mapInterview(saved:any) { return saved; },
    async refreshLearningAfterCheck() { this.learningRefreshes++; }, errorText(error:Error) { return error.message; },
  };
  return {state, post, status, session:{id:'interview',postCallReview:{id:'initial',status:'not_requested'}}};
}
const result = (status:string) => ({id:'interview',postCallReview:{id:'running-review',status}});

test('delayed pending status cannot replace the terminal response for the same review', async () => {
  const f = fixture();
  const running = review.call(f.state, f.session);
  const refreshing = review.call(f.state, f.session, 'status');
  f.post.resolve(result('complete'));
  await running;
  assert.equal(f.state.current.postCallReview.status, 'complete');
  f.status.resolve(result('pending'));
  await refreshing;
  assert.equal(f.state.current.postCallReview.status, 'complete');
  assert.equal(f.state.learningRefreshes, 1);
});

test('pending status never clears the busy state owned by an evaluating request', async () => {
  const f = fixture();
  const running = review.call(f.state, f.session);
  const refreshing = review.call(f.state, f.session, 'status');
  f.status.resolve(result('pending'));
  await refreshing;
  assert.equal(f.state.postCallReviewBusyId, 'interview');
  f.post.resolve(result('failed'));
  await running;
  assert.equal(f.state.current.postCallReview.status, 'failed');
  assert.equal(f.state.postCallReviewBusyId, '');
});


test('review POST remains pending at 90 seconds while status and cancellation keep their normal timeout', async t => {
  const requestBody = source.match(/async request\(path: string, options: RequestInit = \{\}, format: 'json' \| 'wav' = 'json'\): Promise<any> \{([\s\S]*?)\n  \}/)![1]!;
  const compiled = ts.transpile(`async function request(path:string, options:any = {}, format = 'json') {${requestBody}}`, {target:ts.ScriptTarget.ES2022});
  const request = new Function(`${compiled}; return request;`)();
  t.mock.timers.enable({apis:['setTimeout']});
  const originalFetch = globalThis.fetch;
  let signal: AbortSignal | undefined;
  let finish!: (value:Response) => void;
  globalThis.fetch = (async (_url:unknown, options:any) => {
    signal = options.signal;
    return new Promise<Response>((resolve, reject) => {
      finish = resolve;
      signal!.addEventListener('abort', () => reject(new Error('aborted')), {once:true});
    });
  }) as typeof fetch;
  const state = {api:'http://synthetic.invalid',accessToken:'owner'};
  try {
    const pending = request.call(state, '/api/interviews/saved/review', {method:'POST'});
    t.mock.timers.tick(90_000);
    assert.equal(signal!.aborted, false);
    finish(new Response(JSON.stringify({status:'complete'}), {status:200}));
    assert.deepEqual(await pending, {status:'complete'});
    for (const [path, options] of [
      ['/api/interviews/saved/review', {}],
      ['/api/interviews/saved/review/cancel', {method:'POST'}],
    ] as const) {
      const short = request.call(state, path, options);
      const rejected = assert.rejects(short, /aborted/);
      t.mock.timers.tick(20_000);
      assert.equal(signal!.aborted, true);
      await rejected;
    }
  } finally { globalThis.fetch = originalFetch; }
});
