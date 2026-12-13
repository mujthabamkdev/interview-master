import test from 'node:test';
import assert from 'node:assert/strict';
import {localDateKey,normalizeTimeZone,isValidTimeZone,addCalendarDays,isCalendarDate} from '../shared/practice-time.js';
import {buildLearningPlan} from '../server/learning.js';
import {defaultProfile} from '../shared/seed.js';
import type {LearningTask} from '../shared/types.js';
test('zones validate and legacy or invalid zones fall back to UTC',()=>{
 for(const value of [undefined,null,'','Mars/Olympus','+08:00',' UTC',42]){assert.equal(isValidTimeZone(value),false);assert.equal(normalizeTimeZone(value),'UTC');}
 assert.equal(normalizeTimeZone('Asia/Kuala_Lumpur'),'Asia/Kuala_Lumpur');
});
test('KL day changes at local midnight independently of host timezone',()=>{
 assert.equal(localDateKey(new Date('2026-12-06T15:59:59Z'),'Asia/Kuala_Lumpur'),'2026-12-06');
 assert.equal(localDateKey(new Date('2026-12-06T16:00:00Z'),'Asia/Kuala_Lumpur'),'2026-12-07');
 assert.equal(localDateKey(new Date('2026-12-06T16:00:00Z')),'2026-12-06');
});
test('DST gap and repeated hour remain one calendar day',()=>{
 for(const instant of ['2026-03-08T06:59:59Z','2026-03-08T07:00:00Z'])assert.equal(localDateKey(new Date(instant),'America/New_York'),'2026-03-08');
 for(const instant of ['2026-11-01T05:30:00Z','2026-11-01T06:30:00Z'])assert.equal(localDateKey(new Date(instant),'America/New_York'),'2026-11-01');
 assert.equal(addCalendarDays('2026-03-08',1),'2026-03-09');assert.equal(addCalendarDays('2026-11-01',1),'2026-11-02');
 assert.equal(isCalendarDate('2026-02-30'),false);assert.equal(addCalendarDays('2028-02-28',1),'2028-02-29');
});
test('planner uses local weekdays and inclusive deadline without changing saved work',()=>{
 const task:LearningTask={id:'task-1',title:'Practice',skill:'coding',instruction:'Saved',answer:'Retained',durationMinutes:20,dueAt:'2026-12-01T00:00:00Z',completed:false};
 const tasks=[task,{...task,id:'done',completed:true}];const before=structuredClone(tasks);
 const profile={...defaultProfile,timeZone:'Asia/Kuala_Lumpur',weeklyHours:1,dailyMinutes:20,studyDays:[1],targetDate:'2026-12-07'};
 const now=new Date('2026-12-06T16:00:00Z');const plan=buildLearningPlan(profile,[],tasks,now);
 assert.deepEqual(plan.calendar,[{taskId:'task-1',title:'Practice',date:'2026-12-07',minutes:20}]);assert.equal(plan.schedulingTimezone,'Asia/Kuala_Lumpur');assert.equal(plan.generatedAt,now.toISOString());
 assert.equal(buildLearningPlan({...profile,timeZone:'UTC'},[],tasks,now).calendar[0]?.date,'2026-12-07');
 const boundary={...profile,studyDays:[0,1,2,3,4,5,6],targetDate:'2026-12-06'};
 assert.equal(buildLearningPlan(boundary,[],tasks,now).calendar.length,0);
 assert.equal(buildLearningPlan({...boundary,timeZone:'UTC'},[],tasks,now).calendar[0]?.date,'2026-12-06');
 assert.equal(buildLearningPlan(profile,[],tasks,new Date('2026-12-07T16:00:00Z')).calendar.length,0);assert.deepEqual(tasks,before);
 const {timeZone,...legacy}=profile;assert.equal(buildLearningPlan(legacy,[],tasks,now).schedulingTimezone,'UTC');
});
