'use strict';
// Infrarot der Siri Remote (ab 2. Gen.): War sie frueher an einem Apple TV, sendet sie Lauter, Leiser und Stumm auch selbst per Infrarot. Der LG bekommt
// dann jeden Druck doppelt. Abschalten und Einschalten schreibt der Filter (hcifilter.c, Punkt 8) in die Remote, nur auf Wunsch, nie von selbst.
// Lesen laesst sich ihr Stand nicht, darum merkt infrarot.json neben dem Daemon, was zuletzt gelungen ist: aus, an, fehlt (kann es nicht).
var M = require('./i18n').M, fs = require('fs'), ADR = /^([0-9a-f]{2}:){5}[0-9a-f]{2}$/, TASTEN = ['02', '04', '80'], TASTEN1 = ['02', '04'];
// 1. Gen. (schwarz): UNGEPRUEFT und darum aus. Datei infrarot-gen1 neben dem Daemon schaltet es zum Testen frei, siehe docs/infrarot.md. Sie hat kein Stumm
// o: file, log, addrs(), gen1(a), frei1() (optional) -> 1. Gen. freigegeben, sende(zeile) -> false ohne Filter, frist (Test)
function Infrarot(o) {
  this.o = o; this.d = {}; this.auftrag = null; var self = this;
  try { var d = JSON.parse(fs.readFileSync(o.file, 'utf8')); Object.keys(d).forEach(function (a) { if (ADR.test(a) && /^(aus|an|fehlt)$/.test(d[a])) self.d[a] = d[a]; }); } catch (e) { if (e.code !== 'ENOENT') o.log('[infrarot]', e.message); }
}
Infrarot.prototype.geht = function (a) { return !this.o.gen1(a) || !!this.o.frei1 && this.o.frei1(); };
// aus, an, fehlt oder null = unbekannt
Infrarot.prototype.stand = function (a) { return Object.prototype.hasOwnProperty.call(this.d, a) ? this.d[a] : null; };
Infrarot.prototype.merke = function (a, w) {
  if (this.stand(a) === w) return; if (w) this.d[a] = w; else delete this.d[a];
  try { fs.writeFileSync(this.o.file + '.neu', JSON.stringify(this.d)); fs.renameSync(this.o.file + '.neu', this.o.file); } catch (e) { this.o.log('[infrarot]', e.message); }
};
Infrarot.prototype.vergiss = function (a) { this.merke(a, null); };
// Wirft bei falschen Angaben, sonst cb(Fehlertext oder null)
Infrarot.prototype.schalte = function (a, an, cb) {
  if (typeof an !== 'boolean') throw new Error(M('Angabe fehlt'));
  if (this.o.addrs().indexOf(a) < 0) throw new Error(M('Diese Remote ist nicht gekoppelt'));
  if (!this.geht(a)) throw new Error(M('Diese Remote kann das nicht'));
  if (this.auftrag) throw new Error(M('Das l\u00e4uft gerade schon'));
  this.auftrag = { a: a, an: an, cb: cb, geschrieben: false, l: (this.o.gen1(a) ? TASTEN1 : TASTEN).map(function (t) { return 'I ' + (an ? 'an ' : 'aus ') + t; }).concat('I speichern') }; this.weiter();
};
Infrarot.prototype.weiter = function () {
  var self = this, t = this.auftrag; clearTimeout(this.uhr);
  if (!t.l.length) return this.fertig(null);
  this.uhr = setTimeout(function () { self.fertig(M('Die Remote hat nicht geantwortet, versuche es noch einmal')); }, this.o.frist || 30000);
  if (this.o.sende(t.l[0] + ' ' + t.a) === false) this.fertig(M('Bluetooth antwortet gerade nicht, versuche es gleich noch einmal'));
};
// Antwort des Filters: ohne das "I <handle>" davor
Infrarot.prototype.zeile = function (x) {
  var t = this.auftrag; if (!t || x.indexOf('ENDE ') !== 0) return;
  if (x === 'ENDE angenommen') { t.geschrieben = true; t.l.shift(); return this.weiter(); }
  this.o.log('[infrarot]', t.a.slice(-5), x.slice(5));
  if (/^ENDE kein Kanal/.test(x)) { this.merke(t.a, 'fehlt'); return this.fertig(M('Diese Remote kann das nicht')); }
  this.fertig(/^ENDE keine Siri Remote/.test(x) ? M('Dr\u00fccke eine Taste auf der Remote und versuche es dann noch einmal') : M('Die Remote hat nicht geantwortet, versuche es noch einmal'));
};
Infrarot.prototype.fertig = function (fehler) {
  var t = this.auftrag; this.auftrag = null; clearTimeout(this.uhr);
  if (!fehler) { this.merke(t.a, t.an ? 'an' : 'aus'); this.o.log('[infrarot]', t.a.slice(-5), t.an ? 'eingeschaltet' : 'abgeschaltet'); }
  else if (t.geschrieben) this.merke(t.a, null); // nur ein Teil ist umgestellt
  t.cb(fehler);
};
module.exports = { Infrarot: Infrarot };
