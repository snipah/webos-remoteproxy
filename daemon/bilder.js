'use strict';
// Logos fuer die Favoriten, nichts davon liegt im Projekt. Apps am LG: Bilddatei, die der LG selbst fuer die App nennt.
// Apps auf dem Apple TV: Das Companion-Protokoll liefert nur Namen, das Bild kommt darum aus Apples oeffentlichem App-Store-Verzeichnis
// (Kennung hin, Bildadresse zurueck) und bleibt danach im Ordner bilder/ auf dem TV. Fehlt eines, zeigt die Seite den Anfangsbuchstaben.
var fs = require('fs'), path = require('path'), https = require('https');
var ID = /^[A-Za-z0-9][\w.-]{0,150}$/, MAX = 1024 * 1024, SAMMELN_MS = 60, JE_ANFRAGE = 40, GLEICHZEITIG = 4, FEHLT_MS = 24 * 3600e3, NETZ_MS = 5 * 60e3;
// Reihenfolge nach dem eigenen Land: Manche Apps gibt es nur in einem Land (Teleboy TV: Schweiz)
var LAENDER = ['us', 'ch', 'at', 'de', 'gb', 'fr'];
// Apples eigene Apps heissen auf dem Apple TV anders als im Verzeichnis
var ANDERS = { 'com.apple.TVMusic': 'com.apple.Music', 'com.apple.TVWatchList': 'com.apple.tv', 'com.apple.TVPhotos': 'com.apple.mobileslideshow' };

function typ(b) { if (!b || b.length < 8) return null; var h = b.toString('hex', 0, 4); return h === '89504e47' ? 'image/png' : h.slice(0, 6) === 'ffd8ff' ? 'image/jpeg' : null; }
// Bildadresse aus der Antwort: nur https von Apples Bildserver, Groesse 256
function adresse(u) { var m = typeof u === 'string' && /^(https:\/\/[a-z0-9-]+\.mzstatic\.com\/image\/thumb\/[\w\/.%-]+\/)\d+x\d+bb\.(jpg|png)$/.exec(u); return m ? m[1] + '256x256bb.jpg' : null; }
function lade(url, cb) {
  var fertig = false; function ende(e, b) { if (!fertig) { fertig = true; cb(e, b); } }
  var r = https.get(url, function (a) {
    var l = [], n = 0; if (a.statusCode !== 200) { a.resume(); return ende(new Error('HTTP ' + a.statusCode)); }
    a.on('data', function (d) { n += d.length; if (n > MAX) { r.abort(); return ende(new Error('zu gross')); } l.push(d); });
    a.on('end', function () { ende(null, Buffer.concat(l)); }); a.on('error', ende);
  });
  r.setTimeout(8000, function () { r.abort(); ende(new Error('Zeitlimit')); }); r.on('error', ende);
}
// o: dir, log, land() -> 'de', lade (Test)
function Bilder(o) { this.o = o; this.lade = o.lade || lade; this.warten = {}; this.neu = []; this.fehlt = {}; this.schlange = []; this.laufen = 0; this.uhr = null; }
// Erstes lesbares Bild aus der Liste des LG. cb(Fehler, Daten, Typ)
Bilder.prototype.lg = function (dateien, cb) {
  var l = (dateien || []).filter(function (d) { return typeof d === 'string' && d[0] === '/'; });
  (function naechste() {
    var d = l.shift(); if (!d) return cb(new Error('kein Bild'));
    fs.stat(d, function (e, s) { if (e || !s.isFile() || s.size > MAX) return naechste(); fs.readFile(d, function (e2, b) { var t = !e2 && typ(b); if (t) cb(null, b, t); else naechste(); }); });
  })();
};
Bilder.prototype.datei = function (id) { return path.join(this.o.dir, id + '.bild'); };
Bilder.prototype.atv = function (id, cb) {
  var self = this; if (!ID.test(id)) return cb(new Error('Kennung ungueltig'));
  fs.readFile(this.datei(id), function (e, b) {
    var t = !e && typ(b); if (t) return cb(null, b, t);
    if (self.fehlt[id] > Date.now()) return cb(new Error('kein Bild'));
    if (self.warten[id]) return self.warten[id].push(cb);
    self.warten[id] = [cb]; self.neu.push(id);
    if (!self.uhr) self.uhr = setTimeout(function () { self.uhr = null; self.frage(); }, SAMMELN_MS);
  });
};
Bilder.prototype.fertig = function (id, e, b, sperre) {
  var w = this.warten[id] || []; delete this.warten[id]; if (e) this.fehlt[id] = Date.now() + sperre;
  w.forEach(function (cb) { cb(e, b, e ? null : typ(b)); });
};
// Alle gesammelten Kennungen in einer Anfrage; was es im eigenen Land nicht gibt, der Reihe nach in LAENDER
Bilder.prototype.frage = function () {
  var self = this, ids = this.neu.splice(0, JE_ANFRAGE), land = this.o.land() || 'us'; if (!ids.length) return;
  var folge = [land].concat(LAENDER.filter(function (l) { return l !== land; }));
  function runde(offen, n) {
    self.lade('https://itunes.apple.com/lookup?country=' + folge[n] + '&bundleId=' + offen.map(function (id) { return ANDERS[id] || id; }).join(','), function (e, b) {
      var u = {}, rest; if (!e) try { JSON.parse(b.toString()).results.forEach(function (r) { u[r.bundleId] = adresse(r.artworkUrl100); }); } catch (x) { e = new Error('Antwort unlesbar'); }
      if (e) { self.o.log('[bilder]', e.message); return offen.forEach(function (id) { self.fertig(id, e, null, NETZ_MS); }); }
      rest = offen.filter(function (id) { var a = u[ANDERS[id] || id]; if (a) self.schlange.push([id, a]); return !a; }); self.hole();
      if (rest.length && n + 1 < folge.length) return runde(rest, n + 1);
      rest.forEach(function (id) { self.fertig(id, new Error('kein Bild'), null, FEHLT_MS); });
    });
  }
  runde(ids, 0); if (this.neu.length) this.frage();
};
Bilder.prototype.hole = function () {
  var self = this; if (this.laufen >= GLEICHZEITIG || !this.schlange.length) return;
  var s = this.schlange.shift(), id = s[0]; this.laufen++;
  this.lade(s[1], function (e, b) {
    self.laufen--; if (!e && !typ(b)) e = new Error('kein Bild');
    if (!e) try { if (!fs.existsSync(self.o.dir)) fs.mkdirSync(self.o.dir); fs.writeFileSync(self.datei(id) + '.neu', b); fs.renameSync(self.datei(id) + '.neu', self.datei(id)); } catch (x) { self.o.log('[bilder]', x.message); }
    self.fertig(id, e, b, NETZ_MS); self.hole();
  });
  this.hole();
};
module.exports = { Bilder: Bilder, adresse: adresse, typ: typ };
