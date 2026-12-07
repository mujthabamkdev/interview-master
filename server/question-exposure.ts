import {createHash} from 'node:crypto';
import {z} from 'zod';
import type {FastifyInstance} from 'fastify';
import type {VaultStore} from './store.js';
import {questionCatalog} from '../shared/question-catalog.js';
import {catalogReferenceSchema,type TargetPacket} from '../shared/target-packets.js';

export const canonicalQuestion=(value:string)=>value.normalize('NFKC').toLocaleLowerCase('en-US').trim().replace(/\s+/g,' ');
const identity=(itemId:string,version:string,question:string)=>`catalog-exposure-${createHash('sha256').update(JSON.stringify([itemId,version,question])).digest('hex')}`;
export const catalogExposureSchema=z.object({id:z.string().max(100),itemId:z.string().min(1).max(200),contentVersion:z.string().min(1).max(100),question:z.string().min(1).max(6000),viewedAt:z.iso.datetime()}).strict().refine(item=>item.id===identity(item.itemId,item.contentVersion,item.question),{message:'Catalog exposure identity does not match its frozen source.'});
export const catalogExposuresSchema=z.array(catalogExposureSchema).max(5000).refine(items=>new Set(items.map(item=>item.id)).size===items.length,{message:'Duplicate catalog exposure identities.'});
export type CatalogExposure=z.infer<typeof catalogExposureSchema>;
export const catalogExposures=(store:VaultStore,owner:string)=>catalogExposuresSchema.parse(store.list(owner,'catalog-exposures'));
type PromptPacket=Pick<TargetPacket,'id'|'questions'|'favorites'|'contentHash'|'updatedAt'>;
const packetPrompts=(packet:PromptPacket)=>[
  ...packet.questions.map(item=>({itemId:item.catalogRef?.itemId??`packet:${packet.id}:${item.id}`,contentVersion:item.catalogRef?.contentVersion??packet.contentHash,question:item.text})),
  ...(packet.favorites??[]).map(item=>({itemId:item.itemId,contentVersion:item.contentVersion,question:item.text})),
];
// Saving/importing a prompt already exposes it. Freeze that fact separately so
// editing, archiving, or deleting its packet cannot restore novelty later.
export function recordPacketQuestionExposure(store:VaultStore,owner:string,packet:PromptPacket):void {
  const prior=catalogExposures(store,owner),viewedAt=packet.updatedAt;
  const additions=packetPrompts(packet).map(item=>({...item,id:identity(item.itemId,item.contentVersion,item.question),viewedAt})).filter(item=>!prior.some(saved=>saved.id===item.id));
  const unique=[...new Map([...prior,...additions].map(item=>[item.id,item])).values()];
  catalogExposuresSchema.parse(unique);
  for(const record of unique)if(!prior.some(saved=>saved.id===record.id))store.put(owner,'catalog-exposures',record.id,record);
}
export const catalogExposedQuestions=(store:VaultStore,owner:string)=>new Set([
  ...catalogExposures(store,owner).map(item=>canonicalQuestion(item.question)),
  // Compatibility for packets saved before the exposure collection existed.
  ...store.list<TargetPacket>(owner,'target-packets').flatMap(packet=>packetPrompts(packet).map(item=>canonicalQuestion(item.question))),
]);
export const catalogQuestionViewed=(store:VaultStore,owner:string,question:string)=>catalogExposedQuestions(store,owner).has(canonicalQuestion(question));

export function registerCatalogExposureRoutes(app:FastifyInstance,store:VaultStore):void {
  app.post('/api/practice/catalog-exposure',async request=>{
    const {items}=z.object({items:z.array(catalogReferenceSchema).min(1).max(100).refine(items=>new Set(items.map(item=>item.itemId)).size===items.length)}).strict().parse(request.body);
    const selected=items.map(ref=>{const item=questionCatalog.find(item=>item.itemId===ref.itemId&&item.contentVersion===ref.contentVersion);if(!item)throw Object.assign(new Error('Catalog content changed or is unavailable. Refresh before revealing questions.'),{statusCode:409});return item;});
    const prior=catalogExposures(store,request.ownerId),at=new Date().toISOString();
    const records=selected.map(item=>({id:identity(item.itemId,item.contentVersion,item.text),itemId:item.itemId,contentVersion:item.contentVersion,question:item.text,viewedAt:at}));
    const additions=records.filter(item=>!prior.some(saved=>saved.id===item.id));
    catalogExposuresSchema.parse([...prior,...additions]);
    store.transaction(()=>{for(const record of additions)store.put(request.ownerId,'catalog-exposures',record.id,record);});
    return {items:selected,exposure:'recorded'};
  });
  app.get('/api/practice/catalog-history',async request=>{
    const answered=new Set([
      ...store.list<{question:string;answer?:string}>(request.ownerId,'recall-checks').filter(item=>item.answer?.trim()).map(item=>canonicalQuestion(item.question)),
      ...store.list<{turns:{question:string;answer?:string;skipped?:boolean}[]}>(request.ownerId,'interviews').flatMap(session=>session.turns.filter(turn=>turn.answer?.trim()&&!turn.skipped).map(turn=>canonicalQuestion(turn.question))),
    ]);
    const exposed=catalogExposedQuestions(store,request.ownerId);
    return {viewedIds:questionCatalog.filter(item=>exposed.has(canonicalQuestion(item.text))).map(item=>item.itemId),attemptedIds:questionCatalog.filter(item=>answered.has(canonicalQuestion(item.text))).map(item=>item.itemId)};
  });
}
