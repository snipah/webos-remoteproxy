# Fremde Bestandteile und Quellen

Der eigene Code steht unter der MIT-Lizenz, siehe [LICENSE](LICENSE).

## Enthalten
| Bestandteil | Ort | Lizenz |
|---|---|---|
| [opusscript](https://github.com/abalabahaha/opusscript) | `daemon/opus/` | MIT, Text in `daemon/opus/LICENSE` |
| libopus (Xiph.Org u. a.), übersetzt in `opusscript_native_wasm.wasm` und `opusscript_native_nasm.js` | `daemon/opus/build/` | BSD, Text in `daemon/opus/build/COPYING.libopus` |
| libspeex 1.2.1 (Xiph.Org, Jean-Marc Valin u. a.), übersetzt in `speex.wasm` (Bau: `tools/speex/bauen.sh`) | `daemon/speex/` | BSD, Text in `daemon/speex/COPYING` |
| [tinyh264](https://github.com/udevbe/tinyh264) 0.0.7 (h264bsd aus Android), Paket von npm, unverändert | `daemon/h264/TinyH264.js`, `TinyH264Decoder.js` | Apache-2.0, Text in `daemon/h264/LICENSE`; der Decoder-Rahmen von Sam Leitch steht unter MIT, Text im Dateikopf |

Fotos in den Bildern unter `docs/images/`, alle CC0: [Trees Plant](https://stocksnap.io/photo/trees-plant-WUB1QV1JCC) (Paul Gilmore), [Mountains Mountain](https://stocksnap.io/photo/mountains-mountain-AXGGPGUUML) (Elliott Chau), [Sunset Landscape](https://stocksnap.io/photo/sunset-landscape-19BB74C144) (Ridho A Ibrahim), [Sunset Landscape](https://stocksnap.io/photo/sunset-landscape-ADB8F52960) (Daria Nepriakhina), [Road Path](https://stocksnap.io/photo/road-path-8WMTX23VI0) (Tyson Dudley), [Serene mountain sunrise landscape](https://www.rawpixel.com/image/6077012/_dsc0885).

## Nach fremdem Code gebaut
Ablauf, Konstanten und OPACK-Format des Companion-Protokolls (`daemon/companion/`, `research/companion-proto/`) folgen
[pyatv](https://github.com/postlund/pyatv). Dessen Lizenz:

> The MIT License (MIT)
>
> Copyright (c) 2020 Pierre Ståhl
>
> Permission is hereby granted, free of charge, to any person obtaining a copy of this software and associated documentation files (the "Software"), to deal in the Software without restriction, including without limitation the rights to use, copy, modify, merge, publish, distribute, sublicense, and/or sell copies of the Software, and to permit persons to whom the Software is furnished to do so, subject to the following conditions:
>
> The above copyright notice and this permission notice shall be included in all copies or substantial portions of the Software.
>
> THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE.

Die Feldarithmetik in `curve25519.js` folgt dem Muster von TweetNaCl (Public Domain).

## Quellen für Formate und Kennwerte
- [HAP-NodeJS](https://github.com/homebridge/HAP-NodeJS) (Apache-2.0): Ablauf und Kennwerte von HomeKit, Data Stream und Fernbedienung (`homekit.js`, `hds.js`, `applesiri.js`, eigene Umsetzung)
- [appletv-siri-voice](https://github.com/marcusadolfsson/appletv-siri-voice) (Apache-2.0): Apple TV öffnet den Sprachweg erst nach geänderten Fähigkeiten
- [atvr4samsung](https://github.com/vb3/atvr4samsung) (MIT): Phasen beim Wischen
- [Yanndroid/SiriRemote-Linux](https://github.com/Yanndroid/SiriRemote-Linux) (ohne Lizenzangabe): Handles und Tastenbits der 1. Generation
- [azais-corentin/siri-remote](https://github.com/azais-corentin/siri-remote) (GPL-3.0) und zanneth/siriremote: Report-Format der 3. Generation
- [henaxxx/a2854-siri-remote-linux](https://github.com/henaxxx/a2854-siri-remote-linux) (MIT): Infrarotspeicher der Siri Remote über den Feature-Report F0
- [The1TrueJoe/siri-remote](https://github.com/The1TrueJoe/siri-remote) (MIT): Mikrofon der 1. Generation anfordern
- [Jack-R1/SiriRemoteVoiceDecoder](https://github.com/Jack-R1/SiriRemoteVoiceDecoder) (MIT): Aufbau der Tonpakete der 1. Generation

## Marken
Kein Produkt von Apple oder LG. „Siri Remote“ und „Apple TV“ sind Marken von Apple Inc. Zeichen von Herstellern liegen nicht bei: Eine Lizenz der Zeichnung ist keine Erlaubnis für die Marke. Auf Wunsch zeigt die App Logos, die der LG selbst mitbringt, oder eigene Bilder.
