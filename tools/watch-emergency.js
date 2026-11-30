// Спостереження за сторінкою аварійних відключень громади (дослідження: коли записи з'являються і зникають
// відносно реального світла). Адреса - з local.env (не комітиться). Лог - у каталог OUT (за замовчуванням
// ../svitlo-analysis/data/emergency, локальний репо без remote).
//   node tools/watch-emergency.js            - один прогін (зручно з циклу / launchd)
//   node tools/watch-emergency.js --loop 3   - кожні 3 хв, доки не зупиниш
// Пише:
//   events.log    - людською мовою: що з'явилось / зникло (позначка * - запис стосується адреси), повідомлення API для будинку
//   snapshots.jsonl - повний перелік записів громади щоразу, коли він змінився
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { execFileSync } = require('node:child_process');

const ROOT = path.join(__dirname, '..');
const env = Object.fromEntries(fs.readFileSync(path.join(ROOT, 'local.env'), 'utf8').split('\n')
  .filter((l) => /^[A-Z_]+=/.test(l)).map((l) => [l.slice(0, l.indexOf('=')), l.slice(l.indexOf('=') + 1).trim()]));
const OUT = process.env.OUT || path.join(ROOT, '../svitlo-analysis/data/emergency');
fs.mkdirSync(OUT, { recursive: true });

const mod = { exports: {} };
new Function('module', fs.readFileSync(path.join(ROOT, 'src/core.gs'), 'utf8'))(mod);
const C = mod.exports;

const UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130 Safari/537.36';
const jar = path.join(os.tmpdir(), 'svitlo-watch-cookies.txt');
const curl = (args) => execFileSync('curl', ['-sS', '--max-time', '30', '-A', UA, ...args], { maxBuffer: 1 << 26 }).toString();
const stamp = () => new Date().toLocaleString('uk-UA', { timeZone: 'Europe/Kyiv' });
const log = (s) => { const line = stamp() + '  ' + s; fs.appendFileSync(path.join(OUT, 'events.log'), line + '\n'); console.log(line); };

function apiMessage() {
  if (!env.EM_API_CITY_ID) return null;
  const B = 'https://kiroe.com.ua/electricity-blackout';
  const page = curl(['-c', jar, B]);
  const tok = (page.match(/ajaxToken: "([0-9a-f]+)"/) || [])[1];
  if (!tok) return 'API: немає токена (сторінка змінилась або challenge)';
  const r = curl(['-b', jar, '-H', 'Referer: ' + B, '-X', 'POST', '--data-urlencode', 'ajax=1', '--data-urlencode', 'token=' + tok,
    '--data-urlencode', 'cityId=' + env.EM_API_CITY_ID, '--data-urlencode', 'streetId=' + env.EM_API_STREET_ID,
    '--data-urlencode', 'HouseName=' + (env.EM_API_HOUSE || '1'), B + '/get-house-message']);
  try { return JSON.parse(r).data.message || '(порожньо)'; } catch (e) { return 'API: не JSON (' + r.slice(0, 60) + ')'; }
}

function once() {
  const statePath = path.join(OUT, 'state.json');
  const prev = fs.existsSync(statePath) ? JSON.parse(fs.readFileSync(statePath, 'utf8')) : { keys: {}, msg: null };
  let recs;
  try {
    recs = C.parseEmergency(curl([env.EM_URL]));
  } catch (e) { log('ПОМИЛКА завантаження: ' + e.message.split('\n')[0]); return; }
  if (!recs) { log('ПОМИЛКА: на сторінці немає таблиці (challenge або інша верстка)'); return; }
  const mine = (r) => C.matchEmergency(r, env.EM_CITY, env.EM_STREET, env.EM_HOUSE, env.EM_ONLY_STREET === 'true');
  const key = (r) => r.start + '|' + r.end + '|' + r.reason + '|' + r.place;
  const now = {};
  recs.forEach((r) => { now[key(r)] = r; });
  const fmt = (r) => (mine(r) ? '* ' : '  ') + r.start.slice(5) + ' - ' + r.end.slice(5) + '  ' + r.reason + '  ' + r.place.slice(0, 70);
  const added = Object.keys(now).filter((k) => !prev.keys[k]);
  const gone = Object.keys(prev.keys).filter((k) => !now[k]);
  added.forEach((k) => log('+ з\'явився ' + fmt(now[k])));
  gone.forEach((k) => log('- зник     ' + fmt(prev.keys[k])));
  if (added.length || gone.length) {
    fs.appendFileSync(path.join(OUT, 'snapshots.jsonl'), JSON.stringify({ at: new Date().toISOString(), records: recs }) + '\n');
  }
  let msg = null;
  try { msg = apiMessage(); } catch (e) { msg = 'API: помилка ' + e.message.split('\n')[0]; }
  if (msg !== prev.msg) log('API повідомлення для будинку ' + (env.EM_API_HOUSE || '1') + ': "' + prev.msg + '" -> "' + msg + '"');
  const mineNow = recs.filter(mine).map((r) => r.start.slice(11) + '-' + r.end.slice(11)).join(', ') || 'немає';
  if (added.length || gone.length || msg !== prev.msg || !prev.at) log('стан: записів ' + recs.length + ', для адреси: ' + mineNow);
  fs.writeFileSync(statePath, JSON.stringify({ at: Date.now(), keys: now, msg }));
}

const i = process.argv.indexOf('--loop');
if (i < 0) once();
else {
  const every = Number(process.argv[i + 1] || 3) * 60000;
  once();
  setInterval(once, every);
}
