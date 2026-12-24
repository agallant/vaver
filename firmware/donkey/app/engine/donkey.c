/* SPDX-License-Identifier: BSD-3-Clause */
/* The Donkey firmware's sound engine (donkey.h). The voices are worked out a control step
 * (DK_CONTROL samples) at a time: envelopes, LFOs, the matrix, pitch and the filter's coefficients
 * once a step, then only the oscillators, the filter and the gains per sample. */
#include "donkey.h"
#include "dk_math.h"
#include "tables.h"

#define LOG2E 1.44269504f
#define ENV_FLOOR 1e-4f               /* a release this quiet has ended */
#define DELAY_SCALE 16384.0f          /* the delay keeps samples as int16, +-2 at full scale */

/* ------------------------------------------------------------------ helpers --- */
static uint32_t rnd(dk_engine *e)    /* xorshift32 */
{
    uint32_t x = e->noise;
    x ^= x << 13;
    x ^= x >> 17;
    x ^= x << 5;
    return e->noise = x;
}
static float rnd_bipolar(dk_engine *e) { return (float)(int32_t)rnd(e) * (1.0f / 2147483648.0f); }

static void zero(void *p, uint32_t bytes)
{
    uint8_t *b = (uint8_t *)p;
    while (bytes--)
        *b++ = 0;
}

/* exp(-dt / tau) with tau = t / 4: a segment of t seconds gets within 2 % of its target */
static float seg_coef(float dt, float t)
{
    if (t < 0.0005f)
        return 0.0f;
    return dk_exp2f(-4.0f * dt / t * LOG2E);
}

/* --------------------------------------------------------------- envelopes --- */
typedef struct { float att, dec, rel; } env_rates;   /* attack step, decay and release factors */

static env_rates rates(const dk_env_patch *p, float dt)
{
    env_rates r;
    r.att = p->a < 0.0005f ? 2.0f : dt / p->a;
    r.dec = seg_coef(dt, p->d);
    r.rel = seg_coef(dt, p->r);
    return r;
}

static void env_start(dk_env *v) { v->stage = 1; }   /* the attack starts from where the level is */
static void env_release(dk_env *v)
{
    if (v->stage && v->stage < 4)
        v->stage = 4;
}

/* a shed voice falls by 12 dB a control step: silent in about 3 ms, too smooth to click */
#define SHED_FACTOR 0.25f

static float env_step(dk_env *v, const env_rates *r, float sustain)
{
    switch (v->stage) {
    case 1:
        v->level += r->att;
        if (v->level >= 1.0f) {
            v->level = 1.0f;
            v->stage = 2;
        }
        break;
    case 2:
        v->level = sustain + (v->level - sustain) * r->dec;
        if (dk_absf(v->level - sustain) < ENV_FLOOR) {
            v->level = sustain;
            v->stage = 3;
        }
        break;
    case 3:
        v->level = sustain;
        break;
    case 4:
    case 5:
        v->level *= v->stage == 5 ? SHED_FACTOR : r->rel;
        if (v->level < ENV_FLOOR) {
            v->level = 0.0f;
            v->stage = 0;
        }
        break;
    default:
        v->level = 0.0f;
    }
    return v->level;
}

/* -------------------------------------------------------------------- setup --- */
void dk_init(dk_engine *e, float sample_rate, void *pool, uint32_t pool_bytes)
{
    uint32_t chorus = 2u * 1024u * (uint32_t)sizeof(float), dlen;
    zero(e, sizeof *e);
    e->sr = sample_rate;
    e->noise = 0x2545F491u;
    for (int i = 0; i < DK_VOICES; i++)
        e->v[i].note = -1;
    if (pool && pool_bytes > chorus + 1024u) {
        e->cl = (float *)pool;
        e->cr = e->cl + 1024;
        e->clen = 1024;
        dlen = (pool_bytes - chorus) / (2u * (uint32_t)sizeof(int16_t));
        if (dlen > 32768u)
            dlen = 32768u;
        e->dl = (int16_t *)(e->cr + 1024);
        e->dr = e->dl + dlen;
        e->dlen = dlen;
        zero(pool, chorus + 2u * dlen * (uint32_t)sizeof(int16_t));
    }
    dk_load(e, &DK_PRESET[0]);
}

static void release_all(dk_engine *e)
{
    for (int i = 0; i < DK_VOICES; i++) {
        e->v[i].held = e->v[i].sustained = 0;
        env_release(&e->v[i].amp);
        env_release(&e->v[i].mod);
    }
    e->nstack = 0;
}

void dk_load(dk_engine *e, const dk_patch *p)
{
    uint8_t was = e->p.mode;
    e->p = *p;
    if (e->p.osc[0].table >= DK_TABLES)
        e->p.osc[0].table = 0;
    if (e->p.osc[1].table >= DK_TABLES)
        e->p.osc[1].table = 0;
    if (e->p.filter >= DK_FILT_TYPES)
        e->p.filter = DK_FILT_LP12;
    if (e->p.mode >= DK_MODES)
        e->p.mode = DK_POLY;
    if (e->p.mode != was)             /* poly's voices and mono's one don't carry over: release what sounds */
        release_all(e);
}

void dk_panic(dk_engine *e)
{
    for (int i = 0; i < DK_VOICES; i++) {
        dk_voice *v = &e->v[i];
        v->active = v->held = v->sustained = 0;
        v->note = -1;
        v->amp.stage = v->mod.stage = 0;
        v->amp.level = v->mod.level = v->amp_now = 0.0f;
        v->s1[0] = v->s1[1] = v->s2[0] = v->s2[1] = 0.0f;
    }
    e->nstack = 0;
    e->sustain = 0;
    e->lp_l = e->lp_r = 0.0f;
    if (e->dl) {
        zero(e->dl, 2u * e->dlen * (uint32_t)sizeof(int16_t));
        zero(e->cl, 2u * e->clen * (uint32_t)sizeof(float));
    }
}

int dk_voices_playing(const dk_engine *e)
{
    int n = 0;
    for (int i = 0; i < DK_VOICES; i++)
        n += e->v[i].active;
    return n;
}

int dk_shed(dk_engine *e)
{
    dk_voice *best = 0;
    for (int pass = 0; pass < 2 && !best; pass++)     /* the oldest released, else the oldest held */
        for (int i = 0; i < DK_VOICES; i++) {
            dk_voice *v = &e->v[i];
            if (!v->active || v->amp.stage == 5 || (pass == 0 && (v->held || v->sustained)))
                continue;
            if (!best || v->age < best->age)
                best = v;
        }
    if (!best)
        return 0;
    best->held = best->sustained = 0;
    best->amp.stage = 5;
    if (e->p.mode != DK_POLY)                         /* a mono voice's notes go with it */
        e->nstack = 0;
    return 1;
}

/* -------------------------------------------------------------------- notes --- */
static void voice_start(dk_engine *e, dk_voice *v, int note, float vel, int retrigger)
{
    int fresh = !v->active;
    v->glide_from = fresh || e->p.glide <= 0.0f ? (float)note : v->pitch;
    v->pitch = v->glide_from;
    v->note = (int8_t)note;
    v->vel = vel;
    v->active = v->held = 1;
    v->sustained = 0;
    v->age = ++e->clock;
    if (retrigger || fresh) {
        v->random = rnd_bipolar(e);
        env_start(&v->amp);
        env_start(&v->mod);
    }
    if (fresh) {                      /* a voice from silence starts its cycle at the top */
        v->phase[0] = v->phase[1] = 0.0f;
        v->s1[0] = v->s1[1] = v->s2[0] = v->s2[1] = 0.0f;
    }
    {
        /* spread: voices take turns left and right of the middle */
        int k = (int)(v - e->v);
        float side = (k & 1) ? 1.0f : -1.0f;
        v->pan = side * e->p.spread * (0.4f + 0.15f * (float)(k >> 1));
    }
}

static dk_voice *pick_voice(dk_engine *e, int note)
{
    dk_voice *best = 0;
    for (int i = 0; i < DK_VOICES; i++)           /* the same note again: its own voice */
        if (e->v[i].active && e->v[i].note == note)
            return &e->v[i];
    for (int i = 0; i < DK_VOICES; i++)           /* a free one */
        if (!e->v[i].active)
            return &e->v[i];
    for (int i = 0; i < DK_VOICES; i++)           /* the oldest of those released */
        if (!e->v[i].held && !e->v[i].sustained && (!best || e->v[i].age < best->age))
            best = &e->v[i];
    if (best)
        return best;
    for (int i = 0; i < DK_VOICES; i++)           /* the oldest */
        if (!best || e->v[i].age < best->age)
            best = &e->v[i];
    return best;
}

static void stack_remove(dk_engine *e, int note)
{
    int j = 0;
    for (int i = 0; i < e->nstack; i++)
        if (e->stack[i] != note)
            e->stack[j++] = e->stack[i];
    e->nstack = (uint8_t)j;
}

void dk_note_on(dk_engine *e, int note, int velocity)
{
    float vel;
    if (note < 0 || note > 127)
        return;
    if (velocity <= 0) {
        dk_note_off(e, note);
        return;
    }
    vel = (float)(velocity > 127 ? 127 : velocity) / 127.0f;
    if (e->p.mode == DK_POLY) {
        voice_start(e, pick_voice(e, note), note, vel, 1);
        return;
    }
    /* mono and legato: one voice, the last note held wins */
    stack_remove(e, note);
    if (e->nstack == sizeof e->stack)
        stack_remove(e, e->stack[0]);
    e->stack[e->nstack++] = (int8_t)note;
    {
        dk_voice *v = &e->v[0];
        int legato = e->p.mode == DK_LEGATO && v->active && v->held;
        voice_start(e, v, note, vel, !legato);
    }
}

void dk_note_off(dk_engine *e, int note)
{
    if (e->p.mode != DK_POLY) {
        dk_voice *v = &e->v[0];
        stack_remove(e, note);
        if (v->note != note || !v->active)
            return;
        if (e->nstack) {              /* back to the note still held: no new attack in legato */
            voice_start(e, v, e->stack[e->nstack - 1], v->vel, e->p.mode == DK_MONO);
            return;
        }
        if (e->sustain) {
            v->held = 0;
            v->sustained = 1;
            return;
        }
        v->held = 0;
        env_release(&v->amp);
        env_release(&v->mod);
        return;
    }
    for (int i = 0; i < DK_VOICES; i++) {
        dk_voice *v = &e->v[i];
        if (!v->active || !v->held || v->note != note)
            continue;
        v->held = 0;
        if (e->sustain) {
            v->sustained = 1;
        } else {
            env_release(&v->amp);
            env_release(&v->mod);
        }
    }
}

static void sustain_set(dk_engine *e, int on)
{
    e->sustain = (uint8_t)on;
    if (on)
        return;
    for (int i = 0; i < DK_VOICES; i++) {
        dk_voice *v = &e->v[i];
        if (v->sustained) {
            v->sustained = 0;
            env_release(&v->amp);
            env_release(&v->mod);
        }
    }
}

void dk_midi(dk_engine *e, uint8_t status, uint8_t d1, uint8_t d2)
{
    switch (status & 0xF0u) {
    case 0x90:
        dk_note_on(e, d1 & 0x7F, d2 & 0x7F);
        break;
    case 0x80:
        dk_note_off(e, d1 & 0x7F);
        break;
    case 0xB0:
        if (d1 == 1)
            e->wheel = (float)(d2 & 0x7F) / 127.0f;
        else if (d1 == 64)
            sustain_set(e, d2 >= 64);
        else if (d1 == 123) {              /* all notes off: as letting go of every key (the pedal still holds) */
            for (int i = 0; i < DK_VOICES; i++) {
                dk_voice *v = &e->v[i];
                if (!v->held)
                    continue;
                v->held = 0;
                if (e->sustain) {
                    v->sustained = 1;
                } else {
                    env_release(&v->amp);
                    env_release(&v->mod);
                }
            }
            e->nstack = 0;
        }
        else if (d1 == 120)                /* all sound off: a fast fade (a click-free cut) */
            while (dk_shed(e))
                ;
        break;
    case 0xD0:
        e->pressure = (float)(d1 & 0x7F) / 127.0f;
        break;
    case 0xA0:                         /* poly pressure: kept as one value, the latest key's */
        e->pressure = (float)(d2 & 0x7F) / 127.0f;
        break;
    case 0xE0:
        e->bend = (float)((int)((d2 & 0x7F) << 7 | (d1 & 0x7F)) - 8192) / 8192.0f;
        break;
    default:
        break;
    }
}

/* ------------------------------------------------------------------- render --- */
typedef struct {
    const int16_t *a, *b;             /* the two frames Position is between, at the note's level */
    float mix;                        /* b's share */
    float inc;                        /* phase per sample */
    float gain;
} osc_plan;

static void plan_osc(const dk_engine *e, osc_plan *o, const dk_osc_patch *p, float pitch, float pos, float sr)
{
    float hz = 440.0f * dk_semis(pitch - 69.0f), fpos, room;
    int level = 0, i;
    if (hz < 1.0f)
        hz = 1.0f;
    o->inc = hz / sr;
    if (o->inc > 0.49f)
        o->inc = 0.49f;
    room = 0.45f * sr / hz;            /* the harmonics that fit under Nyquist, with a little to spare */
    while (level < DK_LEVELS - 1 && (float)dk_level_harmonics(level) > room)
        level++;
    fpos = dk_clampf(pos, 0.0f, 1.0f) * (float)(DK_FRAMES - 1);
    i = (int)fpos;
    if (i > DK_FRAMES - 2)
        i = DK_FRAMES - 2;
    o->mix = fpos - (float)i;
    o->a = DK_WAVES[p->table][i][level];
    o->b = DK_WAVES[p->table][i + 1][level];
    o->gain = p->level * (1.0f / 32767.0f);
    (void)e;
}

static inline float read_osc(const osc_plan *o, float ph)
{
    float x = ph * (float)DK_SIZE, fr, va, vb;
    int i = (int)x;
    int j = (i + 1) & (DK_SIZE - 1);
    fr = x - (float)i;
    va = (float)o->a[i] + (float)(o->a[j] - o->a[i]) * fr;
    vb = (float)o->b[i] + (float)(o->b[j] - o->b[i]) * fr;
    return (va + (vb - va) * o->mix) * o->gain;
}

typedef struct { float a1, a2, a3, k; } svf_coefs;

static svf_coefs svf(float g, float k)
{
    svf_coefs c;
    c.k = k;
    c.a1 = 1.0f / (1.0f + g * (g + k));
    c.a2 = g * c.a1;
    c.a3 = g * c.a2;
    return c;
}

/* one TPT state-variable filter step: returns low, band through *bp */
static inline float svf_run(const svf_coefs *c, float *s1, float *s2, float x, float *bp)
{
    float v3 = x - *s2;
    float v1 = c->a1 * *s1 + c->a2 * v3;
    float v2 = *s2 + c->a2 * *s1 + c->a3 * v3;
    *s1 = 2.0f * v1 - *s1;
    *s2 = 2.0f * v2 - *s2;
    *bp = v1;
    return v2;
}

static float lfo_wave(int shape, float ph, float held)
{
    switch (shape) {
    case DK_LFO_TRI:
        return ph < 0.5f ? 4.0f * ph - 1.0f : 3.0f - 4.0f * ph;
    case DK_LFO_SAW:
        return 1.0f - 2.0f * ph;
    case DK_LFO_SQUARE:
        return ph < 0.5f ? 1.0f : -1.0f;
    case DK_LFO_SH:
        return held;
    default:
        return dk_sinf(ph < 0.5f ? ph * DK_TWO_PI : (ph - 1.0f) * DK_TWO_PI);
    }
}

static void step_lfos(dk_engine *e, float dt)
{
    float rate_mod = 0.0f;
    for (int s = 0; s < DK_SLOTS; s++) {      /* LFO 1's rate: only shared sources can move it */
        const dk_slot *m = &e->p.slot[s];
        if (m->dst != DK_DST_LFO1_RATE)
            continue;
        if (m->src == DK_SRC_LFO2)
            rate_mod += m->amount * e->lfo_value[1];
        else if (m->src == DK_SRC_WHEEL)
            rate_mod += m->amount * e->wheel;
        else if (m->src == DK_SRC_PRESSURE)
            rate_mod += m->amount * e->pressure;
    }
    for (int i = 0; i < 2; i++) {
        float rate = e->p.lfo[i].rate * (i == 0 ? dk_exp2f(rate_mod * 3.0f) : 1.0f);
        e->lfo_phase[i] += rate * dt;
        if (e->lfo_phase[i] >= 1.0f) {
            e->lfo_phase[i] -= dk_floorf(e->lfo_phase[i]);
            e->lfo_held[i] = rnd_bipolar(e);
        }
        e->lfo_value[i] = lfo_wave(e->p.lfo[i].shape, e->lfo_phase[i], e->lfo_held[i]);
    }
}

static float source(const dk_engine *e, const dk_voice *v, int src)
{
    switch (src) {
    case DK_SRC_ENV2: return v->mod.level;
    case DK_SRC_LFO1: return e->lfo_value[0];
    case DK_SRC_LFO2: return e->lfo_value[1];
    case DK_SRC_VEL: return v->vel;
    case DK_SRC_KEY: return ((float)v->note - 60.0f) * (1.0f / 48.0f);
    case DK_SRC_WHEEL: return e->wheel;
    case DK_SRC_PRESSURE: return e->pressure;
    case DK_SRC_RANDOM: return v->random;
    default: return 0.0f;
    }
}

static void render_voice(dk_engine *e, dk_voice *v, float *l, float *r, uint32_t n, float dt,
                         const env_rates *ra, const env_rates *rm)
{
    const dk_patch *p = &e->p;
    float mod[DK_TARGETS] = {0};
    float amp0 = v->amp_now, amp1, amp_step, gain, pan, pl, pr, cutoff, g, k, drive, dgain, noise;
    osc_plan o[2];
    svf_coefs c1, c2;
    int type = p->filter;
    uint32_t i;

    env_step(&v->mod, rm, p->mod.s);
    amp1 = env_step(&v->amp, ra, p->amp.s);
    for (int s = 0; s < DK_SLOTS; s++) {
        const dk_slot *m = &p->slot[s];
        if (m->src && m->dst && m->dst < DK_TARGETS)
            mod[m->dst] += m->amount * source(e, v, m->src);
    }

    /* pitch: glide, the bend, the matrix */
    if (p->glide > 0.0f)
        v->pitch += ((float)v->note - v->pitch) * (1.0f - seg_coef(dt, p->glide));
    else
        v->pitch = (float)v->note;
    {
        float base = v->pitch + e->bend * 2.0f + mod[DK_DST_PITCH] * 24.0f;
        plan_osc(e, &o[0], &p->osc[0], base + p->osc[0].semis + p->osc[0].cents * 0.01f,
                 p->osc[0].pos + mod[DK_DST_OSC1_POS], e->sr);
        plan_osc(e, &o[1], &p->osc[1], base + p->osc[1].semis + p->osc[1].cents * 0.01f + mod[DK_DST_OSC2_PITCH] * 24.0f,
                 p->osc[1].pos + mod[DK_DST_OSC2_POS], e->sr);
    }

    /* the filter */
    cutoff = p->cutoff * dk_exp2f(p->env_amt * v->mod.level + p->keytrack * ((float)v->note - 60.0f) * (1.0f / 12.0f)
                                  + mod[DK_DST_CUTOFF] * 6.0f);
    cutoff = dk_clampf(cutoff, 20.0f, 0.45f * e->sr);
    g = dk_tanf(DK_PI * cutoff / e->sr);
    k = 2.0f - 1.94f * dk_clampf(p->res + mod[DK_DST_RES], 0.0f, 1.0f);
    c1 = svf(g, type == DK_FILT_LP24 ? 1.3f : k);
    c2 = svf(g, k);
    drive = 1.0f + p->drive * 6.0f;
    dgain = 1.0f / (1.0f + p->drive * 1.5f);

    /* level and place */
    gain = (1.0f - p->vel_amp * (1.0f - v->vel)) * dk_clampf(1.0f + mod[DK_DST_AMP], 0.0f, 2.0f);
    pan = dk_clampf(v->pan + mod[DK_DST_PAN], -1.0f, 1.0f);
    pl = dk_cosf((pan + 1.0f) * DK_PI * 0.25f) * gain;
    pr = dk_sinf((pan + 1.0f) * DK_PI * 0.25f) * gain;
    amp_step = (amp1 - amp0) / (float)n;
    noise = p->noise * 0.5f;

    for (i = 0; i < n; i++) {
        float x, bp, y, a;
        x = read_osc(&o[0], v->phase[0]) + read_osc(&o[1], v->phase[1]);
        v->phase[0] += o[0].inc;
        if (v->phase[0] >= 1.0f)
            v->phase[0] -= 1.0f;
        v->phase[1] += o[1].inc;
        if (v->phase[1] >= 1.0f)
            v->phase[1] -= 1.0f;
        if (noise > 0.0f)
            x += noise * rnd_bipolar(e);
        if (p->drive > 0.0f)
            x = dk_softclip(x * drive) * dgain;
        y = svf_run(&c1, &v->s1[0], &v->s2[0], x, &bp);
        switch (type) {
        case DK_FILT_LP24:
            y = svf_run(&c2, &v->s1[1], &v->s2[1], y, &bp);
            break;
        case DK_FILT_BP:
            y = bp;
            break;
        case DK_FILT_HP:
            y = x - c1.k * bp - y;
            break;
        case DK_FILT_NOTCH:
            y = x - c1.k * bp;
            break;
        default:
            break;
        }
        a = amp0 + amp_step * (float)(i + 1);
        y *= a;
        l[i] += y * pl;
        r[i] += y * pr;
    }
    v->amp_now = amp1;
    if (!v->amp.stage) {              /* the release has ended */
        v->active = v->held = v->sustained = 0;
        v->note = -1;
        v->amp_now = 0.0f;
        v->mod.stage = 0;
        v->mod.level = 0.0f;
    }
}

static void effects(dk_engine *e, float *l, float *r, uint32_t n, float dt)
{
    const dk_patch *p = &e->p;
    float chorus = p->chorus, mix = p->delay_mix, fb = dk_clampf(p->delay_fb, 0.0f, 0.95f);
    uint32_t i, dd = 0;
    float cd0, cd1, cphase;
    if (!e->dl)
        return;
    /* the chorus: two lines, their delays swung in opposite directions by a slow sine */
    e->chorus_phase += 0.6f * dt;
    if (e->chorus_phase >= 1.0f)
        e->chorus_phase -= 1.0f;
    cphase = e->chorus_phase;
    {
        float s = dk_sinf(cphase < 0.5f ? cphase * DK_TWO_PI : (cphase - 1.0f) * DK_TWO_PI);
        float base = 0.007f * e->sr, depth = 0.0025f * e->sr;
        cd0 = base + depth * s;
        cd1 = base - depth * s;
    }
    if (mix > 0.0f) {
        dd = (uint32_t)(dk_clampf(p->delay_time, 0.01f, 2.0f) * e->sr);
        if (dd >= e->dlen)
            dd = e->dlen - 1u;
    }
    for (i = 0; i < n; i++) {
        float x = l[i], y = r[i];
        if (chorus > 0.0f) {
            uint32_t w = e->cpos;
            float rl, rr, pos, fr;
            uint32_t a, b;
            e->cl[w] = x;
            e->cr[w] = y;
            pos = (float)w - cd0 + (float)e->clen;
            a = (uint32_t)pos;
            fr = pos - (float)a;
            b = a + 1u;
            rl = e->cl[a % e->clen] + (e->cl[b % e->clen] - e->cl[a % e->clen]) * fr;
            pos = (float)w - cd1 + (float)e->clen;
            a = (uint32_t)pos;
            fr = pos - (float)a;
            b = a + 1u;
            rr = e->cr[a % e->clen] + (e->cr[b % e->clen] - e->cr[a % e->clen]) * fr;
            e->cpos = (w + 1u) % e->clen;
            x = x * (1.0f - 0.5f * chorus) + rl * 0.7f * chorus;
            y = y * (1.0f - 0.5f * chorus) + rr * 0.7f * chorus;
        }
        if (mix > 0.0f) {             /* ping-pong: the left line feeds the right, the right the left */
            uint32_t rd = (e->dpos + e->dlen - dd) % e->dlen;
            float dl = (float)e->dl[rd] * (1.0f / DELAY_SCALE), dr = (float)e->dr[rd] * (1.0f / DELAY_SCALE);
            float in = (x + y) * 0.5f + dr * fb;
            e->lp_l += (in - e->lp_l) * 0.5f;
            e->lp_r += (dl - e->lp_r) * 0.5f;
            e->dl[e->dpos] = (int16_t)(dk_clampf(e->lp_l, -1.99f, 1.99f) * DELAY_SCALE);
            e->dr[e->dpos] = (int16_t)(dk_clampf(e->lp_r, -1.99f, 1.99f) * DELAY_SCALE);
            e->dpos = (e->dpos + 1u) % e->dlen;
            x += dl * mix;
            y += dr * mix;
        }
        l[i] = dk_softclip(x);
        r[i] = dk_softclip(y);
    }
}

void dk_render(dk_engine *e, float *left, float *right, uint32_t frames)
{
    uint32_t done = 0;
    while (done < frames) {
        uint32_t n = frames - done < DK_CONTROL ? frames - done : DK_CONTROL;
        float *l = left + done, *r = right + done;
        float dt = (float)n / e->sr, vol = e->p.volume * 0.35f;
        env_rates ra = rates(&e->p.amp, dt), rm = rates(&e->p.mod, dt);
        uint32_t i;
        for (i = 0; i < n; i++)
            l[i] = r[i] = 0.0f;
        step_lfos(e, dt);
        for (int k = 0; k < DK_VOICES; k++)
            if (e->v[k].active)
                render_voice(e, &e->v[k], l, r, n, dt, &ra, &rm);
        for (i = 0; i < n; i++) {
            l[i] *= vol;
            r[i] *= vol;
        }
        effects(e, l, r, n, dt);
        done += n;
    }
}
