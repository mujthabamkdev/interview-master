import { buildQuestionCatalog } from './question-catalog.js';
import { rolePacks, type Competency, type RolePack } from './role-packs.js';

export const coverageStages: readonly Competency['stage'][] = ['screen', 'technical', 'behavioral', 'work_sample', 'hr'];
const engineeringPackIds = new Set(['frontend-angular', 'backend', 'platform', 'data', 'quality-engineering']);
/** Inventory only: viewing a catalog item is exposure, never evidence of an attempt or ability. */
export function buildQuestionCoverage(options: {
  exposedItemIds?: readonly string[];
  packs?: readonly RolePack[];
} = {}) {
  const sourcePacks = options.packs ?? rolePacks;
  const exposed = new Set(options.exposedItemIds ?? []);
  const catalog = buildQuestionCatalog([...sourcePacks]);
  const packs = sourcePacks.map(pack => {
    const competencies = pack.competencies.map(competency => {
      const questions = catalog.filter(item => item.roleId === pack.id && item.competencyId === competency.id);
      const exposedCount = questions.filter(item => exposed.has(item.itemId)).length;
      const unseenCount = questions.length - exposedCount;
      return {
        id: competency.id, title: competency.title, stage: competency.stage,
        questionCount: questions.length, exposedCount, unseenCount,
        requiredUnseenChecks: 3, threeCheckShortfall: Math.max(0, 3 - unseenCount),
        itemMetadataCount: questions.filter(item => item.itemMetadataVersion === 'question-item-v1').length,
        assessmentEquivalence: 'not-validated' as const,
        reviewStatus: competency.provenance.reviewStatus,
        provenance: { ...competency.provenance },
        rubricVersion: competency.rubric.version,
      };
    });
    const questionCount = competencies.reduce((sum, item) => sum + item.questionCount, 0);
    const exposedCount = competencies.reduce((sum, item) => sum + item.exposedCount, 0);
    return {
      id: pack.id, title: pack.title,
      priority: engineeringPackIds.has(pack.id) ? 'supported-engineering-depth' as const : 'supporting-coverage' as const,
      intendedLevels: [...pack.intendedLevels], levelCalibration: 'not-calibrated' as const,
      reviewStatus: pack.review.status, reviewer: pack.review.reviewer,
      reviewerChecklist: { ...pack.review.checklist },
      repositoryReviewDate: pack.reviewedAt,
      provenance: { kind: pack.provenance.kind, license: pack.provenance.license },
      questionCount, exposedCount, unseenCount: questionCount - exposedCount,
      originalQuestionCount: competencies.filter(item => item.provenance.kind === 'original').reduce((sum, item) => sum + item.questionCount, 0),
      // The current schema admits only needs-domain-review; automated checks are not domain review.
      domainReviewedQuestionCount: 0,
      needsDomainReviewQuestionCount: questionCount,
      stages: coverageStages.map(stage => ({ stage,
        competencyCount: competencies.filter(item => item.stage === stage).length,
        questionCount: competencies.filter(item => item.stage === stage).reduce((sum, item) => sum + item.questionCount, 0),
      })),
      competencies,
      workSampleModes: [...new Set(pack.workSamples.map(sample => sample.mode))],
      gaps: [
        'Needs domain review; automated repository review does not establish expert validation.',
        'Intended levels are not calibrated question difficulty or evidence of senior coverage.',
        'A count of three unseen items is only a minimum inventory; comparable difficulty and independent assessment quality are not validated.',
        ...(!pack.review.checklist.sourceLinksVerified ? ['Source links and applicable source versions need verification.'] : []),
        ...(competencies.some(item => item.threeCheckShortfall > 0) ? ['Insufficient unseen questions for baseline, immediate and delayed checks per competency.'] : []),
      ],
    };
  });
  const sum = (field: 'questionCount'|'originalQuestionCount'|'domainReviewedQuestionCount'|'needsDomainReviewQuestionCount'|'exposedCount'|'unseenCount') => packs.reduce((total, pack) => total + pack[field], 0);
  return {
    totals: {
      packCount: packs.length,
      competencyCount: packs.reduce((total, pack) => total + pack.competencies.length, 0),
      questionCount: sum('questionCount'), originalQuestionCount: sum('originalQuestionCount'),
      domainReviewedQuestionCount: sum('domainReviewedQuestionCount'), needsDomainReviewQuestionCount: sum('needsDomainReviewQuestionCount'),
      exposedCount: sum('exposedCount'), unseenCount: sum('unseenCount'),
      competenciesWithInsufficientUnseenDepth: packs.flatMap(pack => pack.competencies).filter(item => item.threeCheckShortfall > 0).length,
    },
    stages: coverageStages.map(stage => ({ stage,
      competencyCount: packs.flatMap(pack => pack.competencies).filter(item => item.stage === stage).length,
      questionCount: packs.flatMap(pack => pack.competencies).filter(item => item.stage === stage).reduce((total, item) => total + item.questionCount, 0),
    })),
    packs,
  };
}
export type QuestionCoverage = ReturnType<typeof buildQuestionCoverage>;
