import { z } from 'zod';
const hash = z.string().regex(/^[a-f0-9]{64}$/);
export const resumeSegmentSchema = z.object({ start: z.number().int().nonnegative(), end: z.number().int().positive() }).strict();
export const resumeBaseSchema = z.object({ id: z.uuid(), text: z.string().min(1).max(60000), sourceHash: hash, createdAt: z.iso.datetime() }).strict();
export const resumeProposalInputSchema = z.object({ baseId: z.uuid(), targetPacketId: z.uuid(), expectedVersion: z.number().int().positive(), segments: z.array(resumeSegmentSchema).min(1).max(100) }).strict();
export const resumeProposalSchema = resumeProposalInputSchema.extend({ id: z.uuid(), text: z.string().min(1).max(60000), sourceHash: hash, contentHash: hash, status: z.enum(['proposed', 'approved', 'rejected']), createdAt: z.iso.datetime(), decidedAt: z.iso.datetime().optional() }).strict();
export const resumeRevisionStateSchema = z.object({ bases: z.array(resumeBaseSchema).max(50), proposals: z.array(resumeProposalSchema).max(200) }).strict().refine(state => new Set(state.bases.map(x => x.id)).size === state.bases.length && new Set(state.proposals.map(x => x.id)).size === state.proposals.length, 'Duplicate résumé identity.');
export type ResumeBase = z.infer<typeof resumeBaseSchema>;
export type ResumeProposal = z.infer<typeof resumeProposalSchema>;
export const resumeAttachmentSchema = z.object({base:resumeBaseSchema,proposal:resumeProposalSchema.extend({status:z.literal('approved')})}).strict().refine(({base,proposal})=>{try{return base.id===proposal.baseId&&base.sourceHash===proposal.sourceHash&&extractResumeSegments(base.text,proposal.segments)===proposal.text;}catch{return false;}},'Invalid frozen résumé source.');
/** Offsets use JavaScript UTF-16 indices; arbitrary rearrangements remain verbatim evidence. */
export function extractResumeSegments(text: string, segments: z.infer<typeof resumeSegmentSchema>[]): string {
  const checked = z.array(resumeSegmentSchema).min(1).max(100).parse(segments);
  const sorted = [...checked].sort((a,b) => a.start - b.start);
  for (let i = 0; i < sorted.length; i++) {
    const span = sorted[i]!;
    if (span.start >= span.end || span.end > text.length || (i && sorted[i-1]!.end > span.start)) throw new Error('Select nonoverlapping spans within the immutable base.');
    // Do not split surrogate pairs.
    for (const offset of [span.start, span.end]) if (offset > 0 && offset < text.length && /[\uD800-\uDBFF]/.test(text[offset-1]!) && /[\uDC00-\uDFFF]/.test(text[offset]!)) throw new Error('Select complete characters.');
  }
  const result = checked.map(span => text.slice(span.start, span.end)).join('\n');
  if (!result.trim() || result.length > 60000) throw new Error('Select résumé text within the size limit.');
  return result;
}
