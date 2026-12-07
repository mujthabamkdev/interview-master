import { rolePacks as publicRolePacks, selectRolePacks as selectPublicRolePacks, type RolePack } from '../shared/role-packs.js';
import type { Profile } from '../shared/types.js';
import { questionItems } from './question-items.js';
export { companyProcessGuides } from '../shared/role-packs.js';
export type { Competency, RolePack } from '../shared/role-packs.js';

export const rolePacks:RolePack[]=publicRolePacks.map(pack=>({...structuredClone(pack),competencies:pack.competencies.map(skill=>({...structuredClone(skill),questionItems:questionItems(skill.id,skill.questionPrompts,skill.lesson)}))}));
export function selectRolePacks(profile?:Pick<Profile,'role'|'stack'|'goal'>):RolePack[]{
  return selectPublicRolePacks(profile).map(selected=>rolePacks.find(pack=>pack.id===selected.id)!);
}
