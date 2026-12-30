'use strict';
// Updates von RemoteProxy aus Home Assistant (Update-Entitaet, siehe esphome.js): neue Version finden, laden, pruefen, einspielen.
// Betrifft nur RemoteProxy, nie die Firmware des LG.
// Quelle ist allein das neueste GitHub-Release: das Manifest nennt Version, Groesse und SHA-256 des Pakets, wie im Homebrew Channel. Nur https,
// nur Rechner von GitHub, nie eine aeltere Version. Danach macht einrichtung/aktualisieren.sh aus dem NEUEN Paket alles Weitere, abgekoppelt,
// denn es beendet diesen Daemon: sichern, tauschen, bei Fehlern zurueck, zuletzt die App. Der Daemon, der danach laeuft, liest das Ergebnis.
var https = require('https'), url = require('url'), fs = require('fs'), path = require('path'), crypto = require('crypto'), zlib = require('zlib'), cp = require('child_process');
var i18n = require('./i18n'), T = i18n.T, M = i18n.M;
var ID = 'io.github.chochb.remoteproxy', SEITE = 'https://github.com/snipah/webos-remoteproxy/releases/', MANIFEST = SEITE + 'latest/download/' + ID + '.manifest.json';
var HOSTS = /^(github\.com|[a-z0-9-]+\.githubusercontent\.com)$/, VERSION = /^\d{1,4}\.\d{1,4}\.\d{1,4}$/;
var ALLE_MS = 12 * 3600000, NOCHMAL_MS = 30 * 60000, FRIST_MS = 6 * 60000, MAX = 20 * 1024 * 1024;

function neuer(a, b) { a = a.split('.'); b = b.split('.'); for (var i = 0; i < 3; i++) if (+a[i] !== +b[i]) return +a[i] > +b[i]; return false; }
// cb(Fehler, Buffer), genau einmal
function hole(u, max, cb) {
  var ende = false, req, uhr = setTimeout(function () { los(new Error('Zeit abgelaufen')); }, 180000);
  function los(e, b) { if (ende) return; ende = true; clearTimeout(uhr); if (req) req.abort(); cb(e, b); }
  (function geh(u, n) {
    var z = url.parse(u); if (z.protocol !== 'https:' || !HOSTS.test(z.hostname || '') || z.port && z.port !== '443') return los(new Error('fremde Adresse ' + z.hostname));
    req = https.get(Object.assign(z, { headers: { 'User-Agent': 'RemoteProxy' } }), function (r) {
      if (ende) return r.destroy();
      if (r.statusCode >= 300 && r.statusCode < 400 && r.headers.location) { r.resume(); return n ? geh(url.resolve(u, r.headers.location), n - 1) : los(new Error('zu viele Umleitungen')); }
      if (r.statusCode !== 200) { r.resume(); return los(new Error('HTTP ' + r.statusCode)); }
      var t = [], l = 0; r.on('data', function (d) { l += d.length; if (l > max) return los(new Error('zu gross')); t.push(d); });
      r.on('aborted', function () { los(new Error('abgebrochen')); }); r.on('end', function () { los(null, Buffer.concat(t)); });
    }); req.on('error', los);
  })(u, 5);
}
// Manifest -> { version, sha, groesse, url }; wirft bei allem, was nicht genau passt
function manifest(b) {
  var m = JSON.parse(String(b)), v = m && m.version, sha = m && m.ipkHash && m.ipkHash.sha256;
  if (!m || m.id !== ID || typeof v !== 'string' || !VERSION.test(v) || typeof sha !== 'string' || !/^[0-9a-f]{64}$/.test(sha) || m.ipkUrl !== ID + '_' + v + '_all.ipk') throw new Error('Manifest passt nicht');
  return { version: v, sha: sha, groesse: m.ipkSize, url: SEITE + 'download/v' + v + '/' + m.ipkUrl }; // Adresse mit Version: "latest" koennte inzwischen ein anderes sein
}
// data.tar aus dem IPK (ar-Archiv)
function inhalt(b) {
  if (b.toString('latin1', 0, 8) !== '!<arch>\n') throw new Error('kein IPK');
  for (var i = 8; i + 60 <= b.length;) {
    var n = b.toString('latin1', i, i + 16).trim().replace(/\/$/, ''), l = parseInt(b.toString('latin1', i + 48, i + 58), 10); if (!(l >= 0) || i + 60 + l > b.length) break;
    if (n === 'data.tar.gz') return zlib.gunzipSync(b.slice(i + 60, i + 60 + l)); i += 60 + l + l % 2;
  }
  throw new Error('IPK unvollstaendig');
}

// o: log, version, datei (Merkzettel ueber den Neustart hinweg), darf() -> '' oder Grund, sagen(Text) am TV, neu() bei Aenderungen,
// gebraucht() -> hoert Home Assistant zu? Fuer Tests: hole, tmp, takt
function Update(o) { this.o = o; this.hole = o.hole || hole; this.tmp = o.tmp || '/tmp'; this.takt = o.takt || 2000; this.neueste = null; this.laeuft = false; this.fehlt = ''; this.wann = 0; this.sucht = null; }
// Was Home Assistant sieht. neueste null = noch nie gefunden
Update.prototype.stand = function () {
  var v = this.neueste && neuer(this.neueste, this.o.version) ? this.neueste : this.neueste && this.o.version, t = [];
  if (this.fehlt) t.push(this.fehlt); if (v && v !== this.o.version) t.push(T('Kopplungen und Einstellungen bleiben erhalten. Der Fernseher muss eingeschaltet sein, die Fernbedienungen k\u00f6nnen kurz ausfallen.'));
  return { version: this.o.version, neueste: v, laeuft: this.laeuft, text: t.join('\n\n'), url: v ? SEITE + 'tag/v' + v : '' };
};
// Nur wenn Home Assistant zuhoert: Ohne es fragt der Fernseher nie von selbst im Internet nach
Update.prototype.start = function () { var self = this; this.ergebnis(); this.uhr = setInterval(function () { self.faellig(); }, NOCHMAL_MS); if (this.uhr.unref) this.uhr.unref(); return this; };
Update.prototype.faellig = function () { if (!this.laeuft && this.o.gebraucht() && Date.now() - this.wann >= ALLE_MS) this.pruefe(); };
// cb(Fehler, Manifest)
Update.prototype.pruefe = function (cb) {
  var self = this; if (this.sucht) { if (cb) this.sucht.push(cb); return; } this.sucht = cb ? [cb] : [];
  this.hole(MANIFEST, 20000, function (e, b) {
    var m = null, l = self.sucht; self.sucht = null; if (!e) try { m = manifest(b); } catch (x) { e = x; }
    if (e) self.o.log('[update] Suche:', e.message); else { self.wann = Date.now(); if (self.neueste !== m.version) self.o.log('[update] neueste Version', m.version); self.neueste = m.version; self.o.neu(); }
    l.forEach(function (f) { f(e, m); });
  });
};
Update.prototype.scheitert = function (text, grund) {
  this.laeuft = false; this.fehlt = text; this.o.log('[update]', grund || text); this.o.sagen(text); this.o.neu();
};
Update.prototype.installiere = function () {
  var self = this, nein; if (this.laeuft) return; if ((nein = this.o.darf())) return this.scheitert(nein);
  this.laeuft = true; this.fehlt = ''; this.o.neu();
  this.pruefe(function (e, m) {
    if (e) return self.scheitert(T('Die neue Version ist gerade nicht erreichbar. Es wurde nichts ver\u00e4ndert.'), e.message);
    if (!neuer(m.version, self.o.version)) { self.laeuft = false; return self.o.neu(); }
    self.o.log('[update] lade', m.version);
    self.hole(m.url, MAX, function (e, b) {
      if (e) return self.scheitert(T('Die neue Version ist gerade nicht erreichbar. Es wurde nichts ver\u00e4ndert.'), e.message);
      if (b.length !== m.groesse || crypto.createHash('sha256').update(b).digest('hex') !== m.sha) return self.scheitert(T('Das geladene Paket ist besch\u00e4digt. Es wurde nichts ver\u00e4ndert.'), 'Pruefsumme passt nicht');
      if ((nein = self.o.darf())) return self.scheitert(nein); // inzwischen ausgeschaltet?
      try { self.los(m.version, b); } catch (x) { self.scheitert(T('Das Update l\u00e4sst sich nicht starten. Es wurde nichts ver\u00e4ndert.'), x.message); }
    });
  });
};
Update.prototype.los = function (version, ipk) {
  var self = this, D = fs.mkdtempSync(path.join(this.tmp, 'siriremote-update-')), Q = D + '/paket', log = path.join(D, 'log'), p;
  try {
    fs.chmodSync(D, 493); // 755: Der Installationsdienst des LG liest die Pakete
    fs.writeFileSync(D + '/app.ipk', ipk); fs.writeFileSync(D + '/data.tar', inhalt(ipk)); cp.execFileSync('tar', ['-xf', D + '/data.tar', '-C', D], { stdio: 'ignore' }); fs.unlinkSync(D + '/data.tar'); fs.renameSync(path.join(D, 'usr/palm/applications', ID, 'paket'), Q);
    var s = Q + '/einrichtung/aktualisieren.sh'; if (!fs.existsSync(s)) throw new Error('Paket ohne aktualisieren.sh');
    fs.writeFileSync(this.o.datei, JSON.stringify({ version: version, ordner: D, t: Date.now() })); this.o.sagen(T('RemoteProxy {0} wird installiert. Die Fernbedienungen k\u00f6nnen kurz ausfallen.', version));
    // 9 ist die Sperre von run.sh, die der Daemon geerbt hat: Bliebe sie offen, hielte run.sh ihn weiter fuer laufend
    p = cp.spawn('sh', ['-c', 'exec 9>&-; sleep 1; exec sh "$0" --app "$1" > "$2" 2>&1', s, D + '/app.ipk', log], { detached: true, stdio: 'ignore' });
  } catch (e) { this.weg(D); throw e; }
  p.on('error', function (e) { self.weg(D); self.scheitert(T('Das Update l\u00e4sst sich nicht starten. Es wurde nichts ver\u00e4ndert.'), e.message); }); p.unref();
  this.o.log('[update]', this.o.version, '->', version, 'gestartet'); this.ergebnis();
};
Update.prototype.weg = function (D) { try { fs.unlinkSync(this.o.datei); } catch (e) {} if (path.basename(D).indexOf('siriremote-update-') === 0) try { cp.execFileSync('rm', ['-rf', D]); } catch (e) {} };
// Laeuft ein Update oder lief eines, als dieser Daemon startete? Dann auf sein Ende warten und es melden
Update.prototype.ergebnis = function () {
  var self = this, m; try { m = JSON.parse(fs.readFileSync(this.o.datei, 'utf8')); } catch (e) { return; } if (!m || typeof m.ordner !== 'string' || !VERSION.test(m.version)) return this.weg('');
  this.laeuft = true; this.neueste = m.version;
  (function sieh() {
    var t = null; try { t = fs.readFileSync(m.ordner + '/log', 'utf8'); } catch (e) {}
    var aus = /^ENDE (\d)/m.exec(t || ''), frist = Date.now() - m.t > FRIST_MS || Date.now() < m.t - 60000, da = self.o.version === m.version;
    if (!aus && !frist && fs.existsSync(m.ordner)) return setTimeout(sieh, self.takt); // ohne Ordner: Der TV ist neu gestartet
    (t || '').split('\n').forEach(function (z) { if (/^(FEHLER|REST|Hinweis|Abbruch|Der alte)/.test(z)) self.o.log('[update]', z); });
    self.weg(m.ordner); self.wann = 0;
    if (da) { self.laeuft = false; self.fehlt = ''; self.o.log('[update] fertig,', m.version); self.o.sagen(T('RemoteProxy {0} ist installiert', m.version)); return self.o.neu(); }
    self.scheitert(/^REST/m.test(t || '') ? T('Das Update auf {0} hat nicht geklappt. Bitte den Fernseher neu starten.', m.version) : T('Das Update auf {0} hat nicht geklappt. Die bisherige Version l\u00e4uft weiter.', m.version), aus ? 'zurueck auf ' + self.o.version : 'unterbrochen');
  })();
};
module.exports = { Update: Update, hole: hole, manifest: manifest, inhalt: inhalt, neuer: neuer, ID: ID, MANIFEST: MANIFEST };
