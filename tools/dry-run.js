// Локальна перевірка без календаря: той самий код src/*.gs проти живого каналу і Gemini.
// Запуск: TZ=Europe/Kyiv node tools/dry-run.js [шлях до .env, за замовчуванням ../records/.env]
// Друкує, які графіки знайдено і які події скрипт поставив би в календар. Ключ не виводиться.
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const envFile = process.argv[2] || path.join(__dirname, '../../records/.env');
const keyLine = fs.readFileSync(envFile, 'utf8').split('\n').find((l) => l.startsWith('GEMINI_API_KEY='));
if (!keyLine) throw new Error('GEMINI_API_KEY немає в ' + envFile);
const KEY = keyLine.slice('GEMINI_API_KEY='.length).trim().replace(/^["']|["']$/g, '');

// Шими сервісів Apps Script: HTTP через curl (конфіг через stdin, щоб ключ не потрапив у список процесів).
const props = {};
const UrlFetchApp = {
  fetch(url, o = {}) {
    const q = (s) => '"' + String(s).replace(/\\/g, '\\\\').replace(/"/g, '\\"') + '"';
    // UA як у UrlFetchApp: сайт обленерго за Cloudflare і пропускає лише браузерні UA (і такий)
    const cfg = ['url = ' + q(url), 'silent', 'location', 'write-out = "\\n%{http_code}"',
      'user-agent = "Mozilla/5.0 (compatible; Google-Apps-Script; beanserver; +https://script.google.com; id: dry-run)"'];
    if (o.method === 'post') {
      cfg.push('request = "POST"', 'header = "Content-Type: application/json"', 'data-binary = ' + q(o.payload));
    }
    for (const [k, v] of Object.entries(o.headers || {})) cfg.push('header = ' + q(k + ': ' + v));
    const out = execFileSync('curl', ['-K', '-'], { input: cfg.join('\n'), maxBuffer: 1 << 26 }).toString();
    const i = out.lastIndexOf('\n');
    const body = out.slice(0, i), code = Number(out.slice(i + 1));
    return { getResponseCode: () => code, getContentText: () => body };
  },
};
const PropertiesService = { getScriptProperties: () => ({
  getProperty: (k) => (k === 'GEMINI_API_KEY' ? KEY : props[k] ?? null),
  setProperty: (k, v) => { props[k] = v; },
}) };
const Utilities = { formatDate: (d) => d.toTimeString().slice(0, 5) };

// Адреса аварійних - з local.env (як у deploy.sh -> src/local.gs)
const LOCAL_CONFIG = {};
const localEnv = path.join(__dirname, '../local.env');
if (fs.existsSync(localEnv)) for (const l of fs.readFileSync(localEnv, 'utf8').split('\n')) {
  const m = l.match(/^([A-Z_]+)=(.*)$/);
  if (m && !m[1].startsWith('EM_API_')) LOCAL_CONFIG[m[1]] = m[2].trim();
}

const code = ['core.gs', 'config.gs', 'main.gs'].map((f) => fs.readFileSync(path.join(__dirname, '../src', f), 'utf8')).join('\n');
const api = new Function('UrlFetchApp', 'PropertiesService', 'Utilities', 'console', 'module', 'LOCAL_CONFIG',
  code + '\nreturn { ingest_, ingestEmergency_, loadState_, desiredEvents, emergencyEvents, emergencySpans, addDays, ymd, cfg };')(
  UrlFetchApp, PropertiesService, Utilities, console, undefined, LOCAL_CONFIG);

const state = api.loadState_();
const changed = api.ingest_(state);
const emChanged = api.ingestEmergency_(state);
console.log('Черга ' + api.cfg('QUEUE') + ', канал ' + api.cfg('CHANNEL'));
console.log('Графіки з постів:', changed.join(', ') || '-');
console.log('Викликів Gemini: ' + (state.geminiCalls || 0));
for (const [d, s] of Object.entries(state.schedules).sort()) {
  console.log('  ' + d + ' (#' + s.post + '): ' + (s.intervals.map((i) => i.start + '-' + i.end).join(', ') ||
    (s.cancelled ? 'черги в пості немає - відключення скасовано' : 'без відключень')));
}
if (api.cfg('EM_URL')) {
  console.log('\nАварійні (' + api.cfg('EM_URL') + ', вул. ' + api.cfg('EM_STREET') + (api.cfg('EM_HOUSE') ? ', буд. ' + api.cfg('EM_HOUSE') : '') +
    '): записів на сторінці ' + (state.emTotal ?? '-') + ', для адреси:');
  for (const e of Object.values(state.em || {})) console.log('  ' + e.start + ' - ' + e.end.slice(11) + '  ' + e.reason + '  ' + e.place);
  if (!Object.keys(state.em || {}).length) console.log('  немає');
} else console.log('\nАварійні: вимкнено (немає EM_URL у local.env)');
if (state.errors.length) console.log('Помилки:\n  ' + state.errors.join('\n  '));

const today = api.ymd(new Date());
const horizon = [today, api.addDays(today, 1)];
const em = api.cfg('EM_URL') ? api.emergencyEvents(api.emergencySpans(state.em || {}, String(api.cfg('EM_TRIM_ON_GONE')) === 'true'), 15) : [];
const gpv = api.desiredEvents(state.schedules, [api.addDays(today, -1)].concat(horizon), 15).filter((e) => horizon.includes(e.owner));
const hm = (d) => api.ymd(d).slice(5) + ' ' + d.toTimeString().slice(0, 5);
const show = (title, list, suffix) => {
  console.log('\n' + title);
  if (!list.length) console.log('  немає');
  for (const e of list) {
    console.log('  ' + (e.kind === 'off' ? 'Світла немає (' + suffix + ')        ' : 'Світло повертається (' + suffix + ') ') + hm(e.start) +
      (e.kind === 'off' ? ' - ' + hm(e.end) : '') + '  (нагадування о ' + hm(new Date(e.start - 10 * 60000)).slice(6) + ')' +
      (e.kind === 'off' && e.em ? '  [' + e.em.join(', ') + ']' : ''));
  }
};
show('Події ГПВ на ' + horizon.join(' і ') + ':', gpv, api.cfg('QUEUE'));
show('Аварійні події (окремо, червоні):', em.filter((e) => e.end > new Date(Date.now() - 86400000)), 'аварійні');
