# ioBroker.huehnerkamera

ioBroker-Adapter zur Überwachung einer Kamera im Hühnerstall (Annke/Hikvision-OEM mit ISAPI).

## Funktionen

- **Tür-Trigger:** beobachtet einen fremden Türstatus-Datenpunkt (z. B. `0_userdata.0.omlet.Lotta_s_autodoor.doorstate`). Sobald die Tür von `open` auf `closed` wechselt, startet die Prüfung.
- **Snapshot:** holt per ISAPI (`/ISAPI/Streaming/channels/<channel>/picture`, HTTP-Digest) ein Bild von der Kamera und speichert es im Instanz-Datenverzeichnis (`snapshot.jpg`).
- **Lokale Zählung:** zählt Hühner mit einem lokalen YOLO-ONNX-Modell (`onnxruntime-node`, kein Cloud-Zwang).
- **Manuelle Steuerung jederzeit:** Die Gerätesteuerung im Tab „Tür (Autodoor)“ (Tür auf/zu, Licht, Stopp, Aktualisieren, Geräte-Konfiguration) ist immer verfügbar, sofern Omlet aktiviert und die API erreichbar ist. Zusätzlich: States `control.door` (true = auf) und `control.light` (true = an).
- **Türschließung verzögern (optional, separat schaltbar über `precloseHoldEnabled`):** X Minuten vor der geplanten Schließzeit (State `precloseCloseTimeStateId` oder feste `precloseTime`) wird gezählt. Fehlen Hühner, schaltet der Adapter das Licht ein und hält die Tür offen (bis Sollzahl erreicht oder `precloseHoldMin` abgelaufen). Wird sie von Omlet zwischenzeitlich geschlossen, öffnet der Adapter während des Holds erneut. Danach schließt er die Tür und schaltet das Licht aus.
- **Retry (optional, separat schaltbar über `retryEnabled`):** sind nicht alle Hühner drin, kann der Adapter nach Wartezeit Licht einschalten, die Tür öffnen, nach Lichtdauer schließen und erneut prüfen (begrenzte Versuche + Zeitfenster).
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
- **Blablador (API):** Snapshot wird an die multimodale Blablador-API geschickt und dort gezählt (Tab „Blablador (API)“). Empfohlenes, eigenes Modell: `alias-qwen4-35b` (Qwen4 35B, multimodal, eigenes 20/min-Bucket; Adapter begrenzt auf 16/min und 3 s Mindestabstand). Fallback: `alias-code` (40/min). Praktisch als Alternative oder Übergangslösung, während das lokale Modell noch trainiert wird. Trainingsbilder werden in beiden Modi gesammelt.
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

## Konfiguration

Alles über die Admin-Seite des Adapters (Tabs Allgemein, Kamera, KI & Modell, Tür (Autodoor), Automatisierung, Feeder, Benachrichtigungen).
Kamera-Passwort wird über `encryptedNative`/`protectedNative` geschützt.

## Lizenz

MIT
