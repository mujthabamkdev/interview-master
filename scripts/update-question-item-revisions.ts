import { writeFileSync } from 'node:fs';
import { rolePacks } from '../server/role-packs.js';
import { questionRevision } from '../shared/question-revision.js';

// Run: node --import tsx scripts/update-question-item-revisions.ts
// Only opaque revision labels cross into the browser dependency graph.
const revisions=Object.fromEntries(rolePacks.flatMap(pack=>pack.competencies.map(skill=>[
  skill.id,skill.questionItems!.map(item=>questionRevision(JSON.stringify(item))),
])));
writeFileSync(new URL('../shared/question-item-revisions.ts',import.meta.url),
  '// Browser-safe contract revisions. Regenerate when private contracts change; unit checks enforce parity.\nexport const questionItemRevisions:Record<string,string[]>='+JSON.stringify(revisions,null,2)+';\n');
