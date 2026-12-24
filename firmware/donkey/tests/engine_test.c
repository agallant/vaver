/* SPDX-License-Identifier: BSD-3-Clause */
/* The sound engine's checks, run on the computer (tests/run.sh). The engine is plain C99, so what
 * passes here is what the firmware computes (built with -ffp-contract=off, as the FM-1 has no fused
 * multiply-add). */
#include <math.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <time.h>

#include "../app/engine/donkey.h"
#include "../app/engine/tables.h"

#define SR 44100.0f
static int failures, checks;

#define CHECK(cond, ...)                                                    \
    do {                                                                    \
        checks++;                                                           \
        if (!(cond)) {                                                      \
            failures++;                                                     \
            printf("FAIL %s:%d: ", __FILE__, __LINE__);                     \
            printf(__VA_ARGS__);                                            \
            printf("\n");                                                   \
        }                                                                   \
    } while (0)

static dk_engine eng;
static unsigned char pool[DK_POOL_BYTES];
static float L[441000], R[441000];

typedef struct { double rms, peak; int finite; } level;

static level measure(const float *x, uint32_t n)
{
    level m = {0, 0, 1};
    for (uint32_t i = 0; i < n; i++) {
        if (!isfinite(x[i]))
            m.finite = 0;
        m.rms += (double)x[i] * x[i];
        if (fabs(x[i]) > m.peak)
            m.peak = fabs(x[i]);
    }
    m.rms = sqrt(m.rms / (n ? n : 1));
    return m;
}

static void render(uint32_t n)        /* in blocks of the firmware's size */
{
    for (uint32_t done = 0; done < n; done += 256)
        dk_render(&eng, L + done, R + done, n - done < 256 ? n - done : 256);
}

static int upward_crossings(const float *x, uint32_t n)
{
    int c = 0;
    for (uint32_t i = 1; i < n; i++)
        if (x[i - 1] < 0.0f && x[i] >= 0.0f)
            c++;
    return c;
}

/* a plain sine through an open filter, nothing after it */
static dk_patch plain(void)
{
    dk_patch p = DK_PRESET[0];
    p.osc[0].table = 0;
    p.osc[0].pos = 0.0f;
    p.osc[1].level = 0.0f;
    p.cutoff = 20000.0f;
    p.res = 0.0f;
    p.drive = 0.0f;
    p.env_amt = 0.0f;
    p.keytrack = 0.0f;
    p.chorus = p.delay_mix = 0.0f;
    p.spread = 0.0f;
    memset(p.slot, 0, sizeof p.slot);
    p.amp.a = 0.001f;
    p.amp.s = 1.0f;
    p.amp.r = 0.05f;
    return p;
}

static void fresh(const dk_patch *p)
{
    dk_init(&eng, SR, pool, sizeof pool);
    dk_load(&eng, p);
}

static void test_silence(void)
{
    level m;
    fresh(&DK_PRESET[0]);
    render(44100);
    m = measure(L, 44100);
    CHECK(m.peak == 0.0, "no notes, no sound (peak %g)", m.peak);
}

static void test_pitch(void)
{
    dk_patch p = plain();
    int c;
    fresh(&p);
    dk_note_on(&eng, 69, 100);
    render(44100);
    c = upward_crossings(L + 4410, 44100 - 4410);   /* 0.9 s of A4 after the attack */
    CHECK(c >= 394 && c <= 398, "A4 plays 440 Hz: %d cycles in 0.9 s", c);
    dk_midi(&eng, 0xE0, 0x7F, 0x7F);                 /* the bend up: two semitones */
    render(44100);
    c = upward_crossings(L + 4410, 44100 - 4410);
    CHECK(c >= 442 && c <= 447, "bent up a tone plays 493.9 Hz: %d cycles in 0.9 s", c);
}

static void test_release(void)
{
    dk_patch p = plain();
    level m;
    fresh(&p);
    dk_note_on(&eng, 60, 100);
    render(4410);
    m = measure(L, 4410);
    CHECK(m.rms > 0.05, "a note sounds (rms %g)", m.rms);
    dk_note_off(&eng, 60);
    render(22050);                    /* 0.5 s: ten times the release */
    CHECK(dk_voices_playing(&eng) == 0, "the voice ends after its release (%d playing)", dk_voices_playing(&eng));
    render(4410);
    m = measure(L, 4410);
    CHECK(m.peak == 0.0, "silence after the release (peak %g)", m.peak);
}

static double brightness(const dk_patch *p, int note)   /* the share of the energy in the first difference */
{
    level a, d;
    static float diff[44100];
    fresh(p);
    dk_note_on(&eng, note, 100);
    render(44100);
    for (int i = 1; i < 44100; i++)
        diff[i] = L[i] - L[i - 1];
    diff[0] = 0.0f;
    a = measure(L + 4410, 39690);
    d = measure(diff + 4410, 39690);
    return d.rms / (a.rms > 0 ? a.rms : 1);
}

static void test_filter(void)
{
    dk_patch p = plain();
    double open, closed;
    p.osc[0].pos = 0.5f;              /* a saw */
    open = brightness(&p, 48);
    p.cutoff = 400.0f;
    closed = brightness(&p, 48);
    CHECK(closed < open * 0.5, "a low cutoff darkens the saw (%g, open %g)", closed, open);
    for (int t = 0; t < DK_FILT_TYPES; t++) {
        level m;
        p.filter = (uint8_t)t;
        p.cutoff = 1000.0f;
        p.res = 0.9f;
        fresh(&p);
        dk_note_on(&eng, 48, 127);
        render(44100);
        m = measure(L, 44100);
        CHECK(m.finite && m.peak <= 1.0 && m.rms > 0.001, "filter %d: stable and audible (rms %g, peak %g)", t,
              m.rms, m.peak);
    }
}

static void test_stealing(void)
{
    dk_patch p = plain();
    int found = 0;
    fresh(&p);
    for (int n = 0; n < DK_VOICES + 2; n++) {
        dk_note_on(&eng, 48 + n, 100);
        render(256);
    }
    CHECK(dk_voices_playing(&eng) == DK_VOICES, "every voice in use (%d)", dk_voices_playing(&eng));
    for (int i = 0; i < DK_VOICES; i++)
        found += eng.v[i].note == 48 + DK_VOICES + 1;
    CHECK(found == 1, "the newest note has a voice");
    for (int i = 0; i < DK_VOICES; i++)
        CHECK(eng.v[i].note != 48 && eng.v[i].note != 49, "the oldest notes were stolen (voice %d: %d)", i,
              eng.v[i].note);
}

static int has_note(int note)
{
    for (int i = 0; i < DK_VOICES; i++)
        if (eng.v[i].active && eng.v[i].note == note)
            return 1;
    return 0;
}

static void test_shed(void)
{
    dk_patch p = plain();
    level before;
    float jump = 0.0f;
    fresh(&p);
    for (int n = 0; n < DK_VOICES; n++)
        dk_note_on(&eng, 48 + n, 100);
    render(4410);
    dk_note_off(&eng, 52);            /* released, its tail still sounding */
    render(256);
    CHECK(dk_shed(&eng), "a voice to shed");
    render(256);
    CHECK(dk_voices_playing(&eng) == DK_VOICES - 1 && !has_note(52), "the released voice went first (%d playing)",
          dk_voices_playing(&eng));
    CHECK(dk_shed(&eng), "another to shed");
    render(256);
    CHECK(!has_note(48) && has_note(49), "then the oldest held");

    /* one note: the fade has no step in it */
    fresh(&p);
    dk_note_on(&eng, 48, 127);
    render(4410);
    before = measure(L, 4410);
    dk_shed(&eng);
    render(512);
    for (uint32_t i = 1; i < 512; i++)
        if (fabsf(L[i] - L[i - 1]) > jump)
            jump = fabsf(L[i] - L[i - 1]);
    CHECK(jump < 0.1 * before.peak, "the shed voice fades without a click (step %.4f of peak %.4f)", jump,
          before.peak);
    CHECK(dk_voices_playing(&eng) == 0 && !dk_shed(&eng), "silent within 12 ms, nothing more to shed");
}

static void test_mono(void)
{
    dk_patch p = plain();
    p.mode = DK_LEGATO;
    fresh(&p);
    dk_note_on(&eng, 60, 100);
    render(512);
    dk_note_on(&eng, 64, 100);
    render(512);
    CHECK(eng.v[0].note == 64 && dk_voices_playing(&eng) == 1, "legato: the last note plays, one voice");
    CHECK(eng.v[0].amp.stage != 1, "legato: no new attack");
    dk_note_off(&eng, 64);
    render(512);
    CHECK(eng.v[0].note == 60 && eng.v[0].held, "legato: back to the note still held (%d)", eng.v[0].note);
    dk_note_off(&eng, 60);
    render(22050);
    CHECK(dk_voices_playing(&eng) == 0, "legato: released");
}

static void test_mode_change(void)
{
    /* a chord, then a mono sound: letting go of the keys lets go of every voice */
    dk_patch p = plain(), mono = plain();
    mono.mode = DK_MONO;
    fresh(&p);
    dk_note_on(&eng, 60, 100);
    dk_note_on(&eng, 64, 100);
    render(512);
    dk_load(&eng, &mono);
    dk_note_off(&eng, 60);
    dk_note_off(&eng, 64);
    render(22050);
    CHECK(dk_voices_playing(&eng) == 0, "a new voice mode: the chord's voices end (%d playing)",
          dk_voices_playing(&eng));
    /* the same mode: a held note goes on with the new sound */
    dk_note_on(&eng, 60, 100);
    render(512);
    dk_load(&eng, &mono);
    render(4410);
    CHECK(eng.v[0].held && eng.v[0].note == 60, "the same voice mode: the held note goes on");
}

static void test_all_off(void)
{
    /* all notes off releases (a long release still sounds); all sound off silences within milliseconds */
    dk_patch p = plain();
    p.amp.r = 4.0f;
    fresh(&p);
    dk_note_on(&eng, 60, 100);
    dk_note_on(&eng, 67, 100);
    render(512);
    dk_midi(&eng, 0xB0, 123, 0);
    render(4410);
    CHECK(dk_voices_playing(&eng) == 2, "all notes off: the long releases still sound (%d playing)",
          dk_voices_playing(&eng));
    for (int i = 0; i < DK_VOICES; i++)
        if (eng.v[i].active)
            CHECK(!eng.v[i].held && !eng.v[i].sustained && eng.v[i].amp.stage == 4,
                  "all notes off: voice %d releasing (stage %d)", i, eng.v[i].amp.stage);
    /* with the pedal down, all notes off leaves the notes to the pedal */
    fresh(&p);
    dk_midi(&eng, 0xB0, 64, 127);
    dk_note_on(&eng, 60, 100);
    render(512);
    dk_midi(&eng, 0xB0, 123, 0);
    render(4410);
    CHECK(has_note(60) && eng.v[0].sustained && eng.v[0].amp.stage != 4, "all notes off: the pedal holds the note");
    dk_midi(&eng, 0xB0, 64, 0);
    render(512);
    CHECK(eng.v[0].amp.stage == 4, "all notes off: the note releases when the pedal lifts");
    dk_note_on(&eng, 60, 100);
    dk_note_on(&eng, 67, 100);
    render(512);
    dk_midi(&eng, 0xB0, 120, 0);
    render(1024);
    CHECK(dk_voices_playing(&eng) == 0, "all sound off: silent within 25 ms (%d playing)", dk_voices_playing(&eng));
    /* panic stops the delay's echoes too */
    p = plain();
    p.delay_mix = 1.0f;
    p.delay_fb = 0.9f;
    fresh(&p);
    dk_note_on(&eng, 60, 100);
    render(8820);
    dk_panic(&eng);
    render(44100);
    level m = measure(L, 44100);
    CHECK(m.peak == 0.0, "panic: no echo afterwards (peak %g)", m.peak);
}

static void test_sustain(void)
{
    dk_patch p = plain();
    fresh(&p);
    dk_midi(&eng, 0xB0, 64, 127);
    dk_note_on(&eng, 60, 100);
    render(512);
    dk_note_off(&eng, 60);
    render(22050);
    CHECK(dk_voices_playing(&eng) == 1, "the pedal holds a released note");
    dk_midi(&eng, 0xB0, 64, 0);
    render(22050);
    CHECK(dk_voices_playing(&eng) == 0, "lifting the pedal releases it");
}

static void test_presets(void)
{
    for (int i = 0; i < DK_PRESETS; i++) {
        const dk_patch *p = &DK_PRESET[i];
        level m;
        fresh(p);
        CHECK(p->name[0] != 0 && strlen(p->name) < sizeof p->name, "preset %d has a name", i);
        dk_note_on(&eng, 48, 110);
        dk_note_on(&eng, 55, 90);
        dk_note_on(&eng, 64, 70);
        render(88200);
        m = measure(L, 88200);
        CHECK(m.finite, "%s: finite", p->name);
        CHECK(m.peak <= 1.0, "%s: within full scale (peak %g)", p->name, m.peak);
        CHECK(m.rms < 0.6, "%s: not too loud (rms %g)", p->name, m.rms);
        {
            /* the loudest half second (a pluck has faded by the end, a pad has only begun): the
             * presets sit within a few dB of each other */
            double best = 0;
            for (uint32_t at = 0; at + 22050 <= 88200; at += 11025) {
                level w = measure(L + at, 22050);
                if (w.rms > best)
                    best = w.rms;
            }
            if (getenv("DK_LEVELS"))
                printf("%-14s %6.1f dB\n", p->name, 20.0 * log10(best));
            CHECK(best > 0.06 && best < 0.3, "%s: as loud as the others (rms %g, %.1f dB)", p->name, best,
                  20.0 * log10(best));
        }
        dk_midi(&eng, 0xB0, 1, 127);  /* the wheel up: whatever it moves stays sane */
        dk_midi(&eng, 0xD0, 127, 0);
        render(44100);
        m = measure(L, 44100);
        CHECK(m.finite && m.peak <= 1.0, "%s: sane with the wheel and pressure (peak %g)", p->name, m.peak);
        dk_note_off(&eng, 48);
        dk_note_off(&eng, 55);
        dk_note_off(&eng, 64);
        render(441000);               /* ten seconds, then ten more: the longest release and the delay's tail */
        CHECK(dk_voices_playing(&eng) == 0, "%s: every voice ends", p->name);
        render(441000);
        m = measure(L + 396900, 44100);
        CHECK(m.peak < 1e-3, "%s: quiet twenty seconds later (peak %g)", p->name, m.peak);
    }
}

static void test_tables(void)
{
    /* every frame comes close to full scale at its loudest level, no level clips (a clipped level has
       harmonics it shouldn't, which alias), and no level is empty */
    for (int t = 0; t < DK_TABLES; t++)
        for (int f = 0; f < DK_FRAMES; f++) {
            int peak = 0, any = 0;
            for (int l = 0; l < DK_LEVELS; l++)
                for (int i = 0; i < DK_SIZE; i++) {
                    int v = abs(DK_WAVES[t][f][l][i]);
                    if (v > peak)
                        peak = v;
                }
            for (int i = 0; i < DK_SIZE; i++)
                any |= DK_WAVES[t][f][DK_LEVELS - 1][i] != 0;
            CHECK(peak > 30000 && peak < 32767, "%s frame %d: normalised, unclipped (peak %d)", DK_TABLE_NAME[t], f,
                  peak);
            CHECK(any, "%s frame %d: its last level isn't empty", DK_TABLE_NAME[t], f);
        }
}

static void test_cost(void)
{
    /* a rough guide on this computer, not the FM-1: the time for a second of eight voices */
    dk_patch p = DK_PRESET[9];
    clock_t t0;
    double s;
    fresh(&p);
    for (int n = 0; n < DK_VOICES; n++)
        dk_note_on(&eng, 48 + 3 * n, 100);
    t0 = clock();
    render(441000);
    s = (double)(clock() - t0) / CLOCKS_PER_SEC / 10.0;
    printf("eight voices of %s: %.1f ms of this computer's time per second of sound\n", p.name, s * 1000.0);
}

int main(void)
{
    test_silence();
    test_pitch();
    test_release();
    test_filter();
    test_stealing();
    test_shed();
    test_mono();
    test_mode_change();
    test_all_off();
    test_sustain();
    test_presets();
    test_tables();
    test_cost();
    printf("%d checks, %d failed\n", checks, failures);
    return failures ? 1 : 0;
}
