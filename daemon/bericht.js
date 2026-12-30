'use strict';
// Fehlerbericht zum Weitergeben: Zustand, Einstellungen und Protokoll als Text, ohne Namen, Adressen, fremde Apps und (wenn nicht gewuenscht) ohne Tasten.
// Er wird nur angezeigt. Verschickt wird nichts, das macht der Nutzer selbst. Neue Protokollbereiche muessen in BEREICHE stehen, sonst bleibt nur ihr Name uebrig.
var fs = require('fs');
var BEREICHE = ('akku app apps atv atv-apps bild bilder bildton cec companion einrichten einrichtung einstellungen esphome fg freigabe glasshouse haenger hds hidraw homekit i18n klingel koppeln lg mdns menue mitteilung nacht protokoll update ' +
  'remote schlaf siri sperren sprache start tastentest tonweg touch wache weckfilter ziel zugang').split(' ');
var EIGENE = /^(com\.webos\.|com\.palm\.|siriremote|io\.github\.chochb\.|org\.webosbrew\.)/, ALLGEMEIN = /^(apple( ?tv)?|siri.*|lge?\b.*|hdmi ?\d?|home ?assistant|remote|tv)$/i;
var FEHLER = /(?:^|\D |[1-9]\d* )Fehler|fehler|NICHT|geht nicht|nicht m(oe|\u00f6)glich|nicht erreichbar|Timeout|Zeitlimit|E(CONN|HOST|PIPE|IO|NOENT|ACCES)|uncaught|verworfen|unlesbar|LG-Dialog|node beendet|keine Verbindung/;
BEREICHE.push('infrarot');
var MAX = 1500, WORT = 'A-Za-z0-9\u00c0-\u024f';

// bekannt: { remotes: [Adresse], namen: [Text] }
function Maske(bekannt) {
  var self = this; this.zahl = {}; this.wer = {}; this.enden = {};
  (bekannt.remotes || []).forEach(function (a) { a = a.toLowerCase(); self.enden[a.slice(-5)] = self.alias('REMOTE', a); });
  this.namen = (bekannt.namen || []).filter(function (n, i, l) { return typeof n === 'string' && n.trim().length > 2 && !ALLGEMEIN.test(n.trim()) && l.indexOf(n) === i; })
    .sort(function (a, b) { return b.length - a.length; }).map(function (n) { return [new RegExp('(^|[^' + WORT + '])' + n.trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '(?![' + WORT + '])', 'gi'), n.trim().toLowerCase()]; });
}
// Gleicher Wert, gleicher Ersatz: So bleibt lesbar, was zusammengehoert
Maske.prototype.alias = function (art, wert) {
  var k = (art === 'REMOTE' || art === 'GERAET' ? 'mac ' : art + ' ') + wert.toLowerCase();
  if (!this.wer[k]) { this.zahl[art] = (this.zahl[art] || 0) + 1; this.wer[k] = art + '-' + this.zahl[art]; } return this.wer[k];
};
Maske.prototype.app = function (id) { return !id || EIGENE.test(id) ? id : this.alias('APP', id); };
Maske.prototype.text = function (s) {
  var self = this; s = String(s);
  s = s.replace(/\b([a-z][a-z0-9+.-]*):\/\/[^\s"'<>]+/gi, function (u, art) { return /^luna$/i.test(art) ? u : art + '://...'; }).replace(/[\w.+-]+@[\w-]+(\.[\w-]+)+/g, 'MAIL');
  this.namen.forEach(function (n) { s = s.replace(n[0], function (x, vor) { return vor + self.alias('NAME', n[1]); }); });
  return s.replace(/\u201e[^\u201c]*\u201c/g, '\u201e...\u201c')
    .replace(/\b(?:[0-9a-f]{2}[:-]){5}[0-9a-f]{2}\b/gi, function (a) { return self.alias('GERAET', a.replace(/-/g, ':')); })
    .replace(/\b[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}\b/gi, 'KENNUNG').replace(/\b\d{3}-\d{2}-\d{3}\b/g, 'CODE').replace(/\b[0-9a-f]{12,}\b/gi, 'KENNUNG')
    .replace(/(^|[^0-9.])(\d{1,3}(?:\.\d{1,3}){3})(?![0-9.]*\d)/g, function (x, vor, ip) { return vor + (ip === '127.0.0.1' || ip === '0.0.0.0' ? ip : self.alias('IP', ip)); })
    .replace(/\b(?:[0-9a-f]{1,4}:){4,7}[0-9a-f]{1,4}\b|\b[0-9a-f]{1,4}(?::[0-9a-f]{1,4})*::[0-9a-f:]*/gi, function (ip) { return self.alias('IP', ip); })
    .replace(/\b(binary_sensor|input_boolean|input_button|sensor|button|switch|camera|media_player|lock|event|person|device_tracker|assist_satellite|script|scene|light|automation)\.[a-z0-9_]+/g, '$1.ENTITAET');
};
// Eine Protokollzeile, null = weglassen. tasten: Tastendruecke behalten
Maske.prototype.zeile = function (z, tasten) {
  var self = this, m = /^(\S+ )?\[([\w-]+)(:\w+)?\] ?(.*)$/.exec(z), b, t; if (!m) return this.text(z);
  b = m[2]; t = m[4];
  if (b === 'luna') t = t.replace(/^(parse)\b.*/, '$1').replace(/\{.*/, '{...}');
  else if (BEREICHE.indexOf(b) < 0) t = '(ausgelassen)';
  else if (b === 'remote' || b === 'sperren') {
    if (!tasten && / (gedrueckt|losgelassen)/.test(t)) return null;
    t = t.replace(/^([0-9a-f]{2}:[0-9a-f]{2})\b/i, function (e) { return self.enden[e.toLowerCase()] || 'REMOTE'; });
  }
  else if (b === 'touch') { if (!tasten && !/^(an|aus|Mess)/.test(t)) return null; }
  else if (b === 'lg' || b === 'atv') { if (!tasten && /^[A-Z0-9_]+ /.test(t)) { if (/^[A-Z0-9_]+ (gesendet|direkt)$/.test(t)) return null; t = t.replace(/^[A-Z0-9_]+ /, 'Taste '); } }
  else if (b === 'companion') { if (!tasten) t = t.replace(/^[A-Z]+: /, 'Taste: '); }
  else if (b === 'fg') t = this.app(t.trim());
  else if (b === 'ziel') t = t.replace(/^(HDMI \d|LG) (.*)$/, function (x, a, l) { return a + ' ' + l.split(' + ').map(function (i) { return self.app(i); }).join(' + '); });
  else if (b === 'atv-apps') t = t.replace(/^(\S+\.\S+)/, function (i) { return self.alias('APP', i); });
  else if (b === 'start') t = t.replace(/\b(APP|ATV):(\S+)/g, function (x, a, i) { return a + ':' + self.app(i); }).replace(/(\| vorher )(\S+)/, function (x, a, i) { return a + self.app(i); });
  else if (b === 'menue') t = t.replace(/^gewaehlt .*/, 'gewaehlt');
  else if (b === 'hidraw') t = t.replace(/^(neu \S+) .*?([0-9A-F]{4}:[0-9A-F]{8}:[0-9A-F]{8})?( \S*)?$/, '$1 $2');
  else if (b === 'akku') t = t.replace(/^.*?((?::[^:]*)?\d+ %.*)$/, '$1');
  return (m[1] || '') + '[' + b + (m[3] || '') + '] ' + this.text(t);
};
// Nur Schalter, Zahlen und feste Kuerzel; jeder andere Text heisst "(gesetzt)"
Maske.prototype.wert = function (v) {
  var self = this;
  if (Array.isArray(v)) return v.map(function (x) { return self.wert(x); });
  if (v && typeof v === 'object') { var o = {}; Object.keys(v).forEach(function (k) { o[self.text(k)] = self.wert(v[k]); }); return o; }
  if (typeof v !== 'string') return v;
  var a = /^(APP|ATV):(.*)$/.exec(v); if (a) return a[1] + ':' + this.app(a[2]);
  return /^(|[A-Z]{3,10}|(SET|AKT|GLH):\w*|CEC[1-4]?:[A-Z]+|apple|ha|aus|auto|[a-z]{2})$/.test(v) ? v : '(gesetzt)';
};
// Was von der Vorgabe abweicht, je Eintrag
function abweichend(ist, vorgabe) {
  var o = {}; Object.keys(ist).forEach(function (k) {
    var a = ist[k], b = (vorgabe || {})[k]; if (JSON.stringify(a) === JSON.stringify(b)) return;
    o[k] = a && b && typeof a === 'object' && !Array.isArray(a) && typeof b === 'object' ? abweichend(a, b) : a;
  }); return o;
}
// Letzte Zeilen einer Datei, notfalls mit der vorigen (.1) davor
function ende(datei, n, cb) {
  fs.readFile(datei, 'utf8', function (e, neu) {
    var l = e ? [] : neu.split('\n'); if (l.length && !l[l.length - 1]) l.pop(); if (l.length >= n) return cb(l.slice(-n));
    fs.readFile(datei + '.1', 'utf8', function (e2, alt) { var v = e2 ? [] : alt.split('\n'); if (v.length && !v[v.length - 1]) v.pop(); cb(v.concat(l).slice(-n)); });
  });
}
function haeufig(zeilen) {
  var z = {}, l = []; zeilen.forEach(function (x) {
    if (!FEHLER.test(x)) return; var t = x.replace(/^\d\S* /, ''), k = t.replace(/\d+/g, '#'); if (!z[k]) l.push(z[k] = { n: 0 }); z[k].n++; z[k].t = t; z[k].zuletzt = (/^\d\S*/.exec(x) || ['?'])[0];
  });
  return l.sort(function (a, b) { return b.n - a.n; }).slice(0, 25).map(function (x) { return x.n + 'x, zuletzt ' + x.zuletzt + ': ' + x.t; });
}
// o: { bekannt, tasten, kopf: { Name: Wert }, conf, vorgaben, dateien: { daemon, schlaf, filter } }, cb(Text)
function bericht(o, cb) {
  var m = new Maske(o.bekannt), kopf = Object.keys(o.kopf).map(function (k) { return k + ': ' + m.text(o.kopf[k]); });
  // Mit vielen Tasten dazwischen reichen MAX Zeilen nicht weit zurueck, darum mehr lesen und danach kuerzen
  ende(o.dateien.daemon, MAX * 6, function (d) { ende(o.dateien.schlaf, 60, function (s) { ende(o.dateien.filter, 200, function (f) {
    var weg = 0, z = []; for (var i = d.length - 1; i >= 0 && z.length < MAX; i--) { var x = m.zeile(d[i], o.tasten); if (x === null) weg++; else z.push(x); } z.reverse();
    function teil(t, l) { return ['', '== ' + t + ' =='].concat(l.length ? l : ['(leer)']); }
    cb(['RemoteProxy, Fehlerbericht'].concat(kopf, teil('Einstellungen, die von der Vorgabe abweichen', JSON.stringify(m.wert(abweichend(o.conf, o.vorgaben)), null, 1).split('\n')),
      teil('Auffaelliges, haeufigstes zuerst', haeufig(z)), teil('Protokoll' + (weg ? ' (' + weg + ' Zeilen zu Tasten und Wischen ausgelassen)' : ''), z),
      teil('Einschalten (schlaf.log)', s.map(function (x) { return m.text(x); })), teil('Bluetooth-Filter', f.map(function (x) { return m.text(x); }))).join('\n') + '\n');
  }); }); });
}
module.exports = { bericht: bericht, ende: ende, Maske: Maske, abweichend: abweichend, FEHLER: FEHLER, MAX: MAX };
