import { createHash } from 'node:crypto';
import { z } from 'zod';
import {
  learnerAttemptSchema,
  learnerEvidenceBackupSchema,
  learnerObservationSchema,
  learnerStateSchema,
  type LearnerAttempt,
  type LearnerEvidenceBackup,
  type LearnerObservation,
  type LearnerState,
} from '../shared/evidence-contract.js';
import type { VaultStore } from './store.js';

const KIND_OBSERVATIONS = 'learner-observations';
const KIND_ATTEMPTS = 'learner-attempts';
const KIND_STATE = 'learner-state';
const MAX_RECORDS = 10000;

const observationInputSchema = z.object({
  idempotencyKey: z.string().trim().min(1).max(200),
  assessmentGroupId: learnerObservationSchema.shape.assessmentGroupId,
  identity: learnerObservationSchema.shape.identity,
  sourceKind: learnerObservationSchema.shape.sourceKind,
  sourceIds: learnerObservationSchema.shape.sourceIds,
  candidateResponse: learnerObservationSchema.shape.candidateResponse,
  candidateQuote: learnerObservationSchema.shape.candidateQuote,
  assistance: learnerObservationSchema.shape.assistance,
  exposure: learnerObservationSchema.shape.exposure,
  uncertainty: learnerObservationSchema.shape.uncertainty,
  evaluation: learnerObservationSchema.shape.evaluation,
  attemptId: learnerObservationSchema.shape.attemptId,
  supersedesObservationIds: learnerObservationSchema.shape.supersedesObservationIds,
  at: z.string().min(1).max(80).optional(),
}).strict();
const attemptInputSchema = z.object({
  idempotencyKey: z.string().trim().min(1).max(200),
  assessmentGroupId: learnerAttemptSchema.shape.assessmentGroupId,
  identity: learnerAttemptSchema.shape.identity,
  sourceKind: learnerAttemptSchema.shape.sourceKind,
  sourceIds: learnerAttemptSchema.shape.sourceIds,
  candidateResponse: learnerAttemptSchema.shape.candidateResponse,
  candidateQuote: learnerAttemptSchema.shape.candidateQuote,
  assistance: learnerAttemptSchema.shape.assistance,
  exposure: learnerAttemptSchema.shape.exposure,
  uncertainty: learnerAttemptSchema.shape.uncertainty,
  evaluation: learnerAttemptSchema.shape.evaluation,
  targetObservationId: learnerAttemptSchema.shape.targetObservationId,
  retestOfAttemptId: learnerAttemptSchema.shape.retestOfAttemptId,
  remediationType: learnerAttemptSchema.shape.remediationType,
  at: z.string().min(1).max(80).optional(),
}).strict();

export type NewLearnerObservation = z.input<typeof observationInputSchema>;
export type NewLearnerAttempt = z.input<typeof attemptInputSchema>;

export class EvidenceConflictError extends Error {
  readonly statusCode = 409;
  constructor(message: string) { super(message); this.name = 'EvidenceConflictError'; }
}

const sha256 = (value: string) => createHash('sha256').update(value).digest('hex');
function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (value && typeof value === 'object') {
    return `{${Object.entries(value).sort(([a], [b]) => a.localeCompare(b)).map(([key, item]) => `${JSON.stringify(key)}:${canonical(item)}`).join(',')}}`;
  }
  return JSON.stringify(value);
}
function semanticPayload(value: object): Record<string, unknown> {
  const { at: _at, ...payload } = value as Record<string, unknown>;
  delete payload.version;
  delete payload.id;
  delete payload.payloadHash;
  return payload;
}
function generatedId(prefix: string, idempotencyKey: string) { return `${prefix}-${sha256(idempotencyKey).slice(0, 48)}`; }
function verifyQuote(record: Pick<LearnerObservation, 'sourceKind' | 'candidateResponse' | 'candidateQuote' | 'evaluation'>): void {
  if (record.sourceKind !== 'candidate-answer') return;
  if (record.evaluation.status === 'assessed' && (!record.candidateResponse.trim() || !record.candidateQuote.trim())) {
    throw new EvidenceConflictError('Assessed candidate evidence must include a quote found in the submitted answer.');
  }
  if (record.candidateQuote.trim() && (!record.candidateResponse.trim() || !record.candidateResponse.includes(record.candidateQuote))) {
    throw new EvidenceConflictError('Candidate evidence quotes must be found in the submitted answer.');
  }
}
function sameIdentity(a: LearnerAttempt | LearnerObservation, b: LearnerAttempt | LearnerObservation): boolean {
  return a.identity.competencyId === b.identity.competencyId && a.identity.itemId === b.identity.itemId && a.identity.difficultyId === b.identity.difficultyId;
}
function sameProvenance(a: LearnerAttempt | LearnerObservation, b: LearnerAttempt | LearnerObservation): boolean {
  return sameIdentity(a, b) && a.assessmentGroupId === b.assessmentGroupId && a.sourceKind === b.sourceKind && canonical(a.sourceIds) === canonical(b.sourceIds)
    && a.candidateResponse === b.candidateResponse && a.candidateQuote === b.candidateQuote
    && a.assistance === b.assistance && a.exposure === b.exposure && a.uncertainty === b.uncertainty;
}
function assertOwner(owner: string) {
  if (typeof owner !== 'string' || !owner.trim() || owner.length > 200) throw new Error('A valid evidence owner is required.');
}
function validateObservation(record: LearnerObservation) {
  verifyQuote(record);
}
function validateAttempt(record: LearnerAttempt) {
  verifyQuote(record);
  if (record.remediationType && record.remediationType !== 'retest' && !record.targetObservationId) {
    throw new EvidenceConflictError('A remediation attempt must identify its target observation.');
  }
  if (record.remediationType === 'retest' && !record.retestOfAttemptId) {
    throw new EvidenceConflictError('A retest must identify the attempt it follows.');
  }
}

/** Placeholder identities cannot establish comparable assessment support. */
export function resolvedIdentity(value: string | undefined): boolean {
  return Boolean(value?.trim() && !/(?:unresolved|unknown|default|unspecified)/i.test(value));
}

/** Only independently assessed, certain candidate answers with quoted support qualify. */
export function supportsMasteryEvidence(observation: LearnerObservation): boolean {
  const parsed = learnerObservationSchema.parse(observation);
  return parsed.sourceKind === 'candidate-answer'
    && parsed.candidateResponse.includes(parsed.candidateQuote)
    && parsed.candidateQuote.trim().length > 0
    && parsed.evaluation.status === 'assessed'
    && parsed.evaluation.outcome === 'demonstrated'
    && [parsed.evaluation.evaluator, parsed.evaluation.modelVersion, parsed.evaluation.rubricVersion].every(resolvedIdentity)
    && parsed.assistance === 'none'
    && parsed.exposure === 'novel'
    && parsed.uncertainty === 'none';
}

function findByKey<T extends { idempotencyKey: string; payloadHash: string }>(records: T[], key: string, hash: string): T | undefined {
  const old = records.find(record => record.idempotencyKey === key);
  if (old && old.payloadHash !== hash) throw new EvidenceConflictError('This idempotency key was already used for different evidence.');
  return old;
}

export function appendLearnerObservation(store: VaultStore, owner: string, raw: NewLearnerObservation): LearnerObservation {
  assertOwner(owner);
  const input = observationInputSchema.parse(raw);
  const payloadHash = sha256(canonical(semanticPayload(input)));
  const id = generatedId('observation', input.idempotencyKey);
  const existing = store.list<LearnerObservation>(owner, KIND_OBSERVATIONS);
  const duplicate = findByKey(existing, input.idempotencyKey, payloadHash);
  if (duplicate) return duplicate;
  const observation = learnerObservationSchema.parse({ version: 'learner-observation-v1', ...input, id, payloadHash, at: input.at ?? new Date().toISOString() });
  validateObservation(observation);
  return store.transaction(() => {
    const current = store.list<LearnerObservation>(owner, KIND_OBSERVATIONS);
    const raced = findByKey(current, input.idempotencyKey, payloadHash);
    if (raced) return raced;
    if (current.length >= MAX_RECORDS) throw new EvidenceConflictError('Learner observation limit reached. Export or remove old evidence.');
    if (input.attemptId) {
      const attempt = store.get<LearnerAttempt>(owner, KIND_ATTEMPTS, input.attemptId);
      if (!attempt || !sameProvenance(attempt, observation)) throw new EvidenceConflictError('The referenced attempt is unavailable or has different source evidence.');
      if (attempt.evaluation.status === 'assessed' && canonical(attempt.evaluation) !== canonical(observation.evaluation)) throw new EvidenceConflictError('The observation evaluation does not match its assessed attempt.');
    }
    for (const supersededId of observation.supersedesObservationIds ?? []) {
      const superseded = store.get<LearnerObservation>(owner, KIND_OBSERVATIONS, supersededId);
      if (!superseded || !sameIdentity(superseded, observation)) throw new EvidenceConflictError('A superseded observation must exist for the same competency, item, and difficulty.');
    }
    store.put(owner, KIND_OBSERVATIONS, id, observation);
    return observation;
  });
}

export function appendLearnerAttempt(store: VaultStore, owner: string, raw: NewLearnerAttempt): LearnerAttempt {
  assertOwner(owner);
  const input = attemptInputSchema.parse(raw);
  const payloadHash = sha256(canonical(semanticPayload(input)));
  const id = generatedId('attempt', input.idempotencyKey);
  const existing = store.list<LearnerAttempt>(owner, KIND_ATTEMPTS);
  const duplicate = findByKey(existing, input.idempotencyKey, payloadHash);
  if (duplicate) return duplicate;
  const attempt = learnerAttemptSchema.parse({ version: 'learner-attempt-v1', ...input, id, payloadHash, at: input.at ?? new Date().toISOString() });
  validateAttempt(attempt);
  return store.transaction(() => {
    const current = store.list<LearnerAttempt>(owner, KIND_ATTEMPTS);
    const raced = findByKey(current, input.idempotencyKey, payloadHash);
    if (raced) return raced;
    if (current.length >= MAX_RECORDS) throw new EvidenceConflictError('Learner attempt limit reached. Export or remove old evidence.');
    if (attempt.targetObservationId) {
      const target = store.get<LearnerObservation>(owner, KIND_OBSERVATIONS, attempt.targetObservationId);
      if (!target || target.identity.competencyId !== attempt.identity.competencyId) throw new EvidenceConflictError('The target observation is unavailable for this competency.');
    }
    if (attempt.retestOfAttemptId) {
      const prior = store.get<LearnerAttempt>(owner, KIND_ATTEMPTS, attempt.retestOfAttemptId);
      if (!prior || prior.identity.competencyId !== attempt.identity.competencyId || prior.identity.difficultyId !== attempt.identity.difficultyId) {
        throw new EvidenceConflictError('The retest link is unavailable or has a different competency or difficulty.');
      }
    }
    store.put(owner, KIND_ATTEMPTS, id, attempt);
    return attempt;
  });
}

export function exportLearnerEvidence(store: VaultStore, owner: string): LearnerEvidenceBackup {
  assertOwner(owner);
  return learnerEvidenceBackupSchema.parse({
    version: 'learner-evidence-backup-v1',
    observations: store.list(owner, KIND_OBSERVATIONS),
    attempts: store.list(owner, KIND_ATTEMPTS),
  });
}

/** Merge a validated, plain-JSON backup into this owner's encrypted vault records. */
export function importLearnerEvidence(store: VaultStore, owner: string, raw: unknown, options: { transactional?: boolean } = {}): LearnerEvidenceBackup {
  assertOwner(owner);
  const backup = learnerEvidenceBackupSchema.parse(raw);
  const observations = backup.observations.map(observation => {
    validateObservation(observation);
    if (generatedId('observation', observation.idempotencyKey) !== observation.id || sha256(canonical(semanticPayload(observation))) !== observation.payloadHash) throw new EvidenceConflictError('The observation backup record failed integrity validation.');
    return observation;
  });
  const attempts = backup.attempts.map(attempt => {
    validateAttempt(attempt);
    if (generatedId('attempt', attempt.idempotencyKey) !== attempt.id || sha256(canonical(semanticPayload(attempt))) !== attempt.payloadHash) throw new EvidenceConflictError('The attempt backup record failed integrity validation.');
    return attempt;
  });
  const existingObservations = store.list<LearnerObservation>(owner, KIND_OBSERVATIONS);
  const existingAttempts = store.list<LearnerAttempt>(owner, KIND_ATTEMPTS);
  const mergedObservations = new Map([...existingObservations, ...observations].map(record => [record.id, record]));
  const mergedAttempts = new Map([...existingAttempts, ...attempts].map(record => [record.id, record]));
  for (const observation of observations) {
    const prior = findByKey(existingObservations, observation.idempotencyKey, observation.payloadHash);
    if (prior && prior.id !== observation.id) throw new EvidenceConflictError('An observation idempotency key conflicts with existing evidence.');
    if (observation.attemptId) {
      const attempt = mergedAttempts.get(observation.attemptId);
      if (!attempt || !sameProvenance(attempt, observation)) throw new EvidenceConflictError('An observation references a missing or mismatched attempt.');
    }
    for (const supersededId of observation.supersedesObservationIds ?? []) {
      const superseded = mergedObservations.get(supersededId);
      if (!superseded || !sameIdentity(superseded, observation)) throw new EvidenceConflictError('A backup observation references a missing or mismatched superseded record.');
    }
  }
  for (const attempt of attempts) {
    const prior = findByKey(existingAttempts, attempt.idempotencyKey, attempt.payloadHash);
    if (prior && prior.id !== attempt.id) throw new EvidenceConflictError('An attempt idempotency key conflicts with existing evidence.');
    if (attempt.targetObservationId) {
      const target = mergedObservations.get(attempt.targetObservationId);
      if (!target || target.identity.competencyId !== attempt.identity.competencyId) throw new EvidenceConflictError('An attempt references a missing or mismatched target observation.');
    }
    if (attempt.retestOfAttemptId) {
      const priorAttempt = mergedAttempts.get(attempt.retestOfAttemptId);
      if (!priorAttempt || priorAttempt.identity.competencyId !== attempt.identity.competencyId || priorAttempt.identity.difficultyId !== attempt.identity.difficultyId) throw new EvidenceConflictError('An attempt references a missing or mismatched retest target.');
    }
  }
  const apply = () => {
    for (const observation of observations) if (!store.get(owner, KIND_OBSERVATIONS, observation.id)) store.put(owner, KIND_OBSERVATIONS, observation.id, observation);
    for (const attempt of attempts) if (!store.get(owner, KIND_ATTEMPTS, attempt.id)) store.put(owner, KIND_ATTEMPTS, attempt.id, attempt);
  };
  if (options.transactional === false) apply();
  else store.transaction(apply);
  return exportLearnerEvidence(store, owner);
}

/** Rebuilds competency support only from independent, certain, quoted assessments on distinct items. */
export function rebuildLearnerState(store: VaultStore, owner: string, at?: string): LearnerState {
  assertOwner(owner);
  const observations = store.list<LearnerObservation>(owner, KIND_OBSERVATIONS).map(item => learnerObservationSchema.parse(item));
  const attempts = store.list<LearnerAttempt>(owner, KIND_ATTEMPTS).map(item => learnerAttemptSchema.parse(item));
  const rebuiltAt = at ?? [...observations, ...attempts].map(item => item.at).sort().at(-1) ?? '1970-01-01T00:00:00.000Z';
  const grouped = new Map<string, LearnerObservation[]>();
  for (const observation of observations) {
    validateObservation(observation);
    const key = JSON.stringify([observation.identity.competencyId, observation.identity.difficultyId]);
    grouped.set(key, [...(grouped.get(key) ?? []), observation]);
  }
  const supersededIds = new Set(observations.flatMap(observation => observation.supersedesObservationIds ?? []));
  const competencies = [...grouped.values()].map(items => {
    const first = items[0]!;
    // Select one evaluation cohort; incompatible scorers cannot jointly establish support.
    const cohorts = new Map<string, LearnerObservation[]>();
    for (const item of items.filter(item => !supersededIds.has(item.id) && supportsMasteryEvidence(item))) {
      const evaluation = item.evaluation;
      if (evaluation.status !== 'assessed') continue;
      const key = JSON.stringify([evaluation.evaluator, evaluation.modelVersion, evaluation.rubricVersion]);
      cohorts.set(key, [...(cohorts.get(key) ?? []), item]);
    }
    const counts = (cohort: LearnerObservation[]) => ({ items: new Set(cohort.map(item => item.identity.itemId)).size, groups: new Set(cohort.map(item => item.assessmentGroupId)).size });
    const supported = [...cohorts.values()].sort((a,b) => {
      const ac=counts(a),bc=counts(b);
      return Number(bc.items>=2&&bc.groups>=2)-Number(ac.items>=2&&ac.groups>=2) || bc.items-ac.items || bc.groups-ac.groups || a[0]!.id.localeCompare(b[0]!.id);
    })[0] ?? [];
    const distinctItems = new Set(supported.map(item => item.identity.itemId));
    const distinctGroups = new Set(supported.map(item => item.assessmentGroupId));
    return {
      competencyId: first.identity.competencyId,
      difficultyId: first.identity.difficultyId,
      mastery: (distinctItems.size >= 2 && distinctGroups.size >= 2 ? 'supported' : 'not-established') as 'supported' | 'not-established',
      distinctSupportedItems: distinctItems.size,
      distinctSupportedGroups: distinctGroups.size,
      supportedObservationIds: supported.map(item => item.id),
      observationIds: items.map(item => item.id),
    };
  }).sort((a, b) => a.competencyId.localeCompare(b.competencyId) || a.difficultyId.localeCompare(b.difficultyId));
  const state = learnerStateSchema.parse({ version: 'learner-state-v1', rebuiltAt, competencies });
  return store.transaction(() => store.put(owner, KIND_STATE, 'current', state));
}

export function getLearnerState(store: VaultStore, owner: string): LearnerState | undefined {
  assertOwner(owner);
  const value = store.get<unknown>(owner, KIND_STATE, 'current');
  return value === undefined ? undefined : learnerStateSchema.parse(value);
}
