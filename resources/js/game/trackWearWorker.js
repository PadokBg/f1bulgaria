/**
 * The near-track phase-3 bakes off the main thread (trackWear.js bakePhase3):
 * the wear atlas, the W3 horizon row and the A2 micro tile take 0.1–0.5 s of
 * CPU on a laptop, far over the 60 ms a frame or a load step may block. One
 * message in (trackWear.js phase3BakeInput: the track fields and plain
 * inputs), one message out with the three buffers transferred; the worker is
 * terminated after it. trackWearBake.js has no imports, so this bundle never
 * carries three.js or the simulation.
 */

import { bakeAll } from './trackWearBake.js';

self.onmessage = (event) => {
    const result = bakeAll(event.data);
    self.postMessage(result, [result.wear.data.buffer, result.horizon.buffer, result.micro.buffer]);
};
