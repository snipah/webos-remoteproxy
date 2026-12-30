# RemoteProxy

[![Sponsor](https://img.shields.io/badge/Sponsor-GitHub-ea4aaa?logo=githubsponsors)](https://github.com/sponsors/chochb)
[![Buy Me a Coffee](https://img.shields.io/badge/Buy%20Me%20a%20Coffee-support-ffdd00?logo=buymeacoffee&logoColor=black)](https://buymeacoffee.com/chochb)

**Deine Apple Siri Remotes direkt am LG-Fernseher. Ohne zusätzliche Hardware.**

[English](README.md) · [Download](https://github.com/chochb/webos-remoteproxy/releases/latest) · [Einrichten](#einrichten) · [Warnung](#warnung)

![Mehrere Siri Remotes sind per Bluetooth mit dem LG-Fernseher verbunden und steuern den TV, einen Apple TV und HDMI-CEC-Geräte. Siri-Taste halten, um mit Siri und/oder Home Assistant Voice zu sprechen.](docs/images/de/overview.webp)

- **Mehrere Remotes:** Siri Remotes jeder Generation koppeln, jede mit eigenem Namen, Akkustand und eigenen Einstellungen.
- **Eine Remote für alles:** LG-TV, Apple TV und HDMI-CEC-Geräte wie Receiver, Konsole oder Player steuern. Die Tasten richten sich nach dem, was gerade im Bild ist.
- **Siri und/oder Home Assistant Voice:** Siri-Taste halten und sprechen. Wer zuhört, legst du je Eingang und Geste fest.

RemoteProxy läuft auf gerooteten LG-TVs mit webOS. Die Remotes verbinden sich per Bluetooth mit dem Fernseher. Ein Daemon auf dem TV gibt die Tasten weiter: an den LG selbst, über das Netz an den Apple TV oder über HDMI-CEC an andere Geräte.

![Diashow: Shortcuts-Rad, Favoriten, Mitteilungen, Sprache, Video-Klingel, Einstellungen, Koppeln](docs/images/gallery-de.webp)

**Jede Generation der Siri Remote läuft an beiden getesteten Fernsehern, von webOS 5 bis webOS 10. Siehe [Geräte](#geräte).**

## Was es kann

<table>
<tr>
<td width="50%" valign="top"><img src="docs/images/de/wheel.webp" alt="Shortcuts-Rad"><br><b>Shortcuts-Rad</b><br>Kreise mit dem Finger auf dem Ring. Bis zu acht Einträge, Größe und Position wählbar.</td>
<td width="50%" valign="top"><img src="docs/images/de/favorites.webp" alt="Favoriten"><br><b>Favoriten</b><br>Bis zu zwölf Apps und Eingänge in einem eigenen Menü über dem Bild.</td>
</tr>
<tr>
<td width="50%" valign="top"><img src="docs/images/de/voice.webp" alt="Siri-Taste"><br><b>Siri-Taste</b><br>Halten und sprechen: Siri auf dem Apple TV, Home Assistant oder Diktat in Textfelder.</td>
<td width="50%" valign="top"><img src="docs/images/de/notification.webp" alt="Mitteilungen"><br><b>Mitteilungen</b><br>Home Assistant meldet sich am Fernseher, mit Aktionen zum Auswählen.</td>
</tr>
<tr>
<td width="50%" valign="top"><img src="docs/images/de/doorbell.webp" alt="Video-Klingel"><br><b>Video-Klingel (experimentell)</b><br>Bild der Kamera, sprechen und Tür öffnen, während der Film weiterläuft.</td>
<td width="50%" valign="top"><img src="docs/images/de/home.webp" alt="Mehrere Remotes"><br><b>Mehrere Remotes</b><br>Jede mit Namen, Akkustand und auf Wunsch eigenen Einstellungen.</td>
</tr>
<tr>
<td width="50%" valign="top"><img src="docs/images/de/buttons.webp" alt="Tastenbelegung"><br><b>Tastenbelegung</b><br>Kurz, doppelt und lang, für fast jede Taste.</td>
<td width="50%" valign="top"><img src="docs/images/de/touchpad.webp" alt="Touchpad"><br><b>Touchpad</b><br>Wischen wie am Apple TV, dazu fünf Felder zum Antippen.</td>
</tr>
<tr>
<td width="50%" valign="top"><img src="docs/images/de/hdmi.webp" alt="HDMI-Geräte"><br><b>HDMI-Geräte</b><br>Konsole, Receiver oder Player über HDMI-CEC mitsteuern.</td>
<td width="50%" valign="top"><img src="docs/images/de/pairing.webp" alt="Bebilderte Einrichtung"><br><b>Bebilderte Einrichtung</b><br>Schritt für Schritt, am Fernseher oder im Browser.</td>
</tr>
</table>

<sub>Aufnahmen der echten Oberfläche mit Beispieldaten.</sub>

### Alles im Einzelnen
- Tasten der Siri Remote am LG: Pfeile, OK, Zurück, Lautstärke, Stumm, Ein/Aus (lang drücken), Belegung einstellbar
- Tasten je HDMI-Gerät: TV, Play/Pause, Stumm sowie Zurück und OK lang mit CEC-Funktionen (Hauptmenü, Einstellungen, Info …) oder LG-Aktionen belegbar; dieselben Funktionen auch als Shortcut. Was ein Gerät ablehnt, merkt sich die App
- Lautstärke und Stumm wahlweise am Apple TV, etwa wenn der Ton über HomePods läuft
- Wischen auf dem Touchpad, als Pfeiltasten am LG und als Wischen am Apple TV
- Apple TV über das Companion-Protokoll steuern, Apps starten
- Langer Druck, Doppelklick, Shortcuts und Favoriten in einem eigenen Menü über dem Bild
- Akkustand, mehrere Remotes mit eigenen Namen und Einstellungen, einzelne Remotes sperren
- Infrarot für die Lautstärke abschalten, wenn eine Siri Remote vorher an einem Apple TV hing und die Lautstärke doppelt springt ([so geht es](docs/infrarot.md))
- Siri-Taste: Siri auf dem Apple TV (über Apple Home gekoppelt) oder Sprachsatellit für Home Assistant (ESPHome-Protokoll, verschlüsselt), je Eingang und Geste wählbar, dazu Diktat in Textfelder
- Mit [Glasshouse](https://github.com/rorygallagher2024/glasshouse) auf demselben Fernseher: Startseite, Leisten, App-Umschalter, Helligkeit, Tonausgabe und Signal-Info auf Tasten, Antippen und Shortcuts, Home und IPTV auch als Favoriten
- Shortcuts als Rad mit Symbolen, Aussehen und Position einstellbar
- Video-Klingel am Fernseher (experimentell): Bild, Sprechen, Tür öffnen (über Home Assistant und eine RTSP-Kamera)
- Mitteilungen mit Aktionen aus Home Assistant
- HDMI-Anschlüsse mit Symbol, eigenem Bild oder nachgeladenem Hersteller-Icon
- Live-Protokoll und Fehlerbericht ohne private Daten
- Bebilderte Einrichtung am TV oder im Browser
- Oberfläche in Deutsch, Englisch, Französisch, Niederländisch, Spanisch, Italienisch, Polnisch und Slowakisch (maschinell übersetzt, nicht von Muttersprachlern geprüft)

## Warnung
- Braucht Root und den [Homebrew Channel](https://www.webosbrew.org/).
- Ein Filter hängt sich per `LD_PRELOAD` in den Bluetooth-Dienst des TV. Ein Fehler dort legt auch die Magic Remote lahm.
  Vor der Einrichtung SSH einschalten und den [Rückweg](#entfernen) kennen.
- Port 8765 ist im Heimnetz erreichbar, ohne Verschlüsselung. Andere Geräte sehen ohne Freigabe nur Version und Sprache. Alles Weitere
  fragt am Fernseher nach: ablehnen, einmal oder dauerhaft erlauben. Erscheint die Frage nicht, geht auch eine PIN vom Fernseher. Den Port nie ins Internet freigeben.
- Benutzung auf eigene Gefahr, ohne Gewähr.

## Geräte
| | LG OLED C9 (OLED65C97LA) | LG OLED CX (OLED55CX9LA) | LG OLED C5 (65") |
|---|---|---|---|
| webOS | 4.10.2 | 5.6.0 | 10.3.1 |
| Siri Remote 1. Generation, schwarz (mit und ohne weißen Ring) | nicht getestet | ✅ | ✅ |
| Siri Remote 2. Generation, silber, Lightning | ✅ | ✅ | ✅ |
| Siri Remote 3. Generation, silber, USB-C | nicht getestet | ✅ | ✅ |

Der C9 braucht ein paar [zusätzliche Schritte](#webos-4-experimentell).

Der C5 schaltet sich zwischen 1 und etwa 6 Uhr ganz ab. Mit der Option „Nachts einschaltbar“ bleibt er für die Remote erreichbar und braucht mehr Strom.

Andere Modelle können gehen, sind aber noch nicht ausprobiert. Nötig sind ein MediaTek-Bluetooth-Chip und ein Bluetooth-Dienst in ARM 32 Bit mit Soft-Float.
Die Prüfung vor der Einrichtung erkennt das und verändert dabei nichts.

## Einrichten
Der Fernseher muss gerootet sein und den [Homebrew Channel](https://github.com/webosbrew/webos-homebrew-channel) haben. Es gibt drei Wege, die App zu installieren. Danach geht es immer [am Fernseher weiter](#am-fernseher).

### Weg 1: Homebrew Channel
Im Homebrew Channel die Einstellungen öffnen, „Add repository“ wählen, diese Adresse eintragen und RemoteProxy aus der Liste installieren:
```
https://raw.githubusercontent.com/chochb/webos-remoteproxy/main/homebrew.json
```

### Weg 2: Herunterladen und mit dem Dev Manager installieren
1. Im Homebrew Channel in den Einstellungen den SSH-Server einschalten.
2. `io.github.chochb.remoteproxy_<Version>_all.ipk` aus dem [neuesten Release](https://github.com/chochb/webos-remoteproxy/releases/latest) laden.
3. [webOS Dev Manager](https://github.com/webosbrew/dev-manager-desktop/releases/latest) am Rechner installieren und den Fernseher hinzufügen. Als Verbindung „Use SSH Server by Homebrew Channel (Requires rooted TV)“ wählen.
4. Unter „Apps“ auf „Install“ klicken und die geladene Datei auswählen.

Die App „Developer Mode“ von LG ist dafür nicht nötig. Auf einem gerooteten Fernseher sollte sie nicht installiert werden, sie [kann das System beschädigen](https://www.webosbrew.org/pages/sdk-configuration). Ihr Zugang allein reicht auch nicht: RemoteProxy braucht Root.

### Weg 3: Skript im Terminal
Für macOS, Linux und Windows mit WSL. Auch hier muss der SSH-Server im Homebrew Channel eingeschaltet sein. `<TV-IP>` durch die Adresse des Fernsehers ersetzen:
```sh
curl -fsSLO https://raw.githubusercontent.com/chochb/webos-remoteproxy/main/install.sh
sh install.sh <TV-IP>
```
Das [Skript](install.sh) lädt das neueste Release, vergleicht die Prüfsumme und installiert die App per SSH. Ist auf dem Fernseher kein SSH-Schlüssel hinterlegt, fragt SSH nach dem Passwort von root. Ein bereits geladenes Paket lässt sich als zweite Angabe mitgeben: `sh install.sh <TV-IP> <Paket.ipk>`.

### Am Fernseher
1. Magic Remote bereithalten und die App „RemoteProxy“ öffnen.
2. „Prüfen“ wählen. Passt der Fernseher, folgt „Einrichten“. Schlägt etwas fehl, wird der alte Zustand wiederhergestellt.
3. Danach in der App die Siri Remote koppeln. War sie an einem Apple TV gekoppelt, den Hinweisen genau folgen, sonst holt er sie zurück.

### webOS 4 (experimentell)
Getestet auf einem OLED C9 (webOS 4.10, MT7668) mit einer Remote der 2. Generation. webOS 4 bringt node 0.12 mit, das ist zu alt. Darum muss vor „Prüfen“ ein eigenes Node 16 auf dem Fernseher liegen:
```sh
tools/build_node4.sh
ssh root@<TV-IP> 'tar -xzf - -C /media/developer' < dist/c9-node.tar.gz
```
RemoteProxy kann auf dieser webOS-Version selbst keine HDMI-CEC-Tasten senden. Ohne Netzverbindung zum Apple TV gehen die Tasten an den Fernseher, der die einfachen per SIMPLINK weitergibt. Der App-Umschalter braucht die Netzverbindung. Quick Start+ einschalten, damit die Remote den Fernseher wecken kann. Das Wecken aus dem Tiefschlaf wird unter webOS 4 noch erprobt. Hat sich der Fernseher im Standby selbst neu gestartet, weckt ihn die Remote dieses eine Mal eventuell nicht, die LG-Fernbedienung schon.

### Aktualisieren
Eine neuere Version auf demselben Weg darüber installieren und die App öffnen, sie bietet dann „Aktualisieren“ an. Bis 1.0.1 hatte die App eine andere Kennung: die neue daneben installieren und dort „Aktualisieren“ wählen. Kopplungen und Einstellungen bleiben, die alte App wird entfernt.

Ist der Fernseher mit Home Assistant verbunden, erscheint das Update auch dort, als Entität „RemoteProxy“ mit dem Knopf „Installieren“. Ein Druck erneuert alles samt App. Der Fernseher muss dafür eingeschaltet sein. Solange Home Assistant verbunden ist, sieht er zweimal am Tag bei GitHub nach, vergleicht die SHA-256-Prüfsumme des Pakets und installiert nie eine ältere Version. Startet die neue Version nicht, kommt die vorherige zurück, auch nach einem Stromausfall mitten im Update. Die Firmware von LG bleibt davon unberührt.

## Entfernen
In der App unter „Einrichtung und System“ „Von diesem Fernseher entfernen“ wählen und die Mitteilung abwarten.
Danach die App im Homebrew Channel deinstallieren. Startet die Oberfläche nicht mehr, geht dasselbe per SSH:
```sh
sh /home/root/siriremote-sicherung/entfernen.sh
```
Wer nur die App deinstalliert: Der Daemon merkt das nach drei Minuten und entfernt sich selbst, den Filter und alle Kopplungen. Bis dahin funktionieren die Siri Remotes weiter. Nach etwa fünf Minuten ist alles weg. Dabei startet Bluetooth neu, alle Fernbedienungen sind kurz weg. Ist der Fernseher aus, passiert das nach dem nächsten Einschalten.

Nur den Filter abschalten: `/home/root/siriremote/hcifilter/hcifilter_off.sh`

## Verbindungen nach außen
Für Logos von Apple-TV-Apps fragt der Daemon Apple (`itunes.apple.com`, `mzstatic.com`) nach den App-Kennungen. Wer in der App „Hersteller-Icons laden“ wählt, dessen Browser holt sie einmalig von `cdn.jsdelivr.net`. Sonst bleibt alles im Heimnetz.

## Bauen und testen
Braucht node, python3 und clang. zig wird per pip in `.venv-zig` geladen.
```sh
tools/build_filter.sh      # Filter für ARM, samt Simulationstests
tools/build_cec.sh
tools/test_alle.sh         # alle Tests am Rechner
tools/paket.sh             # dist/*.ipk und Manifest
```

Direkt aus dem Quellcode auf den Fernseher, ohne das Paket aus dem Release (braucht einen SSH-Schlüssel auf dem TV):
```sh
tools/anderer_tv.sh pruefen <TV-IP>
tools/anderer_tv.sh installieren <TV-IP>
```

## Aufbau
| Ordner | Inhalt |
|---|---|
| `hcifilter/` | Filter für `webos-bluetooth-service`, Begründung im Kopf von `hcifilter.c` |
| `daemon/` | node ab 8.12, ohne npm-Installation: Dekoder, Belegung, Apple TV, Weboberfläche |
| `app/`, `app-menue/` | webOS-Apps: Hülle mit Einrichtung, Menü über dem Bild |
| `einrichtung/` | prüfen, installieren, aktualisieren, entfernen (laufen auf dem TV) |
| `tools/` | Bauen und Einspielen; `tools/tv/` enthält die Koppelskripte |
| `research/` | Kommandozeile und Tests zum Companion-Protokoll (`daemon/companion/`) |
| `docs/` | Protokoll der Remote |

## Unterstützung
[GitHub Sponsors](https://github.com/sponsors/chochb) oder [Buy Me a Coffee](https://buymeacoffee.com/chochb).

## Lizenz
MIT, siehe [LICENSE](LICENSE). Fremde Bestandteile und Quellen: [LIZENZEN.md](LIZENZEN.md).

Kein Produkt von Apple oder LG. „Siri“, „Siri Remote“ und „Apple TV“ sind Marken von Apple Inc. Logos von Herstellern liegen nicht bei.
