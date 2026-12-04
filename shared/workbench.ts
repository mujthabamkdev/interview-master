import type { RolePack } from './role-packs.js';

/** Resolve authored task identities only; titles and candidate text never select a rubric. */
export function workbenchCompetencyIds(
  taskId: string,
  tasks: { id: string; competencyId?: string; source?: string }[],
  packs: RolePack[],
): string[] {
  const supported = new Set(packs.flatMap(pack => pack.competencies.map(item => item.id)));
  const task = tasks.find(item => item.id === taskId);
  // Saving library work creates a task record without changing its authored identity.
  // Generated and legacy tasks own their identity even when their ID collides.
  const ids = task && (task.source !== 'library' || task.competencyId)
    ? task.competencyId ? [task.competencyId] : []
    : packs.flatMap(pack => pack.workSamples.filter(item => item.exerciseId === taskId).flatMap(item => item.competencyIds));
  return [...new Set(ids)].filter(id => supported.has(id));
}
