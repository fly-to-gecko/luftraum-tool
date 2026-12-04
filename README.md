# luftraum-tool

Lufträume mehrerer Länder von [openAIP](https://www.openaip.net) laden, auf einer Karte auswählen und bereinigen und als OpenAir-Datei für XCSoar exportieren.

**Stand: Beta 0.11** – PC-Anwendung im Browser (Chrome, Edge oder anderer Chromium-Browser). Die Android-App (Phase 3) ist vorerst zurückgestellt.

- Länder laden, Karte (OpenTopoMap, OSM oder Satellit), Klick-Info mit Auswahlliste bei Überlappung
- Entfernen/Wiederherstellen (CTR nur mit Rückfrage), Liste der entfernten Lufträume
- Hervorheben nach Typ/Klasse, Untergrenze und Name, oder nach Gebiet: Kreis (Mittelpunkt + Radius in km) oder Rechteck auf der Karte ziehen, dann „Nur Gebiet behalten“ oder „Gebiet entfernen“
- **Bearbeitungsstände:** mehrere Auswahlen aus denselben Daten, jede mit eigener Löschliste und eigener Datei (z. B. Hauptdatei ohne Sperrgebiete + `sperrgebiete.txt`)
- Sammelaktionen: Hervorgehobene entfernen / nur Hervorgehobene behalten / zurückholen
- Details mit Frequenzen, Transpondercode, Aktivierung, Betriebszeit, Bemerkungen; Export schreibt `AF`/`AG`/`AX` für XCSoar
- Länderauswahl: ganz Europa. „Karten von openAIP laden“ lädt nur fehlende oder bei openAIP geänderte Länder (kurze Prüfung je Land); „Karten neu laden erzwingen“ lädt alles neu
- Bearbeitungsstand als Datei sichern und wieder laden; früher entfernte Lufträume werden in neuen Daten über einen Fingerabdruck wiedergefunden und als **Vorschlag** angezeigt (nicht automatisch entfernt)
- „Entfernte prüfen“: alle entfernten Lufträume des Stands zur letzten Kontrolle hervorheben
- **Flugplätze** (ab 0.6): openAIP-Flugplätze der gleichen Länder, als Punkte auf der Karte, mit eigenen Bearbeitungsständen (Art „Flugplätze“), Filtern (Platzart, Eigenschaften wie Windenstart/F-Schlepp/Belag/PPR, Pistenlänge, Name/ICAO, Länder), Entfernen, Vorschlägen nach Updates; Export als SeeYou-Wegpunktdatei (`.cup`) nach `waypoints/`
- Zielordner je Bearbeitungsstand wählbar: Unterordner im XCSoar-Ordner (gilt auf allen Geräten) oder ein Ordner außerhalb (nur in diesem Browser gemerkt)
- Hinweis auf neue Karten: beim Start (höchstens 1× pro Tag) oder per Knopf kurze Nachfrage bei openAIP je Land, ob es seit dem eigenen Datenstand Änderungen gibt; dazu Hinweis auf neue AIRAC-Zyklen
- Export als OpenAir in `airspace/` des XCSoar-Ordners
- **Eigene Lufträume und Wegpunkte** (ab 0.8): OpenAir-Dateien (.txt) und SeeYou-Wegpunkte (.cup) importieren; sie erscheinen auf der Karte, lassen sich je Bearbeitungsstand entfernen und werden mit ihrem Originaltext in die Dateien geschrieben. Bei Wegpunkt-Katalogen (z. B. Außenlandefelder) filtert das Tool nach Art (Wendepunkt, Berggipfel, Meldepunkt …) und nach Kategorie aus dem Namen („Kat A 2022“; Kat A–D wie bei streckenflug.at); die Beschreibung (Leitung(en), Unebenheiten …) bleibt in den Details und in der exportierten Datei erhalten. CUPX-Dateien (mit Bildern) zeigen die Bilder im Info-Fenster; Flugplatz-Stände lassen sich wahlweise als CUPX schreiben (z. B. für LX9000/SeeYou, nicht für XCSoar); für XCSoar schreibt das Tool auf Wunsch eine Details-Datei („WPT A/F-Details“) mit den Bildern dazu

## Benutzung

Das **[Handbuch](https://fly-to-gecko.github.io/luftraum-tool/handbuch/)** erklärt alles ausführlich mit Bildern (Einrichten, Bearbeiten, Bearbeitungsstände, eigene Wegpunkte, Export, XCSoar, Problemlösungen). Eine Kurzfassung gibt es im Tool über **„Anleitung“** oben links.

Die Bilder des Handbuchs erzeugt `node tools/handbuch-bilder.mjs data/<snapshot>.json` aus dem laufenden Programm (lokaler Server und Chrome nötig).

1. In **Chrome** oder **Edge** öffnen. Firefox und Safari können nicht direkt in Ordner schreiben (bei Brave standardmäßig abgeschaltet).
2. „XCSoar-Hauptordner wählen“ → `~/xcsoar-sync`.
3. API-Schlüssel eintragen (Hilfe über „?“), Länder wählen, „Karten von openAIP laden“.
4. Lufträume anklicken und entfernen, dann „OpenAir-Datei schreiben“.

Im Sync-Ordner entstehen:

| Datei | Inhalt |
|---|---|
| `luftraum-tool/snapshot-JJJJ-MM-TT.json` | openAIP-Rohdaten (Original); die letzten 3 bleiben erhalten |
| `luftraum-tool/decisions.json` | deine Bearbeitungsstände mit ihren Löschlisten |
| `luftraum-tool/custom.json` | importierte eigene Lufträume (OpenAir) und Wegpunkte (CUP) |
| `luftraum-tool/bilder/*.cupx` | importierte CUPX-Dateien, aus denen die Wegpunkt-Bilder gelesen werden |
| `luftraum-tool/changes.json` | Änderungen seit dem vorigen Datenstand (neu/geändert/weggefallen), bis „Als gesehen markieren“ |
| `airspace/<name>.txt` | je Luftraum-Stand eine OpenAir-Datei (Original minus Löschliste) |
| `waypoints/<name>.cup` | je Flugplatz-Stand eine Wegpunktdatei (SeeYou CUP) |
| `waypoints/<name>-details.txt`, `<name>-bilder/` | auf Wunsch: Wegpunkt-Details mit Bildern für XCSoar („WPT A/F-Details“) |

**Als App installieren:** In Chrome über das Installieren-Symbol in der Adressleiste
(oder Menü → „Streamen, speichern und teilen“ → „Seite als App installieren“),
in Edge über Menü → „Apps“ → „Diese Website als App installieren“.
Jeder Browser hat seinen eigenen Speicher: Schlüssel und Ordner dort neu eintragen.
Die App ist dieselbe Seite in eigenem Fenster: Sie lädt Updates weiter von GitHub,
Schlüssel, Einstellungen und Ordnerfreigabe bleiben im Browser, alle Daten im
gewählten Ordner auf dem eigenen Rechner. Ohne Netz startet die zuletzt geladene Version.

Lokal testen: `python3 -m http.server 8173 --bind 127.0.0.1` im Projektordner, dann http://localhost:8173.
Entwicklungsmodus ohne Ordner: `http://localhost:8173/?snapshot=data/<snapshot>.json`.

## Aufbau

```
index.html, app/   PC-Oberfläche (Karte, Listen, Ordnerzugriff)
vendor/   MapLibre GL 6.20 (BSD-3), lokal eingebunden
core/      reines JavaScript ohne Oberfläche, läuft im Browser, in der Android-WebView und in Node
  openaip.js    Abruf über die openAIP Core API (alle Seiten, Wiederholung bei 429)
  snapshot.js   Rohdaten mehrerer Länder zusammenführen (über die openAIP-ID)
  openair.js    OpenAir v2 für XCSoar
  airports.js   Flugplatz-Arten, Pisten, Filter, SeeYou-Stil
  cup.js        SeeYou-CUP-Ausgabe für XCSoar (AC/AY, GND/FL/ft MSL/ft AGL, nur DP-Punkte, nur ASCII)
  airac.js      AIRAC-Zyklen offline berechnen
  enums.js      openAIP-Typen und -Klassen
  categories.js Farben, Hervorhebungs-Filter, Höhenangaben
  fingerprint.js / decisions.js  Bearbeitungsstände, Löschlisten mit Fingerabdruck
  match.js      alte Löschungen in neuen Daten wiederfinden (Vorschläge)
  diff.js       Änderungen zwischen zwei Datenständen
  area.js       Gebiet (Kreis/Rechteck): Größe in km, berührt/liegt darin
  custom.js     eigene OpenAir-/CUP-/CUPX-Dateien einlesen (Kreisbögen, Höhen, CSV)
  zip.js        ZIP lesen/schreiben für CUPX (auch zwei aneinandergehängte Archive)
  countries.js  Länderliste Europa
tools/probe.mjs Phase-0-Test: Länder laden und Datei schreiben
tools/handbuch-bilder.mjs  Bilder fürs Handbuch erzeugen
handbuch/       Handbuch (HTML) mit Bildern
test/           node --test
```

## API-Schlüssel

Den Schlüssel erzeugst du bei openAIP unter Profil → *API Clients*. Er kommt **nie** ins Repo und nie in den Sync-Ordner. In der Web-App liegt er nur im Browserspeicher; für das Probe-Skript in einer Datei:

```bash
mkdir -p ~/.config/luftraum-tool
nano ~/.config/luftraum-tool/apikey     # nur den Schlüssel einfügen
chmod 600 ~/.config/luftraum-tool/apikey
```

## Probe-Skript (Kommandozeile)

```bash
node --test "test/**/*.test.mjs"
node tools/probe.mjs LU CH
```

Das schreibt:

- einen Snapshot nach `data/` (wird von git ignoriert)
- `~/xcsoar-sync/airspace/luftraum-probe.txt`; Syncthing bringt die Datei aufs Handy

## Haftungsausschluss

- Das Luftraum-Tool ist ein privates, kostenloses Hilfsmittel im Beta-Stadium. Die Nutzung erfolgt **auf eigene Gefahr**.
- Die Daten stammen von openAIP (von Freiwilligen gepflegt), nicht von der DFS oder einer anderen Behörde. Sie können
  unvollständig, veraltet oder fehlerhaft sein; auch beim Umwandeln können Fehler entstehen oder Lufträume ausgelassen werden.
- Die erzeugten Dateien sind **nicht zur alleinigen Navigation oder Flugvorbereitung** bestimmt. Maßgeblich sind AIP,
  amtliche ICAO-Karte, NOTAM und aktuelle Aktivierungen.
- Entfernte Lufträume fehlen in XCSoar – ohne Warnung. Das entscheidet jede Nutzerin und jeder Nutzer selbst.
- Die Verantwortung für die Flugdurchführung liegt immer beim verantwortlichen Luftfahrzeugführer.
- Keine Gewähr für Richtigkeit, Vollständigkeit und Aktualität. Haftung ausgeschlossen, soweit gesetzlich zulässig;
  unberührt bleibt die Haftung für Vorsatz und grobe Fahrlässigkeit sowie für Schäden an Leben, Körper oder Gesundheit.

Das Tool zeigt diesen Hinweis beim ersten Start und lässt ihn bestätigen; die OpenAir-Datei enthält ihn als Kommentar.

## Datenschutz

Das Tool sammelt keine Daten (kein Konto, kein Tracking, keine Cookies). API-Schlüssel und Einstellungen bleiben im
Browser, alle Dateien im gewählten Ordner. Technisch bedingt erhalten folgende Dienste beim Benutzen die IP-Adresse:
GitHub Pages (Auslieferung des Programms), openAIP (Datenabruf), OpenTopoMap, OpenStreetMap Foundation und Esri
(Kartenkacheln). Es gelten deren Datenschutzerklärungen.

## Entwicklung

Entwickelt von **Nadja** (GitHub: fly-to-gecko) – Fragen, Ideen und Fehlermeldungen gerne als
[Issue auf GitHub](https://github.com/fly-to-gecko/luftraum-tool/issues).

## Daten und Lizenz

- Der Code steht unter der MIT-Lizenz.
- Die Luftraumdaten stammen von openAIP und stehen unter CC BY-NC 4.0. Sie werden nicht im Repo gespeichert.
- openAIP wird von der Community gepflegt und ersetzt nicht das offizielle AIP.
