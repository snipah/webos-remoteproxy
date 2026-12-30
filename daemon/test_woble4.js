'use strict';
// webOS 4: Der LG bleibt in Active Standby wach. Nach der Sperre bleibt die Remote verbunden, und jede Taste schaltet ihn ein (woble.js, oeffne)
var assert = require('assert'), Arm = require('./woble').Arm, A = '60:be:c4:00:00:01', TASTE = { name: 'Up', down: true };
function neu(immer, zeit) {
  var x = { ein: 0, log: [], weg: 0, uhr: new Date(2026, 11, 28, 23, 0), zeit: zeit }, da = false;
  x.arm = new Arm({ immer: immer, log: function () { x.log.push([].join.call(arguments, ' ')); }, hci: function (p, cb) { if (p.ocf === 6) x.weg++; if (Array.isArray(p) && p.length === 3) x.leer = (x.leer || 0) + 1; setTimeout(cb, 0, null); },
    halten: '/tmp/siriremote-test-halten4', delay: 5, wach: 40, such: 80, nach: 20, takt: 50, handle: function () { return da ? '200' : null; }, ein: function () { x.ein++; }, pausezeit: function () { return x.zeit; }, uhr: function () { return x.uhr; } });
  x.arm.addrs = [A];
  x.link = function (an) { da = an; x.arm.link({ socket: true, connected: an, address: A, gen: 2 }); };
  x.aus = function () { x.arm.power('Active', 'Request Active Standby'); x.arm.power('Active Standby'); };
  x.hat = function (t) { return x.log.filter(function (l) { return l.indexOf(t) >= 0; }).length; };
  x.arm.power('Active'); x.link(true); x.aus(); return x;
}
function warte(ms) { return new Promise(function (ok) { setTimeout(ok, ms); }); }
var Z = { von: 180, bis: 480 }, a = neu(true, Z), b = neu(false, Z), c = neu(true, null), d = neu(true, Z), e = neu(true, Z), alle = [a, b, c, d, e];
// Rechnung: 3 bis 8 Uhr, LG schaltet eine Minute frueher um
a.uhr = new Date(2026, 11, 29, 2, 49); assert.strictEqual(a.arm.bisPause(), 10); a.uhr = new Date(2026, 11, 29, 2, 59); assert.strictEqual(a.arm.bisPause(), 0);
a.uhr = new Date(2026, 11, 29, 7, 59); assert.strictEqual(a.arm.bisPause(), 0); a.uhr = new Date(2026, 11, 29, 8, 0); assert(a.arm.bisPause() > 1000);
a.zeit = { von: 60, bis: 60 }; assert.strictEqual(a.arm.bisPause(), 0, 'gleich: immer'); a.zeit = Z; a.uhr = new Date(2026, 11, 28, 23, 0);
d.uhr = new Date(2026, 11, 29, 4, 0); // im Fenster ausgeschaltet
warte(90).then(function () { alle.forEach(function (x) { x.link(false); }); return warte(1300); }).then(function () {
  assert(a.arm.bereit); assert(!b.arm.bereit, 'nur webOS 4'); assert(c.arm.bereit, 'Fenster unbekannt'); assert(!d.arm.bereit, 'im Fenster bleibt sie gesperrt');
  a.link(true); c.link(true); e.link(true); return warte(300); // verbindet sich von selbst
}).then(function () {
  assert.strictEqual(a.ein, 0, 'Verbinden allein schaltet nicht ein'); assert.strictEqual(a.weg, 1, 'bleibt verbunden');
  assert(a.arm.taste(TASTE)); assert(a.arm.taste(TASTE)); assert.strictEqual(a.ein, 1, 'Taste schaltet ein, einmal'); a.arm.power('Active'); assert(!a.arm.zu && !a.arm.bereit); assert(!a.arm.taste(TASTE), 'an: Tasten gehen an den LG');
  assert(b.arm.taste(TASTE)); assert.strictEqual(b.ein, 0);
  // Tiefschlaf ohne Vorwarnung: Filter weg
  c.leer = 0; c.arm.power('Active Standby', 'Request Suspend'); assert.strictEqual(c.leer, 3); assert(!c.arm.bereit); c.arm.power('Active Standby', 'Prepare Power Off'); c.arm.power('Reboot'); assert(c.arm.zu, 'Selbstneustart ist kein Einschalten');
  // Fenster naht: trennen, gesperrt bleiben, danach wieder zulassen
  e.uhr = new Date(2026, 11, 29, 2, 56); return warte(300);
}).then(function () { assert.strictEqual(e.hat('schlaeft gleich'), 1); assert.strictEqual(e.weg, 2, 'getrennt'); assert(!e.arm.bereit); e.link(false); return warte(1300); }).then(function () {
  assert(!e.arm.bereit); e.uhr = new Date(2026, 11, 29, 8, 1); d.uhr = e.uhr; return warte(400);
}).then(function () { assert(e.arm.bereit && d.arm.bereit, 'nach dem Fenster'); e.link(true); e.arm.taste(TASTE); assert.strictEqual(e.ein, 1); console.log('OK Einschalten webOS 4'); process.exit(0); })
  .catch(function (err) { console.error(err); process.exit(1); });
