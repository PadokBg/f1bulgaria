/**
 * Allocation checks for per-frame code, measured the way a 60 Hz loop runs
 * it: in a child process on TurboFan (--no-maglev). The baseline and Maglev
 * tiers box doubles by themselves while warming up, which says nothing about
 * the code under test. Run a deliberate one-object-per-call leak as a
 * control, so a pass proves the probe would have seen real garbage.
 *
 * In the selftest (function declarations are hoisted, so this can sit at
 * the top of the module before any check runs):
 *
 *   if (process.argv[2] === ALLOCATION_PROBE_FLAG) {
 *       reportAllocations(probeFrame(process.argv[3] === 'leak'));
 *       process.exit(0);
 *   }
 *   …
 *   const clean = probeAllocations(fileURLToPath(import.meta.url), 'clean');
 *   const leak = probeAllocations(fileURLToPath(import.meta.url), 'leak');
 *
 * Keep accumulators in typed arrays: a closure-captured `let` boxes every
 * double stored into it.
 */

import { spawnSync } from 'node:child_process';
import v8 from 'node:v8';

export const ALLOCATION_PROBE_FLAG = '--allocation-probe';

/**
 * Parent side: re-runs `file` as the probe child.
 *
 * With `atMost`, a reading over it is re-probed in a fresh process, up to
 * `attempts` processes in all, and the lowest reading is returned. One
 * process's JIT decisions (what TurboFan inlines, when concurrent
 * recompilation lands, a deopt under CPU load) can box one double per call
 * for that whole process: identical code read 0.1 B on most runs and 16.1 on
 * about one in six (the cockpit's 'bare' probe, 2026-09-25). Garbage the code
 * really makes shows in every process, so the lowest of a few fresh ones is
 * the code's own figure, and a gate on it stops failing at random. A green
 * first reading costs one process, as before.
 *
 * @param {string} file  The selftest's (or a probe module's) path
 * @param {string} mode
 * @param {{atMost?: number, attempts?: number}} [options]
 * @returns {number} Median young-generation bytes per call (the lowest over the attempts made)
 */
export function probeAllocations(file, mode, { atMost = Infinity, attempts = 4 } = {}) {
    let lowest = Infinity;
    for (let attempt = 0; attempt < Math.max(1, attempts); attempt++) {
        const child = spawnSync(process.execPath, ['--no-maglev', '--expose-gc', file, ALLOCATION_PROBE_FLAG, mode], { encoding: 'utf8' });
        if (child.status !== 0) {
            throw new Error(`allocation probe (${mode}) failed:\n${child.stderr}`);
        }
        lowest = Math.min(lowest, JSON.parse(child.stdout).median);
        if (lowest <= atMost) {
            break;
        }
    }
    return lowest;
}

/**
 * Child side: prints {median} bytes per call of `frame(i)`, the median of
 * `chunks` runs after `warmup` runs (each `frames` calls, after a full GC).
 *
 * @param {(i: number) => void} frame
 * @param {{frames?: number, warmup?: number, chunks?: number}} [options]
 */
export function reportAllocations(frame, { frames = 20000, warmup = 10, chunks = 12 } = {}) {
    const gc = globalThis.gc;
    if (typeof gc !== 'function') {
        throw new Error('reportAllocations needs --expose-gc');
    }
    const newSpace = () => v8.getHeapSpaceStatistics().find((space) => space.space_name === 'new_space').space_used_size;
    const chunk = () => {
        gc();
        const before = newSpace();
        for (let i = 0; i < frames; i++) {
            frame(i);
        }
        return (newSpace() - before) / frames;
    };
    for (let round = 0; round < warmup; round++) {
        chunk();
    }
    const samples = Array.from({ length: chunks }, chunk).sort((a, b) => a - b);
    process.stdout.write(JSON.stringify({ median: samples[chunks >> 1] }));
}
