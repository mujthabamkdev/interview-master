import { z } from 'zod';
import type { Assessment } from './types.js';
import type { Competency } from './role-packs.js';

const evidenceSchema = z.object({
  quote: z.string().trim().min(3).max(1600),
  observation: z.string().trim().min(1).max(1200),
}).strict();

export const assessmentDimensionScoreSchema = z.object({
  dimensionId: z.string().trim().min(1).max(160),
  level: z.union([z.literal(0), z.literal(1), z.literal(2), z.literal(3)]),
  evidence: z.array(evidenceSchema).min(1).max(4),
  /** Added by the server from the versioned rubric; providers do not supply labels. */
  label: z.string().trim().min(1).max(200).optional(),
}).strict();

export const assessmentDimensionScoresSchema = z.array(assessmentDimensionScoreSchema).max(8);

export const anchoredRubricSchema = z.object({
  version: z.literal('anchored-v1'),
  dimensions: z.array(z.object({
    id: z.string().trim().min(1).max(160),
    label: z.string().trim().min(1).max(200),
    anchors: z.array(z.object({
      level: z.union([z.literal(0), z.literal(1), z.literal(2), z.literal(3)]),
      description: z.string().trim().min(1).max(1000),
    }).strict()).length(4),
  }).strict()).min(1).max(8),
}).strict().superRefine((rubric, context) => {
  if (new Set(rubric.dimensions.map(item => item.id)).size !== rubric.dimensions.length) {
    context.addIssue({ code: 'custom', path: ['dimensions'], message: 'Rubric dimension IDs must be unique.' });
  }
  for (const [index, dimension] of rubric.dimensions.entries()) {
    const levels = dimension.anchors.map(anchor => anchor.level);
    const expectedLevels = [0, 1, 2, 3] as const;
    if (new Set(levels).size !== expectedLevels.length || !expectedLevels.every(level => levels.includes(level))) {
      context.addIssue({ code: 'custom', path: ['dimensions', index, 'anchors'], message: 'Each dimension needs one anchor for levels zero through three.' });
    }
  }
});

/** Validate each authored dimension against exact answer text and derive feedback from rubric anchors. */
export function normalizeAnchoredAssessment(
  assessment: Assessment,
  rawRubric: Competency['rubric'] | unknown,
  answer: string,
): Assessment | undefined {
  const rubric = anchoredRubricSchema.safeParse(rawRubric);
  const dimensions = assessmentDimensionScoresSchema.safeParse(assessment.dimensionScores);
  if (!rubric.success || !dimensions.success || assessment.status !== 'assessed' || !answer.trim() || !assessment.confidence || assessment.confidence === 'low') return undefined;
  if (dimensions.data.length !== rubric.data.dimensions.length) return undefined;
  if (new Set(dimensions.data.map(item => item.dimensionId)).size !== dimensions.data.length) return undefined;

  let total = 0;
  const normalized = [];
  const evidence: Assessment['evidence'] = [];
  const strengths: string[] = [];
  const improvements: string[] = [];
  for (const dimension of rubric.data.dimensions) {
    const result = dimensions.data.find(item => item.dimensionId === dimension.id);
    const anchor = result && dimension.anchors.find(item => item.level === result.level);
    if (!result || !anchor || result.evidence.some(item => !answer.includes(item.quote))) return undefined;
    total += result.level;
    normalized.push({ ...result, label: dimension.label });
    evidence.push(...result.evidence);
    if (result.level >= 2) strengths.push(`${dimension.label}: ${anchor.description}`);
    if (result.level < 3) {
      const next = dimension.anchors.find(item => item.level === result.level + 1);
      if (next) improvements.push(`${dimension.label}: ${next.description}`);
    }
  }
  const uniqueEvidence = [...new Map(evidence.map(item => [`${item.quote}\u0000${item.observation}`, item])).values()];
  return {
    ...assessment,
    score: Math.round(total * 100 / (normalized.length * 3)),
    strengths,
    improvements,
    evidence: uniqueEvidence,
    rubricVersion: rubric.data.version,
    dimensionScores: normalized,
  };
}
