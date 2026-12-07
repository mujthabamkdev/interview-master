import { createHmac, randomBytes, randomUUID } from 'node:crypto';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { createClient } from '@supabase/supabase-js';
import { z } from 'zod';
import type { VaultStore } from './store.js';
import { LIVE_VOICE_PROTOCOL } from '../shared/live-voice.js';

declare module 'fastify' { interface FastifyRequest { ownerId: string; liveVoiceAuthorized?: () => boolean } }
type Owner = { id: string; githubId?: string; email?: string };
type Session = { ownerId: string; expiresAt: number };
export interface VerifiedSupabaseIdentity { id: string; email?: string; emailConfirmed: boolean; provider?: string; name?: string }
type VerifySupabaseToken = (token: string) => Promise<VerifiedSupabaseIdentity | undefined>;
export function isRemoteDeployment(env: NodeJS.ProcessEnv = process.env): boolean {
  return env.INTERVIEW_REMOTE_MODE === '1' || env.INTERVIEW_DEPLOYMENT === 'remote';
}

function configuredOrigins(env: NodeJS.ProcessEnv): string[] {
  return (env.INTERVIEW_ALLOWED_ORIGINS || env.INTERVIEW_WEB_ORIGIN || '').split(',').map(value => value.trim()).filter(Boolean);
}

/**
 * Fastify matches decoded URL paths, while request.url can still contain the
 * percent-encoded form during onRequest. Use the decoded pathname for security
 * decisions so an encoded `/api/` prefix cannot bypass authentication.
 */
export function normalizedRequestPath(request: FastifyRequest): string {
  const raw = request.url.split('?')[0] ?? '';
  try { return decodeURIComponent(raw); } catch { return raw; }
}

export function configureAuth(app: FastifyInstance, store: VaultStore, env: NodeJS.ProcessEnv, verifyToken?: VerifySupabaseToken) {
  const remote = isRemoteDeployment(env);
  const sessions = new Map<string, Session>();
  const supabaseUrl = env.SUPABASE_URL || '';
  const candidateKey = env.SUPABASE_ANON_KEY || '';
  let publicKey = candidateKey.startsWith('sb_publishable_');
  try { publicKey ||= JSON.parse(Buffer.from(candidateKey.split('.')[1] || '', 'base64url').toString('utf8')).role === 'anon'; } catch { /* Never expose a secret or unrecognized key. */ }
  const anonKey = publicKey ? candidateKey : '';
  const configured = Boolean(supabaseUrl && anonKey);
  if (remote && !configured) throw new Error('Remote deployment requires SUPABASE_URL and a public SUPABASE_ANON_KEY.');
  const allowedEmails = (env.INTERVIEW_ALLOWED_EMAILS || '').split(',').map(x => x.trim().toLowerCase()).filter(Boolean);
  const supabase = configured ? createClient(supabaseUrl, anonKey, { auth: { persistSession: false, autoRefreshToken: false } }) : undefined;
  const remoteOwnerSecret = remote ? (store.get<string>('_system', 'auth', 'remoteOwnerKey') ?? store.put('_system', 'auth', 'remoteOwnerKey', randomBytes(32).toString('base64'))) : '';
  const ownerIdFor = (identityId: string) => remote ? createHmac('sha256', Buffer.from(remoteOwnerSecret, 'base64')).update(identityId).digest('hex') : identityId;
  const verifiedIdentity: VerifySupabaseToken = verifyToken ?? (async token => {
    if (!supabase) return undefined;
    const { data, error } = await supabase.auth.getUser(token);
    const user = data.user;
    if (error || !user) return undefined;
    return { id: user.id, email: user.email, emailConfirmed: Boolean(user.email_confirmed_at), provider: user.identities?.find(identity => identity.provider === 'github')?.provider, name: user.user_metadata?.full_name };
  });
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
  app.decorateRequest('liveVoiceAuthorized');
  app.addHook('onRequest', async (request, reply) => {
    if (request.method === 'OPTIONS') return;
    const path = normalizedRequestPath(request);
    if (!path.startsWith('/api/') || path === '/api/config' || path === '/api/health' || path === '/api/auth/local' || path === '/api/auth/github') return;
    const bearer = /^Bearer\s+([A-Za-z\d._~-]+)$/.exec(request.headers.authorization || '')?.[1];
    // Browser WebSockets cannot set Authorization. Accept the local token as a
    // subprotocol offer on this upgrade only; the server selects the fixed protocol.
    const liveUpgrade = !remote && request.ws && ['/api/interviews/:id/live-voice', '/api/interviews/:id/candidate-activity'].includes(request.routeOptions.url ?? '');
    const voiceToken = liveUpgrade
      ? new RegExp(`^${LIVE_VOICE_PROTOCOL},\\s*auth\\.([A-Za-z0-9_-]{43})$`).exec(request.headers['sec-websocket-protocol'] || '')?.[1]
      : undefined;
    const token = bearer || voiceToken;
    if (remote) {
      if (!token || !supabase) return reply.code(401).send({ error: 'Sign in with GitHub to use the hosted workspace.' });
      const user = await verifiedIdentity(token);
      if (!user || user.provider !== 'github') return reply.code(401).send({ error: 'Your hosted sign-in is no longer valid.' });
      if (allowedEmails.length && (!user.email || !user.emailConfirmed || !allowedEmails.includes(user.email.toLowerCase()))) return reply.code(403).send({ error: 'This GitHub account is not allowed.' });
      request.ownerId = ownerIdFor(user.id);
      return;
    }
    const session = token && sessions.get(token);
    if (!session || session.expiresAt < Date.now()) return reply.code(401).send({ error: 'Sign in to your local companion first.' });
    request.ownerId = session.ownerId;
    if (liveUpgrade && token) request.liveVoiceAuthorized = () => sessions.has(token) && session.expiresAt >= Date.now();
  });
  app.get('/api/config', async () => ({ deployment: remote ? 'remote' : 'local', localAuth: !remote, supabase: configured ? { url: supabaseUrl, anonKey } : null, githubEnabled: configured }));
  app.post('/api/auth/local', async (_request, reply) => remote ? reply.code(404).send({ error: 'Local owner sign-in is unavailable on the hosted service.' }) : sessionFor(owner()));
  app.post('/api/auth/github', async (request, reply) => {
    if (!configured || !supabase) return reply.code(503).send({ error: 'GitHub sign-in is not configured. Local owner sign-in is available.' });
    const { accessToken } = z.object({ accessToken: z.string().min(20).max(12000) }).parse(request.body);
    const user = await verifiedIdentity(accessToken);
    if (!user || user.provider !== 'github') return reply.code(401).send({ error: 'A valid Supabase GitHub session is required.' });
    if (allowedEmails.length && (!user.email || !allowedEmails.includes(user.email.toLowerCase()) || !user.emailConfirmed)) return reply.code(403).send({ error: 'This GitHub account is not allowed.' });
    if (remote) return { accessToken, user: { id: user.id, name: user.name || user.email || 'GitHub account' } };
    const local = owner();
    if (local.githubId && local.githubId !== user.id) return reply.code(403).send({ error: 'This vault is bound to a different GitHub account.' });
    store.put('_system', 'auth', 'owner', { ...local, githubId: user.id, email: user.email });
    return sessionFor(local);
  });
  app.post('/api/auth/logout', async (request) => { if (!remote) { const token = request.headers.authorization?.slice(7); if (token) sessions.delete(token); } return { ok: true }; });
}

/** Reject DNS rebinding and cross-site browser requests before auth or parsing. */
export function configureLocalBoundary(app: FastifyInstance, env: NodeJS.ProcessEnv = process.env) {
  const remote = isRemoteDeployment(env);
  const origins = configuredOrigins(env);
  if (remote && !origins.length) throw new Error('Remote deployment requires INTERVIEW_ALLOWED_ORIGINS or INTERVIEW_WEB_ORIGIN.');
  app.addHook('onRequest', async (request: FastifyRequest, reply) => {
    const rawHost = request.headers.host || '';
    const origin = request.headers.origin;
    if (remote) {
      const allowedHost = (env.INTERVIEW_API_HOSTS || '').split(',').map(value => value.trim()).filter(Boolean);
      if (allowedHost.length && !allowedHost.includes(rawHost)) return reply.code(403).send({ error: 'This API host is not allowed.' });
      if (origin && !origins.includes(origin)) return reply.code(403).send({ error: 'This origin is not allowed.' });
      if (origin) reply.header('Access-Control-Allow-Origin', origin).header('Vary', 'Origin');
      reply.header('Access-Control-Allow-Methods', 'GET,POST,PUT,DELETE,OPTIONS').header('Access-Control-Allow-Headers', 'Authorization,Content-Type');
      if (request.method === 'OPTIONS') return reply.code(204).send();
    } else if (!/^(127\.0\.0\.1|localhost)(:\d{1,5})?$/.test(rawHost)) return reply.code(403).send({ error: 'Only loopback hosts may use this companion.' });
    const allowed = new Set(['http://127.0.0.1:4200', 'http://localhost:4200', `http://${rawHost}`]);
    if (!remote && origin && !allowed.has(origin)) return reply.code(403).send({ error: 'This origin is not allowed.' });
    if (!origin && request.headers['sec-fetch-site'] === 'cross-site') return reply.code(403).send({ error: 'Cross-site requests are not allowed.' });
    reply.header('X-Content-Type-Options', 'nosniff').header('Referrer-Policy', 'no-referrer');
    if (normalizedRequestPath(request).startsWith('/api/')) reply.header('Cache-Control', 'no-store');
  });
}
