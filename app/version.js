// Version der App. Bei jeder Veröffentlichung erhöhen (auch in package.json).
// 0.x = Beta. 0.1 Grundlage, 0.2 PC-Oberfläche, 0.3 Bearbeitungsstände/Funkdaten,
// 0.4 Stand sichern/laden, Vorschläge, Länder nachladen; 0.4.2 Länderfilter beim Hervorheben; 0.4.3 Menü klappt selbst zu; 0.4.4 Service Worker gegen veraltete Programmteile; 0.4.5 Länder-Menü schließt nach Auswahl; 0.4.6 Menü klappt in der Leiste auf statt zu überdecken; 0.4.7 Filter im Prüfmodus.
// 0.5 Hinweis auf neue Karten bei openAIP beim Start; 0.5.1 nur 1× pro Tag, Ergebnis sichtbar.
// 0.6 Flugplätze (openAIP → SeeYou .cup) mit Filtern, Ständen und Vorschlägen wie bei Lufträumen; 0.6.1 Zielordner je Stand; 0.6.2 Warnung bei Unterordner als Hauptordner; 0.6.3 Satellitenkarte; 0.6.4 installierbar als App (Manifest, Symbol); 0.6.5 deutlicher Hinweis, wenn die Ordnerfreigabe nach Neustart fehlt; 0.6.6 Browser-Hinweis nennt Edge/Firefox/Safari, Knopf „Anleitung“; 0.6.7 Haftungshinweis beim ersten Start, Datenschutz, Hinweis in der OpenAir-Datei; 0.6.8 XCSoar-Menüpfad in der Export-Meldung wie in der Anleitung; 0.6.9 Hinweis „Entwickelt von Nadja“ mit Logo und GitHub-Link; 0.6.10 nur Vorname; 0.6.11 CUP-Beschreibung ohne Doppelungen, weitere Frequenzen (ohne Ground), Pistenpaare korrekt; 0.6.12 Platzfrequenz mit Rufnamen in der Beschreibung.
// 0.7 Änderungen nach Karten-Update: neu/geändert/weggefallen, Re-Importe erkannt, „Neue hervorheben“; 0.7.1 CUP-Beschreibung ohne Nebenpisten (mehr Platz für Frequenzen); 0.7.2 Hauptpiste mit Kennung, Maßen und Belag in der Beschreibung.
// 0.8 Eigene Lufträume (OpenAir) und Wegpunkte (CUP) importieren, je Stand behalten/entfernen, Export im Originaltext.
// 0.8.1 Filter für eigene Wegpunkte: Kategorie aus dem Namen (Kat A/B), Hinweise aus der Beschreibung.
// 0.8.2 Hinweis-Filter wieder entfernt (Beschreibung bleibt in Details und Export), nur Kategorie-Filter.
// 0.9.0 CUPX: Import mit Bildern (Anzeige im Info-Fenster), Export-Format CUP/CUPX je Flugplatz-Stand.
// 0.9.1 Kategorie-Filter: Option „Sonstige“ (ohne Kategorie, auch openAIP-Flugplätze).
// 0.9.2 Filter „Eigene Wegpunkte: Art“ (Wegpunkt, Berggipfel, Meldepunkt … aus der CUP-Stil-Spalte).
// 0.10.0 Bilder für XCSoar: Details-Datei (WPT A/F-Details, image=) + Bilderordner je CUP-Stand.
// 0.10.1 Handbuch (handbuch/) mit Bildern; Knopf „Handbuch“; Filter ohne „nullnull“.
// 0.11.0 Gebiet als Filter: Kreis (Radius in km) oder Rechteck auf der Karte ziehen; behalten/entfernen.
// 0.11.1 „Auswahl auf Karte“ als eigener Bereich, Radius-Feld weg, Auswahl verschwindet nach Behalten/Entfernen; [hidden] wirkt überall.
export const APP_VERSION = '0.11.1';
export const APP_STAGE = 'Beta';
