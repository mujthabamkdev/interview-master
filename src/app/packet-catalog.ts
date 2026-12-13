import { questionCatalog } from '../../shared/question-catalog';
export { questionCatalog, searchQuestionCatalog, catalogReferenceState } from '../../shared/question-catalog';
export { buildQuestionCoverage } from '../../shared/question-coverage';

export const roles = [...new Map(questionCatalog.map(item => [item.roleId, { id: item.roleId, title: item.role }])).values()];
