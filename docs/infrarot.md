# Infrarot der Siri Remote abschalten

War eine Siri Remote an einem Apple TV gekoppelt, der die Lautstärke per Infrarot regelt, sendet sie Lauter, Leiser und Stumm danach weiter selbst per
Infrarot, auch wenn sie am LG hängt. Der LG bekommt jeden Druck doppelt: Die Lautstärke springt um zwei Schritte, Stumm hebt sich sofort wieder auf.

## Befehle
Feature-Report `F0` (Report Reference `F0 03`), der Wert liegt direkt vor dem Deskriptor. Der Filter sucht den Deskriptor in jeder Verbindung selbst und
schreibt nie an eine feste Adresse.

| Payload | Wirkung |
|---|---|
| `03 <Taste> 00 00 00` | Infrarot dieser Taste aus |
| `03 <Taste> 00 00 01` | wieder an, der gespeicherte Code bleibt erhalten |
| `F0 BB` | in der Remote speichern |

Taste: `02` Lauter, `04` Leiser, `80` Stumm. Aufbau und Einschalten stammen aus [henaxxx/a2854-siri-remote-linux](https://github.com/henaxxx/a2854-siri-remote-linux/blob/main/IR_RESEARCH.md)
(A2854). Das Abschalten mit `00` war dort nicht getestet.

## Gemessen (A2540, OLED C9, webOS 4.10, 29.12.2026)
- Kennungen: `0x38` FA 01, `0x3C` FB 01, `0x40` FC 01, `0x44` 60 01, `0x48` FD 01, `0x4C` FE 01, **`0x4F` F0 03**, `0x52` F1 03. `F0` liegt also an `0x4E`.
- Lesen von `0x4E` ohne vorheriges Schreiben: Fehler `0x85`.
- Je drei Drücke, gezählt am Infrarot-Eingang des LG (`LGE RCU`) und am Filter:

| | Lauter IR / BT | Leiser IR / BT | Stumm IR / BT |
|---|---|---|---|
| vorher | 3 / 3 | 3 / 3 | |
| `03 02 00 00 00` | 0 / 3 | 3 / 3 | |
| `03 02 00 00 01` | 3 / 3 | | |
| alle drei aus | 0 / 3 | 0 / 3 | 0 / 2 |
| nach `F0 BB` | 0 / 2 | 0 / 2 | 0 / 2 |

## Offen
- Auf Dauer: Einen Neustart der Remote (TV und Leiser 5 s halten) hat es an der A2540 einmal überstanden. An der A2854 kam einmal ein älterer Stand zurück.
- A2854 (3. Gen.): gleicher Kanal, Abschalten nicht selbst gemessen.
- **A1513 und A1962 (1. Gen., schwarz): eingebaut, aber aus und nie getestet.**

### 1. Generation testen
Belegt: `F0` ist ein Feature-Report mit 208 Byte ([open-appleremote](https://github.com/a-funk/open-appleremote/blob/main/docs/PROTOCOL.md), A1962), und `AF` schaltet die Eingaben
sowohl über `F0` (dort) als auch über Handle `0x1D` ein ([SiriRemote-Linux](https://github.com/Yanndroid/SiriRemote-Linux)). Vermutung: Sie versteht dieselben Infrarot-Befehle.
Dagegen spricht vielleicht die andere Größe des Reports. Über denselben Kanal laufen auch Tasten und Ton (`AF`, `98 01`), und was `F0 BB` dort bewirkt, weiß niemand.
`80` ist hier der Klick und nicht Stumm, der Filter lehnt es ab.

Voraussetzung: Die Lautstärke springt mit dieser Remote doppelt, sonst gibt es nichts zu messen. Keine andere Siri Remote verbunden lassen. Am TV:

```sh
touch /home/root/siriremote/daemon/infrarot-gen1     # Freigabe, gilt sofort
cd /tmp                                              # tools/tv/infrarot_test.js hierher kopieren
node infrarot_test.js "I lies"                       # nur lesen: "ref 001e f0 03" muss erscheinen
node infrarot_test.js "I aus 02"                     # nur Lauter, nicht gespeichert
node infrarot_test.js "I an 02"                      # zurück
rm /home/root/siriremote/daemon/infrarot-gen1
```

Erst wenn das alles klappt und Tasten, Klick, Touch und Siri noch gehen, `I aus 04` und `I speichern` probieren. Dann kann die Sperre in `ir_gen1()` (hcifilter.c) und
`geht()` (infrarot.js) weg.
