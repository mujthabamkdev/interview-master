import type { Competency, QuestionItemMetadata } from '../shared/role-packs.js';

// Assessment expectations stay on the server and are frozen into private diagnostic snapshots.
type AuthoredQuestionSpec = {evidence:[string,string,string]; probes:[string,string,string]};
const authoredQuestions:Record<string,AuthoredQuestionSpec>={
 'frontend.state.v1':{
  evidence:['Identifies request identity or cancellation and tests an older response arriving last.','Distinguishes synchronous derived state from asynchronous lifecycle and error handling.','Defines route/draft ownership and rejects stale save completion without losing edits.'],
  probes:['Which response is allowed to commit when the older request completes last?','What changes when the source can error or needs teardown?','If the candidate leaves and returns, which saved draft and error should appear?']},
 'frontend.accessibility.v1':{
  evidence:['Names the dialog and describes initial focus, keyboard containment and restoration.','Associates the error with its field and supports correction and submit without losing focus.','Defines a logical focus fallback when the opener disappears and a keyboard verification path.'],
  probes:['Where should focus go after the dialog closes?','How does the user discover the invalid field?','What logical focus target remains if the original button no longer exists?']},
 'backend.idempotency.v1':{
  evidence:['Treats timeout as an unknown outcome and describes lookup or reconciliation before repeating a side effect.','States an operation boundary, payload fingerprint and durable duplicate-result policy.','Distinguishes concurrent same-payload replay from conflicting key reuse and unknown carrier outcome.'],
  probes:['What evidence distinguishes a failed request from a lost response?','What happens if the same key arrives with a different payload?','Where does the decision survive a worker restart?']},
 'backend.transactions.v1':{
  evidence:['Separates a local order commit from remote payment availability and recovery.','Preserves a local outbox invariant and handles duplicate remote dispatch after a crash.','Prevents overselling under concurrency and defines reconciliation for late payment after expiry.'],
  probes:['Which local state can commit before contacting the provider?','What can the second dispatcher safely repeat?','Which interleaving would violate your inventory invariant?']},
 'platform.overload.v1':{
  evidence:['Identifies queue/concurrency growth, deadlines and a bounded overload response.','Controls admission and retry amplification while measuring recovery.','Defines tenant/workload isolation and a recovery test under slow dependency and export load.'],
  probes:['Which bound protects memory when the dependency stalls?','How would you distinguish recovery from merely dropping all traffic?','What happens to already queued exports when the interactive budget is exhausted?']},
 'platform.rollout.v1':{
  evidence:['Defines compatibility, a staged cohort and an observable rollback trigger.','Preserves old-reader compatibility and recovery for writes made by the canary.','Limits rollout exposure under delayed regional signals and defines compatible recovery.'],
  probes:['Which metric would stop expansion?','Can the old reader handle data already written?','What uncertainty prevents expanding the rollout to another region?']},
 'data.query.v1':{
  evidence:['Relates filter/order shape to an index hypothesis and measured query plan.','Compares skewed customer plans, stable pagination and write overhead.','Defines a deterministic tie-breaker and pagination consistency policy with concurrent-insert checks.'],
  probes:['What result set should the query return before comparing speed?','How do large customers change the plan?','Which test catches two rows sharing the same timestamp?']},
 'data.measurement.v1':{
  evidence:['Requires unseen outcomes and separates repeated-question familiarity from independent performance.','Defines enrolled/follow-up denominators and sensitivity to missing outcomes.','Reports role-specific outcomes and changed population weights before interpreting the aggregate.'],
  probes:['What would count as independent performance?','What assumption about missing participants changes the conclusion?','Does the improvement remain when role-group weights are held constant?']},
 'product.discovery.v1':{
  evidence:['Names the user decision and desired outcome before selecting a dashboard.','Investigates the blocked onboarding decision and tests a small scope before reminders.','Compares deletion versus archive needs and proposes a reversible test with disconfirming evidence.'],
  probes:['Which decision will the dashboard change?','What observation would make reminders the wrong solution?','What finding would make you reject the archive hypothesis?']},
 'product.experiment.v1':{
  evidence:['Defines equal-time comparison and unseen independent outcomes rather than engagement.','Defines a completion comparison, support guardrail and predeclared stopping rule.','Separates clicks from successful task completion and specifies assignment and harm guardrails.'],
  probes:['How will baseline conditions be comparable?','Which guardrail stops the test despite improved completion?','Can the same user see both variants and contaminate the comparison?']},
 'behavioral.ownership.v1':{
  evidence:['Separates a real personal decision from the team contribution.','Names an actually observed outcome and leaves unmeasured results unknown.','Distinguishes personal handoff actions, other owners and observed results, or labels a hypothetical.'],
  probes:['Which action was yours rather than the team’s?','What did you observe directly?','If no real event is available, may we discuss a clearly labelled hypothetical instead?']},
 'behavioral.tradeoffs.v1':{
  evidence:['States a credible opposing option and the evidence used to decide.','Explains how new evidence changed a real decision without attributing invented motives.','Explains a scope/deadline disagreement respectfully and separates observed consequences from hindsight.'],
  probes:['What made the other option reasonable?','Which new constraint changed the trade-off?','What evidence supports your description of the consequence?']},
 'quality.risk.v1':{
  evidence:['Prioritizes duplicate-payment and unknown-outcome cases with observable assertions.','Ranks recovery abuse/expiry/replay/accessibility risks and states a release stop condition.','Prioritizes unsafe input and cross-account access boundaries and states residual risk.'],
  probes:['Which assertion detects a duplicated side effect?','Which untested risk must the release owner explicitly accept?','Which case demonstrates that one account cannot read another account’s upload?']},
 'quality.flakiness.v1':{
  evidence:['Compares isolated and full-suite runs with artifacts before changing timing.','Separates races, shared state and product defects instead of relying on sleeps/retries.','Designs controlled clock/timezone experiments and verifies both boundary behavior and test isolation.'],
  probes:['What changes when test order is randomized?','Which trace distinguishes an unready UI from the wrong assertion?','What would fail if the product itself interprets the date incorrectly?']},
 'stage.screen.v1':{
  evidence:['Connects a candidate-confirmed experience to the actual target role.','Identifies an unknown role/process detail and asks a useful question.','States the relevant transferable experience and missing responsibility honestly while clarifying expected depth.'],
  probes:['Which confirmed experience supports that connection?','Which detail is stated in the posting rather than assumed?','What would you ask before deciding whether the responsibility is essential?']},
 'stage.hr.v1':{
  evidence:['Connects genuine motivation to a known role responsibility and an open question.','States a real work preference and asks about unknown team conditions.','Separates personal preference from requirements and leaves employer policy unknown until clarified.'],
  probes:['What role detail supports your motivation?','Which condition is a preference versus a requirement?','How would your answer change if that arrangement is unavailable?']},
 'stage.work-sample.v1':{
  evidence:['Clarifies an ambiguity, defines bounded steps and names observable checks.','States an acceptance interpretation and an edge-case verification plan.','Replans after a changed requirement and clearly separates executed checks from proposed follow-up work.'],
  probes:['Which check would show the task is complete?','What answer to the clarification would change your plan?','What evidence will you present if there is time to run only one check?']},
};
export function questionItems(id:string,prompts:string[],lesson:Competency['lesson']):QuestionItemMetadata[] {
 const spec=authoredQuestions[id];
 if(!spec)throw new Error(`Missing authored question metadata for ${id}`);
 return prompts.map((_,index)=>{
  const evidence=spec.evidence[index]!;
  return {version:'question-item-v1',promptIndex:index,expectedObservableEvidence:[evidence],intendedDifficulty:'applied',difficultyCalibration:'not-calibrated',safeFollowUpProbes:[spec.probes[index]!],
   rubric:{version:'authored-item-v1',anchors:[
    {level:0,description:'Does not provide relevant evidence or invents facts/results.'},
    {level:1,description:`Names part of the requested decision but does not explain or support it: ${evidence}`},
    {level:2,description:`Explains the requested decision with relevant evidence: ${evidence}`},
    {level:3,description:`Meets level 2, tests an alternative or failure boundary, and states uncertainty in response to: ${spec.probes[index]}`},
   ]},
   provenance:{kind:'original',license:'Apache-2.0',sourceUrl:lesson.sourceUrl,sourceVersion:lesson.sourceVersion,sourceUse:'lesson-grounding-not-copied',authoredAt:'2026-12-07'},
   review:{status:'needs-domain-review',reviewer:null,reviewedAt:null,repositoryCheckedAt:'2026-12-07'},
   knownLimits:['Author-declared applied difficulty is not calibrated; no equivalence across variants has been established.','Requires independent domain/source/license review; linked references ground the topic and are not copied question sources.','A discussion answer does not prove executed code, a verified achievement or independent learning.'],
  };
 });
}
