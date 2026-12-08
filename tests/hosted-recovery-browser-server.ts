// Local remote-mode browser fixture. Supabase identities are synthetic and
// verified in-process; no provider credentials or network calls are used.
import { buildApp } from '../server/index.js';
import { VaultStore } from '../server/store.js';
import type { ProviderId, ProviderStatus } from '../shared/types.js';

const store = new VaultStore(':memory:', Buffer.alloc(32, 31));
const port = Number(process.env.HOSTED_RECOVERY_BROWSER_PORT || 4338);
const names: Record<ProviderId, string> = {
  codex: 'Codex', claude: 'Claude Code', opencode: 'OpenCode', antigravity: 'Antigravity', local: 'Offline model',
};
const statuses: ProviderStatus[] = (Object.keys(names) as ProviderId[]).map(id => ({
  id, name: names[id], installed: true, ready: id === 'codex',
  message: 'Synthetic hosted recovery browser fixture; no model calls.', models: [],
}));
const identities = new Map([
  ['synthetic-github-account-a-access-token', { id: 'browser-user-a', email: 'a@example.test' }],
  ['synthetic-github-account-b-access-token', { id: 'browser-user-b', email: 'b@example.test' }],
]);
const env = {
  NODE_ENV: 'test', INTERVIEW_REMOTE_MODE: '1',
  SUPABASE_URL: 'https://authfixture.invalid', SUPABASE_ANON_KEY: 'sb_publishable_browser_fixture',
  INTERVIEW_ALLOWED_ORIGINS: `http://127.0.0.1:${port}`,
  INTERVIEW_ALLOWED_EMAILS: 'a@example.test,b@example.test',
};

const app = await buildApp({
  store,
  env,
  providerStatuses: async () => statuses,
  providerCheck: async id => statuses.find(status => status.id === id)!,
  verifySupabaseToken: async token => {
    const identity = identities.get(token);
    return identity ? { ...identity, emailConfirmed: true, provider: 'github' } : undefined;
  },
  generate: async () => { throw new Error('Model invocation is forbidden in the hosted recovery fixture.'); },
  coach: async () => { throw new Error('Model invocation is forbidden in the hosted recovery fixture.'); },
});

await app.listen({ host: '127.0.0.1', port });
console.log('HOSTED_RECOVERY_BROWSER_READY');
process.on('SIGTERM', () => void app.close().then(() => { store.close(); process.exit(); }));
