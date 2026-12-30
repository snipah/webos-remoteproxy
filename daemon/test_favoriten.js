'use strict';
// Favoriten: Einstellungen, Kacheln an die Seite, Wechsel zwischen Shortcuts und Favoriten, Rueckfall, Logos
var assert = require('assert'), fs = require('fs'), os = require('os'), path = require('path'), S = require('./settings'), Q = require('./quickmenu'), E = require('./eigenmenue'), B = require('./bilder');
var A = '02:00:00:00:00:01', y = function () { return true; }, wait = function (ms) { return new Promise(function (r) { setTimeout(r, ms); }); };
// Einstellungen
assert.deepStrictEqual(S.DEFAULTS.fav, []); assert.strictEqual(S.DEFAULTS.keys['Siri.double'], 'FAV');
var r = {}; r[A] = { fav: ['ATV:com.b'] }; var c = S.check({ fav: ['APP:com.a', 'ATV:com.b', 'APP:com.a'], remotes: r }, y);
assert.deepStrictEqual(c.fav, ['APP:com.a', 'ATV:com.b'], 'doppelte fallen weg'); assert.deepStrictEqual(S.fuer(c, A).fav, ['ATV:com.b']); assert.deepStrictEqual(S.fuer(c, 'x').fav, c.fav); assert(S.benutzt(c).indexOf('APP:com.a') >= 0); assert.deepStrictEqual(S.check(c, y), c);
[['SET:'], ['HOME'], ['FAV'], 'x', null, new Array(13).join('APP:a ').trim().split(' ').map(function (x, i) { return x + i; }).concat('APP:zuviel')].forEach(function (f) { assert.throws(function () { S.check({ fav: f }, y); }, String(f)); });
assert.throws(function () { S.check({ fav: ['APP:fremd'] }, function () { return false; }); });
var alt = S.clone(S.DEFAULTS); delete alt.fav; alt.keys['Siri.double'] = 'AKT:app'; assert.strictEqual(S.check(alt, y).keys['Siri.double'], 'AKT:app', 'eigene Wahl bleibt');
// Menue: Kacheln gehen mit, Shortcuts <-> Favoriten wechselt, gleiche Taste schliesst
var rufe = [], gestartet = [];
function luna(u, p, cb) { rufe.push([u.split('/').pop(), p]); cb(u.indexOf('createAlert') > 0 ? { returnValue: true, alertId: 'x' } : { returnValue: true }); }
function neu(f) { rufe = []; return new E.Menue({ log: function () {}, luna: luna, dialog: new Q.QuickMenu(function () {}, luna), starte: function (p) { gestartet.push(p.label); }, port: 1, frist: f, erst: f }); }
function namen() { return rufe.map(function (x) { return x[0]; }); }
var fp = [{ label: 'Netflix', unter: 'Apple TV', atv: 'com.n', bild: 'ATV:com.n' }, { label: 'ARTE', url: 'u', params: {}, farbe: '#fa481c', bild: 'APP:com.arte' }], fk = { titel: 'Favoriten', name: 'Alu', pct: 50 };
var fav = { art: 'fav', punkte: fp, kopf: fk, seite: Q.build(fp, fk) }, kurz = { punkte: [{ label: 'A', url: 'u', params: {} }], kopf: null, seite: Q.build([{ label: 'A', params: {} }]) }, m = neu(), p;
m.toggle(fav); p = rufe[0][1].params; assert.strictEqual(p.art, 'fav'); assert.deepStrictEqual(p.punkte, ['Netflix', 'ARTE']); assert.deepStrictEqual(p.kacheln[0], { unter: 'Apple TV', farbe: '', bild: 'ATV:com.n', plus: false, pfad: '', matt: false });
m.toggle(kurz); assert.deepStrictEqual(namen(), ['launch', 'launch']); assert.strictEqual(rufe[1][1].params.kacheln, undefined); assert(!m.meldung({ token: p.token, was: 'wahl', i: 0 }), 'altes Menue gilt nicht mehr');
m.toggle(fav); m.meldung({ token: rufe[2][1].params.token, was: 'wahl', i: 1 }); assert.deepStrictEqual(gestartet, ['ARTE']); m.toggle(fav); m.toggle(fav); assert.deepStrictEqual(rufe.pop()[1].params, { zu: true });
[false, true].forEach(function (h) { Q.hoch(h); assert(/^<b>Favoriten<\/b>/.test(Q.build(fp, fk).message)); assert(/^<b>Shortcuts<\/b>/.test(Q.build(fp).message)); });
var dq = new Q.QuickMenu(function () {}, luna); dq.onAlert({ alertInfo: { message: Q.build(fp, fk).message, alertId: '7' } }); assert.strictEqual(dq.id, '7'); dq.id = null; dq.onAlert({ alertInfo: { message: 'fremd', alertId: '8' } }); assert.strictEqual(dq.id, null);
// Favoriten als Eintrag der Shortcuts: eigenes Menue und Rueckfalldialog
assert.deepStrictEqual(S.check({ menu: ['FAV', 'SET:'] }, y).menu, ['FAV', 'SET:']); assert.throws(function () { S.check({ menu: ['MENU'] }, y); });
var sp = [{ label: 'Favoriten', fav: true }, { label: 'A', url: 'u', params: {} }], sc = { punkte: sp, kopf: null, seite: Q.build(sp) }, umschalten = 0; m = neu(); m.starte = function (x) { if (x.fav) { umschalten++; m.toggle(fav); } };
m.toggle(sc); p = rufe[0][1].params; assert.deepStrictEqual(p.bleibt, [true, false]); assert(m.meldung({ token: p.token, was: 'wahl', i: 0 })); assert.deepStrictEqual(namen(), ['launch', 'launch']); assert.strictEqual(rufe[1][1].params.art, 'fav');
m = neu(); m.starte = function (x) { if (x.fav) umschalten++; }; m.toggle(sc); m.onAlert({ alertInfo: { message: sc.seite.buttons[0].params.message, alertId: 'q' } }); assert.strictEqual(umschalten, 2);
// Was schon laeuft: blass, die Wahl startet nichts und laesst das Menue offen
var ap = [{ label: 'HDMI 3', url: 'u', aktiv: true }, { label: 'ARTE', url: 'u' }]; gestartet = []; m = neu(); m.toggle({ art: 'fav', punkte: ap, fuss: [{ label: 'Apps', url: 'u', pfad: 'M1 1', aktiv: true }], kopf: fk, seite: Q.build(ap, fk) });
p = rufe[0][1].params; assert.deepStrictEqual(p.aktiv, [true, false, true]); assert(m.meldung({ token: p.token, was: 'wahl', i: 0 })); assert(m.meldung({ token: p.token, was: 'wahl', i: 2 })); assert.deepStrictEqual(gestartet, []); assert(m.offen);
assert(m.meldung({ token: p.token, was: 'wahl', i: 1 })); assert.deepStrictEqual(gestartet, ['ARTE']); assert(!m.offen);
// Logos
var PNG = Buffer.from('89504e470d0a1a0a00', 'hex'), JPG = Buffer.from('ffd8ffe000104a464946', 'hex'), U = 'https://is1-ssl.mzstatic.com/image/thumb/Purple221/v4/e0/x_U007epad.png/';
assert.strictEqual(B.adresse(U + '100x100bb.jpg'), U + '256x256bb.jpg'); [null, 'http://is1-ssl.mzstatic.com/image/thumb/a/100x100bb.jpg', 'https://mzstatic.com.boese.de/image/thumb/a/100x100bb.jpg', 'https://boese.de/image/thumb/a/100x100bb.jpg'].forEach(function (u) { assert.strictEqual(B.adresse(u), null); });
async function main() {
  m = neu(20); m.toggle(fav); await wait(120); assert.deepStrictEqual(namen(), ['launch', 'closeByAppId', 'launch', 'closeByAppId', 'createAlert']); assert(/Favoriten/.test(rufe[4][1].message));
  var dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sr-bild-')), anfragen = [], netz = true;
  function lade(u, cb) {
    anfragen.push(u); if (!netz) return setTimeout(cb, 1, new Error('weg')); if (u.indexOf('lookup') < 0) return setTimeout(cb, 1, null, u.indexOf('kaputt') > 0 ? Buffer.from('<html>nichts</html>') : JPG);
    var de = /country=de/.test(u), ch = /country=ch/.test(u), l = u.split('bundleId=')[1].split(',').filter(function (i) { return i === 'com.us' ? !de : i === 'com.ch' ? ch : i !== 'com.nie'; });
    setTimeout(cb, 1, null, Buffer.from(JSON.stringify({ results: l.map(function (i) { return { bundleId: i, artworkUrl100: U + i + '/100x100bb.jpg' }; }) })));
  }
  function neuB() { return new B.Bilder({ dir: path.join(dir, 'bilder'), log: function () {}, land: function () { return 'de'; }, lade: lade }); }
  function hol(b, id) { return new Promise(function (ok) { b.atv(id, function (e, d, t) { ok(e ? e.message : t); }); }); }
  var b = neuB(); assert.deepStrictEqual(await Promise.all(['com.n', 'com.n', 'com.us', 'com.nie', 'com.apple.TVMusic', 'com.kaputt', '../x'].map(function (i) { return hol(b, i); })), ['image/jpeg', 'image/jpeg', 'image/jpeg', 'kein Bild', 'image/jpeg', 'kein Bild', 'Kennung ungueltig']);
  assert.strictEqual(anfragen.filter(function (u) { return /lookup/.test(u); }).map(function (u) { return /country=(\w+)/.exec(u)[1]; }).join(), 'de,us,ch,at,gb,fr', 'gesammelt, jedes Land einmal'); assert(/com\.apple\.Music/.test(anfragen[0])); var n = anfragen.length;
  assert.strictEqual(await hol(b, 'com.nie'), 'kein Bild'); assert.strictEqual(await hol(neuB(), 'com.n'), 'image/jpeg'); assert.strictEqual(anfragen.length, n, 'gemerkt');
  n = anfragen.length; assert.strictEqual(await hol(neuB(), 'com.ch'), 'image/jpeg', 'nur in der Schweiz'); assert.strictEqual(anfragen.length, n + 4, 'de, us, ch und das Bild, danach kein weiteres Land');
  netz = false; b = neuB(); assert.strictEqual(await hol(b, 'com.neu'), 'weg'); netz = true; b.fehlt = {}; assert.strictEqual(await hol(b, 'com.neu'), 'image/jpeg');
  var f = path.join(dir, 'a.png'); fs.writeFileSync(f, PNG); fs.writeFileSync(path.join(dir, 't.txt'), 'geheim, kein Bild');
  await new Promise(function (ok) { b.lg(['', undefined, path.join(dir, 'fehlt'), path.join(dir, 't.txt'), f], function (e, d, t) { assert.strictEqual(t, 'image/png'); ok(); }); });
  await new Promise(function (ok) { b.lg([path.join(dir, 't.txt')], function (e) { assert(e); ok(); }); });
  console.log('OK Favoriten'); process.exit(0);
}
main().catch(function (e) { console.error(e); process.exit(1); });
