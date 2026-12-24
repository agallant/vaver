/* SPDX-License-Identifier: BSD-3-Clause */
/* Donkey for the FM-1: the app's half of the contract with fm1-base's platform (base/device/unity.c,
 * base/host/plat_host.c). The sound is engine/ (donkey.h); this is the FM-1 around it. */
#pragma once
#include <stdint.h>
#include "plat.h"

#define APP_NAME "DONKEY"
#define APP_SPLASH_RGB RGB(64, 196, 186)  /* Donkey's teal */
#define APP_BLOCK 256u                    /* frames per audio block: 5.8 ms at 44.1 kHz */
#define APP_TOUCH                         /* velocity and pressure from the keys (lib/touch.h) */
#define APP_OVERLOAD                      /* a render over 90 % of its time sheds a voice (app_overload) */

/* the store: the settings (the sound playing, the octave), the sounds saved over the presets, and the
 * panel calibration (the platform's), at their flash offsets */
enum { OBJ_SETTINGS, OBJ_PATCHES, OBJ_PANEL, OBJ_NOBJ };
#define APP_STORE_MAP {0xFC000u, 0xDE000u, 0xDC000u}

/* the contract: the platform calls these */
void app_init(void);                      /* boot: the engine, then the saved settings and sounds */
void app_render(int32_t *lr, uint32_t n, uint32_t master_q12);   /* audio interrupt: n stereo frames, 24-bit */
void app_panic(void);                     /* silence now (before an update rewrites the flash) */
void app_overload(void);                  /* audio interrupt: the render ran out of time */
void app_ui_init(void);                   /* the first screen, after the splash */
void app_frame(void);                     /* the UI: input and a redraw, about 60 times a second */
void app_input_only(void);                /* between frames: input only */
void app_say(const char *a, const char *b);   /* a short message on the screen and to a screen reader */

/* the host simulator's checks (base/host/plat_host.c "expect") */
#define APP_HOST_EXPECT
int app_expect(const char *what, int *got);
