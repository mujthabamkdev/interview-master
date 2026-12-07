import { createHash, randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { extractResumeSegments, resumeBaseSchema, resumeProposalInputSchema, resumeProposalSchema, resumeRevisionStateSchema, type ResumeBase, type ResumeProposal } from '../shared/resume-revisions.js';
import type { Profile } from '../shared/types.js';
import type { VaultStore } from './store.js';
const fail = (message: string, statusCode = 409): never => { throw Object.assign(new Error(message), { statusCode }); };
export const resumeTextHash = (text: string) => createHash('sha256').update(text).digest('hex');
const baseCollection = 'resume-bases', proposalCollection = 'resume-proposals';
function validate(state: z.infer<typeof resumeRevisionStateSchema>) {
  for (const base of state.bases) if (resumeTextHash(base.text) !== base.sourceHash) fail('Résumé base integrity check failed.', 400);
  for (const item of state.proposals) {
    const base = state.bases.find(base => base.id === item.baseId);
    if (!base || base.sourceHash !== item.sourceHash || extractResumeSegments(base.text, item.segments) !== item.text || resumeTextHash(item.text) !== item.contentHash || (item.status === 'proposed' ? !!item.decidedAt : !item.decidedAt)) fail('Résumé revision provenance check failed.', 400);
  }
  return state;
}
export const exportResumeRevisions = (store: VaultStore, owner: string) => validate(resumeRevisionStateSchema.parse({ bases: store.list(owner, baseCollection), proposals: store.list(owner, proposalCollection) }));
export function importResumeRevisions(store: VaultStore, owner: string, raw: unknown) {
  const incoming = validate(resumeRevisionStateSchema.parse(raw)), current = exportResumeRevisions(store, owner);
  for (const kind of ['bases','proposals'] as const) for (const item of incoming[kind]) {
    const prior = current[kind].find(saved => saved.id === item.id);
    if (prior && JSON.stringify(prior) !== JSON.stringify(item)) fail('Conflicting immutable résumé identity.', 400);
  }
  validate(resumeRevisionStateSchema.parse({ bases: [...current.bases,...incoming.bases.filter(x => !current.bases.some(y => y.id === x.id))], proposals: [...current.proposals,...incoming.proposals.filter(x => !current.proposals.some(y => y.id === x.id))] }));
  store.transaction(() => {
    for (const item of incoming.bases) store.put(owner,baseCollection,item.id,item);
    for (const item of incoming.proposals) store.put(owner,proposalCollection,item.id,item);
  });
}
export function resolveApprovedResume(store: VaultStore, owner: string, id: string, targetPacketId?: string): ResumeProposal {
  const state = exportResumeRevisions(store,owner), item = state.proposals.find(item => item.id === id);
  if (!item || item.status !== 'approved' || (targetPacketId && item.targetPacketId !== targetPacketId)) fail('Choose an approved résumé revision for this target packet.',404);
  return structuredClone(item!);
}
function packet(store: VaultStore, owner: string, id: string, version: number) {
  const found = store.get<{version:number;archivedAt?:string}>(owner,'target-packets',id);
  if (!found) fail('Target packet not found.',404);
  if (found!.archivedAt || found!.version !== version) fail('Target packet changed or is archived. Review it before proposing or approving.');
}
export async function registerResumeRevisionRoutes(app: FastifyInstance, store: VaultStore) {
  const idOf = (params:unknown) => z.object({id:z.uuid()}).strict().parse(params).id;
  app.get('/api/resume-revisions',async req => exportResumeRevisions(store,req.ownerId));
  app.post('/api/resume-revisions/bases',async req => {
    const input = z.object({expectedSourceHash:z.string().regex(/^[a-f0-9]{64}$/)}).strict().parse(req.body);
    const profile = store.get<Profile>(req.ownerId,'profile','main');
    if (!profile?.confirmed || !profile.resumeText?.trim()) fail('Confirm a profile with parsed résumé text first.');
    const text = profile!.resumeText!;
    if (resumeTextHash(text) !== input.expectedSourceHash) fail('Profile résumé changed. Review the current source before saving.');
    if (exportResumeRevisions(store,req.ownerId).bases.length >= 50) fail('Remove an unused base before adding another.');
    const base = resumeBaseSchema.parse({id:randomUUID(),text,sourceHash:input.expectedSourceHash,createdAt:new Date().toISOString()});
    return store.put(req.ownerId,baseCollection,base.id,base);
  });
  app.post('/api/resume-revisions/proposals',async req => {
    const input = resumeProposalInputSchema.parse(req.body), state = exportResumeRevisions(store,req.ownerId);
    packet(store,req.ownerId,input.targetPacketId,input.expectedVersion);
    const base = state.bases.find(base => base.id === input.baseId);
    if (!base) fail('Résumé base not found.',404);
    if (state.proposals.length >= 200) fail('Remove an unused proposal before adding another.');
    let text: string; try { text = extractResumeSegments(base!.text,input.segments); } catch { return fail('Select valid nonoverlapping source spans.',400); }
    const proposal = resumeProposalSchema.parse({...input,id:randomUUID(),text,sourceHash:base!.sourceHash,contentHash:resumeTextHash(text),status:'proposed',createdAt:new Date().toISOString()});
    return store.put(req.ownerId,proposalCollection,proposal.id,proposal);
  });
  for (const action of ['approve','reject'] as const) app.post(`/api/resume-revisions/proposals/:id/${action}`,async req => {
    (action === 'approve' ? z.object({consent:z.literal(true)}).strict() : z.object({}).strict()).parse(req.body);
    const id = idOf(req.params), item = exportResumeRevisions(store,req.ownerId).proposals.find(item => item.id === id);
    if (!item) fail('Résumé proposal not found.',404);
    if (item!.status !== 'proposed') fail('This decision is final. Create a new proposal.');
    if (action === 'approve') packet(store,req.ownerId,item!.targetPacketId,item!.expectedVersion);
    return store.put(req.ownerId,proposalCollection,id,{...item,status:action === 'approve' ? 'approved' : 'rejected',decidedAt:new Date().toISOString()});
  });
  app.get('/api/resume-revisions/proposals/:id/export',async (req,reply) => reply.type('text/plain; charset=utf-8').send(resolveApprovedResume(store,req.ownerId,idOf(req.params)).text));
  app.delete('/api/resume-revisions/proposals/:id',async req => {
    const id = idOf(req.params);
    // Only current library attachments block deletion; historical snapshots remain independent.
    if (store.list<{resumeRevisionId?:string}>(req.ownerId,'target-packets').some(item => item.resumeRevisionId === id)) fail('Detach this résumé revision from its target packet before deleting.');
    store.delete(req.ownerId,proposalCollection,id);return {ok:true};
  });
  app.delete('/api/resume-revisions/bases/:id',async req => {
    const id = idOf(req.params);
    if (exportResumeRevisions(store,req.ownerId).proposals.some(item => item.baseId === id)) fail('Delete this base’s proposals before deleting the base.');
    store.delete(req.ownerId,baseCollection,id);return {ok:true};
  });
}
