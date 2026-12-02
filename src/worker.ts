// Cloudflare Worker: 7-day school-events grid for an e-ink display (page size set by PAGE_W/PAGE_H below).
// Reads a Google Calendar's private iCal link and puts each event in the row
// of the child whose name (or initial) appears in the title. Events that name
// neither child are ignored. Returns a plain HTML page.
//
// Settings (Worker -> Settings -> Variables and Secrets):
//   ICS_URL  (secret)  the calendar's "Secret address in iCal format"
//   KEY      (secret)  a long random string; the page only opens with ?key=<KEY>
//   KID1     (secret)  first child: comma-separated name and short forms,
//                      e.g. "Alex,A". The first entry is the row label.
//   KID2     (secret)  second child, same format, e.g. "Sam,S"
//   TZ_OFFSET_MIN (text, optional) minutes from UTC, default 480 (Singapore)
//
// One-letter short forms only match as a capital letter standing alone
// ("A - No bus"), so they don't fire inside other words.

const DAY = 86400000;
const WD = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const MAX_NOTES = 3;

// Page layout in pixels. Change PAGE_H to resize the page; the day rows share
// whatever height is left after the header, and the font sizes stay the same.
const PAGE_W = 800;
const PAGE_H = 360;
const HEADER_H = 56; // weekday + date text needs about 50px, so keep this >= 52
const LABEL_W = 92; // width of the child-name column

/* ---------- types ---------- */

/** The settings this Worker reads (set in Cloudflare, not in the code). */
interface Env {
  ICS_URL: string;
  KEY: string;
  KID1: string;
  KID2: string;
  TZ_OFFSET_MIN?: string; // the "?" means optional: may be missing
}

/** A date (and maybe a time) read from the calendar file. */
interface ParsedDate {
  day: number; // whole days since 1970-01-01, in local time
  minutes: number; // minutes since local midnight (0 for all-day events)
  allDay: boolean;
}

/** Recurrence rule such as FREQ=WEEKLY;BYDAY=MO. Any key may be absent. */
type Rrule = Partial<Record<string, string>>;

/** One property line of the calendar file, e.g. DTSTART;VALUE=DATE:20261201 */
interface Prop {
  name: string;
  params: Record<string, string>;
  value: string;
}

/** An event as read from the file; a field stays null until we see its line. */
interface RawEvent {
  ex: number[]; // excluded days (EXDATE)
  title: string;
  uid: string;
  status: string;
  start: ParsedDate | null;
  end: ParsedDate | null;
  rrule: Rrule | null;
  recId: ParsedDate | null;
}

/** An event that is known to have a start date. */
type DatedEvent = RawEvent & { start: ParsedDate };

/** An event placed on one particular day of the grid. */
interface Placed {
  title: string;
  start: ParsedDate;
  startMinutes: number;
}

/** Day number -> list of items for that day. */
type ByDay<T> = Record<number, T[]>;

interface Rows {
  k1: ByDay<string>;
  k2: ByDay<string>;
}

interface RenderInput {
  days: number[];
  today: number;
  rows: Rows;
  error: string;
  name1: string;
  name2: string;
  updated: string;
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (!env.KEY || url.searchParams.get('key') !== env.KEY) {
      return new Response('Secret Key not found', { status: 404 });
    }
    const offsetMin = Number(env.TZ_OFFSET_MIN || 480);
    const nowLocal = Date.now() + offsetMin * 60000;
    const today = Math.floor(nowLocal / DAY);
    const hh = String(new Date(nowLocal).getUTCHours()).padStart(2, '0');
    const mm = String(new Date(nowLocal).getUTCMinutes()).padStart(2, '0');

    let events: RawEvent[] = [];
    let error = '';
    try {
      const res = await fetch(env.ICS_URL, { cf: { cacheTtl: 900, cacheEverything: true } });
      if (!res.ok) throw new Error('Calendar fetch failed (' + res.status + ')');
      events = parseEvents(await res.text(), offsetMin);
    } catch (e) {
      error = e instanceof Error ? e.message : String(e);
    }

    const days: number[] = [];
    for (let i = 0; i < 7; i++) days.push(today + i);
    const byDay = collect(events, days[0], days[6]);

    const KID1 = nameList(env.KID1);
    const KID2 = nameList(env.KID2);
    if (!error && (!KID1.length || !KID2.length)) error = 'Set the KID1 and KID2 variables';

    const rows: Rows = { k1: {}, k2: {} };
    for (const d of days) {
      rows.k1[d] = []; rows.k2[d] = [];
      for (const ev of byDay[d] || []) {
        const in1 = matches(ev.title, KID1);
        const in2 = matches(ev.title, KID2);
        // Events naming neither child are ignored; naming both shows in both rows.
        if (in1) rows.k1[d].push(label(ev, KID1.concat(in2 ? KID2 : [])));
        if (in2) rows.k2[d].push(label(ev, KID2.concat(in1 ? KID1 : [])));
      }
    }

    const html = render({
      days, today, rows, error,
      name1: KID1[0] || 'Child 1',
      name2: KID2[0] || 'Child 2',
      updated: hh + ':' + mm,
    });
    return new Response(html, {
      headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' },
    });
  },
} satisfies ExportedHandler<Env>;

/* ---------- names & labels ---------- */

function nameList(s: string | undefined): string[] {
  return String(s || '').split(',').map((x) => x.trim()).filter(Boolean);
}
function nameRegex(name: string): RegExp {
  const esc = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  // Full names match in any case; one-letter initials only as a capital.
  const flags = name.length > 1 ? 'giu' : 'gu';
  return new RegExp('(^|[^\\p{L}\\p{N}])' + esc + '(?=$|[^\\p{L}\\p{N}])', flags);
}
function matches(title: string, names: string[]): boolean {
  return names.some((n) => nameRegex(n).test(title));
}
function label(ev: Placed, stripNames: string[]): string {
  let t = ev.title || '';
  for (const n of stripNames) t = t.replace(nameRegex(n), '$1');
  t = t.replace(/^[\s\-–—:,&/+]+|[\s\-–—:,&/+]+$/g, '').replace(/\s+for$/i, '').replace(/\s{2,}/g, ' ');
  if (!t) t = ev.title || '(untitled)';
  t = t.charAt(0).toUpperCase() + t.slice(1);
  if (ev.start && !ev.start.allDay) {
    const m = ev.startMinutes;
    t = String(Math.floor(m / 60)).padStart(2, '0') + ':' + String(m % 60).padStart(2, '0') + ' ' + t;
  }
  return t;
}

/* ---------- iCal parsing ---------- */

function dayNum(y: number, m: number, d: number): number { return Math.floor(Date.UTC(y, m - 1, d) / DAY); }
function weekdayIdx(n: number): number { return (new Date(n * DAY).getUTCDay() + 6) % 7; } // Mon = 0

function unescapeText(s: string): string {
  return s.replace(/\\n/gi, ' ').replace(/\\([,;\\])/g, '$1');
}

function parseProp(line: string): Prop | null {
  const i = line.indexOf(':');
  if (i < 0) return null;
  const left = line.slice(0, i);
  const value = line.slice(i + 1);
  const parts = left.split(';');
  const params: Record<string, string> = {};
  parts.slice(1).forEach((p) => {
    const k = p.indexOf('=');
    if (k > 0) params[p.slice(0, k).toUpperCase()] = p.slice(k + 1);
  });
  return { name: parts[0].toUpperCase(), params, value };
}

function parseDate(value: string, offsetMin: number): ParsedDate | null {
  const m = String(value).trim().match(/^(\d{4})(\d{2})(\d{2})(?:T(\d{2})(\d{2})(\d{2})?(Z)?)?$/);
  if (!m) return null;
  const allDay = m[4] === undefined;
  let day = dayNum(+m[1], +m[2], +m[3]);
  let minutes = allDay ? 0 : +m[4] * 60 + +m[5];
  if (m[7]) {
    const total = day * 1440 + minutes + offsetMin;
    day = Math.floor(total / 1440);
    minutes = total - day * 1440;
  }
  return { day, minutes, allDay };
}

function parseRrule(v: string): Rrule {
  const r: Rrule = {};
  v.split(';').forEach((kv) => {
    const i = kv.indexOf('=');
    if (i > 0) r[kv.slice(0, i).toUpperCase()] = kv.slice(i + 1);
  });
  return r;
}

function parseEvents(ics: string, offsetMin: number): RawEvent[] {
  const lines = ics.replace(/\r?\n[ \t]/g, '').split(/\r?\n/);
  const events: RawEvent[] = [];
  let cur: RawEvent | null = null;
  let inAlarm = false;
  for (const line of lines) {
    if (line === 'BEGIN:VEVENT') {
      cur = { ex: [], title: '', uid: '', status: '', start: null, end: null, rrule: null, recId: null };
      inAlarm = false;
      continue;
    }
    if (line === 'END:VEVENT') { if (cur) events.push(cur); cur = null; continue; }
    if (!cur) continue;
    if (line === 'BEGIN:VALARM') { inAlarm = true; continue; }
    if (line === 'END:VALARM') { inAlarm = false; continue; }
    if (inAlarm) continue;
    const p = parseProp(line);
    if (!p) continue;
    switch (p.name) {
      case 'SUMMARY': cur.title = unescapeText(p.value); break;
      case 'UID': cur.uid = p.value; break;
      case 'STATUS': cur.status = p.value.toUpperCase(); break;
      case 'DTSTART': cur.start = parseDate(p.value, offsetMin); break;
      case 'DTEND': cur.end = parseDate(p.value, offsetMin); break;
      case 'RRULE': cur.rrule = parseRrule(p.value); break;
      case 'RECURRENCE-ID': cur.recId = parseDate(p.value, offsetMin); break;
      case 'EXDATE':
        for (const v of p.value.split(',')) {
          const d = parseDate(v, offsetMin);
          if (d) cur.ex.push(d.day);
        }
        break;
      default: break;
    }
  }
  return events;
}

/* ---------- recurrence & windowing ---------- */

function spanOf(ev: DatedEvent): number {
  if (!ev.end) return 0;
  let last = ev.end.day;
  if (ev.start.allDay || (ev.end.minutes === 0 && ev.end.day > ev.start.day)) last -= 1;
  return Math.max(0, last - ev.start.day);
}

function starts(ev: DatedEvent, winStart: number, winEnd: number, span: number): number[] {
  const s = ev.start.day;
  const out: number[] = [];
  if (!ev.rrule) { out.push(s); return out; }
  const r = ev.rrule;
  const interval = Number(r.INTERVAL) || 1;
  const maxCount = r.COUNT ? +r.COUNT : Infinity;
  let until = Infinity;
  if (r.UNTIL) { const u = parseDate(r.UNTIL, 0); if (u) until = u.day; }
  const limit = Math.min(winEnd, until);
  let count = 0;
  const push = (d: number): void => { count++; if (d + span >= winStart) out.push(d); };

  if (r.FREQ === 'DAILY') {
    for (let i = 0, d = s; d <= limit && count < maxCount && i < 5000; i++, d += interval) push(d);
  } else if (r.FREQ === 'WEEKLY') {
    const map: Record<string, number | undefined> = { MO: 0, TU: 1, WE: 2, TH: 3, FR: 4, SA: 5, SU: 6 };
    let idx: number[] = (r.BYDAY ? r.BYDAY.split(',') : [])
      .map((t) => map[t.slice(-2)])
      .filter((x): x is number => x !== undefined);
    if (!idx.length) idx = [weekdayIdx(s)];
    idx.sort((a, b) => a - b);
    const week0 = s - weekdayIdx(s);
    for (let w = 0; w < 5000; w += interval) {
      let stop = false;
      for (const k of idx) {
        const d = week0 + w * 7 + k;
        if (d < s) continue;
        if (d > limit || count >= maxCount) { stop = true; break; }
        push(d);
      }
      if (stop || week0 + w * 7 > limit) break;
    }
  } else if (r.FREQ === 'MONTHLY' || r.FREQ === 'YEARLY') {
    const base = new Date(s * DAY);
    const step = r.FREQ === 'YEARLY' ? 12 * interval : interval;
    for (let i = 0; i < 5000; i++) {
      const dt = new Date(Date.UTC(base.getUTCFullYear(), base.getUTCMonth() + i * step, base.getUTCDate()));
      const expectMonth = (((base.getUTCMonth() + i * step) % 12) + 12) % 12;
      const d = Math.floor(dt.getTime() / DAY);
      if (d > limit || count >= maxCount) break;
      if (dt.getUTCMonth() !== expectMonth) continue; // e.g. 31st in a short month
      push(d);
    }
  } else {
    out.push(s);
  }
  return out;
}

function collect(events: RawEvent[], winStart: number, winEnd: number): ByDay<Placed> {
  const overridden = new Set<string>();
  for (const ev of events) if (ev.recId && ev.uid) overridden.add(ev.uid + '|' + ev.recId.day);

  const byDay: ByDay<Placed> = {};
  const dated = events.filter((ev): ev is DatedEvent => ev.start !== null);
  for (const ev of dated) {
    if (ev.status === 'CANCELLED') continue;
    const span = spanOf(ev);
    for (const s of starts(ev, winStart, winEnd, span)) {
      if (ev.rrule && (ev.ex.includes(s) || overridden.has(ev.uid + '|' + s))) continue;
      for (let d = s; d <= s + span; d++) {
        if (d < winStart || d > winEnd) continue;
        (byDay[d] = byDay[d] || []).push({
          title: ev.title || '',
          start: ev.start,
          startMinutes: ev.start.minutes,
        });
      }
    }
  }
  for (const list of Object.values(byDay)) {
    list.sort((a, b) => (a.start.allDay ? -1 : a.startMinutes) - (b.start.allDay ? -1 : b.startMinutes));
  }
  return byDay;
}

/* ---------- HTML ---------- */

function esc(s: string): string {
  return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

function cell(list: string[]): string {
  const shown = list.slice(0, MAX_NOTES).map((t) => '<div class="n">' + esc(t) + '</div>').join('');
  const more = list.length > MAX_NOTES ? '<div class="m">+' + (list.length - MAX_NOTES) + ' more</div>' : '';
  return shown + more;
}

function render(o: RenderInput): string {
  const rowDefs: { k: keyof Rows; name: string }[] = [
    { k: 'k1', name: o.name1 },
    { k: 'k2', name: o.name2 },
  ];

  let grid = '<div class="c corner">' + esc(o.updated) + '</div>';
  for (const d of o.days) {
    const dt = new Date(d * DAY);
    const wi = weekdayIdx(d);
    const cls = 'c hd' + (d === o.today ? ' today' : '') + (wi >= 5 ? ' we' : '');
    grid += '<div class="' + cls + '"><div class="w">' + WD[wi] + '</div><div class="dn">' +
      dt.getUTCDate() + ' <span>' + MON[dt.getUTCMonth()] + '</span></div></div>';
  }
  for (const r of rowDefs) {
    grid += '<div class="c lab">' + esc(r.name) + '</div>';
    for (const d of o.days) {
      const we = weekdayIdx(d) >= 5 ? ' we' : '';
      grid += '<div class="c' + we + '">' + cell(o.rows[r.k][d]) + '</div>';
    }
  }
  const errBar = o.error ? '<div class="err">' + esc(o.error) + '</div>' : '';

  return '<!DOCTYPE html><html><head><meta charset="utf-8">' +
    '<meta name="viewport" content="width=' + PAGE_W + '">' +
    '<style>' +
    'html,body{margin:0;padding:0;background:#fff;color:#000;}' +
    'body{width:' + PAGE_W + 'px;height:' + PAGE_H + 'px;overflow:hidden;font-family:Arial,Helvetica,sans-serif;position:relative;}' +
    '.grid{display:grid;grid-template-columns:' + LABEL_W + 'px repeat(7,1fr);grid-template-rows:' + HEADER_H + 'px repeat(' + rowDefs.length + ',1fr);' +
    'width:' + PAGE_W + 'px;height:' + PAGE_H + 'px;box-sizing:border-box;border:2px solid #000;}' +
    '.c{min-width:0;min-height:0;overflow:hidden;box-sizing:border-box;padding:4px 5px;border-right:1px solid #000;border-bottom:1px solid #000;}' +
    '.c.we{background:#ececec;}' +
    '.corner{font-size:11px;padding:4px;color:#444;background:#fff;display:flex;align-items:flex-end;}' +
    '.hd{text-align:center;padding:4px 2px;background:#fff;}' +
    '.hd.we{background:#ececec;}' +
    '.hd .w{font-size:16px;font-weight:bold;}' +
    '.hd .dn{font-size:20px;font-weight:bold;}' +
    '.hd .dn span{font-size:13px;font-weight:normal;}' +
    '.hd.today{background:#000;color:#fff;}' +
    '.lab{font-size:17px;font-weight:bold;word-break:break-word;border-right:2px solid #000;background:#fff;}' +
    '.n{font-size:16px;line-height:1.15;margin:0 0 5px 0;padding-left:5px;border-left:3px solid #000;word-break:break-word;}' +
    '.m{font-size:12px;color:#333;}' +
    '.err{position:absolute;left:0;right:0;bottom:0;background:#000;color:#fff;font-size:14px;padding:4px 8px;}' +
    '</style></head><body><div class="grid">' + grid + '</div>' + errBar + '</body></html>';
}
