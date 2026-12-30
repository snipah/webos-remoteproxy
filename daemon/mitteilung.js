'use strict';
// Mitteilungen aus Home Assistant mit bis zu vier Aktionen. Erst kommt nur ein Hinweis, die Remote steuert weiter den Film. Die Siri-Taste oeffnet die Aktionen, die Wahl geht als Ereignis zurueck.
// Aussehen (Einstellung mitteilungen.design): 'siri' und 'ha' zeichnet die Seite des eigenen Menues (siriremote.menu), 'lg' sind Hinweis und Dialog des LG. Meldet die Seite sich nicht, springt 'lg' ein.
// Titel, Text und Aktionen stehen nie im Log.
var crypto = require('crypto'), APP = require('./eigenmenue').APP, icons = require('./icons'), TX = require('./i18n').T;
var LAUNCH = 'luna://com.webos.applicationManager/launch', TOAST = 'luna://com.webos.notification/createToast', ALERT = 'luna://com.webos.notification/createAlert', ZU = 'luna://com.webos.notification/closeAlert';
var EREIGNIS = 'esphome.siri_remote_mitteilung', SCHLIESST = ['BACK', 'EXIT', 'HOME', 'QMENU', 'POWER'], AKTIONEN = 4, WARTEN = 10;
var ZEIT = { da: 2500, offen: 60000, pause: 700, wieder: 1000, alt: 600000, weiter: 150, nach: 700 };
// Tasten, die die Seite bekommt, solange nur der Hinweis zu sehen ist: Der Film soll sie haben
var CODES = { 13: 'ENTER', 37: 'LEFT', 38: 'UP', 39: 'RIGHT', 40: 'DOWN', 461: 'BACK', 415: 'PLAY', 19: 'PAUSE' };

function zeile(s, n) { return String(s === undefined || s === null ? '' : s).replace(/[\u0000-\u001f\u007f]+/g, ' ').trim().slice(0, n); }
// LGs Dialog deutet HTML
function roh(s) { return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;'); }
// 'KENNUNG|Text' oder nur 'Text', dann ist der Text die Kennung
function aktion(s) { var t = zeile(s, 120), i = t.indexOf('|'), a = i > 0 ? { id: t.slice(0, i).trim(), titel: t.slice(i + 1).trim().slice(0, 40) } : { id: t, titel: t.slice(0, 40) }; return a.id && a.titel ? a : null; }

// o: log, luna, port, konf() -> { an, design, dauer (s) }, darf() -> LG ist an, frei() -> nichts anderes liegt ueber dem Bild, farbe(), sende(Taste an den LG), melde(Ereignis, Daten) -> bool, geaendert(); fuer Tests: zeit
function Mitteilung(o) { this.o = o; this.Z = Object.assign({}, ZEIT, o.zeit); this.m = null; this.liste = []; this.eigen = {}; this.uhr = null; }
// Zu sehen oder noch zu beantworten
Mitteilung.prototype.aktiv = function () { return !!this.m; };
Mitteilung.prototype.offen = function () { return !!this.m && this.m.phase === 'offen'; };
// Unser Fenster liegt ueber dem Bild, soll aber keine Tasten bekommen
Mitteilung.prototype.nurHinweis = function () { return !!this.m && this.m.phase === 'hinweis' && !!this.m.seite; };
// x: { titel, text, aktionen: [...], symbol (Name aus icons.js), kennung, sekunden, probe }. Gleiche Kennung ersetzt. false = wird nicht gezeigt
Mitteilung.prototype.neu = function (x) {
  var c = this.o.konf(), n = { titel: zeile(x.titel, 80), text: zeile(x.text, 300), kennung: zeile(x.kennung, 80), aktionen: (x.aktionen || []).map(aktion).filter(Boolean).slice(0, AKTIONEN), symbol: '', probe: !!x.probe, t: Date.now() };
  n.dauer = Math.min(300, Math.max(5, Math.round(Number(x.sekunden)) || c.dauer)) * 1000; if (!n.titel) { n.titel = n.text; n.text = ''; } if (!n.titel) return false;
  n.symbol = icons.pfad(/^[a-z]+$/.test(x.symbol || '') ? x.symbol : 'glocke') || icons.pfad('glocke');
  if (n.kennung) this.weg(n.kennung, 'ersetzt');
  if (!this.o.darf() || !c.an && !n.probe) { this.o.log('[mitteilung] nicht gezeigt,', c.an ? 'der LG ist aus' : 'ausgeschaltet'); this.sag(n, 'nicht_gezeigt'); return false; }
  if (this.liste.length >= WARTEN) this.sag(this.liste.shift(), 'nicht_gezeigt');
  this.liste.push(n); this.naechste(); return true;
};
Mitteilung.prototype.weg = function (kennung, ergebnis) {
  var self = this; kennung = zeile(kennung, 80); if (!kennung) return;
  this.liste = this.liste.filter(function (n) { if (n.kennung !== kennung) return true; self.sag(n, ergebnis || 'entfernt'); return false; });
  if (this.m && this.m.n.kennung === kennung) this.ende(ergebnis || 'entfernt');
};
Mitteilung.prototype.spaeter = function (ms) { var self = this; clearTimeout(this.uhr); this.uhr = setTimeout(function () { self.naechste(); }, ms); };
Mitteilung.prototype.naechste = function () {
  var n, self = this; if (this.m || !this.liste.length) return;
  while (this.liste.length && Date.now() - this.liste[0].t > this.Z.alt) this.sag(this.liste.shift(), 'nicht_gezeigt');
  if (!this.liste.length) return; if (!this.o.frei()) return this.spaeter(this.Z.wieder);
  n = this.liste.shift(); clearTimeout(this.uhr);
  var m = this.m = { n: n, token: crypto.randomBytes(12).toString('hex'), phase: 'hinweis', seite: null, lg: this.o.konf().design === 'lg', alert: null, marken: {} };
  this.o.log('[mitteilung]', n.probe ? 'Probe,' : 'zeigen,', n.aktionen.length, 'Aktionen'); this.frist(n.dauer);
  if (m.lg) this.toast(m); else this.starte(m); this.geaendert();
};
Mitteilung.prototype.geaendert = function () { if (this.o.geaendert) this.o.geaendert(); };
Mitteilung.prototype.frist = function (ms) { var self = this, m = this.m; clearTimeout(m.tEnde); m.tEnde = setTimeout(function () { if (self.m === m) self.ende('abgelaufen'); }, ms); };
Mitteilung.prototype.starte = function (m) {
  var self = this, n = m.n, los = Date.now(); clearTimeout(m.tDa); m.los = los;
  function nein(warum) { if (self.m !== m || m.seite || m.lg) return; self.o.log('[mitteilung] Ansicht geht nicht auf:', warum); m.lg = true; if (m.phase === 'offen') self.dialog(m); else self.toast(m); }
  m.tDa = setTimeout(function () { nein('keine Meldung'); }, this.Z.da);
  this.o.luna(LAUNCH, { id: APP, params: { mitteilung: true, token: m.token, port: this.o.port, ton: this.o.farbe(), design: this.o.konf().design, groesse: this.o.konf().groesse, titel: n.titel, text: n.text, symbol: n.symbol, aktionen: n.aktionen.map(function (a) { return a.titel; }),
    tipp: n.aktionen.length ? TX('Siri-Taste: Aktionen') : '', von: 'Home Assistant \u00b7 ' + TX('jetzt'), offen: m.phase === 'offen' } }, function (r) { if (!r.returnValue) nein(r.errorText || 'Start'); });
};
Mitteilung.prototype.toast = function (m) {
  var n = m.n, t = n.titel + (n.aktionen.length ? ' \u00b7 ' + TX('Siri-Taste: Aktionen') : n.text ? ': ' + n.text : ''), self = this;
  this.o.luna(TOAST, { sourceId: 'siriremote', message: roh(t) }, function (r) { if (!r.returnValue) self.o.log('[mitteilung] Hinweis', r.errorText || ''); });
};
// LGs Knoepfe koennen nur Dienste des LG rufen: Sie oeffnen einen zweiten Dialog mit einer Zufallsmarke, den onAlert sieht und schliesst (wie freigabe.js)
Mitteilung.prototype.dialog = function (m) {
  var self = this, n = m.n; m.marken = {};
  this.o.luna(ALERT, { message: '<b>' + roh(n.titel) + '</b>' + (n.text ? '<br>' + roh(n.text) : ''), modal: false, buttons: n.aktionen.map(function (a, i) {
    var k = 'Siri Remote ' + crypto.randomBytes(8).toString('hex'); m.marken[k] = i; return { label: a.titel, onclick: ALERT, params: { message: k, modal: false, buttons: [{ label: 'OK' }] } }; }) }, function (r) {
    if (!r.returnValue || !r.alertId) { self.o.log('[mitteilung] Dialog', r.errorText || ''); if (self.m === m) self.ende('nicht_gezeigt'); return; }
    if (self.m !== m) self.o.luna(ZU, { alertId: r.alertId }, function () {}); else m.alert = r.alertId;
  });
};
Mitteilung.prototype.onAlert = function (x) {
  var m = this.m, i = x.alertInfo; if (!m || !i || !i.alertId || !Object.prototype.hasOwnProperty.call(m.marken, i.message)) return;
  this.o.luna(ZU, { alertId: i.alertId }, function () {}); this.waehle(m.marken[i.message]);
};
Mitteilung.prototype.waehle = function (i) { var m = this.m; if (m && m.phase === 'offen' && m.n.aktionen[i]) this.ende('aktion', m.n.aktionen[i]); };
Mitteilung.prototype.oeffne = function () {
  var m = this.m; if (!m || m.phase !== 'hinweis' || !m.n.aktionen.length) return; m.phase = 'offen'; this.frist(this.Z.offen); this.o.log('[mitteilung] geoeffnet');
  if (m.lg) this.dialog(m); else if (m.seite) this.schreib(m, { offen: true }); else this.starte(m); this.geaendert();
};
Mitteilung.prototype.schreib = function (m, x) { if (m.seite) m.seite.write('data: ' + JSON.stringify(x) + '\n\n'); };
// ergebnis: aktion, geschlossen, abgelaufen, ersetzt, entfernt, nicht_gezeigt
Mitteilung.prototype.sag = function (n, ergebnis, a) {
  if (n.probe) { if (a) this.o.luna(TOAST, { sourceId: 'siriremote', message: roh(TX('Gew\u00e4hlt: {0}', a.titel)) }, function () {}); return; }
  if (!this.o.melde(EREIGNIS, { kennung: n.kennung, ergebnis: ergebnis, aktion: a ? a.id : '', titel: n.titel })) this.o.log('[mitteilung] Home Assistant ist nicht verbunden, Ergebnis verloren');
};
Mitteilung.prototype.schliesse = function (m) {
  [m.tEnde, m.tDa, m.tTaste, m.tNach].forEach(clearTimeout); this.m = null; if (m.alert) this.o.luna(ZU, { alertId: m.alert }, function () {});
  if (m.seite) { this.schreib(m, { zu: true }); m.seite.end(); m.seite = null; } this.geaendert();
};
Mitteilung.prototype.ende = function (ergebnis, a) { var m = this.m; if (!m) return; this.schliesse(m); this.o.log('[mitteilung] beendet:', ergebnis); this.sag(m.n, ergebnis, a); this.spaeter(this.Z.pause); };
// Die Klingel geht vor: danach noch einmal zeigen
Mitteilung.prototype.unterbrich = function () { var m = this.m; if (!m) return; this.schliesse(m); this.o.log('[mitteilung] unterbrochen'); this.liste.unshift(m.n); this.spaeter(this.Z.wieder); };
// LG geht aus
Mitteilung.prototype.aus = function () { var self = this, l = this.liste; this.liste = []; if (this.m) this.ende('nicht_gezeigt'); l.forEach(function (n) { self.sag(n, 'nicht_gezeigt'); }); };

// Verbindung der Seite (Server-Sent Events). false = Token gilt nicht
Mitteilung.prototype.verbinde = function (token, res) {
  var m = this.m, self = this; if (!m || m.token !== token || m.seite || m.lg) return false; clearTimeout(m.tDa); this.o.log('[mitteilung] offen nach ' + (Date.now() - m.los) + ' ms');
  res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store', 'Access-Control-Allow-Origin': '*' }); m.seite = res; this.schreib(m, { offen: m.phase === 'offen' });
  // Ansicht weg: Der Hinweis bleibt bis zum Ablauf beantwortbar, die offenen Aktionen nicht.
  // Bei OK schickt die Seite die Wahl und schliesst sich sofort. Das Ende der Verbindung kann vor der Wahl ankommen, darum noch kurz warten
  res.on('close', function () { if (m.seite !== res) return; m.seite = null; if (self.m !== m) return; if (m.phase === 'offen') m.tNach = setTimeout(function () { if (self.m === m) self.ende('geschlossen'); }, self.Z.nach); else self.geaendert(); });
  this.geaendert(); return true;
};
// Meldung der Seite { token, was: wahl | zu | taste, i }
Mitteilung.prototype.meldung = function (x) {
  var m = this.m, self = this; if (!m || !x || x.token !== m.token) return false;
  if (x.was === 'wahl') this.waehle(x.i); else if (x.was === 'zu') { if (m.phase === 'offen') this.ende('geschlossen'); }
  else if (x.was === 'taste' && m.phase === 'hinweis' && Object.prototype.hasOwnProperty.call(CODES, x.i)) { clearTimeout(m.tTaste); m.tTaste = setTimeout(function () { if (self.m === m && m.phase === 'hinweis') self.o.sende(CODES[x.i]); }, this.Z.weiter); } // erst muss das Fenster weg sein
  return true;
};
Mitteilung.prototype.onKey = function (k) { if (this.offen() && SCHLIESST.indexOf(k) >= 0 && (k !== 'BACK' || this.m.lg)) this.ende('geschlossen'); };
// true = die Taste gehoert der Mitteilung. Ein Druck von vorher geht seinen alten Weg zu Ende
Mitteilung.prototype.taste = function (addr, name, down) {
  var m = this.m; if (name !== 'Siri') return false;
  if (!down) { if (!this.eigen[addr]) return false; delete this.eigen[addr]; return true; }
  if (!m || !m.n.aktionen.length) return false; this.eigen[addr] = true; this.oeffne(); return true;
};
module.exports = { Mitteilung: Mitteilung, EREIGNIS: EREIGNIS, CODES: CODES };
