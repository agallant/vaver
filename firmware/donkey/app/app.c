/* SPDX-License-Identifier: BSD-3-Clause */
/* Donkey for the FM-1: the keys and MIDI play the engine (engine/donkey.h), the buttons pick a page of
 * the sound, the four knobs (K1..K4) edit what the page shows, PRESET picks the sound, SELECT steps
 * through a page's parts, and SAVE keeps the edited sound in its slot. Part of fm1-base's unity build,
 * after the platform: gfx.c, announce.c and lib/touch are in scope.
 *
 * The engine runs in the audio interrupt. The main loop hands it notes through a queue it drains at the
 * start of each block, and a new sound as a pointer it copies there too; a knob writes one field of the
 * sound playing, which the next block reads whole. */
#include <stddef.h>
#include "fastmath.h"
#include "engine/donkey.h"
#include "engine/tables.h"

/* ------------------------------------------------------------------ the engine --- */
static dk_engine eng;
static uint8_t fx_pool[DK_POOL_BYTES] __attribute__((aligned(4), section(".pool")));
static float buf_l[APP_BLOCK], buf_r[APP_BLOCK];

/* notes from the main loop to the render: a single-producer, single-consumer ring of MIDI messages */
#define QN 64u
static volatile uint32_t q_msg[QN];
static volatile uint32_t q_head, q_tail;              /* head: the main loop's; tail: the render's */
static void queue(uint8_t st, uint8_t d1, uint8_t d2)
{
    uint32_t h = q_head;
    if (h - q_tail >= QN)
        return;                                       /* full: a message dropped rather than one torn */
    q_msg[h % QN] = (uint32_t)st | (uint32_t)d1 << 8 | (uint32_t)d2 << 16;
    q_head = h + 1u;
}

static dk_patch sound;                                /* the sound being played and edited */
static volatile uint8_t sound_new;                    /* set: the render loads `sound` before its next block */
static volatile uint8_t panic_now;

void app_render(int32_t *lr, uint32_t n, uint32_t master_q12)
{
    uint32_t pkt, i;
    int port;
    float gain = (float)master_q12 * (8300000.0f / 4096.0f);
    if (panic_now) {
        panic_now = 0;
        dk_panic(&eng);
        q_tail = q_head;                              /* and the keys still queued: none starts a note */
    }
    if (sound_new) {
        sound_new = 0;
        dk_load(&eng, &sound);
    }
    while (q_tail != q_head) {                        /* the keys */
        uint32_t m = q_msg[q_tail % QN];
        dk_midi(&eng, (uint8_t)m, (uint8_t)(m >> 8), (uint8_t)(m >> 16));
        q_tail = q_tail + 1u;
    }
    while (plat_midi_in(&pkt, &port))                 /* MIDI in, from every port */
        dk_midi(&eng, (uint8_t)(pkt >> 8), (uint8_t)(pkt >> 16) & 0x7Fu, (uint8_t)(pkt >> 24) & 0x7Fu);
    if (n > APP_BLOCK)
        n = APP_BLOCK;
    dk_render(&eng, buf_l, buf_r, n);
    for (i = 0; i < n; i++) {
        lr[2 * i] = (int32_t)(buf_l[i] * gain);
        lr[2 * i + 1] = (int32_t)(buf_r[i] * gain);
    }
}

void app_panic(void) { panic_now = 1; }

/* ---------------------------------------------------------------- the store --- */
#define SET_MAGIC 0x444B5331u                         /* "DKS1" */
#define PAT_MAGIC 0x444B5031u                         /* "DKP1" */
typedef struct {
    uint32_t magic;
    uint8_t preset;                                   /* 0 .. DK_PRESETS-1 */
    int8_t octave;                                    /* -2 .. 2 */
    uint8_t rsv[2];
} settings_t;
typedef struct {
    uint32_t magic;
    uint16_t size;                                    /* sizeof(dk_patch) when saved: another size is ignored */
    uint16_t saved;                                   /* bit k: slot k holds a saved sound */
    dk_patch p[DK_PRESETS];
} patches_t;
_Static_assert(sizeof(patches_t) <= PLAT_STORE_MAX, "the saved sounds fit one store object");

static settings_t set;
static patches_t mine;                                /* the sounds saved over the presets */
static uint8_t dirty;                                 /* the sound was edited since it was loaded or saved */

static const dk_patch *slot_sound(uint32_t k)
{
    return (mine.saved >> k & 1u) ? &mine.p[k] : &DK_PRESET[k];
}

static void sound_pick(uint32_t k)
{
    uint32_t f;
    set.preset = (uint8_t)(k % DK_PRESETS);
    f = plat_lock();                                  /* the render loads the sound: never a half-copied one */
    sound = *slot_sound(set.preset);
    sound.name[sizeof sound.name - 1] = 0;
    sound_new = 1;
    plat_unlock(f);
    dirty = 0;
}

static void store_load(void)
{
    if (plat_store_load(OBJ_SETTINGS, &set, sizeof set) != (int)sizeof set || set.magic != SET_MAGIC
        || set.preset >= DK_PRESETS || set.octave < -2 || set.octave > 2) {
        set.magic = SET_MAGIC;
        set.preset = 0;
        set.octave = 0;
    }
    if (plat_store_load(OBJ_PATCHES, &mine, sizeof mine) != (int)sizeof mine || mine.magic != PAT_MAGIC
        || mine.size != sizeof(dk_patch))
        mine.saved = 0;
}

static int store_save(void)                           /* the sound into its slot, and which one plays */
{
    dk_patch was = mine.p[set.preset];
    uint16_t saved = mine.saved;
    mine.magic = PAT_MAGIC;
    mine.size = sizeof(dk_patch);
    mine.p[set.preset] = sound;
    mine.saved |= (uint16_t)(1u << set.preset);
    if (plat_store_save(OBJ_PATCHES, &mine, sizeof mine) != 0) {
        mine.p[set.preset] = was;                     /* not saved: the slot keeps what flash has */
        mine.saved = saved;
        return -1;
    }
    return plat_store_save(OBJ_SETTINGS, &set, sizeof set) != 0;   /* 1: the sound is kept, not which plays */
}

void app_init(void)
{
    dk_init(&eng, 44100.0f, fx_pool, sizeof fx_pool);
    store_load();
    sound_pick(set.preset);
    dk_load(&eng, &sound);
    sound_new = 0;
}

/* ---------------------------------------------------------------- the pages --- */
/* a page is four values, one for each knob, of the sound; its parts share a button */
enum { V_NONE, V_LIN, V_LOG, V_SEMIS, V_CENTS, V_TABLE, V_FILTER, V_SHAPE, V_MODE, V_SRC, V_DST, V_AMT };
typedef struct {
    const char *label;
    uint8_t kind;
    uint16_t off;                                     /* offsetof(dk_patch, ...) */
    float lo, hi;
} value_t;
typedef struct {
    const char *title;
    uint8_t button;                                   /* B_* that opens it */
    value_t v[4];
} page_t;

#define F(field) (uint16_t) offsetof(dk_patch, field)
#define NONE {0, V_NONE, 0, 0, 0}
static const page_t PAGES[] = {
    {"OSC 1", B_SEL, {{"TABLE", V_TABLE, F(osc[0].table), 0, 0}, {"POSITION", V_LIN, F(osc[0].pos), 0, 1},
                      {"LEVEL", V_LIN, F(osc[0].level), 0, 1}, {"PITCH", V_SEMIS, F(osc[0].semis), -24, 24}}},
    {"OSC 2", B_SEL, {{"TABLE", V_TABLE, F(osc[1].table), 0, 0}, {"POSITION", V_LIN, F(osc[1].pos), 0, 1},
                      {"LEVEL", V_LIN, F(osc[1].level), 0, 1}, {"PITCH", V_SEMIS, F(osc[1].semis), -24, 24}}},
    {"TUNE", B_SEL, {{"OSC 1 FINE", V_CENTS, F(osc[0].cents), -100, 100}, {"OSC 2 FINE", V_CENTS, F(osc[1].cents), -100, 100},
                     {"NOISE", V_LIN, F(noise), 0, 1}, {"DRIVE", V_LIN, F(drive), 0, 1}}},
    {"FILTER", B_EDIT, {{"TYPE", V_FILTER, F(filter), 0, 0}, {"CUTOFF", V_LOG, F(cutoff), 20, 20000},
                        {"RESONANCE", V_LIN, F(res), 0, 1}, {"ENV AMOUNT", V_LIN, F(env_amt), -6, 6}}},
    {"FILTER 2", B_EDIT, {{"KEY TRACK", V_LIN, F(keytrack), 0, 1}, {"DRIVE", V_LIN, F(drive), 0, 1},
                          {"VELOCITY", V_LIN, F(vel_amp), 0, 1}, NONE}},
    {"AMP ENV", B_ENV, {{"ATTACK", V_LOG, F(amp.a), 0.001f, 10}, {"DECAY", V_LOG, F(amp.d), 0.005f, 10},
                        {"SUSTAIN", V_LIN, F(amp.s), 0, 1}, {"RELEASE", V_LOG, F(amp.r), 0.005f, 10}}},
    {"MOD ENV", B_ENV, {{"ATTACK", V_LOG, F(mod.a), 0.001f, 10}, {"DECAY", V_LOG, F(mod.d), 0.005f, 10},
                        {"SUSTAIN", V_LIN, F(mod.s), 0, 1}, {"RELEASE", V_LOG, F(mod.r), 0.005f, 10}}},
    {"LFOS", B_LFO, {{"LFO 1", V_SHAPE, F(lfo[0].shape), 0, 0}, {"LFO 1 RATE", V_LOG, F(lfo[0].rate), 0.02f, 30},
                     {"LFO 2", V_SHAPE, F(lfo[1].shape), 0, 0}, {"LFO 2 RATE", V_LOG, F(lfo[1].rate), 0.02f, 30}}},
    {"MOD 1", B_LFO, {{"FROM", V_SRC, F(slot[0].src), 0, 0}, {"TO", V_DST, F(slot[0].dst), 0, 0},
                      {"AMOUNT", V_AMT, F(slot[0].amount), -1, 1}, NONE}},
    {"MOD 2", B_LFO, {{"FROM", V_SRC, F(slot[1].src), 0, 0}, {"TO", V_DST, F(slot[1].dst), 0, 0},
                      {"AMOUNT", V_AMT, F(slot[1].amount), -1, 1}, NONE}},
    {"MOD 3", B_LFO, {{"FROM", V_SRC, F(slot[2].src), 0, 0}, {"TO", V_DST, F(slot[2].dst), 0, 0},
                      {"AMOUNT", V_AMT, F(slot[2].amount), -1, 1}, NONE}},
    {"MOD 4", B_LFO, {{"FROM", V_SRC, F(slot[3].src), 0, 0}, {"TO", V_DST, F(slot[3].dst), 0, 0},
                      {"AMOUNT", V_AMT, F(slot[3].amount), -1, 1}, NONE}},
    {"EFFECTS", B_FX, {{"CHORUS", V_LIN, F(chorus), 0, 1}, {"DELAY", V_LIN, F(delay_mix), 0, 1},
                       {"TIME", V_LOG, F(delay_time), 0.02f, 0.74f}, {"FEEDBACK", V_LIN, F(delay_fb), 0, 0.95f}}},
    {"VOICE", B_GLO, {{"MODE", V_MODE, F(mode), 0, 0}, {"GLIDE", V_LOG, F(glide), 0.001f, 2},
                      {"SPREAD", V_LIN, F(spread), 0, 1}, {"VOLUME", V_LIN, F(volume), 0, 1}}},
};
#undef F
#define NPAGES (sizeof PAGES / sizeof PAGES[0])
#define HOME 0xFFu                                    /* the page that shows the sound, not a page of it */

static const char *const FILTER_NAME[DK_FILT_TYPES] = {"LP 12", "LP 24", "BAND", "HIGH", "NOTCH"};
static const char *const SHAPE_NAME[DK_LFO_SHAPES] = {"SINE", "TRIANGLE", "SAW", "SQUARE", "RANDOM"};
static const char *const MODE_NAME[DK_MODES] = {"POLY", "MONO", "LEGATO"};
static const char *const SRC_NAME[DK_SOURCES] = {"OFF", "MOD ENV", "LFO 1", "LFO 2", "VELOCITY", "KEY",
                                                 "WHEEL", "PRESSURE", "RANDOM"};
static const char *const DST_NAME[DK_TARGETS] = {"OFF", "PITCH", "OSC 1 POS", "OSC 2 POS", "OSC 2 PITCH",
                                                 "CUTOFF", "RESONANCE", "LEVEL", "PAN", "LFO 1 RATE"};

static int choices(int kind)
{
    switch (kind) {
    case V_TABLE: return DK_TABLES;
    case V_FILTER: return DK_FILT_TYPES;
    case V_SHAPE: return DK_LFO_SHAPES;
    case V_MODE: return DK_MODES;
    case V_SRC: return DK_SOURCES;
    case V_DST: return DK_TARGETS;
    default: return 0;
    }
}

static const char *choice_name(int kind, int i)
{
    switch (kind) {
    case V_TABLE: return DK_TABLE_NAME[i];
    case V_FILTER: return FILTER_NAME[i];
    case V_SHAPE: return SHAPE_NAME[i];
    case V_MODE: return MODE_NAME[i];
    case V_SRC: return SRC_NAME[i];
    case V_DST: return DST_NAME[i];
    default: return "";
    }
}

static float *fval(const value_t *v) { return (float *)((uint8_t *)&sound + v->off); }
static uint8_t *bval(const value_t *v) { return (uint8_t *)&sound + v->off; }

/* where a value sits in its range, 0..1, for its bar */
static float value_share(const value_t *v)
{
    int n = choices(v->kind);
    float x;
    if (n)
        return n > 1 ? (float)*bval(v) / (float)(n - 1) : 0.0f;
    x = *fval(v);
    if (v->kind == V_LOG)
        return fm_log2f(x / v->lo) / fm_log2f(v->hi / v->lo);
    return (x - v->lo) / (v->hi - v->lo);
}

/* a knob's detents: a choice steps one at a time; a range moves 1 % a detent (a log range by its ratio) */
static void value_turn(const value_t *v, int32_t d)
{
    int n = choices(v->kind);
    if (n) {
        *bval(v) = (uint8_t)clamp((int32_t)*bval(v) + d, 0, n - 1);
    } else if (v->kind == V_SEMIS || v->kind == V_CENTS) {
        *fval(v) = fm_clampf(fm_floorf(*fval(v) + 0.5f) + (float)d, v->lo, v->hi);
    } else if (v->kind == V_LOG) {
        float step = fm_exp2f(fm_log2f(v->hi / v->lo) / 120.0f);
        float x = *fval(v) * fm_exp2f(fm_log2f(step) * (float)d);
        *fval(v) = fm_clampf(x, v->lo, v->hi);
    } else {
        *fval(v) = fm_clampf(*fval(v) + (float)d * (v->hi - v->lo) / 100.0f, v->lo, v->hi);
    }
    dirty = 1;
    sound_new = 1;                                    /* the render plays its own copy: give it the edit */
}

/* ------------------------------------------------------------------- numbers --- */
static void text_cat(char *d, const char *s)
{
    while (*d)
        d++;
    while (*s)
        *d++ = *s++;
    *d = 0;
}

static void int_text(int32_t v, char *b)
{
    char t[12];
    int n = 0;
    uint32_t u = (uint32_t)(v < 0 ? -v : v);
    do
        t[n++] = (char)('0' + u % 10u);
    while ((u /= 10u) && n < 11);
    if (v < 0)
        *b++ = '-';
    while (n)
        *b++ = t[--n];
    *b = 0;
}

/* x with one decimal (or none from 100 up) */
static void dec_text(float x, char *b)
{
    int32_t t = (int32_t)(x * 10.0f + (x < 0 ? -0.5f : 0.5f));
    char f[4];
    if (t >= 1000 || t <= -1000) {
        int_text(t / 10, b);
        return;
    }
    if (t < 0) {
        *b++ = '-';
        t = -t;
    }
    int_text(t / 10, b);
    f[0] = '.';
    f[1] = (char)('0' + t % 10);
    f[2] = 0;
    text_cat(b, f);
}

static void value_text(const value_t *v, char *b)
{
    int n = choices(v->kind);
    float x;
    b[0] = 0;
    if (n) {
        text_cat(b, choice_name(v->kind, *bval(v)));
        return;
    }
    x = *fval(v);
    switch (v->kind) {
    case V_SEMIS:
    case V_CENTS:
        int_text((int32_t)fm_floorf(x + 0.5f), b);
        text_cat(b, v->kind == V_SEMIS ? " ST" : " CT");
        break;
    case V_LOG:
        if (v->hi > 100.0f) {                         /* hertz */
            if (x >= 1000.0f) {
                dec_text(x / 1000.0f, b);
                text_cat(b, " KHZ");
            } else {
                int_text((int32_t)(x + 0.5f), b);
                text_cat(b, " HZ");
            }
        } else if (v->hi > 20.0f) {                   /* an LFO's hertz */
            dec_text(x, b);
            text_cat(b, " HZ");
        } else if (x < 1.0f) {                        /* seconds, in milliseconds below one */
            int_text((int32_t)(x * 1000.0f + 0.5f), b);
            text_cat(b, " MS");
        } else {
            dec_text(x, b);
            text_cat(b, " S");
        }
        break;
    case V_AMT:
        int_text((int32_t)(x * 100.0f + (x < 0 ? -0.5f : 0.5f)), b);
        text_cat(b, "%");
        break;
    default:
        if (v->lo < 0.0f)                             /* the filter envelope: octaves */
            dec_text(x, b), text_cat(b, " OCT");
        else
            int_text((int32_t)(x / v->hi * 100.0f + 0.5f), b), text_cat(b, "%");
    }
}

/* -------------------------------------------------------------------- the UI --- */
static struct {
    uint8_t page;                                     /* PAGES index, or HOME */
    uint32_t keys, btn;                               /* held at the last input */
    uint8_t prs[NKEYS];
    int32_t key_note[NKEYS];                          /* the note each held key started (the octave may change) */
    uint8_t touched;                                  /* the knob turned last (0..3), lit for a moment */
    uint32_t touched_at;
    char msg[2][24];
    uint32_t msg_until;
    uint8_t redraw, wave_redraw;
    uint8_t pressure;                                 /* the pressure sent last */
} ui;

void app_say(const char *a, const char *b)
{
    uint32_t i;
    char t[48];
    for (i = 0; i < 23u && a && a[i]; i++)
        ui.msg[0][i] = a[i];
    ui.msg[0][i] = 0;
    for (i = 0; i < 23u && b && b[i]; i++)
        ui.msg[1][i] = b[i];
    ui.msg[1][i] = 0;
    ui.msg_until = plat_ms() + 1300u;
    ui.redraw = 1;
    if (ann_on()) {
        t[0] = 0;
        text_cat(t, ui.msg[0]);
        if (ui.msg[1][0]) {
            text_cat(t, " ");
            text_cat(t, ui.msg[1]);
        }
        ann_say(t, 0, ANN_NOW);
    }
}

static void say_sound(void)
{
    char t[8];
    int_text(set.preset + 1, t);
    app_say(t, sound.name);
}

static void say_page(void)
{
    if (ui.page == HOME)
        say_sound();
    else
        app_say(PAGES[ui.page].title, "");
}

/* a button: its page, or the next part of it when it is open */
static void page_button(uint32_t b)
{
    uint32_t i, first = NPAGES;
    for (i = 0; i < NPAGES; i++)
        if (PAGES[i].button == b) {
            if (first == NPAGES)
                first = i;
            if (ui.page != HOME && i > ui.page && PAGES[ui.page].button == b) {
                ui.page = (uint8_t)i;
                say_page();
                return;
            }
        }
    if (first < NPAGES) {
        ui.page = (uint8_t)first;
        say_page();
    }
}

static void page_step(int32_t d)                      /* SELECT: the pages in turn, HOME first */
{
    int32_t p = ui.page == HOME ? -1 : (int32_t)ui.page;
    p = clamp(p + d, -1, (int32_t)NPAGES - 1);
    ui.page = p < 0 ? HOME : (uint8_t)p;
    say_page();
}

static void octave_step(int32_t d)
{
    int32_t o = clamp(set.octave + d, -2, 2);
    char t[4];
    if (o == set.octave)
        return;
    set.octave = (int8_t)o;
    t[0] = o < 0 ? '-' : '+';
    t[1] = (char)('0' + (o < 0 ? -o : o));
    t[2] = 0;
    app_say("OCTAVE", t);
}

static void input(void)
{
    uint32_t keys, btn = plat_buttons(), k, top = 0;
    int32_t e;
    touch_poll();
    keys = touch_keys();
    for (k = 0; k < NKEYS; k++) {                     /* key 0 is F3 (MIDI 53) */
        uint32_t bit = 1u << k, v;
        if ((keys & bit) && !(ui.keys & bit)) {
            int32_t note = 53 + (int32_t)k + 12 * set.octave;
            v = touch_vel(k);
            ui.key_note[k] = note;
            ui.prs[k] = 0;
            queue(0x90, (uint8_t)note, (uint8_t)(v ? v : 1u));
            plat_midi_send(0x09u | 0x90u << 8 | (uint32_t)note << 16 | v << 24, TO_USB);
        } else if (!(keys & bit) && (ui.keys & bit)) {
            queue(0x80, (uint8_t)ui.key_note[k], 0);
            plat_midi_send(0x08u | 0x80u << 8 | (uint32_t)ui.key_note[k] << 16, TO_USB);
        } else if (keys & bit) {
            ui.prs[k] = (uint8_t)touch_pressure(k);
        }
        if ((keys & bit) && ui.prs[k] > top)
            top = ui.prs[k];
    }
    if (top != ui.pressure) {                         /* the hardest-pressed key: channel pressure */
        ui.pressure = (uint8_t)top;
        queue(0xD0, (uint8_t)top, 0);
    }
    for (k = 0; k < NB; k++) {
        uint32_t bit = 1u << k;
        if (!(btn & bit) || (ui.btn & bit))
            continue;
        if (k == B_OCTDN)
            octave_step(-1);
        else if (k == B_OCTUP)
            octave_step(1);
        else if (k == B_HOME) {
            ui.page = HOME;
            say_sound();
        } else if (k == B_SAVE) {
            int r = store_save();
            if (r >= 0)
                dirty = 0;
            if (r == 0)
                app_say("SAVED", sound.name);
            else if (r > 0)                           /* SAVE again writes both */
                app_say("SAVED", "NOT FOR STARTUP");
            else
                app_say("SAVE", "FAILED");
        } else {
            page_button(k);
        }
    }
    if ((e = plat_enc(EN_PRESET)) != 0) {             /* PRESET: the next or the last sound */
        sound_pick((uint32_t)(set.preset + DK_PRESETS + (e > 0 ? 1 : -1)) % DK_PRESETS);
        say_sound();
        ui.wave_redraw = 1;
    }
    if ((e = plat_enc(EN_SELECT)) != 0)
        page_step(e > 0 ? 1 : -1);
    (void)plat_enc(EN_ALGO);
    for (k = 0; k < 4u; k++) {                        /* K1..K4: the page's values */
        const value_t *v;
        char t[24];
        if ((e = plat_enc((int)(EN_K1 + k))) == 0)
            continue;
        if (ui.page == HOME || (v = &PAGES[ui.page].v[k])->kind == V_NONE)
            continue;
        value_turn(v, e);
        ui.touched = (uint8_t)k;
        ui.touched_at = plat_ms();
        ui.redraw = 1;
        ui.wave_redraw = 1;
        if (ann_on()) {
            value_text(v, t);
            ann_say(v->label, t, ANN_NOW);
        }
    }
    if (keys != ui.keys || btn != ui.btn)
        ui.redraw = 1;
    ui.keys = keys;
    ui.btn = btn;
    plat_glow(1);
    plat_leds(btn | (dirty ? 1u << B_SAVE : 0u), keys);
}

void app_input_only(void) { input(); }

/* ------------------------------------------------------------------ drawing --- */
/* the header: the sound's number and name (or a message), the voices playing */
static void draw_header(void)
{
    char t[24];
    uint32_t now = plat_ms();
    cv_begin(240, 32, C_BLACK);
    if (now < ui.msg_until) {
        int32_t x = cv_text(8, 6, &FONT_B, ui.msg[0], C_WHITE);
        cv_text(x + 8, 6, &FONT_B, ui.msg[1], C_HI);
    } else {
        int32_t x;
        int_text(set.preset + 1, t);
        x = cv_text(8, 6, &FONT_B, t, C_GRAY);
        x = cv_text(x + 8, 6, &FONT_B, sound.name, dirty ? C_WHITE : C_HI);
        (void)x;
    }
    {                                                 /* the render's share of its time */
        uint32_t cpu = plat_cpu_pct();
        char *e = t;
        int_text((int32_t)cpu, t);
        while (*e)
            e++;
        e[0] = '%';
        e[1] = 0;
        /* right-aligned: measured by drawing it beyond the canvas, which clips it away */
        int32_t w = cv_text(1000, 4, &FONT_XS, t, C_GRAY) - 1000, x = 236 - w;
        cv_text(x - 24, 4, &FONT_XS, "CPU", C_DIM);
        cv_text(x, 4, &FONT_XS, t, cpu >= 80u ? C_WHITE : C_GRAY);
    }
    {                                                 /* a dot a voice, lit while it plays */
        int i;
        for (i = 0; i < DK_VOICES; i++)
            cv_rect(232 - (DK_VOICES - 1 - i) * 7, 24, 5, 3, eng.v[i].active ? C_HI : C_LINE);
    }
    cv_blit(0, 0);
}

static void draw_cell(int32_t x, int32_t y, const value_t *v, int lit)
{
    char t[24];
    int32_t w;
    float s;
    if (v->kind == V_NONE)
        return;
    value_text(v, t);
    cv_text(x, y, &FONT_XS, v->label, lit ? C_WHITE : C_GRAY);
    cv_text(x, y + 14, &FONT_S, t, lit ? C_WHITE : C_HI);
    s = fm_clampf(value_share(v), 0.0f, 1.0f);
    w = (int32_t)(s * 108.0f + 0.5f);
    cv_rect(x, y + 36, 108, 3, C_LINE);
    if (v->lo < 0.0f && !choices(v->kind)) {          /* a value either side of 0: from the middle */
        int32_t mid = 54;
        if (w >= mid)
            cv_rect(x + mid, y + 36, w - mid, 3, lit ? C_WHITE : C_HI);
        else
            cv_rect(x + w, y + 36, mid - w, 3, lit ? C_WHITE : C_HI);
    } else {
        cv_rect(x, y + 36, w, 3, lit ? C_WHITE : C_HI);
    }
}

/* the main area: the page's four values, or on HOME the sound at a glance */
static void draw_main(void)
{
    uint32_t now = plat_ms();
    cv_begin(240, 100, C_BLACK);
    if (ui.page == HOME) {
        char t[40];
        t[0] = 0;
        text_cat(t, DK_TABLE_NAME[sound.osc[0].table]);
        if (sound.osc[1].level > 0.0f) {
            text_cat(t, " + ");
            text_cat(t, DK_TABLE_NAME[sound.osc[1].table]);
        }
        cv_text(8, 4, &FONT_XS, "OSCILLATORS", C_GRAY);
        cv_text(8, 18, &FONT_S, t, C_HI);
        cv_text(8, 44, &FONT_XS, "FILTER", C_GRAY);
        cv_text(8, 58, &FONT_S, FILTER_NAME[sound.filter], C_HI);
        cv_text(124, 44, &FONT_XS, "VOICE", C_GRAY);
        cv_text(124, 58, &FONT_S, MODE_NAME[sound.mode], C_HI);
        cv_text(8, 84, &FONT_XS, "PRESET: SOUND   SELECT: PAGE", C_DIM);
    } else {
        const page_t *p = &PAGES[ui.page];
        int lit_any = ui.touched_at && now - ui.touched_at < 600u;
        uint32_t k;
        cv_text(8, 2, &FONT_XS, p->title, C_WHITE);
        for (k = 0; k < 4u; k++)
            draw_cell(8 + (int32_t)(k & 1u) * 120, 16 + (int32_t)(k >> 1) * 42, &p->v[k], lit_any && ui.touched == k);
    }
    cv_blit(0, 34);
}

/* the bottom: the two oscillators' waves where Position has them */
static void draw_waves(void)
{
    uint32_t o;
    cv_begin(240, 100, C_BLACK);
    for (o = 0; o < 2u; o++) {
        const dk_osc_patch *p = &sound.osc[o];
        int32_t x0 = 8 + (int32_t)o * 120, prev = 0, i;
        float fpos = fm_clampf(p->pos, 0.0f, 1.0f) * (float)(DK_FRAMES - 1);
        int f = (int)fpos;
        float mix;
        if (f > DK_FRAMES - 2)
            f = DK_FRAMES - 2;
        mix = fpos - (float)f;
        cv_rect(x0, 50, 104, 1, C_LINE);
        cv_text(x0, 2, &FONT_XS, o ? "OSC 2" : "OSC 1", C_GRAY);
        if (p->level <= 0.0f)
            continue;
        for (i = 0; i < 104; i++) {
            int s = i * DK_SIZE / 104;
            float a = DK_WAVES[p->table][f][0][s], b = DK_WAVES[p->table][f + 1][0][s];
            int32_t y = 50 - (int32_t)((a + (b - a) * mix) * (34.0f / 32767.0f));
            if (i)
                cv_line(x0 + i - 1, prev, x0 + i, y, C_HI);
            prev = y;
        }
    }
    cv_blit(0, 136);
}

static void speak(void)                               /* a screen reader that has just come hears the page */
{
    if (ann_on() && ann_where())
        say_page();
    ann_tick(plat_ms());
}

void app_ui_init(void)
{
    touch_on(1);
    palette_set(2);                                   /* CYAN: closest to Donkey's teal */
    lcd_fill(0, 0, 240, 240, C_BLACK);
    ui.page = HOME;
    ui.redraw = ui.wave_redraw = 1;
}

/* the render ran out of time: one voice fades out (fm1-base calls this where the render runs) */
void app_overload(void) { dk_shed(&eng); }

void app_frame(void)
{
    static uint32_t last_voices, last_cpu, lit_until;
    uint32_t now = plat_ms(), voices = 0, i;
    input();
    speak();
    for (i = 0; i < DK_VOICES; i++)
        voices |= (uint32_t)eng.v[i].active << i;
    if (voices != last_voices || plat_cpu_pct() != last_cpu || (ui.msg_until && now >= ui.msg_until)) {
        last_voices = voices;
        last_cpu = plat_cpu_pct();
        if (now >= ui.msg_until)
            ui.msg_until = 0;
        draw_header();
    }
    if (ui.touched_at && now - ui.touched_at < 700u)
        lit_until = ui.touched_at + 600u;
    if (lit_until && now >= lit_until) {
        lit_until = 0;
        ui.redraw = 1;
    }
    if (ui.redraw) {
        ui.redraw = 0;
        draw_header();
        draw_main();
    }
    if (ui.wave_redraw) {
        ui.wave_redraw = 0;
        draw_waves();
    }
}

#ifdef PLAT_HOST
int app_expect(const char *what, int *got)
{
    if (!strcmp(what, "preset"))
        *got = set.preset;
    else if (!strcmp(what, "octave"))
        *got = set.octave;
    else if (!strcmp(what, "page"))
        *got = ui.page == HOME ? -1 : ui.page;
    else if (!strcmp(what, "voices"))
        *got = dk_voices_playing(&eng);
    else if (!strcmp(what, "dirty"))
        *got = dirty;
    else if (!strcmp(what, "saved"))
        *got = mine.saved;
    else
        return 0;
    return 1;
}
#endif
