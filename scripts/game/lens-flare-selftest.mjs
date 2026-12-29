/**
 * The lens's exposure to the sun (lensFlare.js, ultra plan v2 D3 / §5.6):
 * the frame geometry (in frame, the angle outside), the helmet aperture and
 * its agreement with the F9 brow, the strength and the photosensitivity cap
 * checked through cockpitLighting's Neutral tone map, the TV ghost layout on
 * the sun→centre line, the visibility filters at 30/60/144 Hz and under a
 * 5/10 Hz flicker, the off-frame occluders through the same filter (a halo
 * edge rocked by the head's 7 Hz buzz, haloOccluders.js), the fade before
 * the cutoff, purity and allocation; D8 (step 5): the golden-sun curve at
 * the shipped R1 pitch against the pre-R1 one.
 *
 *   node scripts/game/lens-flare-selftest.mjs
 *
 * Node only; the GPU visibility pass and the veil's pixels are
 * cockpit-post-selftest's (--gpu).
 */

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { CHASE_TUNING } from '../../resources/js/game/camera.js';
import { neutralToneMap } from '../../resources/js/game/cockpitLighting.js';
import { haloVisibility } from '../../resources/js/game/haloOccluders.js';
import {
    GHOST_QUADS,
    HELMET_APERTURE,
    LENS_CUTOFF,
    LENS_CUTOFF_FADE,
    LENS_EDGE_BLEND,
    LENS_FILTER,
    LENS_PROFILES,
    LENS_VEIL_CAP,
    SUN_DISC_RADIUS,
    SUN_SPRITE_DISTANCE,
    VEIL_DIRT_GAIN,
    WET_LENS,
    createLensExposure,
    ghostLayout,
    helmetAperture,
    lensExposure,
    lensVeilTarget,
    lensVisibilityStep,
    veilShape,
} from '../../resources/js/game/lensFlare.js';
import { WET_FLARE } from '../../resources/js/game/onboardPostView.js';
import { ALLOCATION_PROBE_FLAG, probeAllocations, reportAllocations } from './lib/allocation-probe.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const DEG = Math.PI / 180;

let checks = 0;
function check(name, test) {
    test();
    checks++;
    console.log(`OK ${name}`);
}

/**
 * The broadcast onboard frame the lens model was tuned in: 75° horizontal at
 * 16:9 (onboardStyle), 4.5° pitched down. A fixture: the shipped view is
 * pitched camera.js's onboardPitch (7°, the P26 R1 framing), which puts a sun
 * ahead 2.5° further above the frame (the golden-sun readout below).
 */
const BROADCAST = Object.freeze({ fovV: (2 * Math.atan(Math.tan(37.5 * DEG) / (16 / 9))) / DEG, aspect: 16 / 9, pitch: 4.5 * DEG });

/**
 * A world sun (elevation, azimuth off the heading) seen from a camera pitched
 * down by `pitch` and heading along −Z: the direction in view space.
 */
function sunInView(elevationDeg, azimuthDeg, pitch = BROADCAST.pitch) {
    const e = elevationDeg * DEG;
    const a = azimuthDeg * DEG;
    // World: −Z ahead, +X right, +Y up.
    const wx = Math.cos(e) * Math.sin(a);
    const wy = Math.sin(e);
    const wz = -Math.cos(e) * Math.cos(a);
    // The camera pitched down by `pitch`: view = Rx(+pitch) · world.
    const c = Math.cos(pitch);
    const s = Math.sin(pitch);
    return { x: wx, y: c * wy - s * wz, z: s * wy + c * wz };
}

/** Numeric reference: the smallest angle from `d` to a direction inside the frustum (dense search). */
function angleOutsideReference(d, frame) {
    const tanV = Math.tan(0.5 * frame.fovV * DEG);
    const tanH = tanV * frame.aspect;
    const length = Math.hypot(d.x, d.y, d.z);
    let best = Math.PI;
    const n = 400;
    const test = (px, py) => {
        const l = Math.hypot(px, py, 1);
        const cos = (d.x * px + d.y * py - d.z) / (length * l);
        best = Math.min(best, Math.acos(Math.max(-1, Math.min(1, cos))));
    };
    // The nearest point lies on the frustum's boundary (or inside: 0).
    for (let i = 0; i <= n; i++) {
        const t = -1 + (2 * i) / n;
        test(t * tanH, tanV);
        test(t * tanH, -tanV);
        test(tanH, t * tanV);
        test(-tanH, t * tanV);
    }
    const px = d.x / -d.z;
    const py = d.y / -d.z;
    if (d.z < 0 && Math.abs(px) <= tanH && Math.abs(py) <= tanV) {
        return 0;
    }
    return best;
}

function input(overrides = {}) {
    return {
        profile: 'onboard',
        sunDirView: { x: 0, y: 0, z: -1 },
        frame: BROADCAST,
        haloVis: 1,
        cloudT: 1,
        night: false,
        sunColor: { r: 1, g: 0.95, b: 0.85 },
        sunSprite: 1,
        wet: 0,
        gain: 1,
        exposure: 1,
        dirt: 0,
        flickerSafe: false,
        ...overrides,
    };
}

// The probe child runs here, after the constants it uses exist.
if (process.argv[2] === ALLOCATION_PROBE_FLAG) {
    reportAllocations(probeFrame(process.argv[3] === 'leak'));
    process.exit(0);
}

check('Constants agree with the code they mirror: the sun sprite distance and far-depth gap (atmosphere.js), the brow band (postfx.js), the wet flare', () => {
    const atmosphere = readFileSync(resolve(ROOT, 'resources/js/game/atmosphere.js'), 'utf8');
    const distance = /const SUN_DISTANCE = (\d+);/.exec(atmosphere);
    assert.ok(distance, 'atmosphere.js SUN_DISTANCE not found');
    assert.equal(Number(distance[1]), SUN_SPRITE_DISTANCE);
    const postfx = readFileSync(resolve(ROOT, 'resources/js/game/postfx.js'), 'utf8');
    // The far-depth sprite (U-ATMOS P1) sits at NDC z = 1 − x: window depth 1 − x/2 (postfx.js FAR_SPRITE_DEPTH_GAP).
    const farPatch = /gl_Position\.z = gl_Position\.w \* \( 1\.0 - ([\d.e-]+) \)/.exec(atmosphere);
    const gap = /export const FAR_SPRITE_DEPTH_GAP = ([\d.e-]+);/.exec(postfx);
    assert.ok(gap, 'postfx.js FAR_SPRITE_DEPTH_GAP not found');
    if (farPatch) {
        assert.ok(Math.abs(Number(gap[1]) - 0.5 * Number(farPatch[1])) < 1e-12, 'the far-depth sun and the lens test disagree');
    }
    // postfx.js builds the brow from HELMET_APERTURE (or, before that, spells the same numbers).
    const built = /HELMET_APERTURE\.browStart/.test(postfx) && /HELMET_APERTURE\.browEnd/.test(postfx) && /HELMET_APERTURE\.browSkew/.test(postfx);
    const spelled = /smoothstep\(0\.9, 1\.0, vUv\.y \+ 0\.03 \* \(0\.5 - vUv\.x\)\)/.test(postfx);
    assert.ok(built || spelled, 'the F9 brow and HELMET_APERTURE disagree');
    assert.equal(HELMET_APERTURE.browStart, 0.9);
    assert.equal(HELMET_APERTURE.browEnd, 1.0);
    assert.equal(HELMET_APERTURE.browSkew, 0.03);
    assert.ok(HELMET_APERTURE.edgeRow >= HELMET_APERTURE.browStart && HELMET_APERTURE.edgeRow <= HELMET_APERTURE.browEnd);
    assert.equal(WET_LENS, WET_FLARE, 'the TV/chase wet lens and the onboard style agree');
    assert.equal(GHOST_QUADS, 7);
    assert.ok(GHOST_QUADS <= 9, '≤ 9 quads (plan)');
    for (const key of ['ghostK', 'ghostRadius', 'ghostGain', 'ghostTint']) {
        assert.equal(LENS_PROFILES.tv[key].length, 6, key);
    }
});

check('Frame geometry: in frame, UV and the angle outside the frustum match a numeric reference (sides, corners, behind)', () => {
    const out = createLensExposure();
    lensExposure(out, input());
    assert.equal(out.inFrame, true);
    assert.equal(out.thetaOutside, 0);
    assert.ok(Math.abs(out.sunUv[0] - 0.5) < 1e-12 && Math.abs(out.sunUv[1] - 0.5) < 1e-12);
    // The disc's radius in frame heights: 0.46° at the broadcast FOV (~8 px at 1080 lines when 55° tall).
    assert.ok(Math.abs(out.discRadius - 0.5 * Math.tan(SUN_DISC_RADIUS) / Math.tan(0.5 * BROADCAST.fovV * DEG)) < 1e-12);
    let worst = 0;
    for (const [e, a] of [[0, 0], [20, 0], [25, 0], [30, 10], [10, 45], [12, 60], [40, 50], [5, -70], [-30, 20], [60, 0], [15, 120], [0, 180]]) {
        const d = sunInView(e, a);
        lensExposure(out, input({ sunDirView: d }));
        const reference = angleOutsideReference(d, BROADCAST);
        if (reference < 20 * DEG) {
            // Where it matters (the cutoff is 15°): exact on a side, close at a corner.
            worst = Math.max(worst, Math.abs(out.thetaOutside - reference));
        } else {
            assert.ok(out.thetaOutside > LENS_CUTOFF, `${e}/${a}: far outside stays beyond the cutoff`);
        }
        if (reference === 0) {
            assert.equal(out.inFrame, true, `${e}/${a} in frame`);
            // UV = the projected direction.
            const tanV = Math.tan(0.5 * BROADCAST.fovV * DEG);
            assert.ok(Math.abs(out.sunUv[1] - (0.5 + 0.5 * (d.y / -d.z) / tanV)) < 1e-12);
        }
    }
    // Plane angles combined in quadrature are exact on a side and within ~0.2° at a corner here.
    assert.ok(worst < 0.25 * DEG, `angle outside the frame off by ${(worst / DEG).toFixed(3)}°`);
    // Behind the camera: far outside, inactive.
    lensExposure(out, input({ sunDirView: { x: 0, y: 0.2, z: 1 } }));
    assert.equal(out.active, false);
    assert.ok(out.thetaOutside > LENS_CUTOFF);
});

check('Helmet aperture: 1 up to the eyeport edge (the brow row, skewed like the brow), falls to 0 over the penumbra; TV and chase are open', () => {
    assert.equal(helmetAperture(-0.1), 1);
    assert.equal(helmetAperture(0), 1);
    assert.equal(helmetAperture(HELMET_APERTURE.penumbraDeg * DEG), 0);
    let previous = 1;
    for (let deg = 0; deg <= 20; deg += 0.25) {
        const value = helmetAperture(deg * DEG);
        assert.ok(value <= previous + 1e-15, `monotonic at ${deg}°`);
        previous = value;
    }
    // Along the frame: the aperture of a sun just above the top edge follows the brow's skew
    // (the edge is lower on the left, the helmet-centreline side).
    const out = createLensExposure();
    const tanV = Math.tan(0.5 * BROADCAST.fovV * DEG);
    const at = (u, rowsAbove) => {
        const ndcY = (2 * (1 + rowsAbove) - 1) * tanV;
        lensExposure(out, input({ sunDirView: { x: (2 * u - 1) * tanV * BROADCAST.aspect, y: ndcY, z: -1 } }));
        return out.aperture;
    };
    assert.ok(at(0.1, 0.02) < at(0.9, 0.02), 'left of centre the edge is lower, so the same sun is shaded more');
    for (const profile of ['tv', 'chase']) {
        lensExposure(out, input({ profile, sunDirView: sunInView(35, 0) }));
        assert.equal(out.aperture, 1, profile);
    }
});

check('D3 outcomes: a golden-hour sun driven into glares, a midday sun does not, the halo and clouds shade it, night and overcast', () => {
    const out = createLensExposure();
    // The in-frame veil: v0 · S, under the photosensitivity cap at this sun colour and exposure.
    const sunLuma = 0.2126 * 1 + 0.7152 * 0.95 + 0.0722 * 0.85;
    const v0 = Math.min(LENS_PROFILES.onboard.v0, LENS_VEIL_CAP / sunLuma);
    // Golden circuits: sun 24–30° up, straight ahead (broadcast frame top ≈ 18.7° above the horizon).
    lensExposure(out, input({ sunDirView: sunInView(24, 0) }));
    assert.equal(out.inFrame, false);
    assert.equal(out.active, true);
    assert.ok(out.veil > 0.3 * v0, `24°: veil ${out.veil}`);
    const golden24 = out.veil;
    lensExposure(out, input({ sunDirView: sunInView(24, 0, CHASE_TUNING.onboardPitch) }));
    console.log(`  golden sun 24° ahead: veil ${(golden24 / v0).toFixed(2)}·v0 at the tuning pitch, ${(out.veil / v0).toFixed(2)}·v0 at the shipped ${(CHASE_TUNING.onboardPitch / DEG).toFixed(1)}°`);
    lensExposure(out, input({ sunDirView: sunInView(30, 0) }));
    assert.ok(out.veil > 0 && out.veil < golden24, `30°: weaker (${out.veil})`);
    // Crest: the view pitches up by 5°, the same sun glares more.
    lensExposure(out, input({ sunDirView: sunInView(24, 0, BROADCAST.pitch - 5 * DEG) }));
    assert.ok(out.veil > golden24);
    // Midday sun: far outside, off on the CPU.
    for (const elevation of [45, 58]) {
        lensExposure(out, input({ sunDirView: sunInView(elevation, 0) }));
        assert.equal(out.active, false, `${elevation}°`);
        assert.equal(out.veil, 0);
    }
    // Sun low and in frame: the whole v0 · S, ghosts on.
    lensExposure(out, input({ sunDirView: sunInView(8, 10) }));
    assert.equal(out.inFrame, true);
    assert.ok(Math.abs(out.veil - v0) < 1e-12);
    assert.equal(out.ghosts, 1);
    // Off frame: no ghosts, ever.
    lensExposure(out, input({ sunDirView: sunInView(24, 0) }));
    assert.equal(out.ghosts, 0);
    // The halo hoop and the clouds shade the lens off frame (in frame the depth
    // taps do). The halo is a hard edge: it is the visibility pass's target
    // (offFrameVis), filtered on the GPU, not a factor of the gain.
    lensExposure(out, input({ sunDirView: sunInView(24, 0), haloVis: 0.5 }));
    assert.ok(Math.abs(out.veil - golden24) < 1e-12);
    assert.equal(out.offFrameVis, 0.5);
    assert.equal(out.edgeBlend, 1);
    assert.ok(Math.abs(out.veil * lensVeilTarget(0, out.offFrameVis, 1, out.edgeBlend) - 0.5 * golden24) < 1e-9);
    // A halo that hides the sun entirely keeps the lens active (the filter
    // then fades the veil out instead of the pass restarting at 0).
    lensExposure(out, input({ sunDirView: sunInView(24, 0), haloVis: 0 }));
    assert.equal(out.active, true);
    assert.equal(lensVeilTarget(1, out.offFrameVis, 1, out.edgeBlend), 0);
    lensExposure(out, input({ sunDirView: sunInView(24, 0), cloudT: 0.4 }));
    assert.ok(Math.abs(out.veil - 0.4 * golden24) < 1e-9);
    // Night: 0. Overcast: the sprite's 0.25.
    lensExposure(out, input({ sunDirView: sunInView(8, 10), night: true }));
    assert.equal(out.active, false);
    lensExposure(out, input({ sunDirView: sunInView(8, 10), sunSprite: 0.25 }));
    assert.ok(Math.abs(out.veil - 0.25 * LENS_PROFILES.onboard.v0) < 1e-12);
    // Wet: the onboard style's gain carries it; TV and chase take WET_LENS here.
    lensExposure(out, input({ profile: 'tv', sunDirView: sunInView(8, 10), wet: 1 }));
    assert.ok(Math.abs(out.strength - WET_LENS) < 1e-12);
    lensExposure(out, input({ sunDirView: sunInView(8, 10), wet: 1 }));
    assert.equal(out.strength, 1);
    lensExposure(out, input({ sunDirView: sunInView(8, 10), gain: 0.5 }));
    assert.equal(out.strength, 0.5);
    // Beyond the cutoff: off; the veil (gain × its visibility target) is
    // continuous at the frame edge, the disc fully visible there.
    const tanV = Math.tan(0.5 * BROADCAST.fovV * DEG);
    const justIn = { x: 0, y: tanV * 0.9999, z: -1 };
    const justOut = { x: 0, y: tanV * 1.0001, z: -1 };
    lensExposure(out, input({ sunDirView: justIn, haloVis: 0.2 }));
    const inside = out.veil * lensVeilTarget(1, out.offFrameVis, 1, out.edgeBlend);
    lensExposure(out, input({ sunDirView: justOut, haloVis: 0.2 }));
    const outside = out.veil * lensVeilTarget(1, out.offFrameVis, 1, out.edgeBlend);
    assert.ok(Math.abs(outside - inside) < 1e-3 * inside, 'no step at the edge');
    assert.ok(LENS_EDGE_BLEND > 0 && LENS_EDGE_BLEND < LENS_CUTOFF);
});

/**
 * The veil relative to the in-frame (unshaded) gain, veil / v0 (v0 under the
 * photosensitivity cap at this sun colour), before the R1 framing: the tuning
 * pitch (4.5°) with penumbraDeg 15. Rows: sun elevation 20…32° in 2° steps;
 * columns: 0, 10, 20 and 30° off the heading (step 5 sweep,
 * SP/step5/tunnel/veil-sweep.mjs).
 */
const PRE_R1_GOLDEN = Object.freeze({
    20: [1.0, 1.0, 0.91, 0.73],
    22: [0.77, 0.74, 0.64, 0.47],
    24: [0.52, 0.49, 0.4, 0.26],
    26: [0.31, 0.29, 0.22, 0.12],
    28: [0.16, 0.15, 0.1, 0.03],
    30: [0.06, 0.06, 0.03, 0.0],
    32: [0.01, 0.01, 0.0, 0.0],
});

check('D8/D11: without visualsV2 (no input.penumbraDeg) the helmet shade is the 15° tuning, unchanged: 0.27 of v0 at 24° at the R1 pitch', () => {
    const out = createLensExposure();
    const sunLuma = 0.2126 * 1 + 0.7152 * 0.95 + 0.0722 * 0.85;
    const v0 = Math.min(LENS_PROFILES.onboard.v0, LENS_VEIL_CAP / sunLuma);
    const pitch = CHASE_TUNING.onboardPitch;
    assert.equal(HELMET_APERTURE.penumbraDeg, 15);
    assert.equal(HELMET_APERTURE.penumbraDegV2, 30);
    for (const heading of [0, 10, 20, 30]) {
        for (let elevation = 20; elevation <= 32; elevation += 2) {
            lensExposure(out, input({ sunDirView: sunInView(elevation, heading, pitch) }));
            const plain = out.veil;
            lensExposure(out, input({ sunDirView: sunInView(elevation, heading, pitch), penumbraDeg: HELMET_APERTURE.penumbraDeg }));
            assert.equal(out.veil, plain, `the default is the 15° shade at ${elevation}° / ${heading}°`);
        }
    }
    lensExposure(out, input({ sunDirView: sunInView(24, 0, pitch) }));
    const flagOff = out.veil / v0;
    lensExposure(out, input({ sunDirView: sunInView(24, 0, pitch), penumbraDeg: HELMET_APERTURE.penumbraDegV2 }));
    const flagOn = out.veil / v0;
    console.log(`  golden sun 24° ahead at the R1 pitch: ${flagOff.toFixed(3)}·v0 without visualsV2, ${flagOn.toFixed(3)}·v0 with it`);
    assert.ok(flagOff > 0.24 && flagOff < 0.3, `flag off: ${flagOff}`);
    assert.ok(flagOn > flagOff, 'the retune only opens the shade');
    // A non-positive or missing value falls back to the default (no NaN aperture).
    for (const penumbraDeg of [0, -5, Number.NaN, undefined]) {
        lensExposure(out, input({ sunDirView: sunInView(24, 0, pitch), penumbraDeg }));
        assert.equal(out.veil / v0, flagOff);
    }
    assert.equal(helmetAperture(15 * DEG), 0);
    assert.ok(helmetAperture(15 * DEG, 30) > 0);
});

check('D8: with visualsV2 (penumbraDegV2) at the shipped R1 pitch a golden-hour sun driven into glares as before R1 (0.45–0.55 of v0 at 24°), midday stays dark, ghosts only in frame, the halo still occludes', () => {
    const out = createLensExposure();
    const sunLuma = 0.2126 * 1 + 0.7152 * 0.95 + 0.0722 * 0.85;
    const v0 = Math.min(LENS_PROFILES.onboard.v0, LENS_VEIL_CAP / sunLuma);
    const pitch = CHASE_TUNING.onboardPitch;
    const penumbraDeg = HELMET_APERTURE.penumbraDegV2;
    assert.ok(Math.abs(pitch - 7 * DEG) < 1e-9, 'the curve is pinned at the R1 pitch (7°): re-run the D8 sweep when it moves');
    const ratio = (elevation, heading) => {
        lensExposure(out, input({ sunDirView: sunInView(elevation, heading, pitch), penumbraDeg }));
        return out.veil / v0;
    };
    const at24 = ratio(24, 0);
    const at27 = ratio(27, 0);
    const at30 = ratio(30, 0);
    console.log(`  R1 golden curve (veil / v0, straight ahead): 24° ${at24.toFixed(3)}, 27° ${at27.toFixed(3)}, 30° ${at30.toFixed(3)} (before R1: 0.517 / 0.229 / 0.064)`);
    assert.ok(at24 >= 0.45 && at24 <= 0.55, `24° (Monza's golden sun): ${at24}`);
    assert.ok(at27 > 0.2 && at27 < 0.35, `27°: ${at27}`);
    assert.ok(at30 > 0 && at30 <= 0.1, `30° (Interlagos): ${at30}`);
    assert.ok(at24 > at27 && at27 > at30, 'higher suns glare less');
    let error = 0;
    let n = 0;
    for (const [elevation, row] of Object.entries(PRE_R1_GOLDEN)) {
        row.forEach((before, column) => {
            error += Math.abs(ratio(Number(elevation), column * 10) - before);
            n++;
        });
    }
    console.log(`  mean |R1 − pre-R1| over 20–32° up, 0–30° off the heading: ${(error / n).toFixed(3)} (0.153 with penumbraDeg 15)`);
    assert.ok(error / n < 0.08, `the golden window follows the pre-R1 curve: mean error ${error / n}`);
    // Midday: every circuit's sun from 45° up, any heading: ≤ 0.05 (it is off on the CPU).
    for (let elevation = 45; elevation <= 60; elevation += 1) {
        for (let heading = 0; heading <= 90; heading += 5) {
            const value = ratio(elevation, heading);
            assert.ok(value <= 0.05, `midday ${elevation}° / ${heading}°: ${value}`);
        }
    }
    // Ghosts only while the disc's centre is in frame, over the whole sweep.
    for (let elevation = 0; elevation <= 60; elevation += 1) {
        for (let heading = 0; heading <= 90; heading += 5) {
            lensExposure(out, input({ sunDirView: sunInView(elevation, heading, pitch), penumbraDeg }));
            assert.ok(out.inFrame || out.ghosts === 0, `ghosts off frame at ${elevation}° / ${heading}°`);
        }
    }
    // The pillar / hoop: a fully occluding halo drives the veil's target to 0 off frame.
    lensExposure(out, input({ sunDirView: sunInView(24, 0, pitch), haloVis: 0, penumbraDeg }));
    assert.equal(out.inFrame, false);
    assert.equal(lensVeilTarget(1, out.offFrameVis, 1, out.edgeBlend), 0);
    // TV and chase are open: the helmet's numbers never reach them.
    for (const profile of ['tv', 'chase']) {
        lensExposure(out, input({ profile, sunDirView: sunInView(24, 0, pitch), penumbraDeg }));
        assert.equal(out.aperture, 1, profile);
    }
});

check('Photosensitivity: the veil fully on vs off changes display luminance by ≤ 20 % (Neutral tone map), ≤ 10 % flicker-safe; ghosts off flicker-safe', () => {
    const out = createLensExposure();
    const luma = (c) => 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
    let worst = 0;
    let worstSafe = 0;
    for (const sunColor of [{ r: 1, g: 0.95, b: 0.85 }, { r: 3, g: 2.8, b: 2.4 }, { r: 0.4, g: 0.3, b: 0.2 }]) {
        for (const exposure of [0.5, 1, 2.2, 4]) {
            for (const dirt of [0, 0.25]) {
                for (const flickerSafe of [false, true]) {
                    lensExposure(out, input({ sunDirView: sunInView(6, 0), sunColor, exposure, dirt, flickerSafe }));
                    // The brightest pixel: at the sun, fully visible, dirt at its most.
                    const add = out.veil * veilShape(0) * (1 + VEIL_DIRT_GAIN * dirt);
                    for (const background of [0, 0.02, 0.18, 0.5, 0.9, 2, 8]) {
                        const base = [background, background, background];
                        const lit = [background + add * sunColor.r, background + add * sunColor.g, background + add * sunColor.b];
                        const delta = luma(neutralToneMap(lit, exposure)) - luma(neutralToneMap(base, exposure));
                        if (flickerSafe) {
                            worstSafe = Math.max(worstSafe, delta);
                        } else {
                            worst = Math.max(worst, delta);
                        }
                    }
                    if (flickerSafe) {
                        assert.equal(out.ghosts, 0);
                    }
                }
            }
        }
    }
    assert.ok(worst <= LENS_VEIL_CAP + 1e-9, `display change ${worst}`);
    assert.ok(worstSafe <= 0.5 * LENS_VEIL_CAP + 1e-9, `flicker-safe display change ${worstSafe}`);
    // The cap binds for a bright sun (else the test would prove nothing).
    lensExposure(out, input({ sunDirView: sunInView(6, 0), sunColor: { r: 3, g: 2.8, b: 2.4 }, exposure: 2 }));
    assert.ok(out.veil < LENS_PROFILES.onboard.v0);
    // The veil falls off monotonically with the distance from the sun.
    for (let r = 0; r < 3; r += 0.01) {
        assert.ok(veilShape(r + 0.01) < veilShape(r));
    }
    assert.equal(veilShape(0), 1);
});

check('TV ghosts lie on the line from the sun through the centre, on the side k gives; the starburst sits on the sun; a centred sun makes none', () => {
    const out = new Float32Array(GHOST_QUADS * 4);
    const aspect = 16 / 9;
    for (const [u, v] of [[0.8, 0.7], [0.2, 0.9], [0.65, 0.35], [0.95, 0.5]]) {
        ghostLayout(out, u, v, aspect, 30);
        const sx = (2 * u - 1) * aspect;
        const sy = 2 * v - 1;
        for (let i = 0; i < 6; i++) {
            const gx = out[i * 4] * aspect;
            const gy = out[i * 4 + 1];
            const cross = sx * gy - sy * gx;
            assert.ok(Math.abs(cross) < 1e-5, `ghost ${i} off the line (${cross})`);
            const along = (gx * sx + gy * sy) / (sx * sx + sy * sy);
            assert.ok(Math.abs(along + LENS_PROFILES.tv.ghostK[i]) < 1e-5, `ghost ${i} at −k·s`);
            assert.ok(out[i * 4 + 2] > 0);
        }
        assert.ok(Math.abs(out[24] - (2 * u - 1)) < 1e-6 && Math.abs(out[25] - sy) < 1e-6, 'starburst on the sun');
    }
    // Radii follow √(48°/fov): a 12° zoom makes them twice as big as at 48°.
    const zoom = ghostLayout(new Float32Array(GHOST_QUADS * 4), 0.8, 0.7, aspect, 12)[2];
    const wide = ghostLayout(new Float32Array(GHOST_QUADS * 4), 0.8, 0.7, aspect, 48)[2];
    assert.ok(Math.abs(zoom / wide - 2) < 1e-5);
    ghostLayout(out, 0.5, 0.5, aspect, 30);
    for (let i = 0; i < 6; i++) {
        assert.equal(out[i * 4 + 3], 0, 'a sun at the centre makes no ghosts');
    }
});

check('Visibility filters: R 0.06 s, G 0.15 s up / 0.25 s down, restart at the targets; the same at 30, 60 and 144 Hz', () => {
    const run = (hz, seconds, from, to, keepFirst = true) => {
        const state = new Float64Array(4);
        lensVisibilityStep(state, from, from, 0, 0);
        const frames = Math.round(seconds * hz);
        for (let i = 0; i < frames; i++) {
            lensVisibilityStep(state, to, to, 1 / hz, keepFirst ? 1 : 0);
        }
        return state;
    };
    const exact = (tau, seconds) => 1 - Math.exp(-seconds / tau);
    for (const seconds of [0.06, 0.15, 0.25, 0.5]) {
        for (const hz of [30, 60, 144]) {
            if (Math.abs(Math.round(seconds * hz) - seconds * hz) > 1e-9) {
                continue;
            }
            const up = run(hz, seconds, 0, 1);
            assert.ok(Math.abs(up[0] - exact(LENS_FILTER.ghostTau, seconds)) < 1e-9, `R ${hz} Hz ${seconds} s`);
            assert.ok(Math.abs(up[1] - exact(LENS_FILTER.veilRise, seconds)) < 1e-9, `G up ${hz} Hz ${seconds} s`);
            const down = run(hz, seconds, 1, 0);
            assert.ok(Math.abs(down[1] - (1 - exact(LENS_FILTER.veilFall, seconds))) < 1e-9, `G down ${hz} Hz ${seconds} s`);
        }
    }
    // 30/60/144 Hz at the same instants agree within 3 % (the plan's rate gate).
    for (const seconds of [0.1, 0.3, 0.6, 1]) {
        const a = run(30, seconds, 0, 1)[1];
        const b = run(60, seconds, 0, 1)[1];
        const c = run(144, Math.round(seconds * 144) / 144, 0, 1)[1];
        assert.ok(Math.abs(a - b) < 0.03 && Math.abs(c - b) < 0.03, `${seconds} s: ${a} ${b} ${c}`);
    }
    // keep 0: restart at the targets, no memory of flicker.
    const state = run(60, 1, 0, 1);
    lensVisibilityStep(state, 0.2, 0.4, 1 / 60, 0);
    assert.deepEqual([...state], [0.2, 0.4, 0, 0]);
});

check('Flicker: the sun through trees at 5 and 10 Hz ripples < 2 % of the display at the veil cap; one bridge is not held back', () => {
    for (const hz of [30, 60, 144]) {
        for (const flicker of [5, 10]) {
            const state = new Float64Array(4);
            lensVisibilityStep(state, 1, 1, 0, 0);
            const frames = 4 * hz;
            let low = Infinity;
            let high = -Infinity;
            let lowR = Infinity;
            let highR = -Infinity;
            for (let i = 0; i < frames; i++) {
                const t = i / hz;
                const on = Math.floor(t * 2 * flicker) % 2 === 0 ? 1 : 0;
                lensVisibilityStep(state, on, on, 1 / hz, 1);
                if (t >= 2) {
                    low = Math.min(low, state[1]);
                    high = Math.max(high, state[1]);
                    lowR = Math.min(lowR, state[0]);
                    highR = Math.max(highR, state[0]);
                }
            }
            const ripple = (high - low) * LENS_VEIL_CAP;
            assert.ok(ripple < 0.02, `${flicker} Hz at ${hz} Hz: display ripple ${ripple}`);
            assert.ok(highR - lowR < 0.12, `${flicker} Hz at ${hz} Hz: ghost ripple ${highR - lowR}`);
        }
    }
    // One bridge (0.3 s of shade): the veil still drops (the guard is for flicker, not for shade).
    const state = new Float64Array(4);
    lensVisibilityStep(state, 1, 1, 0, 0);
    let lowest = 1;
    for (let i = 0; i < 120; i++) {
        const on = i >= 30 && i < 48 ? 0 : 1;
        lensVisibilityStep(state, on, on, 1 / 60, 1);
        lowest = Math.min(lowest, state[1]);
    }
    assert.ok(lowest < 0.55, `a bridge must still dim the veil (lowest ${lowest})`);
});

check('Cutoff: the veil fades to 0 over the last LENS_CUTOFF_FADE before LENS_CUTOFF (a sideways sun never drops it in one step)', () => {
    const out = createLensExposure();
    // The TV profile (open aperture) and the onboard one, the sun swinging
    // sideways out of the frame at the horizon: θ is the angle past the side.
    for (const profile of ['onboard', 'tv', 'chase']) {
        const tanV = Math.tan(0.5 * BROADCAST.fovV * DEG);
        const halfH = Math.atan(tanV * BROADCAST.aspect);
        let previous = null;
        let worstStep = 0;
        let peak = 0;
        for (let deg = 0; deg <= 18; deg += 0.02) {
            const a = halfH + deg * DEG;
            lensExposure(out, input({ profile, sunDirView: { x: Math.sin(a), y: 0, z: -Math.cos(a) }, frame: BROADCAST }));
            const veil = out.veil * lensVeilTarget(1, out.offFrameVis, 1, out.edgeBlend);
            peak = Math.max(peak, veil);
            if (previous !== null) {
                worstStep = Math.max(worstStep, Math.abs(veil - previous));
            }
            previous = veil;
            if (out.thetaOutside >= LENS_CUTOFF) {
                assert.equal(veil, 0, `${profile}: 0 beyond the cutoff`);
                assert.equal(out.active, false);
            }
        }
        // 0.02° steps: the largest one is the falloff's slope, never a cliff.
        assert.ok(worstStep < 0.01 * peak, `${profile}: a ${worstStep} step in one 0.02° (peak ${peak})`);
    }
    assert.ok(LENS_CUTOFF_FADE > 0 && LENS_CUTOFF_FADE < LENS_CUTOFF - LENS_EDGE_BLEND);
});

check('Off frame: a halo edge rocked across the sun by the head\'s 7 Hz buzz ripples < 2 % of the display at the cap, flicker-safe too, at 30/60/144 Hz', () => {
    // The sun 20° up (a golden circuit) at the azimuth where the real halo
    // set's shadow edge crosses the eye (haloOccluders.js, the P26's hoop: a
    // sun 24° up already clears it), seen in the shipped view (camera.js's 7°
    // pitch), where it is off frame by more than the edge blend.
    const el = 20 * DEG;
    const dirAt = (azDeg) => {
        const az = azDeg * DEG;
        return [Math.sin(az) * Math.cos(el), Math.sin(el), -Math.cos(az) * Math.cos(el)];
    };
    let edge = null;
    for (let azDeg = -40; azDeg <= 40; azDeg += 0.05) {
        const v = haloVisibility([0, 0, 0], dirAt(azDeg), 1);
        if (edge === null || Math.abs(v - 0.5) < Math.abs(edge.v - 0.5)) {
            edge = { azDeg, v };
        }
    }
    assert.ok(Math.abs(edge.v - 0.5) < 0.25, `no halo edge found (closest ${edge.v})`);
    const sun = dirAt(edge.azDeg);
    // A bright sun and exposure: the cap binds (the worst case for the ripple).
    const bright = { r: 3, g: 2.8, b: 2.4 };
    const luma = 0.2126 * bright.r + 0.7152 * bright.g + 0.0722 * bright.b;
    const exposure = 1.5;
    const out = createLensExposure();
    const pitch = CHASE_TUNING.onboardPitch;
    const sunDirView = { x: sun[0], y: Math.sin(el + pitch), z: -Math.cos(el + pitch) };
    let crossingsSeen = 0;
    for (const flickerSafe of [false, true]) {
        const cap = (flickerSafe ? 0.5 : 1) * LENS_VEIL_CAP;
        for (const hz of [30, 60, 144]) {
            // Asphalt buzz (1–4 mm) and a kerb (12 mm), sideways and half that vertically.
            for (const amplitude of [0.00025, 0.001, 0.002, 0.004, 0.012]) {
                const state = new Float64Array(4);
                let low = Infinity;
                let high = -Infinity;
                let haloLow = 1;
                let haloHigh = 0;
                const p = [0, 0, 0];
                for (let i = 0; i < 4 * hz; i++) {
                    const t = i / hz;
                    const s = amplitude * Math.sin(2 * Math.PI * 7 * t);
                    p[0] = s;
                    p[1] = 0.5 * s;
                    const halo = haloVisibility(p, sun, 1);
                    haloLow = Math.min(haloLow, halo);
                    haloHigh = Math.max(haloHigh, halo);
                    lensExposure(out, input({ sunDirView, sunColor: bright, exposure, haloVis: halo, flickerSafe }));
                    assert.equal(out.inFrame, false);
                    assert.equal(out.edgeBlend, 1);
                    lensVisibilityStep(state, 0, lensVeilTarget(1, out.offFrameVis, 1, out.edgeBlend), 1 / hz, i === 0 ? 0 : 1);
                    if (t >= 2) {
                        // Display share at the sun: the linear veil × the sun's luma × exposure
                        // (the tone curve's slope is ≤ 1, lensExposure's cap argument).
                        const display = out.veil * state[1] * luma * exposure;
                        low = Math.min(low, display);
                        high = Math.max(high, display);
                    }
                }
                assert.ok(out.veil * luma * exposure <= cap + 1e-9, 'at most the cap');
                const ripple = high - low;
                assert.ok(ripple < 0.02, `${amplitude * 1000} mm at ${hz} Hz${flickerSafe ? ' flicker-safe' : ''}: ripple ${ripple.toFixed(4)} (halo ${haloLow.toFixed(2)}..${haloHigh.toFixed(2)})`);
                if (haloLow < LENS_FILTER.stateLow && haloHigh > LENS_FILTER.stateHigh) {
                    crossingsSeen++;
                }
            }
        }
    }
    // The buzz must really carry the edge across the sun (else this proves nothing).
    assert.ok(crossingsSeen >= 12, `only ${crossingsSeen} runs crossed the edge`);
    // The cap binds at this sun and exposure.
    lensExposure(out, input({ sunDirView, sunColor: bright, exposure, haloVis: 1 }));
    assert.ok(Math.abs(out.veil * luma * exposure - LENS_VEIL_CAP) < 1e-9, `cap not binding: ${out.veil * luma * exposure}`);
});

check('Purity: lensFlare.js imports nothing (no three.js, no DOM)', () => {
    const source = readFileSync(resolve(ROOT, 'resources/js/game/lensFlare.js'), 'utf8');
    const pure = source.slice(0, source.indexOf('// ---- GPU') === -1 ? source.length : source.indexOf('// ---- GPU'));
    assert.doesNotMatch(pure, /^import /m, 'the pure part has no imports');
    assert.doesNotMatch(pure, /\b(window|document|performance)\./);
});

/**
 * One frame as Game will run it: lensExposure for the onboard, TV and chase
 * profiles with a moving sun, the TV ghost layout, one filter step, at 30,
 * 60 and 144 Hz frame times.
 */
function probeFrame(leak) {
    const out = createLensExposure();
    const ghosts = new Float32Array(GHOST_QUADS * 4);
    const state = new Float64Array(4);
    const dir = { x: 0, y: 0.3, z: -1 };
    const view = input({ sunDirView: dir });
    const profiles = ['onboard', 'tv', 'chase'];
    const rates = new Float64Array([1 / 30, 1 / 60, 1 / 144]);
    const sink = [];
    return (i) => {
        dir.x = Math.sin(i * 0.01) * 0.6;
        dir.y = 0.2 + 0.3 * Math.cos(i * 0.013);
        view.profile = profiles[i % 3];
        view.wet = (i & 64) !== 0 ? 1 : 0;
        lensExposure(out, view);
        ghostLayout(ghosts, out.sunUv[0], out.sunUv[1], 16 / 9, 20 + (i % 40));
        lensVisibilityStep(state, out.inFrame ? 1 : 0, lensVeilTarget((i & 7) < 4 ? 1 : 0, out.offFrameVis, 1, out.edgeBlend), rates[i % 3], (i & 255) === 0 ? 0 : 1);
        if (leak) {
            sink.push({ i });
            if (sink.length > 64) {
                sink.length = 0;
            }
        }
    };
}

check('The per-frame path allocates nothing (allocation probe, TurboFan)', () => {
    const file = fileURLToPath(import.meta.url);
    const clean = probeAllocations(file, 'clean', { atMost: 2 });
    const leak = probeAllocations(file, 'leak');
    console.log(`   allocation probe: ${clean.toFixed(2)} B/frame clean, ${leak.toFixed(1)} B/frame leak control`);
    assert.ok(leak >= 16, `the control must be seen (${leak} B/frame)`);
    assert.ok(clean < 2, `${clean} B per frame`);
});

console.log(`lens-flare-selftest: ${checks} checks passed`);
