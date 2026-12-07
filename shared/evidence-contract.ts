import { z } from 'zod';

const shortText = z.string().trim().min(1).max(200);
const sourceId = z.string().trim().min(1).max(200);
const quoteText = z.string().max(4000);

export const evidenceIdentitySchema = z.object({
  competencyId: shortText,
  itemId: shortText,
  difficultyId: shortText,
}).strict();
export type EvidenceIdentity = z.infer<typeof evidenceIdentitySchema>;

export const evidenceSourceKindSchema = z.enum(['candidate-answer', 'task-completion', 'assistant-assertion', 'other']);
export type EvidenceSourceKind = z.infer<typeof evidenceSourceKindSchema>;
export const evidenceAssistanceSchema = z.enum(['none', 'hint', 'worked-example', 'solution', 'unknown']);
export type EvidenceAssistance = z.infer<typeof evidenceAssistanceSchema>;
export const evidenceUncertaintySchema = z.enum(['none', 'low', 'medium', 'high']);
export type EvidenceUncertainty = z.infer<typeof evidenceUncertaintySchema>;

export const evidenceEvaluationSchema = z.discriminatedUnion('status', [
  z.object({
    status: z.literal('assessed'),
    outcome: z.enum(['demonstrated', 'not-demonstrated', 'inconclusive']),
    evaluator: shortText,
    modelVersion: shortText,
    rubricVersion: shortText,
  }).strict(),
  z.object({
    status: z.literal('not-assessed'),
    reason: z.string().trim().min(1).max(1000),
    evaluator: shortText.optional(),
    modelVersion: shortText.optional(),
    rubricVersion: shortText.optional(),
  }).strict(),
]);
export type EvidenceEvaluation = z.infer<typeof evidenceEvaluationSchema>;

const recordFields = {
  id: sourceId,
  idempotencyKey: sourceId,
  /** Distinguishes an independent assessment occasion from turns in one sitting. */
  assessmentGroupId: sourceId,
  payloadHash: z.string().regex(/^[a-f0-9]{64}$/),
  identity: evidenceIdentitySchema,
  sourceKind: evidenceSourceKindSchema,
  sourceIds: z.array(sourceId).min(1).max(20),
  candidateResponse: z.string().max(20000),
  candidateQuote: quoteText,
  assistance: evidenceAssistanceSchema,
  exposure: z.enum(['novel', 'repeated', 'unknown']).optional(),
  uncertainty: evidenceUncertaintySchema,
  evaluation: evidenceEvaluationSchema,
  at: z.string().min(1).max(80),
};

export const learnerObservationSchema = z.object({
  version: z.literal('learner-observation-v1'),
  ...recordFields,
  attemptId: sourceId.optional(),
  supersedesObservationIds: z.array(sourceId).max(100).optional(),
}).strict();
export type LearnerObservation = z.infer<typeof learnerObservationSchema>;

export const learnerAttemptSchema = z.object({
  version: z.literal('learner-attempt-v1'),
  ...recordFields,
  targetObservationId: sourceId.optional(),
  retestOfAttemptId: sourceId.optional(),
  remediationType: z.enum(['prerequisite', 'alternate-explanation', 'guided-practice', 'retest']).optional(),
}).strict();
export type LearnerAttempt = z.infer<typeof learnerAttemptSchema>;

export const learnerEvidenceBackupSchema = z.object({
  version: z.literal('learner-evidence-backup-v1'),
  observations: z.array(learnerObservationSchema).max(10000),
  attempts: z.array(learnerAttemptSchema).max(10000),
}).strict();
export type LearnerEvidenceBackup = z.infer<typeof learnerEvidenceBackupSchema>;

export const learnerCompetencyStateSchema = z.object({
  competencyId: shortText,
  difficultyId: shortText,
  mastery: z.enum(['supported', 'not-established']),
  distinctSupportedItems: z.number().int().nonnegative(),
  supportedObservationIds: z.array(sourceId),
  observationIds: z.array(sourceId),
  distinctSupportedGroups: z.number().int().nonnegative(),
}).strict();
export type LearnerCompetencyState = z.infer<typeof learnerCompetencyStateSchema>;

export const learnerStateSchema = z.object({
  version: z.literal('learner-state-v1'),
  rebuiltAt: z.string().min(1).max(80),
  competencies: z.array(learnerCompetencyStateSchema),
}).strict();
export type LearnerState = z.infer<typeof learnerStateSchema>;
