# luftraum-tool

Lufträume mehrerer Länder von [openAIP](https://www.openaip.net) laden, auf einer Karte auswählen und bereinigen und als OpenAir-Datei für XCSoar exportieren.

**Stand: Phase 0** (Grundlage). Es gibt den Kern (Abruf, Snapshot, OpenAir-Ausgabe, AIRAC) und ein Probe-Skript. Eine Oberfläche gibt es noch nicht.

## Aufbau

```
core/      reines JavaScript ohne Oberfläche, läuft im Browser, in der Android-WebView und in Node
  openaip.js    Abruf über die openAIP Core API (alle Seiten, Wiederholung bei 429)
  snapshot.js   Rohdaten mehrerer Länder zusammenführen (über die openAIP-ID)
  openair.js    OpenAir v2 für XCSoar (AC/AY, GND/FL/ft MSL/ft AGL, nur DP-Punkte, nur ASCII)
  airac.js      AIRAC-Zyklen offline berechnen
  enums.js      openAIP-Typen und -Klassen
tools/probe.mjs Phase-0-Test: Länder laden und Datei schreiben
test/           node --test
```

## API-Schlüssel

Den Schlüssel erzeugst du bei openAIP unter Profil → *API Clients*. Er kommt **nie** ins Repo und nie in den Sync-Ordner.

```bash
mkdir -p ~/.config/luftraum-tool
nano ~/.config/luftraum-tool/apikey     # nur den Schlüssel einfügen
chmod 600 ~/.config/luftraum-tool/apikey
```

## Probe

```bash
node --test "test/**/*.test.mjs"
node tools/probe.mjs LU CH
```

Das schreibt:

- einen Snapshot nach `data/` (wird von git ignoriert)
- `~/xcsoar-sync/airspace/luftraum-probe.txt`; Syncthing bringt die Datei aufs Handy

## Daten und Lizenz

- Der Code steht unter der MIT-Lizenz.
- Die Luftraumdaten stammen von openAIP und stehen unter CC BY-NC 4.0. Sie werden nicht im Repo gespeichert.
- openAIP wird von der Community gepflegt und ersetzt nicht das offizielle AIP.
