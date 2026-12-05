import 'dotenv/config';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { format } from 'date-fns';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const FALLBACK_LANGUAGE = 'en';

function loadLocale(lang) {
    try {
        return JSON.parse(fs.readFileSync(path.join(__dirname, 'locales', `${lang}.json`), 'utf8'));
    } catch {
        return null;
    }
}

// BOT_LANGUAGE (e.g. "it", "en"): if locales/<lang>.json does not exist, English is used
const requested = (process.env.BOT_LANGUAGE || FALLBACK_LANGUAGE).trim().toLowerCase().split(/[-_]/)[0];
const fallback = loadLocale(FALLBACK_LANGUAGE);
const selected = requested === FALLBACK_LANGUAGE ? fallback : loadLocale(requested);

if (!selected && requested !== FALLBACK_LANGUAGE) {
    console.warn(`⚠️ BOT_LANGUAGE="${requested}" is not supported (locales/${requested}.json is missing): using "${FALLBACK_LANGUAGE}".`);
}
const strings = selected || fallback;

export const LANGUAGE = selected ? requested : FALLBACK_LANGUAGE;
export const TIMEZONE = process.env.TZ || 'UTC';
export const LOCALE = strings._meta.locale;

/*
 * Returns the translated string, replacing {name} placeholders with the values in params.
 * If the key is missing in the selected language, English is used; as a last resort the key itself.
 */
export function t(key, params = {}) {
    const raw = strings[key] ?? fallback[key] ?? key;
    return raw.replace(/\{(\w+)\}/g, (_, name) => (params[name] !== undefined ? params[name] : `{${name}}`));
}

// Formats "YYYY-MM-DD HH:mm:ss" (or "YYYY-MM-DD") according to the selected language
export function formatDeadline(value, withTime = true) {
    const date = new Date(String(value).replace(' ', 'T'));
    return format(date, withTime ? strings._meta.dateTimeFormat : strings._meta.dateFormat);
}

// Strings and settings sent to the web dashboard client ("dash.*" keys + locale)
export function getDashboardStrings() {
    const out = { lang: LANGUAGE, locale: LOCALE, strings: {} };
    for (const key of Object.keys(fallback)) {
        if (key.startsWith('dash.')) out.strings[key] = t(key);
    }
    return out;
}
