/** Calendar-day operations use the saved zone; legacy profiles retain UTC. */
export function isValidTimeZone(value: unknown): value is string {
 if(typeof value!=='string'||value.length>100||!value||value.trim()!==value||!/^[A-Za-z_]+(?:\/[A-Za-z0-9_+\-]+)*$/.test(value))return false;
 try {new Intl.DateTimeFormat('en',{timeZone:value});return true;}catch{return false;}
}
export function normalizeTimeZone(value: unknown): string {
 return isValidTimeZone(value)?new Intl.DateTimeFormat('en',{timeZone:value}).resolvedOptions().timeZone:'UTC';
}
export function localDateKey(now: Date, timeZone?: string): string {
 const parts=new Intl.DateTimeFormat('en-US',{timeZone:normalizeTimeZone(timeZone),year:'numeric',month:'2-digit',day:'2-digit'}).formatToParts(now);
 const part=(name:string)=>parts.find(item=>item.type===name)!.value;
 return `${part('year')}-${part('month')}-${part('day')}`;
}
export function isCalendarDate(value: unknown): value is string {
 if(typeof value!=='string'||!/^\d{4}-\d{2}-\d{2}$/.test(value))return false;
 const date=new Date(`${value}T00:00:00Z`);
 return Number.isFinite(date.getTime())&&date.toISOString().slice(0,10)===value;
}
/** UTC here is only a neutral representation of a date, never local elapsed time. */
export function addCalendarDays(date: string, days: number): string {
 if(!isCalendarDate(date)||!Number.isInteger(days))throw new RangeError('Invalid calendar date or day offset');
 const result=new Date(`${date}T00:00:00Z`);result.setUTCDate(result.getUTCDate()+days);
 return result.toISOString().slice(0,10);
}
export function calendarWeekday(date: string): number {
 if(!isCalendarDate(date))throw new RangeError('Invalid calendar date');
 return new Date(`${date}T00:00:00Z`).getUTCDay();
}
