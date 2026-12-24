/* SPDX-License-Identifier: BSD-3-Clause */
/* The wavetables (tables.c, written by scripts/donkey-tables.mjs): each table is DK_FRAMES single-cycle
 * frames that Position morphs through, each stored at DK_LEVELS band-limited levels. Level l keeps the
 * harmonics up to dk_level_harmonics(l). */
#pragma once
#include <stdint.h>

#define DK_TABLES 8
#define DK_FRAMES 9
#define DK_LEVELS 8
#define DK_SIZE 256

extern const char *const DK_TABLE_NAME[DK_TABLES];
extern const int16_t DK_WAVES[DK_TABLES][DK_FRAMES][DK_LEVELS][DK_SIZE];

static inline int dk_level_harmonics(int level)
{
    int h = (DK_SIZE / 2 - 1) >> level;
    return h < 1 ? 1 : h;
}
