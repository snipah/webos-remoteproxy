'use strict';
// Update aus Home Assistant: Quelle, Pruefsumme, Entpacken, Ablauf und jedes Ende. Kein Netz, das Skript im Paket ist eine Attrappe
var assert = require('assert'), fs = require('fs'), os = require('os'), path = require('path'), zlib = require('zlib'), crypto = require('crypto'), cp = require('child_process'), U = require('./update');
var T = fs.mkdtempSync(path.join(os.tmpdir(), 'update-test-')), wait = function (ms) { return new Promise(function (r) { setTimeout(r, ms); }); };
function ipk(skript) {
  var d = fs.mkdtempSync(T + '/bau-'), e = d + '/usr/palm/applications/' + U.ID + '/paket/einrichtung'; cp.execFileSync('mkdir', ['-p', e]); fs.writeFileSync(e + '/aktualisieren.sh', skript);
  var t = zlib.gzipSync(cp.execFileSync('tar', ['-cf', '-', '-C', d, 'usr'], { env: Object.assign({ COPYFILE_DISABLE: '1' }, process.env) }));
  function teil(n, b) { function f(s, l) { s = String(s); while (s.length < l) s += ' '; return s; } return Buffer.concat([Buffer.from(f(n, 16) + f(0, 12) + f(0, 6) + f(0, 6) + f('100644', 8) + f(b.length, 10) + '`\n'), b, Buffer.alloc(b.length % 2, 10)]); }
  return Buffer.concat([Buffer.from('!<arch>\n'), teil('debian-binary', Buffer.from('2.0\n')), teil('control.tar.gz', Buffer.from('abc')), teil('data.tar.gz', t)]);
}
function mani(v, b, x) { return Buffer.from(JSON.stringify(Object.assign({ id: U.ID, version: v, ipkUrl: U.ID + '_' + v + '_all.ipk', ipkHash: { sha256: crypto.createHash('sha256').update(b).digest('hex') }, ipkSize: b.length }, x))); }
function neu(netz, version, x) {
  var o = Object.assign({ gesagt: [], logs: [], bild: 0, log: function () { o.logs.push([].join.call(arguments, ' ')); }, version: version || '1.1.3', datei: T + '/update.json', tmp: T, takt: 30, darf: function () { return o.nein || ''; }, nein: '',
    sagen: function (t) { o.gesagt.push(t); }, neu: function () { o.bild++; }, gebraucht: function () { return true; }, urls: [], hole: function (u, max, cb) { o.urls.push(u); setTimeout(function () { var r = netz(u); if (r instanceof Error) cb(r); else cb(null, r); }, 5); } }, x);
  o.u = new U.Update(o); return o;
}
function reste() { return fs.readdirSync(T).filter(function (f) { return /^siriremote-update-|^update\.json/.test(f); }); }
async function fertig(o) { for (var i = 0; i < 200 && o.u.laeuft; i++) await wait(20); assert(!o.u.laeuft, 'haengt'); }
(async function () {
  // Versionen und Manifest
  assert(U.neuer('1.10.0', '1.9.9') && U.neuer('2.0.0', '1.9.9') && !U.neuer('1.1.3', '1.1.3') && !U.neuer('1.1.2', '1.1.3'));
  var gut = ipk('echo "$1" > "$2.arg"; ls -d "$2" >> "$2.arg"; echo ENDE 0\n'), m = U.manifest(mani('1.2.0', gut));
  assert.strictEqual(m.url, 'https://github.com/snipah/webos-remoteproxy/releases/download/v1.2.0/' + U.ID + '_1.2.0_all.ipk');
  [{ id: 'x' }, { version: '1.2' }, { version: '1.2.0;x' }, { ipkUrl: 'https://boese/x.ipk' }, { ipkUrl: '../x' }, { ipkHash: {} }, { ipkHash: { sha256: 'abc' } }, { ipkHash: null }].forEach(function (x) { assert.throws(function () { U.manifest(mani('1.2.0', gut, x)); }, JSON.stringify(x)); });
  ['null', '[]', 'x'].forEach(function (x) { assert.throws(function () { U.manifest(x); }); }); assert.throws(function () { U.inhalt(Buffer.from('Hallo')); }); assert.throws(function () { U.inhalt(gut.slice(0, 200)); });
  // Nur GitHub, nur https: faellt vor jeder Verbindung durch
  for (var a of ['http://github.com/x', 'https://github.com.boese.de/x', 'https://boese.de/', 'https://github.com:8443/x', 'https://raw.githubusercontent.com.x/']) await new Promise(function (r) { U.hole(a, 10, function (e) { assert(/fremde Adresse/.test(e.message), a); r(); }); });
  // Suchen: nur wenn jemand zuhoert und es faellig ist
  var o = neu(function () { return mani('1.2.0', gut); }); assert.strictEqual(o.u.stand().neueste, null); o.gebraucht = function () { return false; }; o.u.faellig(); await wait(20); assert.strictEqual(o.urls.length, 0, 'ohne Home Assistant keine Anfrage');
  o.gebraucht = function () { return true; }; o.u.faellig(); o.u.faellig(); await wait(30); o.u.faellig(); await wait(20); assert.deepStrictEqual(o.urls, [U.MANIFEST], 'einmal');
  var s = o.u.stand(); assert(s.version === '1.1.3' && s.neueste === '1.2.0' && !s.laeuft && /tag\/v1\.2\.0$/.test(s.url) && /Einstellungen bleiben/.test(s.text));
  o = neu(function () { return new Error('weg'); }); o.u.pruefe(); await wait(20); assert(o.u.stand().neueste === null && o.u.wann === 0, 'bald noch einmal');
  o = neu(function () { return mani('1.1.2', gut); }); o.u.pruefe(); await wait(20); assert.strictEqual(o.u.stand().neueste, '1.1.3', 'aelteres Release: aktuell'); o.u.installiere(); await fertig(o); assert.strictEqual(o.urls.length, 2, 'nie zurueck auf aelter'); assert(!o.gesagt.length);
  // Erfolg: Skript aus dem neuen Paket laeuft mit --app; dieser Daemon haette hier geendet, der neue meldet es
  var paket = ipk('[ "$1" = --app ] && [ -s "$2" ] && echo da > "' + T + '/lief"; sleep 0.2; echo ENDE 0\n'), netz = function (u) { return /manifest/.test(u) ? mani('1.2.0', paket) : paket; };
  o = neu(netz); o.u.installiere(); o.u.installiere(); assert(o.u.stand().laeuft); await wait(100); assert.strictEqual(o.urls.length, 2, 'zweiter Druck zaehlt nicht'); assert(reste().length === 2);
  var n = neu(netz, '1.2.0'); n.u.ergebnis(); assert(n.u.stand().laeuft && n.u.stand().neueste === '1.2.0'); n.u.installiere(); await fertig(n); assert(fs.existsSync(T + '/lief') && n.gesagt.join() === 'RemoteProxy 1.2.0 ist installiert' && !n.u.fehlt); await wait(100); assert.deepStrictEqual(reste(), []);
  // Skript musste zurueck: Der alte Daemon meldet es, ein neuer Versuch geht
  paket = ipk('sleep 1; echo "FEHLER: Bluetooth"; echo "Der alte Stand laeuft wieder"; echo ENDE 1\n'); o = neu(netz); o.u.installiere(); await wait(150); await fertig(o); s = o.u.stand(); assert(!s.laeuft && s.neueste === '1.2.0' && /1\.2\.0 hat nicht geklappt. Die bisherige/.test(s.text) && o.logs.join().indexOf('FEHLER: Bluetooth') > 0); assert.deepStrictEqual(reste(), []);
  paket = ipk('echo "REST: alter Filter"; echo ENDE 1\n'); o = neu(netz); o.u.installiere(); await wait(50); await fertig(o); assert(/neu starten/.test(o.u.stand().text));
  // Pruefsumme, Groesse, kaputtes Paket, kein Netz: nichts gestartet
  fs.unlinkSync(T + '/lief'); var falsch = Buffer.from(gut); falsch[300] ^= 1;
  for (var x of [[falsch, gut, /besch.digt/], [gut.slice(0, -2), gut, /besch.digt/], [Buffer.from('kein Paket'), Buffer.from('kein Paket'), /nicht starten/], [new Error('weg'), gut, /nicht erreichbar/]]) {
    o = neu(function (u) { return /manifest/.test(u) ? mani('1.2.0', x[1]) : x[0]; }); o.u.installiere(); await wait(30); await fertig(o); assert(x[2].test(o.u.stand().text), o.u.stand().text); assert.deepStrictEqual(reste(), []);
  }
  // TV aus: gleich zu Beginn und erst waehrend des Ladens
  o = neu(netz, '', { nein: 'TV aus' }); o.u.installiere(); assert(o.u.fehlt === 'TV aus' && !o.urls.length); o.nein = ''; paket = gut;
  o = neu(function (u) { if (!/manifest/.test(u)) o.nein = 'TV aus'; return netz(u); }); o.u.installiere(); await wait(50); await fertig(o); assert(o.u.fehlt === 'TV aus'); assert.deepStrictEqual(reste(), []);
  // Neustart mittendrin: /tmp ist leer. Alter Stand -> Fehler, neuer Stand -> gut. Frist abgelaufen -> Fehler. Kaputter Merkzettel -> weg damit
  function zettel(d, t) { fs.writeFileSync(T + '/update.json', JSON.stringify({ version: '1.2.0', ordner: d, t: t || Date.now() })); }
  zettel(T + '/siriremote-update-weg'); o = neu(netz); o.u.ergebnis(); assert(/nicht geklappt/.test(o.u.fehlt) && !o.u.laeuft); assert.deepStrictEqual(reste(), []);
  zettel(T + '/siriremote-update-weg'); o = neu(netz, '1.2.0'); o.u.ergebnis(); assert(!o.u.fehlt && !o.u.laeuft);
  fs.mkdirSync(T + '/siriremote-update-x'); zettel(T + '/siriremote-update-x', Date.now() - 3600000); o = neu(netz); o.u.ergebnis(); assert(/nicht geklappt/.test(o.u.fehlt)); assert.deepStrictEqual(reste(), []);
  fs.mkdirSync(T + '/wichtig'); zettel(T + '/wichtig', 1); neu(netz).u.ergebnis(); assert(fs.existsSync(T + '/wichtig'), 'loescht nur eigene Ordner'); fs.writeFileSync(T + '/update.json', '{'); o = neu(netz); o.u.ergebnis(); assert(!o.u.laeuft);
  cp.execFileSync('rm', ['-rf', T]); console.log('OK Update'); process.exit(0);
})().catch(function (e) { console.error(e); process.exit(1); });
