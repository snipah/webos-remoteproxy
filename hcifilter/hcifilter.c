/*
 * hcifilter.so – LD_PRELOAD-Filter fuer webos-bluetooth-service (LG webOS, MTK-Bluetooth).
 *
 * Zweck (Siri Remote am LG-TV):
 *  1. Doppeltes Verschluesseln verhindern: LGs Stack schickt nach erfolgreicher Verschluesselung
 *     ein zweites "LE Enable Encryption" (0x2019) -> Schluesselwechsel, der mit der Siri Remote
 *     haengen bleibt. Fuer bereits verschluesselte Verbindungen zu konfigurierten Geraeten wird
 *     0x2019 nicht an den Controller gegeben; der Stack bekommt Command Status + Key Refresh
 *     Complete (0x30) synthetisch zurueck.
 *  2. Controller-Adressaufloesung einschalten (LE Set Address Resolution Enable, 0x202D), die der
 *     Stack nie setzt: direkt nach HCI_Reset (Controller noch inaktiv).
 *
 *  3. Report-Meldungen (CCCDs) der Siri Remote einschalten, wenn der TV das nach dem Wiederverbinden
 *     nicht selbst tut, und Notifications auf /tmp/hcifilter.sock ausgeben.
 *
 *  4. Wecken beschleunigen: Der Stack stellt vor dem Suspend den LE-Scan auf 15 von 80 ms. Kommt dieser
 *     Befehl (0x200B) nach dem Einschalten der Weckfilter (0xFD57 00 01), wird das Fenster auf das
 *     Intervall gesetzt (dauernd lauschen). Scans im Betrieb bleiben unveraendert.
 *
 *  5. Wecken nach einem Stromausfall: Der LG geht dann nach rund 31 s in den Tiefschlaf, bevor der Daemon laeuft.
 *     a) Fehlt beim Einschalten der Weckfilter (0xFD57 00 01) der eigene Filter mit Index 5, wird er hier gesetzt,
 *        bei zwei Remotes auch Index 6 fuer die zweite.
 *     b) In den ersten 28 s nach dem Systemstart wird die Remote nicht in die Filterliste (0x2011) gelassen. Sonst
 *        reisst ihre Verbindung beim Tiefschlaf ab, sie sucht 20 s lang und weckt den LG von selbst. Der Daemon
 *        traegt sie spaeter ein (woble.js, herein()).
 *     Beides entfaellt, wenn eine der Dateien weckfilter-aus / autostart-aus im Daemon-Ordner liegt.
 *
 *  6. Akkustand lesen: ein ATT Read By Type (0x2A19) je Verbindung, wenn die Meldungen laufen und der Stack ruht, danach
 *     hoechstens alle 6 h und nur, wenn die Remote gerade selbst sendet. Nie, wenn der Tiefschlaf bevorsteht.
 *     Ausgabe auf dem Socket: "B <handle> <Prozent>".
 *
 *  7. Laden: danach einmal je Verbindung den Ladezustand (0x2A1A) lesen und dessen Meldungen und die des Akkustands einschalten.
 *     Haengt die Remote am Kabel, wird der Stand zur Sicherheit auch alle 10 min gelesen. Die Meldungen sieht der Stack nicht.
 *     Ausgabe: "L <handle> <Byte hex>".
 *
 *  8. Infrarot: auf Wunsch (Zeile "I lies|aus|an <Taste>|speichern [<Adresse>]" am Tap-Socket) die Lautstaerketasten im Infrarotspeicher der Remote
 *     ab- oder einschalten. Nie von selbst. Antwort: "I <handle> ...", die letzte Zeile eines Auftrags beginnt mit ENDE.
 *
 * Funktionsweise: open("/dev/stpbt") liefert dem Stack ein Ende eines socketpair. Ein Relay-Thread
 * verbindet es mit dem echten Geraet und parst H4-Pakete in beide Richtungen. Bei unbekanntem
 * Pakettyp schaltet die betroffene Richtung auf reines Durchreichen (kein Filtern mehr).
 *
 * Zweiter Weg (LG C5, webOS 10, MT7921): Dort gibt es kein /dev/stpbt. Die Vendor-Lib oeffnet einen HCI-Socket des Kernels
 * (bind auf HCI_CHANNEL_USER). bind() setzt dann an dieselbe Dateinummer ein Ende eines socketpair, der Rest laeuft wie oben.
 * Unterschiede (g_paket): genau ein H4-Paket je read/write; Verbindungsaufbau mit 0x2043 statt 0x200D; Weckfilter-Parameter
 * ein Byte laenger. Punkt 4 und 5b entfallen dort: Sie beruhen auf Messungen am CX, am C5 ist beides offen.
 *
 * Umgebungsvariablen:
 *   HCIFILTER_OFF=1          Filter aus (nur Durchreichen ohne Proxy: open() unveraendert)
 *   HCIFILTER_PEERS=a,b      Identitaetsadressen (aa:bb:..), fuer die 0x2019-Filter gilt
 *                            (Default: keine). Endung "/1" = 1. Gen (schwarz): andere Handles, siehe G1_*
 *   HCIFILTER_NORPA=1        0x202D nicht setzen; 2 = dazu die Werbung der Siri Remote sichtbar machen (webOS 4)
 *   HCIFILTER_CCCD=37,3b,..  CCCD-Handles, die nach dem Verbinden eingeschaltet werden ("off" = aus)
 *   HCIFILTER_NOMIK=1        Mikrofon nie ausgeben, MTU nicht aushandeln
 *   HCIFILTER_NOSCAN=1       Scan-Fenster vor dem Suspend nicht aendern
 *   HCIFILTER_NOWECK=1       Punkt 5 abschalten
 *   HCIFILTER_NOAKKU=1       Punkt 6 abschalten
 *   HCIFILTER_NOLADEN=1      Punkt 7 abschalten (NOAKKU schaltet ihn mit ab)
 *   HCIFILTER_LOG=pfad       Logdatei (Default /tmp/hcifilter.log)
 */
#define _GNU_SOURCE
#include <dlfcn.h>
#include <errno.h>
#include <fcntl.h>
#include <poll.h>
#include <pthread.h>
#include <signal.h>
#include <stdarg.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/ioctl.h>
#include <sys/socket.h>
#include <sys/time.h>
#include <time.h>
#include <unistd.h>

#define DEV_PATH "/dev/stpbt"
#define MAX_PEERS 8
#define MAX_CONN 16
#define BUFSZ 4096

static int (*real_open)(const char *, int, ...);
static int (*real_close)(int);
static int (*real_ioctl)(int, unsigned long, ...);
static int (*real_fcntl)(int, int, ...);
static int (*real_bind)(int, const struct sockaddr *, socklen_t);

static pthread_mutex_t g_lock = PTHREAD_MUTEX_INITIALIZER;
static int g_app_fd = -1;  /* unser Ende des socketpair (Schreibziel Richtung Stack) */
static int g_warte;        /* webOS 4: close() wartet auf das echte Geraet */
static int g_dev_fd = -1;  /* echtes /dev/stpbt */
static int g_paket;        /* 1 = HCI-Socket (C5): ein H4-Paket je read/write */
static FILE *g_log;

static uint8_t g_peers[MAX_PEERS][6]; /* MSB-first wie "aa:bb:.." */
static int g_gen[MAX_PEERS];          /* 1 = 1. Gen, sonst 2 */
static int g_npeers;
static int g_norpa;
static int g_noscan;
static int g_noakku;
static int g_noladen;
static int g_wob; /* Weckfilter eingeschaltet, Suspend steht bevor: 0 = nein, 1 = ja, 2 = Scan geaendert, warte auf CC */

/* Weckfilter Index 5 (Punkt 5) */
#define DAEMON_DIR "/home/root/siriremote/daemon/"
#define START_MS 28000
#define ARM_TIMEOUT_MS 300
static int g_noweck;
static int g_nomik;
static int g_opens;        /* wievieltes open() seit dem Start des Dienstes */
/* Weckfilter Index 5 im Chip. GESETZT erst, wenn der Chip Parameter UND Muster bestaetigt hat, egal ob vom Daemon oder von uns */
enum { APCF_UNBEKANNT, APCF_AUS, APCF_LAEUFT, APCF_GESETZT, APCF_FEHLER };
static const char *const g_apcf_text[] = { "unbekannt", "nicht gesetzt", "unvollstaendig", "gesetzt", "gescheitert" };
static int g_apcf;
static long long g_trenn_t;   /* letzte Trennung einer Siri Remote */
static int g_apcf_teil;    /* bestaetigt: 1 = Parameter, 2 = Muster */
static int g_apcf_vers;    /* eigene Versuche seit dem letzten Reset, hoechstens APCF_MAX */
#define APCF_MAX 3
static int g_arm_nach;     /* zurueckgehaltene Befehle laufen gerade durch: nicht gleich noch einmal versuchen */
static int g_arm_spaet;    /* Unterbefehl, auf dessen Antwort wir nicht mehr warten: Kommt sie doch noch, gehoert sie nicht dem Stack */
/* unbeantwortete 0xFD57 des Stacks und des Daemons */
static int g_fd57_out;
static struct { uint8_t sub, art; } g_fdq[32]; /* art: 1 = Parameter 5, 2 = Muster 5, 0 = anderes */
#define MAX_WECK 3         /* wie MAX in woble.js */
static int g_arm;          /* 0 = nichts, sonst laufender Schritt: ungerade = Parameter, gerade = Muster; je Remote zwei */
static long long g_arm_t;
/* Filterliste (0x2011 rein, 0x2012 raus) laesst sich nicht aendern, solange der Chip auf Verbindungen wartet (Status 0x0c). Der Stack
 * wartet fast immer. Darum gescheiterte und beim Systemstart zurueckgehaltene Eintraege merken und direkt vor dem naechsten
 * 0x200D nachholen. Ohne das blieb am 22.12.2026 nach dem Kaltstart eine von zwei Remotes ausgesperrt. */
#define LISTE 100          /* g_arm ab hier: LISTE + Nummer der Remote */
static uint16_t g_soll[MAX_PEERS];                 /* 0 = nichts offen, sonst 0x2011 oder 0x2012 */
/* C5: Der Chip legt jeden doppelten Eintrag noch einmal an. Der Daemon traegt die Remotes bei jedem Start 15-mal ein, nach zwei Starts war
 * die Liste voll (Status 0x07) und die Magic Remote kam nach dem Trennen nicht mehr hinein (22.12.2026 17:31). Darum Eingetragene merken. */
static uint8_t g_drin[MAX_PEERS];
static struct { uint16_t op; int peer; } g_lq[32]; static int g_ln; /* unbeantwortete 0x2011/0x2012 des Stacks, peer 0 = fremd */
static uint8_t g_armq[1024]; static int g_armn; /* solange zurueckgehaltene Befehle des Stacks */

struct conn {
    int used; uint16_t handle; uint8_t peer[6]; int match; int gen; int encrypted;
    /* CCCD-Injektion */
    long long t_enc, t_last, t_inj; /* ms: verschluesselt seit / letzter Stack-ATT-Verkehr / Injektion gesendet */
    int stack_cccd;                 /* Stack hat Report-CCCDs selbst geschrieben */
    int stack_req;                  /* ATT-Request des Stacks unbeantwortet */
    int acl_out;                    /* ACL-Pakete des Stacks beim Controller */
    int inj_idx, inj_wait, inj_credit, inj_done, inj_ok;
    /* Akkustand (Punkt 6); inj_wait == 2, solange die Anfrage laeuft */
    int bat;                        /* 0 = offen, 1 = Anfrage laeuft, 2 = erledigt */
    int bat_late, bat_pct;          /* Antwort kam nicht rechtzeitig / letzter Stand, gueltig mit bat_h */
    uint16_t bat_h; long long t_bat; /* Handle des Werts / offen bzw. erledigt seit */
    /* Laden (Punkt 7); inj_wait == 5, solange eine Anfrage laeuft */
    int lad;                        /* 0 = Zustand lesen, 1 = dessen Meldungen, 2 = Meldungen des Akkustands einschalten, 3 = erledigt */
    int lad_late, lad_byte;         /* Antwort steht noch aus / letzter Zustand, gueltig mit lad_h */
    int lad_abo, bat_abo;           /* Meldungen selbst eingeschaltet */
    uint16_t lad_h;
    /* Infrarot der Remote (Punkt 8); inj_wait == 6, solange eine Anfrage laeuft */
    int ir;                         /* 0 = nichts, 1 = Kanal suchen, 2 = lesen, 3 = schreiben */
    int ir_von, ir_n; uint8_t ir_p[5]; /* Suche ab Handle / Laenge und Inhalt des Auftrags, 0 = nur lesen */
    uint16_t ir_h; long long ir_t;  /* Handle des Kanals, 0 = nicht gefunden / Auftrag seit */
    /* Mikrofon; inj_wait == 3, solange die MTU-Anfrage laeuft */
    int siri;                       /* Siri-Taste gedrueckt: nur dann geht das Mikrofon an den Daemon */
    int mtu, mtu_ok, mtu_late;      /* 0 = offen, 1 = Anfrage laeuft, 2 = erledigt / vergroessert / Antwort steht noch aus */
    int stack_mtu;                  /* Stack hat selbst gefragt */
    int g1_tasten;                  /* 1. Gen: zuletzt gemeldete Tasten */
    int ton_n, ton_log; long long t_siri; /* Protokoll je Druck auf Siri: Tonpakete, noch zu meldende Pakete, Beginn */
    int ton, ton_late; long long t_ton; /* 1. Gen: Ton anfordern: 0 = nichts, 1 = offen, 2 = Anfrage laeuft (inj_wait == 4) / Antwort steht noch aus */
    int teil_n; uint8_t teil[256];  /* Anfang eines geteilten Mikrofonpakets */
    int held_n; uint8_t held[2048]; /* waehrend eigener Requests zurueckgehaltene Stack-Pakete */
};
static struct conn g_conn[MAX_CONN];

static uint16_t g_cccd[16] = { 0x37, 0x3b, 0x3f, 0x43, 0x47, 0x4b }; /* Report-CCCDs der Siri Remote */
static int g_ncccd = 6;
/* 1. Gen (A1513, A1962), Handles laut github.com/Yanndroid/SiriRemote-Linux: Tasten, Touch und Mikrofon kommen alle ueber
 * 0x23. Einschalten: CCCD 0x24, dann 0xAF an 0x1d. Tasten und Touch sind hoechstens 20 Byte lang,
 * Mikrofon 82 (A1513, Speex) oder 101 (A1962, Opus). Ton kommt erst, wenn der Host nach dem Druck auf Siri 98 01 an 0x1d schreibt; waehrenddessen
 * stehen die Tasten nur im Tonpaket (Byte 1). Quelle github.com/The1TrueJoe/siri-remote. Auf die MTU-Anfrage
 * antwortet sie 23, ganze Tonpakete sendet sie aber erst danach; ohne Anfrage kuerzt sie auf 20 Byte. */
#define G1_INPUT 0x23
#define G1_CCCD 0x24
#define G1_MAGIC 0x1d
#define G1_MAXLEN 20
static int inj_steps(const struct conn *c) { return c->gen == 1 ? 2 : g_ncccd; }
static uint16_t inj_handle(const struct conn *c) { return c->gen == 1 ? (c->inj_idx ? G1_MAGIC : G1_CCCD) : g_cccd[c->inj_idx]; }

static int g_rpa_state; /* 0 = nichts, 1 = 0x202D gesendet, warte auf CC; 2 = erledigt */
static uint8_t g_held[64]; static int g_held_len; /* zurueckgehaltenes Reset-CC */

/* ------------------------------------------------------------------ Log */
static void logf_(const char *fmt, ...) {
    if (!g_log) return;
    struct timeval tv; gettimeofday(&tv, NULL);
    struct tm tm; localtime_r(&tv.tv_sec, &tm);
    fprintf(g_log, "%02d:%02d:%02d.%03d ", tm.tm_hour, tm.tm_min, tm.tm_sec, (int)(tv.tv_usec / 1000));
    va_list ap; va_start(ap, fmt); vfprintf(g_log, fmt, ap); va_end(ap);
    fputc('\n', g_log); fflush(g_log);
}

static void init_syms(void) {
    if (!real_open) real_open = dlsym(RTLD_NEXT, "open");
    if (!real_close) real_close = dlsym(RTLD_NEXT, "close");
    if (!real_ioctl) real_ioctl = dlsym(RTLD_NEXT, "ioctl");
    if (!real_fcntl) real_fcntl = dlsym(RTLD_NEXT, "fcntl");
    if (!real_bind) real_bind = dlsym(RTLD_NEXT, "bind");
}

static int parse_mac(const char *s, uint8_t out[6]) {
    unsigned v[6];
    if (sscanf(s, "%x:%x:%x:%x:%x:%x", &v[0], &v[1], &v[2], &v[3], &v[4], &v[5]) != 6) return -1;
    for (int i = 0; i < 6; i++) out[i] = (uint8_t)v[i];
    return 0;
}

static void load_config(void) {
    const char *lp = getenv("HCIFILTER_LOG");
    g_log = fopen(lp ? lp : "/tmp/hcifilter.log", "a");
    g_warte = !access(DAEMON_DIR "../webos4/start.sh", F_OK);
    { const char *e = getenv("HCIFILTER_NORPA"); g_norpa = !e ? 0 : *e == '2' ? 2 : 1; }
    g_noscan = getenv("HCIFILTER_NOSCAN") != NULL;
    g_nomik = getenv("HCIFILTER_NOMIK") != NULL;
    g_noweck = getenv("HCIFILTER_NOWECK") != NULL;
    g_noakku = getenv("HCIFILTER_NOAKKU") != NULL;
    g_noladen = getenv("HCIFILTER_NOLADEN") != NULL;
    const char *p = getenv("HCIFILTER_PEERS");
    if (!p) p = "";
    char buf[256]; snprintf(buf, sizeof buf, "%s", p);
    for (char *t = strtok(buf, ","); t && g_npeers < MAX_PEERS; t = strtok(NULL, ","))
        if (parse_mac(t, g_peers[g_npeers]) == 0) { const char *s = strchr(t, '/'); g_gen[g_npeers++] = s && s[1] == '1' ? 1 : 2; }
    const char *cc = getenv("HCIFILTER_CCCD"); /* "37,3b,..." hex; "off" = aus */
    if (cc) {
        g_ncccd = 0; char cb[128]; snprintf(cb, sizeof cb, "%s", cc);
        if (strcmp(cb, "off")) for (char *t = strtok(cb, ","); t && g_ncccd < 16; t = strtok(NULL, ",")) g_cccd[g_ncccd++] = (uint16_t)strtoul(t, NULL, 16);
    }
    logf_("hcifilter geladen (pid %d), %d Peer(s), norpa=%d", getpid(), g_npeers, g_norpa);
}

/* ------------------------------------------------------------------ Verbindungen */
static struct conn *conn_get(uint16_t h, int create) {
    for (int i = 0; i < MAX_CONN; i++) if (g_conn[i].used && g_conn[i].handle == h) return &g_conn[i];
    if (!create) return NULL;
    for (int i = 0; i < MAX_CONN; i++) if (!g_conn[i].used) { memset(&g_conn[i], 0, sizeof g_conn[i]); g_conn[i].used = 1; g_conn[i].handle = h; return &g_conn[i]; }
    return NULL;
}
/* 0 = fremd, sonst Nummer in g_peers + 1 */
static int peer_match(const uint8_t lsb[6]) {
    uint8_t msb[6]; for (int i = 0; i < 6; i++) msb[i] = lsb[5 - i];
    for (int i = 0; i < g_npeers; i++) if (!memcmp(msb, g_peers[i], 6)) return i + 1;
    return 0;
}

/* ------------------------------------------------------------------ I/O-Helfer */
static int gen_of(const uint8_t lsb[6]) { int i = peer_match(lsb); return i ? g_gen[i - 1] : 0; }

static int write_all(int fd, const uint8_t *b, int n) {
    while (n > 0) {
        ssize_t w = write(fd, b, n);
        if (w < 0) { if (errno == EINTR) continue; if (errno == EAGAIN) { struct pollfd p = { fd, POLLOUT, 0 }; poll(&p, 1, 100); continue; } return -1; }
        b += w; n -= (int)w;
    }
    return 0;
}

#ifdef TESTZEIT
static long long now_ms(void) { return TESTZEIT; }
#else
static long long now_ms(void) { struct timespec t; clock_gettime(CLOCK_MONOTONIC, &t); return (long long)t.tv_sec * 1000 + t.tv_nsec / 1000000; }
#endif

/* H4-Paketlaenge (inkl. Typbyte) oder 0 = unvollstaendig, -1 = unbekannter Typ */
static int h4_len(const uint8_t *b, int n, int dir_to_ctrl) {
    if (n < 1) return 0;
    switch (b[0]) {
    case 0x01: return n < 4 ? 0 : 4 + b[3];                                  /* Command */
    case 0x02: return n < 5 ? 0 : 5 + (b[3] | (b[4] << 8));                  /* ACL */
    case 0x03: return n < 4 ? 0 : 4 + b[3];                                  /* SCO */
    case 0x04: return n < 3 ? 0 : 3 + b[2];                                  /* Event */
    case 0x05: return n < 5 ? 0 : 5 + ((b[3] | (b[4] << 8)) & 0x3fff);       /* ISO */
    default: (void)dir_to_ctrl; return -1;
    }
}

/* ------------------------------------------------------------------ Stack -> Controller */
static void inject_to_app(const uint8_t *b, int n) { write_all(g_app_fd, b, n); }

static int arm_steps(void) { return 2 * (g_npeers < MAX_WECK ? g_npeers : MAX_WECK); }
static int weck_an(void) {
    return !g_noweck && arm_steps() && access(DAEMON_DIR "weckfilter-aus", F_OK) && access(DAEMON_DIR "autostart-aus", F_OK);
}
static void arm_send(int step) {
    int nr = (step - 1) / 2;
    /* CX: 17 Byte Parameter. C5: 18 (num_of_tracking_entries mit 2 Byte), so sendet es LGs Stack dort selbst */
    uint8_t a[22] = { 0x01, 0x57, 0xfd, (uint8_t)(17 + g_paket), 1, 0, 5, 32, 0, 32, 0, 0, 129 };
    uint8_t b[] = { 0x01, 0x57, 0xfd, 29, 6, 0, 5, 0x4c, 0, 7, 13, 2, 20, 3, 2, 0, 0, 0, 0, 0, 0,
                    255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255 };
    a[6] = b[6] = (uint8_t)(5 + nr); memcpy(b + 15, g_peers[nr], 6);
    /* 1. Gen: 8A 07 <Produkt, Maske 0> 02 02 <Adresse>. Sendet sie nur nach einem Tastendruck, sonst schweigt sie (gemessen 22.12.2026).
     * Die Maske braucht zuerst zwei Bytes fuer die Firma (gleiche Laenge wie die Daten). Fehlen sie, verschiebt sie sich und nichts passt.
     * Beim Muster oben (nur 255) faellt das nicht auf; es ist so am TV erprobt und bleibt. */
    uint8_t g1[] = { 0x01, 0x57, 0xfd, 29, 6, 0, (uint8_t)(5 + nr), 0x4c, 0, 0x8a, 7, 0, 2, 2, 0, 0, 0, 0, 0, 0,
                     255, 255, 255, 255, 0, 255, 255, 255, 255, 255, 255, 255, 255 };
    memcpy(g1 + 14, g_peers[nr], 6);
    g_arm = step; g_arm_t = now_ms();
    if (step & 1) write_all(g_dev_fd, a, 21 + g_paket); else if (g_gen[nr] == 1) write_all(g_dev_fd, g1, sizeof g1); else write_all(g_dev_fd, b, sizeof b);
}
static int arm_hold(const uint8_t *p, int n) {
    if (g_armn + n > (int)sizeof g_armq) return 0;
    memcpy(g_armq + g_armn, p, n); g_armn += n; return 1;
}
static int filter_cmd(uint8_t *p, int n);
/* naechsten offenen Eintrag senden; 0 = keiner mehr */
static int liste_send(void) {
    for (int i = 0; i < g_npeers; i++) if (g_soll[i]) {
        uint8_t c[] = { 0x01, (uint8_t)g_soll[i], 0x20, 7, 0, 0, 0, 0, 0, 0, 0 };
        for (int k = 0; k < 6; k++) c[5 + k] = g_peers[i][5 - k];
        g_arm = LISTE + i; g_arm_t = now_ms(); write_all(g_dev_fd, c, sizeof c); return 1;
    }
    return 0;
}
static void arm_end(const char *why, int stand) {
    int weck = g_arm < LISTE;
    if (!weck) { memset(g_soll, 0, sizeof g_soll); if (why) logf_("Filterliste: %s", why); }
    else { logf_("Weckfilter beim Tiefschlaf: %s", why); g_apcf = stand; g_apcf_teil = stand == APCF_GESETZT ? 3 : 0; }
    g_arm = 0; g_arm_nach = weck;
    static uint8_t q[sizeof g_armq]; int m = g_armn; memcpy(q, g_armq, m); g_armn = 0;
    for (int o = 0; o < m;) { int L = h4_len(q + o, m - o, 1); if (L <= 0) break; if (!filter_cmd(q + o, L)) write_all(g_dev_fd, q + o, L); o += L; }
    g_arm_nach = 0;
}

/* Muss der Filter den Index beim Einschalten von APCF selbst setzen? Nicht, solange beide Befehle des Daemons noch unterwegs sind: der Chip arbeitet sie vorher ab */
static int apcf_fehlt(void) {
    int t = g_apcf_teil; if (g_apcf == APCF_GESETZT) return 0;
    if (g_apcf == APCF_LAEUFT) for (int i = 0; i < g_fd57_out && i < 32; i++) t |= g_fdq[i].art;
    return t != 3;
}
/* webOS 4: Der Daemon hat das Muster geloescht, weil die Remote noch verbunden ist oder gerade erst getrennt wurde. Setzte der Filter hier seines, weckte
 * ihre Suche den LG nach 3 s von selbst (gemessen 29.12.2026, 11:55:50, Einschlafen nach der Pixelpflege) */
static int remote_sucht(void) {
    if (!g_warte) return 0;
    for (int i = 0; i < MAX_CONN; i++) if (g_conn[i].used && g_conn[i].match) return 1;
    return g_trenn_t && now_ms() - g_trenn_t < 22000;
}
/* Antwort auf einen 0xFD57 des Stacks oder Daemons */
static void apcf_antwort(int art, int st) {
    if (!art || g_apcf == APCF_AUS) return; /* inzwischen geloescht */
    if (st) { g_apcf = APCF_FEHLER; g_apcf_teil = 0; logf_("Weckfilter: %s abgelehnt, Status 0x%02x", art == 1 ? "Parameter" : "Muster", st); return; }
    g_apcf_teil |= art; if (g_apcf_teil == 3 && g_apcf == APCF_LAEUFT) { g_apcf = APCF_GESETZT; logf_("Weckfilter: vom Chip bestaetigt"); }
}
/* liefert 1, wenn das Paket verschluckt wurde */
static int filter_cmd(uint8_t *p, int n) {
    if (n < 4 || p[0] != 0x01) return 0;
    uint16_t op = p[1] | (p[2] << 8);
    if (g_arm) { /* Reihenfolge wahren, bis unsere Befehle beantwortet sind */
        if (op != 0x0c03) { if (arm_hold(p, n)) return 1; arm_end("Puffer voll", APCF_FEHLER); }
        else arm_end("Reset dazwischen", APCF_FEHLER);
    }
    if (op == 0x0c03) { g_wob = 0; g_apcf = APCF_AUS; g_apcf_teil = g_apcf_vers = g_arm_spaet = 0; g_fd57_out = 0; g_ln = 0; memset(g_soll, 0, sizeof g_soll); memset(g_drin, 0, sizeof g_drin); }
    if (op == 0x2010) memset(g_drin, 0, sizeof g_drin);
    if (op == 0xfd57 && n == 6 && p[4] == 0 && p[5] == 1 && !g_arm_nach && apcf_fehlt() && g_apcf_vers < APCF_MAX && weck_an() && !remote_sucht()) { g_apcf_vers++; g_apcf_teil = 0; arm_hold(p, n); arm_send(1); return 1; }
    if (op == 0xfd57) {
        int art = n >= 7 && p[5] == 0 && p[6] == 5 ? (p[4] == 1 ? 1 : p[4] == 6 ? 2 : 0) : 0;
        if (g_fd57_out < 32) { g_fdq[g_fd57_out].sub = n > 4 ? p[4] : 0; g_fdq[g_fd57_out].art = (uint8_t)art; }
        g_fd57_out++;
        if (art == 1) g_apcf_teil = 0;
        if (art) g_apcf = APCF_LAEUFT;
        if (n >= 6 && p[4] == 1 && (p[5] == 2 || (p[5] == 1 && n >= 7 && p[6] == 5))) { g_apcf = APCF_AUS; g_apcf_teil = 0; } /* alle oder unseren loeschen */
    }
    /* 1. Gen funkt offen mit ihrer festen Adresse. Bei eingeschalteter Aufloesung (0x202D) nimmt der Chip von einem Geraet mit
     * Schluessel aber nur verschleierte Adressen an (gemessen 22.12.2026: 0x200D mit Adresstyp 02 lief 30 s ins Leere, waehrend
     * sie den LG gezielt anrief). Darum beide Schluessel (0x2027) nullen und gezielt mit Typ 00 verbinden. */
    if (op == 0x2027 && n == 43 && gen_of(p + 5) == 1) { memset(p + 11, 0, 32); logf_("0x2027: Schluessel der 1. Gen genullt"); }
    if (op == 0x200d && n == 29 && p[8] == 0 && p[9] == 2 && gen_of(p + 10) == 1) { p[9] = 0; logf_("0x200D: 1. Gen mit Adresstyp 00"); }
    if (op == 0x200d && n == 29 && p[8] == 1 && (g_opens != 1 || now_ms() >= START_MS) && liste_send()) { arm_hold(p, n); return 1; }
    /* Dasselbe fuer LE Extended Create Connection: Filter, eigener Typ, Adresstyp, Adresse */
    if (op == 0x2043 && n >= 14 && p[4] == 0 && p[6] == 2 && gen_of(p + 7) == 1) { p[6] = 0; logf_("0x2043: 1. Gen mit Adresstyp 00"); }
    if (op == 0x2043 && n >= 14 && p[4] == 1 && liste_send()) { arm_hold(p, n); return 1; }
    if (op == 0x2011 && n == 11 && g_paket && peer_match(p + 5) && g_drin[peer_match(p + 5) - 1]) {
        int i = peer_match(p + 5) - 1, raus = 0;
        for (int k = 0; k < g_ln; k++) if (g_lq[k].op == 0x2012 && g_lq[k].peer == i + 1) raus = 1;
        if (!raus) { uint8_t cc[] = { 0x04, 0x0e, 0x04, 0x01, 0x11, 0x20, 0x00 }; g_soll[i] = 0; inject_to_app(cc, sizeof cc); return 1; }
    }
    if (op == 0x2011 && n == 11 && !g_paket && g_opens == 1 && now_ms() < START_MS && peer_match(p + 5) && weck_an()) {
        uint8_t cc[] = { 0x04, 0x0e, 0x04, 0x01, 0x11, 0x20, 0x00 };
        inject_to_app(cc, sizeof cc); g_soll[peer_match(p + 5) - 1] = 0x2011;
        logf_("Systemstart: Remote noch nicht zugelassen");
        return 1;
    }
    if (op == 0x0c03) ;
    else if (op == 0xfd57 && n == 6 && p[4] == 0x00 && !g_paket) g_wob = p[5] == 0x01; /* C5: dort immer an, sagt nichts ueber den Tiefschlaf */
    if ((op == 0x2011 || op == 0x2012) && n == 11 && g_ln < 32) { g_lq[g_ln].op = op; g_lq[g_ln++].peer = peer_match(p + 5); }
    if (op == 0x200b && n == 11 && g_wob && !g_noscan && !g_paket) {
        logf_("Suspend-Scan: Fenster 0x%02x%02x -> Intervall 0x%02x%02x", p[8], p[7], p[6], p[5]);
        p[7] = p[5]; p[8] = p[6]; g_wob = 2;
    }
    if (op == 0x2019 && n >= 6) {
        uint16_t h = (p[4] | (p[5] << 8)) & 0x0fff;
        struct conn *c = conn_get(h, 0);
        if (c && c->match && c->encrypted) {
            uint8_t cs[] = { 0x04, 0x0f, 0x04, 0x00, 0x01, 0x19, 0x20 };
            uint8_t kr[] = { 0x04, 0x30, 0x03, 0x00, (uint8_t)(h & 0xff), (uint8_t)(h >> 8) };
            inject_to_app(cs, sizeof cs);
            inject_to_app(kr, sizeof kr);
            logf_("0x2019 fuer verschluesselte Verbindung 0x%03x verworfen -> CS + KeyRefresh synthetisch", h);
            return 1;
        }
        logf_("0x2019 Verbindung 0x%03x durchgereicht (match=%d enc=%d)", h, c ? c->match : -1, c ? c->encrypted : -1);
    }
    return 0;
}

/* ------------------------------------------------------------------ Tap: Notifications an lokale Clients */
#include <sys/un.h>
#include <sys/stat.h>
#ifndef MSG_NOSIGNAL
#define MSG_NOSIGNAL 0
#endif
#ifndef SOCK_CLOEXEC
#define SOCK_CLOEXEC 0
#endif
#ifndef SOCK_NONBLOCK
#define SOCK_NONBLOCK 0
#endif
#define TAP_PATH "/tmp/hcifilter.sock"
#define TAP_MAX 4
#define TAP_AUDIO_HANDLE 0x36
#define TAP_BUTTON_HANDLE 0x3a
static int g_tap_listen = -1;
static int g_tap_cli[TAP_MAX] = { -1, -1, -1, -1 };
static unsigned long g_tap_count;

static void tap_open(void) {
    if (g_tap_listen >= 0) return;
    int s = socket(AF_UNIX, SOCK_STREAM | SOCK_CLOEXEC | SOCK_NONBLOCK, 0);
    if (s < 0) { logf_("tap socket: %s", strerror(errno)); return; }
    struct sockaddr_un a; memset(&a, 0, sizeof a); a.sun_family = AF_UNIX;
    snprintf(a.sun_path, sizeof a.sun_path, "%s", TAP_PATH);
    unlink(TAP_PATH);
    if (bind(s, (struct sockaddr *)&a, sizeof a) < 0 || listen(s, 4) < 0) { logf_("tap bind/listen: %s", strerror(errno)); real_close(s); return; }
    chmod(TAP_PATH, 0600);
    g_tap_listen = s;
    logf_("Tap-Socket %s bereit", TAP_PATH);
}
static void tap_accept(void) {
    int c = accept(g_tap_listen, NULL, NULL);
    if (c < 0) return;
    fcntl(c, F_SETFL, O_NONBLOCK);
    for (int i = 0; i < TAP_MAX; i++) if (g_tap_cli[i] < 0) {
        g_tap_cli[i] = c; logf_("Tap-Client verbunden (fd %d)", c);
        for (int k = 0; k < MAX_CONN; k++) { /* aktuellen Zustand nachreichen */
            struct conn *x = &g_conn[k]; if (!x->used || !x->match) continue;
            char b[96]; int n = snprintf(b, sizeof b, "C %03x %02x:%02x:%02x:%02x:%02x:%02x%s\n", x->handle, x->peer[5], x->peer[4], x->peer[3], x->peer[2], x->peer[1], x->peer[0], x->gen == 1 ? " 1" : "");
            if (x->encrypted) n += snprintf(b + n, sizeof b - n, "E %03x 1\n", x->handle);
            if (x->inj_ok) n += snprintf(b + n, sizeof b - n, "S %03x\n", x->handle);
            if (x->bat_h) n += snprintf(b + n, sizeof b - n, "B %03x %d\n", x->handle, x->bat_pct);
            if (x->lad_h) n += snprintf(b + n, sizeof b - n, "L %03x %02x\n", x->handle, x->lad_byte);
            send(c, b, n, MSG_NOSIGNAL);
        }
        return;
    }
    real_close(c);
}
static void tap_send(const char *line) {
    int n = (int)strlen(line);
    for (int i = 0; i < TAP_MAX; i++) {
        if (g_tap_cli[i] < 0) continue;
        ssize_t w = send(g_tap_cli[i], line, n, MSG_NOSIGNAL);
        if (w < 0 && (errno == EAGAIN || errno == EWOULDBLOCK)) continue; /* Client zu langsam: Zeile verwerfen */
        if (w != n) { real_close(g_tap_cli[i]); g_tap_cli[i] = -1; logf_("Tap-Client getrennt"); }
    }
}
static void tap_printf(const char *fmt, ...) {
    char b[600]; va_list ap; va_start(ap, fmt); vsnprintf(b, sizeof b, fmt, ap); va_end(ap); tap_send(b);
}
#define AKKU_DELAY_MS 2500
#define AKKU_GIVEUP_MS 20000
#define AKKU_ALLE_MS (6 * 3600 * 1000LL)
#define AKKU_KABEL_MS (10 * 60 * 1000LL)
static void akku_wert(struct conn *c, int pct) {
    if (pct > 100) return;
    c->bat_pct = pct; logf_("Akku 0x%03x: %d %%", c->handle, pct); tap_printf("B %03x %d\n", c->handle, pct);
}
static int am_kabel(const struct conn *c);
static void laden_wert(struct conn *c, int b) {
    int war = am_kabel(c);
    if (!c->lad_h || c->lad_byte != b) logf_("Laden 0x%03x: 0x%02x", c->handle, b);
    c->lad_byte = b; tap_printf("L %03x %02x\n", c->handle, b);
    if (c->lad == 3 && c->bat == 2 && war != am_kabel(c)) { c->bat = 0; c->t_bat = now_ms(); } /* an- oder abgesteckt: Stand frisch lesen */
}
/* Bluetooth-Definition von 0x2A1A: Bit 2 und 3 = 3 heisst entladen, 2 heisst nicht entladen, also am Kabel */
static int am_kabel(const struct conn *c) { return c->lad_h && ((c->lad_byte >> 2) & 3) == 2; }
/* ACL Controller->Stack: ATT Handle Value Notification (0x1b) / Indication (0x1d) von passenden Peers */
static void tap_acl(const uint8_t *p, int n) {
    if (n < 12 || p[0] != 0x02) return;
    uint16_t h = (p[1] | (p[2] << 8)) & 0x0fff; int pb = (p[2] >> 4) & 3;
    if (pb != 2) return;
    struct conn *c = conn_get(h, 0);
    if (!c || !c->match) return;
    int l2len = p[5] | (p[6] << 8), cid = p[7] | (p[8] << 8);
    if (cid != 4 || l2len < 3) return;
    uint8_t op = p[9];
    if (op != 0x1b && op != 0x1d) return;
    int ah = p[10] | (p[11] << 8);
    if (9 + l2len > n) return; /* geteilt; Mikrofonpakete hat mik_sammeln schon zusammengesetzt */
    if (c->bat == 2 && !c->bat_late && now_ms() - c->t_bat > AKKU_ALLE_MS) { c->bat = 0; c->t_bat = now_ms(); } /* Remote ist wach */
    if (c->bat_h && ah == c->bat_h) { if (l2len == 4) akku_wert(c, p[12]); return; }
    if (c->lad_h && ah == c->lad_h) { if (l2len == 4) laden_wert(c, p[12]); return; }
    if (c->gen == 1 && ah != G1_INPUT) return;
    int lang = l2len - 3 > G1_MAXLEN || (l2len - 3 > 2 && p[12] == 0x10); /* 1. Gen: Mikrofon, notfalls gekuerzt; bei Touch steht vorn die Fingerzahl */
    if (c->gen == 1 && l2len >= 5) {
        int neu = p[13], war = c->siri; c->siri = neu & 0x10;
        if (c->siri && !war && !g_nomik) { c->ton = c->ton == 2 ? 2 : 1; c->ton_n = 0; c->ton_log = 6; c->t_siri = now_ms(); }
        if (!c->siri && war && !g_nomik) logf_("Ton 0x%03x: %d Pakete in %lld ms%s", h, c->ton_n, now_ms() - c->t_siri, c->ton == 1 ? ", nie angefordert" : c->ton == 2 ? ", unbeantwortet" : "");
        if (lang) c->ton_n++;
        if (!c->siri && c->ton == 1) c->ton = 0;
        if (lang && !g_nomik && neu != c->g1_tasten) { tap_printf("N %03x %04x %02x%02x\n", h, ah, p[12], neu); g_tap_count++; }
        c->g1_tasten = neu;
    }
    if (c->gen != 1 && ah == TAP_BUTTON_HANDLE && l2len >= 5) c->siri = p[12] & 0x20;
    int mik = c->gen == 1 ? lang : ah == TAP_AUDIO_HANDLE;
    if (mik && (g_nomik || !c->siri)) return; /* Mikrofon: nur bei gehaltener Siri-Taste, eigener Zeilentyp A */
    char b[600]; int k = mik ? snprintf(b, sizeof b, "A %03x ", h) : snprintf(b, sizeof b, "N %03x %04x ", h, ah);
    for (int i = 12; i < 9 + l2len && k < (int)sizeof b - 4; i++) k += snprintf(b + k, sizeof b - k, "%02x", p[i]);
    b[k++] = '\n'; b[k] = 0;
    g_tap_count++;
    tap_send(b);
}

/* ------------------------------------------------------------------ CCCD-Injektion
 * LGs HID-Host schreibt die Report-CCCDs nur beim ersten Verbinden nach dem Koppeln. Fehlen sie nach
 * dem Verschluesseln, schreibt der Filter sie selbst (ATT Write Request, einer nach dem anderen).
 * ATT erlaubt nur einen offenen Request: gesendet wird nur, wenn der Stack ruht; solange unser Request
 * offen ist, werden Stack-Pakete dieser Verbindung zurueckgehalten. Antwort und Paket-Credit unserer
 * Requests sieht der Stack nicht. */
#define INJ_DELAY_MS 500
#define INJ_IDLE_MS 200
#define INJ_TIMEOUT_MS 3000
/* Mikrofonpakete der 2. Gen haben 99 Byte. LGs Stack handelt mit der Siri Remote keine MTU aus, bei 23 kaemen nur 20 davon an. Der Filter fragt
 * darum einmal je Verbindung selbst. Dem Stack werden Meldungen und Lesewerte weiter auf 23 gekuerzt, er sieht dasselbe wie vorher. */
#define MTU_WUNSCH 247
#define MTU_MIKROFON 102

static void inj_release(struct conn *c) {
    if (!c->held_n) return;
    int off = 0;
    while (off < c->held_n) {
        int L = h4_len(c->held + off, c->held_n - off, 1);
        if (L <= 0 || off + L > c->held_n) break;
        const uint8_t *p = c->held + off;
        if (((p[2] >> 4) & 3) != 1 && L >= 10 && p[7] == 4 && p[8] == 0 && !(p[9] & 1) && p[9] != 0x52 && p[9] != 0x1e && p[9] != 0xd2) c->stack_req = 1;
        c->acl_out++; off += L;
        if (g_paket) write_all(g_dev_fd, p, L);
    }
    if (!g_paket) write_all(g_dev_fd, c->held, c->held_n); c->held_n = 0; c->t_last = now_ms();
}
static void inj_stop(struct conn *c, const char *why) {
    logf_("CCCD-Injektion 0x%03x beendet: %s", c->handle, why);
    c->inj_wait = 0; c->inj_done = 1; inj_release(c);
}
static void akku_ende(struct conn *c, const char *why) {
    if (why) logf_("Akku 0x%03x: %s", c->handle, why);
    c->bat = 2; c->t_bat = now_ms(); c->inj_wait = 0; inj_release(c);
}
static void laden_ende(struct conn *c, const char *why) { /* why = aufgeben */
    if (why) { logf_("Laden 0x%03x: %s", c->handle, why); c->lad = 3; }
    c->inj_wait = 0; inj_release(c);
}
static void ir_ende(struct conn *c, const char *why) {
    logf_("IR 0x%03x: %s", c->handle, why); tap_printf("I %03x %s\n", c->handle, why);
    c->ir = 0; if (c->inj_wait == 6) { c->inj_wait = 0; inj_release(c); }
}
static void mtu_ende(struct conn *c, const char *why) {
    if (why) logf_("MTU 0x%03x: %s", c->handle, why);
    c->mtu = 2; c->inj_wait = 0; inj_release(c);
}
static void ton_ende(struct conn *c, const char *why) {
    if (why) logf_("Ton 0x%03x: %s", c->handle, why);
    c->ton = 0; c->inj_wait = 0; inj_release(c);
}
/* Infrarot der Remote (Punkt 8). Den Kanal nennt die Remote selbst: Report Reference (0x2908) = F0 03, der Wert liegt direkt davor.
 * Gesucht wird in kleinen Stuecken, damit jede Antwort in ein Paket passt. Aufbau der Befehle: github.com/henaxxx/a2854-siri-remote-linux */
#define IR_STUECK 12
#define IR_BIS 0x80
#define IR_ZEIT_MS 20000
static void ir_antwort(struct conn *c, const uint8_t *p, int n) {
    int op = p[9]; c->inj_wait = 0;
    if (c->ir == 1) {
        if (op == 0x09 && n >= 11 && p[10] == 4)
            for (int o = 11; o + 4 <= n; o += 4) {
                int h = p[o] | (p[o + 1] << 8); tap_printf("I %03x ref %04x %02x %02x\n", c->handle, h, p[o + 2], p[o + 3]); logf_("IR 0x%03x: Kennung an 0x%04x: %02x %02x", c->handle, h, p[o + 2], p[o + 3]);
                if (p[o + 2] == 0xf0 && p[o + 3] == 3 && h > 1) c->ir_h = h - 1;
            }
        else if (op != 0x01 || p[10] != 0x08 || p[13] != 0x0a) { inj_release(c); ir_ende(c, "ENDE Kennungen nicht lesbar"); return; }
        c->ir_von += IR_STUECK; inj_release(c);
        if (c->ir_von >= IR_BIS) { if (!c->ir_h) ir_ende(c, "ENDE kein Kanal F0 03"); else c->ir = c->ir_n ? 3 : 2; }
        return;
    }
    char b[160]; int k = 0; b[0] = 0;
    inj_release(c);
    if (op == 0x01) snprintf(b, sizeof b, "ENDE Fehler 0x%02x", p[13]);
    else if (op == 0x09) { k = snprintf(b, sizeof b, "ENDE Kanal %04x Inhalt", c->ir_h); for (int o = 13; o < n && k < 150; o++) k += snprintf(b + k, sizeof b - k, " %02x", p[o]); }
    else snprintf(b, sizeof b, "ENDE angenommen");
    ir_ende(c, b);
}
/* 1. Gen (schwarz): F0 liegt dort an 0x1d, ob sie dieselben Befehle versteht, ist UNGEPRUEFT. Darum aus, bis jemand die Datei infrarot-gen1 im
 * Daemon-Ordner anlegt. Siehe docs/infrarot.md */
static int g_ir1;
static int ir_gen1(void) { return g_ir1 || !access(DAEMON_DIR "infrarot-gen1", F_OK); }
static void ir_start(const char *z) {
    unsigned sel = 0; uint8_t a[5] = { 0 }, adr[6]; int n = 0; const char *e = strrchr(z, ' '); int eine = e && parse_mac(e + 1, adr) == 0; /* dahinter: nur diese Remote */
    if (!strncmp(z, "I lies", 6)) ;
    else if (sscanf(z, "I aus %x", &sel) == 1 || sscanf(z, "I an %x", &sel) == 1) {
        if (sel != 0x02 && sel != 0x04 && sel != 0x80) { tap_printf("I - ENDE unbekannte Taste\n"); return; }
        a[0] = 3; a[1] = (uint8_t)sel; a[4] = z[3] == 'n'; n = 5;
    } else if (!strncmp(z, "I speichern", 11)) { a[0] = 0xf0; a[1] = 0xbb; n = 2; }
    else return;
    for (int i = 0; i < MAX_CONN; i++) {
        struct conn *c = &g_conn[i]; if (!c->used || !c->match || !c->encrypted || (c->gen == 1 && !ir_gen1())) continue;
        int k = 0; while (eine && k < 6 && c->peer[k] == adr[5 - k]) k++;
        if (eine && k < 6) continue;
        if (c->gen == 1 && sel == 0x80) { tap_printf("I - ENDE unbekannte Taste\n"); return; } /* keine Stummtaste, 0x80 ist dort der Klick */
        if (c->ir) { tap_printf("I - ENDE es laeuft schon ein Auftrag\n"); return; }
        memcpy(c->ir_p, a, 5); c->ir_n = n; c->ir_t = now_ms(); c->ir_von = 1;
        c->ir = c->ir_h && n ? 3 : 1; return;
    }
    tap_printf("I - ENDE keine Siri Remote verbunden\n");
}
/* 1 = noch zu tun */
static int ir_tick(struct conn *c, long long t) {
    if (!c->ir) return 0;
    if (c->inj_wait == 6) { if (t - c->t_inj <= INJ_TIMEOUT_MS) return 1; c->lad_late = 1; ir_ende(c, "ENDE keine Antwort"); return 0; }
    if (t - c->ir_t > IR_ZEIT_MS) { ir_ende(c, "ENDE Verbindung kommt nicht zur Ruhe"); return 0; }
    if (g_wob || !c->inj_ok || c->inj_wait || c->bat_late || c->lad_late || c->mtu_late || c->stack_req || c->acl_out || c->inj_credit || t - c->t_last < INJ_IDLE_MS) return 1;
    uint8_t l = (uint8_t)c->handle, h = (uint8_t)(c->handle >> 8), hl = (uint8_t)c->ir_h, hh = (uint8_t)(c->ir_h >> 8);
    if (c->ir == 3) {
        uint8_t w[17] = { 0x02, l, h, (uint8_t)(7 + c->ir_n), 0, (uint8_t)(3 + c->ir_n), 0, 4, 0, 0x12, hl, hh }; memcpy(w + 12, c->ir_p, c->ir_n); write_all(g_dev_fd, w, 12 + c->ir_n);
        logf_("IR 0x%03x: schreibe an 0x%04x: %02x %02x (%d Byte, letztes %02x)", c->handle, c->ir_h, w[12], w[13], c->ir_n, w[11 + c->ir_n]);
    } else {
        int bis = c->ir_von + IR_STUECK - 1; uint8_t r[] = { 0x02, l, h, 11, 0, 7, 0, 4, 0, 0x08, (uint8_t)c->ir_von, 0, (uint8_t)bis, 0, 0x08, 0x29 };
        if (c->ir == 2) { r[10] = r[12] = hl; r[11] = r[13] = hh; r[14] = 0x4d; r[15] = 0x2a; }
        write_all(g_dev_fd, r, sizeof r);
    }
    c->inj_wait = 6; c->inj_credit++; c->t_inj = t; return 1;
}
/* Stack -> Controller: 1 = zurueckgehalten */
static int inj_up(const uint8_t *p, int n) {
    if (p[0] != 0x02 || n < 5) return 0;
    struct conn *c = conn_get((p[1] | (p[2] << 8)) & 0x0fff, 0);
    if (!c || !c->match) return 0;
    c->t_last = now_ms();
    int first = ((p[2] >> 4) & 3) != 1, att = first && n >= 10 && p[7] == 4 && p[8] == 0;
    if (att && p[9] == 0x12 && n >= 12 && c->gen != 1) /* 1. Gen: 0xAF fehlt dem Stack, immer selbst einschalten */
        for (int i = 0; i < g_ncccd; i++) if ((p[10] | (p[11] << 8)) == g_cccd[i]) c->stack_cccd = 1;
    if (c->inj_wait) {
        if (c->held_n + n <= (int)sizeof c->held) { memcpy(c->held + c->held_n, p, n); c->held_n += n; return 1; }
        if (c->inj_wait == 2) { c->bat_late = 1; akku_ende(c, "Puffer voll"); } else if (c->inj_wait == 3) { c->mtu_late = 1; mtu_ende(c, "Puffer voll"); } else if (c->inj_wait == 4) { c->ton_late = 1; ton_ende(c, "Puffer voll"); } else if (c->inj_wait == 5) { c->lad_late = 1; laden_ende(c, "Puffer voll"); } else if (c->inj_wait == 6) { c->lad_late = 1; ir_ende(c, "ENDE Puffer voll"); } else inj_stop(c, "Puffer voll");
    }
    if (att && p[9] == 0x02) c->stack_mtu = 1; /* Stack handelt selbst aus und kennt dann die Groesse */
    if (att && !(p[9] & 1) && p[9] != 0x52 && p[9] != 0x1e && p[9] != 0xd2) c->stack_req = 1;
    c->acl_out++;
    return 0;
}
/* Controller -> Stack (ACL): 1 = Antwort auf unseren Request, verschlucken */
static int inj_down(const uint8_t *p, int n) {
    if (n < 10 || ((p[2] >> 4) & 3) == 1 || p[7] != 4 || p[8] != 0) return 0;
    struct conn *c = conn_get((p[1] | (p[2] << 8)) & 0x0fff, 0);
    if (!c || !c->match) return 0;
    uint8_t op = p[9];
    if (op == 0x1b && n >= 12) { int ah = p[10] | (p[11] << 8); if ((c->lad_abo && ah == c->lad_h) || (c->bat_abo && ah == c->bat_h)) return 1; } /* selbst bestellt */
    int rsp = op == 0x01 || (op >= 0x03 && op <= 0x19 && (op & 1));
    if (!rsp) return 0;
    if ((c->inj_wait == 2 || (c->bat_late && !c->stack_req)) && (op == 0x09 || (op == 0x01 && n >= 14 && p[10] == 0x08))) {
        int ok = op == 0x09 && n >= 14 && p[10] == 3;
        if (ok) { c->bat_h = p[11] | (p[12] << 8); akku_wert(c, p[13]); }
        c->bat_late = 0; if (c->inj_wait == 2) akku_ende(c, ok ? NULL : "nicht lesbar");
        return 1;
    }
    int lerr = op == 0x01 && n >= 14;
    if (c->inj_wait == 6 && (op == 0x09 || op == 0x13 || (lerr && (p[10] == 0x08 || p[10] == 0x12)))) { ir_antwort(c, p, n); return 1; }
    if ((c->inj_wait == 5 || (c->lad_late && !c->stack_req)) && (op == 0x09 || op == 0x13 || (lerr && (p[10] == 0x08 || p[10] == 0x12)))) {
        int war = c->inj_wait == 5; c->lad_late = 0;
        if (!war) return 1; /* zu spaet, schon aufgegeben */
        if (c->lad == 0) {
            if (op != 0x09 || n < 14 || p[10] != 3) { laden_ende(c, "nicht lesbar"); return 1; }
            int h = p[11] | (p[12] << 8); logf_("Laden 0x%03x: 0x%02x (Handle 0x%04x)", c->handle, p[13], h);
            c->lad_h = h; c->lad_byte = p[13]; laden_wert(c, p[13]);
        } else if (op != 0x13) logf_("Laden 0x%03x: Meldungen %d nicht einschaltbar, Fehler 0x%02x", c->handle, c->lad, lerr ? p[13] : 0);
        else { if (c->lad == 1) c->lad_abo = 1; else c->bat_abo = 1; logf_("Laden 0x%03x: Meldungen %d eingeschaltet", c->handle, c->lad); }
        c->lad++; if (c->lad == 2 && !c->bat_h) c->lad = 3;
        laden_ende(c, NULL); return 1;
    }
    if ((c->inj_wait == 3 || (c->mtu_late && !c->stack_req)) && ((op == 0x03 && n >= 12) || (op == 0x01 && n >= 14 && p[10] == 0x02))) {
        int m = op == 0x03 ? p[10] | (p[11] << 8) : 23; if (m > MTU_WUNSCH) m = MTU_WUNSCH;
        c->mtu_ok = m > 23; c->mtu_late = 0; logf_("MTU 0x%03x: %d%s", c->handle, m, m < MTU_MIKROFON && c->gen != 1 ? ", zu klein fuers Mikrofon" : "");
        if (c->inj_wait == 3) mtu_ende(c, NULL);
        return 1;
    }
    if ((c->inj_wait == 4 || (c->ton_late && !c->stack_req)) && (op == 0x13 || (op == 0x01 && n >= 14 && p[10] == 0x12))) {
        if (op == 0x01) logf_("Ton 0x%03x: Fehler 0x%02x", c->handle, p[13]); else logf_("Ton 0x%03x: angefordert, bestaetigt nach %lld ms", c->handle, now_ms() - c->t_siri);
        c->ton_late = 0; if (c->inj_wait == 4) ton_ende(c, NULL);
        return 1;
    }
    if (c->inj_wait == 1 && (op == 0x13 || (op == 0x01 && n >= 14 && p[10] == 0x12 ))) {
        if (op == 0x01) logf_("CCCD 0x%04x: Fehler 0x%02x", inj_handle(c), p[13]);
        else logf_("CCCD 0x%04x eingeschaltet", inj_handle(c));
        c->inj_wait = 0;
        if (++c->inj_idx >= inj_steps(c)) { inj_stop(c, "fertig"); c->inj_ok = 1; c->t_bat = now_ms(); tap_printf("S %03x\n", c->handle); }
        else inj_release(c);
        return 1;
    }
    c->stack_req = 0; c->t_last = now_ms();
    return 0;
}
/* Number Of Completed Packets: eigene Credits herausrechnen. 1 = Event entfaellt, sonst ggf. geaendert */
static int inj_nocp(uint8_t *p, int n) {
    int num = p[3], left = 0;
    if (4 + num * 4 > n) return 0;
    int touched = 0;
    for (int i = 0; i < num; i++) {
        uint8_t *e = p + 4 + i * 4; int cnt = e[2] | (e[3] << 8);
        struct conn *c = conn_get((e[0] | (e[1] << 8)) & 0x0fff, 0);
        if (c && c->match) {
            int stk = cnt < c->acl_out ? cnt : c->acl_out; /* Stack-Pakete gingen immer vor unserem raus */
            int own = cnt - stk; if (own > c->inj_credit) own = c->inj_credit;
            c->acl_out -= stk; c->inj_credit -= own;
            if (own) { cnt -= own; e[2] = cnt & 0xff; e[3] = cnt >> 8; touched = 1; }
        }
        left += cnt;
    }
    return touched && left == 0;
}
/* Akkustand anfragen, sobald alles andere ruht. 1 = noch zu tun */
static int akku_tick(struct conn *c, long long t) {
    if (g_noakku || !c->inj_ok) return 0;
    if (c->bat == 2 && c->lad == 3 && !c->bat_late && am_kabel(c) && t - c->t_bat > AKKU_KABEL_MS) { c->bat = 0; c->t_bat = t; }
    if (c->bat == 2) return 0;
    if (c->bat == 1) { if (t - c->t_inj <= INJ_TIMEOUT_MS) return 1; c->bat_late = 1; akku_ende(c, "keine Antwort"); return 0; }
    if (g_wob) { c->t_bat = t; return 0; } /* Tiefschlaf steht bevor */
    if (t - c->t_bat < AKKU_DELAY_MS || t - c->t_last < INJ_IDLE_MS || c->stack_req || c->acl_out || c->inj_credit || c->inj_wait || c->lad_late) {
        if (t - c->t_bat <= AKKU_GIVEUP_MS) return 1;
        akku_ende(c, "Stack kommt nicht zur Ruhe"); return 0;
    }
    uint8_t r[] = { 0x02, (uint8_t)c->handle, (uint8_t)(c->handle >> 8), 11, 0, 7, 0, 4, 0, 0x08, 1, 0, 0xff, 0xff, 0x19, 0x2a };
    c->bat = 1; c->inj_wait = 2; c->inj_credit++; c->t_inj = t; write_all(g_dev_fd, r, sizeof r);
    return 1;
}
/* Ladezustand lesen und Meldungen einschalten, wenn Akkustand und MTU erledigt sind. 1 = noch zu tun */
static int laden_tick(struct conn *c, long long t) {
    if (g_noakku || g_noladen || !c->inj_ok || c->lad == 3 || c->bat != 2) return 0;
    if (c->inj_wait == 5) { if (t - c->t_inj <= INJ_TIMEOUT_MS) return 1; c->lad_late = 1; laden_ende(c, "keine Antwort"); return 0; }
    if (g_wob) { c->t_bat = t; return 0; } /* Tiefschlaf steht bevor */
    if (c->inj_wait || c->bat_late || c->mtu_late || c->ton_late || c->stack_req || c->acl_out || c->inj_credit || t - c->t_last < INJ_IDLE_MS) {
        if (t - c->t_bat <= AKKU_GIVEUP_MS) return 1;
        c->lad = 3; logf_("Laden 0x%03x: Stack kommt nicht zur Ruhe", c->handle); return 0;
    }
    uint8_t l = (uint8_t)c->handle, h = (uint8_t)(c->handle >> 8);
    if (c->lad == 0) { uint8_t r[] = { 0x02, l, h, 11, 0, 7, 0, 4, 0, 0x08, 1, 0, 0xff, 0xff, 0x1a, 0x2a }; write_all(g_dev_fd, r, sizeof r); }
    else { /* CCCD liegt bei allen drei Generationen direkt hinter dem Wert */
        uint16_t a = (c->lad == 1 ? c->lad_h : c->bat_h) + 1; uint8_t w[] = { 0x02, l, h, 9, 0, 5, 0, 4, 0, 0x12, (uint8_t)a, (uint8_t)(a >> 8), 1, 0 }; write_all(g_dev_fd, w, sizeof w);
    }
    c->inj_wait = 5; c->inj_credit++; c->t_inj = t; return 1;
}
/* MTU aushandeln, zuletzt, wenn Tastenmeldungen und Akku erledigt sind. 1 = noch zu tun */
static int mtu_tick(struct conn *c, long long t) {
    if (g_nomik || !c->inj_ok || c->mtu == 2 || (c->gen == 1 ? c->mtu == 0 && c->inj_wait : !g_noakku && c->bat != 2)) return 0; /* 1. Gen: gleich, vor dem ersten Ton */
    if (c->mtu == 1) { if (t - c->t_inj <= INJ_TIMEOUT_MS) return 1; c->mtu_late = 1; mtu_ende(c, "keine Antwort"); return 0; }
    if (c->stack_mtu) { mtu_ende(c, "Stack fragt selbst"); return 0; }
    if (g_wob) return 0; /* Tiefschlaf steht bevor */
    if (c->stack_req || c->bat_late || c->lad_late || (c->gen != 1 && (t - c->t_last < INJ_IDLE_MS || c->acl_out || c->inj_credit))) return 1;
    uint8_t r[] = { 0x02, (uint8_t)c->handle, (uint8_t)(c->handle >> 8), 7, 0, 3, 0, 4, 0, 0x02, MTU_WUNSCH, 0 };
    c->mtu = 1; c->inj_wait = 3; c->inj_credit++; c->t_inj = t; write_all(g_dev_fd, r, sizeof r);
    return 1;
}
/* 1. Gen: Ton anfordern, sobald kein anderer Request offen ist. 1 = noch zu tun */
static int ton_tick(struct conn *c, long long t) {
    if (!c->ton || !c->inj_ok || (c->inj_wait && c->inj_wait != 4)) return 0;
    if (c->ton == 2) { if (t - c->t_ton <= INJ_TIMEOUT_MS) return 1; c->ton_late = 1; ton_ende(c, "keine Antwort"); return 0; }
    if (c->stack_req || c->bat_late || c->lad_late || c->ton_late) {
        if (c->ton_log > 0 && t - c->t_siri > 300) { c->ton_log = 0; logf_("Ton 0x%03x: wartet (Stack fragt %d, Akku %d, Antwort %d)", c->handle, c->stack_req, c->bat_late || c->lad_late, c->ton_late); }
        return 1;
    }
    uint8_t w[] = { 0x02, (uint8_t)c->handle, (uint8_t)(c->handle >> 8), 9, 0, 5, 0, 4, 0, 0x12, G1_MAGIC, 0, 0x98, 0x01 };
    c->ton = 2; c->inj_wait = 4; c->inj_credit++; c->t_ton = t; write_all(g_dev_fd, w, sizeof w);
    return 1;
}
/* Fuer den Stack auf MTU 23 kuerzen: Read Response, Read Blob Response, Notification, Indication. Liefert die neue Paketlaenge */
static int mtu_kuerzen(uint8_t *p, int L) {
    if (L < 10 || ((p[2] >> 4) & 3) != 2 || p[7] != 4 || p[8] != 0 || (p[9] != 0x0b && p[9] != 0x0d && p[9] != 0x1b && p[9] != 0x1d)) return L;
    int l2 = p[5] | (p[6] << 8); struct conn *c = conn_get((p[1] | (p[2] << 8)) & 0x0fff, 0);
    if (!c || !c->match || (c->gen != 1 && (!c->mtu_ok || c->stack_mtu)) || l2 <= 23 || 9 + l2 != L) return L;
    p[3] = 27; p[4] = 0; p[5] = 23; p[6] = 0; return 32;
}
/* periodisch: naechste Injektion / Timeout. Rueckgabe: poll-Timeout in ms, -1 = nichts zu tun */
static int inj_tick(void) {
    int to = -1; long long t = now_ms();
    if (g_arm) { if (t - g_arm_t > ARM_TIMEOUT_MS) { if (g_arm < LISTE) g_arm_spaet = g_arm & 1 ? 1 : 6; arm_end("keine Antwort", APCF_FEHLER); } else to = 50; }
    for (int i = 0; i < MAX_CONN; i++) {
        struct conn *c = &g_conn[i];
        if (!c->used || !c->match || !c->encrypted) continue;
        if (c->inj_done) { if ((c->gen == 1 && mtu_tick(c, t)) || ton_tick(c, t) || akku_tick(c, t) || mtu_tick(c, t) || laden_tick(c, t) || ir_tick(c, t)) to = 50; continue; }
        if (!inj_steps(c)) continue;
        to = 50;
        if (c->inj_wait) { if (t - c->t_inj > INJ_TIMEOUT_MS) inj_stop(c, "keine Antwort"); continue; }
        if (c->stack_cccd) { inj_stop(c, "nicht noetig, TV schaltet selbst ein"); c->inj_ok = 1; c->t_bat = t; tap_printf("S %03x\n", c->handle); continue; }
        if (t - c->t_enc < INJ_DELAY_MS || t - c->t_last < INJ_IDLE_MS || c->stack_req || c->acl_out || c->inj_credit) {
            if (t - c->t_enc > 20000) inj_stop(c, "Stack kommt nicht zur Ruhe");
            continue;
        }
        uint16_t a = inj_handle(c); int magic = c->gen == 1 && a == G1_MAGIC; /* ein Byte 0xAF statt 01 00 */
        uint8_t w[] = { 0x02, (uint8_t)c->handle, (uint8_t)(c->handle >> 8), 9, 0, 5, 0, 4, 0, 0x12, (uint8_t)a, (uint8_t)(a >> 8), 1, 0 };
        if (magic) { w[3] = 8; w[5] = 4; w[12] = 0xaf; }
        c->inj_wait = 1; c->inj_credit++; c->t_inj = t;
        write_all(g_dev_fd, w, sizeof w - magic);
    }
    return to;
}

/* ------------------------------------------------------------------ Controller -> Stack */
/* liefert 1, wenn das Paket (noch) nicht an den Stack soll */
static int filter_evt(const uint8_t *p, int n) {
    if (n < 3 || p[0] != 0x04) return 0;
    uint8_t ev = p[1]; const uint8_t *q = p + 3; int ql = p[2];
    if (ev == 0x0e && ql >= 3) { /* Command Complete */
        uint16_t op = q[1] | (q[2] << 8);
        if (op == 0x0c03 && !g_norpa && g_rpa_state != 1) {
            /* Reset fertig: vor Weitergabe 0x202D setzen, Reset-CC bis zur Antwort zurueckhalten */
            if (n <= (int)sizeof g_held) {
                memcpy(g_held, p, n); g_held_len = n;
                uint8_t cmd[] = { 0x01, 0x2d, 0x20, 0x01, 0x01 };
                g_rpa_state = 1;
                write_all(g_dev_fd, cmd, sizeof cmd);
                logf_("HCI_Reset erledigt -> sende LE Set Address Resolution Enable(1)");
                memset(g_conn, 0, sizeof g_conn);
                return 1;
            }
        }
        if (op == 0xfd57) {
            int st = ql >= 4 ? q[3] : 0xff;
            /* Verspaetete eigene Antwort: nur schlucken, wenn der Unterbefehl eindeutig nicht zur naechsten erwarteten passt, sonst fehlte dem Stack eine */
            if (g_arm_spaet && ql >= 5 && q[4] == g_arm_spaet && !(g_fd57_out && g_fdq[0].sub == q[4]) && !g_arm) { logf_("Weckfilter: Antwort kam zu spaet, Status 0x%02x", st); g_arm_spaet = 0; return 1; }
            if (g_fd57_out > 0) { int art = g_fdq[0].art; memmove(g_fdq, g_fdq + 1, sizeof g_fdq - sizeof g_fdq[0]); memset(&g_fdq[31], 0, sizeof g_fdq[0]); g_fd57_out--; apcf_antwort(art, st); }
            else if (g_arm && g_arm < LISTE) {
                if (st) { logf_("Weckfilter Schritt %d: Status 0x%02x", g_arm, st); arm_end("Fehler", APCF_FEHLER); }
                else if (g_arm < arm_steps()) arm_send(g_arm + 1);
                else arm_end(arm_steps() > 2 ? "Index 5 und weitere gesetzt" : "Index 5 gesetzt", APCF_GESETZT);
                return 1;
            }
        }
        if ((op == 0x2011 || op == 0x2012) && ql >= 4) {
            if (g_ln) { /* Antwort an den Stack oder Daemon */
                int i = g_lq[0].peer - 1; memmove(g_lq, g_lq + 1, --g_ln * sizeof g_lq[0]);
                if (i >= 0) { g_soll[i] = q[3] == 0x0c ? op : 0; if (!q[3]) g_drin[i] = op == 0x2011; }
            } else if (g_arm >= LISTE) {
                logf_("Filterliste: Remote %d %s, Status 0x%02x", g_arm - LISTE + 1, op == 0x2011 ? "nachgetragen" : "entfernt", q[3]);
                if (!q[3]) g_drin[g_arm - LISTE] = op == 0x2011;
                g_soll[g_arm - LISTE] = 0; if (!liste_send()) arm_end(NULL, 0);
                return 1;
            }
        }
        if (op == 0x200b && g_wob == 2 && ql >= 4) { logf_("Suspend-Scan: Status 0x%02x", q[3]); g_wob = 1; }
        if (op == 0x202d && g_rpa_state == 1) {
            logf_("0x202D Status 0x%02x", q[3]);
            g_rpa_state = 2;
            if (g_held_len) { inject_to_app(g_held, g_held_len); g_held_len = 0; }
            return 1; /* eigene Antwort nicht an den Stack */
        }
    } else if (ev == 0x3e && ql >= 1) { /* LE Meta */
        uint8_t sub = q[0];
        if ((sub == 0x01 || sub == 0x0a || sub == 0x29) && ql >= 12 && q[1] == 0) {
            uint16_t h = (q[2] | (q[3] << 8)) & 0x0fff;
            struct conn *c = conn_get(h, 1);
            if (c) {
                memset(c, 0, sizeof *c); c->used = 1; c->handle = h; memcpy(c->peer, q + 6, 6); c->match = peer_match(c->peer); c->gen = c->match ? g_gen[c->match - 1] : 0;
                logf_("Verbindung 0x%03x Peer %02x:%02x:%02x:%02x:%02x:%02x Typ %d match=%d", h,
                      c->peer[5], c->peer[4], c->peer[3], c->peer[2], c->peer[1], c->peer[0], q[5], c->match);
                int iv = sub == 0x01 ? q[12] | (ql > 13 ? q[13] << 8 : 0) : ql > 25 ? q[24] | (q[25] << 8) : 0;
                if (c->match) logf_("Verbindung 0x%03x Abstand %d.%02d ms", h, iv * 125 / 100, iv * 125 % 100);
                if (c->match) tap_printf("C %03x %02x:%02x:%02x:%02x:%02x:%02x%s\n", h, c->peer[5], c->peer[4], c->peer[3], c->peer[2], c->peer[1], c->peer[0], c->gen == 1 ? " 1" : "");
            }
        }
        if (sub == 0x03 && ql >= 10 && q[1] == 0) { /* Connection Update: ab 20 ms Abstand kaeme das Mikrofon nicht nach */
            struct conn *c = conn_get((q[2] | (q[3] << 8)) & 0x0fff, 0); int v = q[4] | (q[5] << 8);
            if (c && c->match) logf_("Verbindung 0x%03x Abstand %d.%02d ms", c->handle, v * 125 / 100, v * 125 % 100);
        }
    } else if (ev == 0x08 && ql >= 4) { /* Encryption Change */
        uint16_t h = (q[1] | (q[2] << 8)) & 0x0fff;
        struct conn *c = conn_get(h, 0);
        if (c) { c->encrypted = (q[0] == 0 && q[3]); c->t_enc = c->t_last = now_ms(); if (c->match) { logf_("Verbindung 0x%03x verschluesselt=%d (Status 0x%02x)", h, c->encrypted, q[0]); tap_printf("E %03x %d\n", h, c->encrypted); } }
    } else if (ev == 0x05 && ql >= 4) { /* Disconnection Complete */
        uint16_t h = (q[1] | (q[2] << 8)) & 0x0fff;
        struct conn *c = conn_get(h, 0);
        if (c) { if (c->match) { g_trenn_t = now_ms(); logf_("Verbindung 0x%03x getrennt, Grund 0x%02x, %lu Notifications", h, q[3], g_tap_count); tap_printf("D %03x %02x\n", h, q[3]); } c->used = 0; }
    }
    return 0;
}

/* ------------------------------------------------------------------ Relay */
struct dirbuf { uint8_t b[BUFSZ * 2]; int n; int raw; };

/* Der C5 liefert manche Mikrofonpakete in zwei Teilen (22.12.2026). Nur diese zusammensetzen, alles andere bleibt unberuehrt.
 * 0 = kein Teil davon, 1 = behalten, sonst Laenge des ganzen Pakets in *aus */
static int mik_sammeln(const uint8_t *p, int n, uint8_t **aus) {
    if (n < 5) return 0;
    struct conn *c = conn_get((p[1] | (p[2] << 8)) & 0x0fff, 0); int pb = (p[2] >> 4) & 3;
    if (c && c->gen == 1 && c->siri && c->ton_log > 0) { c->ton_log--; /* nur Kopfdaten, nie Ton */
        if (pb != 1 && n >= 12) logf_("Ton 0x%03x: Paket %d Byte, Art %d, L2CAP %d, Kanal %d, ATT %02x an %02x", c->handle, n - 5, pb, p[5] | (p[6] << 8), p[7] | (p[8] << 8), p[9], p[10] | (p[11] << 8));
        else logf_("Ton 0x%03x: Paket %d Byte, Art %d", c->handle, n - 5, pb); }
    if (!c || !c->match) return 0;
    if (pb != 1) {
        c->teil_n = 0; /* Rest kam nie: Paket ist verloren, wie bei einem Funkloch */
        if (pb != 2 || n < 12 || p[7] != 4 || p[8] || p[9] != 0x1b || (p[10] | (p[11] << 8)) != (c->gen == 1 ? G1_INPUT : TAP_AUDIO_HANDLE)) return 0;
        int soll = 9 + (p[5] | (p[6] << 8)); if (soll <= n || soll > (int)sizeof c->teil) return 0;
        memcpy(c->teil, p, n); c->teil_n = n; return 1;
    }
    if (!c->teil_n) return 0;
    int soll = 9 + (c->teil[5] | (c->teil[6] << 8));
    if (c->teil_n + n - 5 > soll) { c->teil_n = 0; return 1; }
    memcpy(c->teil + c->teil_n, p + 5, n - 5); c->teil_n += n - 5;
    if (c->teil_n < soll) return 1;
    c->teil[3] = (soll - 5) & 0xff; c->teil[4] = (soll - 5) >> 8; c->teil_n = 0; *aus = c->teil;
    return soll;
}
/* Nur waehrend des Koppelns auf webOS 4 (HCIFILTER_NORPA=2, setzt pair_flow.sh): Der Stack von webOS 4 meldet in der Suche nur Geraete, deren Werbung die Kennung "sichtbar"
 * (Flags, 0x01) traegt. Der Siri Remote fehlt sie, darum wird sie hier vorangestellt. 1 = ersetzt, Original nicht weitergeben */
static int koppel_werbung(const uint8_t *p, int n) {
    if (g_norpa != 2 || p[0] != 0x04 || n < 20 || p[1] != 0x3e || p[3] != 0x02 || p[4] != 1 || p[5] > 2) return 0;
    int L = p[13], siri = 0; const uint8_t *a = p + 14; if (15 + L > n || L > 28) return 0;
    for (int i = 0; i + 1 < L && a[i] && i + a[i] < L; i += a[i] + 1) {
        if (a[i + 1] == 0x01) return 0;
        if (a[i + 1] == 0xff && a[i] >= 8 && a[i + 2] == 0x4c && !a[i + 3] && ((a[i + 4] == 7 && a[i + 5] == 0x0d && a[i + 6] == 2) || (a[i + 4] == 0x8a && a[i + 5] == 7))) siri = 1;
    }
    if (!siri) return 0;
    uint8_t b[64]; memcpy(b, p, 14); b[2] += 3; b[13] += 3; b[14] = 2; b[15] = 1; b[16] = 6; memcpy(b + 17, a, L + 1);
    inject_to_app(b, 18 + L); return 1;
}
static void pump(struct dirbuf *d, int to_ctrl) {
    int off = 0;
    if (g_paket && h4_len(d->b, d->n, to_ctrl) != d->n) { /* kein vollstaendiges einzelnes Paket: unveraendert weiter, Grenzen wahren */
        static int gemeldet; if (gemeldet++ < 5) logf_("unerwartetes Paket (Typ 0x%02x, %d Byte) durchgereicht", d->b[0], d->n);
        write_all(to_ctrl ? g_dev_fd : g_app_fd, d->b, d->n); d->n = 0; return;
    }
    while (!d->raw) {
        int L = h4_len(d->b + off, d->n - off, to_ctrl);
        if (L < 0) { d->raw = 1; logf_("unbekannter H4-Typ 0x%02x (%s) -> Durchreichen", d->b[off], to_ctrl ? "zum Controller" : "zum Stack"); break; }
        if (L == 0 || L > d->n - off) break;
        uint8_t *p = d->b + off; int G = L; /* G: Laenge des Pakets, nach dem Zusammensetzen groesser als L */
        if (!to_ctrl && p[0] == 0x02 && (G = mik_sammeln(p, L, &p)) < 2) { if (G) { off += L; continue; } G = L; }
        if (!to_ctrl && koppel_werbung(p, G)) { off += L; continue; }
        int drop = to_ctrl ? filter_cmd(p, L) : filter_evt(p, L), S = G; /* S: Laenge beim Weitergeben */
        if (to_ctrl) drop |= inj_up(p, L);
        else if (p[0] == 0x02) { tap_acl(p, G); drop |= inj_down(p, G); if (!drop) S = mtu_kuerzen(p, G); }
        else if (p[0] == 0x04 && p[1] == 0x13 && L >= 4) drop |= inj_nocp(d->b + off, L);
        if (!drop) write_all(to_ctrl ? g_dev_fd : g_app_fd, p, S);
        off += L;
    }
    if (d->raw && d->n - off > 0) { write_all(to_ctrl ? g_dev_fd : g_app_fd, d->b + off, d->n - off); off = d->n; }
    if (off) { memmove(d->b, d->b + off, d->n - off); d->n -= off; }
    if (d->n >= (int)sizeof d->b - 16) { /* Ueberlauf-Schutz */
        write_all(to_ctrl ? g_dev_fd : g_app_fd, d->b, d->n); d->n = 0; d->raw = 1;
        logf_("Pufferueberlauf -> Durchreichen");
    }
}

static int g_stack_fd = -1; /* fd, den der Stack hat */

static void *relay(void *arg) {
    int app_peer = (int)(intptr_t)arg; /* unser Ende des socketpair */
    static struct dirbuf up, down;     /* up: Stack->Controller, down: Controller->Stack */
    memset(&up, 0, sizeof up); memset(&down, 0, sizeof down);
    struct pollfd p[3 + TAP_MAX];
    /* Schliesst der Stack genau waehrend eines Schreibens, beendete SIGPIPE sonst den ganzen Bluetooth-Dienst; so gibt write nur EPIPE */
    sigset_t sp; sigemptyset(&sp); sigaddset(&sp, SIGPIPE); pthread_sigmask(SIG_BLOCK, &sp, NULL);
    logf_("Relay gestartet (dev fd %d)", g_dev_fd);
    tap_open();
    for (;;) {
        int np = 3;
        p[0] = (struct pollfd){ app_peer, POLLIN, 0 }; p[1] = (struct pollfd){ g_dev_fd, POLLIN, 0 };
        p[2] = (struct pollfd){ g_tap_listen, POLLIN, 0 };
        for (int i = 0; i < TAP_MAX; i++) if (g_tap_cli[i] >= 0) p[np++] = (struct pollfd){ g_tap_cli[i], POLLIN, 0 };
        int r = poll(p, np, inj_tick());
        if (r < 0) { if (errno == EINTR) continue; logf_("poll: %s", strerror(errno)); break; }
        if (g_tap_listen >= 0 && (p[2].revents & POLLIN)) tap_accept();
        for (int j = 3; j < np; j++) if (p[j].revents & (POLLIN | POLLHUP | POLLERR)) { /* Eingaben: nur Auftraege fuers Infrarot, EOF -> schliessen */
            char junk[64]; ssize_t k = recv(p[j].fd, junk, sizeof junk - 1, MSG_DONTWAIT);
            if (k > 0) { junk[k] = 0; ir_start(junk); }
            if (k == 0 || (k < 0 && errno != EAGAIN && errno != EINTR)) {
                for (int i = 0; i < TAP_MAX; i++) if (g_tap_cli[i] == p[j].fd) { real_close(g_tap_cli[i]); g_tap_cli[i] = -1; logf_("Tap-Client getrennt"); }
            }
        }
        if (p[0].revents & (POLLIN | POLLHUP | POLLERR)) {
            ssize_t k = read(app_peer, up.b + up.n, sizeof up.b - up.n);
            if (k <= 0) { if (k < 0 && (errno == EINTR || errno == EAGAIN)) goto dev; logf_("Stack hat Geraet geschlossen"); break; }
            up.n += (int)k; pump(&up, 1);
        }
    dev:
        if (p[1].revents & (POLLIN | POLLHUP | POLLERR)) {
            ssize_t k = read(g_dev_fd, down.b + down.n, sizeof down.b - down.n);
            if (k < 0 && (errno == EINTR || errno == EAGAIN)) continue;
            if (k <= 0) {
                logf_("Geraet: %s", k ? strerror(errno) : "EOF");
                /* C5: Die Vendor-Lib erwartet einen Fehler. Bei EOF (0) drehte ihre Leseschleife leer. Ungelesenes beim Schliessen ergibt ECONNRESET */
                if (g_paket && k < 0 && g_stack_fd >= 0) send(g_stack_fd, "", 1, MSG_DONTWAIT | MSG_NOSIGNAL);
                break;
            }
            down.n += (int)k; pump(&down, 0);
        }
    }
    real_close(g_dev_fd); real_close(app_peer);
    pthread_mutex_lock(&g_lock); g_dev_fd = -1; g_app_fd = -1; pthread_mutex_unlock(&g_lock);
    logf_("Relay beendet");
    return NULL;
}

/* Zustand fuer ein neu geoeffnetes Geraet */
static void neu_start(void) { g_rpa_state = 0; g_held_len = 0; g_wob = 0; g_opens++; g_apcf = APCF_UNBEKANNT; g_apcf_teil = g_apcf_vers = g_arm_spaet = 0; g_fd57_out = 0; g_arm = 0; g_armn = 0; g_ln = 0; memset(g_soll, 0, sizeof g_soll); memset(g_drin, 0, sizeof g_drin); memset(g_conn, 0, sizeof g_conn); }
static int relay_start(int fd) {
    pthread_t t; pthread_attr_t a; pthread_attr_init(&a); pthread_attr_setdetachstate(&a, PTHREAD_CREATE_DETACHED);
    return pthread_create(&t, &a, relay, (void *)(intptr_t)fd);
}

/* C5: fd ist ein HCI-Socket, der gerade erfolgreich an HCI_CHANNEL_USER gebunden wurde. Echten Socket umhaengen, an dieselbe
 * Nummer kommt unser Ende. Geht etwas schief, bleibt fd der echte Socket (ohne Filter). */
#ifdef __APPLE__
#define PAKET_TYP SOCK_DGRAM /* macOS kennt SEQPACKET hier nicht, nur fuer Tests */
#else
#define PAKET_TYP (SOCK_SEQPACKET | SOCK_CLOEXEC)
#endif
static void hci_uebernehmen(int fd) {
    static int cfg; if (!cfg) { cfg = 1; load_config(); }
    int sv[2], dev = real_fcntl(fd, F_DUPFD_CLOEXEC, 3), fl = real_fcntl(fd, F_GETFL);
    if (dev < 0) { logf_("HCI-Socket: %s -> ohne Filter", strerror(errno)); return; }
    if (socketpair(AF_UNIX, PAKET_TYP, 0, sv) < 0) { logf_("socketpair: %s -> ohne Filter", strerror(errno)); real_close(dev); return; }
    if (fl >= 0 && (fl & O_NONBLOCK)) real_fcntl(sv[0], F_SETFL, real_fcntl(sv[0], F_GETFL) | O_NONBLOCK);
    if (dup2(sv[0], fd) < 0) { logf_("dup2: %s -> ohne Filter", strerror(errno)); real_close(sv[0]); real_close(sv[1]); real_close(dev); return; }
    real_close(sv[0]);
    pthread_mutex_lock(&g_lock); g_dev_fd = dev; g_stack_fd = fd; g_app_fd = sv[1]; pthread_mutex_unlock(&g_lock);
    g_paket = 1; neu_start();
    if (relay_start(sv[1]) != 0) {
        logf_("pthread_create fehlgeschlagen -> ohne Filter"); dup2(dev, fd);
        pthread_mutex_lock(&g_lock); g_dev_fd = g_stack_fd = g_app_fd = -1; pthread_mutex_unlock(&g_lock); real_close(dev); real_close(sv[1]); return;
    }
    logf_("bind(HCI-Socket) -> Proxy fd %d (Geraet fd %d)", fd, dev);
}

/* Den HCI-Socket kann nur einer halten: close() kehrt erst zurueck, wenn der Relay ihn freigegeben hat, sonst scheitert ein neues bind (EBUSY) */
static void warte_frei(void) {
    for (int i = 0; i < 100; i++) { pthread_mutex_lock(&g_lock); int weg = g_dev_fd < 0; pthread_mutex_unlock(&g_lock); if (weg) return; usleep(10000); }
    logf_("Relay gibt den HCI-Socket nicht frei");
}

#ifndef HCIFILTER_TEST
/* ------------------------------------------------------------------ Interposer */
int open(const char *path, int flags, ...) {
    init_syms();
    mode_t mode = 0;
    if (flags & O_CREAT) { va_list ap; va_start(ap, flags); mode = va_arg(ap, int); va_end(ap); }
    if (!path || strcmp(path, DEV_PATH) || getenv("HCIFILTER_OFF")) return real_open(path, flags, mode);

    static int cfg; if (!cfg) { cfg = 1; load_config(); }
    int dev = real_open(path, (flags & ~O_NONBLOCK) | O_CLOEXEC, mode);
    if (dev < 0) return dev;
    int sv[2];
    if (socketpair(AF_UNIX, SOCK_STREAM | SOCK_CLOEXEC, 0, sv) < 0) { logf_("socketpair: %s -> ohne Filter", strerror(errno)); return dev; }
    if (flags & O_NONBLOCK) real_fcntl(sv[0], F_SETFL, real_fcntl(sv[0], F_GETFL) | O_NONBLOCK);
    pthread_mutex_lock(&g_lock);
    g_dev_fd = dev; g_stack_fd = sv[0]; g_app_fd = sv[1]; /* g_app_fd: unser Ende, Schreibziel zum Stack */
    pthread_mutex_unlock(&g_lock);
    g_paket = 0; neu_start();
    if (relay_start(sv[1]) != 0) {
        logf_("pthread_create fehlgeschlagen -> ohne Filter");
        real_close(sv[0]); real_close(sv[1]); g_stack_fd = -1; return dev;
    }
    logf_("open(%s) -> Proxy fd %d (Geraet fd %d)", path, sv[0], dev);
    return sv[0];
}

int open64(const char *path, int flags, ...) {
    mode_t mode = 0;
    if (flags & O_CREAT) { va_list ap; va_start(ap, flags); mode = va_arg(ap, int); va_end(ap); }
    return open(path, flags, mode);
}

int close(int fd) {
    init_syms();
    int warte = 0;
    if (fd >= 0 && fd == g_stack_fd) { logf_("close(Proxy fd %d), Weckfilter %s", fd, g_apcf_text[g_apcf]); g_stack_fd = -1; warte = g_paket || g_warte; } /* wie ohne Filter: erst zurueck, wenn das Geraet wirklich zu ist */
    int r = real_close(fd);
    if (warte) warte_frei();
    return r;
}

#ifndef __APPLE__
/* struct sockaddr_hci: Familie 31 (AF_BLUETOOTH), Geraetenummer, Kanal (1 = HCI_CHANNEL_USER) */
int bind(int fd, const struct sockaddr *sa, socklen_t len) {
    init_syms();
    int r = real_bind(fd, sa, len);
    if (r == 0 && sa && len >= 6 && sa->sa_family == 31 && !getenv("HCIFILTER_OFF") && g_stack_fd < 0) {
        int typ = 0, proto = -1; socklen_t l = sizeof typ; uint16_t kanal; memcpy(&kanal, (const uint8_t *)sa + 4, 2);
        getsockopt(fd, SOL_SOCKET, SO_TYPE, &typ, &l); l = sizeof proto; getsockopt(fd, SOL_SOCKET, SO_PROTOCOL, &proto, &l);
        if (kanal == 1 && typ == SOCK_RAW && proto == 1) { int e = errno; hci_uebernehmen(fd); errno = e; }
    }
    return r;
}
#endif

/* ioctls auf dem Proxy an das echte Geraet weiterreichen */
int ioctl(int fd, unsigned long req, ...) {
    init_syms();
    va_list ap; va_start(ap, req); void *arg = va_arg(ap, void *); va_end(ap);
    if (fd >= 0 && fd == g_stack_fd && g_dev_fd >= 0) {
        int r = real_ioctl(g_dev_fd, req, arg);
        logf_("ioctl(0x%lx) auf Proxy -> Geraet: %d", req, r);
        return r;
    }
    return real_ioctl(fd, req, arg);
}
/* fcntl auf dem Proxy: Signal-Zustellung (F_SETOWN/F_SETSIG/O_ASYNC) gehoert zum echten Geraet.
 * Die MTK-Vendor-Lib setzt O_ASYNC + SIGIO-Handler ("kill self to trigger reset"); auf dem
 * socketpair wuerde jedes Paket SIGIO ausloesen. */
static int fcntl_impl(int fd, int cmd, long arg) {
    init_syms();
    if (fd >= 0 && fd == g_stack_fd && g_dev_fd >= 0) {
        int r;
        switch (cmd) {
        case F_SETOWN: case F_GETOWN: case F_SETSIG: case F_GETSIG: case F_SETOWN_EX: case F_GETOWN_EX:
            r = real_fcntl(g_dev_fd, cmd, arg);
            logf_("fcntl(Proxy, cmd %d, %ld) -> Geraet: %d", cmd, arg, r);
            return r;
        case F_SETFL: {
            int d = real_fcntl(g_dev_fd, F_GETFL);
            if (d >= 0) real_fcntl(g_dev_fd, F_SETFL, (d & ~O_ASYNC) | ((int)arg & O_ASYNC));
            r = real_fcntl(fd, F_SETFL, (int)arg & ~O_ASYNC);
            logf_("fcntl(Proxy, F_SETFL, 0x%lx): O_ASYNC -> Geraet, Rest -> Proxy: %d", arg, r);
            return r;
        }
        case F_GETFL: {
            r = real_fcntl(fd, F_GETFL);
            int d = real_fcntl(g_dev_fd, F_GETFL);
            if (r >= 0 && d >= 0) r |= d & O_ASYNC;
            return r;
        }
        }
    }
    return real_fcntl(fd, cmd, arg);
}
int fcntl(int fd, int cmd, ...) { va_list ap; va_start(ap, cmd); long a = va_arg(ap, long); va_end(ap); return fcntl_impl(fd, cmd, a); }
int fcntl64(int fd, int cmd, ...) { va_list ap; va_start(ap, cmd); long a = va_arg(ap, long); va_end(ap); return fcntl_impl(fd, cmd, a); }
#endif /* HCIFILTER_TEST */
