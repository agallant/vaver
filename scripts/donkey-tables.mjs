// Writes firmware/donkey/app/engine/tables.c: the Donkey firmware's wavetables, after Donkey's own
// (https://github.com/agallant/donkey, src/dsp/wavetables.ts), cut down to fit the FM-1.
//
// Each table is FRAMES single-cycle frames that Position morphs through. Each frame is stored at
// LEVELS band-limited mip levels, each with half the harmonics of the one before, so a note reads
// the level whose top harmonic stays under Nyquist. Samples are int16, SIZE to a cycle.
//
//   node scripts/donkey-tables.mjs            rewrite the file
//   node scripts/donkey-tables.mjs --check    fail if the file is out of date (CI)

import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

export const SIZE = 256;
export const FRAMES = 9;
export const LEVELS = 8;
/** The highest harmonic kept at a mip level. */
export const levelHarmonics = (level) => Math.max(1, (SIZE / 2 - 1) >> level);
const TOP = SIZE / 2;
const TWO_PI = Math.PI * 2;
const sawAmp = (h) => ((h & 1 ? 1 : -1) * 2) / (Math.PI * h);

function classicShape(shape, h, cos, sin, w) {
  // 0 sine, 1 triangle, 2 saw, 3 square, 4 narrow pulse (Donkey's Analog table)
  switch (shape) {
    case 0:
      if (h === 1) sin[h] += w;
      break;
    case 1:
      if (h & 1) sin[h] += (w * 8 * (((h - 1) / 2) & 1 ? -1 : 1)) / (Math.PI * Math.PI * h * h);
      break;
    case 2:
      sin[h] += w * sawAmp(h);
      break;
    case 3:
      if (h & 1) sin[h] += (w * 4) / (Math.PI * h);
      break;
    default:
      cos[h] += ((w * 2 * Math.sin(Math.PI * h * 0.1)) / (Math.PI * h)) * 1.6;
  }
}

const VOWELS = [
  [800, 1150, 2900],
  [400, 1700, 2600],
  [300, 2300, 3000],
  [450, 800, 2830],
  [325, 700, 2530],
];

/** The tables, in the firmware's order: a spectrum (cos and sin per harmonic) or a waveform. */
export const TABLES = [
  {
    name: "ANALOG",
    spectrum(t, cos, sin) {
      const x = t * 4;
      const i = Math.min(3, Math.floor(x));
      const f = x - i;
      for (let h = 1; h < TOP; h++) {
        classicShape(i, h, cos, sin, 1 - f);
        classicShape(i + 1, h, cos, sin, f);
      }
    },
  },
  {
    name: "PULSE",
    spectrum(t, cos) {
      const d = 0.5 - t * 0.48;
      for (let h = 1; h < TOP; h++) cos[h] = (2 * Math.sin(Math.PI * h * d)) / (Math.PI * h);
    },
  },
  {
    name: "SWEEP",
    spectrum(t, _cos, sin) {
      const hc = 4 * Math.pow(2, t * 5);
      for (let h = 1; h < TOP; h++) sin[h] = sawAmp(h) / (1 + Math.pow(h / hc, 4));
    },
  },
  {
    name: "FORMANT",
    spectrum(t, _cos, sin) {
      const x = t * (VOWELS.length - 1);
      const i = Math.min(VOWELS.length - 2, Math.floor(x));
      const f = x - i;
      const fm = VOWELS[i].map((v, k) => v + (VOWELS[i + 1][k] - v) * f);
      for (let h = 1; h < TOP; h++) {
        const hz = h * 110;
        let a = 0;
        for (let k = 0; k < 3; k++) {
          const d = (hz - fm[k]) / (70 + 40 * k);
          a += (k === 0 ? 1 : k === 1 ? 0.6 : 0.3) / (1 + d * d);
        }
        sin[h] = (a / Math.sqrt(h)) * (h & 1 ? 1 : -1);
      }
    },
  },
  {
    name: "ORGAN",
    spectrum(t, _cos, sin) {
      const regs = [
        [8, 8, 8, 0, 0, 0, 0],
        [8, 0, 8, 0, 0, 0, 0],
        [8, 8, 8, 8, 0, 0, 0],
        [8, 6, 8, 6, 4, 4, 4],
        [6, 8, 8, 8, 8, 8, 8],
      ];
      const harms = [1, 2, 3, 4, 5, 6, 8];
      const x = t * (regs.length - 1);
      const i = Math.min(regs.length - 2, Math.floor(x));
      const f = x - i;
      harms.forEach((h, k) => {
        const level = regs[i][k] + (regs[i + 1][k] - regs[i][k]) * f;
        sin[h] += level > 0 ? Math.pow(10, ((level - 8) * 3) / 20) : 0;
      });
    },
  },
  {
    name: "FOLD",
    wave(t, ph) {
      const g = 1.6 + t * 5;
      return Math.sin((Math.PI / 2) * g * Math.sin(TWO_PI * ph));
    },
  },
  {
    name: "BRASS",
    spectrum(t, _cos, sin) {
      const bright = 3 + t * 17;
      for (let h = 1; h < TOP; h++) {
        const hump = 1 + 1.2 * Math.exp(-Math.pow((h - 4.5) / 2.2, 2));
        const evenCut = h % 2 === 0 ? 1 - 0.25 * (1 - t) : 1;
        const fund = h === 1 ? 0.7 : 1;
        sin[h] = (fund * evenCut * hump * Math.exp(-Math.pow(h / bright, 2))) / Math.pow(h, 0.9);
      }
    },
  },
  {
    name: "DIGITAL",
    wave(t, ph) {
      const steps = Math.max(2, Math.round(Math.pow(2, 4.6 - t * 3.6)));
      const q = Math.floor(ph * steps) / steps;
      const v = 1 - 2 * (q + 0.5 / steps);
      const levels = 3 + Math.round((1 - t) * 13);
      return Math.round(v * levels) / levels;
    },
  },
];

/** A frame's spectrum: cos and sin amplitude per harmonic (index 0, DC, is left out). */
export function spectrum(def, t) {
  const cos = new Float64Array(TOP);
  const sin = new Float64Array(TOP);
  if (def.spectrum) {
    def.spectrum(t, cos, sin);
  } else {
    const N = 4096; // a waveform: its harmonics by a plain DFT, finely sampled
    const x = new Float64Array(N);
    for (let n = 0; n < N; n++) x[n] = def.wave(t, n / N);
    for (let h = 1; h < TOP; h++) {
      let c = 0;
      let s = 0;
      for (let n = 0; n < N; n++) {
        c += x[n] * Math.cos((TWO_PI * h * n) / N);
        s += x[n] * Math.sin((TWO_PI * h * n) / N);
      }
      cos[h] = (2 * c) / N;
      sin[h] = (2 * s) / N;
    }
  }
  return { cos, sin };
}

/** Every frame at every level, as floats: [table][frame][level] -> Float64Array(SIZE). */
export function build() {
  return TABLES.map((def) =>
    Array.from({ length: FRAMES }, (_, f) => {
      const { cos, sin } = spectrum(def, f / (FRAMES - 1));
      const levels = Array.from({ length: LEVELS }, (_, l) => {
        const top = levelHarmonics(l);
        const out = new Float64Array(SIZE);
        for (let n = 0; n < SIZE; n++) {
          let v = 0;
          for (let h = 1; h <= top; h++) {
            const a = (TWO_PI * h * n) / SIZE;
            v += cos[h] * Math.cos(a) + sin[h] * Math.sin(a);
          }
          out[n] = v;
        }
        return out;
      });
      // one gain for the frame, so levels match in loudness, from its loudest level: with fewer
      // harmonics a level can peak higher than the full one (Gibbs), and a clipped level aliases
      let peak = 0;
      for (const lv of levels) for (const v of lv) peak = Math.max(peak, Math.abs(v));
      const g = peak > 0 ? 0.98 / peak : 0;
      for (const lv of levels) for (let n = 0; n < SIZE; n++) lv[n] *= g;
      return levels;
    }),
  );
}

export function source() {
  const tables = build();
  const lines = [
    "/* SPDX-License-Identifier: BSD-3-Clause",
    " * Written by scripts/donkey-tables.mjs: don't edit. After Donkey's wavetables",
    " * (https://github.com/agallant/donkey, src/dsp/wavetables.ts). */",
    '#include "tables.h"',
    "",
    `const char *const DK_TABLE_NAME[DK_TABLES] = {${TABLES.map((t) => `"${t.name}"`).join(", ")}};`,
    "",
    "/* [table][frame][level][sample] */",
    "const int16_t DK_WAVES[DK_TABLES][DK_FRAMES][DK_LEVELS][DK_SIZE] = {",
  ];
  for (const t of tables) {
    lines.push(" {");
    for (const f of t) {
      lines.push("  {");
      for (const lv of f) {
        const v = Array.from(lv, (x) => Math.max(-32767, Math.min(32767, Math.round(x * 32767))));
        const rows = [];
        for (let i = 0; i < v.length; i += 16) rows.push("    " + v.slice(i, i + 16).join(","));
        lines.push("   {", rows.join(",\n"), "   },");
      }
      lines.push("  },");
    }
    lines.push(" },");
  }
  lines.push("};", "");
  return lines.join("\n");
}

const OUT = fileURLToPath(new URL("../firmware/donkey/app/engine/tables.c", import.meta.url));

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const src = source();
  if (process.argv.includes("--check")) {
    if (readFileSync(OUT, "utf8") !== src) {
      console.error("firmware/donkey/app/engine/tables.c is out of date: run node scripts/donkey-tables.mjs");
      process.exit(1);
    }
  } else {
    writeFileSync(OUT, src);
  }
}
