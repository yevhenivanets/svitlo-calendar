/**
 * Точки входу (запускаються з редактора Apps Script кнопкою Run):
 *   setup   - один раз: дозволи, календар, таймер; потім одразу run
 *   run     - основний цикл (його кличе таймер)
 *   status  - що в стані: останні пости, графіки на дати, помилки
 *   cleanup - видалити всі майбутні події скрипта з календаря (напр. перед зміною CALENDAR)
 *   stop    - вимкнути таймер
 *   share   - застосувати PUBLIC / SHARE_WITH і показати посилання на календар (setup теж це робить)
 */

var TAG = 'svitlo';

function setup() {
  checkAccount_();
  stop();
  var every = Number(cfg('CHECK_EVERY_MIN'));
  ScriptApp.newTrigger('run').timeBased().everyMinutes(every).create();
  var cal = calendar_();
  console.log('Акаунт: ' + Session.getEffectiveUser().getEmail() + '; календар: "' + cal.getName() + '"; таймер: кожні ' + every + ' хв');
  share();
  run();
}

/** Скрипт має працювати лише під акаунтом ACCOUNT (щоб не потрапити в робочий календар). */
function checkAccount_() {
  var want = String(cfg('ACCOUNT')).trim().toLowerCase();
  var me = String(Session.getEffectiveUser().getEmail()).toLowerCase();
  if (want && me !== want) {
    throw new Error('Скрипт запущено під ' + (me || 'невідомим акаунтом') + ', а має бути ' + want +
      '. Відкрий редактор під потрібним акаунтом (або зміни Script Property ACCOUNT).');
  }
}

/** Публічність і доступ для родини через Calendar API (advanced service), лише додає права. */
function share() {
  checkAccount_();
  var cal = calendar_();
  var id = cal.getId();
  var acl = (Calendar.Acl.list(id).items || []);
  var has = function (type, value) {
    return acl.some(function (r) { return r.scope.type === type && (value === undefined || String(r.scope.value).toLowerCase() === value); });
  };
  var isPublic = String(cfg('PUBLIC')).toLowerCase() === 'true';
  if (isPublic && !has('default')) {
    Calendar.Acl.insert({ role: 'reader', scope: { type: 'default' } }, id);
    console.log('Календар став публічним');
  }
  if (!isPublic) {
    acl.filter(function (r) { return r.scope.type === 'default'; }).forEach(function (r) {
      Calendar.Acl.remove(id, r.id);
      console.log('Публічний доступ вимкнено');
    });
  }
  String(cfg('SHARE_WITH')).split(',').map(function (s) { return s.trim().toLowerCase(); }).filter(String).forEach(function (email) {
    if (has('user', email)) return;
    Calendar.Acl.insert({ role: 'reader', scope: { type: 'user', value: email } }, id, { sendNotifications: true });
    console.log('Надано доступ: ' + email + ' (прийде лист-запрошення)');
  });
  console.log(links_(id));
}

function links_(id) {
  var enc = encodeURIComponent(id);
  var cid = Utilities.base64Encode(id).replace(/=+$/, '');
  return 'Посилання на календар:\n' +
    '  додати собі (Google Calendar, оновлюється одразу): https://calendar.google.com/calendar/u/0?cid=' + cid + '\n' +
    '  переглянути в браузері: https://calendar.google.com/calendar/embed?src=' + enc + '&ctz=Europe%2FKiev\n' +
    '  iCal (Apple / Outlook, оновлюється рідше): https://calendar.google.com/calendar/ical/' + enc + '/public/basic.ics\n' +
    '  (два останні працюють, лише якщо PUBLIC = true)';
}

function stop() {
  ScriptApp.getProjectTriggers().forEach(function (t) {
    if (t.getHandlerFunction() === 'run') ScriptApp.deleteTrigger(t);
  });
}

function run() {
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(10000)) return;
  try {
    checkAccount_();
    var state = loadState_();
    // Джерела незалежні: збій каналу не зупиняє аварійні з сайту і навпаки (календар синхронізуємо з тим, що є).
    var changed = [], tgError = null;
    try { changed = ingest_(state); } catch (e) { tgError = e; }
    var em = ingestEmergency_(state);
    if (em) changed.push(em);
    var res = sync_(state);
    saveState_(state);
    if (changed.length || res.created || res.deleted) {
      console.log('Нові графіки: ' + (changed.join(', ') || '-') + '; подій створено ' + res.created + ', видалено ' + res.deleted);
    }
    if (tgError) throw tgError; // лист від Apps Script про збій, як і раніше
  } finally {
    lock.releaseLock();
  }
}

function status() {
  var s = loadState_();
  var fmt = function (ms) { return ms ? Utilities.formatDate(new Date(ms), 'Europe/Kiev', 'dd.MM HH:mm') : null; };
  var em = Object.keys(s.em || {}).map(function (k) {
    var e = s.em[k];
    return e.start.slice(5) + ' - ' + e.end.slice(11) + ' ' + e.reason + ', ' + e.place + ' (бачили ' + fmt(e.firstSeen) +
      ' - ' + fmt(e.lastSeen) + (e.goneAt ? ', зник ' + fmt(e.goneAt) : ', на сайті') + ')';
  });
  console.log(JSON.stringify({ queue: cfg('QUEUE'), channel: cfg('CHANNEL'), calendar: cfg('CALENDAR'),
    schedules: s.schedules, errors: s.errors.slice(-10), seen: Object.keys(s.seen).length,
    geminiCalls: s.geminiCalls || 0,
    geminiPausedUntil: s.geminiPauseUntil > Date.now() ? fmt(s.geminiPauseUntil) : null,
    emergency: cfg('EM_URL') ? { url: cfg('EM_URL'), street: cfg('EM_STREET'), house: cfg('EM_HOUSE') || 'усі',
      lastOk: fmt(s.emOkAt), recordsOnPage: s.emTotal, error: s.emErr || null, records: em } : 'вимкнено (EM_URL порожній)'
  }, null, 2));
}

function cleanup() {
  var cal = calendar_();
  var now = new Date();
  var n = 0;
  cal.getEvents(now, new Date(now.getTime() + 7 * 86400000)).forEach(function (e) {
    if (e.getTag(TAG)) { e.deleteEvent(); n++; }
  });
  console.log('Видалено подій: ' + n);
}

/* ---------- стан ---------- */

function loadState_() {
  var raw = PropertiesService.getScriptProperties().getProperty('STATE');
  var s = raw ? JSON.parse(raw) : {};
  s.seen = s.seen || {};
  s.schedules = s.schedules || {};
  s.errors = s.errors || [];
  return s;
}

function saveState_(s) {
  var ids = Object.keys(s.seen).map(Number).sort(function (a, b) { return a - b; });
  ids.slice(0, Math.max(0, ids.length - 60)).forEach(function (id) { delete s.seen[id]; });
  var keep = addDays(ymd(new Date()), -3);
  Object.keys(s.schedules).forEach(function (d) { if (d < keep) delete s.schedules[d]; });
  s.errors = s.errors.slice(-20);
  PropertiesService.getScriptProperties().setProperty('STATE', JSON.stringify(s));
}

function logError_(s, msg) {
  console.warn(msg);
  s.errors.push(Utilities.formatDate(new Date(), 'Europe/Kiev', 'dd.MM HH:mm') + ' ' + msg);
}

/* ---------- канал -> графіки ---------- */

function ingest_(state) {
  var channel = cfg('CHANNEL');
  var queue = cfg('QUEUE');
  var resp = UrlFetchApp.fetch('https://t.me/s/' + channel, { muteHttpExceptions: true, followRedirects: true });
  if (resp.getResponseCode() !== 200) throw new Error('t.me/s/' + channel + ': HTTP ' + resp.getResponseCode());
  var posts = parsePosts(resp.getContentText());
  if (!posts.length) throw new Error('t.me/s/' + channel + ': постів не знайдено (канал приватний або змінилась верстка?)');

  // Gemini - лише запасний варіант: коли regex не впевнений у даті графіка. Після помилки API - пауза, а не повтор кожні 5 хв.
  var geminiOk = !(state.geminiPauseUntil > Date.now());
  var changed = [];
  posts.forEach(function (p) {
    // |v2 - з правилом "черги немає = скасовано": після оновлення пости за 2 дні перечитуються один раз
    var h = hashText(p.text + '|' + queue + '|v2');
    if (state.seen[p.id] === h) return;
    var old = p.time && new Date(p.time).getTime() < Date.now() - 2 * 86400000;
    if (old || !looksLikeSchedule(p.text)) { state.seen[p.id] = h; return; } // старе або не графік

    var pq = postQueue(p.text, queue); // черги в пості немає -> на цю дату відключення скасовано, intervals []
    var rx = pq.intervals;
    if (hasBadInterval(rx)) {
      state.seen[p.id] = h;
      logError_(state, 'Пост #' + p.id + ': не розібрано рядок черги ' + JSON.stringify(rx) + ' - пропущено');
      return;
    }
    var pub = ymd(new Date(p.time));
    var inRange = function (d) { return d && d >= addDays(pub, -1) && d <= addDays(pub, 2); };
    var hd = regexHeader(p.text);
    var date = hd.kind && inRange(hd.date) ? hd.date : null;
    var via = 'regex';

    if (!date) {
      if (!geminiOk) return; // пауза Gemini - пост перечитаємо після неї
      var g;
      try {
        g = gemini_(p, queue);
        state.geminiCalls = (state.geminiCalls || 0) + 1;
      } catch (e) {
        geminiOk = false;
        state.geminiPauseUntil = Date.now() + Number(cfg('GEMINI_PAUSE_MIN')) * 60000;
        logError_(state, 'Пост #' + p.id + ': regex не визначив дату, а Gemini недоступний (' + String(e.message).slice(0, 160) +
          ') - пауза ' + cfg('GEMINI_PAUSE_MIN') + ' хв');
        return;
      }
      state.seen[p.id] = h;
      if (g.kind !== 'gpv_schedule' && g.kind !== 'gpv_change') return;
      if (!sameIntervals(g.intervals, rx)) {
        logError_(state, 'Пост #' + p.id + ': Gemini ' + JSON.stringify(g.intervals) + ' != regex ' + JSON.stringify(rx) + ' - пропущено');
        return;
      }
      if (!inRange(g.target_date)) {
        logError_(state, 'Пост #' + p.id + ': дивна дата графіка ' + g.target_date + ' (опубліковано ' + pub + ') - пропущено');
        return;
      }
      date = g.target_date;
      via = 'Gemini';
    }
    state.seen[p.id] = h;

    var cur = state.schedules[date];
    if (cur && cur.post > p.id) return; // уже є новіший пост на цю дату
    if (cur && sameIntervals(cur.intervals, rx)) { cur.post = p.id; cur.at = p.time; return; } // для черги нічого не змінилось
    state.schedules[date] = { post: p.id, intervals: rx, at: p.time, via: via, cancelled: pq.cancelled || undefined };
    changed.push(date + ' (#' + p.id + ', ' + via + (pq.cancelled ? ', черги ' + queue + ' немає - скасовано' : '') + ')');
  });
  return changed;
}

function gemini_(post, queue) {
  var prompt =
    'Це пост з Telegram-каналу обленерго про відключення світла. Опубліковано: ' + post.time + ' (UTC; Україна - Europe/Kyiv).\n' +
    'Визнач:\n' +
    '- kind: gpv_schedule (графік погодинних відключень ГПВ на дату), gpv_change (зміни до ГПВ на дату), forecast (прогноз без годин), gop, sgav, other;\n' +
    '- target_date (YYYY-MM-DD): дата, НА ЯКУ діє графік. Увага: рядок "Зміни на HH:MM DD.MM.YYYY" - це час публікації змін, а не дата графіка; ' +
    'дата графіка - та, що стоїть біля "За розпорядженням НЕК Укренерго ... DD.MM.YYYY" або "DD.MM.YYYY ... буде діяти" або "На DD.MM.YYYY";\n' +
    '- intervals: інтервали відключень лише для "Черга ' + queue + '" у форматі HH:MM (02-04 -> 02:00-04:00, 24 -> 24:00), у тому порядку, як у тексті; ' +
    'якщо черги немає - порожній масив.\n\nТекст поста:\n' + post.text;
  var body = {
    contents: [{ role: 'user', parts: [{ text: prompt }] }],
    generationConfig: {
      temperature: 0,
      responseMimeType: 'application/json',
      responseSchema: {
        type: 'OBJECT',
        properties: {
          kind: { type: 'STRING', enum: ['gpv_schedule', 'gpv_change', 'forecast', 'gop', 'sgav', 'other'] },
          target_date: { type: 'STRING', nullable: true },
          intervals: { type: 'ARRAY', items: { type: 'OBJECT', properties: { start: { type: 'STRING' }, end: { type: 'STRING' } }, required: ['start', 'end'] } }
        },
        required: ['kind', 'intervals']
      }
    }
  };
  var url = 'https://generativelanguage.googleapis.com/v1beta/models/' + cfg('GEMINI_MODEL') + ':generateContent';
  var resp = UrlFetchApp.fetch(url, {
    method: 'post', contentType: 'application/json', payload: JSON.stringify(body),
    headers: { 'x-goog-api-key': geminiKey_() }, muteHttpExceptions: true
  });
  if (resp.getResponseCode() !== 200) throw new Error('Gemini HTTP ' + resp.getResponseCode() + ': ' + resp.getContentText().slice(0, 300));
  var j = JSON.parse(resp.getContentText());
  return JSON.parse(j.candidates[0].content.parts[0].text);
}

/* ---------- сайт обленерго -> аварійні відключення ---------- */

/**
 * Сторінка аварійних відключень громади (EM_URL) -> записи для адреси EM_CITY / EM_STREET / EM_HOUSE у state.em.
 * Сторінка не відкрилась або без таблиці - попередні записи лишаються, помилка пишеться в status один раз.
 * Повертає рядок для логу, якщо інтервали для адреси змінились, інакше null.
 */
function ingestEmergency_(state) {
  var url = cfg('EM_URL');
  if (!url || !cfg('EM_STREET')) return null;
  state.em = state.em || {};
  var fail = function (msg) {
    if (state.emErr !== msg) logError_(state, 'Аварійні: ' + msg + ' - лишаю попередні записи');
    state.emErr = msg;
    return null;
  };
  var resp;
  try {
    resp = UrlFetchApp.fetch(url, { muteHttpExceptions: true, followRedirects: true });
  } catch (e) {
    return fail('не відкрилась сторінка (' + String(e.message).slice(0, 120) + ')');
  }
  if (resp.getResponseCode() !== 200) return fail('HTTP ' + resp.getResponseCode() + ' (Cloudflare?)');
  var recs = parseEmergency(resp.getContentText());
  if (!recs) return fail('на сторінці немає таблиці (Cloudflare або змінилась верстка)');
  delete state.emErr;
  var onlyStreet = String(cfg('EM_ONLY_STREET')).toLowerCase() === 'true';
  if (onlyStreet) Object.keys(state.em).forEach(function (k) { if (/ буд\.\)$/.test(state.em[k].place)) delete state.em[k]; });
  var mine = recs.filter(function (r) { return matchEmergency(r, cfg('EM_CITY'), cfg('EM_STREET'), cfg('EM_HOUSE'), onlyStreet); });
  var trim = String(cfg('EM_TRIM_ON_GONE')).toLowerCase() === 'true';
  var label = function () {
    return emergencySpans(state.em, trim).map(function (s) {
      return Utilities.formatDate(s.start, 'Europe/Kiev', 'dd.MM HH:mm') + '-' + Utilities.formatDate(s.end, 'Europe/Kiev', 'HH:mm');
    }).join(', ');
  };
  var before = label();
  updateEmergency(state.em, mine, Date.now());
  state.emOkAt = Date.now();
  state.emTotal = recs.length;
  var after = label();
  return after !== before ? 'аварійні: ' + (after || 'немає') : null;
}

/* ---------- графіки -> календар ---------- */

function calendar_() {
  var name = cfg('CALENDAR');
  if (name.indexOf('@') >= 0) {
    var byId = CalendarApp.getCalendarById(name);
    if (!byId) throw new Error('Календар з ID ' + name + ' не знайдено');
    return byId;
  }
  var found = CalendarApp.getOwnedCalendarsByName(name);
  if (found.length) return found[0];
  var cal = CalendarApp.createCalendar(name, { color: CalendarApp.Color.YELLOW });
  cal.setTimeZone('Europe/Kiev');
  cal.setDescription('Графік відключень світла, черга ' + cfg('QUEUE') + ', з каналу t.me/' + cfg('CHANNEL') +
    '. Оновлюється автоматично (github.com/yevhenivanets/svitlo-calendar).');
  return cal;
}

/**
 * Два незалежні набори подій: ГПВ з каналу ("Світла немає (2.2)") і аварійні з сайту ("Світла немає (аварійні)",
 * червоні) - не змішуються, у календарі видно, як вони перетинаються. Кожен набір звіряється окремо, зі своїми датами.
 */
function sync_(state) {
  var now = new Date();
  var today = ymd(now);
  var days = Number(cfg('DAYS'));
  var horizon = [];
  for (var i = 0; i < days; i++) horizon.push(addDays(today, i));
  var onMin = Number(cfg('ON_EVENT_MIN'));
  var keep = function (e) { return horizon.indexOf(e.owner) >= 0 || e.end > now; };

  var gpv = desiredEvents(state.schedules, [addDays(today, -1)].concat(horizon), onMin).filter(keep);
  var gpvDays = horizon.filter(function (d) { return state.schedules[d]; });

  var emOn = !!cfg('EM_URL');
  // аварійні - факт: виправляємо і вже минулі події за вчора й сьогодні ("Світло повертається" - коли запис зник з сайту)
  var emFrom = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1);
  var em = emOn ? emergencyEvents(state.em || {}, onMin, Number(cfg('REMIND_MIN')) + 2)
    .filter(function (e) { return e.end > emFrom; }) : [];
  var emSeen = {};
  Object.keys(state.em || {}).forEach(function (k) { emSeen[state.em[k].start.slice(0, 10)] = true; }); // і ті, що зникли до початку
  var emDays = emOn ? [addDays(today, -1)].concat(horizon).filter(function (d) { return emSeen[d]; }) : [];

  var cal = calendar_();
  var from = new Date(now.getTime() - 86400000);
  var to = new Date(now.getTime() + (days + 1) * 86400000);
  var existing = cal.getEvents(from, to).filter(function (e) { return e.getTag(TAG); }).map(function (e) {
    return { key: e.getTag(TAG), owner: e.getTag('owner'), start: e.getStartTime(), end: e.getEndTime(), ref: e };
  });
  var isEm = function (e) { return isEmergencyKey(e.key); };
  var notEm = function (e) { return !isEmergencyKey(e.key); };
  var p1 = planSync(gpv, existing.filter(notEm), gpvDays, now);
  var p2 = planSync(em, existing.filter(isEm), emDays, emFrom);
  var del = p1.del.concat(p2.del);
  var create = p1.create.concat(p2.create);
  del.forEach(function (e) { e.ref.deleteEvent(); });

  var remind = Number(cfg('REMIND_MIN'));
  var channel = cfg('CHANNEL');
  var queue = cfg('QUEUE');
  var stamp = Utilities.formatDate(now, 'Europe/Kiev', 'dd.MM HH:mm');
  create.forEach(function (e) {
    var emEv = isEmergencyKey(e.key);
    var title = emEv ? cfg(e.kind === 'off' ? 'TITLE_EM_OFF' : 'TITLE_EM_ON')
      : (e.kind === 'off' ? cfg('TITLE_OFF') : cfg('TITLE_ON')) + ' (' + queue + ')';
    var description = emEv
      ? (e.goneAt ? 'Запис аварійного відключення зник з сайту о ' + Utilities.formatDate(e.goneAt, 'Europe/Kiev', 'HH:mm') +
          ' - світло, найімовірніше, вже є.\n' : '') +
        'Аварійні відключення для ' + cfg('EM_STREET') + (cfg('EM_HOUSE') ? ', ' + cfg('EM_HOUSE') : '') + ' (' + cfg('EM_URL') + '):\n' + e.em.join('\n')
      : 'Черга ' + queue + ', графік з поста https://t.me/' + channel + '/' + e.post;
    var ev = cal.createEvent(title, e.start, e.end, { description: description + '\nСтворено: ' + stamp });
    ev.removeAllReminders();
    if (e.start.getTime() - remind * 60000 > now.getTime()) ev.addPopupReminder(remind);
    if (emEv) ev.setColor(CalendarApp.EventColor.RED);
    ev.setTag(TAG, e.key);
    ev.setTag('owner', e.owner);
  });
  return { created: create.length, deleted: del.length };
}
