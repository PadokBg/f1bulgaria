/**
 * Checks the halo tubes the shipped „Падок P26" carries (public/game-models/
 * padok-car.glb, extras.padok.halo.tubes = haloOccluders.js HALO_TUBES)
 * against the GLB's own halo: classifies the halo by node (haloFit
 * classifyHaloNodes: `halo` and `halo_pillar`), scores the tubes with
 * haloFit.haloShadowAgreement over its default sun sweep and receivers, the
 * score the packer wrote into extras.padok.halo.fit, and fails unless the
 * desktop ('full') set agrees at IoU ≥ 0.88 and the phone ('low') set at
 * ≥ 0.82, each within 0.005 of the packed score.
 *
 *   node scripts/game/bake-halo-tubes.mjs
 *
 * The tubes come from the car generator's halo design (car errata E23), not
 * from a fit: a halo that changes is repacked (scripts/game/car/pack.mjs),
 * never re-baked here.
 */

import { DESIGN_EYE_BODY } from '../../resources/js/game/cockpitFraming.js';
import { classifyHaloNodes, haloShadowAgreement } from '../../resources/js/game/haloFit.js';
import { HALO_TUBES } from '../../resources/js/game/haloOccluders.js';
import { loadShippedCarTemplate } from './lib/car-template.mjs';

/** The acceptance floors (car wave 4) and how far a score may drift from the packed one. */
const FLOOR = Object.freeze({ full: 0.88, low: 0.82 });
const PACKED_TOLERANCE = 0.005;

const template = await loadShippedCarTemplate();
const classes = classifyHaloNodes(template);
if (!classes) {
    throw new Error('padok-car.glb has no halo / halo_pillar node');
}
const packed = template.padok.halo.fit;
const full = haloShadowAgreement(HALO_TUBES, classes, { eye: DESIGN_EYE_BODY });
const low = haloShadowAgreement(HALO_TUBES, classes, { eye: DESIGN_EYE_BODY, detail: 'low', truth: full.truth });

const failures = [];
for (const [name, score] of [['full', full], ['low', low]]) {
    const reference = packed[name].iou;
    console.log(`${name}: IoU ${score.iou.toFixed(4)} (miss ${(100 * score.miss).toFixed(1)} %, extra ${(100 * score.extra).toFixed(1)} %); `
        + `packed ${reference.toFixed(4)}; floor ${FLOOR[name]}`);
    if (score.iou < FLOOR[name]) {
        failures.push(`${name} IoU ${score.iou.toFixed(4)} is under ${FLOOR[name]}`);
    }
    if (Math.abs(score.iou - reference) > PACKED_TOLERANCE) {
        failures.push(`${name} IoU ${score.iou.toFixed(4)} drifted from the packed ${reference} by more than ${PACKED_TOLERANCE}`);
    }
}
console.log(`halo ${classes.hoop.length / 9} and halo_pillar ${classes.pillar.length / 9} triangles; ${HALO_TUBES.full.length} full / ${HALO_TUBES.low.length} low pieces`);
if (failures.length > 0) {
    console.error(`Halo tubes: ${failures.join('; ')}`);
    process.exit(1);
}
console.log('Halo tubes OK: the shipped tubes shade like the GLB\'s halo.');
