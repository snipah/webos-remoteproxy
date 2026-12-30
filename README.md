# RemoteProxy

[![Sponsor](https://img.shields.io/badge/Sponsor-GitHub-ea4aaa?logo=githubsponsors)](https://github.com/sponsors/chochb)
[![Buy Me a Coffee](https://img.shields.io/badge/Buy%20Me%20a%20Coffee-support-ffdd00?logo=buymeacoffee&logoColor=black)](https://buymeacoffee.com/chochb)

**Use your Apple Siri Remotes directly on your LG TV. No extra hardware.**

[Deutsch](README.de.md) · [Download](https://github.com/chochb/webos-remoteproxy/releases/latest) · [Installation](#installation) · [Warning](#warning)

![Several Siri Remotes connect to the LG TV over Bluetooth and control the TV, an Apple TV and HDMI-CEC devices. Hold the Siri button to talk to Siri and/or Home Assistant Voice.](docs/images/en/overview.webp)

- **Several remotes:** pair Siri Remotes of every generation, each with its own name, battery level and settings.
- **One remote for everything:** control the LG TV, an Apple TV and HDMI-CEC devices such as a receiver, console or player. The buttons follow what is on screen.
- **Siri and/or Home Assistant Voice:** hold the Siri button and speak. You choose who listens, per input and gesture.

RemoteProxy runs on rooted LG TVs with webOS. The remotes connect to the TV over Bluetooth, and a daemon on the TV passes the buttons on: to the LG itself, to the Apple TV over your network, or to other devices over HDMI-CEC.

![Slideshow: shortcut wheel, favorites, notifications, voice, video doorbell, settings, pairing](docs/images/gallery-en.webp)

**Every Siri Remote generation works on both tested TVs, from webOS 5 to webOS 10. See [Devices](#devices).**

## Features

<table>
<tr>
<td width="50%" valign="top"><img src="docs/images/en/wheel.webp" alt="Shortcut wheel"><br><b>Shortcut wheel</b><br>Circle your finger on the ring. Up to eight entries, size and position are up to you.</td>
<td width="50%" valign="top"><img src="docs/images/en/favorites.webp" alt="Favorites"><br><b>Favorites</b><br>Up to twelve apps and inputs in a menu of its own, on top of the picture.</td>
</tr>
<tr>
<td width="50%" valign="top"><img src="docs/images/en/voice.webp" alt="Siri button"><br><b>Siri button</b><br>Hold and speak: Siri on the Apple TV, Home Assistant, or dictation into text fields.</td>
<td width="50%" valign="top"><img src="docs/images/en/notification.webp" alt="Notifications"><br><b>Notifications</b><br>Home Assistant shows messages on the TV, with actions to choose from.</td>
</tr>
<tr>
<td width="50%" valign="top"><img src="docs/images/en/doorbell.webp" alt="Video doorbell"><br><b>Video doorbell (experimental)</b><br>Camera picture, talk and open the door while the movie keeps playing.</td>
<td width="50%" valign="top"><img src="docs/images/en/home.webp" alt="Several remotes"><br><b>Several remotes</b><br>Each with a name, battery level and, if you like, its own settings.</td>
</tr>
<tr>
<td width="50%" valign="top"><img src="docs/images/en/buttons.webp" alt="Button mapping"><br><b>Button mapping</b><br>Short, double and long press, for almost every button.</td>
<td width="50%" valign="top"><img src="docs/images/en/touchpad.webp" alt="Touchpad"><br><b>Touchpad</b><br>Swipe like on the Apple TV, plus five areas to tap.</td>
</tr>
<tr>
<td width="50%" valign="top"><img src="docs/images/en/hdmi.webp" alt="HDMI devices"><br><b>HDMI devices</b><br>Control a console, receiver or player over HDMI-CEC.</td>
<td width="50%" valign="top"><img src="docs/images/en/pairing.webp" alt="Illustrated setup"><br><b>Illustrated setup</b><br>Step by step, on the TV or in the browser.</td>
</tr>
</table>

<sub>Screenshots of the real interface with sample data.</sub>

### In detail
- Siri Remote buttons on the LG: arrows, OK, Back, volume, mute, power (long press), with configurable mapping
- Buttons per HDMI device: TV, Play/Pause, Mute, and long press on Back and OK can trigger CEC functions (main menu, settings, info …) or LG actions; the same functions are available as shortcuts. The app remembers what a device rejects
- Volume and mute on the Apple TV if you prefer, for example when the sound plays on HomePods
- Swiping on the touchpad, as arrow keys on the LG and as swipes on the Apple TV
- Apple TV control over the Companion protocol, including starting apps
- Long press, double press, shortcuts and favorites in a menu of its own on top of the picture
- Battery level, several remotes with their own names and settings, locking single remotes
- Turning off the infrared volume keys of a Siri Remote that was paired with an Apple TV before, so the volume no longer jumps two steps ([how it works](docs/infrarot.md), German)
- Siri button: Siri on the Apple TV (paired through Apple Home) or a voice satellite for Home Assistant (ESPHome protocol, encrypted), selectable per input and gesture, plus dictation into text fields
- With [Glasshouse](https://github.com/rorygallagher2024/glasshouse) on the same TV: its home screen, bars, app switcher, brightness, sound output and signal info on buttons, taps and shortcuts, Home and IPTV also as favorites
- Shortcuts as a wheel with icons, with adjustable look and position
- Video doorbell on the TV (experimental): picture, talking, opening the door (through Home Assistant and an RTSP camera)
- Notifications with actions from Home Assistant
- HDMI inputs with a symbol, your own picture or a downloaded brand icon
- Live log and error report without private data
- Illustrated setup on the TV or in the browser
- Interface in English, German, French, Dutch, Spanish, Italian, Polish and Slovak (machine translated, not checked by native speakers)

## Warning
- Needs root and the [Homebrew Channel](https://www.webosbrew.org/).
- A filter hooks into the TV's Bluetooth service through `LD_PRELOAD`. A bug there also disables the Magic Remote.
  Turn on SSH before the setup and know the [way back](#uninstalling).
- Port 8765 is reachable in your home network, without encryption. Without permission, other devices only see version and language.
  Everything else asks on the TV: deny, allow once or always. If the question does not appear, a PIN shown on the TV works too. Never expose the port to the internet.
- Use at your own risk, without any warranty.

## Devices
| | LG OLED C9 (OLED65C97LA) | LG OLED CX (OLED55CX9LA) | LG OLED C5 (65") |
|---|---|---|---|
| webOS | 4.10.2 | 5.6.0 | 10.3.1 |
| Siri Remote 1st generation, black (with and without the white ring) | not tested | ✅ | ✅ |
| Siri Remote 2nd generation, silver, Lightning | ✅ | ✅ | ✅ |
| Siri Remote 3rd generation, silver, USB-C | not tested | ✅ | ✅ |

The C9 needs a [few extra steps](#webos-4-experimental).

The C5 switches off completely between 1 and about 6 a.m. The option “Can be turned on at night” keeps it reachable for the remote and uses more power.

Other models may work but have not been tried yet. A MediaTek Bluetooth chip and a 32-bit ARM Bluetooth service with soft float are required.
The check before the setup detects this and changes nothing.

## Installation
The TV has to be rooted and needs the [Homebrew Channel](https://github.com/webosbrew/webos-homebrew-channel). There are three ways to install the app. After that, always [continue on the TV](#on-the-tv).

### Option 1: Homebrew Channel
In the Homebrew Channel open the settings, choose “Add repository”, enter this address and install RemoteProxy from the list:
```
https://raw.githubusercontent.com/chochb/webos-remoteproxy/main/homebrew.json
```

### Option 2: Download and install with Dev Manager
1. Turn on the SSH server in the Homebrew Channel settings.
2. Download `io.github.chochb.remoteproxy_<version>_all.ipk` from the [latest release](https://github.com/chochb/webos-remoteproxy/releases/latest).
3. Install [webOS Dev Manager](https://github.com/webosbrew/dev-manager-desktop/releases/latest) on your computer and add the TV. As the connection mode choose “Use SSH Server by Homebrew Channel (Requires rooted TV)”.
4. Under “Apps” click “Install” and pick the downloaded file.

You do not need LG's “Developer Mode” app for this. Do not install it on a rooted TV, it [may break the system](https://www.webosbrew.org/pages/sdk-configuration). Its access alone would not be enough either: RemoteProxy needs root.

### Option 3: Script in the terminal
For macOS, Linux and Windows with WSL. The SSH server in the Homebrew Channel has to be turned on here too. Replace `<TV-IP>` with the address of your TV:
```sh
curl -fsSLO https://raw.githubusercontent.com/chochb/webos-remoteproxy/main/install.sh
sh install.sh <TV-IP>
```
The [script](install.sh) downloads the latest release, compares the checksum and installs the app over SSH. If there is no SSH key on the TV, SSH asks for the root password. You can pass a package you already downloaded as a second argument: `sh install.sh <TV-IP> <package.ipk>`.

### On the TV
1. Keep the Magic Remote at hand and open the “RemoteProxy” app.
2. Choose “Check”. If the TV is suitable, “Set up” follows. If something fails, the previous state is restored.
3. Then pair the Siri Remote in the app. If it was paired with an Apple TV, follow the instructions exactly, otherwise the Apple TV takes it back.

### webOS 4 (experimental)
Tested on an OLED C9 (webOS 4.10, MT7668) with a 2nd generation remote. webOS 4 comes with node 0.12, which is too old, so a separate Node 16 has to be on the TV before you choose “Check”:
```sh
tools/build_node4.sh
ssh root@<TV-IP> 'tar -xzf - -C /media/developer' < dist/c9-node.tar.gz
```
RemoteProxy cannot send HDMI-CEC keys itself on this webOS version. Without the network connection to the Apple TV, keys go to the TV, which passes the basic ones on through SIMPLINK. The app switcher needs the network connection. Turn on Quick Start+ so the remote can wake the TV. Waking from deep sleep works on webOS 4, also after a full night. If the TV restarted itself while in standby, only the LG remote wakes it that one time: it falls asleep again before RemoteProxy has started.

### Updating
Install the newer version over the old one in the same way and open the app, it then offers “Update”. Up to 1.0.1 the app had a different ID: install the new one next to it and choose “Update” there. Pairings and settings are kept, and the old app is removed.

If the TV is connected to Home Assistant, the update also shows up there, as the entity “RemoteProxy” with an “Install” button. One press updates everything, app included. The TV has to be on. The TV checks GitHub twice a day while Home Assistant is connected, compares the SHA-256 checksum of the package and never installs an older version. If the new version does not start, the previous one comes back, also after a power cut during the update. This never touches LG's firmware.

## Uninstalling
In the app, open “Setup and system”, choose “Remove from this TV” and wait for the notification.
Then uninstall the app in the Homebrew Channel. If the interface no longer starts, the same works over SSH:
```sh
sh /home/root/siriremote-sicherung/entfernen.sh
```
If you only uninstall the app, the daemon notices this after three minutes and removes itself, the filter and all pairings. Until then the Siri Remotes keep working. After about five minutes everything is gone. All remotes are gone for a moment while Bluetooth restarts. If the TV is off, this happens after it is turned on again.

To turn off only the filter: `/home/root/siriremote/hcifilter/hcifilter_off.sh`

## Outgoing connections
For the logos of Apple TV apps the daemon asks Apple (`itunes.apple.com`, `mzstatic.com`) for the app identifiers. If you choose to download brand icons in the app, your browser fetches them once from `cdn.jsdelivr.net`. Everything else stays in your home network.

## Building and testing
Needs node, python3 and clang. zig is installed through pip into `.venv-zig`.
```sh
tools/build_filter.sh      # filter for ARM, including simulation tests
tools/build_cec.sh
tools/build_node4.sh       # only for webOS 4: Node 16 for the TV
tools/test_alle.sh         # all tests on the computer
tools/paket.sh             # dist/*.ipk and manifest
```

Straight from the source to the TV, without the release package (needs an SSH key on the TV):
```sh
tools/anderer_tv.sh pruefen <TV-IP>        # check
tools/anderer_tv.sh installieren <TV-IP>   # install
```

## Structure
Code comments and the documents in `docs/` are in German.

| Folder | Content |
|---|---|
| `hcifilter/` | filter for `webos-bluetooth-service`, reasoning at the top of `hcifilter.c` |
| `daemon/` | node 8.12 or newer, no npm install: decoder, mapping, Apple TV, web interface |
| `app/`, `app-menue/` | webOS apps: shell with setup, menu on top of the picture |
| `einrichtung/` | check, install, update, remove (run on the TV) |
| `tools/` | building and deploying; `tools/tv/` contains the pairing scripts |
| `research/` | command line and tests for the Companion protocol (`daemon/companion/`) |
| `docs/` | protocol of the remote, images |

## Support
[GitHub Sponsors](https://github.com/sponsors/chochb) or [Buy Me a Coffee](https://buymeacoffee.com/chochb).

## License
MIT, see [LICENSE](LICENSE). Third-party parts and sources: [LIZENZEN.md](LIZENZEN.md) (German).

Not a product of Apple or LG. “Siri”, “Siri Remote” and “Apple TV” are trademarks of Apple Inc. Brand logos are not included.
