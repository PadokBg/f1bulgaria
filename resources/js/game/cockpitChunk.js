/**
 * The cockpit chunk (step 7 W2.1): the driver's cockpit (cockpit.js and every
 * part it assembles: wheel, display, hands, shell, materials, lighting, the
 * tear-off), the helmet visor and its overlay, as one lazy chunk. Game
 * imports this module, and only this one, dynamically, for a player who may
 * open the onboard camera (cockpitAllowed).
 *
 * When (step 7 W3a D7-7, LD-8; the rules are cockpitLoadPolicy.js): an
 * onboard start (Game option cockpitLoad 'eager', the default) fetches it in
 * the constructor and builds from it before the warm-up (#attachCockpit), so
 * the cockpit's programs link behind the loading screen and its first frame
 * never waits. A chase start ('lazy') fetches it only after „Карай“, builds
 * the cockpit hidden at a calm moment or on the first switch to onboard, and
 * shows it once its programs have compiled and (CKP-2, LD-A31) it has been
 * drawn once, hidden, on a calm frame, so its textures and buffers upload
 * before its first onboard frame; the path to `ready` carries none of it.
 *
 * What Game and the other chunks need without a cockpit (the wheel framings,
 * the ERS stand-in, the coverage mask, the visor's event bits and reveal
 * floor, the twill) is in cockpitShared.js, which stays in the Game chunk;
 * cockpit-selftest pins that nothing in the Game chunk imports the modules
 * behind this one statically.
 */
export { createCockpit } from './cockpit.js';
export { createVisor, rasterizeWater } from './visor.js';
export { createVisorOverlay } from './visorOverlay.js';
