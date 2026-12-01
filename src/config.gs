/**
 * Налаштування за замовчуванням. Змінювати без коду: редактор Apps Script -> Project Settings -> Script Properties
 * (той самий ключ, напр. QUEUE = 3.1). Script Properties мають пріоритет.
 */
var DEFAULTS = {
  ACCOUNT: 'evgeniyivanets@gmail.com',   // під яким Google-акаунтом має працювати скрипт (інший - помилка)
  PUBLIC: 'true',                        // календар публічний: будь-хто з посиланням бачить і може додати собі
  SHARE_WITH: '',                        // Gmail-и через кому - поділитися напряму (прийде лист-запрошення)
  CHANNEL: 'SvitloHolovanivskohoRayonu', // публічний канал, https://t.me/s/<CHANNEL>
  QUEUE: '2.2',                          // черга ГПВ
  CALENDAR: 'Світло 2.2',                // назва календаря (створиться сам) або ID календаря (з "@")
  REMIND_MIN: '10',                      // за скільки хвилин нагадувати
  DAYS: '2',                             // скільки днів вести: 2 = сьогодні + завтра
  TITLE_OFF: 'Світла немає',
  TITLE_ON: 'Світло повертається',
  ON_EVENT_MIN: '15',                    // тривалість події "Світло повертається"
  GEMINI_MODEL: 'gemini-3.8-flash',      // лише запасний варіант, коли regex не визначив дату графіка
  GEMINI_PAUSE_MIN: '30',                // після помилки Gemini (ліміт, мережа) - не кликати стільки хвилин
  CHECK_EVERY_MIN: '5',                  // 1, 5, 10, 15 або 30 (після зміни - запустити setup)
  // Аварійні відключення з сайту обленерго (kiroe.com.ua/energy/emergency/<номер громади>). Адресу в публічний код
  // не кладемо: вона в local.env (не комітиться), deploy.sh переносить її в src/local.gs. Порожній EM_URL - вимкнено.
  EM_URL: '',
  EM_CITY: '',                           // населений пункт, як на сайті
  EM_STREET: '',                         // назва вулиці без "вул." (окремим словом у назві)
  EM_HOUSE: '',                          // будинок; порожньо - усі записи вулиці
  EM_ONLY_STREET: 'false',               // true - лише запис на всю вулицю, без переліку будинків
  EM_TRIM_ON_GONE: 'true',               // запис зник зі сторінки -> світло дали в момент зникнення (і пізніше кінця)
  TITLE_EM_OFF: 'Аварійне відключення',  // подія "світла немає" з сайту аварійних
  TITLE_EM_ON: 'Кінець аварійного'       // запис зник з сайту (сповіщення через ~2 хв)
};

/** Script Properties -> src/local.gs (з local.env, не комітиться) -> DEFAULTS. */
function cfg(key) {
  var v = PropertiesService.getScriptProperties().getProperty(key);
  if (v !== null && v !== '') return v;
  if (typeof LOCAL_CONFIG !== 'undefined' && LOCAL_CONFIG[key] !== undefined && LOCAL_CONFIG[key] !== '') return LOCAL_CONFIG[key];
  return DEFAULTS[key];
}

function geminiKey_() {
  var v = PropertiesService.getScriptProperties().getProperty('GEMINI_API_KEY');
  if (v) return v;
  if (typeof GEMINI_API_KEY_FROM_ENV !== 'undefined' && GEMINI_API_KEY_FROM_ENV) return GEMINI_API_KEY_FROM_ENV;
  throw new Error('Немає ключа Gemini: запусти ./deploy.sh (бере GEMINI_API_KEY з .env) або додай Script Property GEMINI_API_KEY');
}
