// Що зараз у публічному календарі "Світло 2.2" (той самий, який веде Apps Script) - через iCal, без логіну.
// Запуск: TZ=Europe/Kyiv node tools/calendar.js [з якої дати YYYY-MM-DD, за замовчуванням вчора]
// iCal Google оновлює з затримкою (зазвичай хвилини, буває довше) - свіжий стан дає status у редакторі Apps Script.
const CALENDAR_ID = '49b0365ffc543db2bfe99af845a9c372864ef6f3b229256e6325c36df459de84@group.calendar.google.com';
const URL = 'https://calendar.google.com/calendar/ical/' + encodeURIComponent(CALENDAR_ID) + '/public/basic.ics';

const pad = (n) => String(n).padStart(2, '0');
const ymd = (d) => d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate());
const utc = (s) => new Date(s.replace(/^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})Z$/, '$1-$2-$3T$4:$5:$6Z'));

(async () => {
  const from = process.argv[2] || ymd(new Date(Date.now() - 86400000));
  const resp = await fetch(URL);
  if (!resp.ok) throw new Error('iCal: HTTP ' + resp.status + ' (календар не публічний?)');
  const text = (await resp.text()).replace(/\r?\n[ \t]/g, '');
  const events = [...text.matchAll(/BEGIN:VEVENT([\s\S]*?)END:VEVENT/g)].map((m) => {
    const f = Object.fromEntries([...m[1].matchAll(/^([A-Z-]+)[^:\r\n]*:(.*)$/gm)].map((x) => [x[1], x[2].trim()]));
    const post = (f.DESCRIPTION || '').match(/t\.me\/[^/\s]+\/(\d+)/);
    return { start: utc(f.DTSTART), end: utc(f.DTEND), title: f.SUMMARY, post: post ? '#' + post[1] : '' };
  }).filter((e) => ymd(e.start) >= from).sort((a, b) => a.start - b.start);

  const hm = (d) => pad(d.getHours()) + ':' + pad(d.getMinutes());
  console.log('Календар ' + CALENDAR_ID.slice(0, 12) + '..., подій з ' + from + ': ' + events.length);
  for (const e of events) {
    console.log('  ' + ymd(e.start).slice(5) + ' ' + hm(e.start) + '-' + hm(e.end) + '  ' + e.title + '  ' + e.post);
  }
})();
