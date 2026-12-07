import { addCalendarDays, isCalendarDate } from './practice-time.js';
export interface PracticeCalendarEntry {taskId:string;date:string;minutes:number;title?:string}
export function escapeCalendarText(value:string):string {
 return value.slice(0,500).replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g,'').replace(/\\/g,'\\\\').replace(/\r\n|\r|\n/g,'\\n').replace(/;/g,'\\;').replace(/,/g,'\\,');
}
function foldLine(line:string):string {
 const lines:string[]=[];let current='',bytes=0;
 for(const character of line){const length=new TextEncoder().encode(character).length;if(bytes+length>75){lines.push(current);current=' ';bytes=1;}current+=character;bytes+=length;}
 lines.push(current);return lines.join('\r\n');
}
/** Local download only. User-authored titles, instructions and profile data never enter the file. */
export function buildPracticeCalendar(entries:readonly PracticeCalendarEntry[],options:{generatedAt?:Date;reminder?:boolean}={}):string {
 const stamp=(options.generatedAt??new Date()).toISOString().replace(/[-:]/g,'').replace(/\.\d{3}Z$/,'Z');
 const lines=['BEGIN:VCALENDAR','VERSION:2.0','PRODID:-//Interview Master//Practice//EN','CALSCALE:GREGORIAN'];
 const seen=new Set<string>();
 for(const entry of entries.slice(0,100)){
  if(!/^[A-Za-z0-9_-]{1,128}$/.test(entry.taskId)||!isCalendarDate(entry.date)||entry.date==='9999-12-31'||!Number.isInteger(entry.minutes)||entry.minutes<1||entry.minutes>1440||seen.has(entry.taskId))continue;
  seen.add(entry.taskId);
  lines.push('BEGIN:VEVENT',`UID:practice-${entry.taskId}@interview-master.local`,`DTSTAMP:${stamp}`,`DTSTART;VALUE=DATE:${entry.date.replace(/-/g,'')}`,`DTEND;VALUE=DATE:${addCalendarDays(entry.date,1).replace(/-/g,'')}`,'SUMMARY:Interview practice',`DESCRIPTION:${escapeCalendarText(`Practice estimate: ${entry.minutes} minutes. Open Interview Master to review your saved task.`)}`,'CLASS:PRIVATE','TRANSP:TRANSPARENT');
  if(options.reminder===true)lines.push('BEGIN:VALARM','ACTION:DISPLAY','TRIGGER:-P1D','DESCRIPTION:Interview practice','END:VALARM');
  lines.push('END:VEVENT');
 }
 lines.push('END:VCALENDAR');return lines.map(foldLine).join('\r\n')+'\r\n';
}
