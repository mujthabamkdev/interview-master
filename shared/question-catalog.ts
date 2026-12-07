import { rolePacks, type RolePack } from './role-packs.js';

export interface CatalogQuestion {
  itemId: string; contentVersion: string; text: string;
  roleId: string; role: string; competencyId: string; skill: string;
  round: 'screen'|'technical'|'behavioral'|'work_sample'; difficulty: 'unspecified';
  rubricVersion: string; sourceUrl: string; sourceVersion: string;
  reviewStatus: 'needs-domain-review'; license: 'Apache-2.0';
  reviewer: string; reviewedAt: string;
  aliases: string[];
}
const normalize=(value:string)=>value.normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]+/gu,' ').trim();
// A browser-safe revision label, not a security/integrity hash. Saved packets
// additionally freeze the text and protect the snapshot with their SHA-256 hash.
const revision=(value:string)=>{let hash=14695981039346656037n;for(const char of value){hash^=BigInt(char.codePointAt(0)!);hash=BigInt.asUintN(64,hash*1099511628211n);}return 'catalog-v1:'+hash.toString(16).padStart(16,'0');};
export function buildQuestionCatalog(packs:RolePack[]=rolePacks):CatalogQuestion[] {
  return packs.flatMap(pack=>pack.competencies.flatMap(skill=>skill.questionPrompts.map((text,index)=>({
    itemId:`${pack.id}:${skill.id}:prompt-${index+1}`,
    contentVersion:revision(JSON.stringify([text,skill.version,skill.rubric,skill.provenance,pack.review,pack.reviewedAt])),text,
    roleId:pack.id,role:pack.title,competencyId:skill.id,skill:skill.title,
    round:skill.stage==='hr'?'screen':skill.stage,difficulty:'unspecified' as const,
    rubricVersion:skill.rubric.version,sourceUrl:skill.provenance.sourceUrl,sourceVersion:skill.provenance.sourceVersion,
    reviewStatus:skill.provenance.reviewStatus,license:skill.provenance.license,
    reviewer:pack.review.reviewer,reviewedAt:pack.reviewedAt,
    aliases:[...pack.rolePatterns,...(['frontend-angular','backend','platform','data','quality-engineering'].includes(pack.id)?['software','software developer','software engineer','information technology','engineering']:[])],
  }))));
}
export const questionCatalog=buildQuestionCatalog();
export interface CatalogSearch {
  query?:string; roleId?:string; round?:string; difficulty?:string;
  attempted?:'all'|'attempted'|'unattempted'; attemptedIds?:readonly string[];
}
export function searchQuestionCatalog(options:CatalogSearch={},catalog:readonly CatalogQuestion[]=questionCatalog):CatalogQuestion[] {
  const terms=normalize((options.query??'').slice(0,300)).split(' ').filter(Boolean),attempted=new Set(options.attemptedIds??[]);
  return catalog.filter(item=>{
    if(options.roleId&&item.roleId!==options.roleId)return false;
    if(options.round&&item.round!==options.round)return false;
    if(options.difficulty&&item.difficulty!==options.difficulty)return false;
    if(options.attempted==='attempted'&&!attempted.has(item.itemId))return false;
    if(options.attempted==='unattempted'&&attempted.has(item.itemId))return false;
    const text=normalize([item.text,item.role,item.skill,...item.aliases].join(' '));
    return terms.every(term=>text.includes(term));
  });
}
export function catalogReferenceState(reference:{itemId:string;contentVersion:string},catalog:readonly CatalogQuestion[]=questionCatalog):'current'|'changed'|'removed' {
  const item=catalog.find(item=>item.itemId===reference.itemId);
  return !item?'removed':item.contentVersion===reference.contentVersion?'current':'changed';
}
