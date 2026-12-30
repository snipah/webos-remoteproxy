'use strict';
// Siri Remote (3. Gen.): liest die Notifications vom hcifilter-Socket und dekodiert sie.
// Zeilen: C <h> <addr> verbunden | E <h> <0|1> verschluesselt | S <h> Meldungen aktiv | D <h> <grund> getrennt
//         N <h> <att-handle> <hex> | B <h> <Prozent> Akkustand | A <h> <hex> Mikrofon, nur bei gehaltener Siri-Taste
var net = require('net');

var H_BUTTONS = 0x3a, H_TOUCH = 0x3e, SIRI = 0x0020;
// Am Geraet bestaetigt (2026-12-21), ausser Power
var BUTTONS = [
  [0x0001, 'TV'], [0x0002, 'VolUp'], [0x0004, 'VolDown'], [0x0008, 'Select'], [0x0010, 'Power'], [0x0020, 'Siri'],
  [0x0040, 'Back'], [0x0080, 'Mute'], [0x0100, 'PlayPause'], [0x0200, 'Up'], [0x0400, 'Right'], [0x0800, 'Down'], [0x1000, 'Left']
];

// 1. Gen (schwarz): alles ueber ein Handle, [0] Fingerzahl, [1] Tasten, ab [2] Touch wie bei der 2. Gen.
// Quelle github.com/Yanndroid/SiriRemote-Linux. Keine Pfeile, kein Stumm, kein Ein/Aus: TV gehalten gilt als Ein/Aus.
var H1_INPUT = 0x23, TV = 0x0001, POWER = 0x0010, TV_LONG_MS = 600;
var BITS1 = [[0x01, TV], [0x02, 0x0002], [0x04, 0x0004], [0x08, 0x0100], [0x10, 0x0020], [0x20, 0x0040], [0x80, 0x0008]];

function sext12(v) { return v & 0x800 ? v - 0x1000 : v; }

function names(mask) { return BUTTONS.filter(function (b) { return mask & b[0]; }).map(function (b) { return b[1]; }); }

// 0xFC: [0]=0x32, [1..2] Sequenz LE, [3] Header, dann 7 Byte je Finger
function parseTouch(b) {
  if (b.length < 11 || b[0] !== 0x32) return null;
  var t = { seq: b.readUInt16LE(1), fingers: [] };
  for (var o = 4; o + 7 <= b.length; o += 7) {
    var p = b[o] | b[o + 1] << 8 | b[o + 2] << 16;
    t.fingers.push({ x: sext12(p & 0xfff), y: sext12(p >> 12 & 0xfff), pressure: b[o + 5], flags: b[o + 6] });
  }
  return t;
}

function Decoder(emit) {
  this.emit = emit;
  this.mask = 0;
  this.gen = 2; this.tv = false; this.tvT = null; // nur 1. Gen: TV gedrueckt, Wartezeit bis Ein/Aus
  this.handle = null;
  this.state = { link: { socket: false, connected: false, ready: false, address: null }, pressed: [], buttons: 0, touches: 0, lastButton: null };
}
Decoder.prototype.link = function (o) {
  var l = this.state.link; Object.keys(o).forEach(function (k) { l[k] = o[k]; });
  if (!l.connected) this.reset(); // Verbindung weg: nichts darf gedrueckt haengen bleiben
  this.emit('link', l);
};
Decoder.prototype.reset = function () { clearTimeout(this.tvT); this.tvT = null; this.tv = false; this.setMask(0, true); };
// 1. Gen: TV erst beim Loslassen melden (kurz), nach TV_LONG_MS stattdessen Ein/Aus als gedrueckt
Decoder.prototype.input1 = function (b) {
  var m = 0, self = this, tv = !!(b[1] & 0x01);
  BITS1.forEach(function (x) { if (b[1] & x[0] && x[1] !== TV) m |= x[1]; });
  this.setMask(m | this.mask & POWER);
  if (tv && !this.tv) this.tvT = setTimeout(function () { self.tvT = null; self.setMask(self.mask | POWER); }, TV_LONG_MS);
  if (!tv && this.tv) {
    if (this.tvT) { clearTimeout(this.tvT); this.tvT = null; this.setMask(this.mask | TV); this.setMask(this.mask & ~TV); }
    else this.setMask(this.mask & ~POWER);
  }
  this.tv = tv;
  if (b.length > 2) { var t = parseTouch(b.slice(2)); if (t) { this.state.touches++; this.emit('touch', t); } }
};
Decoder.prototype.setMask = function (m, lost) {
  var diff = m ^ this.mask, self = this; this.mask = m; this.state.pressed = names(m);
  BUTTONS.forEach(function (b) {
    if (!(diff & b[0])) return;
    var ev = { name: b[1], down: !!(m & b[0]), t: Date.now(), pressed: self.state.pressed, lost: !!lost };
    if (ev.down) { self.state.buttons++; self.state.lastButton = ev.name; }
    self.emit('button', ev);
  });
};
Decoder.prototype.line = function (l) {
  var f = l.trim().split(' ');
  // Meldungen einer alten Verbindung ignorieren (Reconnect bekommt neues Handle)
  if (f[0] !== 'C' && this.handle !== null && f[1] !== this.handle) return;
  if (f[0] === 'C') { this.handle = f[1]; this.gen = this.state.link.gen = f[3] === '1' ? 1 : 2; this.reset(); this.link({ connected: true, ready: false, address: f[2] }); }
  else if (f[0] === 'S') this.link({ ready: true });
  else if (f[0] === 'D') { this.handle = null; this.link({ connected: false, ready: false }); }
  else if (f[0] === 'B') { var p = parseInt(f[2], 10); if (p >= 0 && p <= 100) this.emit('battery', { pct: p }); }
  // Ladezustand (0x2A1A): Bit 2 und 3 sind 2 = am Kabel, 3 = laeuft auf Akku, sonst unbekannt. Ob 0xAB oder 0xBB "laedt" heisst, ist je Quelle verschieden, darum nur das Kabel
  else if (f[0] === 'L') { var z = parseInt(f[2], 16), e = z >> 2 & 3; if (e >= 2) this.emit('kabel', { an: e === 2, roh: z }); }
  else if (f[0] === 'A') { if (this.mask & SIRI) this.emit('audio', Buffer.from(f[2] || '', 'hex').slice(this.gen === 1 ? 2 : 0)); } // 1. Gen: davor Finger und Tasten, dann wie bei der 2. Gen.
  else if (f[0] === 'N') {
    var h = parseInt(f[2], 16), b = Buffer.from(f[3] || '', 'hex');
    if (this.gen === 1) { if (h === H1_INPUT && b.length >= 2 && b.length <= 20) this.input1(b); }
    else if (h === H_BUTTONS && b.length >= 2) this.setMask(b.readUInt16LE(0));
    else if (h === H_TOUCH) { var t = parseTouch(b); if (t) { this.state.touches++; this.emit('touch', t); } }
  }
};

// Mehrere Remotes: je Adresse ein Decoder, zugeordnet ueber das Verbindungs-Handle.
// emit(typ, daten, adresse): link meldet den Stand dieser einen Remote (Adresse null: nur der Filter-Socket), state den aller.
function Hub(emit) { this.emit = emit; this.dec = {}; this.handles = {}; this.socket = false; this.last = null; this.count = { buttons: 0, touches: 0 }; this.lastButton = null; }
Hub.prototype.get = function (addr) {
  var self = this, d = this.dec[addr];
  if (!d) {
    d = this.dec[addr] = new Decoder(function (type, data) {
      if (type === 'button') { if (data.down) { self.count.buttons++; self.lastButton = data.name; } data.pressed = self.pressed(); }
      if (type === 'touch') self.count.touches++;
      self.emit(type, data, addr);
    });
    d.state.link.address = addr;
  }
  d.state.link.socket = this.socket; return d;
};
Hub.prototype.drop = function (h) { var d = this.dec[this.handles[h]]; delete this.handles[h]; if (d && d.handle === h) { d.handle = null; d.link({ connected: false, ready: false }); } };
Hub.prototype.line = function (l) {
  var f = l.trim().split(' '), h = f[1];
  if (f[0] === 'C') {
    if (!f[2]) return;
    if (this.handles[h] && this.handles[h] !== f[2]) this.drop(h); // Handle neu vergeben, Trennung verpasst
    var d = this.get(f[2]); if (d.handle !== null) delete this.handles[d.handle];
    this.handles[h] = f[2]; this.last = f[2]; return d.line(l);
  }
  if (f[0] === 'I') return this.emit('infrarot', f.slice(2).join(' '), this.handles[h] || null); // Antwort auf Hub.sende, "-" = keine Remote
  if (!this.handles[h]) return;
  if (f[0] === 'D') return this.drop(h);
  this.dec[this.handles[h]].line(l);
};
// Entkoppelte Remote: loslassen und aus dem Stand nehmen
Hub.prototype.vergiss = function (addr) {
  var d = this.dec[addr]; if (!d) return; if (d.handle !== null) this.drop(d.handle);
  delete this.dec[addr]; if (this.last === addr) this.last = null;
};
Hub.prototype.setSocket = function (on) {
  var self = this; this.socket = on; Object.keys(this.dec).forEach(function (a) { self.dec[a].state.link.socket = on; });
  if (!on) Object.keys(this.handles).forEach(function (h) { self.drop(h); });
  this.emit('link', { socket: on, connected: false, ready: false, address: null }, null);
};
Hub.prototype.pressed = function () { var m = 0, self = this; Object.keys(this.dec).forEach(function (a) { m |= self.dec[a].mask; }); return names(m); };
Hub.prototype.handle = function (addr) { return this.dec[addr] ? this.dec[addr].handle : null; };
Object.defineProperty(Hub.prototype, 'state', { get: function () {
  var self = this, r = Object.keys(this.dec).map(function (a) { var l = self.dec[a].state.link; return { address: a, connected: l.connected, ready: l.ready, gen: l.gen }; });
  var on = r.filter(function (x) { return x.connected; });
  return { link: { socket: this.socket, connected: on.length > 0, ready: on.some(function (x) { return x.ready; }), address: on.length ? on[0].address : this.last, remotes: r },
    pressed: this.pressed(), buttons: this.count.buttons, touches: this.count.touches, lastButton: this.lastButton };
} });

// Tasten mehrerer Quellen (Remotes, Wischen) zusammenfuehren: Eine Taste gilt als gedrueckt, bis die letzte Quelle loslaesst.
function Merge(out) { this.out = out; this.held = {}; }
Merge.prototype.button = function (src, ev) {
  var h = this.held[ev.name] || (this.held[ev.name] = []), i = h.indexOf(src);
  if (ev.down) { if (i < 0) h.push(src); if (h.length > 1) return; }
  else { if (i < 0) return; h.splice(i, 1); if (h.length) return; }
  this.out(ev);
};

function connect(path, emit) {
  var d = new Hub(emit);
  (function open() {
    var buf = '', s = net.connect(path);
    d.sende = function (l) { if (!d.socket) return false; s.write(l + '\n'); return true; };
    s.on('connect', function () { d.setSocket(true); });
    s.on('data', function (c) { buf += c; var a = buf.split('\n'); buf = a.pop(); a.forEach(function (l) { if (l) d.line(l); }); });
    s.on('error', function () {});
    s.on('close', function () {
      if (d.socket) d.setSocket(false);
      setTimeout(open, 2000);
    });
  })();
  return d;
}

module.exports = { connect: connect, Hub: Hub, Merge: Merge, Decoder: Decoder, parseTouch: parseTouch, BUTTONS: BUTTONS };
