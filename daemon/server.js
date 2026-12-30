'use strict';
// RemoteProxy, Daemon
// Laeuft als root auf dem TV (node v8.12). Keine externen Abhaengigkeiten.
// - HTTP-UI + REST + Server-Sent Events auf PORT
// - zeigt der Diagnose das Protokoll und, solange dort gewuenscht, die Rohdaten aus /sys/class/hidraw
// - Luna-Abos: BT-Adapter, BT-Geraete, Vordergrund-App (aktiver Eingang)

// Mehr Threads, damit Dateien und Namensaufloesung sich nicht ausbremsen (muss vor der ersten fs-Operation gesetzt sein)
process.env.UV_THREADPOOL_SIZE = process.env.UV_THREADPOOL_SIZE || '16';

var http = require('http');
var fs = require('fs');
var path = require('path');
var spawn = require('child_process').spawn;

var icons = require('./icons'), bildton = require('./bildton'), anschluss = require('./anschluss'), marken = require('./marken'), Mikrofontaste = require('./mikrofontaste').Mikrofontaste;
var i18n = require('./i18n'), T = i18n.T, M = i18n.M;
var remote = require('./remote');
var lgkeys = require('./lgkeys');
var atvkeys = require('./atvkeys'), cecmenue = require('./cecmenue');
var quickmenu = require('./quickmenu'), glasshouse = require('./glasshouse');
var eigenmenue = require('./eigenmenue'), klingeln = require('./klingel'), Tonweg = require('./tonweg').Tonweg, Pruefung = require('./klingelpruefung').Pruefung, Mitteilung = require('./mitteilung').Mitteilung, Update = require('./update').Update;
var woble = require('./woble');
var touch = require('./touch');
var settings = require('./settings');
var Sprechbild = require('./sprechbild').Sprechbild, sprache = require('./sprache'), applesiri = require('./applesiri'), esphome = require('./esphome'), mdns = require('./mdns');
var access = require('./access'), freigabe = require('./freigabe');
var einrichten = require('./einrichten'), bericht = require('./bericht'), protokoll = require('./protokoll');
var akku = require('./akku'), namen = require('./namen'), Tastentest = require('./tastentest').Tastentest, Sperren = require('./sperren').Sperren, Start = require('./start').Start, nachts = require('./nacht');
var Link = require('./companion/link').Link, Tasten = require('./companion/tasten').Tasten, Koppeln = require('./companion/koppeln').Koppeln, AtvApps = require('./companion/apps').Apps, Bilder = require('./bilder').Bilder, finger = require('./companion/finger');

var VERSION = '1.5.0';
var PORT = parseInt(process.env.PORT || '8765', 10);
var PUBLIC = path.join(__dirname, 'public');
var REPORT_HISTORY = 300;

var proto = new protokoll.Protokoll({ datei: path.join(__dirname, 'protokoll.json') });
function log() {
  var z = proto.zeile(Array.prototype.slice.call(arguments).join(' ')); if (z === null) return;
  z = new Date().toISOString() + ' ' + z;
  console.log(z); an('log', 'log', z);
}

// Mitteilung am Fernseher
function hinweis(text, cb) { quickmenu.lunaOnce('luna://com.webos.notification/createToast', { sourceId: 'siriremote', message: text }, cb || function () {}); }

// ---------------------------------------------------------------- Zustand
var state = {
  startedAt: Date.now(),
  adapter: null,
  devices: [],
  foreground: null,
  hidraw: {} // node -> { node, name, id, phys, uniq, open, count, last, history[] }
};

// ---------------------------------------------------------------- SSE
var clients = [];
// Nur an Seiten, die es bestellt haben: /api/events?log=1&hid=1 (Diagnose)
function an(wunsch, type, data) {
  var l = (clients || []).filter(function (c) { return c.will[wunsch]; }); if (!l.length) return;
  var msg = 'event: ' + type + '\ndata: ' + JSON.stringify(data) + '\n\n'; l.forEach(function (c) { try { c.write(msg); } catch (e) {} });
}
function broadcast(type, data) {
  if (!clients.length) return; // sonst wuerde jede Fingermeldung umsonst zu JSON
  var msg = 'event: ' + type + '\ndata: ' + JSON.stringify(data) + '\n\n';
  for (var i = clients.length - 1; i >= 0; i--) {
    try { clients[i].write(msg); } catch (e) { clients.splice(i, 1); }
  }
}

// ---------------------------------------------------------------- Luna
// luna-send -i gibt pro Antwort eine JSON-Zeile aus. Bei Abbruch Neustart.
// geheim: Inhalt nie ins Log. rest: nach so vielen Fehlern in Folge aufgeben (Dienst gibt es auf diesem LG nicht)
function lunaSubscribe(name, url, params, onMsg, geheim, rest) {
  var buf = '';
  var p = spawn('luna-send', ['-i', url, JSON.stringify(params)]);
  p.stdout.on('data', function (d) {
    var r = atvkeys.splitJson(buf + d.toString());
    buf = r.rest;
    r.items.forEach(function (l) {
      var m;
      try { m = JSON.parse(l); } catch (e) { log('[luna:' + name + '] parse', geheim ? '' : e.message + ' ' + l.slice(0, 200)); return; }
      // Fehler (z. B. "service is not running" nach Dienst-Absturz) -> Abo neu aufbauen
      if (m.returnValue === false) { log('[luna:' + name + '] Fehler', m.errorText || (geheim ? '' : JSON.stringify(m))); if (rest) rest--; p.kill(); return; }
      onMsg(m);
    });
  });
  p.stderr.on('data', function (d) { log('[luna:' + name + '] stderr', d.toString().trim()); });
  p.on('exit', function (code) {
    if (rest === 0) return log('[luna:' + name + '] gibt es hier nicht');
    log('[luna:' + name + '] exit', code, '-> Neustart in 5 s');
    setTimeout(function () { lunaSubscribe(name, url, params, onMsg, geheim, rest); }, 5000);
  });
}

lunaSubscribe('adapter', 'luna://com.webos.service.bluetooth2/adapter/getStatus', { subscribe: true }, function (m) {
  if (m.adapters && m.adapters[0]) { state.adapter = m.adapters[0]; broadcast('adapter', state.adapter); }
});

lunaSubscribe('devices', 'luna://com.webos.service.bluetooth2/device/getStatus', { subscribe: true }, function (m) {
  if (!m.devices) return;
  // Waehrend der Suche liefert der Dienst viele anonyme BLE-Geraete; fuer die UI
  // reichen gekoppelte/verbundene + benannte.
  state.devices = m.devices.map(function (d) {
    return {
      name: d.name, address: d.address, paired: d.paired, pairing: d.pairing,
      type: d.typeOfDevice, rssi: d.rssi,
      connected: (d.connectedProfiles || []).length > 0,
      profiles: d.connectedProfiles || []
    };
  });
  broadcast('devices', state.devices);
});

// webOS 4 (OLED C9): getForegroundWindowInfo gibt es nicht. Ersatz: die App im Vordergrund, dazu ein offener Dialog des LG
var WEBOS4 = fs.existsSync(path.join(__dirname, '../webos4')), dialoge4 = {}, unten4 = '', MENUE4 = 'siriremote.menu';
var ueber4 = WEBOS4 && new (require('./ueberlagerung').Ueberlagerung)(function () { fenster4(); });
function fenster4() {
  if (!WEBOS4 || state.foreground === undefined || state.foreground === null) return;
  if (state.foreground !== MENUE4) unten4 = state.foreground; // unser Menue liegt darueber, das Bild dahinter bleibt
  var l = unten4 ? [{ appId: unten4, windowType: '_WEBOS_WINDOW_TYPE_CARD' }] : [];
  if (state.foreground === MENUE4 || menu.offen && menu.offen.da) l.push({ appId: MENUE4, windowType: '_WEBOS_WINDOW_TYPE_OVERLAY' });
  if (Object.keys(dialoge4).length) l.push({ appId: 'com.webos.app.notification', windowType: '_WEBOS_WINDOW_TYPE_ALERT' });
  fenster({ windows: l.concat(ueber4.fenster()) });
}
function dialog4(m) {
  if (!WEBOS4) return; var a = m.alertInfo || {}, id = a.alertId || a.timestamp || 1;
  // Die Kennung beim Schliessen kann eine andere sein als beim Oeffnen (alertId oder nur timestamp). Es ist immer nur ein Dialog zu sehen: Schliessen raeumt alle ab
  if (/close/i.test(m.alertAction || '')) dialoge4 = {}; else if (/open/i.test(m.alertAction || '')) dialoge4[id] = 1; else return;
  fenster4();
}
lunaSubscribe('foreground', 'luna://com.webos.applicationManager/getForegroundAppInfo', { subscribe: true }, function (m) {
  if (m.appId === undefined) return;
  if (m.appId !== state.foreground) dialoge4 = {}; // ein Dialog ueberlebt den Wechsel der App nicht, sonst blieben die Tasten beim LG
  state.foreground = m.appId;
  setImmediate(fenster4); start.fg(m.appId); broadcast('foreground', { appId: m.appId });
  log('[fg]', m.appId);
});

// Auswahl fuer die Einstellungen: installierte Apps und Namen der Eingaenge
var apps = [], inputs = [], cecNein = new cecmenue.Merker({ file: path.join(__dirname, 'cec-abgelehnt.json'), log: log });
var lgApps = new (require('./lgapps').LgApps)({ luna: quickmenu.lunaOnce, neu: function (l) { apps = l; log('[apps]', l.length, 'auf dem LG'); applySettings(); melden(); } });
// Glasshouse auf demselben LG, siehe glasshouse.js
var glh = new (require('./glasshouse').Glasshouse)({ luna: quickmenu.lunaOnce, log: log, hinweis: hinweis, neu: function () { melden(); }, ordner: process.env.GLASSHOUSE });
lunaSubscribe('apps', require('./lgapps').URL, { subscribe: true }, function (m) { lgApps.meldung(m); });
// Geraete, die sich an diesem Anschluss per CEC gemeldet haben. Der LG merkt sie sich, auch wenn sie nicht mehr stecken
function cecNamen(d) { return (Array.isArray(d.subList) ? d.subList : []).filter(function (x) { return x && x.id === 'SIMPLINK'; }).map(function (x) { return String(x.osdName || '').slice(0, 40); }); }
function simplink(d) { return (Array.isArray(d.subList) ? d.subList : []).filter(function (y) { return y && y.id === 'SIMPLINK'; })[0] || {}; }
function cecTyp(d) { return simplink(d).cecpDevType || 0; }
// Apple TV am Anschluss: am Namen oder, wenn er umbenannt ist, an Apples Herstellerkennung
function istApple(d) { return d.cec.some(function (n) { return /apple ?tv/i.test(n); }) || d.marke === 0x0010fa; }
function cecMarke(d) { return simplink(d).vendorId || 0; }
// Haengt am Anschluss nur ein Receiver (Typ 5 = CEC-Adresse 5), fragt cechalten ihn zuerst. Mit einem Player dahinter bleibt es bei der Suche
function cecErst(d) { var l = (Array.isArray(d.subList) ? d.subList : []).filter(function (x) { return x && x.id === 'SIMPLINK'; }); return l.length === 1 && l[0].cecpDevType === 5 ? 5 : 0; }
function cecAdresse(port) { var d = inputs.filter(function (x) { return x.port === port && /^HDMI_/.test(x.id); })[0]; return d ? d.erst : 0; }
lunaSubscribe('eingaenge', 'luna://com.webos.service.eim/getAllInputStatus', { subscribe: true }, function (m) {
  if (Array.isArray(m.devices)) { m.devices.forEach(function (d) { if (/^HDMI_/.test(d.id)) cecNein.geraet(d.port, cecNamen(d).join()); }); inputs = m.devices.map(function (d) { return { id: d.id, port: d.port, label: d.label, steckt: d.hdmiPlugIn === true, cec: cecNamen(d), erst: cecErst(d), typ: cecTyp(d), marke: cecMarke(d), icon: d.icon }; }); applySettings(); }
});

// ---------------------------------------------------------------- hidraw
function readUevent(node) {
  var out = {};
  try {
    fs.readFileSync('/sys/class/hidraw/' + node + '/device/uevent', 'utf8').split('\n').forEach(function (l) {
      var i = l.indexOf('=');
      if (i > 0) out[l.slice(0, i)] = l.slice(i + 1);
    });
  } catch (e) { /* Knoten verschwunden */ }
  return out;
}

function openHidraw(node) {
  var ue = readUevent(node);
  var info = {
    node: node, name: ue.HID_NAME || '?', id: ue.HID_ID || '?',
    phys: ue.HID_PHYS || '', uniq: ue.HID_UNIQ || '', driver: ue.DRIVER || '',
    open: false, count: 0, last: null, history: [], error: null
  };
  state.hidraw[node] = info;
  an('hid', 'hidraw', publicHidraw());

  // Ohne Warten lesen: Ein haengendes Lesen hielte einen Thread fest und liesse sich nicht beenden
  fs.open('/dev/' + node, fs.constants.O_RDONLY | fs.constants.O_NONBLOCK, function (err, fd) {
    if (err) { info.error = err.code; log('[hidraw] open', node, err.code); an('hid', 'hidraw', publicHidraw()); return; }
    info.open = true; an('hid', 'hidraw', publicHidraw());
    var buf = Buffer.alloc(512);
    (function loop() {
      if (state.hidraw[node] !== info) return fs.close(fd, function () {}); // niemand sieht mehr zu
      fs.read(fd, buf, 0, buf.length, null, function (e, n) {
        if (e && e.code === 'EAGAIN') return setTimeout(loop, 30);
        if (e || n === 0) {
          info.open = false; info.error = e ? e.code : 'EOF'; fs.close(fd, function () {});
          return an('hid', 'hidraw', publicHidraw());
        }
        var rep = { node: node, t: Date.now(), len: n, hex: buf.slice(0, n).toString('hex') };
        info.count++; info.last = rep; info.history.push(rep); if (info.history.length > REPORT_HISTORY) info.history.shift();
        an('hid', 'report', rep); loop();
      });
    })();
  });
}

function publicHidraw() {
  return Object.keys(state.hidraw).sort().map(function (k) {
    var h = state.hidraw[k];
    return { node: h.node, name: h.name, id: h.id, phys: h.phys, uniq: h.uniq, driver: h.driver,
             open: h.open, count: h.count, error: h.error, last: h.last };
  });
}

// Nur solange eine Diagnoseseite die Rohdaten zeigt
function scanHidraw() {
  var nodes = [], da = clients.some(function (c) { return c.will.hid; });
  if (da) try { nodes = fs.readdirSync('/sys/class/hidraw'); } catch (e) { /* keiner */ }
  Object.keys(state.hidraw).forEach(function (n) { if (nodes.indexOf(n) < 0) { delete state.hidraw[n]; an('hid', 'hidraw', publicHidraw()); } });
  // neu, oder geschlossen und erneut vorhanden (z. B. nach Reconnect)
  nodes.forEach(function (n) { var h = state.hidraw[n]; if (!h || !h.open && h.error) openHidraw(n); });
}
setInterval(scanHidraw, 2000);

// ---------------------------------------------------------------- Tasten an den LG
// Abschalten: Datei "steuerung-aus" neben server.js anlegen (wirkt sofort)
var OFF_FILE = path.join(__dirname, 'steuerung-aus');
var control = { enabled: true, ready: false, playState: null, last: null, sent: 0 };
if (!WEBOS4) lunaSubscribe('media', 'luna://com.webos.media/getForegroundAppInfo', { subscribe: true }, function (m) {
  var f = (m.foregroundAppInfo || [])[0];
  // HDMI/Live-TV melden immer 'playing' -> nicht auswertbar, dann wechselt der Mapper selbst ab
  control.playState = f && f.type === 'media' ? f.playState || null : null;
});
var sender = new lgkeys.Sender(process.env.NETINPUT_SOCK || '/tmp/netinput.pointer.sock', log);
var halter = new lgkeys.Holder(log);
// Farbton und Dynamikumfang des Bildes, damit die Menues dazu passen (nur lesen). Nach jedem Oeffnen nachgefragt, falls das Abo einen Wechsel des Eingangs auslaesst
var bild = {};
function bildGelesen(m) { if (m.returnValue !== false && bildton.lies(bild, m)) log('[bildton]', bild.bereich, bild.farbton, bild.licht); }
lunaSubscribe('bildton', 'luna://com.webos.settingsservice/getSystemSettings', Object.assign({ subscribe: true }, bildton.ABO), bildGelesen);
var menu = new eigenmenue.Menue({ ruhe: function () { return conf.menueZeit; }, belegt: function () { return klingel.aktiv() || mitteilung.offen(); }, wach: function () { return lgAn; }, bilder: function () { return settings.benutzt(conf).map(function (a) { var p = anschluss.port(a); return p ? hdmiBild(p).logo : a; }).filter(function (a) { return /^(APP|ATV|LOGO|EIGEN):/.test(a); }); }, ton: function () { setTimeout(function () { quickmenu.lunaOnce('luna://com.webos.settingsservice/getSystemSettings', bildton.ABO, bildGelesen); }, 1000); return bildton.ton(bild, conf.menueTon); }, log: log, luna: quickmenu.lunaOnce, dialog: new quickmenu.QuickMenu(log), port: PORT, starte: function (p) { ausfuehren(p, function (e) { if (e) log('[menue] Start', e); }); } });
// webOS 4: Eine vorab geladene oder versteckte Seite behaelt dort die Tasten, der LG wirkt eingefroren (C9, 28.12.2026). Darum erst beim Oeffnen starten und danach beenden
if (WEBOS4) {
  menu.tasten = true; menu.erst = menu.frist = 6000; menu.laden = menu.nachladen = function () { menu.laedt = false; };
  // Das Ende der vorigen Seite meldet der LG manchmal erst, wenn die naechste schon offen ist. Haelt sie ihre Verbindung, lebt sie noch
  menu.leben = function (ev) {
    var o = menu.offen; function ende() { eigenmenue.Menue.prototype.leben.call(menu, ev); fenster4(); }
    if (!ev || ev.appId !== MENUE4 || ev.event !== 'stop' || !o || !o.da) return ende();
    setTimeout(function () { if (menu.offen !== o || !o.strom) { if (menu.offen === o) ende(); } }, 400);
  };
  menu.zu = function (cb) { eigenmenue.Menue.prototype.zu.call(menu, cb || function () {}); setImmediate(fenster4); };
}
// Video-Klingel, siehe klingel.js. Siri-Taste und TV-Taste gehoeren ihr, solange sie zu sehen ist
var klingel = new klingeln.Klingel({ log: log, luna: quickmenu.lunaOnce, port: PORT, konf: function () { return conf.klingel; }, darf: function () { return control.enabled && lgAn && !bildAus; }, vorher: function () { menu.raus(); mitteilung.unterbrich(); }, farbe: function () { return bildton.ton(bild, conf.menueTon); },
  ruf: function (d, x, cb) { return satellit.geraet.ruf(d, x, cb); }, dekoder: sprache.dekoder, hinweis: function (t) { satellit.o.hinweis(t); }, pause: function () { return conf.klingel.pause ? filmPause('[klingel]') : null; }, tonAn: tonAn });
// Mitteilungen aus Home Assistant, siehe mitteilung.js. Solange nur der Hinweis zu sehen ist, gehen die Tasten weiter an den Film (ohneHinweis)
var mitteilung = new Mitteilung({ log: log, luna: quickmenu.lunaOnce, port: PORT, konf: function () { return conf.mitteilungen; }, darf: function () { return control.enabled && lgAn && !bildAus; }, farbe: function () { return bildton.ton(bild, conf.menueTon); },
  // Kein anderes Fenster von uns, kein Dialog und keine Tastatur des LG
  frei: function () { return !klingel.aktiv() && !sprechbild.s && !menueDa() && !lgFeld.offen && !(windows || []).some(function (w) { return /ALERT|KEYBOARD/.test(w.windowType); }); },
  sende: function (k) { if (control.enabled) sender.send(k); }, melde: function (n, d) { return satellit.geraet.melde(n, d); } });
function ohneHinweis(l) { l = glh.ohneBalken(l); return mitteilung.nurHinweis() ? (l || []).filter(function (w) { return w.appId !== 'siriremote.menu'; }) : l; }
function mitteilungAktionen() {
  function zeig(x) { mitteilung.neu(x); }
  return [{ name: 'mitteilung', felder: [['titel', 'text'], ['text', 'text'], ['aktionen', 'liste']], tu: zeig },
    { name: 'mitteilung_erweitert', felder: [['titel', 'text'], ['text', 'text'], ['aktionen', 'liste'], ['symbol', 'text'], ['kennung', 'text'], ['sekunden', 'zahl']], tu: zeig },
    { name: 'mitteilung_entfernen', felder: [['kennung', 'text']], tu: function (x) { mitteilung.weg(x.kennung); } }];
}
var tonweg = new Tonweg({ log: log, luna: quickmenu.lunaOnce, file: path.join(__dirname, 'tonweg.json'), gerichtet: function () { satellit.o.hinweis(T('Tonausgang war verstellt und ist wieder richtig')); } });
// Gleich nach dem Start und noch einmal, falls der LG da noch nicht antwortet
function tonPruefen() { [5000, 45000].forEach(function (ms) { setTimeout(function () { if (!lgAn) return; tonweg.nachholen(); tonweg.pruefe(conf.klingel.tonStart); }, ms); }); }
tonPruefen();
function tonAn() { var m = /^com\.webos\.app\.(hdmi[1-4])$/.exec(state.foreground || ''); return conf.klingel.tonweg && m ? tonweg.an(m[1]) : null; }
// Film auf dem Apple TV anhalten, wenn er hinter der Klingelansicht oder Sprachanzeige liegt -> Funktion zum Weiterlaufen; null, wenn er vorher sicher stand
function atvDahinter() { return !!conf.atvPort && (windows || []).some(function (w) { return w.appId === 'com.webos.app.hdmi' + conf.atvPort; }); }
function filmPause(wer) {
  if (!conf.atvNetz || !atvDahinter()) return null;
  if (!netz || !netz.ready) { log(wer, 'Film: Apple TV nicht verbunden'); return null; }
  var lief = netz.spielt(); log(wer, 'Film', lief === null ? 'unklar' : lief ? 'laeuft' : 'steht', 'Angebot', netz.medien); if (lief === false) return null;
  netz.spiele(false).then(function () { log(wer, 'Film angehalten'); }, function (e) { log(wer, 'Film anhalten:', e.message); });
  // Manche Apps bieten immer Play und Pause an, dann ist unklar, ob der Film lief. Weiterlaufen ist dort das Erwartete
  return function () { if (!lgAn || bildAus || !atvDahinter() || !netz) return; netz.spiele(true).then(function () { log(wer, 'Film laeuft weiter'); }, function (e) { log(wer, 'Film weiter:', e.message); }); };
}
// ruf: siehe settings.aufruf; cb(Fehlertext oder null)
function ausfuehren(ruf, cb) {
  if (ruf.fav) { menu.toggle(favSeite(ruf.addr)); return cb(null); }
  if (ruf.liste) {
    var p = ruf.liste === 'bild' ? cecmenue.listePort(cecPort(), conf.cec, conf.atvPort) : ruf.liste;
    if (p) menu.toggle(cecSeite(p, ruf.addr));
    else hinweis(T('Kein HDMI-Ger\u00e4t f\u00fcr CEC-Befehle im Bild'));
    return cb(null);
  }
  if (ruf.cec) { cecSende(ruf.cec, ruf.port); return cb(null); } // Ablehnung meldet cecSende selbst
  if (ruf.atv) return atvStart(ruf.atv, cb);
  if (ruf.glh) return glh.tu(ruf.glh, cb);
  quickmenu.lunaOnce(ruf.url, ruf.params, function (m) {
    if (!m.returnValue && ruf.sonst) return ausfuehren(ruf.sonst, cb);
    cb(m.returnValue ? null : m.errorText || 'Fehler');
  });
}
// Nach dem Einschalten, siehe start.js. Marke in /tmp: ein Neustart nur des Daemons zaehlt nicht als Einschalten
var START_MARKE = '/tmp/siriremote-start';
var start = new Start({ log: log, ziel: function () { return conf && control.enabled ? conf.start : ''; },
  app: function () { return conf.start.indexOf('ATV:') ? conf.start.slice(4) : 'com.webos.app.hdmi' + conf.atvPort; },
  starte: function (a, cb) { ausfuehren(settings.aufruf(a), cb); },
  zeige: function (cb) { ausfuehren({ url: 'luna://com.webos.applicationManager/launch', params: { id: start.o.app() } }, cb); },
  grund: function (cb) { quickmenu.lunaOnce('luna://com.webos.service.tvpower/power/getPowerOnReason', {}, function (m) { cb(m.reason); }); },
  frisch: function () { try { if (fs.existsSync(START_MARKE)) return false; fs.writeFileSync(START_MARKE, ''); return parseFloat(fs.readFileSync('/proc/uptime', 'utf8')) < 120; } catch (e) { return false; } } });
function sent(key, ok) { control.last = { key: key, ok: ok, t: Date.now() }; broadcast('sent', control.last); }
lunaSubscribe('alerts', 'luna://com.webos.notification/getAlertNotification', { subscribe: true }, function (m) { dialog4(m); menu.onAlert(m); pinDialog.onAlert(m); freigaben.onAlert(m); mitteilung.onAlert(m); });
// webOS 4: Lauter und Leiser an ein Audiosystem am ARC im Takt, siehe lautakt.js
var tonAusgang = '', lautakt = new (require('./lautakt').Lautakt)({ sende: function (k) { return control.enabled && sender.send(k); }, an: function () { return WEBOS4 && tonAusgang === 'external_arc'; } });
if (WEBOS4) lunaSubscribe('tonausgang', 'luna://com.webos.settingsservice/getSystemSettings', { category: 'sound', keys: ['soundOutput'], subscribe: true }, function (m) {
  var a = (m.settings || {}).soundOutput; if (a && a !== tonAusgang) { tonAusgang = a; log('[tonweg] Ausgang', a); }
});
var mapper = new lgkeys.Mapper({
  frueh: function (a, addr, ja) { if (!ja) return menu.verwirf(); if (control.enabled && lgAn && !bildAus && (a === 'FAV' || a === 'MENU')) menu.bereit(a === 'FAV' ? favSeite(addr) : menuSeite(addr)); },
  mapFor: function (ev) { var m = belegung[ev.address] || belegung.alle; return ev.name === 'Siri' && siriWeg(true, ev.address) ? Object.assign({}, m, { Siri: Object.assign({ warten: true }, m.Siri) }) : m; },
  action: function (a, addr) {
    if (!control.enabled) return;
    if (a === 'MENU') { menu.toggle(menuSeite(addr)); return sent(T('Shortcuts'), true); }
    if (a === 'FAV') { menu.toggle(favSeite(addr)); return sent(T('Favoriten'), true); }
    var ruf = settings.aufruf(a); ruf = Object.assign({ addr: addr }, ruf);
    ausfuehren(ruf, function (e) { log('[start]', a, e ? 'Fehler: ' + e : 'ok'); sent(label(a), !e); });
  },
  // Faehrt der LG nachts neu hoch und bleibt im Standby, gibt es seinen Tasten-Socket noch nicht: Dann schaltet Ein/Aus ueber tvpower ein
  send: function (k, halten) { return control.enabled && (/^VOLUME/.test(k) ? lautakt.send(k, halten) : k === 'MUTE' && tonAtv() ? stummAtv() : sender.send(k) || (k === 'POWER' && !lgAn && (weck.schalteEin(), true))); },
  press: function (k, down) { return (control.enabled || !down) && halter.set(k, down); },
  isPlaying: function () { return control.playState === null ? null : control.playState === 'playing'; },
  onSent: function (k, ok) {
    if (!control.enabled) return;
    if (ok) { menu.onKey(k); freigaben.onKey(k); klingel.onKey(k); mitteilung.onKey(k); }
    control.last = { key: k, ok: ok, t: Date.now() }; if (ok) control.sent++;
    log('[lg]', k, ok ? 'gesendet' : 'NICHT gesendet');
    broadcast('sent', control.last);
  }
});
// HDMI-Geraete: Ist ein Anschluss mit eingeschalteter CEC-Steuerung im Vordergrund, gehen die Tasten per CEC dorthin. Beim LG bleiben Siri,
// Ein/Aus, Lautstaerke und Stumm (ausser mit atvTon) sowie alles, solange ein LG-Menue offen ist.
// Alle sichtbaren Fenster: Liegt ein LG-Menue (Einstellungen, Schnelleinstellungen, Startleiste, Dialog) ueber HDMI, steht es
// hier zusaetzlich. getForegroundAppInfo meldet dann weiter nur HDMI. Ohne Meldung gehen die Tasten an den LG.
var windows = null;
// Anschluss, der gerade gesteuert wird, 0 = keiner (Tasten an den LG)
function cecPort() { for (var i = 1; i <= 4; i++) if (conf && conf.cec[i - 1] && atvkeys.onlyApp(ohneHinweis(windows), 'com.webos.app.hdmi' + i)) return i; return 0; }
// webOS 4 laesst uns keine CEC-Tasten senden. Ohne Netzverbindung gehen sie darum an den LG, der sie per SIMPLINK selbst weitergibt
function atvActive() { return cecPort() > 0 && (!WEBOS4 || atvDirekt() && !!netz && netz.ready); }
function istAppleTv() { var p = cecPort(); return p > 0 && p === conf.atvPort; }
if (!WEBOS4) lunaSubscribe('fenster', 'luna://com.webos.surfacemanager/getForegroundWindowInfo', { subscribe: true }, fenster);
function fenster(m) {
  if (!m.windows) return;
  var a = windows ? cecPort() : null; windows = m.windows;
  var b = cecPort();
  if (a !== b) log('[ziel]', b ? 'HDMI ' + b : 'LG', windows.map(function (w) { return w.appId; }).join(' + '));
  netzWunsch(); if (pinDialog) pinZeigen();
}
var atvSender = new atvkeys.Sender(quickmenu.lunaOnce, log, new atvkeys.Helper(path.join(__dirname, 'cechalten'), log));
var umschalter = new atvkeys.Switcher(log);
var atvMapper = new lgkeys.Mapper({
  map: atvkeys.MAP,
  send: function (k) { return control.enabled && atvSender.send(k); },
  press: function (k, down) { return (control.enabled || !down) && atvSender.press(k, down, cecPort(), cecAdresse(cecPort())); },
  onSent: function (k, ok) {
    if (!control.enabled) return;
    if (ok && istAppleTv()) umschalter.key(k);
    control.last = { key: 'CEC: ' + k, ok: ok, t: Date.now() }; if (ok) control.sent++;
    log('[atv]', k, ok ? 'gesendet' : 'verworfen');
    broadcast('sent', control.last);
  }
});
// Apps auf dem Apple TV starten. Fehler zeigt der LG als Hinweis, sonst bliebe der Tastendruck ohne jede Reaktion
var atvApps = new AtvApps({ file: path.join(__dirname, 'atv-apps.json'), log: log, link: function () { return netz; },
  bereit: function () { return !netz ? M('Apple TV ist nicht gekoppelt') : !conf.atvNetz ? M('Steuern \u00fcbers Netz ist aus') : !conf.atvPort ? M('Anschluss des Apple TV fehlt') : null; },
  imBild: function () { return (windows || []).some(function (w) { return w.appId === 'com.webos.app.hdmi' + conf.atvPort; }); },
  zeige: function () { quickmenu.lunaOnce('luna://com.webos.applicationManager/launch', { id: 'com.webos.app.hdmi' + conf.atvPort }, function (m) { if (!m.returnValue) log('[atv-apps] Eingang', m.errorText); }); },
  geaendert: function () { melden(); } });
function atvStart(id, cb) {
  var name = atvApps.name(id);
  atvApps.start(id, function (e) {
    if (!e) umschalter.set(false); // die gestartete App loest den App-Umschalter ab
    else if (e !== 'ersetzt') hinweis(T('{0} startet nicht: {1}', name, T(e)));
    log('[atv-apps]', id, e || 'gestartet'); cb(e);
  });
}
// Apple TV direkt uebers Netz (Companion, wie die Remote-App), sonst CEC. Zugangsdaten entstehen beim Koppeln per PIN.
var NETZ_FILE = path.join(__dirname, 'companion-zugang.json'), netz = null, lgAn = true;
// Der Port des Apple TV wechselt. Den zuletzt gefundenen merken, damit es nach einem Neustart sofort geht
var ORT_FILE = path.join(__dirname, 'companion-ort.json');
function ortLesen(name) { try { var w = JSON.parse(fs.readFileSync(ORT_FILE, 'utf8')); return w.name === name && w.host && w.port > 0 ? w : null; } catch (e) { return null; } }
function ortMerken(name, w) { fs.writeFile(ORT_FILE, JSON.stringify({ name: name, host: w.host, port: w.port, lokal: w.lokal }), function (e) { if (e) log('[companion] Port nicht gemerkt:', e.message); }); }
function netzStart(creds) { if (netz) netz.want(false, true); netz = new Link({ creds: creds, log: log, wo: ortLesen(creds.device_name), ort: function (w) { ortMerken(creds.device_name, w); }, bereit: function (l) { atvApps.verbunden(l); } }); netzWunsch(); }
// Verbindung zum Apple TV loesen: Zugangsdaten loeschen, danach wieder nur CEC. Der Eintrag am Apple TV bleibt, den entfernt man dort.
function netzLoesen() {
  koppeln.vergiss(); try { fs.unlinkSync(NETZ_FILE); } catch (e) { if (e.code !== 'ENOENT') throw e; }
  if (netz) netz.want(false, true); netz = null; atvApps.leer(); log('[companion] Verbindung geloest, Zugangsdaten geloescht'); melden();
}
function netzWunsch() { if (netz && conf) netz.want(lgAn && (conf.atvNetz && (istAppleTv() || klingel && klingel.aktiv() && conf.klingel.pause && atvDahinter() || sprechbild && sprechbild.s && conf.antwortPause && atvDahinter()) || tonHier())); }
try { netzStart(JSON.parse(fs.readFileSync(NETZ_FILE, 'utf8'))); } catch (e) { log('[companion]', e.code === 'ENOENT' ? 'nicht gekoppelt, Apple TV nur per CEC' : 'Zugangsdaten nicht lesbar'); }
var koppeln = new Koppeln({ log: log, emit: function (s) { broadcast('atv', s); }, done: function (creds) {
  if (!netz || netz.creds.atv_id !== creds.atv_id) atvApps.leer();
  fs.writeFileSync(NETZ_FILE + '.neu', JSON.stringify(creds), { mode: 384 }); fs.renameSync(NETZ_FILE + '.neu', NETZ_FILE); // 0600
  try { fs.unlinkSync(ORT_FILE); } catch (e) { /* gab es nicht */ }
  netzStart(creds); melden();
}, zeigen: function () {
  appVorher = state.foreground === APP_ID;
  if (!conf.atvPort || atvImBild()) return;
  return luna('luna://com.webos.applicationManager/launch', { id: 'com.webos.app.hdmi' + conf.atvPort }).then(function () { return new Promise(function (r) { setTimeout(r, 1500); }); });
}, foto: function () {
  // Nur waehrend der Kopplung und nur, wenn der Apple TV im Bild ist; die Datei wird sofort geloescht
  if (!atvImBild()) return Promise.reject(new Error(M('Apple TV nicht im Bild')));
  return luna('luna://com.webos.service.capture/executeOneShot', { path: PIN_BILD, method: 'VIDEO', width: 1920, height: 1080, format: 'BMP' }).then(function () {
    var b = fs.readFileSync(PIN_BILD); fs.unlinkSync(PIN_BILD); return b;
  });
}, dialog: function (z) { pinWunsch = z; pinZeigen(); }, fertig: function () { if (appVorher) { appVorher = false; quickmenu.lunaOnce('luna://com.webos.applicationManager/launch', { id: APP_ID }, function () {}); } } });
// Unsere Knoepfe liegen als Dialog ueber dem Bild, die Aufnahme (VIDEO) enthaelt sie nicht
function atvImBild() { return !!conf.atvPort && atvkeys.onlyApp((windows || []).filter(function (w) { return !/ALERT/.test(w.windowType); }), 'com.webos.app.hdmi' + conf.atvPort); }
// Nur ueber dem Apple TV; der Fensterwechsel kommt manchmal erst nach der PIN
var pinWunsch = null;
function pinZeigen() { pinDialog.setze(pinWunsch && atvImBild() ? pinWunsch : null); }
var pinDialog = new quickmenu.PinDialog(log, 'io.github.chochb.remoteproxy', function () { koppeln.uebernehmen(); });
var APP_ID = 'io.github.chochb.remoteproxy', PIN_BILD = '/tmp/siriremote-pin.bmp', appVorher = false;
function luna(url, p) { return new Promise(function (ok, no) { quickmenu.lunaOnce(url, p, function (m) { if (m.returnValue === false) no(new Error(m.errorText || 'luna')); else ok(m); }); }); }
// Kommt eine Taste nicht ueber das Netz: sonst per CEC, auf webOS 4 an den LG (SIMPLINK, siehe atvActive). Lautstaerke fiele auch per CEC weg
var ohneNetz = !WEBOS4 ? atvMapper : { release: function (n) { mapper.release(n); }, button: function (ev) { if (!/^Vol/.test(ev.name)) mapper.button(ev); } };
var atvTasten = new Tasten({ link: { key: function (k, down) { return !!netz && netz.key(k, down); } }, cec: ohneNetz,
  direkt: function (name) { return /^Vol/.test(name) ? tonAtv() : atvDirekt(); },
  onSent: function (k) {
    umschalter.key(k); control.last = { key: 'Apple TV: ' + k, ok: true, t: Date.now() }; control.sent++;
    log('[atv]', k, 'direkt'); broadcast('sent', control.last);
  } });
var router = new atvkeys.Router({ lg: mapper, atv: atvTasten, active: atvActive, ton: tonAtv,
  eigen: new atvkeys.Eigen({ lg: mapper, atv: atvTasten, belegung: function (ev) { return belegung[ev.address] || belegung.alle; } }), geraet: new cecmenue.Geraet({
    port: cecPort, apple: function (p) { return p === conf.atvPort; }, belegung: function (p) { return conf.hdmi[p - 1]; }, allgemein: function (ev) { return belegung[ev.address] || belegung.alle; },
    dort: function (n, down) { atvTasten.button({ name: n, down: down }); },
    home: function () { if (!WEBOS4) return atvMapper.out('HOME'); atvTasten.button({ name: 'TV', down: true }); atvTasten.button({ name: 'TV', down: false }); }, sende: cecSende, lg: function (a, addr) { mapper.out(a, addr); } }) });
// CEC-Funktion ans Geraet senden. Was das Geraet ablehnt, zeigt der LG als Hinweis und die App in der Auswahl
function cecSende(id, port) {
  if (!control.enabled) return;
  var d = inputs.filter(function (x) { return x.port === port && /^HDMI_/.test(x.id); })[0], namen = d ? d.cec.join() : '', wer = d && d.cec[0] || settings.inputName(inputs, port), was = T(cecmenue.eintrag(id)[1]);
  function fertig(err) {
    control.last = { key: 'CEC: ' + id.slice(4), ok: !err, t: Date.now() }; if (!err) control.sent++;
    log('[cec] HDMI', port, id, err || 'gesendet'); broadcast('sent', control.last);
    var nein = err === 'err abgelehnt'; if ((!err || nein) && cecNein.setze(port, namen, id, nein)) melden();
    if (err) hinweis(err === 'err gerade nicht' ? T('{0} nimmt \u201e{1}\u201c gerade nicht an', wer, was) : nein ? T('{0} kennt \u201e{1}\u201c nicht', wer, was) : T('{0} antwortet nicht auf \u201e{1}\u201c', wer, was));
  }
  if (!atvSender.tap(cecmenue.code(id), port, fertig, cecAdresse(port))) log('[cec] HDMI', port, id, 'verworfen');
}
// Ton ueber den Apple TV (HomePods): Lauter und Leiser laufen ueber den Router, Stumm hier, damit lang und doppelt am LG bleiben
function tonAtv() { return !!netz && control.enabled && tonHier(); }
// Mit atvTonImmer immer, egal was der LG zeigt (Menue, Startseite, eigene App). Die Verbindung bleibt dann stehen, solange der LG an ist
function tonHier() { return conf.atvTon && conf.atvNetz && (conf.atvTonImmer || istAppleTv()); }
function stummAtv() { var ok = netz.key('MUTE', true); if (ok) netz.key('MUTE', false); log('[atv] MUTE', ok ? 'direkt' : 'verworfen, keine Verbindung'); return ok; }
function controlState() { control.ready = sender.ready; return control; }
setInterval(function () {
  var on = !fs.existsSync(OFF_FILE);
  if (on !== control.enabled) { control.enabled = on; log('[lg] Steuerung', on ? 'an' : 'aus'); broadcast('control', controlState()); }
}, 2000);
control.enabled = !fs.existsSync(OFF_FILE);

// Wischen = Pfeiltasten. Abschalten in den Einstellungen oder per Datei "touch-aus" (Tasten laufen weiter)
var TOUCH_OFF = path.join(__dirname, 'touch-aus'), touchOn = !fs.existsSync(TOUCH_OFF);
setInterval(function () { var on = !fs.existsSync(TOUCH_OFF); if (on !== touchOn) { touchOn = on; wischEnde(); log('[touch]', on ? 'an' : 'aus'); } }, 2000);
// Je Remote eigenes Wischen; Tasten und Wische aller Remotes laufen in merge zusammen
var merge = new remote.Merge(function (ev) { router.button(ev); }), swipes = {};
var fingerPlatz = { wer: null };
function atvDirekt() { return control.enabled && conf.atvNetz && istAppleTv(); }
function wischen(addr) {
  function regel() { return settings.fuer(conf, addr).touch; }
  // Pfeil aus einem Wisch: gleicher Weg wie eine Taste, im App-Umschalter gedreht
  function pfeil(ev) { if (ev.down) { log('[touch]', ev.name); benutzt(addr); } var w = umschalter.swipe(ev, istAppleTv(), addr); w.address = addr; if (!menu.taste('wisch ' + addr, ev.name, ev.down)) merge.button('wisch ' + addr, w); }
  if (!swipes[addr]) {
    swipes[addr] = new finger.Weiche(new touch.Touch(pfeil), new finger.Finger({ platz: fingerPlatz, aktiv: atvDirekt, taste: pfeil,
      sende: function (x, y, was, zeit) { return !!netz && netz.touch(x, y, was, zeit); },
      beginn: function () { log('[touch] echt'); benutzt(addr); umschalter.last = Date.now(); } }),
      { echt: function () { return regel().echt && atvDirekt() && !!netz && netz.ready; }, pfeil: function () { return regel().on; } });
    tempo(addr);
  }
  return swipes[addr];
}
// Offenes Rad (rad.js): Der Finger stellt dort die Auswahl, statt Pfeiltasten oder Apple TV zu bedienen. Liegt er beim Schliessen noch auf, zaehlt er bis zum Abheben nicht
var radFinger = {};
// Antippen als Tasten (tippen.js), belegbar als TippenLinks.short, .double, .long usw. Der Apple TV bekommt davon nichts: finger.js sendet erst, wenn der Finger wandert
var tippen = require('./tippen'), tipp = new tippen.Tippen(function (addr, feld) { mapper.warte('Tippen' + feld, addr, tippen.MAX_MS + 50); }, function (addr) { return !!(weck && weck.gen1[addr]); });
tipp.verworfen = function (addr, text) { log('[touch]', text + ', Remote ' + addr.slice(-5)); };
function menueDa() { return !!menu.offen && Date.now() - menu.offen.t < 1000 || (ohneHinweis(windows) || []).some(function (w) { return w.appId === 'siriremote.menu'; }); }
function tippTouch(addr, t, frei) {
  if (!frei || bildAus || menueDa() || klingel.aktiv()) tipp.nein(addr, 'Menue, Klingel oder Bild aus'); // vor touch(), damit das Abheben gleich nicht zaehlt
  var ja = tipp.touch(addr, t); if (!frei || bildAus || menueDa() || klingel.aktiv()) tipp.nein(addr, 'Menue, Klingel oder Bild aus');
  var n = ja && 'Tippen' + ja.feld, b = ja && (belegung[addr] || belegung.alle)[n]; if (!b || ja.lang && !b.long) { if (ja) log('[touch]', n, ja.lang ? 'lang' : '', 'erkannt, nicht belegt'); return; }
  log('[touch]', n, ja.lang ? 'lang' : ''); benutzt(addr);
  if (ja.lang) { mapper.flush(); return mapper.out(b.long, addr); }
  [true, false].forEach(function (d) { merge.button('tipp ' + addr, { name: n, down: d, address: addr }); });
}
// Waehlt diese Remote im Rad nur durch Kreisen? Schwarze haben keinen Ring, ohne Touchpad bleiben die Pfeile
function mitRing(addr) { var r = settings.fuer(conf, addr).touch; return conf.radRing && !(weck && weck.gen1[addr]) && touchOn && (r.on || r.echt); }
// Pfeiltasten sitzen auf dem Ring: Im Rad starten sie dann den gewaehlten Eintrag oder tun nichts. true = nicht weitergeben
var ringTasten = {};
function ringTaste(addr, ev) {
  var k = addr + ev.name; if (!ev.down) { var war = ringTasten[k]; delete ringTasten[k]; return !!war; }
  if (!/^(Up|Down|Left|Right)$/.test(ev.name) || !menu.radAn(windows) || !mitRing(addr)) return false;
  ringTasten[k] = true; if (conf.radKlick || !conf.radLos) menu.klick(); return true;
}
function radTouch(addr, t) {
  var da = t.fingers.some(function (x) { return x.pressure > 0; }), r = settings.fuer(conf, addr).touch;
  if (menu.radAn(windows) && (r.on || r.echt)) {
    if (da && !radFinger[addr]) { wischen(addr).end(); benutzt(addr); }
    menu.wisch(addr, t, mitRing(addr)); radFinger[addr] = da ? Date.now() : 0; return true;
  }
  if (!da || !radFinger[addr] || Date.now() - radFinger[addr] > 300) { radFinger[addr] = 0; return false; }
  radFinger[addr] = Date.now(); return true;
}
// Eine Stufe fuer beides: Pfeiltasten und Finger am Apple TV
function tempo(addr) { var s = swipes[addr], t = settings.fuer(conf, addr).touch, sp = settings.SPEEDS[t.speed - 1]; s.pfeile.first = sp[0]; s.pfeile.next = sp[1]; s.pfeile.hold = t.hold; if (s.stufe !== t.speed) { s.finger.end(); s.stufe = t.speed; s.finger.faktor = finger.faktor(sp[1]); } s.finger.hold = t.hold; if (!t.hold) s.finger.frei(); if (!t.on) s.pfeile.end(); if (!t.echt) s.finger.end(); }
// Zuletzt benutzte Remote, fuer die Anzeige in der App
var aktiv = null;
function benutzt(addr) { if (addr === aktiv) return; aktiv = addr; broadcast('aktiv', { address: addr }); }
function wischEnde() { Object.keys(swipes).forEach(function (a) { swipes[a].end(); }); }

// ---------------------------------------------------------------- Einstellungen
var CONF_FILE = path.join(__dirname, 'einstellungen.json'), conf = settings.load(CONF_FILE, log), belegung = { alle: lgkeys.DEFAULT_MAP };
function catalog() { return settings.catalog(apps, inputs, netz && conf.atvNetz && conf.atvPort ? atvApps.liste : [], cecPorts(), glh.liste()); }
// Gesteuerte Anschluesse ohne den Apple TV, dazu die schon belegten
function cecPorts() { var b = settings.benutzt(conf).join(' '); return [1, 2, 3, 4].filter(function (p) { return conf.cec[p - 1] && p !== conf.atvPort || b.indexOf('CEC' + p + ':') >= 0; }); }
function label(a) { var c = catalog().filter(function (x) { return x.id === a; })[0]; return c ? c.label : a.slice(4); }
// Sprache der Oberflaeche und Mitteilungen: gewaehlt oder wie der LG. Offene Seiten laden sich bei 'settings' neu
var tvSprache = null;
function sprachSetzen() { var neu = i18n.setze(i18n.aufloesen(conf.sprache, tvSprache)); if (neu) log('[sprache]', i18n.code()); return neu; }
function applySettings() {
  if (!conf) return; sprachSetzen();
  Object.keys(swipes).forEach(tempo);
  netzWunsch(); if (nacht) nacht.setze(); if (satellit) { satellit.geraet.abonniere(); satellit.geraet.zeige(); }
  belegung = { alle: settings.keyMap(lgkeys.DEFAULT_MAP, conf) };
  Object.keys(conf.remotes).forEach(function (a) { belegung[a] = settings.keyMap(lgkeys.DEFAULT_MAP, settings.fuer(conf, a)); });
}
// Oben in Shortcuts und Favoriten: Name der Remote und Akkustand
function menuKopf(addr) {
  var e = stand.liste(weck.addrs, weck.gen1).filter(function (x) { return x.address === addr; })[0];
  var k = e ? { name: rufname.name(addr), pct: e.pct, laedt: e.laedt, prozent: conf.prozent, grenze: conf.akku } : null;
  if (k && k.pct !== null) k.farbe = quickmenu.ampel(k.pct, k.grenze);
  return k;
}
// Logos: Apps am LG aus deren Ordner, Apps auf dem Apple TV aus Apples App-Store-Verzeichnis (bilder.js)
var land = '', bilder = new Bilder({ dir: path.join(__dirname, 'bilder'), log: log, land: function () { return land; } });
lunaSubscribe('sprache', 'luna://com.webos.settingsservice/getSystemSettings', { keys: ['localeInfo'], subscribe: true }, function (m) {
  var ui; try { ui = m.settings.localeInfo.locales.UI; } catch (e) { return; }
  tvSprache = ui; var l = /^[a-z]+(?:-[A-Za-z]{4})?-([A-Z]{2})$/.exec(ui); if (l) land = l[1].toLowerCase();
  if (sprachSetzen()) melden();
});
// Bild je HDMI-Anschluss
var anschluesse = new anschluss.Anschluss({ dir: path.join(__dirname, 'bilder'), ort: process.env.EINGANGSBILDER });
function hdmiEingang(p) { return inputs.filter(function (x) { return x.port === p && /^HDMI_/.test(x.id); })[0]; }
function hdmiBild(p) { return anschluesse.bild(p, hdmiEingang(p), conf.hdmiLogo[p - 1], p === conf.atvPort); }
// Pfade fuer die App: Bedienung und die gerade gezeigten Zeichen der Anschluesse. Alle Zeichen holt sie erst fuer die Auswahl
function symPfade() { var r = Object.assign({}, icons.BEDIEN); [1, 2, 3, 4].forEach(function (p) { [hdmiBild(p).sym, anschluesse.auto(hdmiEingang(p), p === conf.atvPort).sym].forEach(function (n) { if (!r[n]) r[n] = icons.pfad(n); }); }); return r; }
// Laeuft das schon? Nur, wenn die App oder der Eingang allein im Bild ist: Mit einem LG-Menue darueber kommt man so dorthin zurueck.
// Welche App auf dem Apple TV laeuft, meldet er uns nicht, darum gelten seine Apps nie als aktiv; ebenso Einstellungsseiten (mit params)
function imBild(r) { return !!r && r.url === quickmenu.LAUNCH && !!r.params && !r.params.params && imBildApp(r.params.id); }
function imBildApp(id) { return atvkeys.onlyApp(windows && windows.filter(function (x) { return x.appId !== 'siriremote.menu'; }), id); }
function lgApp(id) { return apps.filter(function (x) { return x.id === id; })[0]; }
// Nur Bilder von Apps, die in der Auswahl stehen oder schon Favorit sind
function bildZu(a, cb) {
  if (/^(LOGO|EIGEN):/.test(a)) return anschluesse.lies(a, cb);
  if (!/^(APP|ATV):/.test(a)) return cb(new Error('unbekannt'));
  if (a.indexOf('APP:') === 0) { var x = lgApp(a.slice(4)); return x ? bilder.lg(x.bilder, cb) : cb(new Error('unbekannt')); }
  if (!atvApps.liste.some(function (y) { return 'ATV:' + y.id === a; }) && settings.benutzt(conf).indexOf(a) < 0) return cb(new Error('unbekannt'));
  bilder.atv(a.slice(4), cb);
}
// Favoriten dieser Remote als Kacheln
function favSeite(addr) {
  var k = menuKopf(addr) || { name: '', pct: null }, n = {}; k.titel = T('Favoriten'); catalog().forEach(function (c) { n[c.id] = c.label; });
  var p = settings.fuer(conf, addr).fav.map(function (a) {
    var r = settings.aufruf(a), x, h;
    if (r.atv) return { label: atvApps.name(r.atv), unter: 'Apple TV', atv: r.atv, bild: a };
    if (r.glh) return { label: n[a] || glasshouse.label(a), glh: r.glh, pfad: icons.pfad(icons.name(a, conf.icons)) };
    x = lgApp(a.slice(4)); h = /^(HDMI \d)(?: \((.*)\))?$/.exec(n[a] || '');
    var p = anschluss.port(a), b = p && hdmiBild(p), g = p && !h[2] && settings.cecName(inputs, p); if (g && g !== h[1]) h[2] = g;
    return { label: h ? h[2] || h[1] : n[a] || a.slice(4), unter: imBild(r) ? T('L\u00e4uft gerade') : h && h[2] ? h[1] : '', aktiv: imBild(r), url: r.url, params: r.params, farbe: p ? '' : x && x.farbe, bild: b ? b.logo : x ? a : '', pfad: b ? icons.pfad(b.sym) : '' };
  });
  if (!p.length) p = [{ label: T('Favoriten w\u00e4hlen'), plus: true, url: quickmenu.LAUNCH, params: { id: APP_ID } }];
  return { art: 'fav', punkte: p, fuss: conf.favFuss ? fussZeile(addr) : [], kopf: k, seite: quickmenu.build(p.slice(0, 7), k) };
}
// Shortcuts als Symbole unter den Favoriten, jeder einmal, ohne den Eintrag "Favoriten"
function fussZeile(addr) {
  var m = settings.fuer(conf, addr).menu;
  return kurzPunkte(m.filter(function (a, i) { return a !== 'FAV' && m.indexOf(a) === i; }), addr);
}
function kurzPunkte(l, addr) {
  var n = {}; catalog().forEach(function (c) { n[c.id] = c.label; }); n['SET:'] = T('Einstellungen'); // kurz, passt neben die anderen Knoepfe
  return l.map(function (a) {
    if (a === 'FAV') return { label: T('Favoriten'), pfad: icons.pfad('stern'), fav: true, addr: addr };
    var r = settings.aufruf(a), p = anschluss.port(a), b = p && hdmiBild(p);
    return Object.assign({}, r, { label: p ? settings.cecName(inputs, p) : n[a] || (r.atv ? atvApps.name(r.atv) : r.glh ? glasshouse.label(a) : a.slice(4)), pfad: icons.pfad(b ? b.sym : icons.name(a, conf.icons)), logo: b ? b.logo : '', addr: addr, aktiv: imBild(r) });
  });
}
// Alle CEC-Befehle fuer das Geraet am Anschluss; was es schon abgelehnt hat, ist blass
function cecSeite(port, addr) {
  var k = menuKopf(addr) || { name: '', pct: null }, nein = cecNein.liste(port); k.titel = settings.cecName(inputs, port);
  var p = cecmenue.LISTE.map(function (x) { var w = nein.indexOf(x[0]) >= 0; return { label: T(x[1]), unter: w ? T('kennt es nicht') : '', matt: w, cec: x[0], port: port, pfad: icons.pfad(icons.vorgabe('CEC' + port + x[0].slice(3))) }; });
  return { art: 'cec' + port, punkte: p, kopf: k, seite: quickmenu.build(p.slice(0, 7), k) };
}
// Vorgabesymbol zu allem, was in den Shortcuts steht
function iconVorgabe() { var o = {}; settings.benutzt(conf).forEach(function (a) { if (/:/.test(a)) o[a] = icons.vorgabe(a); }); return o; }
// Shortcuts dieser Remote
function menuSeite(addr) {
  var k = menuKopf(addr), p = kurzPunkte(settings.fuer(conf, addr).menu, addr);
  return { punkte: p, kopf: k, rad: conf.rad, groesse: conf.radGroesse, platz: conf.radPlatz, loslassen: conf.radLos, seite: quickmenu.build(p, k) };
}
applySettings();
var zugang = new access.Access(path.join(__dirname, 'zugang.json'), log);
// Freigabe am TV, siehe freigabe.js
var freigaben = new freigabe.Freigabe({ log: log, luna: quickmenu.lunaOnce });
function werFragt(req) { return String(req.socket.remoteAddress || '').replace(/^::ffff:/, ''); }
// Browser, deren Freigabe weg oder abgelaufen ist, bekommen nichts mehr. Die Liste in den Einstellungen folgt
function zugangNeu() { clients.filter(function (c) { return c.fern && !zugang.eintrag(c.anfrage); }).forEach(function (c) { c.end(); }); melden(); }
var rufname = new namen.Namen({ file: path.join(__dirname, 'namen.json'), log: log, addrs: function () { return weck ? weck.addrs : []; }, gen1: function () { return weck ? weck.gen1 : {}; } });
var infrarot = new (require('./infrarot').Infrarot)({ file: path.join(__dirname, 'infrarot.json'), log: log, addrs: function () { return weck ? weck.addrs : []; }, gen1: function (a) { return !!weck.gen1[a]; }, frei1: function () { return fs.existsSync(path.join(__dirname, 'infrarot-gen1')); }, sende: function (l) { return siri.sende(l); } });
var sperren = new Sperren({ file: path.join(__dirname, 'gesperrt.json'), log: log, addrs: function () { return weck ? weck.addrs : []; } });
var stand = new akku.Akku({ name: function (a) { return rufname.lang(a); }, file: path.join(__dirname, 'akku.json'), log: log, luna: quickmenu.lunaOnce, grenze: function () { return conf.akku; }, an: function () { return lgAn; },
  jedesmal: function () { return conf.akkuAn; }, laden: function () { return conf.akkuLaden; }, neu: function () { melden(); }, gesperrt: function (a) { return sperren.ist(a); }, kalt: function () { try { return parseFloat(fs.readFileSync('/proc/uptime', 'utf8')) < 180; } catch (e) { return false; } } });
// Alle offenen Seiten bekommen den neuen Stand; ohne offene Seite gar nicht erst zusammenstellen
function melden() { if (clients.length) broadcast('settings', settingsState()); }
function settingsState() { var zg = zugang.liste(); var mitRing = setup.remotes().filter(function (r) { return r.ring; }).map(function (r) { return r.address; }); return { freigaben: zg, settings: conf, akku: stand.liste(weck ? weck.addrs : [], weck ? weck.gen1 : {}).map(function (r) { r.name = rufname.name(r.address); r.vorgabe = rufname.vorgabe(r.address); r.gen = weck.gen1[r.address] ? 1 : 2; r.ring = mitRing.indexOf(r.address) >= 0; r.gesperrt = sperren.ist(r.address); r.infrarot = infrarot.geht(r.address) ? infrarot.stand(r.address) : 'nie'; return r; }), aktiv: aktiv, namen: { max: namen.MAX, vorschlag: namen.VORSCHLAG.map(function (n) { return T(n); }) }, nacht: nacht ? nacht.stand() : null, geraete: inputs.filter(function (d) { return /^HDMI_/.test(d.id) && d.steckt; }).map(function (d) { return { port: d.port, label: settings.inputName(inputs, d.port), cec: d.cec.map(function (n) { return n || T('Ger\u00e4t'); }) }; }), cecMenue: cecmenue.LISTE.map(function (x) { return { id: x[0], label: T(x[1]), sym: icons.fuer('CEC1' + x[0].slice(3)) }; }), hdmiTasten: { alle: cecmenue.TASTEN, atv: cecmenue.AM_APPLETV }, atvFund: inputs.filter(function (d) { return /^HDMI_/.test(d.id) && d.steckt && istApple(d); }).map(function (d) { return d.port; }), cecNein: [1, 2, 3, 4].map(function (n) { return cecNein.liste(n); }), sprache: { code: i18n.code(), liste: i18n.LISTE }, defaults: settings.DEFAULTS, catalog: catalog().map(function (c) { var p = anschluss.port(c.id), b = p && hdmiBild(p); c.sym = b ? b.sym : icons.fuer(c.id); if (b) c.logo = b.logo; return c; }), hdmiBild: [1, 2, 3, 4].map(function (p) { var b = hdmiBild(p); b.auto = anschluesse.auto(hdmiEingang(p), p === conf.atvPort); b.eigen = anschluesse.eigen(p); b.name = marken.name(b.sym); return b; }), hdmiWahl: anschluesse.liste(), sym: symPfade(), menuMax: settings.MENU_MAX, favMax: settings.FAV_MAX, icons: icons.liste(), iconVorgabe: iconVorgabe(), inputs: [1, 2, 3, 4].map(function (n) { return settings.inputName(inputs, n); }), touchFileOff: !touchOn, atvGekoppelt: netz ? netz.creds.device_name : null, atvApps: atvApps.liste.length, atv: koppeln.state(), ha: satellit ? satellit.geraet.zustand() : {}, siri: apple ? apple.zustand() : {} }; }
// Einrichtung (onboarding.html): Siri Remote koppeln, LG-Einstellungen; Verlauf als Ereignis "setup"
var probe = new Tastentest({ log: log, lgAn: function () { return lgAn; } });
var setup = new einrichten.Setup({ log: log, test: function (an) { probe.setze(an); }, vergessen: function (a) { sperren.vergiss(a); infrarot.vergiss(a); siri.vergiss(a); weck.vergiss(a); stand.vergiss(a); rufname.vergiss(a); eigeneWeg(a); if (aktiv === a) aktiv = null; if (swipes[a]) { swipes[a].end(); delete swipes[a]; } broadcast('remote-link', siri.state.link); melden(); }, emit: function (s) { broadcast('setup', s); if (!s.laeuft && weck) weck.nachholen(); }, luna: quickmenu.lunaOnce, dir: path.join(__dirname, '../hcifilter'), merk: path.join(__dirname, 'lg-werte-vorher.json') });
new (require('./appweg').Appweg)({ log: log, sagen: function (t) { hinweis(T(t)); }, entfernen: function () { setup.entfernen(); } }).start(); // App deinstalliert: auch der Rest geht
setup.anlauf(); glh.start();
// Entkoppelt: ihre eigenen Einstellungen loeschen
function eigeneWeg(a) { if (!conf.remotes[a]) return; delete conf.remotes[a]; applySettings(); try { settings.save(CONF_FILE, conf); } catch (e) { log('[einstellungen]', e.message); } }
// Nur Aktionen aus der angezeigten Auswahl annehmen; schon gespeicherte (App inzwischen entfernt) bleiben gueltig
function saveSettings(o) {
  var known = catalog().map(function (c) { return c.id; }).concat(settings.benutzt(conf));
  var n = settings.check(o, function (a) { return known.indexOf(a) >= 0; });
  settings.save(CONF_FILE, n); conf = n; applySettings(); glh.belegt(settings.benutzt(conf)); log('[einstellungen] gespeichert'); melden();
}
// Aendern nur von der eigenen Seite: JSON erzwingt bei fremden Seiten eine Vorabfrage, die hier niemand erlaubt;
// Host nur als IP oder localhost, gegen umgebogene DNS-Namen
function ownPage(req) {
  var h = req.headers;
  return /^application\/json/.test(h['content-type'] || '') && /^(localhost|\d+\.\d+\.\d+\.\d+)(:\d+)?$/.test(h.host || '') && (!h.origin || eigen(req));
}
function eigen(req) { return req.headers.origin === 'http://' + req.headers.host; }

// ---------------------------------------------------------------- Siri Remote (Filter-Socket)
// Original-Siri auf dem Apple TV, siehe applesiri.js. Ohne Kopplung in Apple Home kein Port und keine Meldung im Netz
var apple = new applesiri.AppleSiri({ log: log, datei: path.join(__dirname, 'homekit.json'), ip: function () { return process.env.SPRACHE_IP || mdns.eigeneIp(); }, version: VERSION, name: 'LG Siri Remote', port: process.env.HOMEKIT_PORT ? +process.env.HOMEKIT_PORT : undefined,
  zustand: function () { if (apple) broadcast('siri', apple.zustand()); }, ziel: function () { return netz ? { ip: netz.host, name: netz.creds.device_name } : null; }, wach: function () { return lgAn && istAppleTv(); } });
// Was im Bild ist; das eigene Menue darueber zaehlt nicht, es liegt beim Druecken schon unsichtbar bereit
function sprechOrt() {
  var w = windows && windows.filter(function (x) { return x.appId !== 'siriremote.menu'; });
  for (var i = 1; i <= 4; i++) if (atvkeys.onlyApp(w, 'com.webos.app.hdmi' + i)) return i === conf.atvPort ? 'atv' : 'hdmi'; return 'lg';
}
// Wer zuhoert, null = keiner
function siriWeg(doppelt, addr) {
  var w = settings.wer(conf, addr, sprechOrt(), doppelt ? 'doppelt' : 'halt'); if (w === 'apple' && !apple.hk.gekoppelt()) w = doppelt ? 'aus' : 'ha';
  return w === 'apple' || w === 'ha' && satellit.geraet.ha ? w : null;
}
// Offenes Textfeld fuers Diktat. Der LG meldet es selbst; seine Meldung kann den Inhalt des Feldes enthalten, deshalb nie ins Log
var lgFeld = { offen: false, geheim: false };
lunaSubscribe('tastatur', 'luna://com.webos.service.ime/registerRemoteKeyboard', { subscribe: true }, function (m) { var w = m.currentWidget; if (w) lgFeld = { offen: w.focus === true, geheim: w.hiddenText === true || w.contentType === 'password' }; }, true, 5);
var mikrofontaste = new Mikrofontaste({ gefunden: function () { hinweis(T('Zum Diktieren die Siri-Taste halten und sprechen')); } });
function textfeld(cb, addr) {
  if (settings.stumm(conf, addr, sprechOrt())) return cb(null); // fuer diese Remote eigens abgeschaltet: Dann hoert auch das Diktat nicht zu
  if (conf.diktat.lg && lgFeld.offen && sprechOrt() === 'lg') return cb({ geheim: lgFeld.geheim, bild: false, schreib: function (t) { return luna('luna://com.webos.service.ime/insertText', { text: t, replace: false }); } });
  if (!conf.diktat.atv || !netz || !netz.ready || sprechOrt() !== 'atv') return cb(null);
  netz.textfeld().then(function (f) { cb(f && { geheim: false, bild: true, schreib: function (t) { return netz.schreibe(t); } }); }, function (e) { log('[companion] Textfeld:', e.message); cb(null); });
}
// Sprachanzeige und gesprochene Antwort. Nach dem Umstellen auf PCM braucht ein Verstaerker einen Moment, bis er wieder spielt
var sprechbild = new Sprechbild({ log: log, luna: quickmenu.lunaOnce, port: PORT, darf: function () { return control.enabled && lgAn && !bildAus && !klingel.aktiv(); }, vorher: function () { menu.raus(); }, farbe: function () { return bildton.ton(bild, conf.menueTon); },
  hinweis: function (t) { satellit.o.hinweis(t); }, tonAn: tonAn,
  // Bietet der Apple TV weder Play noch Pause an, laeuft nichts: Play danach koennte sonst etwas starten
  pause: function () { return conf.antwortPause && netz && netz.medien & 3 ? filmPause('[sprache]') : null; }, tonBereit: function (warten) { return !warten ? Promise.resolve() : tonweg.kette.then(function () { return new Promise(function (r) { setTimeout(r, 500); }); }); } });
// Siri halten = Sprache an den Apple TV oder an Home Assistant, siehe sprache.js. Aus, bis eines davon in der App verbunden wurde
var klingelPruefung = new Pruefung({ log: log, verbunden: function () { return satellit.geraet.zustand().verbunden; }, ruf: function (d, x, cb, v) { return satellit.geraet.ruf(d, x, cb, v); }, abonniere: function () { satellit.geraet.abonniere(); } });
// Klingel in Home Assistant: Schalter und zwei Knoepfe. Einschalten geht erst, wenn Sensor und Kamera eingetragen sind
function klingelSchalter(an) {
  if (an === conf.klingel.an) return; if (an && (!conf.klingel.sensor || !conf.klingel.kamera)) return log('[klingel] Einschalten aus Home Assistant: Sensor oder Kamera fehlt');
  var n = settings.clone(conf); n.klingel.an = an; try { saveSettings(n); log('[klingel] aus Home Assistant', an ? 'eingeschaltet' : 'ausgeschaltet'); } catch (e) { log('[klingel]', e.message); }
}
// Eigene Entitaeten in Home Assistant, neue nur hinten anhaengen
function haEigene() {
  return [{ id: 'video_klingel', name: 'Video-Klingel', icon: 'mdi:doorbell-video', an: function () { return conf.klingel.an; }, tu: klingelSchalter },
    { id: 'klingel_probe', name: 'Klingel Probe', icon: 'mdi:television-play', art: 2, tu: function () { log('[klingel] Probe aus Home Assistant', klingel.klingelt(true) ? '' : 'nicht moeglich'); } },
    { id: 'klingel_testton', name: 'Klingel Testton', icon: 'mdi:volume-high', art: 2, tu: function () { log('[klingel] Testton aus Home Assistant', klingel.klingelt('ton') ? '' : 'nicht moeglich'); } },
    { id: 'remoteproxy_update', name: 'RemoteProxy', icon: 'mdi:remote-tv', art: 1, stand: function () { return update.stand(); }, tu: function (los) { log('[update] Home Assistant:', los ? 'installieren' : 'nachsehen'); if (los) update.installiere(); else update.pruefe(); } }];
}
var update = new Update({ log: log, version: VERSION, datei: path.join(__dirname, 'update.json'), neu: function () { satellit.geraet.zeige(); }, gebraucht: function () { return satellit.geraet.hoert(); }, sagen: function (t) { if (lgAn) hinweis(t); },
  darf: function () {
    if (!lgAn) return T('Zum Installieren den Fernseher einschalten.');
    if (setup.state().laeuft) return T('Gerade wird gekoppelt, versuche es danach noch einmal');
    if (klingel.aktiv()) return T('Gerade klingelt es, versuche es danach noch einmal'); return '';
  } });
var satellit = new sprache.Sprache({ web: PORT, feld: textfeld, bild: sprechbild, stimme: function () { return conf.stimme; }, eigene: haEigene, staende: function () { update.faellig(); }, aktionen: mitteilungAktionen, log: log, abos: function () { return (conf.klingel.an ? [conf.klingel.sensor] : []).concat(klingelPruefung.abos()); }, wert: function (e, z) { klingel.zustand(e, z); klingelPruefung.wert(e, z); }, wertWeg: function () { klingel.vergiss(); klingelPruefung.vergiss(); }, konf: path.join(__dirname, 'sprache.json'), ip: function () { return process.env.SPRACHE_IP || mdns.eigeneIp(); }, zustand: function () { broadcast('ha', satellit.geraet.zustand()); }, port: process.env.SPRACHE_PORT ? +process.env.SPRACHE_PORT : undefined,
  name: 'siri-remote', anzeige: 'Siri Remote', mac: esphome.mac(), version: VERSION, datei: path.join(__dirname, 'esphome-schluessel.json'), dekoder: sprache.dekoder, kodierer: sprache.kodierer, weg: siriWeg, apple: function () { return apple; }, neuKodieren: function () { return fs.existsSync(path.join(__dirname, 'siri-neu-kodieren')); }, an: function () { return control.enabled && lgAn; },
  hinweis: function (t) { hinweis(t.slice(0, 200), function (m) { if (!m.returnValue) log('[sprache] Hinweis', m.errorText || ''); }); } });
update.start();
setTimeout(function () { satellit.vorab(); }, 8000);
var weck = new woble.Arm({ log: log, immer: WEBOS4, pausezeit: function () { return nacht ? nacht.zeit : null; }, off: path.join(__dirname, 'weckfilter-aus'), merk: path.join(__dirname, 'remote-adresse'),
  ein: function () { quickmenu.lunaOnce('luna://com.webos.service.tvpower/power/powerOn', { reason: 'remoteKey' }, function (m) { if (m.returnValue !== true) log('[weckfilter] powerOn', m.errorText || JSON.stringify(m)); }); }, handle: function (a) { return siri.handle(a); },
  dauer: function (a) { return sperren.ist(a); }, pause: function () { return setup.state().laeuft; } });
// Bisher nur am C9 gesehen, darum nur dort
var haenger = WEBOS4 && new (require('./haenger').Haenger)({ log: log, darf: function (a) { return lgAn && !weck.zu && !setup.state().laeuft && !sperren.ist(a); }, neustart: function () {
  spawn('sh', [path.join(__dirname, '../hcifilter/hcifilter_on.sh')], { detached: true, stdio: 'ignore' }).on('error', function (e) { log('[haenger]', e.message); }).on('exit', function (c) { log('[haenger] Bluetooth neu gestartet, Code', c); }).unref();
} });
var siri = remote.connect(process.env.HCIFILTER_SOCK || '/tmp/hcifilter.sock', function (type, data, addr) { // addr: welche Remote, null = nur der Socket
  if (type === 'link') { log('[remote]', JSON.stringify(data)); var vorher = weck.addrs.join(); weck.link(data); if (haenger) haenger.link(data); var lud = addr && stand.verbunden(addr, data.connected); if (lud || weck.addrs.join() !== vorher) melden(); if (addr && !data.connected) { wischen(addr).end(); tipp.weg(addr); } return broadcast('remote-link', siri.state.link); }
  if (type === 'kabel') { stand.kabel(addr, data.an, data.roh, rufname.name(addr)); return melden(); }
  if (type === 'battery') { stand.meld(addr, data.pct, rufname.name(addr)); return melden(); }
  if (type === 'infrarot') return infrarot.zeile(data);
  if (type === 'audio') { if (!sperren.ist(addr) && !klingel.audio(addr, data)) satellit.audio(addr, data); return; } // nie ins Log oder an die Seite
  if (setup.schluckt(addr, type, data)) { if (type === 'button') log('[remote]', addr.slice(-5), data.name, data.down ? 'gedrueckt' : 'losgelassen', '(Kopplung)'); return; }
  // Gesperrt: nichts annehmen, bis sie getrennt ist. Loslassen geht durch, damit keine Taste haengen bleibt
  if (addr && sperren.ist(addr) && (type === 'touch' || type === 'button' && data.down)) return;
  if (type === 'button' && klingel.taste(addr, data.name, data.down)) { data.address = addr; log('[remote]', addr.slice(-5), data.name, data.down ? 'gedrueckt' : 'losgelassen', '(Klingel)'); if (data.down) benutzt(addr); return broadcast('remote-button', data); }
  if (type === 'button' && !(data.down && (probe.aktiv() || weck.zu)) && mitteilung.taste(addr, data.name, data.down)) { data.address = addr; log('[remote]', addr.slice(-5), data.name, data.down ? 'gedrueckt' : 'losgelassen', '(Mitteilung)'); if (data.down) benutzt(addr); return broadcast('remote-button', data); }
  if (type === 'button' && data.name === 'Siri' && !(data.down && (probe.aktiv() || weck.zu))) satellit.taste(addr, data.down);
  if (type === 'button' && data.name === 'Select' && data.down && lgFeld.offen && !lgFeld.geheim && conf.diktat.lg && satellit.geraet.kunde && !settings.stumm(conf, addr, 'lg') && sprechOrt() === 'lg') mikrofontaste.ok();
  if (type === 'button' || type === 'touch') data.address = addr; // zum Erkennen, welche Remote man in der Hand hat
  if (type === 'button' && data.down) { benutzt(addr); if (lgAn && data.name !== 'Power') start.taste(); }
  // Nach "Bildschirm aus" holt jede Taste ausser Lautstaerke und Stumm das Bild zurueck
  if (type === 'button' && data.down && bildAus && !/^(Vol|Mute|Power)/.test(data.name)) quickmenu.lunaOnce('luna://com.webos.service.tvpower/power/turnOnScreen', {}, function (m) { if (!m.returnValue) log('[bild] an', m.errorText || ''); });
  if (type === 'button') { log('[remote]', addr.slice(-5), data.name, data.down ? 'gedrueckt' : 'losgelassen'); tipp.button(addr, data); wischen(addr).button(data); menu.finger.button(addr, data); if (!ringTaste(addr, data) && !menu.taste(addr, data.name, data.down) && !probe.schluckt(addr, data) && !weck.taste(data)) merge.button(addr, data); }
  if (type === 'touch') {
    var frei = touchOn && !weck.zu && !probe.aktiv(), rad = frei && radTouch(addr, data); // weck.zu: LG ist aus
    tippTouch(addr, data, frei && !rad);
    if (frei && !rad) { wischen(addr).touch(data); if (wischen(addr).finger.an) tipp.nein(addr, 'Wisch am Apple TV'); }
  }
  broadcast('remote-' + type, data);
});
var bildAus = false;
lunaSubscribe('power', 'luna://com.webos.service.tvpower/power/getPowerState', { subscribe: true }, function (m) {
  if (!m.state) return;
  bildAus = m.state === 'Screen Off'; weck.power(m.state, m.processing); var warAn = lgAn; lgAn = !/Standby|Suspend|Power Off|Reboot/.test(m.state); if (lgAn && !warAn) { menu.an(); tonPruefen(); } if (!lgAn || bildAus) { klingel.ende('LG aus'); mitteilung.aus(); } netzWunsch(); stand.zeigeBald(); start.power(m);
});

// Nur ohne eigenen Weckfilter (C5): Mit ihm steuert woble.js den Standby selbst
var nacht = new nachts.Nacht({ log: log, an: function () { return !!(conf && conf.nacht); }, passt: function () { return weck.aus(); }, datei: process.env.NACHT_DATEI });
lunaSubscribe('nacht', 'luna://com.webos.settingsservice/getSystemSettings', { category: 'general', keys: nachts.KEYS, subscribe: true }, function (m) { nacht.lg(m.settings); melden(); });

// Schlafdienst: eigener Prozess, weil nur LGs Starter ihm den Busnamen gibt (daemon/schlaf, liegt auf dem TV unter SCHLAF).
// Er endet von selbst, wenn dieser Daemon weg ist.
var DIENSTE = '/media/developer/apps/usr/palm/services/', SCHLAF = DIENSTE + 'siriremote.proxy.service';
(function schlaf() {
  if (!fs.existsSync(SCHLAF + '/service.js') || !fs.existsSync(DIENSTE + 'org.webosbrew.hbchannel.service/run-js-service')) return log('[schlaf] nicht installiert');
  var p = spawn(DIENSTE + 'org.webosbrew.hbchannel.service/run-js-service', ['-k', '-n', SCHLAF], { stdio: 'ignore' });
  p.on('error', function (e) { log('[schlaf]', e.message); });
  p.on('exit', function (c) { log('[schlaf] beendet', c, '-> Neustart in 10 s'); setTimeout(schlaf, 10000); });
})();

// ---------------------------------------------------------------- HTTP
var MIME = { '.html': 'text/html; charset=utf-8', '.js': 'application/javascript', '.css': 'text/css', '.png': 'image/png', '.json': 'application/json' };

function sendJson(res, obj) {
  res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(obj, null, 1));
}

var ANFRAGE = 'siriremote-anfrage';
function zuViele(s) { return T('Zu viele Anfragen. In {0} min geht es wieder, oder sofort am TV in der App unter Einrichtung und System mit "Browser freigeben"', Math.ceil(s / 60)); }
// Antwort ohne CORS-Freigabe
function answer(res, code, obj, head) { if (obj.error) obj.error = T(obj.error); res.writeHead(code, Object.assign({ 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }, head || {})); res.end(JSON.stringify(obj)); }
function post(req, res, fn, max) {
  if (req.method !== 'POST' || !ownPage(req)) return answer(res, 403, { error: M('nicht erlaubt') });
  var body = '';
  req.on('data', function (d) { body += d; if (body.length > (max || 20000)) req.destroy(); });
  req.on('end', function () { try { fn(JSON.parse(body)); } catch (e) { answer(res, 400, { error: e.message }); } });
}

// ---------------------------------------------------------------- Fehlerbericht
var PROTOKOLLE = { daemon: path.join(__dirname, 'daemon.log'), schlaf: path.join(__dirname, 'schlaf.log'), filter: path.join(__dirname, '../hcifilter/hcifilter.log') };
function protoNeu() { log('[protokoll]', proto.ausfuehrlich() ? 'ausfuehrlich an' : 'ausfuehrlich aus'); an('log', 'protokoll', proto.stand()); }
setInterval(function () { if (proto.abgelaufen()) protoNeu(); }, 30000);
function berichten(tasten, cb) {
  quickmenu.lunaOnce('luna://com.webos.service.tv.systemproperty/getSystemInfo', { keys: ['modelName', 'firmwareVersion', 'sdkVersion', 'boardType'] }, function (sys) {
    var s = settingsState(), mem = process.memoryUsage(), os = require('os'), ha = s.ha, sr = s.siri, marken = ['steuerung-aus', 'touch-aus', 'weckfilter-aus', 'autostart-aus'].filter(function (f) { return fs.existsSync(path.join(__dirname, f)); });
    function ja(x) { return x ? 'ja' : 'nein'; }
    var kopf = {
      Erstellt: new Date().toISOString() + ' (Zeiten in UTC, Ortszeit ' + (new Date().getTimezoneOffset() / -60) + ' h)', Version: VERSION + ', node ' + process.version,
      Fernseher: [sys.modelName, 'webOS ' + sys.sdkVersion, 'Firmware ' + sys.firmwareVersion, sys.boardType].join(', '),
      Laufzeit: Math.round((Date.now() - state.startedAt) / 60000) + ' min, Fernseher ' + Math.round(os.uptime() / 60) + ' min', Speicher: Math.round(mem.rss / 1048576) + ' MB, frei ' + Math.round(os.freemem() / 1048576) + ' MB',
      Bluetooth: 'Filter ' + ja(siri.state.link && siri.state.link.socket) + ', Remote verbunden ' + ja(siri.state.link && siri.state.link.connected) + ', Tasten aktiv ' + ja(siri.state.link && siri.state.link.ready),
      Remotes: s.akku.map(function (r) { return r.address + ' (' + r.gen + '. Gen, Akku ' + r.pct + ' %' + (r.laedt ? ', am Kabel' : '') + (r.gesperrt ? ', gesperrt' : '') + ')'; }).join(', ') || 'keine',
      'LG-Steuerung': (control.enabled ? 'an' : 'aus') + ', bereit ' + ja(sender.ready), 'Im Bild': (windows || []).map(function (w) { return /^(com\.webos\.|siriremote)/.test(w.appId) ? w.appId : 'andere App'; }).join(' + ') || 'nichts',
      'Apple TV': 'gekoppelt ' + ja(netz) + ', verbunden ' + ja(netz && netz.ready) + ', Apps ' + s.atvApps, 'Home Assistant': 'eingerichtet ' + ja(ha.ha) + ', verbunden ' + ja(ha.verbunden),
      'Siri am Apple TV': 'gekoppelt ' + ja(sr.gekoppelt) + ', bereit ' + ja(sr.bereit), Protokoll: proto.ausfuehrlich() ? 'ausfuehrlich' : 'normal, ohne Tasten und Apps', 'Marken-Dateien': marken.join(', ') || 'keine'
    };
    var namen = [os.hostname(), s.atvGekoppelt, sr.ziel].concat(s.akku.filter(function (r) { return r.name !== r.vorgabe; }).map(function (r) { return r.name; }), inputs.map(function (d) { return d.label; }), state.devices.map(function (d) { return d.name; }));
    bericht.bericht({ bekannt: { remotes: s.akku.map(function (r) { return r.address; }), namen: namen }, tasten: tasten, kopf: kopf, conf: conf, vorgaben: settings.DEFAULTS, dateien: PROTOKOLLE }, cb);
  });
}

var server = http.createServer(function (req, res) {
  var url = req.url.split('?')[0];

  // Tastendruecke, Adressen und Einstellungen nur am TV oder in einem freigegebenen Browser. Offen bleiben: Version, Freigabe anfragen und abholen, PIN anfordern und einloesen
  var frei = zugang.allowed(req);
  if (url === '/api/status' && (!frei || req.headers.origin && !eigen(req))) return answer(res, 200, { version: VERSION, sprache: i18n.code() }, { 'Access-Control-Allow-Origin': '*' }); // die App-Huelle fragt von file:// aus
  // Gilt fuer alles unter /api/, die einzelnen Adressen pruefen es nicht noch einmal
  if (/^\/api\//.test(url) && !frei && !/^\/api\/(pin\/(zeigen|redeem)|freigabe\/(anfragen|stand))$/.test(url)) return answer(res, 403, { error: M('Freigabe am Fernseher n\u00f6tig'), pin: true });
  if (url === '/api/status') {
    return sendJson(res, {
      version: VERSION, uptime: Math.round((Date.now() - state.startedAt) / 1000),
      adapter: state.adapter, devices: state.devices, foreground: state.foreground,
      remote: siri.state, control: controlState(), hidraw: publicHidraw(), clients: clients.length
    });
  }
  if (url.indexOf('/api/reports/') === 0) {
    var h = state.hidraw[url.slice('/api/reports/'.length)];
    return sendJson(res, h ? h.history : []);
  }
  if (url === '/api/settings') {
    if (req.method === 'GET') { lgApps.auffrischen(); glh.auffrischen(); var st = settingsState(); st.access = zugang.local(req) ? 'tv' : 'ok'; st.ich = (zugang.liste().filter(function (x) { var e = zugang.eintrag(req); return e && e.hash.indexOf(x.id) === 0; })[0] || {}).id; return sendJson(res, st); }
    return post(req, res, function (o) {
      saveSettings(o); answer(res, 200, settingsState());
    });
  }
  if (url === '/api/remote/name') return post(req, res, function (o) { // {address, name}, leerer Name = Vorgabe
    o = o || {}; rufname.setze(o.address, o.name); melden(); answer(res, 200, settingsState());
  });
  if (url === '/api/remote/sperre') return post(req, res, function (o) { // {address, an}
    o = o || {}; if (setup.state().laeuft) throw new Error(M('Gerade wird gekoppelt, versuche es danach noch einmal'));
    // Freigeben geht mit der Magic Remote oder einem freigegebenen Browser. Fehlt beides, bliebe der LG ohne Bedienung
    if (o.an === true && sperren.letzte(o.address) && !zugang.keys.length && !state.devices.some(function (d) { return d.paired && /^LGE MR/.test(d.name || ''); })) throw new Error(M('Das ist die letzte freie Fernbedienung. Kopple erst die Magic Remote oder gib einen Browser frei'));
    if (sperren.setze(o.address, o.an)) { if (o.an) { if (swipes[o.address]) swipes[o.address].end(); if (aktiv === o.address) aktiv = null; } weck.geaendert(o.address); }
    melden(); answer(res, 200, settingsState());
  });
  if (url === '/api/remote/infrarot') return post(req, res, function (o) { // {address, an}: Lautstaerke per Infrarot in der Remote selbst, dauert einige Sekunden
    o = o || {}; if (setup.state().laeuft) throw new Error(M('Gerade wird gekoppelt, versuche es danach noch einmal'));
    infrarot.schalte(o.address, o.an, function (fehler) { melden(); if (fehler) answer(res, 409, { error: fehler }); else answer(res, 200, settingsState()); });
  });
  if (url === '/api/cec/zuruecksetzen') return post(req, res, function (o) { // {port}: abgelehnte Befehle des Geraets dort vergessen
    var p = o && o.port; if ([1, 2, 3, 4].indexOf(p) < 0) return answer(res, 400, { error: 'port' });
    if (cecNein.leere(p)) log('[cec] HDMI', p, 'abgelehnte Befehle vergessen'); melden(); answer(res, 200, settingsState());
  });
  if (url === '/api/hdmi/marken') return answer(res, 200, marken.stand());
  if (url === '/api/hdmi/marken/setze') return post(req, res, function (o) { // {zeichen: {Kennung: Pfad} oder null}: im Browser geladene Zeichen der Hersteller merken oder entfernen
    var n = marken.setze(o && o.zeichen); log('[bild]', n, 'Zeichen der Hersteller'); melden(); answer(res, 200, settingsState());
  }, 400000);
  if (url === '/api/hdmi/bild') return post(req, res, function (o) { // {port, daten}: eigenes Bild fuer einen Anschluss, gilt sofort
    o = o || {}; var w = anschluesse.setze(o.port, o.daten), n = settings.clone(conf); n.hdmiLogo[o.port - 1] = w; saveSettings(n); answer(res, 200, settingsState());
  }, 300000);
  if (url === '/api/menue') return post(req, res, function (o) { // Shortcuts oder Favoriten ansehen, nur am TV
    if (!zugang.local(req)) return answer(res, 403, { error: M('nur am TV') });
    if (!control.enabled) return answer(res, 409, { error: M('Steuerung ist abgeschaltet') });
    o = o || {}; menu.toggle(o.art === 'fav' ? favSeite(o.address) : menuSeite(o.address)); answer(res, 200, {});
  });
  if (url === '/api/bild') {
    var bm = /[?&]id=([^&]*)/.exec(req.url), bid = ''; try { bid = decodeURIComponent(bm[1]); } catch (e) {}
    return bildZu(bid, function (e, b, typ) { if (e) { res.writeHead(404, { 'Cache-Control': 'no-store' }); return res.end(); } res.writeHead(200, { 'Content-Type': typ, 'Cache-Control': 'max-age=3600', 'X-Content-Type-Options': 'nosniff' }); res.end(b); });
  }
  if (url === '/api/menue/warte') { // die vorbereitete Seite wartet, bis die Taste losgelassen ist
    if (!zugang.local(req)) return answer(res, 403, { error: M('nur am TV') });
    return menu.warte((/[?&]token=([0-9a-f]+)/.exec(req.url) || [])[1], function (an, neu) { res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', 'Access-Control-Allow-Origin': '*' }); res.end(JSON.stringify({ an: an, neu: !!neu })); });
  }
  if (url === '/api/menue/rad') { // Auswahl im Rad, solange es offen ist
    if (!zugang.local(req) || !menu.radStrom((/[?&]token=([0-9a-f]+)/.exec(req.url) || [])[1], res)) return answer(res, 403, { error: M('nur am TV') });
    return;
  }
  if (url === '/api/sprache/bild' || url === '/api/sprache/ton') { // Sprachanzeige: Stand und Ton der Antwort
    var sb = (/[?&]token=([0-9a-f]+)/.exec(req.url) || [])[1]; if (!zugang.local(req) || !(url === '/api/sprache/ton' ? sprechbild.ton(sb, res) : sprechbild.verbinde(sb, res))) return answer(res, 403, { error: M('nur am TV') });
    return;
  }
  if (url === '/api/menue/meldung') { // vom eigenen Menue, nur am TV; ausgewiesen durch das Token aus dem Start
    if (req.method !== 'POST' || !zugang.local(req)) return answer(res, 403, { error: M('nur am TV') });
    var text = ''; req.on('data', function (d) { text += d; if (text.length > 1000) req.destroy(); });
    return req.on('end', function () { var ok = false; try { var mm = JSON.parse(text); ok = klingel.meldung(mm) || mitteilung.meldung(mm) || sprechbild.meldung(mm) || menu.meldung(mm); if (ok) setImmediate(fenster4); } catch (e) {} answer(res, ok ? 200 : 403, {}); });
  }
  if (url === '/api/mitteilung/strom') { // Stand fuer die Ansicht der Mitteilung
    if (!zugang.local(req) || !mitteilung.verbinde((/[?&]token=([0-9a-f]+)/.exec(req.url) || [])[1], res)) return answer(res, 403, { error: M('nur am TV') });
    return;
  }
  if (url === '/api/mitteilung/probe') return post(req, res, function () { // Beispiel am Fernseher, geht nicht an Home Assistant
    var ok = mitteilung.neu({ probe: true, titel: T('Garage ist noch offen'), text: T('Seit 20 Minuten. Das ist nur ein Beispiel.'), symbol: 'garage', kennung: 'probe', aktionen: [T('Garage schlie\u00dfen'), T('Sp\u00e4ter erinnern'), T('Ignorieren')] });
    if (!ok) return answer(res, 409, { error: M('Der Fernseher ist aus') }); answer(res, 200, {});
  });
  if (url === '/api/klingel/strom') { // Stand, Bild und Ton fuer die Klingelansicht
    if (!zugang.local(req) || !klingel.seite((/[?&]token=([0-9a-f]+)/.exec(req.url) || [])[1], res)) return answer(res, 403, { error: M('nur am TV') });
    return;
  }
  if (url === '/api/klingel/decoder.js') { // nur Programmtext, die Klingelansicht startet damit ihren Worker
    if (!zugang.local(req)) return answer(res, 403, { error: M('nur am TV') });
    res.writeHead(200, { 'Content-Type': 'application/javascript', 'Cache-Control': 'no-store', 'Access-Control-Allow-Origin': '*' }); return res.end(klingeln.dekoder());
  }
  if (url === '/api/klingel/probe') return post(req, res, function () { // Testbild statt Kamera, ohne Sprechanlage
    if (!klingel.klingelt(true)) return answer(res, 409, { error: M('Der Fernseher ist aus oder die Klingel ist schon offen') }); answer(res, 200, {});
  });
  if (url === '/api/klingel/liste') return post(req, res, function (o) { // {was}: Entitaeten aus Home Assistant zum Auswaehlen, geraete = ganze Klingeln
    o = o || {}; (o.was === 'geraete' ? klingelPruefung.geraete() : klingelPruefung.liste(o.was)).then(function (r) { answer(res, 200, r); });
  });
  if (url === '/api/klingel/pruefen') return post(req, res, function (o) { // {was, wert}: Einrichtung, ohne Ruf und ohne Tuer
    o = o || {}; klingelPruefung.pruefe(o.was, o.wert).then(function (r) { answer(res, 200, r); });
  });
  if (url === '/api/klingel/ton') return post(req, res, function () { // Testton am Fernseher, egal wo gedrueckt
    if (!klingel.klingelt('ton')) return answer(res, 409, { error: M('Der Fernseher ist aus oder die Klingel ist schon offen') }); answer(res, 200, {});
    quickmenu.lunaOnce('luna://com.webos.settingsservice/getSystemSettings', { category: 'sound', keys: ['soundOutput', 'soundOutputDigital', 'eArcSupport'] }, function (m) { var s = m.settings || {}; log('[klingel] Tonausgang', s.soundOutput, s.soundOutputDigital, 'eARC', s.eArcSupport, 'Vordergrund', state.foreground); });
  });
  // Ein Browser will an die Einstellungen: Dialog am TV. Der Schluessel der Anfrage geht nur als Cookie an ihn
  var fg = /^\/api\/freigabe\/(anfragen|stand|entfernen)$/.exec(url);
  if (fg) return post(req, res, function (o) {
    o = o || {}; var ip = werFragt(req), k = /(?:^|; ?)siriremote-anfrage=([0-9a-f]{64})(?:;|$)/.exec(req.headers.cookie || ''), st;
    if (fg[1] === 'entfernen') { // {id}; ein nur einmal erlaubter Browser darf andere nicht entfernen
      var ich = zugang.eintrag(req); if (!zugang.local(req) && (!ich || ich.bis && ich.hash.indexOf(o.id) !== 0)) return answer(res, 403, { error: M('nicht erlaubt') });
      if (!/^[0-9a-f]{12}$/.test(o.id) || !zugang.entferne(o.id)) return answer(res, 404, { error: M('Dieses Ger\u00e4t ist schon entfernt') });
      answer(res, 200, {}); return zugangNeu();
    }
    if (zugang.allowed(req)) return answer(res, 200, { stand: 'frei' });
    st = freigaben.hole(k && k[1]);
    if (st.stand === 'ja') { answer(res, 200, { stand: 'frei' }, { 'Set-Cookie': [zugang.gib(st, st.ja === 'einmal'), ANFRAGE + '=; Path=/api/freigabe; Max-Age=0; HttpOnly; SameSite=Strict'] }); return zugangNeu(); }
    if (fg[1] === 'stand' || st.stand === 'offen') return answer(res, 200, st);
    if (!lgAn || bildAus) return answer(res, 409, { error: M('Der Fernseher ist aus. Schalte ihn ein und versuche es noch einmal') });
    freigaben.frage(ip, freigabe.geraet(req.headers['user-agent'], o.tippt === true), function (a) {
      if (a.warten) return answer(res, 429, { error: zuViele(a.warten) });
      if (a.besetzt) return answer(res, 409, { error: M('Am Fernseher wartet schon eine andere Anfrage. Versuche es in einer Minute noch einmal') });
      if (a.fehler) return answer(res, 502, { error: M('Der Fernseher zeigt die Frage nicht. Nimm stattdessen die PIN') });
      answer(res, 200, { stand: 'offen', code: a.code, rest: a.rest }, { 'Set-Cookie': ANFRAGE + '=' + a.s + '; Path=/api/freigabe; Max-Age=300; HttpOnly; SameSite=Strict' });
    });
  });
  // Rueckfallweg: PIN als Mitteilung am TV. Die Antwort enthaelt sie nie
  if (url === '/api/pin/zeigen') return post(req, res, function () {
    if (zugang.allowed(req)) return answer(res, 200, { frei: true });
    if (!lgAn || bildAus) return answer(res, 409, { error: M('Der Fernseher ist aus. Schalte ihn ein und versuche es noch einmal') });
    var wer = werFragt(req), z = freigaben.gesperrt(wer) ? { warten: freigaben.warten(wer) } : zugang.zeige();
    if (z.warten) return answer(res, 429, { error: zuViele(z.warten) });
    if (z.schon) return answer(res, 200, {});
    hinweis(T('Siri Remote: PIN {0} f\u00fcr den Browser auf {1}', z.pin, wer), function (m) {
      log('[zugang] PIN-Mitteilung fuer', wer, m.returnValue ? 'gezeigt' : 'nicht gezeigt');
      if (m.returnValue) answer(res, 200, {}); else answer(res, 502, { error: M('Der Fernseher zeigt die Mitteilung nicht. Nimm am TV in der App "Browser freigeben"') });
    });
  });
  // PIN im Klartext und Freigaben loeschen nur am TV, einloesen von ueberall
  if (url === '/api/pin' || url === '/api/pin/clear') return post(req, res, function () {
    if (!zugang.local(req)) return answer(res, 403, { error: M('nur am TV') });
    if (url === '/api/pin') { freigaben.entsperren(); return answer(res, 200, zugang.newPin()); }
    freigaben.abbrechen(); zugang.clear(); answer(res, 200, {}); zugangNeu();
  });
  if (url === '/api/pin/redeem') return post(req, res, function (o) {
    var c = zugang.redeem(o && o.pin, { name: freigabe.geraet(req.headers['user-agent'], o && o.tippt === true), ip: werFragt(req) }); answer(res, c ? 200 : 403, c ? {} : { error: M('PIN falsch oder abgelaufen') }, c && { 'Set-Cookie': c }); if (c) zugangNeu();
  });
  if (setup.http(url, req, res, { answer: answer, post: post, local: zugang.local.bind(zugang), allowed: zugang.allowed.bind(zugang) })) return;
  // Apple TV koppeln: suchen, koppeln {name}, pin {pin}, abbrechen. Verlauf kommt als Ereignis "atv"
  var atv = /^\/api\/atv\/(suchen|koppeln|pin|abbrechen|loesen)$/.exec(url);
  if (atv) return post(req, res, function (o) {
    o = o || {};
    if (atv[1] === 'suchen') koppeln.suchen(); else if (atv[1] === 'koppeln') koppeln.start(o.name); else if (atv[1] === 'pin') koppeln.eingabe(o.pin); else if (atv[1] === 'loesen') netzLoesen(); else koppeln.abbrechen();
    answer(res, 200, koppeln.state());
  });
  // Home Assistant: verbinden oeffnet fuer 5 Minuten die Einrichtung. Verlauf kommt als Ereignis "ha"
  var haW = /^\/api\/ha\/(verbinden|abbrechen|loesen)$/.exec(url);
  if (haW) return post(req, res, function () {
    var g = satellit.geraet; if (haW[1] === 'verbinden') g.oeffne(); else if (haW[1] === 'loesen') g.loese(); else g.schliesse();
    answer(res, 200, g.zustand());
  });
  // Siri am Apple TV: verbinden zeigt den Code fuer Apple Home und oeffnet fuer 10 Minuten. Verlauf kommt als Ereignis "siri"
  var siW = /^\/api\/siri\/(verbinden|abbrechen|loesen)$/.exec(url);
  if (siW) return post(req, res, function () {
    if (siW[1] === 'verbinden') apple.oeffne(); else if (siW[1] === 'loesen') apple.loese(); else apple.schliesse();
    answer(res, 200, apple.zustand());
  });
  // Protokoll fuer die Diagnose, unveraendert. Neue Zeilen kommen als Ereignis "log"
  if (url === '/api/protokoll') {
    var was = (/[?&]was=([^&]*)/.exec(req.url) || [])[1] || 'daemon', pd = Object.prototype.hasOwnProperty.call(PROTOKOLLE, was) && PROTOKOLLE[was]; if (!pd) return answer(res, 400, { error: 'was' });
    return bericht.ende(pd, bericht.MAX, function (l) { answer(res, 200, { zeilen: l, fehler: bericht.FEHLER.source, ausfuehrlich: proto.stand() }); });
  }
  if (url === '/api/protokoll/ausfuehrlich') return post(req, res, function (o) { // {an}: alles mitschreiben, endet von selbst
    if (!o || typeof o.an !== 'boolean') return answer(res, 400, { error: 'an' });
    proto.setze(o.an); protoNeu(); answer(res, 200, proto.stand());
  });
  if (url === '/api/bericht') return post(req, res, function (o) { // {tasten}: Fehlerbericht als Text, geht nur an diese Seite
    berichten(!!(o && o.tasten), function (t) { answer(res, 200, { text: t, name: 'siriremote-' + VERSION + '-' + new Date().toISOString().slice(0, 16).replace(/[-:]/g, '').replace('T', '-') + '.txt' }); });
  });
  if (url === '/api/events') {
    var will = { log: /[?&]log=1/.test(req.url), hid: /[?&]hid=1/.test(req.url) };
    res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store', 'Connection': 'keep-alive' });
    res.write('retry: 2000\n\n');
    res.fern = !zugang.local(req); res.anfrage = req; res.will = will; clients.push(res); if (will.hid) scanHidraw();
    req.on('close', function () { var i = clients.indexOf(res); if (i >= 0) clients.splice(i, 1); });
    return;
  }

  // Texte der Seiten in der eingestellten Sprache, auch fuer die PIN-Seite; enthaelt nichts Vertrauliches
  if (url === '/i18n.js') { res.writeHead(200, { 'Content-Type': 'application/javascript', 'Cache-Control': 'no-store' }); return res.end(i18n.seite(conf.sprache)); }

  // statische Dateien
  var file = url === '/' ? '/index.html' : url;
  if (!frei && /\.html$/.test(file)) file = '/zugang.html';
  var full = path.normalize(path.join(PUBLIC, file));
  if (full.indexOf(PUBLIC) !== 0) { res.writeHead(403); return res.end(); }
  fs.readFile(full, function (err, data) {
    if (err) { res.writeHead(404); return res.end('not found'); }
    res.writeHead(200, { 'Content-Type': MIME[path.extname(full)] || 'application/octet-stream', 'Cache-Control': 'no-store', 'X-Frame-Options': 'DENY', 'Content-Security-Policy': "frame-ancestors 'none'" }); // keine fremde Seite soll den Knopf unterschieben
    res.end(data);
  });
});

// SSE-Keepalive
setInterval(function () { if (clients.some(function (c) { return c.fern && !zugang.eintrag(c.anfrage); })) zugangNeu(); broadcast('ping', { t: Date.now() }); }, 15000);

// Port belegt: beenden statt ohne UI weiterlaufen und Tasten doppelt senden (run.sh startet neu)
server.on('error', function (e) { log('HTTP', e.message); process.exit(1); });
server.listen(PORT, '0.0.0.0', function () { log('RemoteProxy', VERSION, 'lauscht auf', PORT); });
// Menue bereithalten; etwas spaeter, damit die App-Liste fuer die Logos da ist
setTimeout(function () { menu.vorab(); }, 4000);
lunaSubscribe('menue', 'luna://com.webos.applicationManager/getAppLifeEvents', { subscribe: true }, function (m) { menu.leben(m); if (ueber4) ueber4.ereignis(m); });
process.on('uncaughtException', function (e) { log('uncaught', e.stack || e); });
