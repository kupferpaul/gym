// Cloudflare Worker für Satz: holt Läufe aus der Garmin Personal API und gibt sie im App-Format zurück.
// Einrichtung: worker/ANLEITUNG.md. Diese Datei enthält keine Geheimnisse.
//
// Secrets (im Cloudflare-Dashboard, nie im Repo):
//   GARMIN_API_KEY  Personal-API-Key aus Garmin Connect
//   APP_TOKEN       selbst erzeugte lange Zufallsfolge, dieselbe steht in der App
// Variable:
//   ALLOWED_ORIGIN  https://kupferpaul.github.io (mehrere mit Komma)
//
// Endpunkte (Header "Authorization: Bearer <APP_TOKEN>"):
//   GET /runs?since=JJJJ-MM-TT  → { runs: [...] }
//   GET /check                  → Feldnamen der neuesten Aktivität (ohne Werte) + Zuordnung des neuesten Laufs
// Fehler: 401 { error: "app_token" }, 429 { error: "rate_limit" }, 502 { error: "garmin_key" | "garmin" }

const GARMIN = 'https://personal.connectapi.garmin.com';
const TOKEN_PATH = '/personalapitoken-service/personal-api/personal-api-key/token';
const SEARCH_PATH = '/activitylist-service/activities/search/activities';
const PAGE = 100;
const MAX_PER_HOUR = 30;

// ---------- pure Funktionen (getestet in tests/run.mjs) ----------

// "2026-11-13 07:12:33" oder "2026-11-13T07:12:33.0" → "2026-11-13T07:12"
export function localMinute(s) {
  const m = /^(\d{4}-\d{2}-\d{2})[ T](\d{2}:\d{2})/.exec(String(s || ''));
  return m ? m[1] + 'T' + m[2] : null;
}

const typeKey = (a) => (a && a.activityType && a.activityType.typeKey) || '';
export const isRun = (a) => /run/.test(typeKey(a));
const num = (v) => (typeof v === 'number' && isFinite(v) ? v : null);
const round = (v) => (v == null ? null : Math.round(v));

// Garmin-Aktivität (Zusammenfassung) → Lauf im App-Format. null, wenn es kein verwertbarer Lauf ist.
export function toAppRun(a) {
  if (!isRun(a)) return null;
  const date = localMinute(a.startTimeLocal);
  const meters = num(a.distance);
  const sec = num(a.duration) != null ? a.duration : num(a.movingDuration);
  if (!date || !meters || !sec || a.activityId == null) return null;
  const cadence = num(a.averageRunningCadenceInStepsPerMinute);
  return {
    externalId: String(a.activityId),
    date,
    distanceKm: Math.round(meters / 10) / 100,
    durationSec: Math.round(sec),
    avgHr: round(num(a.averageHR)),
    maxHr: round(num(a.maxHR)),
    cadenceSpm: round(cadence),
    surface: /treadmill|indoor/.test(typeKey(a)) ? 'Laufband' : 'draußen',
    garminType: typeKey(a),
  };
}

// Nur Feldnamen und Datentypen, keine Werte (außer dem Aktivitätstyp).
export function fieldShape(a) {
  const out = {};
  Object.keys(a || {}).sort().forEach((k) => {
    const v = a[k];
    out[k] = v === null ? 'null' : Array.isArray(v) ? 'array' : typeof v;
  });
  return out;
}

// ---------- Worker ----------

let cached = null; // { token, exp } – lebt so lange wie die Worker-Instanz
const hits = new Map(); // Stunde → Anzahl, einfache Bremse pro Instanz

function cors(req, env) {
  const allowed = String(env.ALLOWED_ORIGIN || '').split(',').map((s) => s.trim()).filter(Boolean);
  const origin = req.headers.get('Origin');
  const h = { 'Vary': 'Origin' };
  if (origin && allowed.includes(origin)) {
    h['Access-Control-Allow-Origin'] = origin;
    h['Access-Control-Allow-Headers'] = 'Authorization';
    h['Access-Control-Allow-Methods'] = 'GET, OPTIONS';
    h['Access-Control-Max-Age'] = '86400';
  }
  return h;
}

const json = (body, status, headers) => new Response(JSON.stringify(body), {
  status, headers: { ...headers, 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
});

function jwtExp(token) {
  try {
    const p = token.split('.')[1].replace(/-/g, '+').replace(/_/g, '/');
    return JSON.parse(atob(p + '='.repeat((4 - (p.length % 4)) % 4))).exp * 1000;
  } catch (e) {
    return Date.now() + 10 * 60 * 1000;
  }
}

class GarminError extends Error {
  constructor(code, status) { super(code); this.code = code; this.status = status; }
}

async function bearer(env, force) {
  if (!force && cached && cached.exp - Date.now() > 60 * 60 * 1000) return cached.token;
  const res = await fetch(GARMIN + TOKEN_PATH, {
    method: 'POST', headers: { Accept: '*/*', Authorization: 'ApiKey ' + env.GARMIN_API_KEY },
  });
  if (res.status === 401 || res.status === 403) throw new GarminError('garmin_key', res.status);
  if (!res.ok) throw new GarminError('garmin', res.status);
  const token = (await res.text()).trim();
  cached = { token, exp: jwtExp(token) };
  return token;
}

async function garminGet(env, path, params) {
  const url = GARMIN + path + '?' + new URLSearchParams(params);
  for (let attempt = 0; attempt < 2; attempt++) {
    const res = await fetch(url, { headers: { Accept: 'application/json', Authorization: 'Bearer ' + await bearer(env, attempt > 0) } });
    if (res.ok) return res.status === 204 ? [] : res.json();
    if (res.status !== 401 || attempt > 0) {
      throw new GarminError(res.status === 401 || res.status === 403 ? 'garmin_key' : 'garmin', res.status);
    }
  }
  return [];
}

const isoDay = (d) => d.toISOString().slice(0, 10);

async function activities(env, since, typeFilter) {
  const end = isoDay(new Date(Date.now() + 36 * 3600 * 1000)); // Zeitzonen-Puffer
  const out = [];
  for (let start = 0; start < 2000; start += PAGE) {
    const params = { start, limit: PAGE, startDate: since, endDate: end };
    if (typeFilter) params.activityType = 'running';
    const page = await garminGet(env, SEARCH_PATH, params);
    const list = Array.isArray(page) ? page : (page && (page.activityList || page.activities)) || [];
    out.push(...list);
    if (list.length < PAGE) break;
  }
  return out;
}

export default {
  async fetch(req, env) {
    const headers = cors(req, env);
    if (req.method === 'OPTIONS') return new Response(null, { status: headers['Access-Control-Allow-Origin'] ? 204 : 403, headers });
    if (req.method !== 'GET') return json({ error: 'method' }, 405, headers);

    const auth = req.headers.get('Authorization') || '';
    if (!env.APP_TOKEN || auth !== 'Bearer ' + env.APP_TOKEN) return json({ error: 'app_token' }, 401, headers);

    const hour = Math.floor(Date.now() / 3600000);
    const n = (hits.get(hour) || 0) + 1;
    hits.clear();
    hits.set(hour, n);
    if (n > MAX_PER_HOUR) return json({ error: 'rate_limit' }, 429, headers);

    const url = new URL(req.url);
    try {
      if (url.pathname === '/runs') {
        const since = /^\d{4}-\d{2}-\d{2}$/.test(url.searchParams.get('since') || '')
          ? url.searchParams.get('since') : isoDay(new Date(Date.now() - 30 * 86400000));
        const runs = (await activities(env, since, true)).map(toAppRun).filter(Boolean);
        return json({ runs }, 200, headers);
      }
      if (url.pathname === '/check') {
        const since = isoDay(new Date(Date.now() - 60 * 86400000));
        const list = await activities(env, since, false);
        const latestRun = list.find(isRun);
        return json({
          ok: true,
          activities: list.length,
          types: [...new Set(list.map(typeKey))],
          fields: fieldShape(list[0]),
          latestRun: latestRun ? toAppRun(latestRun) : null,
        }, 200, headers);
      }
      return json({ error: 'not_found' }, 404, headers);
    } catch (e) {
      if (e instanceof GarminError) return json({ error: e.code, status: e.status }, 502, headers);
      return json({ error: 'worker', message: String(e && e.message) }, 500, headers);
    }
  },
};
