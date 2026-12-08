import { test } from 'node:test';
import assert from 'node:assert/strict';
import { LocalModels } from '../server/local-models.js';
import { PRACTICE_LANGUAGE_PROMPT } from '../shared/practice-language.js';
const env = { INTERVIEW_DEPLOYMENT: 'local', PATH: '' };
const response = (value: unknown) => new Response(JSON.stringify(value));
function fixture(show: unknown = { capabilities: ['completion'] }) { const calls: {
    url: string;
    init: RequestInit;
}[] = []; const service = new LocalModels((async (url, init) => { calls.push({ url: String(url), init: init! }); if (String(url).endsWith('/api/tags'))
    return response({ models: [{ name: 'qwen3:8b', size: 5200000000 }, { name: 'bad:cloud', size: 1 }, { name: 'https://evil', size: 1 }] }); if (String(url).endsWith('/api/show'))
    return response(show); return response({ done: true, message: { content: '{"hello":"world"}' } }); }) as typeof fetch); return { service, calls }; }
test('remote mode never probes runtime or starts setup', async () => { const { service, calls } = fixture(); const remote = { INTERVIEW_REMOTE_MODE: '1' }; assert.equal((await service.provider(remote)).ready, false); await assert.rejects(service.status(remote)); await assert.rejects(service.setup('qwen3:8b', remote)); await assert.rejects(service.invoke('id', 'prompt', {}, undefined, remote)); assert.equal(calls.length, 0); });
test('discovery only issues IDs for proven local completion models', async () => { for (const show of [{ remote_host: 'ollama.com', capabilities: ['completion'] }, { remote_model: 'remote', capabilities: ['completion'] }, { capabilities: ['embedding'] }]) {
    assert.equal((await fixture(show).service.status(env)).models.length, 0);
} const { service } = fixture(); const status = await service.status(env); assert.equal(status.models.length, 2); assert.match(status.models[0].id, /^local-[a-f0-9]{24}$/); assert.equal(status.models[0].quality, 'failed'); });
test('inference uses fixed loopback JSON schema request and rechecks local nature', async () => { const { service, calls } = fixture(); const status = await service.status(env); const result = await service.invoke(status.models[0].id, 'production prompt', { type: 'object' }, undefined, env); assert.deepEqual(result.value, { hello: 'world' }); const chat = calls.at(-1)!; assert.equal(chat.url, 'http://127.0.0.1:11434/api/chat'); assert.equal(chat.init.redirect, 'error'); assert.deepEqual(chat.init.headers, { 'Content-Type': 'application/json' }); const body = JSON.parse(chat.init.body as string); assert.equal(body.think, false); assert.equal(body.stream, false); assert.deepEqual(body.format, { type: 'object' }); assert.equal(body.options.num_ctx, 8192); assert.ok(calls.at(-2)!.url.endsWith('/api/show')); await assert.rejects(service.invoke('https://evil', 'prompt', {}, undefined, env)); });
test('caller cancellation and incomplete output fail without accepting an assessment', async () => { const { service } = fixture(); const id = (await service.status(env)).models[0].id; await assert.rejects(service.invoke(id, 'prompt', {}, AbortSignal.abort(), env)); const broken = new LocalModels((async (url) => response(String(url).endsWith('/api/tags') ? { models: [{ name: 'qwen3:8b', size: 1 }] } : String(url).endsWith('/api/show') ? { capabilities: ['completion'] } : { done: false, message: { content: '{}' } })) as typeof fetch); await assert.rejects(broken.invoke((await broken.status(env)).models[0].id, 'prompt', {}, undefined, env)); });
test('setup rejects arbitrary model text and treats existing installation idempotently', async () => { const { service } = fixture(); await assert.rejects(service.setup('https://example.com/model', env)); await service.setup('qwen3:8b', env); for (let i = 0; i < 10; i++) {
    await new Promise(resolve => setImmediate(resolve));
    if ((await service.status(env)).job?.state === 'complete')
        break;
} assert.equal((await service.status(env)).job?.state, 'complete'); });
test('hardware prerequisite failure is visible and retry creates a new job', async () => { const service = new LocalModels((async () => response({ models: [] })) as typeof fetch, () => 1); await service.setup('qwen3:8b', env); await new Promise(resolve => setImmediate(resolve)); const first = (await service.status(env)).job!; assert.equal(first.state, 'failed'); assert.match(first.message, /RAM/); await service.setup('qwen3:8b', env); await new Promise(resolve => setImmediate(resolve)); assert.notEqual((await service.status(env)).job!.id, first.id); });
test('pull job requires protocol success and rediscovery, retry is idempotent while active', async () => {
    let installed = false, pulls = 0;
    const service = new LocalModels((async (url) => { const path = String(url); if (path.endsWith('/api/tags'))
        return response({ models: installed ? [{ name: 'qwen3:8b', size: 5200000000 }] : [] }); if (path.endsWith('/api/show'))
        return response({ capabilities: ['completion'] }); if (path.endsWith('/api/pull')) {
        pulls++;
        installed = true;
        return new Response('{"status":"pulling","total":5200000000,"completed":42}\n{"status":"success"}\n');
    } throw Error('unexpected endpoint'); }) as typeof fetch);
    // Stand in for a runtime owned by this instance; never spawn a real process.
    (service as any).child = { kill() { } };
    await service.setup('qwen3:8b', env);
    await service.setup('qwen3:8b', env);
    for (let i = 0; i < 50; i++) {
        await new Promise(resolve => setTimeout(resolve, 2));
        if ((await service.status(env)).job?.state === 'complete')
            break;
    }
    const job = (await service.status(env)).job!;
    assert.equal(job.state, 'complete');
    assert.equal(job.completedBytes, 5200000000);
    assert.equal(job.totalBytes, 5200000000);
    assert.equal(pulls, 1);
    service.close();
});
test('truncated pull is failed; cancellation aborts the active stream', async () => {
    for (const cancel of [false, true]) {
        let pullStarted!: () => void;
        const started = new Promise<void>(resolve => pullStarted = resolve);
        const service = new LocalModels((async (url, init) => { if (String(url).endsWith('/api/tags'))
            return response({ models: [] }); if (String(url).endsWith('/api/pull')) {
            pullStarted();
            if (!cancel)
                return new Response('{"status":"pulling"}\n');
            return new Response(new ReadableStream({ start(controller) { init?.signal?.addEventListener('abort', () => controller.error(Error('aborted')), { once: true }); } }));
        } throw Error('unexpected'); }) as typeof fetch);
        (service as any).child = { kill() { } };
        await service.setup('qwen3:8b', env);
        await started;
        if (cancel)
            await service.cancel(env);
        for (let i = 0; i < 50; i++) {
            await new Promise(resolve => setTimeout(resolve, 2));
            if (['failed', 'cancelled'].includes((await service.status(env)).job!.state))
                break;
        }
        assert.equal((await service.status(env)).job!.state, cancel ? 'cancelled' : 'failed');
        service.close();
    }
});

test('multiple pull digests aggregate monotonically and completion refreshes cached model discovery', async () => {
    let installed = false;
    let stream!: ReadableStreamDefaultController<Uint8Array>;
    let beginPull!: () => void;
    const started = new Promise<void>(resolve => beginPull = resolve);
    const service = new LocalModels((async url => {
        if (String(url).endsWith('/api/tags')) return response({ models: installed ? [{ name: 'qwen3:8b', size: 5225374983 }] : [] });
        if (String(url).endsWith('/api/show')) return response({ capabilities: ['completion'] });
        if (String(url).endsWith('/api/pull')) {
            return new Response(new ReadableStream<Uint8Array>({ start(controller) { stream = controller; beginPull(); } }));
        }
        throw Error('Unexpected endpoint');
    }) as typeof fetch);
    (service as any).child = { kill() {} };
    assert.equal((await service.status(env)).models.length, 0);
    await service.setup('qwen3:8b', env);
    await started;
    const send = async (event: unknown) => {
        stream.enqueue(new TextEncoder().encode(JSON.stringify(event) + '\n'));
        await new Promise(resolve => setImmediate(resolve));
        return (await service.status(env)).job!;
    };
    let job = await send({ status: 'pulling', digest: 'sha256:big', total: 5225374496, completed: 5225374496 });
    assert.equal(job.completedBytes, 5225374496);
    job = await send({ status: 'pulling', digest: 'sha256:small', total: 487 });
    assert.equal(job.completedBytes, 5225374496);
    assert.equal(job.totalBytes, 5225374983);
    job = await send({ status: 'pulling', digest: 'sha256:big', total: 1, completed: 1 });
    assert.equal(job.completedBytes, 5225374496);
    assert.equal(job.totalBytes, 5225374983);
    job = await send({ status: 'pulling', digest: 'sha256:small', total: 487, completed: 487 });
    assert.equal(job.completedBytes, job.totalBytes);
    installed = true;
    await send({ status: 'success' });
    stream.close();
    await new Promise(resolve => setImmediate(resolve));
    const completed = await service.status(env);
    assert.equal(completed.job!.state, 'complete');
    assert.equal(completed.job!.completedBytes, 5225374983);
    assert.equal(completed.job!.totalBytes, 5225374983);
    assert.equal(completed.models.length, 2);
    assert.equal(completed.catalog[0].installed, true);
    service.close();
});

test('local opening schema fixes only known no-answer fields and leaves other providers and later turns unchanged', async () => {
    const { providerTesting: p } = await import('../server/providers.js');
    const local = p.interviewSchemaFor({ provider: 'local', turns: [] }) as any;
    const assessment = local.properties.assessment.properties;
    assert.deepEqual(local.properties.done.enum, [false]);
    assert.deepEqual(local.properties.interviewerAction.enum, ['ask']);
    assert.deepEqual(assessment.status.enum, ['not_assessed']);
    assert.deepEqual(assessment.score, { type: 'null' });
    assert.deepEqual(assessment.confidence, { type: 'null' });
    for (const key of ['strengths', 'improvements', 'evidence']) assert.equal(assessment[key].maxItems, 0);
    assert.deepEqual(assessment.dimensionScores, { type: 'null' });
    assert.deepEqual(assessment.nextExercise.enum, ['']);
    assert.deepEqual(assessment.rubricVersion.enum, ['interview-v1']);
    assert.deepEqual(assessment.reason.enum, ['No answer submitted.']);
    assert.equal(assessment.reason.minLength, 1);
    assert.deepEqual(local.properties.question, p.schema.properties.question);
    assert.ok(Object.isFrozen(assessment.reason.enum));
    for (const provider of ['codex', 'claude', 'opencode', 'antigravity'] as const) assert.equal(p.interviewSchemaFor({ provider, turns: [] }), p.schema);
    assert.equal(p.interviewSchemaFor({ provider: 'local', turns: [{ id: 'turn', at: '', question: 'Why?' }] }), p.schema);
});
test('local opening uses the production prompt and rejects unsupported assessment through the production validator', async t => {
    const { localModels } = await import('../server/local-models.js');
    const { generateTurn, providerTesting: p } = await import('../server/providers.js');
    const input = { provider: 'local' as const, model: 'local-fixture', profile: { name: 'Candidate', role: 'Engineer', experience: '3 years', employer: '', stack: ['TypeScript'], markets: [], goal: 'Practice', targetDate: '', weeklyHours: 3, gaps: [], projects: ['Queue service'], confirmed: true }, round: 'technical' as const, mode: 'learn' as const, turns: [] };
    const opening = { question: 'How do you prevent duplicate processing in a queue?', interviewerAction: 'ask', done: false, assessment: { status: 'not_assessed', score: null, confidence: null, strengths: [], improvements: [], evidence: [], dimensionScores: null, nextExercise: '', rubricVersion: 'interview-v1', reason: 'No answer submitted.' } };
    let prompt: string | undefined, schema: unknown;
    const invoke = t.mock.method(localModels, 'invoke', async (_model, text, format) => { prompt = text; schema = format; return { value: opening }; });
    const result = await generateTurn(input);
    assert.equal(prompt, `${PRACTICE_LANGUAGE_PROMPT}\n${p.promptFor(input)}`);
    assert.equal(schema, p.interviewSchemaFor(input));
    assert.equal(result.question, opening.question);
    assert.equal(result.assessment.status, 'not_assessed');
    invoke.mock.mockImplementation(async () => ({ value: { ...opening, assessment: { ...opening.assessment, reason: null } } }));
    await assert.rejects(generateTurn(input));
});
test('managed runtime environment retains Windows paths while excluding credentials and hooks', async () => {
    const { ollamaEnvironment } = await import('../server/local-models.js');
    const child = ollamaEnvironment({ PATH: 'safe-path', SYSTEMROOT: 'C:\\Windows', TEMP: 'C:\\Temp', LOCALAPPDATA: 'C:\\Users\\Learner\\AppData\\Local', USERPROFILE: 'wrong', OLLAMA_HOST: 'https://evil', OLLAMA_NO_CLOUD: '0', OPENAI_API_KEY: 'secret', NODE_OPTIONS: '--require evil', HTTPS_PROXY: 'https://evil' }, 'C:\\Users\\Learner');
    assert.equal(child.HOME, 'C:\\Users\\Learner');
    assert.equal(child.USERPROFILE, child.HOME);
    assert.equal(child.SYSTEMROOT, 'C:\\Windows');
    assert.equal(child.TEMP, 'C:\\Temp');
    assert.equal(child.LOCALAPPDATA, 'C:\\Users\\Learner\\AppData\\Local');
    assert.equal(child.OLLAMA_HOST, '127.0.0.1:11435');
    assert.equal(child.OLLAMA_NO_CLOUD, '1');
    assert.equal(child.OPENAI_API_KEY, undefined);
    assert.equal(child.NODE_OPTIONS, undefined);
    assert.equal(child.HTTPS_PROXY, undefined);
});
test('discovery reuses verified namespaced local models but rejects URLs and remote models', async () => {
    const service = new LocalModels((async (url, init) => {
        if (String(url).endsWith('/api/tags')) return response({ models: ['learner/model:tag', 'hf.co/org/model:Q4_K_M', 'https://evil/model', 'namespace/cloud-model:tag', 'learner/remote:tag'].map(name => ({ name, size: 100 })) });
        const model = JSON.parse(init!.body as string).model;
        return response({ capabilities: ['completion'], ...(model === 'learner/remote:tag' ? { remote_host: 'ollama.com' } : {}) });
    }) as typeof fetch);
    const models = (await service.status(env)).models;
    assert.deepEqual([...new Set(models.map(model => model.name))].sort(), ['hf.co/org/model:Q4_K_M', 'learner/model:tag']);
    await assert.rejects(service.setup('learner/model:tag', env));
});

test('starting a stopped managed runtime reuses an on-disk model without a registry pull', async t => {
    const { EventEmitter } = await import('node:events');
    let started = false, ready = false, launches = 0, pulls = 0;
    const child = Object.assign(new EventEmitter(), { kill() {} });
    const service = new LocalModels((async url => {
        if (String(url).endsWith('/api/version')) {
            if (!started) throw Error('Runtime stopped');
            ready = true;
            return response({ version: 'fixture' });
        }
        if (String(url).endsWith('/api/tags')) return response({ models: ready ? [{ name: 'qwen3:8b', size: 5225374983 }] : [] });
        if (String(url).endsWith('/api/show')) return response({ capabilities: ['completion'] });
        if (String(url).endsWith('/api/pull')) { pulls++; throw Error('Offline: registry unavailable'); }
        throw Error('Unexpected endpoint');
    }) as typeof fetch, () => 24 * 1024 ** 3, (_binary, childEnv) => {
        launches++;
        assert.equal(childEnv.OLLAMA_NO_CLOUD, '1');
        assert.equal(childEnv.OLLAMA_HOST, '127.0.0.1:11435');
        started = true;
        return child as unknown as import('node:child_process').ChildProcess;
    });
    t.mock.method(service as any, 'binary', async () => '/fixture/ollama');
    assert.equal((await service.status(env)).models.length, 0);
    await service.setup('qwen3:8b', env);
    for (let i = 0; i < 50; i++) {
        await new Promise(resolve => setImmediate(resolve));
        if ((await service.status(env)).job?.state === 'complete') break;
    }
    const status = await service.status(env);
    assert.equal(status.job!.state, 'complete');
    assert.equal(status.job!.completedBytes, 5225374983);
    assert.equal(status.models.length, 2);
    assert.equal(launches, 1);
    assert.equal(pulls, 0);
    service.close();
});

test('known failed Qwen3 quality is disclosed on both runtimes and catalog while other models remain unverified', async () => {
    const service = new LocalModels((async url => response(String(url).endsWith('/api/tags')
        ? { models: [{ name: 'qwen3:8b', size: 5200000000 }, { name: 'learner/model:tag', size: 100 }] }
        : { capabilities: ['completion'] })) as typeof fetch);
    const status = await service.status(env);
    const qwen = status.models.filter(model => model.name === 'qwen3:8b');
    assert.equal(qwen.length, 2);
    assert.ok(qwen.every(model => model.quality === 'failed'));
    assert.ok(status.models.filter(model => model.name === 'learner/model:tag').every(model => model.quality === 'unverified'));
    assert.equal(status.catalog[0].quality, 'failed');
    assert.match(status.catalog[0].message!, /failed.*quality checks/);
    assert.match(status.message, /failed.*quality checks/);
    // Quality disclosure does not silently disable explicitly selected inference.
    assert.equal((await service.provider(env)).ready, true);
    await service.setup('qwen3:8b', env);
    await new Promise(resolve => setImmediate(resolve));
    assert.match((await service.status(env)).job!.message, /failed.*quality checks/);
});
