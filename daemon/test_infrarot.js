'use strict';
// Infrarot der Remote abschalten: Reihenfolge, Fehler, gemerkter Stand; ueber den echten Socket-Weg von remote.js mit nachgebildetem Filter
var assert = require('assert'), fs = require('fs'), os = require('os'), path = require('path'), net = require('net'), remote = require('./remote'), I = require('./infrarot').Infrarot;
var T = fs.mkdtempSync(path.join(os.tmpdir(), 'infrarot-')), F = T + '/i.json', S = T + '/sock', A = '60:be:c4:00:00:01', B = '48:a9:1c:00:00:02', C = '60:be:c4:00:00:03';
var befehle = [], antwort = function () { return '200 ENDE angenommen'; }, filter = net.createServer(function (c) {
  c.write('C 200 ' + A + '\nS 200\n'); c.on('error', function () {}); c.on('data', function (d) { String(d).trim().split('\n').forEach(function (l) { befehle.push(l); var a = antwort(l); if (a) c.write('I 200 ref 004f f0 03\nI ' + a + '\n'); }); });
}).listen(S);
function neu(hub) { return new I({ file: F, log: function () {}, addrs: function () { return [A, B, C]; }, gen1: function (a) { return a === B; }, sende: function (l) { return hub.sende(l); }, frist: 300 }); }
var ir, hub = remote.connect(S, function (typ, d) { if (typ === 'infrarot') ir.zeile(d); if (typ === 'link' && d.ready) los(); }), lief = false; ir = neu(hub);
function schalte(a, an) { befehle = []; return new Promise(function (r) { ir.schalte(a, an, r); }); }
async function los() {
  if (lief) return; lief = true;
  assert.strictEqual(ir.stand(A), null); assert.strictEqual(ir.stand('__proto__'), null);
  assert.strictEqual(await schalte(A, false), null); assert.deepStrictEqual(befehle, ['I aus 02 ' + A, 'I aus 04 ' + A, 'I aus 80 ' + A, 'I speichern ' + A]); assert.strictEqual(neu(hub).stand(A), 'aus');
  assert.strictEqual(await schalte(A, true), null); assert.deepStrictEqual(befehle, ['I an 02 ' + A, 'I an 04 ' + A, 'I an 80 ' + A, 'I speichern ' + A]); assert.strictEqual(ir.stand(A), 'an');
  // nicht verbunden: nichts geschrieben, der gemerkte Stand bleibt; mittendrin abgelehnt: unbekannt, kein Speichern
  antwort = function () { return '- ENDE keine Siri Remote verbunden'; }; assert(/Taste/.test(await schalte(A, false))); assert.strictEqual(ir.stand(A), 'an'); assert.strictEqual(befehle.length, 1);
  antwort = function (l) { return /04/.test(l) ? '200 ENDE Fehler 0x03' : '200 ENDE angenommen'; }; assert(/nicht geantwortet/.test(await schalte(A, false))); assert.strictEqual(ir.stand(A), null); assert.strictEqual(befehle.length, 2);
  antwort = function () { return null; }; var p = schalte(A, false); assert.throws(function () { ir.schalte(A, false, function () {}); }, /schon/); assert(/nicht geantwortet/.test(await p)); // Filter schweigt
  antwort = function () { return '200 ENDE kein Kanal F0 03'; }; assert(/kann das nicht/.test(await schalte(C, false))); assert.strictEqual(neu(hub).stand(C), 'fehlt'); ir.vergiss(C); assert.strictEqual(neu(hub).stand(C), null);
  [[B, false], ['99:99:99:99:99:99', false], [A, 'ja'], [A, undefined]].forEach(function (x) { assert.throws(function () { ir.schalte(x[0], x[1], function () {}); }); });
  fs.writeFileSync(F, '{"x":"aus","' + A + '":"boese","' + C + '":"aus"}'); assert.deepStrictEqual(neu(hub).d, { '60:be:c4:00:00:03': 'aus' }); fs.writeFileSync(F, 'kaputt'); assert.deepStrictEqual(neu(hub).d, {});
  // 1. Gen.: nur mit Freigabe, ohne Stumm
  assert.strictEqual(ir.geht(B), false); ir.o.frei1 = function () { return true; }; assert.strictEqual(ir.geht(B), true); antwort = function () { return '200 ENDE angenommen'; };
  assert.strictEqual(await schalte(B, false), null); assert.deepStrictEqual(befehle, ['I aus 02 ' + B, 'I aus 04 ' + B, 'I speichern ' + B]);
  hub.socket = false; assert(/Bluetooth/.test(await schalte(A, false)));
  fs.readdirSync(T).forEach(function (f) { fs.unlinkSync(T + '/' + f); }); fs.rmdirSync(T); console.log('OK infrarot'); process.exit(0);
}
setTimeout(function () { console.log('FEHLER: haengt'); process.exit(1); }, 8000);
