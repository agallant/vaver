/* SPDX-License-Identifier: BSD-3-Clause */
/* The factory sounds: Donkey's own presets (https://github.com/agallant/donkey, src/presets),
 * redone for this engine's two oscillators, one filter and four mod slots. Names keep Donkey's
 * where the sound does. */
#include "donkey.h"

/* the tables (tables.c's order) */
enum { ANALOG, PULSE, SWEEP, FORMANT, ORGAN, FOLD, BRASS, DIGITAL };
/* the Analog table's positions */
#define SINE 0.0f
#define TRI 0.25f
#define SAW 0.5f
#define SQUARE 0.75f

#define OSC(t, p, st, c, lv) {(t), (p), (st), (c), (lv)}
#define ENV(a_, d_, s_, r_) {(a_), (d_), (s_), (r_)}
#define LFO(sh, hz) {(sh), (hz)}
#define SLOT(s_, d_, amt) {(s_), (d_), (amt)}
#define OFF OSC(ANALOG, 0.0f, 0.0f, 0.0f, 0.0f)

const dk_patch DK_PRESET[DK_PRESETS] = {
    {.name = "INIT", .osc = {OSC(ANALOG, SAW, 0, 0, 0.8f), OFF}, .filter = DK_FILT_LP12, .cutoff = 12000.0f,
     .res = 0.1f, .amp = ENV(0.002f, 0.3f, 1.0f, 0.2f), .mod = ENV(0.001f, 0.4f, 0.0f, 0.3f),
     .lfo = {LFO(DK_LFO_SINE, 5.0f), LFO(DK_LFO_TRI, 0.3f)},
     .slot = {SLOT(DK_SRC_WHEEL, DK_DST_CUTOFF, -0.4f), SLOT(DK_SRC_PRESSURE, DK_DST_PITCH, 0.0f)},
     .vel_amp = 0.5f, .spread = 0.2f, .volume = 0.67f},

    {.name = "DONKEY BASS", .osc = {OSC(ANALOG, SAW, 0, 0, 1.0f), OSC(ANALOG, SQUARE, -12, 0, 0.7f)},
     .filter = DK_FILT_LP24, .cutoff = 260.0f, .res = 0.35f, .drive = 0.4f, .env_amt = 4.2f, .keytrack = 0.3f,
     .amp = ENV(0.001f, 0.5f, 0.75f, 0.1f), .mod = ENV(0.001f, 0.28f, 0.12f, 0.2f),
     .lfo = {LFO(DK_LFO_SINE, 5.0f), LFO(DK_LFO_TRI, 0.3f)},
     .slot = {SLOT(DK_SRC_VEL, DK_DST_CUTOFF, 0.25f), SLOT(DK_SRC_WHEEL, DK_DST_CUTOFF, 0.3f)},
     .mode = DK_LEGATO, .glide = 0.03f, .vel_amp = 0.4f, .volume = 1.0f},

    {.name = "RUBBER SUB", .osc = {OSC(ANALOG, SINE, -12, 0, 0.85f), OSC(FOLD, 0.2f, 0, 0, 0.45f)},
     .filter = DK_FILT_LP12, .cutoff = 900.0f, .res = 0.1f, .amp = ENV(0.002f, 0.3f, 1.0f, 0.08f),
     .mod = ENV(0.001f, 0.35f, 0.0f, 0.1f), .lfo = {LFO(DK_LFO_SINE, 5.0f), LFO(DK_LFO_TRI, 0.3f)},
     .slot = {SLOT(DK_SRC_ENV2, DK_DST_OSC2_POS, 0.55f), SLOT(DK_SRC_WHEEL, DK_DST_OSC2_POS, 0.6f)},
     .mode = DK_MONO, .vel_amp = 0.3f, .volume = 0.78f},

    {.name = "ACID MULE", .osc = {OSC(ANALOG, SAW, 0, 0, 1.0f), OFF}, .filter = DK_FILT_LP24, .cutoff = 180.0f,
     .res = 0.78f, .drive = 0.5f, .env_amt = 5.5f, .amp = ENV(0.001f, 0.3f, 0.6f, 0.06f),
     .mod = ENV(0.001f, 0.2f, 0.0f, 0.1f), .lfo = {LFO(DK_LFO_SINE, 5.0f), LFO(DK_LFO_TRI, 0.3f)},
     .slot = {SLOT(DK_SRC_VEL, DK_DST_CUTOFF, 0.2f), SLOT(DK_SRC_WHEEL, DK_DST_CUTOFF, 0.4f),
              SLOT(DK_SRC_PRESSURE, DK_DST_RES, 0.2f)},
     .mode = DK_LEGATO, .glide = 0.06f, .vel_amp = 0.3f, .delay_mix = 0.2f, .delay_time = 0.28f,
     .delay_fb = 0.35f, .volume = 1.0f},

    {.name = "REESE TUNNEL", .osc = {OSC(ANALOG, SAW, -12, -9, 0.66f), OSC(ANALOG, SAW, -12, 9, 0.66f)},
     .filter = DK_FILT_LP24, .cutoff = 650.0f, .res = 0.22f, .drive = 0.3f, .amp = ENV(0.002f, 0.3f, 1.0f, 0.15f),
     .mod = ENV(0.001f, 0.4f, 0.0f, 0.3f), .lfo = {LFO(DK_LFO_SINE, 0.25f), LFO(DK_LFO_TRI, 0.3f)},
     .slot = {SLOT(DK_SRC_LFO1, DK_DST_CUTOFF, 0.08f), SLOT(DK_SRC_WHEEL, DK_DST_CUTOFF, 0.35f)},
     .mode = DK_LEGATO, .vel_amp = 0.2f, .chorus = 0.35f, .volume = 1.0f},

    {.name = "VOWEL LEAD", .osc = {OSC(FORMANT, 0.1f, 0, -6, 1.0f), OSC(FORMANT, 0.1f, 0, 6, 0.9f)},
     .filter = DK_FILT_LP12, .cutoff = 7000.0f, .res = 0.1f, .amp = ENV(0.01f, 0.3f, 0.9f, 0.3f),
     .mod = ENV(0.001f, 0.4f, 0.0f, 0.3f), .lfo = {LFO(DK_LFO_TRI, 0.35f), LFO(DK_LFO_SINE, 5.2f)},
     .slot = {SLOT(DK_SRC_LFO1, DK_DST_OSC1_POS, 0.45f), SLOT(DK_SRC_LFO1, DK_DST_OSC2_POS, 0.4f),
              SLOT(DK_SRC_WHEEL, DK_DST_OSC1_POS, 0.5f), SLOT(DK_SRC_PRESSURE, DK_DST_PITCH, 0.012f)},
     .mode = DK_LEGATO, .glide = 0.08f, .vel_amp = 0.3f, .chorus = 0.4f, .delay_mix = 0.2f,
     .delay_time = 0.42f, .delay_fb = 0.4f, .volume = 1.0f},

    {.name = "GLASS BELLS", .osc = {OSC(SWEEP, 0.9f, 0, 0, 0.6f), OSC(ANALOG, SINE, 19, 0, 0.5f)},
     .filter = DK_FILT_LP12, .cutoff = 9000.0f, .res = 0.05f, .keytrack = 0.5f,
     .amp = ENV(0.001f, 1.8f, 0.0f, 1.4f), .mod = ENV(0.001f, 0.25f, 0.0f, 0.3f),
     .lfo = {LFO(DK_LFO_SINE, 4.5f), LFO(DK_LFO_TRI, 0.3f)},
     .slot = {SLOT(DK_SRC_ENV2, DK_DST_OSC1_POS, -0.5f), SLOT(DK_SRC_WHEEL, DK_DST_PITCH, 0.0f)},
     .vel_amp = 0.7f, .spread = 0.6f, .chorus = 0.3f, .delay_mix = 0.25f, .delay_time = 0.36f,
     .delay_fb = 0.45f, .volume = 1.0f},

    {.name = "TINE PIANO", .osc = {OSC(ANALOG, SINE, 0, 0, 0.8f), OSC(ANALOG, TRI, 26, 0, 0.2f)},
     .filter = DK_FILT_LP12, .cutoff = 6000.0f, .res = 0.0f, .amp = ENV(0.001f, 2.2f, 0.15f, 0.35f),
     .mod = ENV(0.001f, 0.12f, 0.0f, 0.2f), .lfo = {LFO(DK_LFO_SINE, 4.0f), LFO(DK_LFO_TRI, 0.3f)},
     .slot = {SLOT(DK_SRC_ENV2, DK_DST_AMP, 0.3f), SLOT(DK_SRC_WHEEL, DK_DST_PAN, 0.0f),
              SLOT(DK_SRC_LFO1, DK_DST_PAN, 0.25f)},
     .vel_amp = 0.8f, .spread = 0.3f, .chorus = 0.4f, .volume = 0.78f},

    {.name = "BARN ORGAN", .osc = {OSC(ORGAN, 0.6f, 0, 0, 0.8f), OFF}, .filter = DK_FILT_LP12, .cutoff = 16000.0f,
     .drive = 0.2f, .amp = ENV(0.003f, 0.1f, 1.0f, 0.06f), .mod = ENV(0.001f, 0.4f, 0.0f, 0.3f),
     .lfo = {LFO(DK_LFO_SINE, 6.0f), LFO(DK_LFO_TRI, 0.3f)},
     .slot = {SLOT(DK_SRC_WHEEL, DK_DST_OSC1_POS, 0.4f), SLOT(DK_SRC_LFO1, DK_DST_PITCH, 0.002f)},
     .vel_amp = 0.0f, .spread = 0.4f, .chorus = 0.5f, .volume = 0.64f},

    {.name = "SAVANNA PAD", .osc = {OSC(SWEEP, 0.45f, 0, -7, 0.6f), OSC(SWEEP, 0.3f, 12, 7, 0.4f)},
     .filter = DK_FILT_LP12, .cutoff = 2600.0f, .res = 0.12f, .amp = ENV(1.2f, 1.5f, 0.85f, 2.5f),
     .mod = ENV(1.0f, 2.0f, 0.5f, 2.0f), .lfo = {LFO(DK_LFO_SINE, 0.09f), LFO(DK_LFO_SH, 0.06f)},
     .slot = {SLOT(DK_SRC_LFO1, DK_DST_OSC1_POS, 0.25f), SLOT(DK_SRC_LFO2, DK_DST_OSC2_POS, 0.35f),
              SLOT(DK_SRC_WHEEL, DK_DST_CUTOFF, 0.35f), SLOT(DK_SRC_RANDOM, DK_DST_PAN, 0.5f)},
     .vel_amp = 0.3f, .spread = 0.9f, .chorus = 0.5f, .delay_mix = 0.25f, .delay_time = 0.55f,
     .delay_fb = 0.55f, .volume = 0.75f},

    {.name = "VOWEL CHOIR", .osc = {OSC(FORMANT, 0.3f, 0, -8, 0.6f), OSC(FORMANT, 0.5f, 0, 8, 0.5f)},
     .filter = DK_FILT_LP12, .cutoff = 5000.0f, .res = 0.05f, .amp = ENV(0.6f, 1.0f, 0.9f, 1.8f),
     .mod = ENV(0.8f, 1.5f, 0.6f, 1.5f), .lfo = {LFO(DK_LFO_TRI, 0.15f), LFO(DK_LFO_SINE, 5.0f)},
     .slot = {SLOT(DK_SRC_LFO1, DK_DST_OSC1_POS, 0.3f), SLOT(DK_SRC_LFO1, DK_DST_OSC2_POS, -0.3f),
              SLOT(DK_SRC_WHEEL, DK_DST_OSC1_POS, 0.6f), SLOT(DK_SRC_LFO2, DK_DST_PITCH, 0.004f)},
     .vel_amp = 0.2f, .spread = 1.0f, .chorus = 0.6f, .delay_mix = 0.2f, .delay_time = 0.48f,
     .delay_fb = 0.5f, .volume = 1.0f},

    {.name = "DARK MATTER", .osc = {OSC(FOLD, 0.1f, -12, 0, 0.6f), OSC(DIGITAL, 0.3f, -5, 0, 0.35f)},
     .noise = 0.1f, .filter = DK_FILT_LP24, .cutoff = 900.0f, .res = 0.45f, .drive = 0.3f,
     .amp = ENV(1.5f, 2.0f, 0.8f, 3.0f), .mod = ENV(2.0f, 3.0f, 0.4f, 3.0f),
     .lfo = {LFO(DK_LFO_SINE, 0.05f), LFO(DK_LFO_SH, 0.4f)}, .env_amt = 2.0f,
     .slot = {SLOT(DK_SRC_LFO1, DK_DST_OSC1_POS, 0.4f), SLOT(DK_SRC_LFO2, DK_DST_CUTOFF, 0.06f),
              SLOT(DK_SRC_WHEEL, DK_DST_OSC2_POS, 0.6f)},
     .vel_amp = 0.2f, .spread = 0.8f, .chorus = 0.4f, .delay_mix = 0.3f, .delay_time = 0.7f,
     .delay_fb = 0.5f, .volume = 0.53f},

    {.name = "PLUCK MULE", .osc = {OSC(ANALOG, SAW, 0, -4, 1.0f), OSC(PULSE, 0.4f, 12, 4, 0.6f)},
     .filter = DK_FILT_LP12, .cutoff = 300.0f, .res = 0.3f, .env_amt = 5.0f, .keytrack = 0.5f,
     .amp = ENV(0.001f, 0.6f, 0.0f, 0.35f), .mod = ENV(0.001f, 0.22f, 0.0f, 0.2f),
     .lfo = {LFO(DK_LFO_SINE, 5.0f), LFO(DK_LFO_TRI, 0.3f)},
     .slot = {SLOT(DK_SRC_VEL, DK_DST_CUTOFF, 0.25f), SLOT(DK_SRC_WHEEL, DK_DST_RES, 0.4f)},
     .vel_amp = 0.6f, .spread = 0.5f, .chorus = 0.25f, .delay_mix = 0.25f, .delay_time = 0.32f,
     .delay_fb = 0.4f, .volume = 1.0f},

    {.name = "DIGI PLUCK", .osc = {OSC(DIGITAL, 0.2f, 0, 0, 1.0f), OSC(ANALOG, SQUARE, 12, 0, 0.5f)},
     .filter = DK_FILT_LP12, .cutoff = 600.0f, .res = 0.35f, .env_amt = 4.0f, .keytrack = 0.7f,
     .amp = ENV(0.001f, 0.4f, 0.0f, 0.25f), .mod = ENV(0.001f, 0.15f, 0.0f, 0.15f),
     .lfo = {LFO(DK_LFO_SINE, 5.0f), LFO(DK_LFO_TRI, 0.3f)},
     .slot = {SLOT(DK_SRC_ENV2, DK_DST_OSC1_POS, 0.5f), SLOT(DK_SRC_WHEEL, DK_DST_OSC1_POS, 0.5f)},
     .vel_amp = 0.6f, .spread = 0.5f, .delay_mix = 0.3f, .delay_time = 0.21f, .delay_fb = 0.45f,
     .volume = 1.0f},

    {.name = "BRASS SECTION", .osc = {OSC(BRASS, 0.3f, 0, -5, 0.6f), OSC(BRASS, 0.3f, 0, 5, 0.5f)},
     .filter = DK_FILT_LP12, .cutoff = 1200.0f, .res = 0.1f, .env_amt = 2.5f, .keytrack = 0.4f,
     .amp = ENV(0.04f, 0.4f, 0.85f, 0.25f), .mod = ENV(0.06f, 0.5f, 0.4f, 0.3f),
     .lfo = {LFO(DK_LFO_SINE, 5.5f), LFO(DK_LFO_TRI, 0.3f)},
     .slot = {SLOT(DK_SRC_ENV2, DK_DST_OSC1_POS, 0.5f), SLOT(DK_SRC_ENV2, DK_DST_OSC2_POS, 0.5f),
              SLOT(DK_SRC_VEL, DK_DST_CUTOFF, 0.2f), SLOT(DK_SRC_WHEEL, DK_DST_PITCH, 0.006f)},
     .vel_amp = 0.5f, .spread = 0.6f, .chorus = 0.3f, .volume = 1.0f},

    {.name = "WOBBLE HOOVES", .osc = {OSC(ANALOG, SAW, -12, 0, 0.7f), OSC(ANALOG, SQUARE, -12, 7, 0.5f)},
     .filter = DK_FILT_LP24, .cutoff = 400.0f, .res = 0.55f, .drive = 0.5f,
     .amp = ENV(0.002f, 0.3f, 1.0f, 0.1f), .mod = ENV(0.001f, 0.4f, 0.0f, 0.3f),
     .lfo = {LFO(DK_LFO_SINE, 3.0f), LFO(DK_LFO_TRI, 0.3f)},
     .slot = {SLOT(DK_SRC_LFO1, DK_DST_CUTOFF, 0.45f), SLOT(DK_SRC_WHEEL, DK_DST_LFO1_RATE, 0.6f)},
     .mode = DK_LEGATO, .glide = 0.04f, .vel_amp = 0.2f, .volume = 0.98f},
};
