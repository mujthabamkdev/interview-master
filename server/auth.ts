import { randomBytes, randomUUID } from 'node:crypto';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { createClient } from '@supabase/supabase-js';
import { z } from 'zod';
import type { VaultStore } from './store.js';

declare module 'fastify' { interface FastifyRequest { ownerId: string } }
type Owner = { id: string; githubId?: string; email?: string };
type Session = { ownerId: string; expiresAt: number };
export function configureAuth(app: FastifyInstance, store: VaultStore, env: NodeJS.ProcessEnv) {
  const sessions = new Map<string, Session>();
  const supabaseUrl = env.SUPABASE_URL || '';
  const candidateKey = env.SUPABASE_ANON_KEY || '';
  let publicKey = candidateKey.startsWith('sb_publishable_');
  try { publicKey ||= JSON.parse(Buffer.from(candidateKey.split('.')[1] || '', 'base64url').toString('utf8')).role === 'anon'; } catch { /* Never expose a secret or unrecognized key. */ }
  const anonKey = publicKey ? candidateKey : '';
  const configured = Boolean(supabaseUrl && anonKey);
  const allowedEmails = (env.INTERVIEW_ALLOWED_EMAILS || '').split(',').map(x => x.trim().toLowerCase()).filter(Boolean);
  const owner = (): Owner => store.get<Owner>('_system', 'auth', 'owner') ?? store.put('_system', 'auth', 'owner', { id: randomUUID() });
  const sessionFor = (user: Owner) => {
    const accessToken = randomBytes(32).toString('base64url');
    const expiresAt = Date.now() + 12 * 60 * 60 * 1000;
    for (const [token, session] of sessions) if (session.expiresAt < Date.now()) sessions.delete(token);
    if (sessions.size > 100) sessions.delete(sessions.keys().next().value!);
    sessions.set(accessToken, { ownerId: user.id, expiresAt });
    return { accessToken, user: { id: user.id, name: 'Local owner' }, expiresAt: new Date(expiresAt).toISOString() };
  };
  app.decorateRequest('ownerId', '');
  app.addHook('onRequest', async (request, reply) => {
    const path = request.url.split('?')[0]!;
    if (!path.startsWith('/api/') || path === '/api/config' || path === '/api/health' || path === '/api/auth/local' || path === '/api/auth/github') return;
    const token = /^Bearer ([A-Za-z\d_-]+)$/.exec(request.headers.authorization || '')?.[1];
    const session = token && sessions.get(token);
    if (!session || session.expiresAt < Date.now()) return reply.code(401).send({ error: 'Sign in to your local companion first.' });
    request.ownerId = session.ownerId;
  });
  app.get('/api/config', async () => ({ localAuth: true, supabase: configured ? { url: supabaseUrl, anonKey } : null, githubEnabled: configured }));
  app.post('/api/auth/local', async () => sessionFor(owner()));
  app.post('/api/auth/github', async (request, reply) => {
    if (!configured) return reply.code(503).send({ error: 'GitHub sign-in is not configured. Local owner sign-in is available.' });
    const { accessToken } = z.object({ accessToken: z.string().min(20).max(12000) }).parse(request.body);
    const supabase = createClient(supabaseUrl, anonKey, { auth: { persistSession: false, autoRefreshToken: false } });
    const { data, error } = await supabase.auth.getUser(accessToken);
    if (error || !data.user || !data.user.identities?.some(i => i.provider === 'github')) return reply.code(401).send({ error: 'A valid Supabase GitHub session is required.' });
    const user = data.user;
    if (allowedEmails.length && (!user.email || !allowedEmails.includes(user.email.toLowerCase()) || !user.email_confirmed_at)) return reply.code(403).send({ error: 'This GitHub account is not allowed.' });
    const local = owner();
    if (local.githubId && local.githubId !== user.id) return reply.code(403).send({ error: 'This vault is bound to a different GitHub account.' });
    store.put('_system', 'auth', 'owner', { ...local, githubId: user.id, email: user.email });
    return sessionFor(local);
  });
  app.post('/api/auth/logout', async (request) => { const token = request.headers.authorization?.slice(7); if (token) sessions.delete(token); return { ok: true }; });
}

/** Reject DNS rebinding and cross-site browser requests before auth or parsing. */
export function configureLocalBoundary(app: FastifyInstance) {
  app.addHook('onRequest', async (request: FastifyRequest, reply) => {
    const rawHost = request.headers.host || '';
    if (!/^(127\.0\.0\.1|localhost)(:\d{1,5})?$/.test(rawHost)) return reply.code(403).send({ error: 'Only loopback hosts may use this companion.' });
    const origin = request.headers.origin;
    const allowed = new Set(['http://127.0.0.1:4200', 'http://localhost:4200', `http://${rawHost}`]);
    if (origin && !allowed.has(origin)) return reply.code(403).send({ error: 'This origin is not allowed.' });
    if (!origin && request.headers['sec-fetch-site'] === 'cross-site') return reply.code(403).send({ error: 'Cross-site requests are not allowed.' });
    reply.header('X-Content-Type-Options', 'nosniff').header('Referrer-Policy', 'no-referrer');
    if (request.url.startsWith('/api/')) reply.header('Cache-Control', 'no-store');
  });
}
