/* Simulation: Controller+Remote gegen Filterlogik. Prueft Injektion, Zurueckhalten, Credits. */
#define HCIFILTER_TEST
#include "hcifilter.c"
#include <assert.h>
static int a[2], v[2]; static struct dirbuf up, dn;
static int rd(int fd, uint8_t *b) { fcntl(fd, F_SETFL, O_NONBLOCK); int k = read(fd, b, 4096); return k < 0 ? 0 : k; }
static void feed(struct dirbuf *d, const uint8_t *p, int n, int dir) { memcpy(d->b + d->n, p, n); d->n += n; pump(d, dir); }
#define UP(...) do { uint8_t x[] = { __VA_ARGS__ }; feed(&up, x, sizeof x, 1); } while (0)
#define DN(...) do { uint8_t x[] = { __VA_ARGS__ }; feed(&dn, x, sizeof x, 0); } while (0)
static void conn(void) {
    uint8_t b[4096];
    DN(4,0x3e,31, 0x0a,0,0,2,0,2,0x56,0x34,0x12,0,0,2, 0,0,0,0,0,0,0,0,0,0,0,0,8,0,0,0,0x2c,1,0);
    DN(4,8,4,0,0,2,1); rd(a[0], b); assert(g_conn[0].match && g_conn[0].encrypted);
}
static void quiet(void) { g_conn[0].t_enc = g_conn[0].t_last = now_ms() - 5000; }
/* Akkustand: Anfrage pruefen, optional beantworten */
static void bquiet(void) { quiet(); g_conn[0].t_bat = now_ms() - 3000; }
static void akku(int pct) {
    uint8_t b[4096]; int n; struct conn *c = &g_conn[0];
    assert(inj_tick() == 50 && rd(v[0], b) == 0); bquiet();
    c->stack_req = 1; inj_tick(); assert(rd(v[0], b) == 0); c->stack_req = 0; /* nie neben einer Anfrage des Stacks */
    g_wob = 1; assert(inj_tick() == -1 && rd(v[0], b) == 0); g_wob = 0; bquiet(); /* nie kurz vor dem Tiefschlaf */
    inj_tick(); n = rd(v[0], b); assert(n == 16 && b[3] == 11 && b[5] == 7 && b[9] == 8 && b[14] == 0x19 && b[15] == 0x2a);
    UP(2,0,2,7,0,3,0,4,0,0x0a,7,0); assert(rd(v[0], b) == 0); /* Stack-Anfrage wird gehalten */
    DN(4,0x13,5,1,0,2,1,0); assert(rd(a[0], b) == 0);
    if (pct < 0) DN(2,0,0x22,9,0,5,0,4,0,1,8,1,0,0x0a); else DN(2,0,0x22,9,0,5,0,4,0,9,3,0x28,0,(uint8_t)pct);
    assert(rd(a[0], b) == 0 && rd(v[0], b) == 12 && c->bat == 2 && inj_tick() == -1);
    DN(4,0x13,5,1,0,2,1,0); DN(2,0,0x22,6,0,2,0,4,0,0x0b,1); assert(rd(a[0], b) == 19); /* Antworten des Stacks unberuehrt */
}
int main(void) {
    uint8_t b[4096]; int n; g_log = stdout; g_nomik = 1; g_noladen = 1; parse_mac("02:00:00:12:34:56", g_peers[0]); g_npeers = 1;
    pipe(a); pipe(v); g_app_fd = a[1]; g_dev_fd = v[1];
    /* A: Stack ruht -> alle 6 CCCDs, Stack sieht nichts davon */
    conn(); assert(inj_tick() == 50 && rd(v[0], b) == 0); quiet();
    for (int i = 0; i < 6; i++) {
        quiet(); inj_tick(); n = rd(v[0], b); assert(n == 14 && b[9] == 0x12 && b[10] == g_cccd[i] && b[12] == 1);
        inj_tick(); assert(rd(v[0], b) == 0);
        if (i == 2) { UP(2,0,2,7,0,3,0,4,0,0x0a,7,0); assert(rd(v[0], b) == 0); }   /* Stack-Read wird gehalten */
        DN(4,0x13,5,1,0,2,1,0); assert(rd(a[0], b) == 0);
        DN(2,0,0x22,5,0,1,0,4,0,0x13); assert(rd(a[0], b) == 0);
        if (i == 2) {
            n = rd(v[0], b); assert(n == 12 && b[9] == 0x0a); quiet(); inj_tick(); assert(rd(v[0], b) == 0); /* wartet auf Stack */
            DN(4,0x13,5,1,0,2,1,0); assert(rd(a[0], b) == 8);
            DN(2,0,0x22,6,0,2,0,4,0,0x0b,1); assert(rd(a[0], b) == 11);
        }
    }
    assert(g_conn[0].inj_done); akku(-1); assert(!g_conn[0].bat_h);
    /* B: Stack schreibt selbst -> keine Injektion */
    DN(4,5,4,0,0,2,0x13); rd(a[0], b); conn();
    UP(2,0,2,9,0,5,0,4,0,0x12,0x3b,0,1,0); assert(rd(v[0], b) == 14); quiet(); inj_tick(); assert(rd(v[0], b) == 0 && g_conn[0].inj_done);
    /* Akku ohne Antwort: Timeout gibt Gehaltenes frei, die spaete Antwort sieht der Stack nicht */
    DN(4,0x13,5,1,0,2,1,0); DN(2,0,0x22,5,0,1,0,4,0,0x13); rd(a[0], b); bquiet(); inj_tick(); assert(rd(v[0], b) == 16);
    UP(2,0,2,7,0,3,0,4,0,0x52,7,0); g_conn[0].t_inj -= 4000; assert(inj_tick() == -1 && rd(v[0], b) == 12 && g_conn[0].bat_late);
    DN(2,0,0x22,9,0,5,0,4,0,9,3,0x28,0,55); assert(rd(a[0], b) == 0 && !g_conn[0].bat_late && g_conn[0].bat_pct == 55);
    /* C: keine Antwort -> Timeout gibt gehaltene Pakete frei */
    DN(4,5,4,0,0,2,0x13); rd(a[0], b); conn(); quiet(); inj_tick(); assert(rd(v[0], b) == 14);
    UP(2,0,2,7,0,3,0,4,0,0x0a,7,0); g_conn[0].t_inj -= 4000; inj_tick(); assert(rd(v[0], b) == 12 && g_conn[0].inj_done);
    /* zusammengefasster Credit: 2 = 1 eigener + 1 Stack */
    DN(4,0x13,5,1,0,2,2,0); n = rd(a[0], b); assert(n == 8 && b[6] == 1);
    /* 1. Gen: erst CCCD 0x24, dann 0xAF an 0x1d; nie die CCCDs der 2. Gen, auch wenn der Stack selbst schreibt */
    DN(4,5,4,0,0,2,0x13); rd(a[0], b); g_gen[0] = 1; int s[2]; socketpair(AF_UNIX, SOCK_STREAM, 0, s); conn(); g_tap_cli[0] = s[1];
    UP(2,0,2,9,0,5,0,4,0,0x12,0x24,0,1,0); assert(rd(v[0], b) == 14); DN(4,0x13,5,1,0,2,1,0); DN(2,0,0x22,5,0,1,0,4,0,0x13); rd(a[0], b);
    quiet(); inj_tick(); n = rd(v[0], b); assert(n == 14 && b[10] == 0x24 && b[12] == 1);
    DN(4,0x13,5,1,0,2,1,0); DN(2,0,0x22,5,0,1,0,4,0,0x13); assert(rd(a[0], b) == 0);
    quiet(); inj_tick(); n = rd(v[0], b); assert(n == 13 && b[3] == 8 && b[5] == 4 && b[9] == 0x12 && b[10] == 0x1d && b[12] == 0xaf);
    DN(4,0x13,5,1,0,2,1,0); DN(2,0,0x22,5,0,1,0,4,0,0x13); assert(rd(a[0], b) == 0 && g_conn[0].inj_done);
    n = rd(s[0], b); assert(n == 6 && !memcmp(b, "S 200\n", 6));
    akku(82); n = rd(s[0], b); assert(n == 9 && !memcmp(b, "B 200 82\n", 9));
    /* gemeldeter Stand; nach 6 h neu lesen, aber erst wenn die Remote sendet */
    DN(2,0,0x22,8,0,4,0,4,0,0x1b,0x28,0,81); n = rd(s[0], b); assert(n == 9 && !memcmp(b, "B 200 81\n", 9)); assert(rd(a[0], b) == 13);
    g_conn[0].t_bat -= AKKU_ALLE_MS + 1000; assert(inj_tick() == -1);
    DN(2,0,0x22,9,0,5,0,4,0,0x1b,0x23,0,0,0); rd(s[0], b); rd(a[0], b); akku(80); rd(s[0], b);
    /* Tasten gehen raus, Mikrofon (101 Byte) und andere Handles nicht; der Stack bekommt alles */
    DN(2,0,0x22,9,0,5,0,4,0,0x1b,0x23,0,0,2); n = rd(s[0], b); b[n] = 0; assert(!strcmp((char *)b, "N 200 0023 0002\n")); assert(rd(a[0], b) == 14);
    uint8_t mik[9 + 104] = { 2,0,0x22,108,0,104,0,4,0,0x1b,0x23,0 }; feed(&dn, mik, sizeof mik, 0); assert(rd(s[0], b) == 0 && rd(a[0], b) == 32);
    DN(2,0,0x22,8,0,4,0,4,0,0x1b,0x2b,0,50); assert(rd(s[0], b) == 0); rd(a[0], b);
    setenv("HCIFILTER_PEERS", "02:00:00:12:34:56,48:a9:1c:00:00:01/1", 1); g_npeers = 0; load_config(); assert(g_npeers == 2 && g_gen[0] == 2 && g_gen[1] == 1 && g_peers[1][5] == 1);
    /* Mikrofon (2. Gen): MTU einmal aushandeln, der Stack sieht nichts davon; Ton nur bei gehaltener Siri-Taste, fuer den Stack gekuerzt */
    g_nomik = 0; g_noakku = 1; DN(4,5,4,0,0,2,0x13); rd(a[0], b); rd(v[0], b); conn(); rd(s[0], b);
    struct conn *c = &g_conn[0]; c->inj_done = c->inj_ok = 1; quiet(); assert(c->gen == 2);
    uint8_t ton[9 + 102] = { 2,0,0x22,106,0,102,0,4,0,0x1b,0x36,0 }; for (int i = 12; i < 111; i++) ton[i] = (uint8_t)i;
#define TON(soll) do { uint8_t x[111]; memcpy(x, ton, 111); feed(&dn, x, 111, 0); n = rd(a[0], b); assert(n == (soll)); } while (0)
    c->stack_req = 1; assert(inj_tick() == 50 && rd(v[0], b) == 0); c->stack_req = 0; g_wob = 1; inj_tick(); assert(rd(v[0], b) == 0); g_wob = 0;
    inj_tick(); n = rd(v[0], b); assert(n == 12 && b[9] == 2 && b[10] == 247 && c->inj_wait == 3); UP(2,0,2,7,0,3,0,4,0,0x0a,7,0); assert(rd(v[0], b) == 0);
    DN(4,0x13,5,1,0,2,1,0); DN(2,0,0x22,7,0,3,0,4,0,3,247,0); assert(rd(a[0], b) == 0 && rd(v[0], b) == 12 && c->mtu_ok && inj_tick() == -1);
    DN(4,0x13,5,1,0,2,1,0); DN(2,0,0x22,6,0,2,0,4,0,0x0b,1); assert(rd(a[0], b) == 19);
    TON(32); assert(b[3] == 27 && b[5] == 23 && !memcmp(b + 9, ton + 9, 23) && rd(s[0], b) == 0);                      /* nicht gedrueckt: kein Ton */
    DN(2,0,0x22,9,0,5,0,4,0,0x1b,0x3a,0,0x20,0); assert(rd(a[0], b) == 14); rd(s[0], b);
    TON(32); n = rd(s[0], b); assert(n == 6 + 198 + 1 && !memcmp(b, "A 200 0c0d", 10) && b[n - 1] == '\n');
    { uint8_t x[111]; memcpy(x, ton, 111); x[9] = 0x09; feed(&dn, x, 111, 0); assert(rd(a[0], b) == 111); }                /* Listen bleiben ganz */
    /* geteilt: zusammengesetzt, fuer den Stack gekuerzt; Rest fehlt, Rest zu lang, Rest ohne Anfang, anderes dazwischen */
    { uint8_t x[111], y[5 + 111]; int cut[] = { 12, 32, 110 };
      for (int k = 0; k < 3; k++) { int m = cut[k], r = 111 - m; memcpy(x, ton, 111); x[3] = m - 5; memcpy(y, ton, 5); y[2] = 0x12; y[3] = r; memcpy(y + 5, ton + m, r);
        feed(&dn, x, m, 0); assert(rd(a[0], b) == 0 && rd(s[0], b) == 0); DN(4,0x3e,2,0x7f,0); assert(rd(a[0], b) == 5); feed(&dn, y, 5 + r, 0);
        assert(rd(a[0], b) == 32 && b[3] == 27 && b[5] == 23 && !memcmp(b + 9, ton + 9, 23)); n = rd(s[0], b); assert(n == 205 && !memcmp(b, "A 200 0c0d", 10) && !memcmp(b + 200, "6d6e", 4)); }
      memcpy(x, ton, 32); x[3] = 27; feed(&dn, x, 32, 0); TON(32); assert(rd(s[0], b) == 205);
      feed(&dn, x, 32, 0); y[3] = 80; feed(&dn, y, 85, 0); assert(rd(a[0], b) == 0 && rd(s[0], b) == 0 && !c->teil_n); feed(&dn, y, 85, 0); assert(rd(a[0], b) == 85 && rd(s[0], b) == 0);
      x[10] = 0x3e; feed(&dn, x, 32, 0); assert(rd(a[0], b) == 32 && rd(s[0], b) == 0); }
    g_nomik = 1; TON(32); assert(rd(s[0], b) == 0); g_nomik = 0;
    DN(2,0,0x22,9,0,5,0,4,0,0x1b,0x3a,0,0,0); rd(a[0], b); rd(s[0], b); TON(32); assert(rd(s[0], b) == 0);                 /* losgelassen */
    /* neue Verbindung bei gedrueckter Taste: Ton erst nach neuer Tastenmeldung; keine Antwort: Timeout, spaete Antwort verschluckt */
    c->siri = 0x20; DN(4,5,4,0,0,2,0x13); rd(a[0], b); conn(); rd(s[0], b); TON(111); assert(rd(s[0], b) == 0);
    c->inj_done = c->inj_ok = 1; quiet(); inj_tick(); assert(rd(v[0], b) == 12); UP(2,0,2,7,0,3,0,4,0,0x52,7,0);
    c->t_inj -= 4000; assert(inj_tick() == -1 && rd(v[0], b) == 12 && c->mtu == 2 && !c->mtu_ok);
    DN(2,0,0x22,7,0,3,0,4,0,3,247,0); assert(rd(a[0], b) == 0 && c->mtu_ok && !c->mtu_late);
    /* Stack handelt selbst aus: nichts senden, nichts kuerzen */
    DN(4,5,4,0,0,2,0x13); rd(a[0], b); conn(); c->inj_done = c->inj_ok = 1; UP(2,0,2,7,0,3,0,4,0,2,247,0); assert(rd(v[0], b) == 12);
    DN(4,0x13,5,1,0,2,1,0); DN(2,0,0x22,7,0,3,0,4,0,3,247,0); assert(rd(a[0], b) == 20); quiet(); inj_tick(); assert(rd(v[0], b) == 0 && c->mtu == 2); TON(111);
    /* Mikrofon 1. Gen: gleiches Handle wie die Tasten, in 27er-Stuecken; der Druck auf Siri fordert den Ton an (98 01 an 0x1d) */
    DN(4,5,4,0,0,2,0x13); rd(a[0], b); g_gen[0] = 1; conn(); rd(s[0], b); c->inj_done = c->inj_ok = 1; quiet(); assert(c->gen == 1);
    /* zuerst die MTU, Antwort 23 ist hier in Ordnung */
    inj_tick(); n = rd(v[0], b); assert(n == 12 && b[9] == 2 && b[10] == 247 && c->inj_wait == 3); DN(4,0x13,5,1,0,2,1,0); DN(2,0,0x22,7,0,3,0,4,0,3,23,0); assert(rd(a[0], b) == 0 && c->mtu == 2 && inj_tick() == -1 && rd(v[0], b) == 0);
    { uint8_t w[113] = { 2,0,0x22,108,0,104,0,4,0,0x1b,0x23,0,0x10,0x10 }, x[32]; for (int i = 14; i < 113; i++) w[i] = (uint8_t)i;
#define TON1() do { for (int o = 5; o < 113; o += 27) { int r = 113 - o < 27 ? 113 - o : 27; memcpy(x, w, 5); x[2] = o == 5 ? 0x22 : 0x12; x[3] = r; x[4] = 0; memcpy(x + 5, w + o, r); feed(&dn, x, 5 + r, 0); } } while (0)
#define SIRI(an) do { DN(2,0,0x22,9,0,5,0,4,0,0x1b,0x23,0,0,(an) ? 0x10 : 0); assert(rd(a[0], b) == 14); n = rd(s[0], b); b[n] = 0; assert(!strcmp((char *)b, (an) ? "N 200 0023 0010\n" : "N 200 0023 0000\n")); } while (0)
      /* Stack fragt gerade selbst: warten; dann genau eine Anforderung, Antwort und Credit sieht der Stack nicht, seine Pakete warten so lange */
      UP(2,0,2,7,0,3,0,4,0,0x0a,7,0); rd(v[0], b); SIRI(1); assert(inj_tick() == 50 && rd(v[0], b) == 0);
      DN(4,0x13,5,1,0,2,1,0); DN(2,0,0x22,6,0,2,0,4,0,0x0b,1); assert(rd(a[0], b) == 19);
      inj_tick(); n = rd(v[0], b); assert(n == 14 && b[3] == 9 && b[5] == 5 && b[9] == 0x12 && b[10] == 0x1d && b[12] == 0x98 && b[13] == 1);
      UP(2,0,2,7,0,3,0,4,0,0x0a,7,0); assert(rd(v[0], b) == 0); DN(4,0x13,5,1,0,2,1,0); DN(2,0,0x22,5,0,1,0,4,0,0x13);
      assert(rd(a[0], b) == 0 && rd(v[0], b) == 12 && !c->ton && !c->inj_wait); DN(2,0,0x22,6,0,2,0,4,0,0x0b,1); assert(rd(a[0], b) == 11); DN(4,0x13,5,1,0,2,1,0); assert(rd(a[0], b) == 8); inj_tick(); assert(rd(v[0], b) == 0);
      TON1(); assert(rd(a[0], b) == 32 && b[3] == 27 && b[5] == 23); n = rd(s[0], b); assert(n == 6 + 202 + 1 && !memcmp(b, "A 200 10100e", 12));
      /* Loslassen steht nur im Tonpaket; der Nachlauf bleibt draussen; erneuter Druck im Nachlauf */
      w[13] = 0; TON1(); n = rd(s[0], b); b[n] = 0; assert(!strcmp((char *)b, "N 200 0023 1000\n")); TON1(); assert(rd(s[0], b) == 0);
      w[13] = 0x10; TON1(); n = rd(s[0], b); assert(n == 16 + 209 && !memcmp(b, "N 200 0023 1010\nA 200 ", 22)); rd(a[0], b);
      inj_tick(); assert(rd(v[0], b) == 14 && c->ton == 2);
      /* Fehlerantwort und ausbleibende Antwort: Stack laeuft weiter, spaete Antwort verschluckt */
      DN(4,0x13,5,1,0,2,1,0); DN(2,0,0x22,9,0,5,0,4,0,1,0x12,0x1d,0,3); assert(rd(a[0], b) == 0 && !c->ton && !c->inj_wait); SIRI(0); SIRI(1); inj_tick(); assert(rd(v[0], b) == 14);
      UP(2,0,2,7,0,3,0,4,0,0x52,7,0); c->t_ton -= 4000; inj_tick(); assert(rd(v[0], b) == 12 && !c->ton && !c->inj_wait); DN(4,0x13,5,1,0,2,2,0); rd(a[0], b);
      DN(2,0,0x22,5,0,1,0,4,0,0x13); assert(rd(a[0], b) == 0 && !c->ton_late); SIRI(0);
      /* losgelassen, bevor die Anfrage hinausging */
      c->inj_ok = 0; SIRI(1); assert(rd(v[0], b) == 0); SIRI(0); c->inj_ok = 1; inj_tick(); assert(rd(v[0], b) == 0); }
    g_gen[0] = 2;
    g_nomik = 1; g_noakku = 0; rd(s[0], b);
    /* Laden (Punkt 7): lesen, beide Meldungen einschalten, der Stack sieht nichts davon */
    for (int g = 1; g <= 2; g++) {
        int bh = g == 1 ? 0x28 : 0x2e, lh = g == 1 ? 0x2b : 0x31; g_noladen = 0; g_gen[0] = g; g_gen[1] = 1;
        DN(4,5,4,0,0,2,0x13); rd(a[0], b); conn(); rd(s[0], b); rd(v[0], b); c->inj_done = c->inj_ok = 1; c->mtu = 2; bquiet();
#define RUHE() do { quiet(); c->t_bat = now_ms() - 3000; } while (0)
#define CRED() do { DN(4,0x13,5,1,0,2,1,0); assert(rd(a[0], b) == 0); } while (0)
        inj_tick(); assert(rd(v[0], b) == 16 && b[14] == 0x19); CRED(); DN(2,0,0x22,9,0,5,0,4,0,9,3,(uint8_t)bh,0,12); assert(c->bat == 2 && rd(a[0], b) == 0);
        RUHE(); g_wob = 1; assert(inj_tick() == -1 && rd(v[0], b) == 0); g_wob = 0; RUHE();
        c->stack_req = 1; inj_tick(); assert(rd(v[0], b) == 0); c->stack_req = 0;
        inj_tick(); n = rd(v[0], b); assert(n == 16 && b[9] == 8 && b[14] == 0x1a && b[15] == 0x2a);
        UP(2,0,2,7,0,3,0,4,0,0x0a,7,0); assert(rd(v[0], b) == 0); CRED(); DN(2,0,0x22,9,0,5,0,4,0,9,3,(uint8_t)lh,0,0xbb); /* Stack-Anfrage wartet und laeuft danach */
        assert(rd(a[0], b) == 0 && rd(v[0], b) == 12); RUHE(); inj_tick(); assert(rd(v[0], b) == 0); DN(4,0x13,5,1,0,2,1,0); DN(2,0,0x22,6,0,2,0,4,0,0x0b,1); assert(rd(a[0], b) == 19);
        n = rd(s[0], b); b[n] = 0; assert(!strcmp((char *)b, "B 200 12\nL 200 bb\n"));
        /* Tastendruck waehrend unserer Anfrage kommt durch */
        RUHE(); inj_tick(); n = rd(v[0], b); assert(n == 14 && b[9] == 0x12 && b[10] == lh + 1 && b[12] == 1); DN(2,0,0x22,9,0,5,0,4,0,0x1b,(uint8_t)(g == 1 ? 0x23 : 0x3a),0,0,0); assert(rd(a[0], b) == 14); rd(s[0], b);
        CRED(); DN(2,0,0x22,5,0,1,0,4,0,0x13); assert(rd(a[0], b) == 0 && c->lad_abo);
        RUHE(); inj_tick(); n = rd(v[0], b); assert(n == 14 && b[10] == bh + 1); CRED();
        if (g == 1) DN(2,0,0x22,5,0,1,0,4,0,0x13); else DN(2,0,0x22,9,0,5,0,4,0,1,0x12,(uint8_t)(bh + 1),0,3); /* Fehler: ohne Meldungen weiter */
        assert(rd(a[0], b) == 0 && c->lad == 3 && c->bat_abo == (g == 1) && inj_tick() == -1);
        DN(2,0,0x22,8,0,4,0,4,0,0x1b,(uint8_t)bh,0,13); assert(rd(a[0], b) == (g == 1 ? 0 : 13)); n = rd(s[0], b); assert(n == 9 && !memcmp(b, "B 200 13\n", 9));
        /* am Kabel alle 10 min lesen, ohne Kabel nicht */
        c->t_bat -= AKKU_KABEL_MS + 1000; assert(inj_tick() == 50 && c->bat == 0); RUHE(); inj_tick(); assert(rd(v[0], b) == 16 && b[14] == 0x19); CRED(); DN(2,0,0x22,9,0,5,0,4,0,9,3,(uint8_t)bh,0,14); assert(rd(a[0], b) == 0 && c->bat == 2); rd(s[0], b);
        DN(2,0,0x22,8,0,4,0,4,0,0x1b,(uint8_t)lh,0,0xaf); assert(rd(a[0], b) == 0); n = rd(s[0], b); assert(n == 9 && !memcmp(b, "L 200 af\n", 9)); assert(c->bat == 0 && inj_tick() == 50 && rd(v[0], b) == 0); /* abgesteckt: gleich neu lesen */
        RUHE(); inj_tick(); assert(rd(v[0], b) == 16 && b[14] == 0x19); CRED(); DN(2,0,0x22,9,0,5,0,4,0,9,3,(uint8_t)bh,0,15); assert(rd(a[0], b) == 0 && c->bat == 2); rd(s[0], b);
        c->t_bat -= AKKU_KABEL_MS + 1000; assert(inj_tick() == -1 && c->bat == 2);
        /* nicht lesbar; keine Antwort: Gehaltenes geht raus, die spaete Antwort sieht der Stack nicht */
        c->lad = 0; c->lad_h = 0; RUHE(); inj_tick(); assert(rd(v[0], b) == 16); CRED(); DN(2,0,0x22,9,0,5,0,4,0,1,8,1,0,0x0a); assert(rd(a[0], b) == 0 && c->lad == 3 && !c->lad_h && inj_tick() == -1);
        c->lad = 0; RUHE(); inj_tick(); assert(rd(v[0], b) == 16); UP(2,0,2,7,0,3,0,4,0,0x52,7,0); c->t_inj -= 4000; assert(inj_tick() == -1 && rd(v[0], b) == 12 && c->lad_late && c->lad == 3);
        DN(2,0,0x22,9,0,5,0,4,0,9,3,(uint8_t)lh,0,0xab); assert(rd(a[0], b) == 0 && !c->lad_late && !c->lad_h);
    }
    g_noladen = 1; g_gen[0] = 2; g_gen[1] = 1; rd(s[0], b);
    /* Adressaufloesung: nur bei der 1. Gen Schluessel nullen und Adresstyp 02 -> 00, sonst alles unveraendert */
    rd(v[0], b);
    for (int g = 0; g < 2; g++) {
        const uint8_t *m = g_peers[g]; uint8_t k[43] = { 1, 0x27, 0x20, 39, 0 }, c[29] = { 1, 0x0d, 0x20, 25, 0xa0, 0, 0x30, 0, 0, 2 };
        for (int i = 0; i < 6; i++) k[5 + i] = c[10 + i] = m[5 - i];
        memset(k + 11, 0x77, 32); uint8_t k0[43], c0[29]; memcpy(k0, k, 43); memcpy(c0, c, 29);
        if (g) { memset(k0 + 11, 0, 32); c0[9] = 0; }
        feed(&up, k, 43, 1); assert(rd(v[0], b) == 43 && !memcmp(b, k0, 43)); feed(&up, c, 29, 1); assert(rd(v[0], b) == 29 && !memcmp(b, c0, 29));
        c[8] = 1; memset(c + 9, 0, 7); feed(&up, c, 29, 1); assert(rd(v[0], b) == 29 && !memcmp(b, c, 29));
    }
    /* Infrarot (Punkt 8): Kanal suchen, erst dann schreiben; der Stack sieht nichts davon, seine Pakete warten so lange */
    { char z[512]; g_noakku = g_noladen = g_nomik = 1; g_gen[0] = 2; c = &g_conn[0];
#define IRNEU() do { DN(4,5,4,0,0,2,0x13); rd(a[0], b); conn(); c->inj_done = c->inj_ok = 1; quiet(); rd(s[0], b); rd(v[0], b); } while (0)
#define ZEILE(x) do { n = rd(s[0], (uint8_t *)z); z[n] = 0; assert(strstr(z, x)); } while (0)
#define SUCHE(f0) do { for (int von = 1; von < 0x80; von += 12) { quiet(); inj_tick(); n = rd(v[0], b); assert(n == 16 && b[9] == 8 && b[10] == von && b[12] == von + 11 && b[14] == 8 && b[15] == 0x29); \
        assert(!strstr(z, "ENDE")); CRED(); if (von == 73) DN(2,0,0x22,14,0,10,0,4,0,9,4,0x4f,0,(f0),3,0x52,0,0xb8,3); else DN(2,0,0x22,9,0,5,0,4,0,1,8,(uint8_t)von,0,0x0a); assert(rd(a[0], b) == 0); } } while (0)
      IRNEU(); z[0] = 0; ir_start("I aus 7"); ZEILE("unbekannte Taste"); assert(!c->ir); ir_start("quatsch"); assert(!c->ir);
      z[0] = 0; ir_start("I lies\n"); SUCHE(0xf0); ZEILE("ref 004f f0 03"); assert(c->ir_h == 0x4e && c->ir == 2);
      quiet(); inj_tick(); n = rd(v[0], b); assert(n == 16 && b[10] == 0x4e && b[12] == 0x4e && b[14] == 0x4d && b[15] == 0x2a); CRED();
      DN(2,0,0x22,12,0,8,0,4,0,9,6,0x4e,0,0xbb,1,0,0x33); assert(rd(a[0], b) == 0); ZEILE("ENDE Kanal 004e Inhalt bb 01 00 33"); assert(!c->ir && inj_tick() == -1);
      ir_start("I aus 02"); ir_start("I aus 04"); ZEILE("laeuft schon"); c->stack_req = 1; inj_tick(); assert(rd(v[0], b) == 0); c->stack_req = 0;
      quiet(); inj_tick(); n = rd(v[0], b); { uint8_t w[] = { 2,0,2,12,0,8,0,4,0,0x12,0x4e,0,3,2,0,0,0 }; assert(n == 17 && !memcmp(b, w, 17)); }
      UP(2,0,2,7,0,3,0,4,0,0x0a,7,0); assert(rd(v[0], b) == 0); CRED(); DN(2,0,0x22,5,0,1,0,4,0,0x13); assert(rd(a[0], b) == 0 && rd(v[0], b) == 12); ZEILE("ENDE angenommen");
      DN(4,0x13,5,1,0,2,1,0); assert(rd(a[0], b) == 8); DN(2,0,0x22,6,0,2,0,4,0,0x0b,1); assert(rd(a[0], b) == 11);
      ir_start("I an 80"); quiet(); inj_tick(); n = rd(v[0], b); assert(n == 17 && b[13] == 0x80 && b[16] == 1); CRED(); DN(2,0,0x22,9,0,5,0,4,0,1,0x12,0x4e,0,3); assert(rd(a[0], b) == 0); ZEILE("ENDE Fehler 0x03");
      ir_start("I aus 02 02:00:00:12:34:57"); ZEILE("keine Siri Remote"); assert(!c->ir); ir_start("I speichern 02:00:00:12:34:56\n"); quiet(); inj_tick(); n = rd(v[0], b); assert(n == 14 && b[12] == 0xf0 && b[13] == 0xbb); CRED(); UP(2,0,2,7,0,3,0,4,0,0x52,7,0);
      c->t_inj -= 4000; inj_tick(); ZEILE("ENDE keine Antwort"); assert(rd(v[0], b) == 12 && !c->ir && c->lad_late); DN(2,0,0x22,5,0,1,0,4,0,0x13); assert(rd(a[0], b) == 0 && !c->lad_late);
      /* ohne Kanal F0 nie schreiben; nach einer Trennung neu suchen; ohne Remote nur melden */
      IRNEU(); assert(!c->ir_h); z[0] = 0; ir_start("I aus 02"); SUCHE(0xf1); ZEILE("ENDE kein Kanal"); quiet(); inj_tick(); assert(rd(v[0], b) == 0);
      DN(4,5,4,0,0,2,0x13); rd(a[0], b); rd(s[0], b); ir_start("I aus 02"); ZEILE("keine Siri Remote"); g_gen[0] = 1; conn(); rd(s[0], b); ir_start("I aus 02"); ZEILE("keine Siri Remote"); assert(!c->ir);
      /* 1. Gen nur mit Freigabe, nie 0x80, und auch dort erst nach gefundener Kennung */
      g_ir1 = 1; ir_start("I aus 80"); ZEILE("unbekannte Taste"); assert(!c->ir); c->inj_done = c->inj_ok = 1; c->mtu = 2; quiet(); z[0] = 0; ir_start("I aus 02"); assert(c->ir == 1);
      for (int von = 1; von < 0x80; von += 12) { quiet(); inj_tick(); n = rd(v[0], b); assert(n == 16 && b[10] == von); CRED(); if (von == 25) DN(2,0,0x22,14,0,10,0,4,0,9,4,0x1e,0,0xf0,3,0x21,0,1,2); else DN(2,0,0x22,9,0,5,0,4,0,1,8,(uint8_t)von,0,0x0a); assert(rd(a[0], b) == 0); }
      assert(c->ir_h == 0x1d && c->ir == 3); quiet(); inj_tick(); n = rd(v[0], b); assert(n == 17 && b[10] == 0x1d && b[12] == 3 && b[13] == 2 && b[16] == 0); g_ir1 = 0; }
    puts("ALLE OK"); return 0;
}
