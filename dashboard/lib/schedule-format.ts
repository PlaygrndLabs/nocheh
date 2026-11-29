/**
 * Schedules in words for the Schedules page: when one runs ("Weekdays at 8:00 AM" for `0 8 * * 1-5`), its state, and the
 * filters' groups. Pure, so it is tested without a browser. A cron expression this does not read stays as written.
 */

export type ScheduleStateKey = 'on' | 'paused' | 'finished' | 'not_saved';

const DAYS = ['Sundays', 'Mondays', 'Tuesdays', 'Wednesdays', 'Thursdays', 'Fridays', 'Saturdays'];
const SHORT = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const DAY_NAMES = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];

/** "8:00 AM" in the viewer's own clock style, for a time of day with no date or zone. */
export function clock(hour: number, minute: number, locale?: string): string {
  return new Intl.DateTimeFormat(locale, {hour: 'numeric', minute: '2-digit', timeZone: 'UTC'}).format(
    Date.UTC(2000, 0, 1, hour, minute),
  );
}

/** The numbers a plain cron field names: `5`, `1-5`, `1,3,5`, day names; null for steps, `*` or anything else. */
function numbers(field: string, max: number, names?: string[]): number[] | null {
  const read = (text: string) => {
    if (/^\d{1,2}$/.test(text)) return Number(text);
    const at = names ? names.indexOf(text) : -1;
    return at < 0 ? NaN : at;
  };
  const found = new Set<number>();
  for (const item of field.toLowerCase().split(',')) {
    const [a, b, ...rest] = item.split('-');
    if (rest.length || a === undefined) return null;
    const from = read(a),
      to = b === undefined ? from : read(b);
    if (!Number.isInteger(from) || !Number.isInteger(to) || from > to || to > max) return null;
    for (let at = from; at <= to; at++) found.add(names && at === 7 ? 0 : at);
  }
  return [...found].sort((x, y) => x - y);
}

/** "Weekdays", "Mondays", "Mon, Wed, Fri"; null when every day. */
function dayWords(days: number[]): string | null {
  const key = days.join(',');
  if (days.length === 7) return null;
  if (key === '1,2,3,4,5') return 'Weekdays';
  if (key === '0,6') return 'Weekends';
  if (days.length === 1) return DAYS[days[0]!]!;
  return days.map(day => SHORT[day]).join(', ');
}

const ordinal = (day: number) =>
  day +
  (day % 10 === 1 && day !== 11
    ? 'st'
    : day % 10 === 2 && day !== 12
      ? 'nd'
      : day % 10 === 3 && day !== 13
        ? 'rd'
        : 'th');

const plural = (count: number, one: string) => (count === 1 ? one : `${count} ${one}s`);

/** A 5-field cron expression in words, or null when it is not one of the common shapes. */
function cronWords(expression: string, locale?: string): string | null {
  const fields = expression.trim().split(/\s+/);
  if (fields.length !== 5) return null;
  const [minute, hour, dom, month, dow] = fields as [string, string, string, string, string];
  if (month !== '*') return null;
  const everyDay = dom === '*' && (dow === '*' || dow === '?');
  // Every N minutes, or every hour at a minute.
  if (hour === '*' && everyDay) {
    const step = /^\*\/(\d{1,2})$/.exec(minute);
    if (minute === '*') return 'Every minute';
    if (step) return `Every ${plural(Number(step[1]), 'minute')}`;
    if (/^\d{1,2}$/.test(minute)) return `Every hour at :${minute.padStart(2, '0')}`;
    return null;
  }
  // Every N hours, on the minute named.
  const hourStep = /^\*\/(\d{1,2})$/.exec(hour);
  if (hourStep && everyDay && /^\d{1,2}$/.test(minute))
    return `Every ${plural(Number(hourStep[1]), 'hour')}` + (minute === '0' ? '' : ` at :${minute.padStart(2, '0')}`);
  // At set times of a day.
  const minutes = numbers(minute, 59),
    hours = numbers(hour, 23);
  if (!minutes || !hours || minutes.length !== 1 || hours.length > 4) return null;
  const at = hours.map(value => clock(value, minutes[0]!, locale)).join(', ');
  if (everyDay) return `Every day at ${at}`;
  if (dom === '*') {
    const days = numbers(dow, 7, DAY_NAMES);
    if (!days) return null;
    const words = dayWords(days);
    return words ? `${words} at ${at}` : `Every day at ${at}`;
  }
  if (dow === '*' || dow === '?') {
    const days = numbers(dom, 31);
    if (!days || !days.length || days[0]! < 1) return null;
    return `Monthly on the ${days.map(ordinal).join(', ')} at ${at}`;
  }
  return null;
}

/** When a schedule runs, in words: its cron in words, "Every 2 hours", "Once"; anything else as written. */
export function scheduleWhen(schedule: string | null | undefined, locale?: string): string {
  const text = (schedule ?? '').trim();
  if (!text) return '—';
  if (/^once\b/i.test(text)) return 'Once';
  const every = /^every\s+(\d+)\s*(m|min|mins|minutes?|h|hrs?|hours?|d|days?)$/i.exec(text);
  if (every) {
    const count = Number(every[1]),
      unit = every[2]!.toLowerCase()[0];
    if (unit === 'm')
      return count % 60 === 0 ? `Every ${plural(count / 60, 'hour')}` : `Every ${plural(count, 'minute')}`;
    if (unit === 'h') return count % 24 === 0 ? `Every ${plural(count / 24, 'day')}` : `Every ${plural(count, 'hour')}`;
    return `Every ${plural(count, 'day')}`;
  }
  return cronWords(text, locale) ?? text;
}

/** A schedule's state as the filters group it: on, paused, finished, or not saved (it does not run until set again). */
export function scheduleStateKey(row: {saved?: boolean; state: string; enabled: boolean}): ScheduleStateKey {
  if (row.state === 'completed') return 'finished';
  if (row.saved === false) return 'not_saved';
  return row.enabled ? 'on' : 'paused';
}

/** "Today, 8:00 AM", "Tomorrow, 8:00 AM", or "Wed, Dec 3, 8:00 AM" on the viewer's clock. */
export function nextRunText(value: string, now = new Date(), locale?: string): string {
  const at = new Date(value);
  if (Number.isNaN(at.getTime())) return '—';
  const time = at.toLocaleTimeString(locale, {hour: 'numeric', minute: '2-digit'});
  const day = (date: Date) => new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();
  const days = Math.round((day(at) - day(now)) / 864e5);
  if (days === 0) return `Today, ${time}`;
  if (days === 1) return `Tomorrow, ${time}`;
  const date = at.toLocaleDateString(locale, {
    weekday: 'short',
    month: 'short',
    day: 'numeric',
    ...(at.getFullYear() === now.getFullYear() ? {} : {year: 'numeric'}),
  });
  return `${date}, ${time}`;
}
