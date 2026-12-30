'use strict';
// Mitteilungen aus Home Assistant: Hinweis, Siri-Taste, Wahl, Warteschlange, LGs Dialog als Ersatz, Einstellungen, Nummern im ESPHome-Protokoll
var assert = require('assert'), http = require('http'), M = require('./mitteilung'), E = require('./esphome'), S = require('./settings'), keys = require('./lgkeys');
function wait(ms) { return new Promise(function (r) { setTimeout(r, ms); }); }
function ja() { return true; } var A = 'a', C = { an: true, design: 'siri', dauer: 20, groesse: 3 };
assert.deepStrictEqual(S.check({}, ja).mitteilungen, C); assert.deepStrictEqual(S.check({ mitteilungen: { an: false, design: 'ha', dauer: 60, groesse: 1 } }, ja).mitteilungen, { an: false, design: 'ha', dauer: 60, groesse: 1 });
[{ design: 'x' }, { dauer: 1 }, { groesse: 0 }, { groesse: 4 }, { groesse: '2' }, { an: 1 }, null].forEach(function (x) { assert.throws(function () { S.check({ mitteilungen: x }, ja); }); });
Object.keys(M.CODES).forEach(function (k) { assert(keys.ALLOWED.indexOf(M.CODES[k]) >= 0); });
(async function () {
  var luna = [], ev = [], tasten = [], an = true, frei = true, konf = Object.assign({}, C), logs = [], toastOk = true;
  function neu() { luna = []; ev = []; tasten = []; return new M.Mitteilung({ log: function () { logs.push([].join.call(arguments, ' ')); }, luna: function (u, p, cb) { luna.push([u.split('/').pop(), p]); cb({ returnValue: true, alertId: 'x' + luna.length }); }, port: 1, konf: function () { return konf; }, darf: function () { return an; }, frei: function () { return frei; }, farbe: function () { return ''; },
    sende: function (k) { tasten.push(k); }, melde: function (n, d) { assert.strictEqual(n, 'esphome.siri_remote_mitteilung'); ev.push(d); return true; }, zeit: { da: 80, pause: 20, wieder: 20, weiter: 5, offen: 300, nach: 60 } }); }
  var m = neu(), web = http.createServer(function (q, r) { if (!m.verbinde(q.url.slice(1), r)) { r.writeHead(403); r.end(); } }); await new Promise(function (r) { web.listen(0, '127.0.0.1', r); });
  function seite() { return new Promise(function (ok) { var t = luna.filter(function (l) { return l[1].params && l[1].params.mitteilung; }).pop()[1].params.token; var q = http.get({ host: '127.0.0.1', port: web.address().port, path: '/' + t, agent: false }, function (r) { var p = { code: r.statusCode, l: [], token: t, zu: function () { q.abort(); } }; r.on('data', function (d) { String(d).split('\n\n').filter(Boolean).forEach(function (x) { p.l.push(JSON.parse(x.slice(6))); }); }); r.on('error', function () {}); ok(p); }); q.on('error', function () {}); }); }
  function letzt() { return ev[ev.length - 1]; }
  var X = { titel: 'Garage <b>', text: 'offen', kennung: 'g', aktionen: ['ZU|Garage zu', 'Lassen', '', '|x', 'c', 'd', 'e'], symbol: 'haus' };
  // Weg bis zur Wahl
  assert.strictEqual(m.taste(A, 'Siri', true), false, 'ohne Mitteilung gehoert Siri den anderen'); assert(m.neu(X)); var p = luna[0][1].params; assert.strictEqual(p.aktionen.length, 4); assert.deepStrictEqual(p.aktionen.slice(0, 2), ['Garage zu', 'Lassen']); assert(p.symbol && !p.offen && p.design === 'siri' && p.groesse === 3);
  assert(!m.nurHinweis(), 'erst mit der Ansicht'); var s = await seite(); await wait(20); assert.deepStrictEqual(s.l, [{ offen: false }]); assert(m.nurHinweis() && !m.offen());
  m.meldung({ token: s.token, was: 'wahl', i: 0 }); assert(m.aktiv(), 'ohne Oeffnen keine Wahl'); assert.strictEqual(m.meldung({ token: 'x', was: 'wahl', i: 0 }), false);
  assert.strictEqual(m.taste(A, 'Select', true), false); assert.strictEqual(m.taste(A, 'Siri', false), false, 'Druck von vorher'); assert(m.taste(A, 'Siri', true)); assert(m.offen() && !m.nurHinweis()); assert(m.taste(A, 'Siri', false)); await wait(20); assert.deepStrictEqual(s.l[1], { offen: true });
  m.meldung({ token: s.token, was: 'wahl', i: 9 }); assert(m.aktiv()); m.meldung({ token: s.token, was: 'wahl', i: 0 }); assert.deepStrictEqual(letzt(), { kennung: 'g', ergebnis: 'aktion', aktion: 'ZU', titel: 'Garage <b>' }); await wait(20); assert(s.l[2].zu && ev.length === 1 && !m.aktiv());
  // Hinweis ohne Ansicht bleibt beantwortbar, Taste geht an den Film
  m = neu(); m.neu(X); s = await seite(); m.meldung({ token: s.token, was: 'taste', i: 39 }); m.meldung({ token: s.token, was: 'taste', i: 999 }); s.zu(); await wait(30); assert.deepStrictEqual(tasten, ['RIGHT']); assert(m.aktiv() && !m.nurHinweis()); m.taste(A, 'Siri', true); assert.strictEqual(luna.length, 2); assert.strictEqual(luna[1][1].params.offen, true);
  s = await seite(); await wait(20); assert.deepStrictEqual(s.l, [{ offen: true }]); s.zu(); await wait(20); assert(m.aktiv(), 'wartet noch auf eine Wahl'); await wait(80); assert.strictEqual(letzt().ergebnis, 'geschlossen');
  // OK: Das Ende der Verbindung kommt vor der Wahl an (C9, 29.12.2026)
  m = neu(); m.neu(X); s = await seite(); m.taste(A, 'Siri', true); s.zu(); await wait(20); assert(m.meldung({ token: s.token, was: 'wahl', i: 1 })); await wait(80); assert.deepStrictEqual(ev.map(function (e) { return e.ergebnis + ':' + e.aktion; }), ['aktion:Lassen']);
  // Seite schweigt: LGs Hinweis und Dialog, Knopf ueber die Marke
  m = neu(); m.neu(X); await wait(120); assert.deepStrictEqual(luna.map(function (l) { return l[0]; }), ['launch', 'createToast']); assert(/Garage &lt;b&gt;/.test(luna[1][1].message)); m.taste(A, 'Siri', true); var d = luna[2]; assert(d[0] === 'createAlert' && d[1].buttons.length === 4 && /&lt;b&gt;/.test(d[1].message));
  m.onAlert({ alertInfo: { alertId: 'q', message: 'fremd' } }); assert(m.aktiv()); m.onAlert({ alertInfo: { alertId: 'q', message: d[1].buttons[1].params.message } }); assert(letzt().aktion === 'Lassen' && luna.filter(function (l) { return l[0] === 'closeAlert'; }).length === 2);
  konf.design = 'lg'; m = neu(); m.neu(X); assert.deepStrictEqual(luna.map(function (l) { return l[0]; }), ['createToast']); m.taste(A, 'Siri', true); m.onKey('LEFT'); assert(m.aktiv()); m.onKey('BACK'); assert.strictEqual(letzt().ergebnis, 'geschlossen'); konf.design = 'siri';
  // Ohne Aktionen gehoert Siri weiter den anderen
  m = neu(); m.neu({ titel: '', text: 'Nur Text' }); assert(luna[0][1].params.titel === 'Nur Text' && luna[0][1].params.tipp === ''); assert.strictEqual(m.taste(A, 'Siri', true), false); m.aus();
  // Reihe, gleiche Kennung ersetzt, entfernen, Klingel geht vor
  m = neu(); frei = false; m.neu(X); m.neu(Object.assign({}, X, { kennung: 'h' })); m.neu(Object.assign({}, X, { titel: 'Neu' })); assert(!luna.length && ev.length === 1 && ev[0].ergebnis === 'ersetzt'); frei = true; await wait(40); assert(m.aktiv() && m.m.n.kennung === 'h'); m.unterbrich(); assert(!m.aktiv()); await wait(40); assert.strictEqual(m.m.n.kennung, 'h');
  m.weg('h'); assert.strictEqual(letzt().ergebnis, 'entfernt'); await wait(40); assert.strictEqual(m.m.n.titel, 'Neu'); for (var i = 0; i < 12; i++) m.neu({ titel: 'v' + i, kennung: 'v' + i }); assert.strictEqual(m.liste.length, 10); m.aus(); assert(!m.aktiv() && !m.liste.length && letzt().ergebnis === 'nicht_gezeigt');
  // Aus, abgeschaltet, Probe, Fristen
  m = neu(); an = false; assert.strictEqual(m.neu(X), false); assert.strictEqual(letzt().ergebnis, 'nicht_gezeigt'); an = true; konf.an = false; assert.strictEqual(m.neu(X), false); assert(m.neu(Object.assign({ probe: true }, X))); m.taste(A, 'Siri', true); m.waehle(0); assert(ev.length === 2 && /Garage zu/.test(luna[luna.length - 1][1].message), 'Probe geht nicht hinaus'); konf.an = true;
  m = neu(); m.neu(X); m.taste(A, 'Siri', true); s = await seite(); await wait(350); assert.strictEqual(letzt().ergebnis, 'abgelaufen');
  assert(!logs.some(function (l) { return /Garage|Lassen|offen,|Neu/.test(l.replace('offen nach', '')); }), 'kein Inhalt im Log'); m.aus(); web.close();
  console.log('OK Mitteilungen'); process.exit();
})().catch(function (e) { console.error(e); process.exit(1); });
