# ioBroker.huehnerkamera

ioBroker-Adapter zur Überwachung einer Kamera im Hühnerstall (Annke/Hikvision-OEM mit ISAPI).

## Funktionen

- **Tür-Trigger:** beobachtet einen fremden Türstatus-Datenpunkt (z. B. `0_userdata.0.omlet.Lotta_s_autodoor.doorstate`). Sobald die Tür von `open` auf `closed` wechselt, startet die Prüfung.
- **Snapshot:** holt per ISAPI (`/ISAPI/Streaming/channels/<channel>/picture`, HTTP-Digest) ein Bild von der Kamera und speichert es im Instanz-Datenverzeichnis (`snapshot.jpg`).
- **Lokale Zählung:** zählt Hühner mit einem lokalen YOLO-ONNX-Modell (`onnxruntime-node`, kein Cloud-Zwang).
- **Lichtstärke-Quelle:** integrierter Omlet-Lichtsensor oder externer ioBroker-Datenpunkt (z. B. Lux-Sensor), linear auf 0–100 % skaliert über `lightLevelExternalMax`.
- **Manuelle Steuerung jederzeit:** Die Gerätesteuerung im Tab „Tür (Autodoor)“ (Tür auf/zu, Licht, Stopp, Aktualisieren, Geräte-Konfiguration) ist immer verfügbar, sofern Omlet aktiviert und die API erreichbar ist. Zusätzlich: States `control.door` (true = auf) und `control.light` (true = an).
- **Automatik-Modus (`automationMode`):** `Adapter-Automatik` (eigene Licht-/Zeitregeln; Omlet-Tür-Automatik wird automatisch auf manuell gestellt und beim Abschalten wiederhergestellt), `Omlet-Automatik + Sicherung` (Omlet bleibt Herr der Tür, Adapter sichert mit Schließverzögerung/Retry ab) oder `Nur manuell`. Alte Konfigurationen werden beim Start automatisch aus `doorRulesEnabled`/`precloseHoldEnabled`/`retryEnabled` abgeleitet.
- **Schließverzögerung:** Fehlen beim Schließen Hühner, schaltet der Adapter das Licht ein, öffnet die Tür und hält sie offen (bis Sollzahl erreicht oder `precloseHoldMin` abgelaufen), zählt alle `precloseCheckIntervalMin` Minuten neu. In der Omlet-Sicherung zusätzlich X Minuten vor der geplanten Schließzeit (`precloseCloseTimeStateId`/`precloseTime`). Wird die Tür von Hand geschlossen, bleibt sie geschlossen; die Verzögerung endet und die Automatik pausiert für diesen Tag. Türregeln gelten nur in ihren Zeitfenstern (Morgenöffnung nur zwischen frühestens und spätestens). Nachtruhe: zwischen abendlichem „spätestens“ (Standard 22:00) und morgendlichem „frühestens“ (Standard 06:00) sind automatische Türöffnungen zentral blockiert – nur manuelle Eingriffe (Tab Tür, `control.door`, `force_open`/`hold_open`) öffnen dann.
- **Retry (nur im Modus Omlet-Automatik + Sicherung, `retryEnabled`):** sind nicht alle Hühner drin, kann der Adapter nach Wartezeit Licht einschalten, die Tür öffnen, nach Lichtdauer schließen und erneut prüfen (begrenzte Versuche + Zeitfenster).
- **Live-Status & Türhistorie:** States `info.automationMode`, `info.nextAction`, `info.lightLevel`, `info.lightLevelRaw`, `info.lightLevelSource`, `info.precloseStatus` und `info.doorHistory` (letzte 8 Öffnungs-/Schließereignisse mit Uhrzeit und Auslöser, persistent in `door_history.json`).
- **Benachrichtigungen schaltbar:** Telegram-Nachrichten werden nur bei `notificationsEnabled = true` gesendet (Abweichung/Fehler mit Bild; optional auch Erfolg).
- **Trainingsdaten:** Adapter sammelt Snapshots unter `<Instanz>/dataset/images`, mit Tage- und Größenlimit (`datasetMaxMB`, Schutz vor Überlauf; älteste Bilder werden entfernt).
- **Modell-Management:** lädt `model.onnx` automatisch aus dem GitHub-Release (URL konfigurierbar), Button-State `control.updateModel`.
- **Training (Entwicklungs-Feature, Standard aus):** Nur für Systeme mit mindestens 3 GB RAM. Im Tab „KI & Modell“ über `devTrainingEnabled` freischalten; der Adapter lehnt Training sonst mit Hinweis ab. `tools/setup_training.sh` richtet ein isoliertes venv (`<Instanz>/training_venv`, CPU-PyTorch + Ultralytics) ein — per Button „Trainingsumgebung einrichten“ oder manuell. Danach über den Button (bzw. State `control.trainModel`, optional mit eigenem `trainScript`) das Training starten; `tools/train.py` exportiert ONNX (RAM-schonend mit `--batch 4 --workers 1`), `tools/autolabel.py` / `tools/autolabel_blablador.py` labeln vor, `tools/publish_model.sh` veröffentlicht das Release-Asset. `autoTrainEnabled` bleibt standardmäßig aus.
- **Weitertrainieren im Echtbetrieb (optional):** `autoLabelSnapshots` labelt neue Trainingsbilder per Blablador (Boxen → YOLO-Labels), `autoTrainEnabled` + `autoTrainEveryN` startet automatisch ein Nachttraining, sobald N neue gelabelte Bilder vorliegen. Vor dem Training wird `model.onnx` gesichert (`.bak`) und bei Fehler automatisch wiederhergestellt.

## States

| State | Typ | Beschreibung |
|---|---|---|
| `info.connection` | boolean | Kamera erreichbar |
| `info.status` | string | `idle` / `waiting` / `waiting_retry` / `reopening` / `verifying` / `training` / `done` / `failed` |
| `info.count` | number | zuletzt gezählte Hühner |
| `info.allInside` | boolean | Zählung == Sollzahl |
| `info.modelLoaded` | boolean | ONNX-Modell geladen |
| `info.lastCheck` | string | Zeitpunkt der letzten Zählung (ISO) |
| `info.lastSnapshot` | string | Pfad zum letzten Snapshot |
| `info.lastError` | string | letzter Fehler |
| `info.modelPath` | string | Pfad des Zählmodells |
| `info.datasetDir` | string | Verzeichnis der Trainingsbilder |
| `info.datasetSizeMB` | number | Größe der Trainingsbilder |
| `info.labeledCount` | number | Anzahl gelabelter Trainingsbilder |
| `info.lastTrainingCount` | number | gelabelte Bilder beim letzten Training |
| `info.recognitionRate` | number | rollierende Erkennungsrate (Zählung == Sollzahl, letzte 20 Prüfungen der aktiven Modellversion, %) |
| `info.vlmAgreementRate` | number | Übereinstimmung mit Blablador-Referenzzählung (letzte 50 Vergleiche, %) |
| `info.evaluationCount` | number | Prüfungen der aktiven Modellversion |
| `info.modelVersion` | string | aktive Modellversion (lokale mtime/size oder Blablador-Alias) |
| `info.metricsFile` | string | Pfad zum JSON-Messprotokoll (`metrics.json`, letzte 500 Prüfungen) |
| `info.doorState` | string | gespiegelter Türstatus (open/closed) |
| `info.trainingActive` | boolean | Training läuft |
| `info.trainingSetupActive` | boolean | Trainingsumgebung wird eingerichtet |
| `control.checkNow` | boolean | manuelle Prüfung starten |
| `control.updateModel` | boolean | Modell erneut herunterladen/laden |
| `control.trainModel` | boolean | Training starten (Entwicklungs-Feature; ohne `trainScript` wird das mitgelieferte `tools/train.py` verwendet) |
| `control.installTrainingDeps` | boolean | Trainingsumgebung einrichten (venv + Abhängigkeiten) |
| `control.door` | boolean | Tür steuern (jederzeit) |
| `control.light` | boolean | Licht steuern (jederzeit) |
| `info.countingBackend` | string | aktive Zählmethode (`local` / `blablador`) |
| `info.precloseStatus` | string | Status der Türschließ-Verzögerung (`idle` / …) |
| `info.lightLevel` | number | aktueller Lichtwert für die Türregeln |
| `control.manualCount` | number | manuell gesetzte Ist-Zahl |
| `info.actualAccuracyRate` | number | Trefferquote der letzten manuellen Bewertungen (%) |
| `info.manualEvaluations` | number | Anzahl gespeicherter manueller Bewertungen |
| `control.doorAutoMode` | string | Tür-Automatikmodus (`auto` / `force_open` / `force_close` / `hold_open`) |

| `info.lightLevelRaw` | number | Rohwert der Lichtquelle (z. B. lux) |
| `info.lightLevelSource` | string | aktive Lichtquelle (Omlet oder externer Datenpunkt) |
| `info.automationMode` | string | aktiver Automatikmodus (Adapter / Omlet + Sicherung / Nur manuell) |
| `info.nextAction` | string | nächste geplante oder laufende Aktion |
| `info.doorHistory` | string | letzte Öffnungs-/Schließereignisse (max. 8) |
| `info.lastDoorOpen` | string | zuletzt bekannte Öffnungszeit der Tür |
| `info.lastDoorClose` | string | zuletzt bekannte Schließzeit der Tür |
| `info.precloseStatusText` | string | Verzögerungsstatus im Klartext |
| `info.lightLevelSummary` | string | Lichtwert, Rohwert und Quelle in einer Zeile |
## Omlet-Controller & eigene Türregeln (optional)

- **Tab „Allgemein → Omlet-Verbindung“:** integrierter Omlet-Controller (Autodoor + Feeder) als Ersatz für das ioBroker-JavaScript. Behält die States unter `0_userdata.0.omlet.<Gerät>`. Token, Base-URL, Basis-DP und Polling-Intervall sind konfigurierbar. Bei Aktivierung das alte Script deaktivieren.
- **Tab „Automatisierung → Türregeln (Licht & Zeiten)“:** eigene Regeln, die die Lichtautomatik der Tür übersteuern (separat aktivierbar über `doorRulesEnabled`):
  - Abends: schließen wenn Licht ≤ `yy %`, nicht vor `xx`, spätestens `zz`, Licht `N` Minuten vor dem Schließen an.
  - Morgens: öffnen wenn Licht ≥ `xx %`, frühestens `uu`, spätestens `oo`.
  - Fehlen beim Schließen Hühner, greift die Hold-Logik aus „Türschließung verzögern“.
  - Manueller Override: State `control.doorAutoMode` = `auto` / `force_open` / `force_close` / `hold_open`.

## Zählmethoden

Im Tab „KI & Modell“ gibt es die Auswahl **Zählmethode**:

- **Lokal (Standard):** lokales YOLO-ONNX-Modell im Adapter, keine Cloud.
- **Blablador (API):** Snapshot wird an die multimodale Blablador-API geschickt und dort gezählt (Tab „KI & Modell“). Empfohlenes, eigenes Modell: `alias-qwen4-35b` (Qwen4 35B, multimodal, eigenes 20/min-Bucket; Adapter begrenzt auf 16/min und 3 s Mindestabstand). Fallback: `alias-code` (40/min). Praktisch als Alternative oder Übergangslösung, während das lokale Modell noch trainiert wird. Trainingsbilder werden in beiden Modi gesammelt.
  - API-Key von https://token.blablador.fz-juelich.de (wird verschlüsselt gespeichert).
  - Immer Alias-Namen verwenden; bei HTTP 429 wird das `Retry-After` abgewartet.
- **Letztes Kamerabild:** Im Tab „Kamera“ zeigt `imageSendTo` den letzten Snapshot direkt in der Konfig-Oberfläche (Admin ≥ 7.7.28).

## Zählmodell (lokal)

Der Adapter erwartet ein YOLO-Detektionsmodell im ONNX-Format (YOLOv8/YOLO11-Standardexport, Ausgabe `[1, 4+nc, N]`, Eingabe `1x3xSxS`, z. B. 640x640).
Pfad: `modelPath`, Standard `<Instanz-Datenverzeichnis>/model.onnx`
(z. B. `/opt/iobroker/iobroker-data/huehnerkamera.0/model.onnx`).

Fehlt das Modell, versucht der Adapter es beim Start vom Release zu laden
(`https://github.com/hoak2/ioBroker.huehnerkamera/releases/latest/download/model.onnx`).
Ohne Modell laufen Trigger/Snapshot weiter, die Zählung bleibt deaktiviert.

### Trainings-Workflow

> Training ist ein Entwicklungs-Feature für Hosts mit mindestens 3 GB RAM (`devTrainingEnabled` im Tab „KI & Modell“ aktivieren).

1. Adapter sammelt Snapshots unter `/opt/iobroker/iobroker-data/huehnerkamera.0/dataset/images/`.
2. Trainingsumgebung einrichten (Button „Trainingsumgebung einrichten“ oder auf dem Host):
   ```bash
   bash tools/setup_training.sh --venv /opt/iobroker/iobroker-data/huehnerkamera.0/training_venv
   # Debian/Ubuntu ggf. vorher: sudo apt-get install python3-venv
   ```
3. Bilder auf einen Rechner mit Python/Ultralytics kopieren:
   ```bash
   pip install -r tools/requirements.txt
   # Variante A: lokales YOLO-World-Vorlabeln
   python tools/autolabel.py --images dataset/images --labels dataset/labels --previews previews
   # Variante B: Blablador-VLM (multimodal, deutlich treffsicherer bei angeschnittenen Hühnern)
   BLABLADOR_API_TOKEN=... python tools/autolabel_blablador.py \
       --images dataset/images --labels dataset/labels --previews previews
   ```
   Previews prüfen und Labels ggf. korrigieren (leere `.txt` = keine Hühner).
4. Trainieren und ONNX exportieren:
   ```bash
   python tools/train.py --images dataset/images --labels dataset/labels --output dist/model.onnx
   ```
5. Als GitHub-Release-Asset veröffentlichen (wird vom Adapter automatisch geladen):
   ```bash
   tools/publish_model.sh model-v1
   ```
   Oder `model.onnx` manuell ins Instanz-Datenverzeichnis legen.

## Installation von GitHub

Im ioBroker-Admin unter Adapter → Expertenmodus → Installieren aus eigener Quelle → GitHub:
`https://github.com/hoak2/ioBroker.huehnerkamera`

Oder auf der Konsole:

```bash
iobroker url https://github.com/hoak2/ioBroker.huehnerkamera
```

## Konfiguration – alle Felder

Im ioBroker-Admin unter **Instanzen → huehnerkamera.0 → Konfiguration**. Jedes Feld zeigt beim Überfahren mit der Maus einen Tooltip mit derselben Kurzbeschreibung wie unten. Tabellen mit `hidden`-Bedingungen zeigen, wann ein Tab bzw. Feld sichtbar ist. Bei aktiver Omlet-Integration setzt der Adapter die internen Datenpunkte für Türstatus/-steuerung automatisch; manuell geschaltet wird im Tab „Tür (Autodoor)“. Geheime Werte (Passwörter, Tokens, API-Keys) werden über `encryptedNative`/`protectedNative` verschlüsselt gespeichert.

### Allgemein (`tabConfig`)

#### Funktionen

| Feld | Key | Typ | Standard | Beschreibung |
|---|---|---|---|---|
| Kamera aktiv | `cameraEnabled` | checkbox | `true` | Schaltet die Kamera-Tabs (Kamera, KI & Modell) frei. Ohne Kamera arbeitet der Adapter nur mit den Omlet-Tabs. |
| Omlet-Integration aktiv (Script ersetzen) | `omletEnabled` | checkbox | `false` | Aktiviert die integrierte Omlet-API-Anbindung für Autodoor und Feeder. Das alte ioBroker-Script dann deaktivieren, damit nicht zwei Controller auf die Geräte zugreifen. |
| Omlet Autodoor aktiv | `omletAutodoorEnabled` | checkbox | `false` | Zeigt den Tab „Tür (Autodoor)“ und aktiviert die Tür-/Lichtsteuerung über die Omlet-API. |
| Omlet Feeder aktiv | `omletFeederEnabled` | checkbox | `false` | Zeigt den Tab „Feeder“ mit Status und Konfiguration des Omlet-Feeders. |
| Benachrichtigungen aktivieren (Telegram) | `notificationsEnabled` | checkbox | `false` | Aktiviert Telegram-Benachrichtigungen (Abweichungen, Fehler, optional Erfolg). Ohne Haken werden keine Nachrichten versendet. |

#### Omlet-Verbindung

| Feld | Key | Typ | Standard | Beschreibung |
|---|---|---|---|---|
| Omlet API-Token | `omletToken` | password | leer (verschlüsselt) | Persönlicher Omlet-API-Token (wird verschlüsselt gespeichert). |
| Omlet Base-URL | `omletBaseUrl` | text | `https://x107.omlet.co.uk/api/v1` | Basis-URL der Omlet-Cloud-API; normalerweise unverändert lassen. |
| Omlet Abfrageintervall (Sekunden) | `omletRefreshSec` | number | `300` | Abstand zwischen zwei Omlet-Abfragen in Sekunden. Kleiner = schneller, aber mehr API-Aufrufe. |

#### Lichtstärke-Quelle

| Feld | Key | Typ | Standard | Beschreibung |
|---|---|---|---|---|
| Lichtwert-Quelle | `lightLevelSource` | select | `omlet` | Woher der Lichtwert für Türregeln, Lichtsensor-Schließung und manuelle Schließung kommt: integrierter Omlet-Lichtsensor (0–100 %) oder ein eigener ioBroker-Datenpunkt (wird über „Maximalwert bei 100 %“ auf 0–100 % skaliert). |
| Externer Lichtwert-Datenpunkt (Rohwert, z. B. lux) | `lightLevelStateId` | objectId | `huehnerkamera.0.omlet.currentlightlevel` | ioBroker-State mit dem aktuellen Roh-Lichtwert (z. B. Lux), z. B. ein externer Helligkeitssensor. Wird nur bei Quelle „Externer Datenpunkt“ verwendet und über „Maximalwert bei 100 %“ umgerechnet. |
| Externer Maximalwert bei 100 % (z. B. 1000 lux) | `lightLevelExternalMax` | number | `1000` | Rohwert des externen Sensors, der 100 % entspricht (z. B. 1000 bei einem Lux-Sensor). Der Wert wird linear auf 0–100 % umgerechnet und bei 100 % begrenzt; 0 entspricht 0 %. |

> Weitere Einstellungen folgen in den freigeschalteten Tabs.

### Kamera (`tabCamera`)

> Sichtbarkeit: `!data.cameraEnabled`

#### Kamera-Verbindung

| Feld | Key | Typ | Standard | Beschreibung |
|---|---|---|---|---|
| Kamera-IP / Host | `cameraHost` | text | `192.168.88.202` | IP-Adresse oder Hostname der Überwachungskamera (z. B. 192.168.1.100). |
| HTTP-Port | `cameraPort` | number | `80` | HTTP-Port der Kamera-ISAPI-Schnittstelle, meist 80. |
| Kamera-Benutzer | `cameraUser` | text | leer | Benutzername für den Kamerazugriff (ISAPI). |
| Kamera-Passwort | `cameraPassword` | password | leer (verschlüsselt) | Passwort des Kamerabenutzers (wird verschlüsselt gespeichert). |
| Snapshot-Kanal | `cameraChannel` | select | `101` | ISAPI-Kanal für den Snapshot (typisch 101 = Hauptstream). |
| Timeout (Sekunden) | `cameraTimeoutSec` | number | `10` | Zeitlimit in Sekunden für den Snapshot-Abruf. |

#### Snapshot & Auswertung

| Feld | Key | Typ | Standard | Beschreibung |
|---|---|---|---|---|
| Letztes Kamerabild (Snapshot) | `lastSnapshotImage` | imageSendTo | Bildanzeige | Zeigt das zuletzt gespeicherte Kamerabild aus dem Instanz-Datenverzeichnis (snapshot.jpg). |
| Neues Bild abrufen | `fetchSnapshotBtn` | sendTo | Button (`fetchSnapshot`) | Holt ein neues Bild von der Kamera und speichert es als snapshot.jpg. |
| Aktuelles Bild auswerten | `countSnapshotBtn` | sendTo | Button (`countSnapshot`) | Lässt das zuletzt abgerufene Bild durch die gewählte Zählmethode (lokal oder Blablador) auswerten. |

#### Zählung

| Feld | Key | Typ | Standard | Beschreibung |
|---|---|---|---|---|
| Sollzahl Hühner | `targetCount` | number | `6` | Wie viele Hühner normalerweise im Stall sein sollen. Weniger erkannte Hühner lösen Alarm/Retry aus. |
| Ist-Zahl (tatsächlich im Stall) | `manualActualCount` | number | `0` | Tatsächlich im Stall befindliche Anzahl für die manuelle Bewertung der Zählung. |
| Erkannte Zahl (aktuelles Bild) | `infoCountState` | state | Anzeige (`info.count`) | Vom Modell auf dem aktuellen Snapshot erkannte Hühneranzahl. |
| Wartezeit nach Türschluss (Minuten) | `checkDelayMin` | number | `3` | Wartezeit nach Türschluss in Minuten, bevor die Zählung startet. |

#### Manuelle Bewertung

| Feld | Key | Typ | Standard | Beschreibung |
|---|---|---|---|---|
| Ist-Zahl speichern & bewerten | `saveActualBtn` | sendTo | Button (`saveActualCount`) | Speichert die Ist-Zahl samt aktuellem Snapshot und gleicht sie mit der Modell-Vorhersage ab. |
| Letzte Bewertung verwerfen | `discardLastRatingBtn` | sendTo | Button (`discardLastRating`) | Entfernt die zuletzt gespeicherte manuelle Bewertung (z. B. bei Fehleingabe). |

#### Status (nur lesend)

| Feld | Key | Typ | Standard | Beschreibung |
|---|---|---|---|---|
| Prüfstatus | `infoStatusState` | state | Anzeige (`info.status`) | Aktueller Prüfstatus des Adapters (z. B. idle, waiting, done, failed). |
| Alle Hühner im Stall | `infoAllInsideState` | state | Anzeige (`info.allInside`) | Zeigt an, ob die Sollzahl erreicht wurde und alle Hühner als im Stall gelten. |
| Letzte Prüfung | `infoLastCheckState` | state | Anzeige (`info.lastCheck`) | Zeitstempel der letzten abgeschlossenen Prüfung. |
| Letzter Fehler | `infoLastErrorState` | state | Anzeige (`info.lastError`) | Letzte Fehlermeldung (z. B. Kamera nicht erreichbar oder Modellfehler). |
| Trefferquote vs. manuell % | `infoActualAccuracyRateState` | state | Anzeige (`info.actualAccuracyRate`) | Trefferquote der letzten manuellen Bewertungen in Prozent. |
| Manuelle Bewertungen gespeichert | `infoManualEvaluationsState` | state | Anzeige (`info.manualEvaluations`) | Anzahl gespeicherter manueller Bewertungen. |

### KI & Modell (`tabModel`)

> Sichtbarkeit: `!data.cameraEnabled`

#### Zählmethode

| Feld | Key | Typ | Standard | Beschreibung |
|---|---|---|---|---|
| Zählmethode | `countingBackend` | select | `local` | Wählt die Zählmethode: local = ONNX-Modell auf dem Adapter-Host (offline), blablador = multimodale Cloud-API. |

> Lokal: ONNX-Modell (model.onnx) im Adapter, keine Cloud. Blablador: Snapshot wird an die Blablador-API (multimodales Modell) geschickt und dort gezählt – praktisch als Alternative oder Übergangslösung, solange das lokale Modell noch trainiert wird. Trainingsbilder werden in beiden Modi gesammelt.

#### Lokales Modell

| Feld | Key | Typ | Standard | Beschreibung |
|---|---|---|---|---|
| Pfad zur model.onnx (leer = Instanz-Datenverzeichnis) | `modelPath` | text | leer | Eigener Pfad zu model.onnx; leer = model.onnx im Instanz-Datenverzeichnis. |
| Zählmodell beim Start automatisch herunterladen, falls es fehlt | `autoDownloadModel` | checkbox | `true` | Lädt model.onnx beim Start automatisch von der Download-URL, falls die Datei fehlt. |
| Download-URL für model.onnx (GitHub-Release-Asset) | `modelUrl` | text | `https://github.com/hoak2/ioBroker.huehnerkamera/releases/latest/download/model.onnx` | URL für den automatischen Download des ONNX-Modells (z. B. GitHub-Release-Asset). |
| Modell-Eingabegröße (px) | `modelInputSize` | number | `640` | Quadratische Eingabegröße des ONNX-Modells in Pixeln; muss zur trainierten Modellauflösung passen. |
| Confidence-Schwelle | `confThreshold` | number | `0.25` | Mindest-Confidence (0–1), ab der eine Erkennung als Huhn zählt. |
| NMS-IoU-Schwelle | `iouThreshold` | number | `0.3` | IoU-Schwelle für Non-Maximum-Suppression zur Entfernung doppelter Boxen (0–1). |

#### Modellstatus (nur lesend)

| Feld | Key | Typ | Standard | Beschreibung |
|---|---|---|---|---|
| Lokales Modell geladen | `infoModelLoadedState` | state | Anzeige (`info.modelLoaded`) | Gibt an, ob das lokale ONNX-Modell erfolgreich geladen wurde. |
| Modellversion | `infoModelVersionState` | state | Anzeige (`info.modelVersion`) | Version/Bezeichnung des aktuell geladenen Modells. |
| Erkennungsrate (Sollzahl-Treffer) % | `infoRecognitionRateState` | state | Anzeige (`info.recognitionRate`) | Anteil der Prüfungen, bei denen die Sollzahl korrekt erkannt wurde (%). |
| Übereinstimmung mit Blablador-Referenz % | `infoVlmAgreementState` | state | Anzeige (`info.vlmAgreementRate`) | Übereinstimmung der lokalen Zählung mit der Blablador-Referenz (%). |
| Prüfungen der Modellversion | `infoEvaluationCountState` | state | Anzeige (`info.evaluationCount`) | Anzahl ausgewerteter Prüfungen für die aktuelle Modellversion. |

#### Blablador VLM-API

> API-Key von https://token.blablador.fz-juelich.de. Empfohlen für den Adapter: alias-qwen4-35b (Qwen4 35B – schnell, multimodal, Bilder; eigenes Limit-Bucket default 20/min → 16/min sicher + 3 s Mindestabstand, getrennt von alias-code/alias-fast). Fallback: alias-code (40/min). Pro Türschluss fällt nur 1 Anfrage an; bei HTTP 429 wird Retry-After abgewartet.

| Feld | Key | Typ | Standard | Beschreibung |
|---|---|---|---|---|
| Blablador API-Key | `blabladorApiKey` | password | leer (verschlüsselt) | API-Key für Blablador (https://token.blablador.fz-juelich.de), verschlüsselt gespeichert. |
| Blablador-Modell (Alias, multimodal) | `blabladorModel` | text | `alias-qwen4-35b` | Multimodaler Modell-Alias für Blablador; empfohlen alias-qwen4-35b (Fallback alias-code). |
| Blablador Base-URL | `blabladorBaseUrl` | text | `https://api.blablador.fz-juelich.de` | Basis-URL der Blablador-API, standardmäßig https://api.blablador.fz-juelich.de. |
| Blablador Timeout (Sekunden) | `blabladorTimeoutSec` | number | `120` | Zeitlimit in Sekunden für eine Blablador-Anfrage. |
| Blablador max_tokens | `blabladorMaxTokens` | number | `3000` | Maximale Anzahl Antwort-Token für die Blablador-Anfrage. |
| Blablador max. Anfragen pro Minute (Sicherheitsgrenze) | `blabladorMaxRequestsPerMin` | number | `16` | Selbst gesetzte Obergrenze für Blablador-Anfragen pro Minute (schont das Rate-Limit). |
| Blablador Mindestabstand zwischen Anfragen (Sekunden) | `blabladorMinSpacingSec` | number | `3` | Mindestabstand in Sekunden zwischen zwei Blablador-Anfragen. |

#### Training (Entwicklungs-Feature)

> Entwicklungs-Feature für Systeme mit mindestens 3 GB RAM: Der Adapter sammelt Snapshots unter info.datasetDir (dataset/images). Mit tools/autolabel.py vorlabeln, Labels prüfen/korrigieren und unter dataset/labels ablegen. Dann Trainingsumgebung einrichten (installiert ein isoliertes venv mit CPU-PyTorch + Ultralytics) und „Lokales Modell jetzt nachtrainieren“ klicken (oder State control.trainModel auf true setzen). Ist trainScript leer, wird das mitgelieferte tools/train.py verwendet. Das trainierte ONNX-Modell wird automatisch geladen.

| Feld | Key | Typ | Standard | Beschreibung |
|---|---|---|---|---|
| Entwicklungs-Feature: lokales Modell-Training aktivieren (benötigt viel RAM) | `devTrainingEnabled` | checkbox | `false` | Schaltet das Trainings-Feature frei. Nur auf Hosts mit mindestens 3 GB RAM aktivieren; Training läuft als separater Python-Prozess. |
| Trainingsumgebung einrichten (venv + Abhängigkeiten) | `installTrainingDepsBtn` | sendTo | Button (`installTrainingDeps`) | Installiert/aktualisiert die isolierte Trainingsumgebung (venv mit CPU-PyTorch, Ultralytics, ONNX) im Instanzverzeichnis. |
| Trainingsumgebung wird eingerichtet | `infoTrainingSetupActiveState` | state | Anzeige (`info.trainingSetupActive`) | Zeigt an, ob gerade die Trainingsumgebung eingerichtet wird. |
| Pfad zum Trainingsskript (leer = mitgeliefertes tools/train.py) | `trainScript` | text | leer | Pfad zum Trainingsskript; leer = mitgeliefertes tools/train.py. |
| Python-Interpreter für Training (python3 = automatisch training_venv im Instanzverzeichnis) | `trainPython` | text | `python3` | Python-Interpreter für das Training; bei python3 wird automatisch training_venv im Instanzverzeichnis genutzt, falls vorhanden. |
| Trainings-Epochen | `trainEpochs` | number | `80` | Anzahl der Trainings-Epochen für das Feintuning. |
| Trainings-Bildgröße (px) | `trainImgsz` | number | `640` | Trainings-Bildgröße in Pixeln (RAM-Verbrauch steigt mit der Größe). |
| Snapshots als Trainingsbilder sammeln | `collectSnapshots` | checkbox | `true` | Speichert Snapshots als Trainingsbilder unter dataset/images (mit Tage-/Größenlimit). |
| Neue Trainingsbilder automatisch per Blablador labeln | `autoLabelSnapshots` | checkbox | `false` | Lässt neue Trainingsbilder automatisch per Blablador-VLM vorlabeln und legt YOLO-Labels ab. |
| Lokales Modell automatisch nachtrainieren | `autoTrainEnabled` | checkbox | `false` | Startet automatisch ein Nachttraining, sobald genügend neue gelabelte Bilder vorliegen (nur mit Entwicklungs-Feature). |
| Auto-Training: alle N neuen gelabelten Bilder | `autoTrainEveryN` | number | `20` | Anzahl neuer gelabelter Bilder, die ein automatisches Training auslösen. |
| Trainingsbilder aufbewahren (Tage, 0 = unbegrenzt) | `datasetKeepDays` | number | `90` | Maximales Alter der Trainingsbilder in Tagen; 0 = unbegrenzt. |
| Max. Größe Trainingsbilder (MB, 0 = unbegrenzt) | `datasetMaxMB` | number | `200` | Maximale Gesamtgröße der Trainingsbilder in MB; älteste Bilder werden zuerst entfernt; 0 = unbegrenzt. |
| Training läuft | `infoTrainingActiveState` | state | Anzeige (`info.trainingActive`) | Zeigt an, ob gerade ein Training läuft. |
| Gelabelte Trainingsbilder | `infoLabeledCountState` | state | Anzeige (`info.labeledCount`) | Anzahl der gelabelten Trainingsbilder im Label-Verzeichnis. |
| Trainingsbilder-Größe (MB) | `infoDatasetSizeMBState` | state | Anzeige (`info.datasetSizeMB`) | Aktuelle Größe der Trainingsbilder in MB. |
| Lokales Modell jetzt nachtrainieren | `trainModelBtn` | sendTo | Button (`trainModel`) | Startet das Training mit den vorhandenen gelabelten Bildern; das neue ONNX-Modell wird bei Erfolg automatisch geladen (Backup .bak bei Fehler). |

### Tür (Autodoor) (`tabDoor`)

> Sichtbarkeit: `!data.omletEnabled || !data.omletAutodoorEnabled`

#### Autodoor-Status (nur lesend)

| Feld | Key | Typ | Standard | Beschreibung |
|---|---|---|---|---|
| Türstatus | `omlet_doorstate` | state | Anzeige (`omlet.doorstate`) | Aktueller Türstatus der Omlet-Autodoor (z. B. open/closed). |
| Türfehler | `omlet_doorfault` | state | Anzeige (`omlet.doorfault`) | Gemeldeter Türfehler der Autodoor (z. B. blockiert). |
| Aktueller Lichtwert | `omlet_currentlightlevel` | state | Anzeige (`omlet.currentlightlevel`) | Aktueller Lichtwert des Türsensors (für Lichtregeln). |
| Batterie | `omlet_battery` | state | Anzeige (`omlet.battery`) | Batteriestand/Spannung der Autodoor. |
| WLAN verbunden | `omlet_connected` | state | Anzeige (`omlet.connected`) | Ob die Autodoor mit dem WLAN verbunden ist. |
| WLAN SSID | `omlet_ssid` | state | Anzeige (`omlet.ssid`) | Name des WLANs, mit dem die Autodoor verbunden ist. |
| WLAN Signal % | `omlet_wifi` | state | Anzeige (`omlet.wifi`) | WLAN-Signalstärke in Prozent. |
| Firmware | `omlet_firmware` | state | Anzeige (`omlet.firmware`) | Firmware-Version der Autodoor. |
| Betriebszeit | `omlet_uptime` | state | Anzeige (`omlet.uptime`) | Betriebszeit der Autodoor seit dem letzten Neustart. |
| Zuletzt verbunden | `omlet_lastconnected` | state | Anzeige (`omlet.lastconnected`) | Zeitpunkt der letzten Verbindung zur Omlet-Cloud. |
| Letzte Öffnung | `omlet_lastopentime` | state | Anzeige (`omlet.lastopentime`) | Letzte gemeldete Öffnungszeit. |
| Letzte Schließung | `omlet_lastclosetime` | state | Anzeige (`omlet.lastclosetime`) | Letzte gemeldete Schließzeit. |
| Stromversorgung | `omlet_powersource` | state | Anzeige (`omlet.powersource`) | Art der Stromversorgung (z. B. Batterie/Netzteil). |
| Geräte-ID | `omlet_deviceid` | state | Anzeige (`omlet.deviceid`) | Eindeutige Geräte-ID der Autodoor. |

#### Autodoor-Steuerung

> Direkte Gerätesteuerung über die Omlet-API – jederzeit verfügbar, unabhängig von den Automatisierungen. Änderungen werden sofort an das Gerät gesendet.

| Feld | Key | Typ | Standard | Beschreibung |
|---|---|---|---|---|
| Tür geöffnet | `omlet_door` | state | Anzeige (`omlet.door`) | Manueller Schalter: Tür öffnen (true) oder schließen (false), sofortige Ausführung über die Omlet-API. |
| Licht an | `omlet_light` | state | Anzeige (`omlet.light`) | Manueller Schalter: Licht der Autodoor ein-/ausschalten. |
| Tür stoppen | `omlet_doorstop` | state | Anzeige (`omlet.doorstop`) | Stoppt eine laufende Türbewegung sofort. |
| Gerät aktualisieren | `omlet_refresh` | state | Anzeige (`omlet.refresh`) | Fragt den aktuellen Gerätestatus bei Omlet sofort ab. |

#### Autodoor-Konfiguration

| Feld | Key | Typ | Standard | Beschreibung |
|---|---|---|---|---|
| Öffnungszeit (HH:MM) | `omlet_doortimeopen` | state | Anzeige (`omlet.doortimeopen`) | Geplante Öffnungszeit der Autodoor im Format HH:MM. |
| Schließzeit (HH:MM) | `omlet_doortimeclose` | state | Anzeige (`omlet.doortimeclose`) | Geplante Schließzeit der Autodoor im Format HH:MM. |
| Öffnungsmodus | `omlet_doormodeopen` | state | Anzeige (`omlet.doormodeopen`) | Öffnungsmodus der Autodoor (z. B. Zeitplan oder Lichtsensor). |
| Schließmodus | `omlet_doormodeclose` | state | Anzeige (`omlet.doormodeclose`) | Schließmodus der Autodoor (z. B. Zeitplan oder Lichtsensor). |
| Öffnen Lichtwert | `omlet_LightLevelopen` | state | Anzeige (`omlet.LightLevelopen`) | Licht-Schwellwert, ab dem die Autodoor öffnet (Lichtsensor-Modus). |
| Schließen Lichtwert | `omlet_LightLevelclose` | state | Anzeige (`omlet.LightLevelclose`) | Licht-Schwellwert, ab dem die Autodoor schließt (Lichtsensor-Modus). |
| Öffnungsverzögerung | `omlet_Delayopen` | state | Anzeige (`omlet.Delayopen`) | Verzögerung in Sekunden nach Öffnungsbedingung, bevor die Tür öffnet. |
| Schließverzögerung | `omlet_Delayclose` | state | Anzeige (`omlet.Delayclose`) | Verzögerung in Sekunden nach Schließbedingung, bevor die Tür schließt. |

### Automatisierung (`tabAutomation`)

> Sichtbarkeit: `!data.omletEnabled || !data.omletAutodoorEnabled`

#### Automatik-Modus

| Feld | Key | Typ | Standard | Beschreibung |
|---|---|---|---|---|
| Automatik-Modus | `automationMode` | select | wird beim Start aus alter Konfiguration abgeleitet | Legt fest, wer die Tür automatisch steuert. Adapter-Automatik: eigene Licht-/Zeitregeln, Omlet-Tür-Automatik wird auf manuell gestellt. Omlet-Automatik + Sicherung: Omlet bleibt Herr der Tür, der Adapter prüft vor/nach dem Schließen und kann Retry ausführen. Nur manuell: keine automatische Tür-/Lichtsteuerung. |

#### Status & nächste Aktion

#### Aktueller Status

| Feld | Key | Typ | Standard | Beschreibung |
|---|---|---|---|---|
| Aktiver Modus | `infoAutomationModeState` | state | Anzeige (`info.automationMode`) | Zeigt den aktuell wirksamen Automatikmodus. |
| Verzögerungsstatus | `infoPrecloseStatusTextState` | state | Anzeige (`info.precloseStatusText`) | Verständlicher Status der Schließverzögerung (z. B. bereit, prüft Hühner, Tür wird offen gehalten). |
| Nächste Aktion | `infoAutomationNextActionState` | state | Anzeige (`info.nextAction`) | Zeigt, welche Aktion als Nächstes geplant ist bzw. gerade läuft. |

#### Lichtwert

| Feld | Key | Typ | Standard | Beschreibung |
|---|---|---|---|---|
| Lichtwert | `infoLightLevelSummaryState` | state | Anzeige (`info.lightLevelSummary`) | Aktueller Lichtwert in Prozent, Rohwert und Quelle in einer Zeile. |

#### Letzte Öffnungs-/Schließzeiten

| Feld | Key | Typ | Standard | Beschreibung |
|---|---|---|---|---|
| Zuletzt geöffnet | `infoLastDoorOpenState` | state | Anzeige (`info.lastDoorOpen`) | Zuletzt bekannte Öffnungszeit der Tür (aus Omlet bzw. Ereignisverlauf). |
| Zuletzt geschlossen | `infoLastDoorCloseState` | state | Anzeige (`info.lastDoorClose`) | Zuletzt bekannte Schließzeit der Tür (aus Omlet bzw. Ereignisverlauf). |
| Letzte Ereignisse (max. 8) | `infoDoorHistoryState` | state | Anzeige (`info.doorHistory`) | Die letzten bis zu 8 erkannten Öffnungs- und Schließereignisse mit Datum, Uhrzeit und Auslöser (Adapter, Regel, Verzögerung, Retry, Manuell, Omlet). |

#### Retry

| Feld | Key | Typ | Standard | Beschreibung |
|---|---|---|---|---|
| Retry, wenn nicht alle Hühner drin sind | `retryEnabled` | checkbox | `false` | Wenn nach Türschluss zu wenige Hühner erkannt werden: Licht an, Tür öffnen, warten, schließen und erneut prüfen. |
| Max. Versuche | `maxRetries` | number | `2` | Maximale Anzahl Retry-Versuche pro Türschluss. |
| Wartezeit vor Retry (Minuten) | `retryDelayMin` | number | `10` | Wartezeit in Minuten vor dem ersten Retry. |
| Licht/Tür offen Dauer (Minuten) | `lightDurationMin` | number | `5` | Dauer in Minuten, die Licht/Tür während eines Retrys eingeschaltet bzw. offen bleiben. |
| Wartezeit nach Schließen bis zur Zählung (Minuten) | `settleDelayMin` | number | `2` | Wartezeit in Minuten nach dem Schließen, bevor erneut gezählt wird. |
| Retry-Zeitfenster von (HH:MM) | `retryWindowFrom` | text | `19:00` | Früheste Uhrzeit (HH:MM), ab der Retries erlaubt sind. |
| Retry-Zeitfenster bis (HH:MM) | `retryWindowTo` | text | `23:00` | Späteste Uhrzeit (HH:MM), bis zu der Retries erlaubt sind. |

#### Türregeln (Licht & Zeiten)

> Eigene Türregeln, die die Lichtautomatik der Tür übersteuern (im Modus „Adapter-Automatik“ wird die Omlet-Tür-Automatik auf manuell gestellt). Abends: schließen wenn Licht ≤ yy %, nicht vor xx Uhr, spätestens zz Uhr, Licht N Minuten vorher an. Morgens: öffnen wenn Licht ≥ xx %, frühestens uu Uhr, spätestens oo Uhr. Die Lichtwert-Quelle wird im Tab „Allgemein → Lichtstärke-Quelle“ gewählt. Fehlen beim Schließen Hühner, greift die Hold-Logik aus dem Abschnitt „Türschließung verzögern“. Nachtruhe: zwischen abendlichem „spätestens“ und morgendlichem „frühestens“ wird die Tür nie automatisch geöffnet. Manueller Override: State control.doorAutoMode (auto / force_open / force_close / hold_open).

#### Abends schließen

> Ablauf: Sobald das Licht ≤ Schwelle ist (und „nicht vor“ erreicht wurde), schaltet der Adapter das Licht ein, wartet die eingestellten Minuten und prüft dann die Hühner. Fehlen welche, bleibt die Tür offen und wird weiter gezählt; sonst wird geschlossen. Spätestens zur „spätestens“-Uhrzeit wird auf jeden Fall geschlossen.

| Feld | Key | Typ | Standard | Beschreibung |
|---|---|---|---|---|
| Abends schließen aktiv | `eveningCloseEnabled` | checkbox | `true` | Abendliche Schließregel aktiv: schließt die Tür, wenn der Lichtwert unter die Schwelle fällt. |
| Abends: schließen ab Licht ≤ % | `eveningCloseLightPct` | number | `30` | Lichtwert in Prozent, ab dem die Abend-Schließung ausgelöst wird (≤). |
| Abends: nicht vor (HH:MM) | `eveningNotBefore` | text | `16:30` | Früheste Uhrzeit (HH:MM) für die Abend-Schließung. |
| Abends: spätestens (HH:MM) | `eveningLatest` | text | `18:00` | Späteste Uhrzeit (HH:MM), zu der die Tür abends geschlossen wird. |
| Abends: Licht einschalten X Minuten vorher | `eveningLightBeforeMin` | number | `5` | Minuten vor dem abendlichen Schließen, in denen das Licht eingeschaltet wird. |

#### Morgens öffnen

> Ablauf: Nur zwischen „frühestens“ und „spätestens“ öffnet der Adapter die Tür, sobald das Licht ≥ Schwelle ist. Spätestens zur „spätestens“-Uhrzeit wird sie innerhalb dieses Fensters geöffnet; außerhalb des Fensters bleibt die Tür zu.

| Feld | Key | Typ | Standard | Beschreibung |
|---|---|---|---|---|
| Morgens öffnen aktiv | `morningOpenEnabled` | checkbox | `true` | Morgendliche Öffnungsregel aktiv: öffnet die Tür, wenn der Lichtwert die Schwelle erreicht. |
| Morgens: öffnen ab Licht ≥ % | `morningOpenLightPct` | number | `30` | Lichtwert in Prozent, ab dem die Morgen-Öffnung ausgelöst wird (≥). |
| Morgens: frühestens (HH:MM) | `morningEarliest` | text | `07:00` | Früheste Uhrzeit (HH:MM) für die Morgen-Öffnung. |
| Morgens: spätestens (HH:MM) | `morningLatest` | text | `09:00` | Späteste Uhrzeit (HH:MM) innerhalb des Morgenfensters, zu der die Tür geöffnet wird. |

#### Türschließung verzögern

| Feld | Key | Typ | Standard | Beschreibung |
|---|---|---|---|---|
| Türschließung verzögern, wenn nicht alle Hühner im Stall sind (auch nach automatischem Türschluss) | `precloseHoldEnabled` | checkbox | `false` | Verzögert das Schließen, wenn vor der geplanten Schließzeit (oder nach automatischem Schluss) noch Hühner fehlen. Wird die Tür von Hand geschlossen, bleibt sie geschlossen. |

> Prüft vor der geplanten Schließzeit (nur Modus „Omlet-Automatik + Sicherung“: State precloseCloseTimeStateId oder feste precloseTime) sowie bei jedem Türschluss, ob alle Hühner im Stall sind. Fehlen welche, schaltet der Adapter das Licht ein und hält die Tür bis zur konfigurierten Höchstdauer offen – wird zwischendurch die Sollzahl erreicht, schließt er sofort. Schließt jemand die Tür von Hand, bleibt sie geschlossen und die Automatik pausiert für diesen Tag. In der Nachtruhe (abends ab „spätestens“ bis morgens „frühestens“) öffnet die Automatik die Tür grundsätzlich nicht – nur manuelle Eingriffe öffnen dann. Schließzeit aus State (z. B. Omlet doortimeclose) oder als feste Uhrzeit (überschreibt den State).

| Feld | Key | Typ | Standard | Beschreibung |
|---|---|---|---|---|
| Licht während der Verzögerung einschalten | `precloseLightOn` | checkbox | `true` | Schaltet während der Schließverzögerung das Licht ein. |
| State mit geplanter Schließzeit (z. B. ...doortimeclose) | `precloseCloseTimeStateId` | objectId | `huehnerkamera.0.omlet.doortimeclose` | State mit der geplanten Schließzeit (z. B. Omlet doortimeclose). |
| Feste Schließzeit (HH:MM, leer = State verwenden) | `precloseTime` | text | leer | Feste Schließzeit (HH:MM); überschreibt den State, leer = State verwenden. |
| Prüfung beginnt X Minuten vor Schließzeit | `precloseLeadMin` | number | `5` | Minuten vor der Schließzeit, in denen die Prüfung beginnt. |
| Max. Verzögerung (Minuten) | `precloseHoldMin` | number | `20` | Maximale Dauer in Minuten, um die das Schließen hinausgezögert wird. |
| Erneut zählen alle X Minuten | `precloseCheckIntervalMin` | number | `1` | Intervall in Minuten, in dem während der Verzögerung erneut gezählt wird. |

### Feeder (`tabFeeder`)

> Sichtbarkeit: `!data.omletEnabled || !data.omletFeederEnabled`

#### Feeder-Status (nur lesend)

| Feld | Key | Typ | Standard | Beschreibung |
|---|---|---|---|---|
| Feeder Status | `omletFeeder_feederstate` | state | Anzeige (`omletFeeder.feederstate`) | Aktueller Zustand des Omlet-Feeders. |
| Futter Status | `omletFeeder_feedstatus` | state | Anzeige (`omletFeeder.feedstatus`) | Rückmeldung zum Fütterungsstatus. |
| Füllstand % | `omletFeeder_feedlevel` | state | Anzeige (`omletFeeder.feedlevel`) | Füllstand des Futterbehälters in Prozent. |
| Verbleibende Tage | `omletFeeder_remainingdays` | state | Anzeige (`omletFeeder.remainingdays`) | Geschätzte verbleibende Tage bis zum nächsten Nachfüllen. |
| Nachfüllen erforderlich | `omletFeeder_needsrefill` | state | Anzeige (`omletFeeder.needsrefill`) | Zeigt an, ob der Feeder nachgefüllt werden muss. |
| Letzte Öffnung | `omletFeeder_lastopentime` | state | Anzeige (`omletFeeder.lastopentime`) | Letzte Öffnung des Feeders. |
| Letzte Schließung | `omletFeeder_lastclosetime` | state | Anzeige (`omletFeeder.lastclosetime`) | Letzte Schließung des Feeders. |

#### Feeder-Konfiguration

| Feld | Key | Typ | Standard | Beschreibung |
|---|---|---|---|---|
| Betriebsmodus | `omletFeeder_mode` | state | Anzeige (`omletFeeder.mode`) | Betriebsmodus des Feeders (z. B. Zeitplan/Lichtsensor). |
| Öffnen Zeit 1 | `omletFeeder_opentime1` | state | Anzeige (`omletFeeder.opentime1`) | Öffnungszeit des Fütterungsfensters 1 (HH:MM). |
| Schließen Zeit 1 | `omletFeeder_closetime1` | state | Anzeige (`omletFeeder.closetime1`) | Schließzeit des Fütterungsfensters 1 (HH:MM). |
| Öffnen Zeit 2 | `omletFeeder_opentime2` | state | Anzeige (`omletFeeder.opentime2`) | Öffnungszeit des Fütterungsfensters 2 (HH:MM). |
| Schließen Zeit 2 | `omletFeeder_closetime2` | state | Anzeige (`omletFeeder.closetime2`) | Schließzeit des Fütterungsfensters 2 (HH:MM). |
| Öffnen Zeit 3 | `omletFeeder_opentime3` | state | Anzeige (`omletFeeder.opentime3`) | Öffnungszeit des Fütterungsfensters 3 (HH:MM). |
| Schließen Zeit 3 | `omletFeeder_closetime3` | state | Anzeige (`omletFeeder.closetime3`) | Schließzeit des Fütterungsfensters 3 (HH:MM). |
| Öffnen Zeit 4 | `omletFeeder_opentime4` | state | Anzeige (`omletFeeder.opentime4`) | Öffnungszeit des Fütterungsfensters 4 (HH:MM). |
| Schließen Zeit 4 | `omletFeeder_closetime4` | state | Anzeige (`omletFeeder.closetime4`) | Schließzeit des Fütterungsfensters 4 (HH:MM). |
| Öffnen Lichtwert | `omletFeeder_openlightlevel` | state | Anzeige (`omletFeeder.openlightlevel`) | Lichtwert, ab dem der Feeder öffnet (Lichtsensor-Modus). |
| Schließen Lichtwert | `omletFeeder_closelightlevel` | state | Anzeige (`omletFeeder.closelightlevel`) | Lichtwert, ab dem der Feeder schließt (Lichtsensor-Modus). |

### Benachrichtigungen (`tabTelegram`)

> Sichtbarkeit: `!data.notificationsEnabled`

> Solange Benachrichtigungen deaktiviert sind, werden keine Telegram-Nachrichten gesendet. Bei aktivierten Benachrichtigungen werden Abweichungen und Fehler mit Snapshot-Bild gemeldet.

| Feld | Key | Typ | Standard | Beschreibung |
|---|---|---|---|---|
| Auch bei Erfolg Nachricht senden | `notifyOnSuccess` | checkbox | `false` | Sendet auch dann eine Telegram-Nachricht, wenn alle Hühner im Stall sind. |
| Telegram-Instanz | `telegramInstance` | text | `telegram.0` | Name der ioBroker-Telegram-Instanz, z. B. telegram.0. |
| Telegram-Empfänger (user) | `telegramUser` | text | `Chr` | Telegram-Empfänger (Benutzername oder Chat-ID), wie in der Telegram-Instanz angelegt. |

## Lizenz

MIT
