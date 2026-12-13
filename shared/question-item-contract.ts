import { z } from 'zod';

const bounded=(max:number)=>z.string().trim().min(1).max(max);
const level=z.union([z.literal(0),z.literal(1),z.literal(2),z.literal(3)]);
/** Private author intent frozen for one selected item; never a calibrated scoring rubric. */
export const questionItemContractSchema=z.object({
  version:z.literal('question-item-v1'),promptIndex:z.number().int().min(0).max(1000),
  expectedObservableEvidence:z.array(bounded(2000)).min(1).max(12),
  intendedDifficulty:z.literal('applied'),difficultyCalibration:z.literal('not-calibrated'),
  safeFollowUpProbes:z.array(bounded(2000)).min(1).max(12),
  rubric:z.object({version:z.literal('authored-item-v1'),anchors:z.array(z.object({level,description:bounded(3000)}).strict()).length(4).refine(anchors=>anchors.every((anchor,index)=>anchor.level===index),'Anchors must contain levels 0–3 in order.')}).strict(),
  provenance:z.object({kind:z.literal('original'),license:z.literal('Apache-2.0'),sourceUrl:bounded(2000).url().refine(value=>{const url=new URL(value);return ['https:','http:'].includes(url.protocol)&&!url.username&&!url.password;},'Use an HTTP(S) source without credentials.'),sourceVersion:bounded(1000),sourceUse:z.literal('lesson-grounding-not-copied'),authoredAt:z.iso.date()}).strict(),
  review:z.object({status:z.literal('needs-domain-review'),reviewer:z.null(),reviewedAt:z.null(),repositoryCheckedAt:z.iso.date()}).strict(),
  knownLimits:z.array(bounded(2000)).min(1).max(12),
}).strict();
export type QuestionItemContract=z.infer<typeof questionItemContractSchema>;
