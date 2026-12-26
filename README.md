# ioBroker.huehnerkamera

ioBroker-Adapter zur Überwachung einer Kamera im Hühnerstall (Annke/Hikvision-OEM mit ISAPI).

## Funktionen

- **Tür-Trigger:** beobachtet einen fremden Türstatus-Datenpunkt (z. B. `0_userdata.0.omlet.Lotta_s_autodoor.doorstate`). Sobald die Tür von `open` auf `closed` wechselt, startet die Prüfung.
- **Snapshot:** holt per ISAPI (`/ISAPI/Streaming/channels/<channel>/picture`, HTTP-Digest) ein Bild von der Kamera und speichert es im Instanz-Datenverzeichnis (`snapshot.jpg`).
- **Lokale Zählung:** zählt Hühner mit einem lokalen YOLO-ONNX-Modell (`onnxruntime-node`, kein Cloud-Zwang).
- **Telegram:** schickt bei Abweichung oder Fehler das Snapshot-Bild mit Caption über den Telegram-Adapter (`sendTo`).
- **Retry:** sind nicht alle Hühner drin, kann der Adapter nach einer Wartezeit Licht einschalten, die Tür öffnen, nach der Lichtdauer schließen und erneut prüfen (begrenzte Versuche + Zeitfenster).
- **Manuelle Prüfung:** State `huehnerkamera.0.control.checkNow` auf `true` setzen (ack=false) startet eine Prüfung ohne Vorlaufzeit.

## States

| State | Typ | Beschreibung |
|---|---|---|
| `info.connection` | boolean | Kamera erreichbar |
| `info.status` | string | `idle` / `waiting` / `waiting_retry` / `reopening` / `verifying` / `done` / `failed` |
| `info.count` | number | zuletzt gezählte Hühner |
| `info.allInside` | boolean | Zählung == Sollzahl |
| `info.modelLoaded` | boolean | ONNX-Modell geladen |
| `info.lastCheck` | string | Zeitpunkt der letzten Zählung (ISO) |
| `info.lastSnapshot` | string | Pfad zum letzten Snapshot |
| `info.lastError` | string | letzter Fehler |
| `control.checkNow` | boolean | Button für manuelle Prüfung |

## Zählmodell

Der Adapter erwartet ein YOLO-Detektionsmodell im ONNX-Format (YOLOv8/YOLO11-Standardexport, Ausgabe `[1, 4+nc, N]`, Eingabe `1x3xSxS`, z. B. 640x640).
Pfad: konfigurierbar über `modelPath`, Standard `<Instanz-Datenverzeichnis>/model.onnx`
(z. B. `/opt/iobroker/iobroker-data/huehnerkamera.0/model.onnx`).

Modell fehlt → Adapter holt trotzdem Snapshots, sendet sie im Fehlerfall per Telegram, deaktiviert aber die Zählung (`info.modelLoaded = false`).

## Installation von GitHub

Im ioBroker-Admin unter Adapter → Expertenmodus → Installieren aus eigener Quelle → GitHub:
`https://github.com/hoak2/ioBroker.huehnerkamera`

Oder auf der Konsole:

```bash
iobroker url https://github.com/hoak2/ioBroker.huehnerkamera
```

## Konfiguration

Siehe Admin-Seite des Adapters. Wichtig: Kamera-Benutzer/Passwort, Tür-Datenpunkte, Sollzahl, Telegram-Instanz/Benutzer.
Das Passwort wird über `encryptedNative`/`protectedNative` geschützt.

## Lizenz

MIT
