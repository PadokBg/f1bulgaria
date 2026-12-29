// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * Scores extras.padok.halo.tubes (written by build_car.py halo_tubes_from_design from the generator's halo) against
 * the exported halo with the game's own shadow test: haloFit.haloShadowAgreement ray-casts the `halo` (hoop + fairing)
 * and the pillar shell of `halo_pillar` towards the selftest's sun sweep and compares the analytic occluder set's
 * shadow on the cockpit receivers (IoU), for the desktop ('full') and the phone ('low') sets. Errata E35 (option B):
 * the LOD0 `halo_pillar` node also holds the plinth boot and the position-1 pod, which no tube models, so only the
 * pillar's own shell is scored (haloFit.pillarShellTriangles, the same selection as classifyHaloNodes).
 *
 * haloFit's fitter itself (measureHaloTubes) is tied to the legacy model - its hoop window (isHaloHoop) and the
 * HALO_TUBES seeds sit round the legacy halo, whose front is ~0.2 m nearer the eye than the P26's - so the P26 set
 * comes from the generator's design and is only scored here. The score runs in the P26 frame: haloShadowAgreement
 * takes the eye.
 */

import { haloShadowAgreement, pillarShellTriangles } from '../../../../resources/js/game/haloFit.js';
import { meshTriangles, nodeIndex } from './glb.mjs';

const round4 = (v) => Math.round(v * 10000) / 10000;

const piece = (name, a, b, radius, across, mirror = false) => Object.freeze({
    name, a: Object.freeze(a), b: Object.freeze(b), radius, across: Object.freeze(across), mirror,
});

/**
 * The reference for extras.halo.fit.legacyTubesAtThisEye: the legacy model's halo set (haloOccluders.js HALO_TUBES as
 * baked by haloFit.fitHaloTubes on 2026-09-23, cockpit-group frame) and the design eye it was fitted round
 * (cockpitFraming.js DESIGN_EYE_BODY before wave 4). A frozen copy, not an import: wave 4 turns both game constants
 * into the P26 values (boot module), and a packer that read them live would change the GLB's bytes on every repack
 * after that. Scored at the P26 eye it must keep giving full 0.0313 / low 0.0299 (W3).
 */
export const LEGACY_HALO_REFERENCE = Object.freeze({
    eye: Object.freeze({ x: 0, y: 0.620, z: 0.100 }),
    tubes: Object.freeze({
        full: Object.freeze([
            piece('pillarUpper', [0, 0.7402, 0.2791], [0, 0.7224, 0.3293], 0.02, [0.0111, 0, 0]),
            piece('pillarLower', [0, 0.7224, 0.3293], [0, 0.5785, 0.5663], 0.0148, [0, -0.0072, -0.0043]),
            piece('junction', [0, 0.7514, 0.2011], [0, 0.7402, 0.2791], 0.014, [0.0473, 0, 0]),
            piece('hoopFront', [0, 0.7514, 0.2011], [0.1276, 0.7544, 0.122], 0.0118, [0.0197, -0.0033, 0.0317], true),
            piece('hoopSide', [0.1276, 0.7544, 0.122], [0.1917, 0.7451, 0.0352], 0.0155, [-0.0116, -0.0013, -0.0085], true),
            piece('hoopRear', [0.1917, 0.7451, 0.0352], [0.2158, 0.6987, -0.1092], 0.0142, [-0.0142, -0.0049, -0.0008], true),
            piece('hoopLeg', [0.2158, 0.6987, -0.1092], [0.235, 0.672, -0.2], 0.0117, [-0.0165, -0.0043, -0.0022], true),
        ]),
        low: Object.freeze([
            piece('pillar', [0, 0.7323, 0.3143], [0, 0.5776, 0.5663], 0.0162, [0, -0.0059, -0.0036]),
            piece('hoopFront', [0, 0.7518, 0.2014], [0.1312, 0.7543, 0.1192], 0.0119, [0.0196, -0.0032, 0.0311], true),
            piece('junction', [0, 0.7518, 0.2014], [0, 0.7323, 0.3143], 0.0157, [0.036, 0, 0]),
            piece('hoopSide', [0.1312, 0.7543, 0.1192], [0.1932, 0.7422, 0.0334], 0.0155, [-0.0116, -0.0012, -0.0082], true),
        ]),
    }),
});

/**
 * @param {object} json  a GLB's JSON (plain accessors: the raw export)
 * @param {Buffer} bin
 * @returns {{pillar: Float32Array, hoop: Float32Array}} haloFit's HaloTriangles (the pillar: its own shell, E35)
 */
export function haloClasses(json, bin) {
    return {
        pillar: pillarShellTriangles(meshTriangles(json, bin, json.nodes[nodeIndex(json, 'halo_pillar')].mesh)),
        hoop: meshTriangles(json, bin, json.nodes[nodeIndex(json, 'halo')].mesh),
    };
}

/**
 * @param {{full: object[], low: object[]}} tubes  game frame
 * @param {{pillar: Float32Array, hoop: Float32Array}} classes  game frame
 * @param {number[]} eyeDesign  extras.eye.design
 * @returns {object} shadow agreement of the set, and of LEGACY_HALO_REFERENCE moved by the eye offset (reference)
 */
export function scoreHaloTubes(tubes, classes, eyeDesign) {
    const eye = { x: eyeDesign[0], y: eyeDesign[1], z: eyeDesign[2] };
    const full = haloShadowAgreement(tubes, classes, { eye, detail: 'full' });
    const low = haloShadowAgreement(tubes, classes, { eye, detail: 'low', truth: full.truth });
    const { eye: legacyEye, tubes: legacyTubes } = LEGACY_HALO_REFERENCE;
    const d = [eye.x - legacyEye.x, eye.y - legacyEye.y, eye.z - legacyEye.z];
    const move = (pieces) => pieces.map((p) => ({ ...p, a: p.a.map((v, k) => v + d[k]), b: p.b.map((v, k) => v + d[k]) }));
    const legacy = { full: move(legacyTubes.full), low: move(legacyTubes.low) };
    const legacyFull = haloShadowAgreement(legacy, classes, { eye, detail: 'full', truth: full.truth });
    const legacyLow = haloShadowAgreement(legacy, classes, { eye, detail: 'low', truth: full.truth });

    return {
        tool: 'resources/js/game/haloFit.js haloShadowAgreement (sun sweep x cockpit receivers, IoU of the shadow)',
        full: { iou: round4(full.iou), miss: round4(full.miss), extra: round4(full.extra) },
        low: { iou: round4(low.iou), miss: round4(low.miss), extra: round4(low.extra) },
        legacyTubesAtThisEye: { full: round4(legacyFull.iou), low: round4(legacyLow.iou) },
        hoopTriangles: classes.hoop.length / 9,
        pillarTriangles: classes.pillar.length / 9,
    };
}
