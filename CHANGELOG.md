# Changelog

Alle nennenswerten Änderungen an `ioBroker.huehnerkamera`.
Das Format orientiert sich an [Keep a Changelog](https://keepachangelog.com/de/1.1.0/),
die Versionierung folgt [Semantic Versioning](https://semver.org/lang/de/).

## [0.11.5] – 2026-12-31

### Behoben

- Morgenregel „spätestens öffnen“ gilt jetzt innerhalb eines Gnadenfensters (Default 10 min, `morningLatestGraceMin`) nach `morningLatest` statt nur in exakt einer Minute; ungültige Abend-Zeitfenster (`eveningNotBefore` nach `eveningLatest`) werden nicht mehr ausgewertet und einmalig geloggt.
- Dataset-Pruning und Größenlimit löschen jetzt auch die zugehörigen Label-Dateien; Auto-Labeling überschreibt vorhandene/manuell korrigierte Labels nicht mehr, filtert ungültige/NaN-Boxen und schreibt Labels atomar.
- Auto-Training: Fehlversuch wird quittiert (kein sofortiger Retry bis neue Labels), läuft nicht mehr parallel zu Zyklus/Hold, `close`-Handler fangen Fehler ab, Trainings-/Setup-Prozesse haben Timeouts, Modell-Backup wird nach Erfolg entfernt.
- Modell-Download: Größenlimit, manuelle Redirect-Prüfung, optionale SHA-256-Prüfung (`modelSha256`), Backup des vorherigen Modells mit Rollback bei Ladefehler.
- Digest-Client: Body-Limit, Fehler-Listener, ein Retry bei Netzwerkfehler, SHA-256/MD5-SESS Unterstützung, robustere Header-/Fehlerbehandlung; Kamera-Kanal wird validiert; VLM-Antworten werden auf Zählung/Boxen validiert; Detector serialisiert `detect()` und lehnt mehrdeutige Ausgabedimensionen ab.
- Persistente Button-/Training-States werden beim Start zurückgesetzt; `htmlEscape` escaped auch Hochkommata; `renderStat` escaped Werte; `waitForDoorClosed` wertet unbekannten Lichtzustand nicht mehr als „aus“; `closeDoorAndLight`/Regel-Schließen melden nur noch verifizierten Erfolg; `statusLoop` isoliert Teilfehler; Türhistorie/Metriken/Snapshots werden atomar geschrieben; Seed der Türhistorie führt Ereignisse zusammen statt zu überschreiben.
- Omlet: Feeder-`door`-Watcher löst keine Tür-Aktion mehr aus, Konfigurations-Updates sind serialisiert, Watcher/Subscriptions werden beim Stop aufgeräumt.
- Tools: `autolabel.py` zeichnet Previews korrekt und überspringt vorhandene Labels (`--overwrite`), `autolabel_blablador.py` behandelt Netzwerkfehler/Rate-Limit-Delay/ungültige Boxen robust, `train.py` entfernt veraltete Gewichte, prüft Verzeichnisse/doppelte Stems und schreibt Outputs atomar.

## [0.11.4] – 2026-12-29

### Behoben

- Erfolgsmeldungen mit „Tür geschlossen, Licht aus“ (Türregel/Licht-Preclose und Verzögerungsphase) werden erst gesendet, nachdem der konfigurierte Türstatus tatsächlich `closed` meldet und das Licht aus ist. Schlägt die Schließung fehl, wird keine falsche Erfolgsmeldung, sondern eine Fehlermeldung mit aktuellem Türstatus gesendet.
- Für diese Meldungen wird nach dem Schließen ein neues Kamerabild aufgenommen und angehängt, statt des zuvor während der Verzögerung aufgenommenen Bildes mit offener Tür und Licht an.
- Auch die Hold-Timeout-Meldung wartet auf den tatsächlichen Türschluss und nutzt das frische Bild; nach einem Schließ-Retry wird ebenfalls die geschlossene Tür abgewartet, bevor neu gezählt und benachrichtigt wird.

## [0.11.3] – 2026-12-28

### Behoben

- Gleiche Statusprüfung für Lichtbefehle wie für die Tür: `on`/`off` wird nur gesendet, wenn der Lichtstatus stabil `on` oder `off` ist. Bei `onpending`, `offpending` oder anderen Zwischenzuständen wird der Befehl verworfen; ist das Licht bereits im Zielzustand, wird nichts gesendet. Verhindert ein Hängenbleiben der Omlet-Autodoor durch Befehle während einer laufenden Aktion.

## [0.11.2] – 2026-12-28

### Behoben

- Aktuellen Türstatus vor dem Senden von `open`/`close`-Befehlen prüfen: Bei `closepending`, `openpending`, `stopping` oder anderen Zwischenzuständen wird kein Befehl an die Omlet-Autodoor gesendet. Ist die Tür bereits im Zielzustand (`open` beim Öffnen, `closed` beim Schließen), wird ebenfalls nichts gesendet. Verhindert, dass die Tür in einem ausstehenden Zustand hängen bleibt und nicht mehr steuerbar ist.

## [0.11.1] – 2026-12-28

### Behoben

- Omlet-Spiegel-Steuerung: Boolesche Schreibwerte für `door`, `light`, `doorstop` und `refresh` wurden als `undefined` an den Geräte-State weitergereicht und vom Watcher als falsy (`close`/`off`) interpretiert. Dadurch sendete die Morgenregel „schließen“ statt „öffnen“, und Schalter in der UI waren wirkungslos. `validateOmletValue()` liefert jetzt echte Boolean-Werte; `forwardMirrorWrite()` fällt zusätzlich auf den übergebenen Wert zurück.
- Omlet-Zwischenzustände (`closepending`, `openpending`, `stopping`) werden nicht mehr als Türwechsel gewertet. Dadurch löst manuelles Öffnen keinen falschen „manuell geschlossen“-Prüfzyklus mehr aus.
- Ein laufender Manuell-geschlossen-Prüfzyklus wird beim Öffnen der Tür abgebrochen; vor dem Versand der Fehlermeldung wird der aktuelle Türstatus geprüft. Keine falsche „bleibt geschlossen“-Nachricht mehr, wenn die Tür bereits wieder offen ist.
- Admin-`jsonConfig`: Nicht unterstütztes `placeholder` bei Zeit-Eingabefeldern entfernt; beseitigt die `huehnerkamera has an invalid jsonConfig`-Warnung in `admin.0`.

## [0.11.0] – 2026-12-27

### Hinzugefügt

- Automatikmodus `automationMode` mit drei Modi: `adapter` (Adapter-Automatik, Omlet auf `manual`), `omlet` (Omlet-Automatik + Sicherung) und `manual` (nur manuell); Migration aus den alten Flags `doorRulesEnabled`, `precloseHoldEnabled` und `retryEnabled`.
- Kompakte Automatisierungs-Statuskarte (`info.automationCardHtml`) mit Status-Badge, nächster geplanter Aktion, Lichtzeile und letzten Türzeiten; Türereignis-Historie (`info.doorHistory`, `info.doorHistoryHtml`, persistent in `door_history.json`).
- Wählbare Lichtstärke-Quelle: Omlet-Sensor oder externer Datenpunkt (`lightLevelSource`, `lightLevelStateId`) mit linearer Skalierung über `lightLevelExternalMax` (Default 1000).
- Tür-Sicherheitsleitplanken: Nachtruhe (`isNightLockActive()`), Begrenzung der Morgenregel auf das Fenster `morningEarliest..morningLatest`, zentraler Öffnungs-Guard in `setControl()`, manueller Schluss pausiert die Automatik für den Tag (`info.manualClosedDay`), Omlet-Tür-Automatik wird im Adapter-Modus auf `manual` gehalten und gesichert (`info.omletModesSaved`).
- Training als Entwicklungs-Feature (`devTrainingEnabled`, Default aus): RAM-Check (mindestens 3000 MB), isoliertes venv über `tools/setup_training.sh`, `tools/train.py` mit RAM-schonenden Defaults (`--batch 4 --workers 1`).
- Omlet-artige Statuskarte im Tab Tür (`info.omletCardHtml`), Gerätedetails per Hover (`info.omletDetailsHtml`), kombinierter Öffnungs-/Schließmodus (`omlet.doormode`) und Hinweis zur Omlet-Konfiguration (`info.doorConfigNoticeHtml`).

### Geändert

- Umfassende Admin-UX-Überarbeitung: Tooltips für alle Felder/Buttons/Statusanzeigen, aufgeräumte Tabs, Dark Mode, mobile Darstellung, barrierefreie Details, konsistente DE/EN-Texte, Lokalisierung dynamischer Karten und kompaktere Eingabefelder.
- README als vollständige Feldreferenz aller Tabs mit States-Tabelle, ohne Screenshots.
- Kamera-Tab: erkannte Zahl farbig hervorgehoben, Sollzahl und Wartezeit darunter, „Alle Hühner im Stall“ daneben; manuelle Bewertung (UI, Handler, States, Konfiguration) entfernt.
- Tür-Tab: kompakte Schalter und Buttons („Tür stoppen“, „Aktualisieren“), Omlet-Konfiguration im Adapter-Modus sichtbar als inaktiv markiert.
- Türregeln in „Abends schließen“ und „Morgens öffnen“ gegliedert; doppelte Header/Statusfelder im Automatisierungs-Tab entfernt.
- Modellstatus als kompakte HTML-Karte (`info.modelStatusHtml`), getrennte Anzeige von aktivem Zählmodell, lokalem ONNX-Modell und Vergleichsmessungen.

### Behoben

- Morgenregel öffnete außerhalb des Morgenfensters (Bug „spätestens 08:00 öffnet den ganzen Tag“); Öffnen jetzt nur zwischen `morningEarliest` und `morningLatest`.
- Manueller Schluss pausiert die Automatik zuverlässig bis Tagesende; Öffnen hebt die Pause auf.
- Zentrale Guards verhindern automatische Öffnungen während Nachtruhe oder manueller Tagessperre.

## [0.10.10] – 2026-12-27

### Geändert

- Automatischen Seiten-Reload nach Snapshot-Abruf entfernt; der Nutzer wechselt den Tab, um das Bild zu aktualisieren.

## [0.10.9] – 2026-12-27

### Geändert

- Konfigurationsseite nach Snapshot-Abruf neu laden, damit das Bild sofort aktualisiert wird.

## [0.10.8] – 2026-12-27

### Geändert

- Manuelle Ist-Zahl ist jetzt ein editierbares Zahlenfeld in der Konfiguration im Kamera-Tab (`jsonData`).

## [0.10.7] – 2026-12-27

### Behoben

- Letzte manuelle Bewertung kann verworfen werden; behebt falsche 0-Bewertungen.

## [0.10.6] – 2026-12-27

### Geändert

- Ist-Zahl-Feld bearbeitbar gemacht (Zahleneingabe mit Set-Button).

## [0.10.5] – 2026-12-27

### Behoben

- Fehlende `callBlablador`-Methode aus v0.10.4 ergänzt; Zählung über Blablador funktioniert wieder.

## [0.10.4] – 2026-12-27

### Behoben

- Absturz beim Start behoben (beim Refactoring verloren gegangener `onReady`-Handler); Lifecycle-Tests ergänzt.

## [0.10.3] – 2026-12-27

### Hinzugefügt

- Manuelle Bewertung: Ist-Zahl pro Snapshot eingeben und Trefferquote pro Modellversion verfolgen.

## [0.10.2] – 2026-12-27

### Geändert

- Kamera-Tab: separater Button zum Auswerten des aktuellen Snapshots ohne neues Abrufen.

## [0.10.1] – 2026-12-27

### Geändert

- Zählkonfiguration, aktuelle Zählerstände und lokales Training in den Kamera-Tab verschoben; KI-Tab enthält nur noch Modell-/Provider-Einstellungen.

## [0.10.0] – 2026-12-27

### Geändert

- Neues Konfig-Layout: erster Tab schaltet Tabs per Haken frei; Omlet-States in den Adapter-Objektbaum verschoben (`huehnerkamera.0.omlet.*`); Door-/Feeder-Tabs; Automatisierungen inline.
- Schreibzugriffe auf Omlet-Spiegel-States hinter `controlEnabled` gelegt; Steuerschalter oben im Door-Tab.

## [0.9.4] – 2026-12-27

### Geändert

- Bedingte Tabs: Tür-/Feeder- sowie Preclose-/Türregel-Tabs erscheinen nur, wenn die jeweilige Funktion aktiviert ist.

## [0.9.3] – 2026-12-27

### Behoben

- Ursprüngliche Config-Feldnamen nach der Tab-Zusammenführung wiederhergestellt (Blablador-/Preclose-/Türregel-Einstellungen wurden zurückgesetzt); Telegram-Tab wiederhergestellt und Migration für prefixed Keys ergänzt.

## [0.9.2] – 2026-12-27

### Geändert

- Konfig-Oberfläche auf 5 Tabs reduziert; Button zum Abrufen des Kamerabilds ergänzt.

## [0.9.1] – 2026-12-27

### Geändert

- Omlet-Oberfläche in separate Tabs für Integration, Tür und Feeder aufgeteilt.

## [0.9.0] – 2026-12-27

### Hinzugefügt

- Omlet-Tab zeigt alle ausgelesenen Werte und macht schreibbare Felder über Spiegel-States (`omlet.*` / `omletFeeder.*`) bedienbar.

## [0.8.1] – 2026-12-26

### Geändert

- Standard-Schwellen an Modell v2 angepasst (Konfidenz 0,25, IoU 0,30).

## [0.8.0] – 2026-12-26

### Hinzugefügt

- Letztes Kamerabild in der Konfig-Oberfläche.
- Eigener Blablador-Alias `alias-qwen4-35b` mit eingebautem Rate-Limiter.

## [0.7.0] – 2026-12-26

### Hinzugefügt

- Optionaler integrierter Omlet-Controller (Autodoor + Feeder) als Ersatz für das JavaScript-Script.
- Eigene Türregeln mit Lichtschwellen, frühestens/spätestens, Licht vor dem Schließen und manuellem Override.

## [0.6.0] – 2026-12-26

### Hinzugefügt

- Geplante Türschließung verzögern, wenn nicht alle Hühner im Stall sind: Licht/Tür offen halten, bis alle gezählt sind oder ein Timeout erreicht ist.

## [0.5.0] – 2026-12-26

### Hinzugefügt

- Erkennungsrate-Tracking: rollierende Trefferquote gegen Sollzahl/VLM-Referenz pro Modellversion und Messprotokoll (`metrics.json`).

## [0.4.0] – 2026-12-26

### Hinzugefügt

- Optionales Weitertrainieren im Echtbetrieb: neue Snapshots per Blablador auto-labeln und lokales Modell automatisch nachtrainieren, inklusive Rollback bei Fehlern.

## [0.3.0] – 2026-12-26

### Hinzugefügt

- Optionale Zählung über die Blablador-VLM-API als Alternative zum lokalen ONNX-Modell; Blablador-Auto-Label-Tool.

## [0.2.0] – 2026-12-26

### Hinzugefügt

- Automatischer Modell-Download aus GitHub-Releases und Sammeln von Trainingsbildern.
- Konfigurationsschalter (Steuerung/Benachrichtigungen), Dataset-Limits, manuelle Tür-/Lichtsteuerung, Trainings-Trigger und mitgelieferte Trainings-Tools im Adapter-Paket.

## [0.1.0] – 2026-12-26

### Hinzugefügt

- Erstveröffentlichung: Tür-Trigger, Kamera-Snapshot, lokale ONNX-Zählung, Telegram-Alarme und Retry mit Licht.
