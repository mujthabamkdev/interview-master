import assert from 'node:assert/strict';
import { readdir,readFile } from 'node:fs/promises';
import { rolePacks } from '../server/role-packs.ts';

const root=new URL('../dist/web/browser/',import.meta.url);
const files=(await readdir(root)).filter(file=>file.endsWith('.js'));
assert.ok(files.length,'Build the browser before checking private contract isolation');
const bundle=(await Promise.all(files.map(file=>readFile(new URL(file,root),'utf8')))).join('\n');
let checked=0;
for(const pack of rolePacks)for(const skill of pack.competencies)for(const item of skill.questionItems){
  for(const secret of [...item.expectedObservableEvidence,...item.safeFollowUpProbes,...item.rubric.anchors.map(anchor=>anchor.description)]){
    assert.ok(!bundle.includes(secret),`Private assessment text leaked: ${skill.id} prompt ${item.promptIndex+1}`);
    assert.ok(!bundle.includes(JSON.stringify(secret).slice(1,-1)),`Escaped private assessment text leaked: ${skill.id}`);
    checked++;
  }
}
console.log(`Private assessment isolation PASS: ${checked} expectations, probes and anchors absent from ${files.length} browser chunks.`);
