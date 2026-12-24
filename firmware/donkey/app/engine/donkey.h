/* SPDX-License-Identifier: BSD-3-Clause */
/* The Donkey firmware's sound engine: a small polyphonic wavetable synth after Donkey
 * (https://github.com/agallant/donkey), cut down to what the FM-1 can play. It is plain C99 with no
 * libc and no platform calls, so it runs the same in the firmware and in the host tests.
 *
 * Per voice: two wavetable oscillators (Donkey's tables, morphed by Position) and noise, a state-variable
 * filter (LP 12 / LP 24 / BP / HP / notch) with drive, key tracking and its own envelope amount, an amp
 * envelope and a mod envelope. Shared: two LFOs, a four-slot mod matrix, glide, and a stereo chorus and
 * ping-pong delay after the voices.
 *
 * Threading: dk_render runs in the audio interrupt. dk_note_on / dk_note_off / dk_midi / dk_set may be
 * called from the same context between blocks; the firmware queues its input and hands it over at the
 * start of a block, so nothing here locks. */
#pragma once
#include <stdint.h>

#define DK_VOICES 8
#define DK_CONTROL 16                 /* samples per control step: envelopes, LFOs and the matrix */
#define DK_SLOTS 4                    /* mod matrix slots */

enum { DK_FILT_LP12, DK_FILT_LP24, DK_FILT_BP, DK_FILT_HP, DK_FILT_NOTCH, DK_FILT_TYPES };
enum { DK_LFO_SINE, DK_LFO_TRI, DK_LFO_SAW, DK_LFO_SQUARE, DK_LFO_SH, DK_LFO_SHAPES };
enum { DK_POLY, DK_MONO, DK_LEGATO, DK_MODES };

/* mod sources and targets */
enum { DK_SRC_NONE, DK_SRC_ENV2, DK_SRC_LFO1, DK_SRC_LFO2, DK_SRC_VEL, DK_SRC_KEY, DK_SRC_WHEEL,
       DK_SRC_PRESSURE, DK_SRC_RANDOM, DK_SOURCES };
enum { DK_DST_NONE, DK_DST_PITCH, DK_DST_OSC1_POS, DK_DST_OSC2_POS, DK_DST_OSC2_PITCH, DK_DST_CUTOFF,
       DK_DST_RES, DK_DST_AMP, DK_DST_PAN, DK_DST_LFO1_RATE, DK_TARGETS };

typedef struct {
    uint8_t table;                    /* 0 .. DK_TABLES-1 */
    float pos;                        /* 0..1: the frame Position morphs to */
    float semis;                      /* -24 .. 24 */
    float cents;                      /* -100 .. 100 */
    float level;                      /* 0..1 */
} dk_osc_patch;

typedef struct { float a, d, s, r; } dk_env_patch;   /* seconds, level 0..1, seconds */

typedef struct {
    uint8_t shape;                    /* DK_LFO_* */
    float rate;                       /* Hz */
} dk_lfo_patch;

typedef struct {
    uint8_t src, dst;                 /* DK_SRC_*, DK_DST_* */
    float amount;                     /* -1..1 of the target's range */
} dk_slot;

typedef struct {
    char name[16];
    dk_osc_patch osc[2];
    float noise;                      /* 0..1 */
    uint8_t filter;                   /* DK_FILT_* */
    float cutoff;                     /* Hz */
    float res;                        /* 0..1 */
    float drive;                      /* 0..1 */
    float env_amt;                    /* octaves the mod envelope moves the cutoff: -6 .. 6 */
    float keytrack;                   /* 0..1 */
    dk_env_patch amp, mod;
    dk_lfo_patch lfo[2];
    dk_slot slot[DK_SLOTS];
    uint8_t mode;                     /* DK_POLY, DK_MONO, DK_LEGATO */
    float glide;                      /* seconds */
    float vel_amp;                    /* 0..1: how much velocity sets the level */
    float spread;                     /* 0..1: voices panned apart */
    float chorus;                     /* 0..1: mix */
    float delay_mix, delay_time, delay_fb;   /* 0..1, seconds, 0..0.95 */
    float volume;                     /* 0..1 */
} dk_patch;

typedef struct {
    float level, target, coef;
    uint8_t stage;                    /* 0 off, 1 attack, 2 decay, 3 sustain, 4 release, 5 shed (a fast fade) */
} dk_env;

typedef struct {
    uint8_t active, held, sustained;
    int8_t note;                      /* MIDI note, -1 none */
    uint32_t age;                     /* when it started: the oldest is stolen first */
    float vel, pitch, glide_from, random, pan;
    float phase[2];
    float s1[2], s2[2];               /* filter state: two SVF stages */
    float amp_now;                    /* the amp envelope as the last sample played it */
    dk_env amp, mod;
} dk_voice;

typedef struct {
    float sr;
    dk_patch p;
    dk_voice v[DK_VOICES];
    uint32_t clock;                   /* note-ons so far */
    uint32_t noise;                   /* the noise generator's state */
    float lfo_phase[2], lfo_value[2], lfo_held[2];
    float wheel, pressure, bend;      /* 0..1, 0..1, -1..1 */
    uint8_t sustain;
    int8_t stack[16];                 /* held notes, oldest first (mono and legato) */
    uint8_t nstack;
    /* the effects' memory, from dk_init's pool */
    int16_t *dl, *dr;                 /* the delay's two lines */
    uint32_t dlen, dpos;
    float *cl, *cr;                   /* the chorus's lines */
    uint32_t clen, cpos;
    float chorus_phase;
    float lp_l, lp_r;                 /* the delay's damping */
} dk_engine;

/* The pool bytes dk_init wants for its effects at full size; a smaller pool gets a shorter delay. */
#define DK_POOL_BYTES (2u * 32768u * sizeof(int16_t) + 2u * 1024u * sizeof(float))

void dk_init(dk_engine *e, float sample_rate, void *pool, uint32_t pool_bytes);
void dk_load(dk_engine *e, const dk_patch *p);     /* a new sound; held notes go on with it (a new voice mode releases them) */
void dk_note_on(dk_engine *e, int note, int velocity);
void dk_note_off(dk_engine *e, int note);
void dk_midi(dk_engine *e, uint8_t status, uint8_t d1, uint8_t d2);   /* one message, any channel */
void dk_panic(dk_engine *e);                       /* silence now */
void dk_render(dk_engine *e, float *left, float *right, uint32_t frames);   /* adds nothing: writes */
int dk_voices_playing(const dk_engine *e);
int dk_shed(dk_engine *e);                         /* fade one voice out fast (the oldest released, else the
                                                    * oldest): for a render that runs out of time; 0 if none */

/* the presets (presets.c) */
#define DK_PRESETS 16
extern const dk_patch DK_PRESET[DK_PRESETS];
