import { parseDateOnly } from './ui-controls/date-only.js';

const smallNumbers = ['zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten', 'eleven', 'twelve', 'thirteen', 'fourteen', 'fifteen', 'sixteen', 'seventeen', 'eighteen', 'nineteen'];
const tens = ['twenty', 'thirty', 'forty', 'fifty', 'sixty', 'seventy', 'eighty', 'ninety'];
const ordinals = ['first', 'second', 'third', 'fourth', 'fifth', 'sixth', 'seventh', 'eighth', 'ninth', 'tenth', 'eleventh', 'twelfth', 'thirteenth', 'fourteenth', 'fifteenth', 'sixteenth', 'seventeenth', 'eighteenth', 'nineteenth'];
const months = ['january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september', 'october', 'november', 'december'];

function numberWords(value: string): number | undefined {
  const small = smallNumbers.indexOf(value);
  if (small >= 0) return small;
  const [head, tail, extra] = value.split(' ');
  const ten = tens.indexOf(head);
  if (ten < 0 || extra) return undefined;
  if (!tail) return (ten + 2) * 10;
  const unit = smallNumbers.indexOf(tail);
  return unit >= 1 && unit <= 9 ? (ten + 2) * 10 + unit : undefined;
}

function dayNumber(value: string): number | undefined {
  const numeric = /^(\d{1,2})(st|nd|rd|th)?$/.exec(value);
  if (numeric) {
    const day = Number(numeric[1]);
    const suffix = day >= 11 && day <= 13 ? 'th' : ({ 1: 'st', 2: 'nd', 3: 'rd' } as Record<number, string>)[day % 10] || 'th';
    return day >= 1 && day <= 31 && (!numeric[2] || numeric[2] === suffix) ? day : undefined;
  }
  const ordinal = ordinals.indexOf(value);
  if (ordinal >= 0) return ordinal + 1;
  if (value === 'twentieth') return 20;
  if (value === 'thirtieth') return 30;
  const compound = /^(twenty|thirty) (\w+)$/.exec(value);
  if (compound) {
    const unit = ordinals.indexOf(compound[2]);
    if (unit >= 0 && unit < 9) {
      const day = (compound[1] === 'twenty' ? 20 : 30) + unit + 1;
      if (day <= 31) return day;
    }
  }
  const day = numberWords(value);
  return day !== undefined && day >= 1 && day <= 31 ? day : undefined;
}

function yearNumber(value: string): number | undefined {
  if (/^\d{4}$/.test(value)) return Number(value);
  const thousand = /^two thousand(?: (?:and )?(.+))?$/.exec(value);
  if (thousand) {
    const tail = thousand[1] ? numberWords(thousand[1]) : 0;
    return tail === undefined ? undefined : 2000 + tail;
  }
  const century = /^(nineteen|twenty) (.+)$/.exec(value);
  if (!century) return undefined;
  const tail = century[2].startsWith('oh ') ? smallNumbers.indexOf(century[2].slice(3)) : numberWords(century[2]);
  if (tail === undefined || tail < 0 || tail > 99 || (tail < 10 && !century[2].startsWith('oh '))) return undefined;
  return (century[1] === 'nineteen' ? 1900 : 2000) + tail;
}

function calendarDate(year: number | undefined, month: number, day: number | undefined): string | undefined {
  if (year === undefined || day === undefined) return undefined;
  const value = `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
  return parseDateOnly(value) ? value : undefined;
}

/** Voice-only, deterministic conversion. Invalid/ambiguous input is returned unchanged for form validation. */
export function normalizeSpokenProfileInput(value: string, field: 'hours' | 'date'): string {
  const spoken = value.trim().toLowerCase().replace(/[.!?,;]+$/u, '').trim();
  if (field === 'hours') {
    const number = spoken.replace(/\s+hours?(?:\s+(?:(?:a|per|each|every)\s+week|weekly))?$/, '').replace(/-/g, ' ').replace(/\s+/g, ' ');
    const hours = /^\d+$/.test(number) ? Number(number) : numberWords(number);
    return hours !== undefined && hours >= 1 && hours <= 40 ? String(hours) : value;
  }
  if (/^\d{4}-\d{2}-\d{2}$/.test(spoken)) return parseDateOnly(spoken) ? spoken : value;
  const words = spoken.replace(/,/g, ' ').replace(/-/g, ' ').replace(/\s+/g, ' ').split(' ');
  const monthAt = words.findIndex(word => months.includes(word.replace(/\.$/, '')));
  if (monthAt < 0) return value;
  const month = months.indexOf(words[monthAt].replace(/\.$/, '')) + 1;
  if (monthAt === 0) {
    // A day can use up to two words; every accepted date must also state a year.
    const rest = words.slice(1).join(' ').replace(/^the /, '').split(' ');
    for (let split = 1; split <= 2 && split < rest.length; split++) {
      const date = calendarDate(yearNumber(rest.slice(split).join(' ')), month, dayNumber(rest.slice(0, split).join(' ')));
      if (date) return date;
    }
  } else {
    const day = words.slice(0, monthAt).join(' ').replace(/^the /, '').replace(/ of$/, '');
    const date = calendarDate(yearNumber(words.slice(monthAt + 1).join(' ')), month, dayNumber(day));
    if (date) return date;
  }
  return value;
}
