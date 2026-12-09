# Garmin-Import einrichten (einmalig, ca. 15 Minuten)

Der Worker ist ein kleines Programm bei Cloudflare. Er hält deinen Garmin-Key geheim, holt deine Läufe und gibt
sie an die App weiter. Die App selbst darf Garmin nicht direkt fragen (Garmin sperrt Browser-Anfragen).

**Geheimnisse gehören nur in den Worker.** Garmin-Key und App-Token nie ins Repo, nie in Chats, nie in Dateien
im Projekt. In die App kommt nur das App-Token (bleibt auf dem iPhone, nicht im Backup).

## 1. Garmin-Key erzeugen
1. Am Computer auf connect.garmin.com anmelden.
2. In den Kontoeinstellungen den Bereich für den persönlichen API-Key (Personal API) öffnen und einen Key erzeugen.
   Laufzeit: am bequemsten 1 Jahr. Garmin mailt vor dem Ablauf.
3. Key kopieren und gleich in Schritt 3 einfügen (nicht irgendwo speichern).

## 2. App-Token erzeugen
Im Terminal am Mac:

    openssl rand -hex 32

Die 64 Zeichen sind dein App-Token. Du brauchst es zweimal: im Worker (Schritt 3) und auf dem iPhone (Schritt 5).
Tipp: Am Mac kopieren und auf dem iPhone einfügen (gleiche Apple-ID, Handoff an = gemeinsame Zwischenablage).

## 3. Worker anlegen
1. dash.cloudflare.com → **Workers & Pages** → **Erstellen** → **Worker** („Hello World“).
2. Name: `satz-garmin` → **Bereitstellen**.
3. **Code bearbeiten** → den gesamten Inhalt ersetzen durch die Datei `worker/garmin.js`
   (aus dem Repo, z. B. https://github.com/kupferpaul/gym/blob/main/worker/garmin.js → „Raw“ → alles kopieren)
   → **Bereitstellen**.
4. Zurück zum Worker → **Einstellungen** → **Variablen und Geheimnisse** → **Hinzufügen**:
   - Typ **Geheimnis**, Name `GARMIN_API_KEY`, Wert: der Garmin-Key
   - Typ **Geheimnis**, Name `APP_TOKEN`, Wert: das App-Token
   - Typ **Text**, Name `ALLOWED_ORIGIN`, Wert: `https://kupferpaul.github.io`
   → **Bereitstellen**.
5. Die Adresse des Workers steht oben, etwa `https://satz-garmin.<dein-name>.workers.dev`.

## 4. Kurztest im Browser (optional)
`https://satz-garmin.<dein-name>.workers.dev/runs` öffnen → muss `{"error":"app_token"}` zeigen.
Das heißt: Worker läuft und lässt niemanden ohne Token rein.

## 5. App verbinden
1. Satz auf dem iPhone → Einstellungen → Laufen → **Garmin-Import**.
2. Worker-Adresse und App-Token eintragen → **Verbindung prüfen**.
3. Bei „Verbindung steht“: unter „Feldnamen von Garmin“ steht eine Liste. Davon einen Screenshot an Claude
   (nur Namen, keine Werte), damit die Zuordnung einmal gegen echte Daten geprüft wird.
4. **Speichern + abrufen**. Neue Läufe stehen auf dem Start-Screen unter „Knie eintragen“.

## Wenn etwas nicht geht
| Meldung | Ursache |
|---|---|
| App-Token passt nicht zum Worker | Token in App und Worker unterschiedlich (Leerzeichen?) |
| Garmin-Key erneuern | Key abgelaufen oder falsch → neuen Key erzeugen, im Worker `GARMIN_API_KEY` ersetzen |
| Worker nicht erreichbar | Adresse falsch oder kein Netz |
| Zu viele Abrufe | mehr als 30 Abrufe pro Stunde, kurz warten |

## Kosten und Grenzen
- Cloudflare Workers Free: 100.000 Anfragen pro Tag, die App braucht wenige pro Tag.
- Die App fragt beim Öffnen, höchstens alle 15 Minuten, und immer über „Speichern + abrufen“.
- Erster Abruf: die letzten 30 Tage. Danach ab 2 Tage vor dem letzten Abruf (falls die Uhr spät synchronisiert).
