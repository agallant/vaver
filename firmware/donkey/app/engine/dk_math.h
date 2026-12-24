/* SPDX-License-Identifier: BSD-3-Clause */
/* The few maths functions the engine needs, single precision with no libm: the FM-1's FPU is
 * float-only and its firmware links no maths library. Accurate enough for pitch and control
 * values; none is meant for NaN or infinities. */
#pragma once
#include <stdint.h>

#define DK_PI 3.14159265358979f
#define DK_TWO_PI 6.28318530717959f

typedef union { float f; uint32_t u; int32_t i; } dk_bits;

static inline float dk_absf(float x) { dk_bits b; b.f = x; b.u &= 0x7FFFFFFFu; return b.f; }
static inline float dk_minf(float a, float b) { return a < b ? a : b; }
static inline float dk_maxf(float a, float b) { return a > b ? a : b; }
static inline float dk_clampf(float x, float lo, float hi) { return x < lo ? lo : x > hi ? hi : x; }

/* floor for |x| < 2^31 */
static inline float dk_floorf(float x)
{
    float f = (float)(int32_t)x;
    return f > x ? f - 1.0f : f;
}

/* 2^x for x in [-126, 127]: the integer part in the exponent, the fraction by a polynomial
 * (relative error about 2e-7) */
static inline float dk_exp2f(float x)
{
    float fi, f, p;
    dk_bits b;
    if (x < -126.0f)
        return 0.0f;
    if (x > 127.0f)
        x = 127.0f;
    fi = dk_floorf(x);
    f = x - fi;                      /* [0, 1) */
    p = 1.8775767e-3f;
    p = p * f + 8.9893397e-3f;
    p = p * f + 5.5826318e-2f;
    p = p * f + 2.4015361e-1f;
    p = p * f + 6.9315308e-1f;
    p = p * f + 9.9999994e-1f;
    b.f = p;
    b.u += (uint32_t)(int32_t)fi << 23;   /* the exponent; unsigned, so a negative one wraps as it should */
    return b.f;
}

/* sin(x) for x in [-pi, pi], to about 1e-6: folded into [-pi/2, pi/2], then odd Taylor terms */
static inline float dk_sinf(float x)
{
    float x2;
    if (x > DK_PI * 0.5f)
        x = DK_PI - x;
    else if (x < -DK_PI * 0.5f)
        x = -DK_PI - x;
    x2 = x * x;
    return x * (1.0f + x2 * (-1.6666667e-1f + x2 * (8.3333331e-3f + x2 * (-1.9841270e-4f +
                x2 * (2.7557314e-6f - x2 * 2.5052108e-8f)))));
}

static inline float dk_cosf(float x)            /* x in [-pi/2, pi] */
{
    return dk_sinf(x + DK_PI * 0.5f > DK_PI ? x + DK_PI * 0.5f - DK_TWO_PI : x + DK_PI * 0.5f);
}

/* tan(x) for x in [0, 1.5) */
static inline float dk_tanf(float x) { return dk_sinf(x) / dk_cosf(x); }

/* A soft clip close to tanh: exact at 0, slope 1 there, and +-1 from |x| = 3 */
static inline float dk_softclip(float x)
{
    float x2;
    if (x > 3.0f)
        return 1.0f;
    if (x < -3.0f)
        return -1.0f;
    x2 = x * x;
    return x * (27.0f + x2) / (27.0f + 9.0f * x2);
}

/* the ratio for a pitch offset in semitones */
static inline float dk_semis(float s) { return dk_exp2f(s * (1.0f / 12.0f)); }
