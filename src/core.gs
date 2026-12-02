/**
 * Чиста логіка без сервісів Google: розбір HTML каналу, рядка черги, склейка інтервалів, бажані події.
 * Час - локальний для скрипта (appsscript.json: Europe/Kyiv; у тестах TZ=Europe/Kyiv).
 */

function decodeHtml_(s) {
  return s
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>')
    .replace(/&nbsp;/g, ' ')
    .replace(/&#(\d+);/g, function (_, n) { return String.fromCharCode(Number(n)); })
    .replace(/&amp;/g, '&');
}

/** HTML t.me/s/<канал> -> [{id, time, text}] за зростанням id. */
function parsePosts(html) {
  var out = [];
  var blocks = html.split('class="tgme_widget_message_wrap').slice(1);
  blocks.forEach(function (b) {
    var id = b.match(/data-post="[^"\/]+\/(\d+)"/);
    if (!id) return;
    var tm = b.match(/<time datetime="([^"]+)"/);
    var tx = b.match(/class="tgme_widget_message_text[^"]*"[^>]*>([\s\S]*?)<\/div>/);
    out.push({ id: Number(id[1]), time: tm ? tm[1] : null, text: tx ? decodeHtml_(tx[1]).trim() : '' });
  });
  return out.sort(function (a, b) { return a.id - b.id; });
}

/** Простий стабільний хеш тексту (щоб помітити редагування поста). */
function hashText(s) {
  var h = 5381;
  for (var i = 0; i < s.length; i++) h = ((h * 33) ^ s.charCodeAt(i)) >>> 0;
  return h.toString(36);
}

/** Пост схожий на графік ГПВ (є рядки "Черга N.N:"). */
function looksLikeSchedule(text) {
  return /Черга\s*\d+\.\d+\s*:/.test(text);
}

function normTime_(t) {
  var m = String(t).trim().match(/^(\d{1,2})(?::(\d{2}))?$/);
  if (!m) return null;
  var h = Number(m[1]), mi = Number(m[2] || 0);
  if (h > 24 || mi > 59 || (h === 24 && mi > 0)) return null;
  return (h < 10 ? '0' : '') + h + ':' + (mi < 10 ? '0' : '') + mi;
}

/** Інтервали з рядка "Черга <queue>: 02-04, 07:00-08:00, 20-21:30" -> [{start:'02:00', end:'04:00'}]; null - рядка немає. */
function regexQueue(text, queue) {
  var re = new RegExp('Черга\\s*' + queue.replace('.', '\\.') + '\\s*:\\s*([^\\n]*)');
  var m = text.match(re);
  if (!m) return null;
  var body = m[1].trim();
  if (body === '' || /^(—|-|немає|відсутн)/i.test(body)) return [];
  var res = [];
  body.split(',').forEach(function (part) {
    var p = part.trim().match(/^(\d{1,2}(?::\d{2})?)\s*[-–—]\s*(\d{1,2}(?::\d{2})?)$/);
    if (!p) { res.push({ start: 'ERR', end: part.trim() }); return; }
    res.push({ start: normTime_(p[1]) || 'ERR', end: normTime_(p[2]) || 'ERR' });
  });
  return res;
}

/**
 * Інтервали черги з поста-графіка. Рядка черги в пості немає зовсім - для неї відключення на дату поста
 * скасовано (канал так пише зміни: #1785 "Черга 2.2: 22-24", а через три години #1786 на ту саму дату - вже без 2.2)
 * -> intervals [] і cancelled; майбутні події цієї дати sync_ видалить.
 */
function postQueue(text, queue) {
  var rx = regexQueue(text, queue);
  return rx === null ? { intervals: [], cancelled: true } : { intervals: rx, cancelled: false };
}

/**
 * Тип і дата графіка з шапки поста без Gemini.
 * Дата графіка - та, що стоїть поруч із "за розпорядженням НЕК Укренерго":
 *   "07.11.2026 за розпорядженням ... буде діяти", "На 08.11.2026 за розпорядженням ... внесено зміни",
 *   "За розпорядженням НЕК "Укренерго" 05.11.2026 внесено зміни" (а "Зміни на 22:13 04.11.2026" - час публікації, не дата).
 * Повертає {kind: 'gpv_schedule'|'gpv_change'|null, date: 'YYYY-MM-DD'|null}; date = null, якщо дат немає або вони різні.
 */
function regexHeader(text) {
  var kind = /внесено\s+зміни/i.test(text) ? 'gpv_change' : /буде\s+діяти/i.test(text) ? 'gpv_schedule' : null;
  var nek = 'за\\s+розпорядженням\\s+НЕК\\s*["“«]?\\s*Укренерго\\s*["”»]?';
  var res = [new RegExp('(\\d{2})\\.(\\d{2})\\.(\\d{4})\\s+' + nek, 'gi'), new RegExp(nek + '\\s+(\\d{2})\\.(\\d{2})\\.(\\d{4})', 'gi')];
  var dates = {};
  res.forEach(function (re) {
    var m;
    while ((m = re.exec(text))) dates[m[3] + '-' + m[2] + '-' + m[1]] = true;
  });
  var list = Object.keys(dates);
  return { kind: kind, date: list.length === 1 ? list[0] : null };
}

function hasBadInterval(iv) {
  return iv.some(function (x) { return x.start === 'ERR' || x.end === 'ERR'; });
}

function sameIntervals(a, b) {
  if (!a || !b || a.length !== b.length) return false;
  for (var i = 0; i < a.length; i++) {
    if (normTime_(a[i].start) !== normTime_(b[i].start) || normTime_(a[i].end) !== normTime_(b[i].end)) return false;
  }
  return true;
}

function ymd(d) {
  var p = function (n) { return (n < 10 ? '0' : '') + n; };
  return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate());
}

function addDays(dateStr, n) {
  var p = dateStr.split('-').map(Number);
  return ymd(new Date(p[0], p[1] - 1, p[2] + n));
}

function at_(dateStr, hhmm) {
  var p = dateStr.split('-').map(Number);
  var t = hhmm.split(':').map(Number);
  return new Date(p[0], p[1] - 1, p[2], t[0], t[1]); // 24:00 -> 00:00 наступного дня
}

/** Склейка суміжних і перекритих інтервалів (зокрема через північ): [{start, end, owner, post?, label?}] -> merged. */
function mergeSpans_(spans) {
  spans.sort(function (a, b) { return a.start - b.start; });
  var merged = [];
  spans.forEach(function (sp) {
    var last = merged[merged.length - 1];
    if (last && sp.start <= last.end) {
      if (sp.end > last.end) { last.end = sp.end; last.endOwner = sp.owner; last.endPost = sp.post; }
      if (sp.label) last.labels.push(sp.label);
    } else {
      merged.push({ start: sp.start, end: sp.end, owner: sp.owner, post: sp.post, endOwner: sp.owner, endPost: sp.post,
        labels: sp.label ? [sp.label] : [] });
    }
  });
  return merged.filter(function (m) { return m.end > m.start; });
}

/**
 * ГПВ з каналу. schedules: {'2026-11-07': {post, intervals:[{start,end}]}}; dates - які дати брати.
 * Повертає бажані події: [{key, kind:'off'|'on', start:Date, end:Date, owner, post}].
 * Суміжні й перекриті інтервали склеюються, зокрема через північ.
 */
function desiredEvents(schedules, dates, onMinutes) {
  var spans = [];
  dates.forEach(function (d) {
    var s = schedules[d];
    if (!s) return;
    s.intervals.forEach(function (iv) {
      spans.push({ start: at_(d, iv.start), end: at_(d, iv.end), owner: d, post: s.post });
    });
  });
  var ev = [];
  mergeSpans_(spans).forEach(function (m) {
    ev.push({ key: 'off|' + m.start.getTime() + '|' + m.end.getTime(), kind: 'off', start: m.start, end: m.end, owner: m.owner, post: m.post });
    ev.push({ key: 'on|' + m.end.getTime(), kind: 'on', start: m.end, end: new Date(m.end.getTime() + onMinutes * 60000), owner: m.endOwner, post: m.endPost });
  });
  return ev;
}

/**
 * Аварійні відключення з сайту - окремі події, з ГПВ не змішуються (у календарі видно, як вони перетинаються).
 * - "Аварійне відключення" живе в календарі ЛИШЕ поки запис висить на сайті (!e.goneAt); записи між собою склеюються
 *   (14:24-19:00 + 18:00-21:00 -> 14:24-21:00). Щойно запис зник з сайту - подія одразу видаляється з календаря.
 * - "Кінець аварійного" створюється, коли запис зник з сайту (30.11: зник 23:01-23:03, світло 23:04),
 *   о goneAt + notifyMin хв (нагадування за REMIND_MIN приходить через ~2 хв), і залишається в календарі в історії.
 * Правка запису (та сама адреса зникла і в тому ж прогоні з'явилась з іншим часом, 30.11 о 19:31) - не зникнення.
 * Запис зник до свого початку (скасували) - не рахується зовсім. Ключі з префіксом 'em', щоб не збігатися з ГПВ.
 */
function emergencyEvents(em, onMinutes, notifyMin) {
  var list = Object.keys(em).map(function (k) { return em[k]; }).filter(function (e) {
    return !(e.goneAt && e.goneAt <= emDate_(e.start).getTime());
  });
  var edited = function (e) {
    return list.some(function (o) {
      return o !== e && o.place === e.place && o.firstSeen <= e.goneAt + 60000 && (!o.goneAt || o.goneAt > e.goneAt);
    });
  };
  var label = function (e) { return e.start.slice(11) + '-' + e.end.slice(11) + ' ' + e.reason; };
  var ev = [];
  var active = list.filter(function (e) { return !e.goneAt; });
  mergeSpans_(active.map(function (e) { var s = emDate_(e.start); return { start: s, end: emDate_(e.end), owner: ymd(s), label: label(e) }; }))
    .forEach(function (m) {
      ev.push({ key: 'emoff|' + m.start.getTime() + '|' + m.end.getTime() + '|t2', kind: 'off', em: m.labels, start: m.start, end: m.end, owner: m.owner });
    });
  var effEnd = function (e) { return e.goneAt ? new Date(e.goneAt) : emDate_(e.end); };
  mergeSpans_(list.map(function (e) { var s = emDate_(e.start); return { start: s, end: effEnd(e), owner: ymd(s), label: label(e) }; }))
    .forEach(function (m) {
      var gone = list.filter(function (e) {
        return e.goneAt && !edited(e) && emDate_(e.start) < m.end && effEnd(e) > m.start;
      }).map(function (e) { return e.goneAt; });
      if (!gone.length) return;
      var t = Math.min.apply(null, gone);
      var at = new Date(t + notifyMin * 60000);
      ev.push({ key: 'emon|' + t + '|t2', kind: 'on', em: m.labels, goneAt: new Date(t), start: at, end: new Date(at.getTime() + onMinutes * 60000), owner: ymd(at) });
    });
  return ev;
}

function isEmergencyKey(key) {
  return String(key).indexOf('em') === 0;
}

function isEmergencyOffKey_(key) {
  return String(key).indexOf('emoff|') === 0;
}

/**
 * Звірка аварійних подій:
 * - "Аварійне відключення" (emoff|) є в календарі лише поки висить на сайті (!want -> видалити, у т.ч. за минулі години й учора).
 * - "Кінець аварійного" (emon|) створюється лише поки ще не закінчилось (end > now, щоб ніколи не дублювати минулі),
 *   і після завершення залишається в календарі; дублікати видаляються; якщо ж запис повернувся на сайт до кінця події - прибирається.
 */
function planEmergencySync(desired, existing, now) {
  var want = {};
  desired.forEach(function (e) { want[e.key] = e; });
  var have = {};
  var toDelete = [];
  existing.forEach(function (e) {
    var stale = isEmergencyOffKey_(e.key) ? !want[e.key] : (!want[e.key] && e.end > now);
    if (have[e.key] || stale) toDelete.push(e);
    else have[e.key] = e;
  });
  var toCreate = desired.filter(function (e) {
    return !have[e.key] && (isEmergencyOffKey_(e.key) || e.end > now);
  });
  return { create: toCreate, del: toDelete };
}

/** Порівняння бажаних і наявних подій. existing: [{key, owner, start, end, ref}]. Чіпаємо лише те, що ще не закінчилось. */
function planSync(desired, existing, managedDates, now) {
  var want = {};
  desired.forEach(function (e) { want[e.key] = e; });
  var have = {};
  var toDelete = [];
  existing.forEach(function (e) {
    if (have[e.key] || (!want[e.key] && managedDates.indexOf(e.owner) >= 0 && e.end > now)) toDelete.push(e);
    else have[e.key] = e;
  });
  var toCreate = desired.filter(function (e) { return !have[e.key] && e.end > now; });
  return { create: toCreate, del: toDelete };
}

/* ---------- аварійні відключення обленерго (kiroe.com.ua/energy/emergency/<громада>) ---------- */

/** "30.11.2026 14:24" -> "2026-11-30 14:24"; інакше null. */
function emTime_(s) {
  var m = String(s).match(/(\d{2})\.(\d{2})\.(\d{4})\s+(\d{1,2}):(\d{2})/);
  return m ? m[3] + '-' + m[2] + '-' + m[1] + ' ' + (m[4].length < 2 ? '0' : '') + m[4] + ':' + m[5] : null;
}

function emDate_(s) {
  var p = s.split(/[- :]/).map(Number);
  return new Date(p[0], p[1] - 1, p[2], p[3], p[4]);
}

/**
 * Таблиця сторінки аварійних відключень громади -> [{object, start, end, reason, type, published, place}].
 * Рядок запису: 6 клітинок (енергооб'єкт, початок, кінець, причина, тип, дата оприлюднення), наступний рядок -
 * одна клітинка colspan=5 з адресою: "Село, вул. Назва: 1, 2, 26а" або "Село, вул. Назва" (без будинків).
 * Повертає null, якщо на сторінці немає таблиці (змінилась верстка або сторінка-заглушка) - тоді стан не чіпаємо.
 */
function parseEmergency(html) {
  if (html.indexOf('Початок виконання робіт') < 0) return null;
  var txt = function (s) { return decodeHtml_(s).replace(/\s+/g, ' ').trim(); };
  var out = [];
  var cur = null;
  (html.match(/<tr[^>]*>[\s\S]*?<\/tr>/g) || []).forEach(function (row) {
    var cells = [];
    var re = /<td([^>]*)>([\s\S]*?)<\/td>/g;
    var m;
    while ((m = re.exec(row))) cells.push({ attr: m[1], text: txt(m[2]) });
    if (cells.length === 6 && emTime_(cells[1].text) && emTime_(cells[2].text)) {
      cur = { object: cells[0].text, start: emTime_(cells[1].text), end: emTime_(cells[2].text),
        reason: cells[3].text, type: cells[4].text, published: cells[5].text };
    } else if (cells.length === 1 && /colspan="5"/.test(cells[0].attr) && cur) {
      cur.place = cells[0].text;
      out.push(cur);
      cur = null;
    }
  });
  return out;
}

/** "Село, вул. Назва: , 1, 26а" -> {city:'Село', street:'вул. Назва', houses:['1','26а']}. */
function parsePlace(place) {
  var i = place.indexOf(',');
  var city = i < 0 ? '' : place.slice(0, i).trim();
  var rest = i < 0 ? place : place.slice(i + 1);
  var j = rest.indexOf(':');
  var street = (j < 0 ? rest : rest.slice(0, j)).trim();
  var houses = j < 0 ? [] : rest.slice(j + 1).split(',').map(function (h) { return h.trim(); }).filter(String);
  return { city: city, street: street, houses: houses };
}

/**
 * Запис стосується адреси: населений пункт збігається, у назві вулиці є street окремим словом;
 * якщо задано house і в записі є перелік будинків - будинок має бути в переліку (запис без будинків - уся вулиця).
 */
function matchEmergency(rec, city, street, house, onlyStreet) {
  if (!street) return false;
  var p = parsePlace(rec.place || '');
  var low = function (s) { return String(s).toLowerCase().replace(/[’']/g, '').trim(); };
  if (city && low(p.city) !== low(city)) return false;
  if (low(p.street).split(/[\s.]+/).indexOf(low(street)) < 0) return false;
  if (onlyStreet && p.houses.length) return false; // лише запис на всю вулицю, без переліку будинків
  if (house && p.houses.length) return p.houses.map(low).indexOf(low(house)) >= 0;
  return true;
}

function emKey_(rec) {
  return rec.start + '|' + rec.end + '|' + hashText(rec.place || '');
}

/**
 * Стан аварійних записів адреси: {key: {start, end, reason, place, firstSeen, lastSeen, goneAt}} (час - мс).
 * Новий запис додається, наявний оновлює lastSeen; запис, якого більше немає на сторінці, отримує goneAt
 * (з'явився знову - goneAt знімається). Через 2 доби після кінця запис видаляється.
 */
function updateEmergency(em, matched, now) {
  var seen = {};
  matched.forEach(function (r) {
    var k = emKey_(r);
    seen[k] = true;
    var cur = em[k];
    if (cur) { cur.lastSeen = now; delete cur.goneAt; return; }
    var p = parsePlace(r.place || '');
    em[k] = { start: r.start, end: r.end, reason: r.reason,
      place: p.street + (p.houses.length ? ' (' + p.houses.length + ' буд.)' : ''), firstSeen: now, lastSeen: now };
  });
  Object.keys(em).forEach(function (k) {
    var e = em[k];
    if (!seen[k] && !e.goneAt) e.goneAt = now;
    if (emDate_(e.end).getTime() < now - 2 * 86400000) delete em[k];
  });
  return em;
}

/**
 * Інтервали "світла немає" з аварійних записів: [початок, кінець] як на сайті. trimOnGone: запис зник зі сторінки ->
 * світло дали в момент зникнення, і раніше, і пізніше планового кінця (30.11: кінець 21:00, зник 23:01-23:03, світло 23:04);
 * зник до початку - інтервалу немає.
 */
function emergencySpans(em, trimOnGone) {
  var out = [];
  Object.keys(em).forEach(function (k) {
    var e = em[k];
    var s = emDate_(e.start), en = emDate_(e.end);
    if (trimOnGone && e.goneAt) en = new Date(e.goneAt);
    if (en <= s) return;
    out.push({ start: s, end: en, owner: ymd(s), label: e.start.slice(11) + '-' + e.end.slice(11) + ' ' + e.reason });
  });
  return out.sort(function (a, b) { return a.start - b.start; });
}

if (typeof module !== 'undefined') {
  module.exports = { parsePosts: parsePosts, hashText: hashText, looksLikeSchedule: looksLikeSchedule, regexQueue: regexQueue,
    postQueue: postQueue, regexHeader: regexHeader, hasBadInterval: hasBadInterval,
    sameIntervals: sameIntervals, desiredEvents: desiredEvents, planSync: planSync, ymd: ymd, addDays: addDays,
    parseEmergency: parseEmergency, parsePlace: parsePlace, matchEmergency: matchEmergency,
    updateEmergency: updateEmergency, emergencySpans: emergencySpans, emergencyEvents: emergencyEvents,
    planEmergencySync: planEmergencySync, isEmergencyKey: isEmergencyKey };
}
