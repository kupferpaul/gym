// Datenquellen für Läufe: manuell und Garmin (Import über den Cloudflare Worker in worker/garmin.js).
// Gleiche Form, Abgleich über externalId, ohne Kniewert = unvollständig ("Knie fehlt").

export const SOURCES = {
  manual: { id: 'manual', label: 'Manuell' },
  garmin: { id: 'garmin', label: 'Garmin' },
};

const dayOfRun = (r) => String(r.date).slice(0, 10);
const LINK_TOLERANCE = 0.1;

// Ein vom Worker geholter Lauf → neue oder verknüpfte Läufe.
// - schon importiert (externalId): übersprungen
// - Handeintrag am selben Tag ohne externalId, Distanz ±10 %: verknüpft (Garmin-ID, fehlende Puls-/Kadenzwerte)
// - sonst neu mit source "garmin", ohne Kniewert; Laufart aus typeFor, Training des Tages aus sessionFor
// Ergebnis: { added: [Lauf], linked: [Lauf] } – die Läufe sind fertig zum Speichern.
export function mergeImported(runs, imported, { makeId, typeFor = () => 'kurz', sessionFor = () => null }) {
  const added = [];
  const linked = [];
  const all = runs.slice();
  imported.forEach((g) => {
    if (!g || !g.externalId || !(g.distanceKm > 0) || !(g.durationSec > 0)) return;
    if (findByExternalId(all, g.externalId)) return;
    const twin = all.find((r) => !r.externalId && dayOfRun(r) === dayOfRun(g)
      && Math.abs(r.distanceKm - g.distanceKm) <= LINK_TOLERANCE * Math.max(r.distanceKm, g.distanceKm));
    if (twin) {
      const run = {
        ...twin, externalId: g.externalId,
        avgHr: twin.avgHr != null ? twin.avgHr : num(g.avgHr),
        maxHr: twin.maxHr != null ? twin.maxHr : num(g.maxHr),
        cadenceSpm: twin.cadenceSpm != null ? twin.cadenceSpm : num(g.cadenceSpm),
      };
      all[all.indexOf(twin)] = run;
      linked.push(run);
      return;
    }
    const run = makeRun({
      date: g.date, distanceKm: g.distanceKm, durationSec: g.durationSec, kneeDuring: null,
      runType: typeFor(g, all), surface: g.surface === 'Laufband' ? 'Laufband' : 'draußen',
      avgHr: g.avgHr, maxHr: g.maxHr, cadenceSpm: g.cadenceSpm, externalId: g.externalId,
      sessionId: sessionFor(dayOfRun(g)),
    }, 'garmin', makeId);
    all.push(run);
    added.push(run);
  });
  return { added, linked };
}

// Ab wann der Worker fragen soll: 2 Tage vor dem letzten Abruf (späte Uhr-Syncs), beim ersten Mal 30 Tage.
export function sinceDate(lastSyncIso, todayIso) {
  const base = lastSyncIso ? lastSyncIso.slice(0, 10) : todayIso;
  const d = new Date(base + 'T12:00:00Z');
  d.setUTCDate(d.getUTCDate() - (lastSyncIso ? 2 : 30));
  return d.toISOString().slice(0, 10);
}

// Fehlercode vom Worker → Text für die App.
export function garminErrorText(code) {
  return {
    app_token: 'App-Token passt nicht zum Worker.',
    garmin_key: 'Garmin-Key erneuern (abgelaufen oder ungültig).',
    rate_limit: 'Zu viele Abrufe, später nochmal.',
    garmin: 'Garmin antwortet gerade nicht.',
    network: 'Worker nicht erreichbar.',
  }[code] || 'Abruf fehlgeschlagen.';
}

const num = (v) => (v === '' || v == null || !isFinite(Number(v)) ? null : Number(v));

// Normalisiert einen Lauf aus beliebiger Quelle ins App-Format (eine Zeile pro Lauf, Sheet-tauglich).
export function makeRun(fields, source = 'manual', makeId) {
  return {
    id: fields.id || makeId(),
    date: fields.date,
    distanceKm: Math.round(Number(fields.distanceKm) * 100) / 100,
    durationSec: Math.round(Number(fields.durationSec)),
    kneeDuring: num(fields.kneeDuring),
    kneeMorning: fields.kneeMorning || null,
    runType: fields.runType || 'kurz',
    surface: fields.surface || 'draußen',
    avgHr: num(fields.avgHr),
    maxHr: num(fields.maxHr),
    cadenceSpm: num(fields.cadenceSpm),
    note: fields.note ? String(fields.note) : '',
    source,
    externalId: fields.externalId || null,
    sessionId: fields.sessionId || null,
    morningSkipped: !!fields.morningSkipped,
  };
}

// Für den späteren Import: schon vorhandene Aktivität erkennen.
export function findByExternalId(runs, externalId) {
  return externalId ? runs.find((r) => r.externalId === externalId) || null : null;
}
