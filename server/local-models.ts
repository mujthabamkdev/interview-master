import { createHash, randomUUID } from 'node:crypto';
import { access, statfs } from 'node:fs/promises';
import { constants } from 'node:fs';
import { join, delimiter, isAbsolute } from 'node:path';
import { homedir, totalmem } from 'node:os';
import { spawn, type ChildProcess } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';
import { isRemoteDeployment } from './auth.js';
import type { LocalModelSetupStatus as Status } from '../shared/local-models.js';
import type { ProviderStatus } from '../shared/types.js';
const catalog = [{ id: 'qwen3:8b', name: 'Qwen3 8B', downloadBytes: 5200000000, minimumMemoryBytes: 12 * 1024 ** 3, quality: 'failed' as const, message: 'Qwen3 8B failed the interview quality checks. Experimental use only.' }];
// The eight-case production evaluation rejected this model's interview quality.
const modelQuality = (name: string): 'failed' | 'unverified' => name === 'qwen3:8b' ? 'failed' : 'unverified';
const endpoints = ['http://127.0.0.1:11434', 'http://127.0.0.1:11435'];
/** Preserve only OS runtime paths, never credentials, proxies, or preload hooks. */
export function ollamaEnvironment(env: NodeJS.ProcessEnv, home: string = homedir()): NodeJS.ProcessEnv {
    return {
        PATH: env.PATH, HOME: home, USERPROFILE: home,
        ...(env.SYSTEMROOT ? { SYSTEMROOT: env.SYSTEMROOT } : {}),
        ...(env.TEMP ? { TEMP: env.TEMP } : {}),
        ...(env.LOCALAPPDATA ? { LOCALAPPDATA: env.LOCALAPPDATA } : {}),
        OLLAMA_HOST: '127.0.0.1:11435', OLLAMA_NO_CLOUD: '1',
    };
}
export class LocalModels {
    private cachedStatus?: {
        until: number;
        promise: Promise<Status>;
    };
    private issued = new Map<string, {
        endpoint: string;
        name: string;
    }>();
    private job?: Status['job'];
    private task?: Promise<void>;
    private controller?: AbortController;
    private child?: ChildProcess;
    constructor(private fetcher: typeof fetch = fetch, private memory = totalmem, private startRuntime = (binary: string, env: NodeJS.ProcessEnv): ChildProcess => spawn(binary, ['serve'], { shell: false, stdio: 'ignore', env })) { }
    private enabled(env: NodeJS.ProcessEnv) { if (isRemoteDeployment(env))
        throw Error('Local models unavailable on remote deployments.'); }
    private async request(endpoint: string, path: string, body?: unknown, signal?: AbortSignal, timeout = 3000) { const response = await this.fetcher(endpoint + path, { method: body === undefined ? 'GET' : 'POST', redirect: 'error', headers: body === undefined ? undefined : { 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body), signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(timeout)]) : AbortSignal.timeout(timeout) }); if (!response.ok) {
        await response.body?.cancel();
        throw Error('Ollama request failed.');
    } return response; }
    private async json(endpoint: string, path: string, body?: unknown, signal?: AbortSignal, timeout?: number): Promise<any> { const response = await this.request(endpoint, path, body, signal, timeout), reader = response.body?.getReader(); if (!reader)
        throw Error('Empty response.'); let bytes = 0; const chunks: Uint8Array[] = []; try {
        while (true) {
            const part = await reader.read();
            if (part.done)
                break;
            bytes += part.value.length;
            if (bytes > 768 * 1024)
                throw Error('Response too large.');
            chunks.push(part.value);
        }
    }
    finally {
        await reader.cancel();
    } return JSON.parse(Buffer.concat(chunks).toString('utf8')); }
    private async local(endpoint: string, name: string, signal?: AbortSignal) { const info = await this.json(endpoint, '/api/show', { model: name }, signal); if (info.remote_host || info.remote_model || !Array.isArray(info.capabilities) || !info.capabilities.includes('completion'))
        throw Error('Not a local completion model.'); }
    private async discover(signal?: AbortSignal) { signal = signal ? AbortSignal.any([signal, AbortSignal.timeout(5000)]) : AbortSignal.timeout(5000); let running = false; const models: Status['models'] = []; for (const endpoint of endpoints) {
        try {
            const data = await this.json(endpoint, '/api/tags', undefined, signal);
            if (!Array.isArray(data.models))
                continue;
            running = true;
            for (let offset = 0; offset < Math.min(data.models.length, 64); offset += 4) {
                if (signal.aborted)
                    break;
                await Promise.all(data.models.slice(offset, offset + 4).map(async (model: any) => { if (typeof model.name !== 'string' || (!/^[A-Za-z0-9][A-Za-z0-9._:/-]{0,119}$/.test(model.name) || model.name.includes('://')) || /cloud/i.test(model.name) || !Number.isSafeInteger(model.size) || model.size <= 0)
                    return; try {
                    await this.local(endpoint, model.name, signal);
                }
                catch {
                    return;
                } const id = 'local-' + createHash('sha256').update(endpoint + '/' + model.name).digest('hex').slice(0, 24); this.issued.set(id, { endpoint, name: model.name }); models.push({ id, name: model.name, sizeBytes: model.size, quality: modelQuality(model.name) }); }));
            }
        }
        catch { /* stopped runtime */ }
    } return { running, models }; }
    private async binary(env: NodeJS.ProcessEnv) { for (const path of [...(env.PATH ?? '').split(delimiter).filter(isAbsolute).map(path => join(path, process.platform === 'win32' ? 'ollama.exe' : 'ollama')), '/opt/homebrew/bin/ollama', '/usr/local/bin/ollama', ...(process.platform === 'win32' && env.LOCALAPPDATA ? [join(env.LOCALAPPDATA, 'Programs', 'Ollama', 'ollama.exe')] : [])]) {
        try {
            await access(path, constants.X_OK);
            return path;
        }
        catch { /* next */ }
    } return undefined; }
    async status(env: NodeJS.ProcessEnv = process.env): Promise<Status> {
        this.enabled(env);
        if (!this.cachedStatus || this.cachedStatus.until <= Date.now()) {
            this.cachedStatus = { until: Date.now() + 2000, promise: this.readStatus(env) };
        }
        const entry = this.cachedStatus;
        const cached = await entry.promise;
        // A terminal setup transition invalidates even an in-flight discovery.
        if (this.cachedStatus !== entry) return this.status(env);
        return { ...cached, ...(this.job ? { job: { ...this.job } } : {}) };
    }
    private async readStatus(env: NodeJS.ProcessEnv): Promise<Status> { const { running, models } = await this.discover(); const runtime = running ? 'running' : !['darwin', 'linux', 'win32'].includes(process.platform) ? 'unsupported' : await this.binary(env) ? 'stopped' : 'missing'; return { runtime, message: running ? models.some(model => model.quality === 'failed') ? 'Runs on this computer. Qwen3 8B failed the interview quality checks; experimental use only.' : 'Runs on this computer. Interview quality is unverified.' : runtime === 'missing' ? 'Install Ollama, then return here.' : 'Set up a model to start the local runtime.', models, catalog: catalog.map(item => ({ ...item, installed: models.some(model => model.name === item.id) })), ...(this.job ? { job: { ...this.job } } : {}) }; }
    async provider(env: NodeJS.ProcessEnv = process.env): Promise<ProviderStatus> { if (isRemoteDeployment(env))
        return { id: 'local', name: 'Local models (Ollama)', installed: false, ready: false, message: 'Unavailable on remote deployments.', models: [] }; const status = await this.status(env); return { id: 'local', name: 'Local models (Ollama)', installed: status.runtime === 'running' || status.runtime === 'stopped', ready: status.models.length > 0, message: status.message, models: status.models.map(model => model.id) }; }
    async setup(modelId: string, env: NodeJS.ProcessEnv = process.env) { this.enabled(env); if (modelId !== catalog[0].id)
        throw Error('Choose a listed model.'); if (this.task)
        return this.status(env); this.controller = new AbortController(); const signal = this.controller.signal; const job: NonNullable<Status['job']> = this.job = { id: randomUUID(), modelId, state: 'starting', message: 'Checking local setup.' }; this.task = this.runSetup(job, signal, env).catch(error => { job.state = signal.aborted ? 'cancelled' : 'failed'; job.message = signal.aborted ? 'Setup cancelled. Retry to resume partial downloads.' : error instanceof HardwareError ? error.message : 'Setup failed. Check Ollama and disk space, then retry.'; }).finally(() => { this.cachedStatus = undefined; this.task = undefined; }); return this.status(env); }
    private async runSetup(job: NonNullable<Status['job']>, signal: AbortSignal, env: NodeJS.ProcessEnv) {
        const existing = await this.discover(signal);
        signal.throwIfAborted();
        if (existing.models.some(model => model.name === job.modelId)) {
            this.complete(job, existing.models.find(model => model.name === job.modelId)!.sizeBytes);
            return;
        }
        if (this.memory() < catalog[0].minimumMemoryBytes)
            throw new HardwareError('At least 12 GiB of RAM is required.');
        const endpoint = endpoints[1];
        if (!this.child) {
            const binary = await this.binary(env);
            if (!binary)
                throw Error('Install Ollama first.');
            let occupied = false;
            try {
                await this.json(endpoint, '/api/version');
                occupied = true;
            }
            catch { /* no runtime */ }
            if (occupied)
                throw Error('Managed runtime port occupied.');
            signal.throwIfAborted();
            const child = this.child = this.startRuntime(binary, ollamaEnvironment(env));
            child.on('error', () => { if (this.child === child)
                this.child = undefined; });
            child.on('exit', () => { if (this.child === child)
                this.child = undefined; });
            let ready = false;
            for (let i = 0; i < 40; i++) {
                signal.throwIfAborted();
                try {
                    await this.json(endpoint, '/api/version', undefined, signal);
                    ready = true;
                    break;
                }
                catch {
                    await delay(250, undefined, { signal });
                }
            }
            if (!ready || !this.child)
                throw Error('Runtime failed to start.');
        }
        // A stopped runtime cannot report models already stored on disk. Once
        // it is ready, rediscover before any registry request or disk reservation.
        const afterStart = await this.discover(signal);
        signal.throwIfAborted();
        const installed = afterStart.models.find(model => model.name === job.modelId);
        if (installed) {
            this.complete(job, installed.sizeBytes);
            return;
        }
        const disk = await statfs(homedir());
        if (disk.bavail * disk.bsize < catalog[0].downloadBytes * 2)
            throw new HardwareError('At least 10.4 GB of free disk space is required.');
        job.state = 'downloading';
        job.message = 'Downloading model to this computer.';
        const response = await this.request(endpoint, '/api/pull', { model: job.modelId, stream: true }, signal, 3600000), reader = response.body?.getReader();
        if (!reader)
            throw Error('Missing progress stream.');
        let pending = '', bytes = 0, success = false;
        const decoder = new TextDecoder();
        const layers = new Map<string, { completed: number; total: number }>();
        const accept = (line: string) => {
            if (!line.trim()) return;
            const event = JSON.parse(line);
            if (event.error) throw Error('Pull failed.');
            if (event.status === 'success') success = true;
            if (typeof event.status === 'string') job.message = event.status.slice(0, 160);
            const hasCompleted = Number.isSafeInteger(event.completed) && event.completed >= 0;
            const hasTotal = Number.isSafeInteger(event.total) && event.total >= 0;
            if (!hasCompleted && !hasTotal) return;
            const digest = typeof event.digest === 'string' ? event.digest : 'unspecified';
            if (digest.length > 256 || (!layers.has(digest) && layers.size >= 1024)) throw Error('Too many download layers.');
            const previous = layers.get(digest) ?? { completed: 0, total: 0 };
            const completed = Math.max(previous.completed, hasCompleted ? event.completed : 0);
            const total = Math.max(previous.total, hasTotal ? event.total : 0, completed);
            layers.set(digest, { completed, total });
            const aggregate = [...layers.values()].reduce((sum, layer) => ({ completed: sum.completed + layer.completed, total: sum.total + layer.total }), { completed: 0, total: 0 });
            if (!Number.isSafeInteger(aggregate.total)) throw Error('Invalid download size.');
            job.completedBytes = aggregate.completed;
            job.totalBytes = aggregate.total;
        };
        try {
            while (true) {
                signal.throwIfAborted();
                const part = await reader.read();
                if (part.done)
                    break;
                bytes += part.value.length;
                if (bytes > 16 * 1024 * 1024)
                    throw Error('Progress stream too large.');
                pending += decoder.decode(part.value, { stream: true });
                let newline;
                while ((newline = pending.indexOf('\n')) >= 0) {
                    if (newline > 65536)
                        throw Error('Progress line too large.');
                    accept(pending.slice(0, newline));
                    pending = pending.slice(newline + 1);
                }
                if (pending.length > 65536)
                    throw Error('Progress line too large.');
            }
            accept(pending + decoder.decode());
        }
        finally {
            await reader.cancel();
        }
        if (!success)
            throw Error('Pull ended before success.');
        job.state = 'verifying';
        job.message = 'Verifying local model.';
        const result = await this.discover(signal);
        signal.throwIfAborted();
        if (!result.models.some(model => model.name === job.modelId))
            throw Error('Downloaded model not verified.');
        // Protocol success and rediscovery prove all advertised layers finished.
        this.complete(job, job.totalBytes ?? result.models.find(model => model.name === job.modelId)!.sizeBytes);
    }
    private complete(job: NonNullable<Status['job']>, bytes: number) {
        this.cachedStatus = undefined;
        job.completedBytes = job.totalBytes = bytes;
        job.state = 'complete';
        job.message = modelQuality(job.modelId) === 'failed' ? 'Model installed. Qwen3 8B failed the interview quality checks; experimental use only.' : 'Model installed. Interview quality remains unverified.';
    }

    async cancel(env: NodeJS.ProcessEnv = process.env) { this.enabled(env); this.controller?.abort(); if (this.job && this.task) {
        this.job.state = 'cancelled';
        this.job.message = 'Setup cancelled. Retry to resume partial downloads.';
    } return this.status(env); }
    close() { this.controller?.abort(); this.child?.kill(); this.child = undefined; }
    async invoke(modelId: string | undefined, prompt: string, format: unknown, signal?: AbortSignal, env: NodeJS.ProcessEnv = process.env) { this.enabled(env); signal?.throwIfAborted(); if (!modelId || !this.issued.has(modelId))
        await this.discover(signal); const model = modelId ? this.issued.get(modelId) : undefined; if (!model)
        throw Error('Select an installed local model.'); await this.local(model.endpoint, model.name, signal); const response = await this.json(model.endpoint, '/api/chat', { model: model.name, messages: [{ role: 'user', content: prompt }], stream: false, format, think: false, options: { num_ctx: 8192, num_predict: 4096, temperature: 0.2 } }, signal, 120000); if (response.remote_host || response.remote_model || response.error || response.done !== true || typeof response.message?.content !== 'string')
        throw Error('Incomplete local response.'); return { value: JSON.parse(response.message.content) }; }
}
class HardwareError extends Error {
}
export const localModels = new LocalModels();
