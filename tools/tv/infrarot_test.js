'use strict';
// Am TV: Was kommt per Infrarot (Eingang "LGE RCU" des Kernels), was per Bluetooth (Filter) an? Vor und nach einem Auftrag, siehe docs/infrarot.md
// node infrarot_test.js                nur messen
// node infrarot_test.js "I lies"       nur den Kanal suchen, schreibt nichts
// node infrarot_test.js "I aus 02"     messen, Lauter abschalten (nicht gespeichert), wieder messen; "I an 02" macht es rueckgaengig
var net = require('net'), fs = require('fs'), cp = require('child_process');
var auftrag = process.argv[2] || '', SEK = +process.argv[3] || 15, PFAD = process.env.SOCK || '/tmp/hcifilter.sock';
var IR = { 115: 'Lauter', 114: 'Leiser', 113: 'Stumm' }, BT = { Lauter: 2, Leiser: 4, Stumm: 128 };
if (process.argv[2] === 'horch') { var fd = fs.openSync(process.argv[3], 'r'), b = Buffer.alloc(24 * 16); for (;;) { var n = fs.readSync(fd, b, 0, b.length, null); if (!n) process.exit(); fs.writeSync(1, b.slice(0, n)); } }
var dev = process.env.EV || (function () {
  var l = fs.readFileSync('/proc/bus/input/devices', 'utf8').split('\n\n').filter(function (x) { return /Name="LGE RCU"/.test(x); })[0], m = l && /event\d+/.exec(l); return m && '/dev/input/' + m[0];
})();
if (!dev) { console.log('FEHLER: Infrarot-Eingang des LG nicht gefunden'); process.exit(1); }
var z, maske = 0, rest = Buffer.alloc(0), text = '', cb = null, s = net.connect(PFAD), h = cp.spawn(process.execPath, [__filename, 'horch', dev], { stdio: ['ignore', 'pipe', 'ignore'] });
function ende(c) { h.kill('SIGKILL'); process.exit(c); }
function neu() { z = { ir: { Lauter: 0, Leiser: 0, Stumm: 0 }, bt: { Lauter: 0, Leiser: 0, Stumm: 0 } }; } neu();
h.stdout.on('data', function (d) {
  rest = Buffer.concat([rest, d]); while (rest.length >= 24) { var t = rest.readUInt16LE(16), c = rest.readUInt16LE(18), v = rest.readInt32LE(20); rest = rest.slice(24); if (t === 1 && v === 1 && IR[c]) { z.ir[IR[c]]++; console.log('   Infrarot :', IR[c]); } }
});
h.on('exit', function () { console.log('FEHLER: Infrarot-Eingang nicht lesbar'); process.exit(1); });
s.on('error', function (e) { console.log('FEHLER:', e.message); ende(1); }); s.on('close', function () { console.log('FEHLER: Filter hat aufgelegt'); ende(1); });
s.on('data', function (d) {
  text += d; var l = text.split('\n'); text = l.pop(); l.forEach(function (x) {
    var f = x.split(' ');
    if (f[0] === 'N' && (f[2] === '003a' || f[2] === '0023')) { var b = Buffer.from(f[3], 'hex'), m = f[2] === '0023' ? b[1] & 6 : b.readUInt16LE(0); /* 0023: 1. Gen. */ Object.keys(BT).forEach(function (k) { if (m & BT[k] && !(maske & BT[k])) { z.bt[k]++; console.log('   Bluetooth:', k); } }); maske = m; }
    if (f[0] === 'I' && cb) { console.log(x); if (/ ENDE /.test(x)) { var g = cb; cb = null; g(/ENDE angenommen/.test(x)); } }
  });
});
function messen(titel, dann) {
  neu(); console.log('\n== ' + titel + '\n>>> JETZT, ' + SEK + ' Sekunden, Remote auf den TV richten: jede Lautstaerketaste 3x, kurz und mit Pause');
  setTimeout(function () { var e = z; ['Lauter', 'Leiser', 'Stumm'].forEach(function (k) { if (k !== 'Stumm' || e.ir[k] || e.bt[k]) console.log('   Summe ' + k + ': Infrarot ' + e.ir[k] + ', Bluetooth ' + e.bt[k]); }); dann(e); }, SEK * 1000);
}
function senden(a, dann) { cb = dann; s.write(a + '\n'); setTimeout(function () { if (cb === dann) { console.log('FEHLER: keine Antwort'); ende(1); } }, 30000); }
setTimeout(function () {
  if (!auftrag) return messen('NUR MESSEN', function () { console.log('ENDE'); ende(0); });
  if (auftrag === 'I lies') return senden(auftrag, function () { ende(0); });
  if (/^I (an|speichern)/.test(auftrag)) return senden(auftrag, function (ok) { if (!ok) return ende(2); messen('NACHHER', function () { ende(0); }); });
  var K = { '02': 'Lauter', '04': 'Leiser', 80: 'Stumm' }[auftrag.slice(6, 8)]; if (!/^I aus /.test(auftrag) || !K) { console.log('Unbekannter Auftrag'); return ende(2); }
  messen('VORHER', function (v) {
    if (!v.ir[K] || !v.bt[K]) { console.log('ABBRUCH: ' + K + ' muss vorher per Infrarot und Bluetooth ankommen. Es wurde nichts geschrieben'); return ende(2); }
    console.log('\n== SCHREIBEN: ' + auftrag);
    senden(auftrag, function (ok) {
      if (!ok) { console.log('ABBRUCH: Die Remote hat den Befehl abgelehnt'); return ende(2); }
      setTimeout(function () { messen('NACHHER', function (n) {
        console.log('\n== ERGEBNIS'); console.log(!n.bt[K] ? 'Unklar: ' + K + ' kam nicht per Bluetooth an' : n.ir[K] ? 'KEINE WIRKUNG: ' + K + ' kommt weiter per Infrarot' : 'GESCHAFFT: ' + K + ' kommt nur noch per Bluetooth');
        console.log('ENDE'); ende(0);
      }); }, 1000);
    });
  });
}, 500);
