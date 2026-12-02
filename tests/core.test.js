// Тести чистої логіки (src/core.gs). Запуск: TZ=Europe/Kyiv node --test tests/core.test.js
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const src = fs.readFileSync(path.join(__dirname, '../src/core.gs'), 'utf8');
const mod = { exports: {} };
new Function('module', src)(mod);
const C = mod.exports;
const html = fs.readFileSync(path.join(__dirname, 'fixtures/channel_2026-11-07.html'), 'utf8');
const posts = C.parsePosts(html);
const byId = (id) => posts.find((p) => p.id === id);
const hm = (d) => d.toTimeString().slice(0, 5);

test('часовий пояс тестів - Київ', () => {
  assert.ok(['Europe/Kyiv', 'Europe/Kiev'].includes(Intl.DateTimeFormat().resolvedOptions().timeZone));
});

test('parsePosts: 20 постів #1715-#1734 з текстом і часом', () => {
  assert.strictEqual(posts.length, 20);
  assert.strictEqual(posts[0].id, 1715);
  assert.strictEqual(posts[19].id, 1734);
  assert.match(byId(1731).text, /Черга 2\.2: 02-04, 10-12, 14-16, 18-20\n/);
  assert.strictEqual(byId(1731).time, '2026-11-06T18:38:11+00:00');
  assert.match(byId(1731).text, /НЕК "Укренерго"/); // &quot; розкодовано
  assert.strictEqual(byId(1734).text, 'В 07:21 скасовано СГАВ 1, 2 чергу');
});

test('looksLikeSchedule: графіки так, прогноз / ГОП / СГАВ ні', () => {
  assert.ok(C.looksLikeSchedule(byId(1731).text));
  assert.ok(C.looksLikeSchedule(byId(1715).text));
  for (const id of [1721, 1722, 1732, 1733, 1734]) assert.ok(!C.looksLikeSchedule(byId(id).text), String(id));
});

test('regexQueue: формат 02-04', () => {
  assert.deepStrictEqual(C.regexQueue(byId(1731).text, '2.2'), [
    { start: '02:00', end: '04:00' }, { start: '10:00', end: '12:00' },
    { start: '14:00', end: '16:00' }, { start: '18:00', end: '20:00' }]);
});

test('regexQueue: формат 07:00-08:00 і 22:00-24:00', () => {
  const r = C.regexQueue(byId(1717).text, '2.2');
  assert.strictEqual(r.length, 5);
  assert.deepStrictEqual(r[0], { start: '07:00', end: '08:00' });
  assert.deepStrictEqual(r[4], { start: '22:00', end: '24:00' });
});

test('regexQueue: змішаний формат 20-21:30 і черга 2.1 не плутається з 2.2', () => {
  assert.deepStrictEqual(C.regexQueue(byId(1729).text, '5.1').at(-1), { start: '20:00', end: '21:30' });
  assert.notDeepStrictEqual(C.regexQueue(byId(1718).text, '2.1'), C.regexQueue(byId(1718).text, '2.2'));
});

test('regexQueue: черги немає -> null', () => {
  assert.strictEqual(C.regexQueue(byId(1734).text, '2.2'), null);
});

test('hashText стабільний і чутливий до правки', () => {
  assert.strictEqual(C.hashText('abc'), C.hashText('abc'));
  assert.notStrictEqual(C.hashText(byId(1732).text), C.hashText(byId(1734).text));
});

test('desiredEvents: 07.11, черга 2.2 -> 4 вимкнення і 4 увімкнення', () => {
  const sch = { '2026-11-07': { post: 1731, intervals: C.regexQueue(byId(1731).text, '2.2') } };
  const ev = C.desiredEvents(sch, ['2026-11-07', '2026-11-08'], 15);
  assert.strictEqual(ev.length, 8);
  assert.deepStrictEqual(ev.filter((e) => e.kind === 'off').map((e) => hm(e.start) + '-' + hm(e.end)),
    ['02:00-04:00', '10:00-12:00', '14:00-16:00', '18:00-20:00']);
  assert.deepStrictEqual(ev.filter((e) => e.kind === 'on').map((e) => hm(e.start)), ['04:00', '12:00', '16:00', '20:00']);
});

test('desiredEvents: суміжні інтервали і перехід через північ склеюються', () => {
  const sch = {
    '2026-11-07': { post: 1, intervals: [{ start: '10:00', end: '12:00' }, { start: '12:00', end: '14:00' }, { start: '22:00', end: '24:00' }] },
    '2026-11-08': { post: 2, intervals: [{ start: '00:00', end: '02:00' }] },
  };
  const ev = C.desiredEvents(sch, ['2026-11-07', '2026-11-08'], 15);
  const off = ev.filter((e) => e.kind === 'off');
  assert.deepStrictEqual(off.map((e) => hm(e.start) + '-' + hm(e.end)), ['10:00-14:00', '22:00-02:00']);
  const lastOn = ev.filter((e) => e.kind === 'on').at(-1);
  assert.strictEqual(C.ymd(lastOn.start), '2026-11-08');
  assert.strictEqual(lastOn.owner, '2026-11-08');
});

test('desiredEvents: 22-24 без графіка на завтра -> увімкнення о 00:00 належить сьогодні', () => {
  const sch = { '2026-11-07': { post: 1, intervals: [{ start: '22:00', end: '24:00' }] } };
  const on = C.desiredEvents(sch, ['2026-11-07', '2026-11-08'], 15).find((e) => e.kind === 'on');
  assert.strictEqual(C.ymd(on.start), '2026-11-08');
  assert.strictEqual(on.owner, '2026-11-07');
});

test('planSync: зміна графіка - нове створити, зникле майбутнє видалити, минуле і поточне не чіпати', () => {
  const now = new Date(2026, 10, 7, 11, 0);
  const old = C.desiredEvents({ '2026-11-07': { post: 1, intervals: [
    { start: '02:00', end: '04:00' }, { start: '10:00', end: '12:00' }, { start: '14:00', end: '16:00' }] } }, ['2026-11-07'], 15);
  const existing = old.map((e) => ({ key: e.key, owner: e.owner, start: e.start, end: e.end }));
  const fresh = C.desiredEvents({ '2026-11-07': { post: 2, intervals: [
    { start: '02:00', end: '04:00' }, { start: '10:00', end: '12:00' }, { start: '15:00', end: '16:00' }] } }, ['2026-11-07'], 15);
  const plan = C.planSync(fresh, existing, ['2026-11-07'], now);
  assert.deepStrictEqual(plan.del.map((e) => e.kind || e.key.split('|')[0] + ' ' + hm(e.start)), ['off 14:00']);
  assert.deepStrictEqual(plan.create.map((e) => e.kind + ' ' + hm(e.start)), ['off 15:00']);
});

test('planSync: дублікати однієї події видаляються, повтор без змін нічого не робить', () => {
  const now = new Date(2026, 10, 7, 0, 0);
  const d = C.desiredEvents({ '2026-11-07': { post: 1, intervals: [{ start: '02:00', end: '04:00' }] } }, ['2026-11-07'], 15);
  const ex = d.map((e) => ({ key: e.key, owner: e.owner, start: e.start, end: e.end }));
  assert.deepStrictEqual(C.planSync(d, ex, ['2026-11-07'], now), { create: [], del: [] });
  const plan = C.planSync(d, ex.concat([ex[0]]), ['2026-11-07'], now);
  assert.strictEqual(plan.del.length, 1);
  assert.strictEqual(plan.create.length, 0);
});

test('regexHeader: дата і тип графіка без Gemini на всіх постах-графіках #1715-#1739', () => {
  const live = C.parsePosts(fs.readFileSync(path.join(__dirname, 'fixtures/channel_2026-11-08.html'), 'utf8'));
  const all = new Map(posts.concat(live).map((p) => [p.id, p]));
  const want = {
    1715: '03.11', 1716: '03.11', 1717: '03.11', 1718: '03.11',
    1719: '04.11', // "Зміни на 21:53 03.11.2026", але графік на 04.11
    1720: '04.11', 1723: '04.11',
    1724: '05.11', 1725: '05.11', 1726: '05.11', 1727: '05.11', 1728: '05.11', 1729: '05.11',
    1730: '06.11', 1731: '07.11', 1735: '08.11', 1736: '08.11', 1737: '08.11', 1738: '08.11', 1739: '08.11',
  };
  const sched = [...all.values()].filter((p) => C.looksLikeSchedule(p.text)).map((p) => p.id).sort();
  assert.deepStrictEqual(sched, Object.keys(want).map(Number).sort());
  for (const [id, dm] of Object.entries(want)) {
    const h = C.regexHeader(all.get(Number(id)).text);
    assert.strictEqual(h.date, '2026-' + dm.slice(3) + '-' + dm.slice(0, 2), '#' + id);
    assert.ok(['gpv_schedule', 'gpv_change'].includes(h.kind), '#' + id);
  }
  assert.strictEqual(C.regexHeader(all.get(1731).text).kind, 'gpv_schedule');
  assert.strictEqual(C.regexHeader(all.get(1739).text).kind, 'gpv_change');
  assert.deepStrictEqual(C.regexQueue(all.get(1739).text, '2.2'), [
    { start: '06:00', end: '08:00' }, { start: '10:00', end: '12:00' }, { start: '22:00', end: '24:00' }]);
});

test('regexHeader: незнайомий формат або дві різні дати -> date null (тоді Gemini)', () => {
  assert.strictEqual(C.regexHeader('Графік на завтра:\nЧерга 2.2: 02-04').date, null);
  assert.strictEqual(C.regexHeader('07.11.2026 за розпорядженням НЕК "Укренерго" ... За розпорядженням НЕК "Укренерго" 08.11.2026').date, null);
  assert.strictEqual(C.regexHeader('Зміни на 22:13 04.11.2026 до графіка\nЧерга 2.2: 02-04').date, null);
});

test('postQueue: черги немає в пості-графіку -> відключення на дату скасовано (#1785 -> #1786, 14.11)', () => {
  const live = C.parsePosts(fs.readFileSync(path.join(__dirname, 'fixtures/channel_2026-11-14.html'), 'utf8'));
  const p85 = live.find((p) => p.id === 1785), p86 = live.find((p) => p.id === 1786);
  assert.deepStrictEqual(C.postQueue(p85.text, '2.2'), { intervals: [{ start: '22:00', end: '24:00' }], cancelled: false });
  assert.deepStrictEqual(C.postQueue(p86.text, '2.2'), { intervals: [], cancelled: true });
  assert.deepStrictEqual(C.regexHeader(p86.text), { kind: 'gpv_change', date: '2026-11-14' });
  assert.strictEqual(C.postQueue(p86.text, '4.1').cancelled, false); // інші черги в пості є
  assert.deepStrictEqual(C.postQueue('Черга 2.2: —', '2.2'), { intervals: [], cancelled: false });
});

test('planSync: черга зникла з поста -> майбутні події дати видаляються, інші дати не чіпаються', () => {
  const now = new Date(2026, 10, 14, 18, 30);
  const before = C.desiredEvents({ '2026-11-14': { post: 1785, intervals: [{ start: '22:00', end: '24:00' }] },
    '2026-11-15': { post: 1790, intervals: [{ start: '10:00', end: '12:00' }] } }, ['2026-11-14', '2026-11-15'], 15);
  const existing = before.map((e) => ({ key: e.key, owner: e.owner, start: e.start, end: e.end }));
  assert.strictEqual(existing.length, 4); // 14.11: вимкнення 22:00 і увімкнення 00:00 (15.11); 15.11: 10-12
  const after = C.desiredEvents({ '2026-11-14': { post: 1786, intervals: [] },
    '2026-11-15': { post: 1790, intervals: [{ start: '10:00', end: '12:00' }] } }, ['2026-11-14', '2026-11-15'], 15);
  const plan = C.planSync(after, existing, ['2026-11-14', '2026-11-15'], now);
  assert.deepStrictEqual(plan.del.map((e) => e.key.split('|')[0] + ' ' + e.owner + ' ' + hm(e.start)),
    ['off 2026-11-14 22:00', 'on 2026-11-14 00:00']);
  assert.deepStrictEqual(plan.create, []);
});

test('hasBadInterval: нерозібраний інтервал', () => {
  assert.ok(C.hasBadInterval(C.regexQueue('Черга 2.2: 02-04, з 10 до 12', '2.2')));
  assert.ok(!C.hasBadInterval(C.regexQueue('Черга 2.2: 02-04, 20-21:30', '2.2')));
});

/* ---------- аварійні відключення з сайту обленерго (синтетична сторінка у верстці kiroe.com.ua, вигадані адреси) ---------- */

const emHtml = fs.readFileSync(path.join(__dirname, 'fixtures/emergency_sample.html'), 'utf8');
const emRecs = C.parseEmergency(emHtml);
const at = (s) => new Date(s.replace(' ', 'T'));
const mineOf = (house) => emRecs.filter((r) => C.matchEmergency(r, 'Тестове', 'Липова', house));

test('parseEmergency: записи таблиці з часом і адресою; сторінка без таблиці -> null', () => {
  assert.strictEqual(emRecs.length, 6);
  assert.deepStrictEqual(emRecs[0], { object: '', start: '2026-11-30 14:24', end: '2026-11-30 19:00', reason: 'Застосування ГПВ',
    type: '', published: '', place: 'Тестове, вул. Липова' });
  assert.strictEqual(emRecs[5].end, '2026-12-01 02:00');
  assert.strictEqual(C.parseEmergency('<html>Just a moment...</html>'), null);
  assert.deepStrictEqual(C.parsePlace(emRecs[1].place), { city: 'Тестове', street: 'вул. Липова', houses: ['1', '10', '26а', '3'] });
});

test('matchEmergency: місто, вулиця окремим словом (не провулок Липовий), будинок у переліку або запис на всю вулицю', () => {
  assert.deepStrictEqual(mineOf('').map((r) => r.start.slice(11)), ['14:24', '18:00', '23:00']);
  assert.deepStrictEqual(mineOf('26А').map((r) => r.start.slice(11)), ['14:24', '18:00']); // 26а є, запис без будинків - теж
  assert.deepStrictEqual(mineOf('40').map((r) => r.start.slice(11)), ['14:24', '23:00']);
  assert.ok(!C.matchEmergency(emRecs[0], 'Тестове', '', ''));
});

test('updateEmergency: запис зник зі сторінки раніше кінця -> світло дали в момент зникнення (trimOnGone)', () => {
  const t0 = at('2026-11-30 19:08').getTime();
  const em = C.updateEmergency({}, mineOf('26а'), t0);
  C.updateEmergency(em, [mineOf('26а')[0]], at('2026-11-30 20:10').getTime()); // 18:00-21:00 зник о 20:10
  const gone = Object.values(em).find((e) => e.start.endsWith('18:00'));
  assert.strictEqual(gone.goneAt, at('2026-11-30 20:10').getTime());
  assert.deepStrictEqual(C.emergencySpans(em, true).map((s) => hm(s.start) + '-' + hm(s.end)), ['14:24-19:00', '18:00-20:10']);
  assert.deepStrictEqual(C.emergencySpans(em, false).map((s) => hm(s.start) + '-' + hm(s.end)), ['14:24-19:00', '18:00-21:00']);
  C.updateEmergency(em, mineOf('26а'), at('2026-11-30 20:14').getTime()); // з'явився знову - goneAt знято
  assert.strictEqual(gone.goneAt, undefined);
  assert.strictEqual(gone.firstSeen, t0);
});

test('updateEmergency: зник до свого початку -> інтервалу немає; через 2 доби після кінця - видаляється', () => {
  const em = C.updateEmergency({}, mineOf('40'), at('2026-11-30 19:08').getTime());
  C.updateEmergency(em, [mineOf('40')[0]], at('2026-11-30 22:00').getTime()); // 23:00-02:00 скасували о 22:00
  assert.deepStrictEqual(C.emergencySpans(em, true).map((s) => hm(s.start)), ['14:24']);
  C.updateEmergency(em, [], at('2026-12-03 03:00').getTime());
  assert.deepStrictEqual(Object.keys(em), []);
});

const T = (s) => at('2026-11-30 ' + s).getTime();
const fmt = (ev) => ev.map((e) => e.kind + ' ' + C.ymd(e.start).slice(5) + ' ' + hm(e.start) + (e.kind === 'off' ? '-' + hm(e.end) : ''));

test('аварійні - окремі події як на сайті; "Світло повертається" лише коли запис зник (+12 хв, щоб прийшло сповіщення)', () => {
  const em = C.updateEmergency({}, mineOf(''), T('19:08'));
  assert.deepStrictEqual(fmt(C.emergencyEvents(em, 15, 12)), ['off 11-30 14:24-21:00', 'off 11-30 23:00-02:00']); // ще висять - "повертається" немає
  const sched = { '2026-11-30': { post: 1911, intervals: [{ start: '13:00', end: '16:00' }] } };
  assert.ok(C.desiredEvents(sched, ['2026-11-30'], 15).every((e) => !C.isEmergencyKey(e.key)));
  assert.ok(C.emergencyEvents(em, 15, 12).every((e) => C.isEmergencyKey(e.key)));
});

test('30.11: правка запису о 19:31 (19:00 -> 21:00) оновлює "Аварійне відключення"; зникнення о 23:03 одразу прибирає його і ставить коротке "Кінець аварійного", яке теж видаляється після свого кінця', () => {
  const street = { place: 'Тестове, вул. Липова', reason: 'Застосування ГПВ' };
  const em = C.updateEmergency({}, [{ ...street, start: '2026-11-30 14:24', end: '2026-11-30 19:00' }], T('19:08'));
  assert.deepStrictEqual(fmt(C.emergencyEvents(em, 15, 12, at('2026-11-30 19:10'))), ['off 11-30 14:24-19:00']);
  C.updateEmergency(em, [{ ...street, start: '2026-11-30 14:24', end: '2026-11-30 21:00' }], T('19:31'));
  assert.deepStrictEqual(fmt(C.emergencyEvents(em, 15, 12, at('2026-11-30 19:31'))), ['off 11-30 14:24-21:00']);
  C.updateEmergency(em, [], T('23:03'));
  const ev = C.emergencyEvents(em, 15, 12, at('2026-11-30 23:05'));
  assert.deepStrictEqual(fmt(ev), ['on 11-30 23:15']); // "Аварійне відключення" вже прибрано, лишилось лише сповіщення 23:15-23:30
  assert.strictEqual(hm(ev[0].goneAt), '23:03');
  assert.deepStrictEqual(C.emergencyEvents(em, 15, 12, at('2026-11-30 23:30')), []); // після 23:30 і воно прибирається
});

test('кілька записів вулиці: активний лишається, поки на сайті; після зникнення всіх лишається лише коротке сповіщення', () => {
  const em = C.updateEmergency({}, mineOf('26а'), T('19:08')); // 14:24-19:00 (вся вулиця) і 18:00-21:00 (з будинками)
  C.updateEmergency(em, [mineOf('26а')[1]], T('23:03'));
  assert.deepStrictEqual(fmt(C.emergencyEvents(em, 15, 12, at('2026-11-30 23:05'))), ['off 11-30 18:00-21:00', 'on 11-30 23:15']);
  C.updateEmergency(em, [], T('23:12'));
  assert.deepStrictEqual(fmt(C.emergencyEvents(em, 15, 12, at('2026-11-30 23:13'))), ['on 11-30 23:15']);
  assert.deepStrictEqual(C.emergencyEvents(em, 15, 12, at('2026-11-30 23:31')), []);
  const em2 = C.updateEmergency({}, mineOf('40'), T('19:08'));
  C.updateEmergency(em2, [mineOf('40')[0]], T('22:00')); // 23:00-02:00 скасували о 22:00
  assert.deepStrictEqual(fmt(C.emergencyEvents(em2, 15, 12, at('2026-11-30 22:05'))), ['off 11-30 14:24-19:00']);
});

test('EM_ONLY_STREET: лише запис на всю вулицю, без переліку будинків', () => {
  assert.deepStrictEqual(emRecs.filter((r) => C.matchEmergency(r, 'Тестове', 'Липова', '', true)).map((r) => r.start.slice(11)), ['14:24']);
});

test('planEmergencySync: зникле з сайту, минуле за вчора і дублікати видаляються з календаря', () => {
  const street = { place: 'Тестове, вул. Липова', reason: 'Застосування ГПВ', start: '2026-11-30 14:24', end: '2026-11-30 21:00' };
  const em = C.updateEmergency({}, [street], T('19:31'));
  C.updateEmergency(em, [], T('23:05'));
  const d = (s) => at('2026-11-30 ' + s);
  const existing = [
    { key: 'emoff|' + T('14:24') + '|' + T('21:00') + '|t2', owner: '2026-11-30', start: d('14:24'), end: d('21:00') },
    { key: 'emoff|' + T('14:24') + '|' + T('21:00') + '|t2', owner: '2026-11-30', start: d('14:24'), end: d('21:00') }];
  // О 23:06: обидві копії "Аварійного відключення" видаляються, створюється коротке "Кінець аварійного" (23:17-23:32)
  const p1 = C.planEmergencySync(C.emergencyEvents(em, 15, 12, d('23:06')), existing);
  assert.strictEqual(p1.del.length, 2);
  assert.deepStrictEqual(p1.create.map((e) => e.kind + ' ' + hm(e.start)), ['on 23:17']);
  // Наступного дня (або о 23:35): і "Кінець аварійного" теж видаляється
  const p2 = C.planEmergencySync(C.emergencyEvents(em, 15, 12, at('2026-12-01 10:00')),
    [{ key: p1.create[0].key, owner: '2026-11-30', start: p1.create[0].start, end: p1.create[0].end }]);
  assert.strictEqual(p2.del.length, 1);
  assert.deepStrictEqual(p2.create, []);
});
