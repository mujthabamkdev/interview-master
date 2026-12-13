import test from 'node:test';
import assert from 'node:assert/strict';
import {buildPracticeCalendar,escapeCalendarText} from '../shared/practice-calendar.js';
const generatedAt=new Date('2026-12-07T00:00:00Z');
const entry={taskId:'task-1',title:'SECRET CV JD answer',date:'2026-03-08',minutes:30};
test('deterministic private all-day calendar uses stable UID and no reminders by default',()=>{
 const file=buildPracticeCalendar([entry],{generatedAt});assert.equal(file,buildPracticeCalendar([entry],{generatedAt}));
 assert.ok(file.includes('DTSTART;VALUE=DATE:20260308\r\nDTEND;VALUE=DATE:20260309'));
 assert.ok(file.includes('DTSTAMP:20261207T000000Z'));assert.ok(file.includes('UID:practice-task-1@interview-master.local'));
 assert.equal(file.includes('SECRET'),false);assert.equal(file.includes('VALARM'),false);assert.equal(file.includes('TZID'),false);
 assert.ok(file.endsWith('END:VCALENDAR\r\n'));assert.ok(file.split('\r\n').every(line=>Buffer.byteLength(line)<=75));
 const moved=buildPracticeCalendar([{...entry,date:'2026-11-01'}],{generatedAt});assert.ok(moved.includes('UID:practice-task-1@interview-master.local'));assert.ok(moved.includes('DTEND;VALUE=DATE:20261102'));
});
test('reminder is explicit and bounded; unsafe event input never injects calendar properties',()=>{
 assert.ok(buildPracticeCalendar([entry],{generatedAt,reminder:true}).includes('BEGIN:VALARM\r\nACTION:DISPLAY\r\nTRIGGER:-P1D'));
 for(const bad of [{...entry,taskId:'x\r\nATTENDEE:bad'},{...entry,date:'2026-02-30'},{...entry,minutes:NaN},{...entry,minutes:0}])assert.equal(buildPracticeCalendar([bad],{generatedAt}).includes('BEGIN:VEVENT'),false);
 assert.equal(buildPracticeCalendar([entry,entry],{generatedAt}).match(/BEGIN:VEVENT/g)?.length,1);
 const many=Array.from({length:150},(_,i)=>({...entry,taskId:`task-${i}`}));assert.equal(buildPracticeCalendar(many,{generatedAt}).match(/BEGIN:VEVENT/g)?.length,100);
});
test('calendar text escapes delimiters and line injection with a fixed size bound',()=>{
 assert.equal(escapeCalendarText('a,b;c\\d\r\nEND:VEVENT\u0000'),'a\\,b\\;c\\\\d\\nEND:VEVENT');assert.equal(escapeCalendarText('x'.repeat(600)).length,500);
});
