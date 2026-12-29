/**
 * Onboard post-processing: the grade pass (postfx.js) and the Ultra GTAO
 * (ultraPostfx.js) in the driver's-eye view, with the living cockpit's
 * layers: the visor (visorDirt.js), the pilot and broadcast finishes and the
 * wet variants.
 *
 *   node scripts/game/cockpit-post-selftest.mjs [--gpu | --no-gpu]
 *
 * CPU part (always): uniform contracts and defaults, the onboard bands on the
 * Padok P26 (a CPU z-buffer of the shipped template from the R1 eye over the
 * game's views and head yaws: the car rigid inside its car box, the road
 * world by the road test, walls 1.3–2 m beside the car world, the depth
 * band's fallback, the halo's depths and the mask's region; per-yaw table
 * printed), the car box against every tyre vertex steered, cambered and
 * rolled, the AO near fade against the car, the car mask's contract
 * (createOnboardCarMask, warm()), lifecycle (every GPU
 * resource freed exactly once), the per-frame helpers (flow centre, chassis
 * velocity, sun on screen), the depth feedback-loop fallback, the variant
 * choice, the program warm-up with and without KHR_parallel_shader_compile
 * (background links, stand-ins, compileGradePrograms), the visor-dirt data
 * (R pinned to the pre-living bytes, the splat list's pinned normalisation), the view →
 * uniform mapping of every living stage (visor, peel, water, haze ahead,
 * the blur between two drops (step 7 W7), brow, tint composer, jello,
 * shutter history and resets, the lens (ultra
 * D3: gains, the visibility pass's inputs and step-once semantics, the TV
 * ghost pass), the rigid car boxes (D2), the haze slots and the spray veil),
 * PadokComposer's rotating targets (Ultra), an allocation probe of the
 * per-frame path, and textual proofs: the chase path (uOnboard = 0, no
 * PADOK_LENS_VEIL) is the pre-onboard shader statement for statement, stages
 * 3–5 are identical in every variant, and the pilot keeps today's stage 2
 * text plus the D2 rigidity factors and the car wave 4 terms (withoutCarMask) only.
 *
 * GPU part (when a Chromium is installed; PADOK_CHROME=path overrides the
 * search): renders the real passes over synthetic scenes in headless
 * Chromium/SwiftShader and compares pixels — chase output bit-identical to
 * the frozen pre-onboard shader; the living pilot program within 1 LSB of the
 * frozen pre-living one (ONBOARD_LEGACY) with its new stages at 0; chassis,
 * cockpit overlay and sky untouched by the onboard speed blur while the road
 * streaks; near-field defocus; visor dirt (absorbs within its tint bound and visibly, cockpit layers
 * included, inner glint after a pull), the peel, a water bead's inverted
 * lens, the brow, jello, the broadcast shutter's laws, the lens visibility
 * pass against its JS reference, the veil and ghosts, rigid car boxes and
 * sparks in both blurs, the plume slots' guards, the spray veil's plume cap,
 * the haze ahead's cockpit guard; no AO near the eye; car wave 4: the road
 * test (the road nearer than the rigid band streaks, the car does not), the
 * car box (a wall beside the car streaks, the car does not) and the halo
 * mask (the halo blurs, a mirror inside its depths does not), on synthetic
 * frames and on the P26's own geometry in a 4× MSAA scene target with the
 * real mask pass (every halo texel masked, only body texels at its roots
 * besides; the pillar's ghost unmasked; the pillar's foot and the hoop's
 * sides at the frame edges blur only through the mask). Takes ~15–60 s
 * (browser start-up and SwiftShader); --gpu fails when no browser is found,
 * --no-gpu skips the part, --verbose prints every GPU check's numbers.
 */

import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { dirname, extname, join, normalize, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

import * as THREE from 'three';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';
import { GTAOShader } from 'three/addons/shaders/GTAOShader.js';

import { CHASE_TUNING, onboardVerticalFov } from '../../resources/js/game/camera.js';
import { CAMBER_RAD } from '../../resources/js/game/car.js';
import { PADOK_CAR_BOOT } from '../../resources/js/game/carBoot.generated.js';
import { DESIGN_EYE_BODY, ONBOARD_EYE } from '../../resources/js/game/cockpitFraming.js';
import { HEAD_MOTION_TUNING } from '../../resources/js/game/headMotion.js';
import { KERB_PROFILE } from '../../resources/js/game/mesh.js';
import { CAR } from '../../resources/js/game/physics.js';
import { createOnboardPostView, jelloUniform, onboardPostView } from '../../resources/js/game/onboardPostView.js';
import {
    DEFOCUS_FLOOR_ANGLE,
    DEFOCUS_FLOOR_ANGLE_MASK,
    DEFOCUS_MAX_PX,
    FAR_SPRITE_DEPTH_GAP,
    FLARE,
    GRADE_DEFAULTS,
    GRADE_ONBOARD,
    GRADE_SHADER,
    HAZE_SLOTS,
    LENS_COST,
    LENS_SOURCE,
    ONBOARD_CAR_BOX,
    ONBOARD_CAR_MASK,
    ONBOARD_UNMASKED_SPEED,
    PROGRAM_SETTLE_MS,
    RIGID_MAX,
    SHUTTER,
    SPRAY_GLOWS,
    SPRAY_TAU_SAMPLES,
    VISOR_DIRT_SIZE,
    VISOR_GRADE,
    VISOR_TINT_SMOKE,
    WATER_TEXTURE,
    bindGradeInputs,
    bloomTextureOf,
    chassisVelocity,
    compileGradePrograms,
    createGradePass,
    createLensGhostPass,
    createOnboardCarMask,
    preserveSceneAlpha,
    setGrade,
    sunOnScreen,
    updateGradeView,
    visorDirtData,
    waterTextureWidth,
    writeOnboardGrade,
} from '../../resources/js/game/postfx.js';
import {
    AO_FAR_FADE,
    AO_NEAR_FADE,
    createUltraGtaoPass,
    nearSkippingGtaoFragment,
} from '../../resources/js/game/ultraPostfx.js';
import { pillarShellTriangles } from '../../resources/js/game/haloFit.js';
import { DIRT_REVEAL_FLOOR } from '../../resources/js/game/cockpitShared.js';
import { BEADS, rasterizeWater } from '../../resources/js/game/visor.js';
import { LENS_PROFILES, createLensExposure, lensExposure } from '../../resources/js/game/lensFlare.js';
import {
    SPECK_STRIDE,
    SPLAT_STRIDE,
    VISOR_DIRT_NORMALISATION,
    VISOR_DIRT_SPECKS,
    measureVisorDirtNormalisation,
    visorDirtSplats,
} from '../../resources/js/game/visorDirt.js';
import { ALLOCATION_PROBE_FLAG, probeAllocations, reportAllocations } from './lib/allocation-probe.mjs';
import { loadShippedCarTemplate } from './lib/car-template.mjs';

/** A second visorDirt.js instance whose splat list is built first (the lowPower overlay's order). */
const LIST_FIRST_DIRT = await import('../../resources/js/game/visorDirt.js?list-first');

if (process.argv[2] === ALLOCATION_PROBE_FLAG) {
    reportAllocations(probeFrame(process.argv[3] === 'leak'), { frames: 5000 });
    process.exit(0);
}

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const args = new Set(process.argv.slice(2));

/**
 * The grade fragment as it was before the onboard stages (commit 710dfe5).
 * The chase path must stay exactly this; the GPU part renders it side by side
 * with the live pass.
 */
const LEGACY_GRADE_FRAGMENT = /* glsl */ `
        uniform sampler2D tDiffuse;
        uniform sampler2D tNoise;
        uniform float uSat;
        uniform vec3 uWarm;
        uniform vec3 uLift;
        uniform vec3 uSplitHigh;
        uniform float uContrast;
        uniform float uVignette;
        uniform float uGrain;
        uniform float uAberration;
        uniform float uSpeed;
        uniform vec2 uCenter;
        uniform vec4 uHaze;
        uniform float uTime;
        uniform float uFrame;
        uniform float uAspect;
        varying vec2 vUv;

        const vec3 LUMA = vec3(0.2126, 0.7152, 0.0722);

        // pcg3d (Jarzynski & Olano, 2020): целочислен хеш, стабилен при
        // големи координати/кадри — sin-базираните се разпадат на шарки,
        // щом аргументът надхвърли точността на float.
        float hashPixel(vec2 p, float frame) {
            uvec3 v = uvec3(uvec2(p), uint(frame));
            v = v * 1664525u + 1013904223u;
            v.x += v.y * v.z;
            v.y += v.z * v.x;
            v.z += v.x * v.y;
            v ^= v >> 16u;
            v.x += v.y * v.z;
            return float(v.x) / 4294967296.0;
        }

        void main() {
            vec2 uv = vUv;

            // 1. Heat haze над ауспуха: uHaze = (x, y, радиус, амплитуда).
            //    Ръбовете на smoothstep са ВЪЗХОДЯЩИ (GLSL ES 3.00 §8.3:
            //    edge0 >= edge1 е недефинирано), а радиус 0 се прескача —
            //    иначе делението вътре дава NaN, който тече в UV-то и във
            //    всеки следващ tap от tDiffuse.
            if (uHaze.w > 0.0 && uHaze.z > 0.0) {
                vec2 d = (vUv - uHaze.xy) * vec2(uAspect, 1.0);
                float m = uHaze.w * (1.0 - smoothstep(uHaze.z * 0.3, uHaze.z, length(d)));
                vec2 n = texture2D(tNoise, vUv * vec2(6.0, 12.0) + vec2(0.0, -uTime * 1.6)).xy - 0.5;
                uv += n * 0.018 * m;
            }

            // 2. Радиално размазване + хроматична аберация (само със скорост).
            vec2 dir = uv - uCenter;
            float mask = smoothstep(0.12, 0.6, length(dir * vec2(uAspect, 1.0))) * uSpeed * uSpeed;
            vec3 col;
            if (mask > 0.002) {
                vec2 ca = dir * uAberration * mask;
                col = vec3(0.0);
                for (int i = 0; i < 8; i++) {
                    vec2 o = uv - dir * (float(i) / 8.0) * 0.045 * mask;
                    col += vec3(
                        texture2D(tDiffuse, o - ca).r,
                        texture2D(tDiffuse, o).g,
                        texture2D(tDiffuse, o + ca).b
                    );
                }
                col *= 0.125;
            } else {
                col = texture2D(tDiffuse, uv).rgb;
            }

            // 3. Грейд.
            col = max(mix(vec3(0.18), col, uContrast), 0.0);
            float luma = dot(col, LUMA);
            col = mix(vec3(luma), col, uSat);
            col *= uWarm;
            col += uLift * max(0.0, 1.0 - luma);
            col *= 1.0 + uSplitHigh * smoothstep(0.5, 1.5, luma);

            // 4. Винетка.
            float d = distance(vUv, vec2(0.5));
            col *= 1.0 - smoothstep(0.55, 0.95, d) * (uVignette + 0.14 * uSpeed);

            // 5. Дитър ±½ LSB на изхода (виж заглавния коментар).
            float outLuma = max(dot(col, LUMA), 1e-4);
            float lsb = (1.0 / 255.0) * clamp(2.3 * pow(outLuma, 0.58), 0.15, 1.5);
            col += (hashPixel(gl_FragCoord.xy, uFrame) - 0.5) * lsb * uGrain;

            gl_FragColor = vec4(col, 1.0);
        }
    `;

const LEGACY_GRADE_VERTEX = /* glsl */ `
        varying vec2 vUv;
        void main() {
            vUv = uv;
            gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
        }
    `;

/**
 * ONBOARD_LEGACY: the whole grade fragment as it was right before the living
 * cockpit (2026-09-23, the PDK-26 wave), with its GLSL constants expanded.
 * Compiled with PADOK_ONBOARD it is the pre-living pilot finish; the GPU
 * part renders it beside the live pilot variant with the new stages at 0
 * (visor spec V4: within 1 LSB).
 */
const ONBOARD_LEGACY_FRAGMENT = /* glsl */ `
        uniform sampler2D tDiffuse;
        uniform sampler2D tNoise;
        uniform sampler2D tDepth;
        uniform sampler2D tBloom;
        uniform sampler2D tDirt;
        uniform float uSat;
        uniform vec3 uWarm;
        uniform vec3 uLift;
        uniform vec3 uSplitHigh;
        uniform float uContrast;
        uniform float uVignette;
        uniform float uGrain;
        uniform float uAberration;
        uniform float uSpeed;
        uniform vec2 uCenter;
        uniform vec4 uHaze;
        uniform float uTime;
        uniform float uFrame;
        uniform float uAspect;
        uniform float uOnboard;
        uniform vec2 uFlowCenter;
        uniform vec2 uFlowDepth;
        uniform vec2 uRigidDepth;
        uniform vec2 uNearField;
        uniform float uNear;
        uniform float uFar;
        uniform float uFocalY;
        uniform float uDefocusPx;
        uniform float uDirt;
        varying vec2 vUv;

        const vec3 LUMA = vec3(0.2126, 0.7152, 0.0722);

        // pcg3d (Jarzynski & Olano, 2020): целочислен хеш, стабилен при
        // големи координати/кадри — sin-базираните се разпадат на шарки,
        // щом аргументът надхвърли точността на float.
        float hashPixel(vec2 p, float frame) {
            uvec3 v = uvec3(uvec2(p), uint(frame));
            v = v * 1664525u + 1013904223u;
            v.x += v.y * v.z;
            v.y += v.z * v.x;
            v.z += v.x * v.y;
            v ^= v >> 16u;
            v.x += v.y * v.z;
            return float(v.x) / 4294967296.0;
        }

        #ifdef PADOK_ONBOARD
        #include <packing>

        // The driver's eye: ~3 mm pupil, focused far down the road.
        const float PUPIL_DIAMETER = 0.003;
        const float FOCUS_DISTANCE = 50.0;
        // uDefocusPx is specified at this many lines; UV radii scale with it.
        const float REFERENCE_LINES = 1080.0;
        // Defocus region floor as a tangent below the view axis: 6° below the
        // chassis horizontal, less the view's pitch (DEFOCUS_FLOOR_ANGLE).
        uniform float uDefocusFloorTan;
        const int DEFOCUS_TAPS = 12;
        // Visor dirt gain on faint bloom: a full-density smudge adds up to
        // DIRT_RESPONSE · uDirt times the glow it sits in, saturating at uDirt
        // near a light's core (1 − 1/e of it where the glow is 1/DIRT_RESPONSE).
        const float DIRT_RESPONSE = 8.0;
        const vec2 VOGEL[12] = vec2[12](vec2(0.204124, 0.000000), vec2(-0.260699, 0.238822), vec2(0.039904, -0.454688), vec2(0.328595, 0.428593), vec2(-0.603011, -0.106664), vec2(0.571225, -0.363367), vec2(-0.191064, 0.710747), vec2(-0.364379, -0.701590), vec2(0.790557, 0.288710), vec2(-0.822442, 0.339492), vec2(0.396472, -0.847237), vec2(0.292982, 0.934074));

        // Spatially even per-pixel rotation/jitter (Jimenez 2014). Frame-
        // constant on purpose: without TAA a per-frame seed only shimmers.
        float interleavedGradientNoise(vec2 p) {
            return fract(52.9829189 * fract(dot(p, vec2(0.06711056, 0.00583715))));
        }

        // Linear view distance (m); the cleared sky reads as uFar.
        float viewDistance(vec2 p) {
            return -perspectiveDepthToViewZ(textureLod(tDepth, p, 0.0).r, uNear, uFar);
        }

        // Cockpit coverage from scene alpha (see the header): 0 = camera-space
        // cockpit layer, 1 = world. Soft, because MSAA resolves edge alpha.
        float coverage(float alpha) {
            return smoothstep(0.2, 0.6, alpha);
        }

        // 1 = world (may streak), 0 = moves with the eye (stays sharp).
        float worldWeight(float dist, float alpha) {
            float world = smoothstep(uRigidDepth.x, uRigidDepth.y, dist) * coverage(alpha);
            return mix(1.0, world, clamp(uOnboard, 0.0, 1.0));
        }

        // Taps read colour, coverage and depth from ONE texel. Bilinear colour
        // beside nearest-filtered depth would let a rigid edge's colour into a
        // tap whose depth says "world" (a dark fringe in the streaks).
        vec2 texelCentre(vec2 p, vec2 size) {
            return (floor(p * size) + 0.5) / size;
        }

        // Radius of the eye's circle of confusion in screen-height units:
        // angle = pupil · |1/d − 1/focus|, and uFocalY = cot(vfov/2) turns an
        // angle into NDC (half of it into UV).
        float cocRadius(float dist) {
            return PUPIL_DIAMETER * abs(1.0 / max(dist, 1e-3) - 1.0 / FOCUS_DISTANCE) * uFocalY * 0.25;
        }

        // 1 = close enough to count as near field (the halo), 0 = not.
        // Distance decides, not the circle of confusion: an eye focused at
        // 50 m blurs the mirrors and front tyres by ~1.3 px as well, and they
        // are what the raised eye exists to show.
        float nearField(float dist) {
            return 1.0 - smoothstep(uNearField.x, uNearField.y, dist);
        }

        // Stage 1b. The defocused pixel is rgb + a · (its own world colour):
        // a = 1 where no near-field light lands, 0 where only the blurred near
        // field and the local far average show. Keeping the own colour out of
        // rgb lets the speed blur stream it (onboardColor), so a faint spill
        // does not freeze a ring of road around a blurred edge.
        // Single exit throughout: ANGLE's HLSL backend warns about early
        // returns ("potentially uninitialized variable") on every compile.
        vec4 nearFieldDefocus(vec2 uv, vec4 c0, float d0, vec2 size) {
            vec4 result = vec4(0.0, 0.0, 0.0, 1.0);
            float texel = 1.0 / size.y;
            float floorY = 0.5 - 0.5 * uDefocusFloorTan * uFocalY;
            float region = smoothstep(floorY, floorY + 0.02, uv.y)
                * smoothstep(0.08, 0.16, uv.x) * (1.0 - smoothstep(0.84, 0.92, uv.x));
            float centreCover = coverage(c0.a);
            if (region * centreCover > 0.0) {
                // Pre-test: no near field within the largest possible radius
                // means no near-field light can land here.
                float limit = uDefocusPx / REFERENCE_LINES;
                vec2 ax = vec2(0.85 * limit / uAspect, 0.0);
                vec2 ay = vec2(0.0, 0.85 * limit);
                float nearest = min(
                    min(d0, viewDistance(uv + ax)),
                    min(viewDistance(uv - ax), min(viewDistance(uv + ay), viewDistance(uv - ay)))
                );
                float reach = min(cocRadius(nearest), limit);
                if (nearest < uNearField.y && reach >= texel) {
                    // Scatter-as-gather over a disc of radius reach. Each of
                    // the 13 samples (centre + disc) stands for 1/13 of the
                    // pupil. A near sample spreads its light over its own
                    // circle of confusion: it lands here only if that circle
                    // reaches this pixel, and a smaller circle is
                    // proportionally brighter (reach²/coc², capped so one tap
                    // cannot dominate). Far samples only supply what a blurred
                    // near edge reveals behind it.
                    float spin = 6.2831853 * interleavedGradientNoise(gl_FragCoord.xy);
                    mat2 rotation = mat2(cos(spin), sin(spin), -sin(spin), cos(spin));
                    float nearCoc = 0.5 * texel;
                    float centreCoc = min(cocRadius(d0), limit);
                    float centreNearness = step(nearCoc, centreCoc) * nearField(d0);
                    float centreNear = centreNearness * centreCover;
                    float centreWeight = centreNear * min(reach * reach / max(centreCoc * centreCoc, 1e-10), 4.0);
                    vec3 nearSum = c0.rgb * centreWeight;
                    float nearWeight = centreWeight;
                    float centreFar = centreCover * (1.0 - centreNearness);
                    vec3 farSum = c0.rgb * centreFar;
                    float farWeight = centreFar;
                    for (int i = 0; i < DEFOCUS_TAPS; i++) {
                        vec2 disc = rotation * VOGEL[i];
                        vec2 q = texelCentre(uv + disc * reach * vec2(1.0 / uAspect, 1.0), size);
                        vec4 tap = textureLod(tDiffuse, q, 0.0);
                        float tapDist = viewDistance(q);
                        float tapCoc = min(cocRadius(tapDist), limit);
                        float tapCover = coverage(tap.a);
                        float tapNear = step(nearCoc, tapCoc) * nearField(tapDist);
                        float dist = length((q - uv) * vec2(uAspect, 1.0));
                        float w = tapCover * tapNear
                            * smoothstep(dist - texel, dist + texel, tapCoc)
                            * min(reach * reach / max(tapCoc * tapCoc, 1e-10), 4.0);
                        nearSum += tap.rgb * w;
                        nearWeight += w;
                        float f = tapCover * (1.0 - tapNear);
                        farSum += tap.rgb * f;
                        farWeight += f;
                    }

                    float occlusion = min(nearWeight / float(DEFOCUS_TAPS + 1), 1.0);
                    if (occlusion > 0.0) {
                        vec3 nearColor = nearSum / nearWeight;
                        vec3 farColor = farWeight > 0.0 ? farSum / farWeight : nearColor;
                        // Behind the spilled near light: a near pixel's blurred
                        // edge reveals the far surface around it (farColor). A
                        // far pixel keeps its own colour under a faint spill but
                        // takes the local far average under a strong one: MSAA
                        // resolves depth from ONE sample, so a silhouette pixel
                        // can read "far" while its colour is half pillar — kept
                        // as is, it would leave a dark line along the blurred
                        // edge. own = the share of the pixel's own colour.
                        float own = (1.0 - centreNear) * (1.0 - smoothstep(0.0, 0.3, occlusion));
                        vec3 spilled = (1.0 - occlusion) * (1.0 - own) * farColor + occlusion * nearColor;
                        result = vec4(region * spilled, 1.0 - region + region * (1.0 - occlusion) * own);
                    }
                }
            }
            return result;
        }

        // Stages 1b + 2' (onboard replacement of stage 2).
        vec3 onboardColor(vec2 uv) {
            vec4 c0 = texture2D(tDiffuse, uv);
            float d0 = viewDistance(uv);
            vec2 size = vec2(textureSize(tDiffuse, 0));
            vec4 defocused = vec4(0.0, 0.0, 0.0, 1.0);
            if (uDefocusPx > 0.0) {
                defocused = nearFieldDefocus(uv, c0, d0, size);
            }

            // The pixel's own world colour, streamed by the speed blur unless
            // the defocus left none of it.
            vec3 own = c0.rgb;
            if (defocused.a > 0.001) {
                float onboard = clamp(uOnboard, 0.0, 1.0);
                vec2 dir = uv - mix(uCenter, uFlowCenter, onboard);
                float world0 = worldWeight(d0, c0.a);
                // 1/d − 1/far: the cleared sky is at infinity, not at the far plane.
                float flow = mix(1.0, clamp(uFlowDepth.x * (1.0 / max(d0, 1e-3) - 1.0 / uFar), 0.0, uFlowDepth.y), onboard);
                float mask = smoothstep(0.03, 0.35, length(dir * vec2(uAspect, 1.0)))
                    * uSpeed * uSpeed * world0 * flow;
                if (mask > 0.002) {
                    // Tap 0 is the pixel itself; the jitter turns the 7 other
                    // copies' steps into fine noise at the long onboard lengths.
                    float jitter = interleavedGradientNoise(gl_FragCoord.xy) - 0.5;
                    vec3 sum = c0.rgb * world0;
                    float weight = world0;
                    for (int i = 1; i < 8; i++) {
                        vec2 o = texelCentre(uv - dir * ((float(i) + jitter) / 8.0) * 0.045 * mask, size);
                        vec4 tap = textureLod(tDiffuse, o, 0.0);
                        float w = worldWeight(viewDistance(o), tap.a);
                        sum += tap.rgb * w;
                        weight += w;
                    }
                    own = sum / weight;
                }
            }
            return defocused.rgb + own * defocused.a;
        }
        #endif

        void main() {
            vec2 uv = vUv;

            // 1. Heat haze над ауспуха: uHaze = (x, y, радиус, амплитуда).
            //    Ръбовете на smoothstep са ВЪЗХОДЯЩИ (GLSL ES 3.00 §8.3:
            //    edge0 >= edge1 е недефинирано), а радиус 0 се прескача —
            //    иначе делението вътре дава NaN, който тече в UV-то и във
            //    всеки следващ tap от tDiffuse.
            if (uHaze.w > 0.0 && uHaze.z > 0.0) {
                vec2 d = (vUv - uHaze.xy) * vec2(uAspect, 1.0);
                float m = uHaze.w * (1.0 - smoothstep(uHaze.z * 0.3, uHaze.z, length(d)));
                vec2 n = texture2D(tNoise, vUv * vec2(6.0, 12.0) + vec2(0.0, -uTime * 1.6)).xy - 0.5;
                uv += n * 0.018 * m;
            }

            vec3 col;
            #ifdef PADOK_ONBOARD
                col = onboardColor(uv);
                // Visor dirt catches the light where bloom is (sun, lamp
                // heads) and nowhere else. The bloom target's alpha is its
                // blend weight, so rgb·a is what bloom adds to the frame. The
                // response is linear in faint glow (a smudge adds at most
                // DIRT_RESPONSE · uDirt times the glow under it) and
                // saturates at uDirt: visible bloom spans ~0.005 in a halo to
                // ~8 at the sun's core, so a plain linear gain is either
                // unseen in the halo or a white blob at the core.
                if (uDirt > 0.0) {
                    vec4 glow = textureLod(tBloom, vUv, 0.0);
                    vec3 visible = glow.rgb * glow.a;
                    float level = dot(visible, LUMA);
                    vec3 tint = min(visible / max(level, 1e-4), vec3(3.0));
                    float dirt = textureLod(tDirt, vec2(vUv.x, vUv.y / uAspect), 0.0).r;
                    col += tint * (1.0 - exp(-DIRT_RESPONSE * level)) * dirt * uDirt;
                }
            #else
                // 2. Радиално размазване + хроматична аберация (само със скорост).
                vec2 dir = uv - uCenter;
                float mask = smoothstep(0.12, 0.6, length(dir * vec2(uAspect, 1.0))) * uSpeed * uSpeed;
                if (mask > 0.002) {
                    vec2 ca = dir * uAberration * mask;
                    col = vec3(0.0);
                    for (int i = 0; i < 8; i++) {
                        vec2 o = uv - dir * (float(i) / 8.0) * 0.045 * mask;
                        col += vec3(
                            texture2D(tDiffuse, o - ca).r,
                            texture2D(tDiffuse, o).g,
                            texture2D(tDiffuse, o + ca).b
                        );
                    }
                    col *= 0.125;
                } else {
                    col = texture2D(tDiffuse, uv).rgb;
                }
            #endif

            // 3. Грейд.
            col = max(mix(vec3(0.18), col, uContrast), 0.0);
            float luma = dot(col, LUMA);
            col = mix(vec3(luma), col, uSat);
            col *= uWarm;
            col += uLift * max(0.0, 1.0 - luma);
            col *= 1.0 + uSplitHigh * smoothstep(0.5, 1.5, luma);

            // 4. Винетка.
            float d = distance(vUv, vec2(0.5));
            col *= 1.0 - smoothstep(0.55, 0.95, d) * (uVignette + 0.14 * uSpeed);

            // 5. Дитър ±½ LSB на изхода (виж заглавния коментар).
            float outLuma = max(dot(col, LUMA), 1e-4);
            float lsb = (1.0 / 255.0) * clamp(2.3 * pow(outLuma, 0.58), 0.15, 1.5);
            col += (hashPixel(gl_FragCoord.xy, uFrame) - 0.5) * lsb * uGrain;

            gl_FragColor = vec4(col, 1.0);
        }
    `;

/** sha256 of the pre-living R8 visor-dirt bytes (visorDirtData before visorDirt.js). */
const LEGACY_DIRT_R_SHA256 = 'd3f60b316fe17419ab892c81a5c9a6cb042403614f0201dc5032a1232a494d71';

/** The program variants by their defines (chaseLens: the chase program with visualsV2). */
const VARIANTS = Object.freeze({
    chase: [],
    chaseLens: ['PADOK_LENS_VEIL'],
    onboard: ['PADOK_ONBOARD'],
    onboardWet: ['PADOK_ONBOARD', 'PADOK_VISOR_WET'],
    broadcast: ['PADOK_ONBOARD', 'PADOK_BROADCAST', 'PADOK_LENS_VEIL'],
    broadcastWet: ['PADOK_ONBOARD', 'PADOK_BROADCAST', 'PADOK_VISOR_WET', 'PADOK_LENS_VEIL'],
});
const OUR_DEFINES = new Set(['PADOK_ONBOARD', 'PADOK_BROADCAST', 'PADOK_VISOR_WET', 'PADOK_LENS_VEIL', 'PADOK_CAR_AHEAD']);

/** The onboard variants with visualsV2 (createGradePass carAhead): the car-ahead stages compiled in. */
const CAR_AHEAD_VARIANTS = Object.freeze(Object.fromEntries(Object.entries(VARIANTS)
    .filter(([, defines]) => defines.includes('PADOK_ONBOARD'))
    .map(([name, defines]) => [`${name}CarAhead`, [...defines, 'PADOK_CAR_AHEAD']])));

/**
 * The pilot's stage 2 against the pin: the live text with the D2 rigidity
 * factors (`* rigidKeep(p, alpha)`, normalised) taken out must be the pinned
 * text exactly: D2 adds nothing else to the pinned functions.
 */
function withoutRigidity(normalised) {
    return normalised.replace(/\*rigid(?:Keep|Pick)\([^()]*\)/g, '');
}

/**
 * The car wave 4 onboard changes (W4-13: the halo mask and the road test)
 * mapped back onto the pin: worldWeight takes the sample's UV, the defocus
 * reads its near class through nearness (the centre) and tapMask (the taps,
 * which skip their depth off the halo), skips the depth pre-test away from
 * the halo (haloNearby), takes its pre-test reach and its region's side bands
 * through uCarMask. Nothing else may differ. With uCarMask 0 the new code is
 * the pinned maths exactly (haloNearby true, nearness = nearField, tapMask 1,
 * the pinned region); the GPU part proves it.
 */
function withoutCarMask(normalised) {
    return normalised
        .replace(/worldWeight\((?:uv|o|q|vUv),/g, 'worldWeight(')
        .replace('nearness(uv,d0)', 'nearField(d0)')
        .replace('float tapMask=uCarMask>0.5?textureLod(tCarMask,q,0.0).r:1.0;float tapDist=tapMask>0.0?viewDistance(q):uFar;', 'float tapDist=viewDistance(q);')
        .replace('float tapNear=step(nearCoc,tapCoc)*(uCarMask>0.5?tapMask:nearField(tapDist));', 'float tapNear=step(nearCoc,tapCoc)*nearField(tapDist);')
        .replace('float nearest=haloNearby(uv,ax,ay)?min(', 'float nearest=min(')
        .replace('):uFar;float reach=', ');float reach=')
        .replace('nearest<(uCarMask>0.5?NEAR_REACH:uNearField.y)&&', 'nearest<uNearField.y &&')
        .replace('float region=smoothstep(floorY,floorY+0.02,uv.y);if(uCarMask<0.5){region=region*smoothstep(0.08,0.16,uv.x)*(1.0-smoothstep(0.84,0.92,uv.x));}',
            'float region=smoothstep(floorY,floorY+0.02,uv.y)*smoothstep(0.08,0.16,uv.x)*(1.0-smoothstep(0.84,0.92,uv.x));');
}

/**
 * worldWeight with the car box and the road test (car wave 4, E31),
 * normalised. With the box (uCarReach > 0) a pixel is world unless it lies
 * inside the player's box and above the road. Without it (uCarReach 0) the
 * else branch is the pinned body with `world` raised to 1 on the road inside
 * the band; onGround is 0 without a road (uGround.w = GROUND_OFF), and
 * max(world, 0) = world, so the product and its order are the pinned ones
 * then (the GPU part proves it bit for bit).
 */
const CAR_WORLD_WEIGHT = 'float world=1.0;if(uCarReach>0.0){if(dist<uCarReach){vec3 view=viewPoint(p,dist);vec3 b=abs((uCarBox*vec4(view,1.0)).xyz);'
    + 'world=max(smoothstep(1.0,CAR_BOX_EDGE,max(max(b.x,b.y),b.z)),onGround(view));}}'
    + 'else{world=smoothstep(uRigidDepth.x,uRigidDepth.y,dist);if(world<1.0){world=max(world,onGround(viewPoint(p,dist)));}}'
    + 'return mix(1.0,world*coverage(alpha),clamp(uOnboard,0.0,1.0));';

let checks = 0;
function check(name, test) {
    test();
    checks++;
    console.log(`OK ${name}`);
}

/** Strips comments and whitespace; `vec3 col;` may move between scopes. */
function normalizeGlsl(source) {
    return source
        .replace(/\/\*[\s\S]*?\*\//g, ' ')
        .replace(/\/\/[^\n]*/g, ' ')
        .replace(/\bvec3 col;/g, ' ')
        .replace(/\s+/g, ' ')
        .replace(/\s*([{}();,=+\-*/<>?:])\s*/g, '$1')
        .trim();
}

/**
 * @param {string} source
 * @param {number} open Index of a '{'
 * @returns {number} Index of its matching '}'
 */
function matchingBrace(source, open) {
    let depth = 0;
    for (let i = open; i < source.length; i++) {
        if (source[i] === '{') {
            depth++;
        } else if (source[i] === '}') {
            depth--;
            if (depth === 0) {
                return i;
            }
        }
    }
    throw new Error('unbalanced braces');
}

/** @returns {string} Body of `void main() { … }` */
function mainBody(source) {
    const start = source.indexOf('void main()');
    const open = source.indexOf('{', start);
    return source.slice(open + 1, matchingBrace(source, open));
}

/** @returns {string} Body of the GLSL function `name` */
function functionBody(source, signature) {
    const start = source.indexOf(signature);
    assert.ok(start >= 0, `missing ${signature}`);
    const open = source.indexOf('{', start);
    return source.slice(open + 1, matchingBrace(source, open));
}

/**
 * The fragment as one program variant compiles it: `#ifdef`/`#ifndef` blocks
 * of our defines kept or dropped (with their `#else` counterparts), every
 * other preprocessor line passed through.
 *
 * @param {string} source
 * @param {boolean|ReadonlyArray<string>} defines The variant's defines (true = PADOK_ONBOARD alone)
 * @returns {string}
 */
function variantSource(source, defines) {
    const set = new Set(defines === true ? ['PADOK_ONBOARD'] : defines === false ? [] : defines);
    const kept = [];
    // One entry per open conditional: null = not ours, else whether the
    // current branch of our #ifdef is kept.
    const stack = [];
    const live = () => stack.every((entry) => entry === null || entry);
    for (const line of source.split('\n')) {
        const directive = /^\s*#\s*(\w+)\s*(\w*)/.exec(line);
        const name = directive?.[1];
        if (name === 'ifdef' && OUR_DEFINES.has(directive[2])) {
            stack.push(set.has(directive[2]));
            continue;
        }
        if (name === 'ifndef' && OUR_DEFINES.has(directive[2])) {
            stack.push(!set.has(directive[2]));
            continue;
        }
        if (name === 'if' || name === 'ifdef' || name === 'ifndef') {
            assert.ok(!OUR_DEFINES.has(directive[2]) && !/PADOK_/.test(line), `unsupported conditional: ${line.trim()}`);
            stack.push(null);
        } else if (name === 'else' && stack.at(-1) !== null) {
            assert.ok(stack.length > 0, 'stray #else');
            stack.push(!stack.pop());
            continue;
        } else if (name === 'endif') {
            assert.ok(stack.length > 0, 'stray #endif');
            if (stack.pop() !== null) {
                continue;
            }
        }
        if (live()) {
            kept.push(line);
        }
    }
    assert.equal(stack.length, 0, 'unbalanced #ifdef');

    return kept.join('\n');
}

const includePattern = /^[ \t]*#include +<([\w\d./]+)>/gm;
function resolveIncludes(source) {
    return source.replace(includePattern, (match, name) => {
        const chunk = THREE.ShaderChunk[name];
        if (chunk === undefined) {
            throw new Error(`unknown #include <${name}>`);
        }

        return resolveIncludes(chunk);
    });
}

/** Names of `uniform <type> <name>;` and `uniform <type> <name>[N];` declarations. */
function declaredUniforms(source) {
    return new Set([...source.matchAll(/^\s*uniform\s+(?:highp\s+|mediump\s+|lowp\s+)?\w+\s+(\w+)\s*(?:\[[^\]]+\])?\s*;/gm)].map((m) => m[1]));
}

/** Counts 'dispose' events per object. */
function disposeCounter(objects) {
    const counts = new Map(objects.map((object) => [object, 0]));
    for (const object of objects) {
        object.addEventListener('dispose', () => counts.set(object, counts.get(object) + 1));
    }

    return counts;
}

/** A visor.js output as the grade reads it (visor spec §2). */
function visorOutput() {
    return {
        dust: 0,
        bugs: 0,
        grime: 0,
        filmOffset: new Float32Array(2),
        peel: -1,
        peelFilm: { dust: 0, bugs: 0, grime: 0, offset: new Float32Array(2) },
        drops: new Float32Array(96 * 8),
        dropCount: 0,
        dropsChanged: false,
        mist: 0,
        fog: 0,
        tint: 0,
    };
}

/** A full per-frame view (plan §4.9 shape), everything off. */
function fullView(camera) {
    return {
        camera,
        onboard: true,
        velocity: null,
        defocusPx: 0,
        dirt: 0,
        pitch: 0,
        variant: 'onboard',
        dt: 1 / 60,
        cut: 0,
        shutter: 0,
        cockpitMatrix: null,
        jello: new Float32Array(4),
        flare: { strength: 0, veil: 0 },
        sunUv: new THREE.Vector2(0.5, 0.5),
        sunVisible: false,
        sunColor: new THREE.Color(1, 1, 1),
        visor: visorOutput(),
        visorOn: false,
        veilColor: new THREE.Color(0, 0, 0),
        rasterizeWater: null,
        lensTaps: 4,
        hazeAhead: null,
        haze: 1,
        brow: 0,
        tint: 0,
        styleGrade: null,
    };
}

/** raceLife.hazeAhead's shape. */
function hazeAheadOutput() {
    return { active: false, uv: new Float32Array(2), radii: new Float32Array(2), amp: 0, depth: 10 };
}

/** A renderer stub that records draws: [material name, target name]. */
function recordingRenderer(pass, names, { renderToTexture = false } = {}) {
    const draws = [];
    let current = null;
    const label = (material) => {
        for (const key of ['chaseMaterial', 'onboardMaterial', 'onboardWetMaterial', 'broadcastMaterial', 'broadcastWetMaterial']) {
            if (material === pass[key]) {
                return key.replace('Material', '');
            }
        }
        if (material === pass.lensSource?.material) {
            return 'lens';
        }
        return material === pass.lensVis?.material ? 'vis' : '?';
    };
    return {
        draws,
        extensions: { has: (name) => renderToTexture && name === 'WEBGL_multisampled_render_to_texture' },
        getRenderTarget: () => current,
        setRenderTarget: (target) => {
            current = target;
        },
        clear() {},
        render: (mesh) => draws.push([
            label(mesh.material),
            names.get(current) ?? (current ? `${current.width}x${current.height}` : 'canvas'),
            pass.uniforms.uSpeed.value,
            pass.uniforms.uCenter.value.toArray(),
        ]),
    };
}

/**
 * The per-frame path under the allocation probe: style decisions, jello, sun
 * projection and a full updateGradeView (visor, haze, flare, shutter with a
 * moving camera and cockpit) — what Game.#updatePostFx will run every frame:
 * broadcast and pilot, dry and in rain with the real visor.js rasterizeWater
 * on every frame (beads moving), at 30, 60 and 144 Hz frame times.
 *
 * @param {boolean} leak Allocate one object per call (the probe's control)
 * @returns {(i: number) => void}
 */
function probeFrame(leak) {
    const pass = createGradePass({ aspect: 16 / 9, carAhead: true, lensVeil: true });
    const depth = new THREE.DepthTexture(8, 8);
    bindGradeInputs(pass, { depthTexture: depth, bloomPass: { renderTargetsHorizontal: [{ texture: new THREE.Texture() }] } });
    // A warmed pass, as in a race: every program linked, the last frame drawn
    // into the MSAA scene target (the fallback prediction runs in full).
    const stub = { extensions: { has: () => false }, getRenderTarget: () => null, setRenderTarget() {}, render() {}, clear() {} };
    pass.linkNow(stub, new THREE.WebGLRenderTarget(8, 8));
    pass.lastWriteTarget = new THREE.WebGLRenderTarget(8, 8, { samples: 4, depthTexture: depth });
    const camera = new THREE.PerspectiveCamera(66, 16 / 9, 0.045, 2500);
    const cockpit = new THREE.Object3D();
    const view = fullView(camera);
    view.variant = 'broadcast';
    view.visorOn = true;
    view.visor.dust = 0.4;
    view.visor.bugs = 0.2;
    // 40 beads (visor.js drops layout: x, y, rx, ry, dirX, dirY, trail, alpha).
    for (let i = 0; i < 40; i++) {
        const o = i * 8;
        view.visor.drops[o] = 0.1 + 0.02 * i;
        view.visor.drops[o + 2] = 0.01 + 0.0005 * i;
        view.visor.drops[o + 3] = 0.01 + 0.0005 * i;
        view.visor.drops[o + 5] = 1;
        view.visor.drops[o + 7] = 1;
    }
    view.rasterizeWater = rasterizeWater;
    view.hazeAhead = hazeAheadOutput();
    view.hazeAhead.active = true;
    view.hazeAhead.uv.set([0.5, 0.52]);
    view.hazeAhead.radii.set([0.08, 0.05]);
    view.hazeAhead.amp = 0.6;
    view.cockpitMatrix = cockpit.matrixWorld;
    // U2: the lens (lensExposure per frame), three rigid car boxes, two
    // plume slots and, in the wet, the spray veil.
    const lens = createLensExposure();
    const sunView = { x: 0, y: 0, z: -1 };
    const lensInput = { profile: 'onboard', sunDirView: sunView, frame: { fovV: 66, aspect: 16 / 9 }, haloVis: 1, cloudT: 1, night: false,
        sunColor: view.sunColor, sunSprite: 1, wet: 0, gain: 1, exposure: 1, dirt: 0.25, flickerSafe: false };
    view.lens = lens;
    const box = new THREE.Matrix4();
    view.rigidCars = { count: 3, boxFromWorld: new Float32Array(8 * 16), rigidity: new Float32Array(8), rect: new Float32Array(8 * 4) };
    for (let k = 0; k < 3; k++) {
        view.rigidCars.rect.set([0.3 + 0.1 * k, 0.4, 0.4 + 0.1 * k, 0.6], k * 4);
    }
    view.hazeSlots = new Float32Array(48);
    view.hazeSlots.set([0.48, 0.5, 0.5, 0.58, 0.01, 0.03, 0.004, 11, 24, 6, 8, 13], 0);
    view.hazeSlots.set([0.58, 0.5, 0.6, 0.57, 0.01, 0.02, 0.003, 19, 24, 6, 8, 21], 12);
    view.hazeBox = new THREE.Vector4(0.45, 0.45, 0.65, 0.62);
    const sprayTau = new Float32Array(16).map((_, k) => 0.04 * k);
    view.sprayGlow = new Float32Array([0.52, 0.48, 0.3, 0.02, 0.56, 0.5, 0.2, 0.02]);
    view.sprayTop = 3;
    view.sprayColor = new THREE.Color(0.4, 0.42, 0.45);
    const settings = { highShadows: true, autoStage: 0, reducedMotion: false, motionBlur: true, night: false, tunnel: false, wet: false, preset: 'day' };
    const post = createOnboardPostView();
    const sunDirection = new THREE.Vector3(0.3, 0.4, -1).normalize();
    const head = { jolt: 0, distance: 0, speed: 60 };
    const frameTimes = new Float64Array([1 / 30, 1 / 60, 1 / 144]);
    const sink = [];
    // Car wave 4: the road under the car (the rig root), the car box (the
    // sprung body and the rig's bounds) and the halo mark.
    const scene = new THREE.Scene();
    const root = new THREE.Object3D();
    const body = new THREE.Object3D();
    const halo = new THREE.Mesh(new THREE.BufferGeometry(), new THREE.MeshStandardMaterial());
    const haloPillar = new THREE.Mesh(new THREE.BufferGeometry(), new THREE.MeshStandardMaterial());
    body.add(halo, haloPillar);
    root.add(body);
    scene.add(root);
    const mask = createOnboardCarMask();
    mask.setMeshes({ halo, haloPillar });
    view.ground = root.matrixWorld;
    view.carBody = body.matrixWorld;
    view.carBounds = { min: [-0.805, 0, -2.3], max: [0.805, 0.982, 2.3] };

    return (i) => {
        camera.rotation.y = (i % 360) * 1e-3;
        camera.position.z = -i * 0.5;
        camera.updateMatrixWorld();
        root.position.z = camera.position.z + 0.1;
        root.rotation.x = (i % 90) * 1e-4;
        body.rotation.z = ((i % 37) - 18) * 1e-3;
        body.position.y = ((i % 11) - 5) * 1e-3;
        root.updateMatrixWorld();
        cockpit.rotation.y = (i % 360) * 1e-3;
        cockpit.position.z = -i * 0.5;
        cockpit.updateMatrixWorld();
        settings.wet = (i & 64) !== 0;
        onboardPostView((i & 512) === 0 ? 'broadcast' : 'pilot', settings, post);
        view.variant = post.variant;
        view.defocusPx = post.defocusPx;
        view.dt = frameTimes[i % 3];
        head.jolt = (i % 7) / 7;
        head.distance = i * 0.37;
        jelloUniform(view.jello, head, post.jello);
        view.sunVisible = sunOnScreen(view.sunUv, camera, sunDirection);
        view.shutter = post.shutter;
        view.dirt = post.dirt;
        view.brow = post.brow;
        view.haze = post.haze;
        view.lensTaps = post.lensTaps;
        view.flare.strength = post.flare;
        view.flare.veil = post.flare;
        view.cut = i >> 8;
        view.visor.peel = (i & 31) < 8 ? (i & 7) / 8 : -1;
        // Rain: the beads move and are rasterised every frame while wet.
        const wet = settings.wet;
        view.visor.dropCount = wet ? 40 : 0;
        view.visor.mist = wet ? 0.1 : 0;
        for (let k = 0; k < 40; k++) {
            view.visor.drops[k * 8 + 1] = 0.3 + ((i + k) % 50) * 0.01;
        }
        view.visor.dropsChanged = wet;
        sunView.x = Math.sin(i * 0.01) * 0.5;
        sunView.y = 0.2 + 0.3 * Math.cos(i * 0.007);
        lensInput.gain = post.flare;
        lensExposure(lens, lensInput);
        for (let k = 0; k < 3; k++) {
            box.makeTranslation(k * 2, 0.5, camera.position.z - 20 - k * 5).invert().toArray(view.rigidCars.boxFromWorld, k * 16);
            view.rigidCars.rigidity[k] = ((i + k) % 10) / 10;
        }
        view.sprayTau = wet ? sprayTau : null;
        haloPillar.visible = (i & 128) === 0;
        view.carMask = mask.update(camera, view.variant === 'onboard' && view.defocusPx > 0);
        mask.meshes[0].onBeforeRender();
        mask.meshes[1].onBeforeRender();
        updateGradeView(pass, view);
        if (leak) {
            sink.push({ i });
            if (sink.length > 64) {
                sink.length = 0;
            }
        }
    };
}

// ------------------------------------------- the P26 from the onboard eye

/**
 * The Padok P26 as the onboard eye sees it, measured on the shipped template
 * (lib/car-template.mjs → carModel.prepareCarTemplate): a CPU z-buffer of
 * every part drawn onboard (nodes.lod0 minus nodes.onboardHidden, the four
 * LOD0 tyres at their hubs, the 26 suspension links as section prisms) over
 * the road plane y = 0, from the eye camera.js builds: DESIGN_EYE_BODY +
 * ONBOARD_EYE (+ head offset), chassis × yaw × pitch, onboardVerticalFov.
 * The camera-space cockpit is left out, so every car pixel counts (a superset
 * of what the game shows). Per pixel: the part, the view distance and the
 * height above the road.
 */
const ONBOARD_RASTER_WIDTH = 400;
const ROAD_PART = 255;

/** @returns {Promise<{template: object, parts: {name: string, positions: Float32Array, index: ArrayLike<number>}[]}>} */
async function loadOnboardP26() {
    const template = await loadShippedCarTemplate();
    const padok = template.padok;
    const hidden = new Set(padok.nodes.onboardHidden);
    const parts = [];
    for (const [name, geometry] of Object.entries(template.geometries.lod0)) {
        if (hidden.has(name)) {
            continue;
        }
        if (name === 'halo_pillar') {
            // Errata E35: the node holds the pillar, the plinth boot and the position-1 pod; the pillar shell is
            // 'halo_pillar', the boot and pod (chassis) 'halo_pillar_chassis'.
            parts.push(...splitPillarNode(geometry));
            continue;
        }
        parts.push(rasterPart(name, geometry, 0, 0, 0));
    }
    for (const [key, geometry] of Object.entries(template.geometries.tyres.lod0)) {
        const hub = template.wheels[key].hub;
        parts.push(rasterPart(`tyre_${key}`, geometry, hub[0], hub[1], hub[2]));
    }
    // The links (carLinks.js draws them; data in extras.suspension): a box of
    // the section's chord × thickness from the body pickup to the hub pickup.
    const positions = [];
    const index = [];
    const along = new THREE.Vector3();
    const side = new THREE.Vector3();
    const up = new THREE.Vector3();
    for (const link of padok.suspension.links) {
        const hub = template.wheels[link.corner].hub;
        const a = new THREE.Vector3(link.in[0], link.in[1], link.in[2]);
        const b = new THREE.Vector3(hub[0] + link.outHub[0], hub[1] + link.outHub[1], hub[2] + link.outHub[2]);
        const [chord, thickness] = padok.suspension.sections[link.section];
        along.subVectors(b, a).normalize();
        side.crossVectors(along, new THREE.Vector3(0, 1, 0)).normalize().multiplyScalar(chord / 2);
        up.crossVectors(side, along).normalize().multiplyScalar(thickness / 2);
        const base = positions.length / 3;
        for (const end of [a, b]) {
            for (const [s, t] of [[1, 1], [-1, 1], [-1, -1], [1, -1]]) {
                positions.push(end.x + side.x * s + up.x * t, end.y + side.y * s + up.y * t, end.z + side.z * s + up.z * t);
            }
        }
        for (let k = 0; k < 4; k++) {
            const next = (k + 1) % 4;
            index.push(base + k, base + next, base + 4 + k, base + next, base + 4 + next, base + 4 + k);
        }
    }
    parts.push({ name: 'links', positions: Float32Array.from(positions), index });

    return { template, parts };
}

/**
 * The halo_pillar node as two raster parts: its pillar shell (haloFit.pillarShellTriangles, the halo-tube tooling's
 * own choice) and the rest (the plinth boot and the position-1 pod since errata E35).
 *
 * @param {THREE.BufferGeometry} geometry
 * @returns {{name: string, positions: Float32Array, index: ArrayLike<number>}[]}
 */
function splitPillarNode(geometry) {
    const position = geometry.attributes.position;
    const corners = geometry.index ? geometry.index.array : Uint32Array.from({ length: position.count }, (_, i) => i);
    const soup = new Float32Array(corners.length * 3);
    corners.forEach((v, k) => soup.set([position.getX(v), position.getY(v), position.getZ(v)], k * 3));
    const key = (array, at) => Array.from(array.subarray(at, at + 9)).join(',');
    const shell = pillarShellTriangles(soup);
    const inShell = new Set();
    for (let t = 0; t < shell.length; t += 9) {
        inShell.add(key(shell, t));
    }
    const pillar = [];
    const chassis = [];
    for (let t = 0; t < soup.length; t += 9) {
        (inShell.has(key(soup, t)) ? pillar : chassis).push(...soup.subarray(t, t + 9));
    }
    return [['halo_pillar', pillar], ['halo_pillar_chassis', chassis]].map(([name, list]) => {
        const g = new THREE.BufferGeometry();
        g.setAttribute('position', new THREE.BufferAttribute(Float32Array.from(list), 3));
        return rasterPart(name, g, 0, 0, 0);
    });
}

/** A template geometry, offset (the hub-local tyres), as raster input. */
function rasterPart(name, geometry, ox, oy, oz) {
    const source = geometry.attributes.position;
    const positions = new Float32Array(source.count * 3);
    for (let i = 0; i < source.count; i++) {
        positions[i * 3] = source.getX(i) + ox;
        positions[i * 3 + 1] = source.getY(i) + oy;
        positions[i * 3 + 2] = source.getZ(i) + oz;
    }
    const index = geometry.index ? geometry.index.array : Uint32Array.from({ length: source.count }, (_, i) => i);
    return { name, positions, index };
}

/**
 * The onboard camera of camera.js for one view, in the body frame (= world:
 * the car at the origin on the road plane, heading 0).
 *
 * @returns {THREE.PerspectiveCamera}
 */
function onboardP26Camera({ aspect, fovH, horPlus, yaw, pitchOffset = 0, sideOffset = 0 }) {
    const camera = new THREE.PerspectiveCamera(onboardVerticalFov(fovH, aspect, horPlus), aspect, 0.045, 2200);
    camera.position.set(
        DESIGN_EYE_BODY.x + ONBOARD_EYE.side + sideOffset,
        DESIGN_EYE_BODY.y + ONBOARD_EYE.lift,
        DESIGN_EYE_BODY.z + ONBOARD_EYE.forward,
    );
    camera.quaternion.setFromAxisAngle(new THREE.Vector3(0, 1, 0), Math.PI)
        .multiply(new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), yaw))
        .multiply(new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), -(CHASE_TUNING.onboardPitch + pitchOffset)));
    camera.updateMatrixWorld();
    camera.updateProjectionMatrix();
    return camera;
}

/**
 * Rasterises the parts and the road from `camera`.
 *
 * @returns {{width: number, height: number, depth: Float64Array, heightAbove: Float64Array, part: Uint8Array}}
 *   per pixel (row 0 at the top): view distance, height above the road, part code (ROAD_PART, 0 = sky)
 */
function rasterOnboard(parts, camera, width = ONBOARD_RASTER_WIDTH) {
    const height = Math.round(width / camera.aspect);
    const fy = camera.projectionMatrix.elements[5];
    const fx = camera.projectionMatrix.elements[0];
    const near = camera.near;
    const v = camera.matrixWorldInverse.elements;
    const depth = new Float64Array(width * height).fill(Infinity);
    const part = new Uint8Array(width * height);
    const toView = (positions, i) => {
        const x = positions[i * 3];
        const y = positions[i * 3 + 1];
        const z = positions[i * 3 + 2];
        return [v[0] * x + v[4] * y + v[8] * z + v[12], v[1] * x + v[5] * y + v[9] * z + v[13], v[2] * x + v[6] * y + v[10] * z + v[14]];
    };
    const fill = (a, b, c, code) => {
        const area = (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
        if (Math.abs(area) < 1e-12) {
            return;
        }
        const x0 = Math.max(0, Math.floor(Math.min(a[0], b[0], c[0])));
        const x1 = Math.min(width - 1, Math.ceil(Math.max(a[0], b[0], c[0])));
        const y0 = Math.max(0, Math.floor(Math.min(a[1], b[1], c[1])));
        const y1 = Math.min(height - 1, Math.ceil(Math.max(a[1], b[1], c[1])));
        for (let y = y0; y <= y1; y++) {
            const py = y + 0.5;
            for (let x = x0; x <= x1; x++) {
                const px = x + 0.5;
                const w0 = ((b[0] - px) * (c[1] - py) - (b[1] - py) * (c[0] - px)) / area;
                const w1 = ((c[0] - px) * (a[1] - py) - (c[1] - py) * (a[0] - px)) / area;
                const w2 = 1 - w0 - w1;
                if (w0 >= 0 && w1 >= 0 && w2 >= 0) {
                    const d = 1 / (w0 * a[2] + w1 * b[2] + w2 * c[2]);
                    const k = y * width + x;
                    if (d < depth[k]) {
                        depth[k] = d;
                        part[k] = code;
                    }
                }
            }
        }
    };
    parts.forEach(({ positions, index }, p) => {
        for (let t = 0; t < index.length; t += 3) {
            const tri = [toView(positions, index[t]), toView(positions, index[t + 1]), toView(positions, index[t + 2])];
            if (tri.every((q) => q[2] > -near)) {
                continue;
            }
            // Near-plane clip, then a fan in screen space with 1/z for depth.
            const kept = [];
            for (let i = 0; i < 3; i++) {
                const q = tri[i];
                const r = tri[(i + 1) % 3];
                if (q[2] <= -near) {
                    kept.push(q);
                }
                if ((q[2] <= -near) !== (r[2] <= -near)) {
                    const s = (-near - q[2]) / (r[2] - q[2]);
                    kept.push([q[0] + s * (r[0] - q[0]), q[1] + s * (r[1] - q[1]), -near]);
                }
            }
            const screen = kept.map((q) => [(q[0] * fx / -q[2] * 0.5 + 0.5) * width, (0.5 - q[1] * fy / -q[2] * 0.5) * height, 1 / -q[2]]);
            for (let k = 1; k + 1 < screen.length; k++) {
                fill(screen[0], screen[k], screen[k + 1], p + 1);
            }
        }
    });
    // The road: the plane y = 0 wherever the car leaves it in view.
    const dir = new THREE.Vector3();
    const heightAbove = new Float64Array(width * height);
    for (let y = 0; y < height; y++) {
        for (let x = 0; x < width; x++) {
            const k = y * width + x;
            dir.set(((x + 0.5) / width * 2 - 1) / fx, (1 - (y + 0.5) / height * 2) / fy, -1).applyQuaternion(camera.quaternion);
            if (dir.y < 0) {
                const t = -camera.position.y / dir.y;
                if (t < depth[k]) {
                    depth[k] = t;
                    part[k] = ROAD_PART;
                }
            }
            heightAbove[k] = Number.isFinite(depth[k]) ? camera.position.y + dir.y * depth[k] : Infinity;
        }
    }

    return { width, height, depth, heightAbove, part };
}

/**
 * The grade's worldWeight (postfx.js GLSL) from the pass's uniforms, for
 * alpha ≥ 0.6 (no cockpit layer). useBox false: the fallback the grade takes
 * without a car box (uCarReach 0), whatever the uniforms hold.
 */
function worldWeightJs(u, uvx, uvy, dist, useBox = true) {
    const smooth = (e0, e1, x) => {
        const t = Math.min(Math.max((x - e0) / (e1 - e0), 0), 1);
        return t * t * (3 - 2 * t);
    };
    const ray = u.uViewRay.value;
    const g = u.uGround.value;
    const px = (uvx * 2 - 1 + ray.z) * ray.x * dist;
    const py = (uvy * 2 - 1 + ray.w) * ray.y * dist;
    const pz = -dist;
    const onGround = () => 1 - smooth(GRADE_ONBOARD.groundHeight[0], GRADE_ONBOARD.groundHeight[1], g.x * px + g.y * py + g.z * pz + g.w);
    const reach = u.uCarReach.value;
    if (useBox && reach > 0) {
        if (!(dist < reach)) {
            return 1;
        }
        const m = u.uCarBox.value.elements;
        const bx = Math.abs(m[0] * px + m[4] * py + m[8] * pz + m[12]);
        const by = Math.abs(m[1] * px + m[5] * py + m[9] * pz + m[13]);
        const bz = Math.abs(m[2] * px + m[6] * py + m[10] * pz + m[14]);
        return Math.max(smooth(1, Number((1 + ONBOARD_CAR_BOX.soft).toFixed(4)), Math.max(bx, by, bz)), onGround());
    }
    let world = smooth(u.uRigidDepth.value.x, u.uRigidDepth.value.y, dist);
    if (world < 1) {
        world = Math.max(world, onGround());
    }
    return world;
}

/** The walls of the wall checks: vertical planes this far (m) from the car's centreline, both sides, 0–1 m high. */
const WALL_LATERALS = Object.freeze([1.3, 1.6, 2.0]);

/** The template's AABB as rig descriptors carry it (view.carBounds). */
function boundsOf(template) {
    return { min: template.bounds.min.toArray(), max: template.bounds.max.toArray() };
}

/**
 * Every view of the matrix: 16:10, 16:9, 21:9 × 70–105° (Hor+ too where the
 * screen is wider than 16:9) × head yaw 0, ±onboardMaxYaw (15°) and ± that
 * plus the head's own yaw cap (16°), plus the head's pitch and sideways caps
 * at the widest views. Per view the grade's own classification (worldWeight
 * through updateGradeView's uniforms, the road = the car's ground frame).
 */
function measureOnboardP26({ parts, template }) {
    const names = parts.map((p) => p.name);
    const nameOf = (code) => (code === ROAD_PART ? 'road' : names[code - 1]);
    const pass = createGradePass({ aspect: 16 / 9 });
    bindGradeInputs(pass, { depthTexture: new THREE.DepthTexture(1, 1) });
    // The car at the origin: its body frame is the world frame, the road its XZ plane.
    const ground = new THREE.Matrix4();
    const carBody = new THREE.Matrix4();
    const carBounds = boundsOf(template);
    const yawCap = CHASE_TUNING.onboardMaxYaw;
    const yawCapHead = CHASE_TUNING.onboardMaxYaw + HEAD_MOTION_TUNING.maxYaw;
    const views = [];
    for (const yaw of [0, yawCap, -yawCap, yawCapHead, -yawCapHead]) {
        for (const aspect of [16 / 10, 16 / 9, 21 / 9]) {
            for (const fovH of [70, 75, 80, 90, 105]) {
                for (const horPlus of aspect > 16 / 9 ? [false, true] : [false]) {
                    views.push({ aspect, fovH, horPlus, yaw });
                }
            }
        }
        for (const aspect of [16 / 9, 21 / 9]) {
            for (const pitchOffset of [-HEAD_MOTION_TUNING.maxPitch, HEAD_MOTION_TUNING.maxPitch]) {
                for (const sideOffset of [-HEAD_MOTION_TUNING.maxOffset, HEAD_MOTION_TUNING.maxOffset]) {
                    views.push({ aspect, fovH: 105, horPlus: false, yaw, pitchOffset, sideOffset, head: true });
                }
            }
        }
    }
    const byYaw = new Map();
    const summary = {
        views: views.length,
        carMaxYaw0: 0,
        carMax: 0,
        carMaxPart: '',
        carMinHeight: Infinity,
        carMinHeightPart: '',
        roadMinYaw0: Infinity,
        halo: [Infinity, 0],
        mirror: [Infinity, 0],
        haloPixels: 0,
        haloInRegion: 0,
        haloInMaskRegion: 0,
        haloNearFallback: 0,
        mirrorPixels: 0,
        mirrorNearFallback: 0,
        roadNotWorld: 0,
        roadNotWorldBand: 0,
        carNotRigid: 0,
        carNotRigidBand: 0,
        roadFrozenByDepth: 0,
        roadPixels: 0,
        haloCocBelowHalfTexel: 0,
        reach: [Infinity, 0],
        walls: WALL_LATERALS.map((lateral) => ({ lateral, pixels: 0, notWorld: 0, frozenBand: 0, partialBand: 0, nearest: Infinity })),
    };
    const dir = new THREE.Vector3();
    for (const view of views) {
        const camera = onboardP26Camera(view);
        updateGradeView(pass, { camera, onboard: true, ground, carBody, carBounds, carMask: true });
        const u = pass.uniforms;
        summary.reach[0] = Math.min(summary.reach[0], u.uCarReach.value);
        summary.reach[1] = Math.max(summary.reach[1], u.uCarReach.value);
        const r = rasterOnboard(parts, camera);
        // Walls beside the car, one scene per distance: the visible wall
        // pixels (nearer than the car and the road) and the grade's class.
        const fx = camera.projectionMatrix.elements[0];
        const fyWall = camera.projectionMatrix.elements[5];
        for (let k = 0; k < r.depth.length; k++) {
            const x = k % r.width;
            const y = Math.floor(k / r.width);
            dir.set(((x + 0.5) / r.width * 2 - 1) / fx, (1 - (y + 0.5) / r.height * 2) / fyWall, -1).applyQuaternion(camera.quaternion);
            for (const wall of summary.walls) {
                // dir has view z = −1: the ray parameter is the view distance.
                const t = ((dir.x < 0 ? -wall.lateral : wall.lateral) - camera.position.x) / dir.x;
                const above = camera.position.y + dir.y * t;
                if (!(t > 0) || !(t < r.depth[k]) || above < 0 || above > 1) {
                    continue;
                }
                const uvx = (x + 0.5) / r.width;
                const uvy = 1 - (y + 0.5) / r.height;
                wall.pixels++;
                wall.nearest = Math.min(wall.nearest, t);
                wall.notWorld += worldWeightJs(u, uvx, uvy, t) < 0.999 ? 1 : 0;
                const band = worldWeightJs(u, uvx, uvy, t, false);
                wall.frozenBand += band < 0.01 ? 1 : 0;
                wall.partialBand += band >= 0.01 && band < 0.99 ? 1 : 0;
            }
        }
        const yawKey = (view.yaw * 180 / Math.PI).toFixed(0);
        const row = byYaw.get(yawKey) ?? { yaw: yawKey, views: 0, carMax: 0, carMaxPart: '', roadMin: Infinity, roadMinView: '', roadNearerThanBand: 0, roadPixels: 0, roadNotWorld: 0, carNotRigid: 0 };
        row.views++;
        const focalY = camera.projectionMatrix.elements[5];
        const floorY = 0.5 - 0.5 * Math.tan(DEFOCUS_FLOOR_ANGLE - CHASE_TUNING.onboardPitch) * focalY;
        const floorMaskY = 0.5 - 0.5 * Math.tan(DEFOCUS_FLOOR_ANGLE_MASK - CHASE_TUNING.onboardPitch) * focalY;
        for (let k = 0; k < r.depth.length; k++) {
            const code = r.part[k];
            if (code === 0) {
                continue;
            }
            const d = r.depth[k];
            const uvx = (k % r.width + 0.5) / r.width;
            const uvy = 1 - (Math.floor(k / r.width) + 0.5) / r.height;
            const name = nameOf(code);
            if (name === 'road') {
                row.roadPixels++;
                summary.roadPixels++;
                if (d < row.roadMin) {
                    row.roadMin = d;
                    row.roadMinView = `${view.aspect.toFixed(2)} ${view.fovH}°${view.horPlus ? ' Hor+' : ''}${view.head ? ' head' : ''}`;
                }
                if (view.yaw === 0 && !view.head) {
                    summary.roadMinYaw0 = Math.min(summary.roadMinYaw0, d);
                }
                if (d < GRADE_ONBOARD.rigidDepth[1]) {
                    row.roadNearerThanBand++;
                    summary.roadFrozenByDepth++;
                }
                if (worldWeightJs(u, uvx, uvy, d) < 0.999) {
                    row.roadNotWorld++;
                    summary.roadNotWorld++;
                }
                summary.roadNotWorldBand += worldWeightJs(u, uvx, uvy, d, false) < 0.999 ? 1 : 0;
                continue;
            }
            if (d > row.carMax) {
                row.carMax = d;
                row.carMaxPart = name;
            }
            if (d > summary.carMax) {
                summary.carMax = d;
                summary.carMaxPart = name;
            }
            if (view.yaw === 0 && !view.head) {
                summary.carMaxYaw0 = Math.max(summary.carMaxYaw0, d);
            }
            if (r.heightAbove[k] < summary.carMinHeight) {
                summary.carMinHeight = r.heightAbove[k];
                summary.carMinHeightPart = name;
            }
            // Unmarked (the broadcast style draws no mask): rigid by the car box and the
            // height alone, and by the depth band and the height in the fallback.
            if (worldWeightJs(u, uvx, uvy, d) > 1e-6) {
                row.carNotRigid++;
                summary.carNotRigid++;
            }
            summary.carNotRigidBand += worldWeightJs(u, uvx, uvy, d, false) > 1e-6 ? 1 : 0;
            if (name === 'halo_pillar_chassis') {
                // The boot and pod: inside the mask (they extend onboard.haloDepth's far end), but chassis below the
                // mask's floor, sharp there as before E35.
                summary.halo[1] = Math.max(summary.halo[1], d);
            }
            if (name === 'halo' || name === 'halo_pillar') {
                summary.halo[0] = Math.min(summary.halo[0], d);
                summary.halo[1] = Math.max(summary.halo[1], d);
                summary.haloPixels++;
                const region = (uvy >= floorY + 0.02 ? 1 : 0) * (uvx >= 0.16 && uvx <= 0.84 ? 1 : 0);
                summary.haloInRegion += region;
                summary.haloInMaskRegion += uvy >= floorMaskY + 0.02 ? 1 : 0;
                summary.haloNearFallback += d <= GRADE_ONBOARD.nearField[0] ? 1 : 0;
                // The eye's circle of confusion against half a texel at 1080 lines.
                const coc = 0.003 * Math.abs(1 / d - 1 / 50) * focalY * 0.25;
                summary.haloCocBelowHalfTexel += coc < 0.5 / 1080 ? 1 : 0;
            }
            if (name === 'mirror_glass') {
                summary.mirror[0] = Math.min(summary.mirror[0], d);
                summary.mirror[1] = Math.max(summary.mirror[1], d);
                summary.mirrorPixels++;
                summary.mirrorNearFallback += d < GRADE_ONBOARD.nearField[1] && uvy >= floorY && uvx >= 0.08 && uvx <= 0.92 ? 1 : 0;
            }
        }
        byYaw.set(yawKey, row);
    }
    pass.dispose();

    return { summary, byYaw: [...byYaw.values()] };
}

/**
 * The P26 seen from the onboard eye; null with the reason when the template
 * cannot load (the selftest then fails that check, not the whole file).
 */
const ONBOARD_P26 = await loadOnboardP26().then((loaded) => ({ ...measureOnboardP26(loaded), template: loaded.template }), (error) => ({ error }));

// ---------------------------------------------------------------- CPU part

check('Chase variant is the pre-onboard grade, statement for statement; stages 3–5 identical in all five variants', () => {
    const chase = variantSource(GRADE_SHADER.fragmentShader, VARIANTS.chase);
    assert.equal(
        normalizeGlsl(mainBody(chase)),
        normalizeGlsl(mainBody(LEGACY_GRADE_FRAGMENT)),
        'stages 1, 2 and 3–5 of the chase variant changed'
    );
    assert.equal(
        normalizeGlsl(functionBody(chase, 'float hashPixel(vec2 p, float frame)')),
        normalizeGlsl(functionBody(LEGACY_GRADE_FRAGMENT, 'float hashPixel(vec2 p, float frame)'))
    );
    assert.match(chase, /const vec3 LUMA = vec3\(0\.2126, 0\.7152, 0\.0722\);/);
    // Nothing of the onboard stages reaches the chase program: no include,
    // no function, no read of a texture it does not need.
    assert.doesNotMatch(chase, /#include|onboardColor|nearFieldDefocus|shutterColor|hazeAhead|rivalHaze|rigidKeep|sprayVeil|lensVeil|lensColor|VOGEL|textureLod|texelFetch|tDepth\s*,|tBloom\s*,|tDirt\s*,|tWater|tSunVis|uLensGain|uVisorOn|uJello/);
    // Every legacy uniform keeps its name, type and default.
    const legacy = declaredUniforms(LEGACY_GRADE_FRAGMENT);
    for (const name of legacy) {
        assert.ok(declaredUniforms(chase).has(name), `uniform ${name} disappeared`);
    }
    // Every onboard variant replaces stage 2 and adds its layers before stage
    // 3; stages 3–5 are the same text in all five (T8 goes through uniforms).
    const tail = (body) => normalizeGlsl(body.slice(body.indexOf('// 3.')));
    const legacyTail = tail(mainBody(LEGACY_GRADE_FRAGMENT));
    for (const [name, defines] of Object.entries({ ...VARIANTS, ...CAR_AHEAD_VARIANTS })) {
        const body = mainBody(variantSource(GRADE_SHADER.fragmentShader, defines));
        assert.equal(tail(body), legacyTail, `stages 3–5 differ in the ${name} variant`);
        if (name !== 'chase' && name !== 'chaseLens') {
            assert.doesNotMatch(body, /uAberration/);
        }
    }
    // With visualsV2 the chase program adds the lens veil after stage 2 and
    // nothing else: without that block it is the legacy main again.
    const chaseLens = mainBody(variantSource(GRADE_SHADER.fragmentShader, VARIANTS.chaseLens));
    assert.match(chaseLens, /if \(uLensGain\.x > 0\.0\) \{\s*float veilGain = lensVeilGain\(\);\s*if \(veilGain > 0\.0\) \{\s*col \+= lensVeil\(veilGain, 0\.0\);\s*\}\s*\}/);
    assert.equal(
        normalizeGlsl(chaseLens).replace('if(uLensGain.x>0.0){float veilGain=lensVeilGain();if(veilGain>0.0){col+=lensVeil(veilGain,0.0);}}', ''),
        normalizeGlsl(mainBody(LEGACY_GRADE_FRAGMENT)),
        'the chase lens adds only its veil'
    );
    const chaseLensSource = variantSource(GRADE_SHADER.fragmentShader, VARIANTS.chaseLens);
    assert.doesNotMatch(chaseLensSource, /#include|textureLod|tDepth\s*,|onboardColor|shutterColor/, 'the chase lens reads no depth');
});

check('Pilot keeps today\'s stage 2 text; broadcast swaps it for the shutter and drops the defocus; water only in the wet variants', () => {
    const pilot = variantSource(GRADE_SHADER.fragmentShader, VARIANTS.onboard);
    const pinned = variantSource(ONBOARD_LEGACY_FRAGMENT, VARIANTS.onboard);
    assert.match(mainBody(pinned), /col = onboardColor\(uv\);/, 'the pin is the pre-living onboard fragment');
    for (const signature of ['vec3 onboardColor(vec2 uv)', 'vec4 nearFieldDefocus(vec2 uv, vec4 c0, float d0, vec2 size)',
        'float viewDistance(vec2 p)', 'float cocRadius(float dist)', 'float nearField(float dist)', 'float coverage(float alpha)']) {
        assert.equal(withoutCarMask(withoutRigidity(normalizeGlsl(functionBody(pilot, signature)))), normalizeGlsl(functionBody(pinned, signature)), `${signature} changed`);
    }
    assert.equal(normalizeGlsl(functionBody(pinned, 'float worldWeight(float dist, float alpha)')),
        'float world=smoothstep(uRigidDepth.x,uRigidDepth.y,dist)*coverage(alpha);return mix(1.0,world,clamp(uOnboard,0.0,1.0));');
    assert.equal(normalizeGlsl(functionBody(pilot, 'float worldWeight(vec2 p, float dist, float alpha)')), CAR_WORLD_WEIGHT, 'worldWeight: the car box, else the pin plus the road test');
    // The new helpers (W4-13, E31): the halo mark, the view point, the road and the near class.
    assert.equal(normalizeGlsl(functionBody(pilot, 'float nearness(vec2 p, float dist)')), 'return uCarMask>0.5?textureLod(tCarMask,p,0.0).r:nearField(dist);');
    assert.equal(normalizeGlsl(functionBody(pilot, 'bool haloNearby(vec2 p, vec2 ax, vec2 ay)')),
        'return uCarMask<0.5 || max(max(textureLod(tCarMask,p,0.0).r,textureLod(tCarMask,p+ax,0.0).r),max(textureLod(tCarMask,p-ax,0.0).r,max(textureLod(tCarMask,p+ay,0.0).r,textureLod(tCarMask,p-ay,0.0).r)))>0.0;');
    assert.equal(normalizeGlsl(functionBody(pilot, 'vec3 viewPoint(vec2 p, float dist)')), 'return vec3((p*2.0-1.0+uViewRay.zw)*uViewRay.xy*dist,-dist);');
    assert.equal(normalizeGlsl(functionBody(pilot, 'float onGround(vec3 view)')),
        'return 1.0-smoothstep(0.0900,0.1500,dot(uGround.xyz,view)+uGround.w);');
    // GLB number (step 5 CONTRACT, errata E35): onboard.haloDepth[1] 0.686 (the boot joined halo_pillar) + 0.05
    assert.match(pilot, /const float NEAR_REACH = 0\.7360;/);
    assert.ok(pilot.includes(`const float CAR_BOX_EDGE = ${(1 + ONBOARD_CAR_BOX.soft).toFixed(4)};`), 'the box edge constant');
    assert.ok(1 + ONBOARD_CAR_BOX.soft > 1, 'the box edge smoothstep ascends');
    assert.match(mainBody(pilot), /col = onboardColor\(uv\);/);
    assert.doesNotMatch(pilot, /shutterColor|uJello|uReprojectWorld|tSunVis|uLensGain|lensVeil|tWater|lensColor/);
    // D2: the flow blur's centre and every tap take the rigidity factor, nowhere else.
    const flow = normalizeGlsl(functionBody(pilot, 'vec3 onboardColor(vec2 uv)'));
    assert.equal((flow.match(/\*rigid(?:Keep|Pick)\(/g) ?? []).length, 2);
    assert.ok(flow.includes('float world0=worldWeight(uv,d0,c0.a)*rigidPick(uv,c0.a);'));
    assert.ok(flow.includes('float w=worldWeight(o,viewDistance(o),tap.a)*rigidKeep(o,tap.a);'));
    // The pilot's main: the pinned onboard main plus the living stages; the
    // U2 car-ahead stages only with PADOK_CAR_AHEAD (visualsV2), and without
    // it rigidKeep is the constant 1 (no rigid box or plume code at all).
    assert.match(mainBody(pilot), /uv = hazeAhead\(uv\);/);
    assert.doesNotMatch(pilot, /rivalHaze|sprayVeil|uRigidBox|uSprayTau|uHazeSeg/);
    assert.match(functionBody(pilot, 'float rigidKeep(vec2 p, float alpha)'), /^\s*return 1\.0;\s*$/);
    assert.match(functionBody(pilot, 'float rigidPick(vec2 p, float alpha)'), /^\s*return 1\.0;\s*$/);
    // With the car-ahead stages the taps test one candidate box, never a loop.
    const tapKeep = functionBody(variantSource(GRADE_SHADER.fragmentShader, CAR_AHEAD_VARIANTS.onboardCarAhead), 'float rigidKeep(vec2 p, float alpha)');
    assert.doesNotMatch(tapKeep, /for \(/, 'no box loop per tap');
    const pilotCar = variantSource(GRADE_SHADER.fragmentShader, CAR_AHEAD_VARIANTS.onboardCarAhead);
    assert.match(mainBody(pilotCar), /uv = hazeAhead\(uv\);\s*uv = rivalHaze\(uv\);/);
    assert.match(mainBody(pilotCar), /col = onboardColor\(uv\);[\s\S]*?if \(uSpray\.z > 0\.0\) \{\s*col = sprayVeil\(col, uv\);/);
    assert.equal(withoutCarMask(withoutRigidity(normalizeGlsl(functionBody(pilotCar, 'vec3 onboardColor(vec2 uv)')))),
        normalizeGlsl(functionBody(pinned, 'vec3 onboardColor(vec2 uv)')), 'vec3 onboardColor(vec2 uv) changed (car ahead)');
    assert.equal(normalizeGlsl(functionBody(pilotCar, 'float worldWeight(vec2 p, float dist, float alpha)')), CAR_WORLD_WEIGHT, 'worldWeight changed (car ahead)');
    // The film block runs only while the visor is on and the film is not clean.
    assert.match(mainBody(pilot), /if \(uVisorOn > 0\.0 && uDirtLevel\.x \+ uDirtLevel\.y \+ uDirtLevel\.z \+ uFilm\.w > 0\.0\)/);
    assert.match(mainBody(pilot), /if \(uBrow > 0\.0\)/);

    const broadcast = variantSource(GRADE_SHADER.fragmentShader, VARIANTS.broadcast);
    assert.match(mainBody(broadcast), /col = shutterColor\(uv\);/);
    assert.doesNotMatch(broadcast, /onboardColor|nearFieldDefocus\(/, 'broadcast compiles no defocus (T2)');
    assert.match(mainBody(broadcast), /if \(uJello\.x > 0\.0\)/);
    assert.match(mainBody(broadcast), /texelFetch\(tSunVis/);
    assert.match(mainBody(broadcast), /col \+= lensVeil\(/);
    // D2 in the shutter: the centre's class and every tap's.
    const shutter = normalizeGlsl(functionBody(broadcast, 'vec3 shutterColor(vec2 uv)'));
    assert.ok(shutter.includes('float world0=worldWeight(uv,dist0,c0.a)*rigidPick(uv,c0.a);'));
    assert.ok(shutter.includes('float w=1.0-abs(worldWeight(q,viewDistance(q),tap.a)*rigidKeep(q,tap.a)-world0);'));
    // The broadcast finish reads no car mask (it has no defocus).
    assert.doesNotMatch(broadcast, /haloNearby|nearness/);
    assert.doesNotMatch(broadcast, /tWater|lensColor/);
    // Order inside the broadcast block (with the car-ahead stages): haze ahead
    // → plume slots → jello → shutter → spray veil → visor → glint → brow → lens.
    const order = ['uv = hazeAhead(uv)', 'uv = rivalHaze(uv)', 'if (uJello.x > 0.0)', 'col = shutterColor(uv)', 'if (uSpray.z > 0.0)', 'if (uVisorOn > 0.0 &&', 'if (uDirt > 0.0)', 'if (uBrow > 0.0)', 'if (uLensGain.x + uLensGain.y > 0.0)', '// 3.'];
    const body = mainBody(variantSource(GRADE_SHADER.fragmentShader, CAR_AHEAD_VARIANTS.broadcastCarAhead));
    const positions = order.map((token) => body.indexOf(token));
    assert.ok(positions.every((p, i) => p >= 0 && (i === 0 || p > positions[i - 1])), `stage order ${JSON.stringify(positions)}`);

    for (const name of ['onboardWet', 'broadcastWet']) {
        const wet = variantSource(GRADE_SHADER.fragmentShader, VARIANTS[name]);
        const wetBody = mainBody(wet);
        assert.match(wetBody, /textureLod\(tWater, vUv, 0\.0\)/);
        // Water after the dry visor, before the glint (drop glint joins its mask).
        assert.ok(wetBody.indexOf('if (uVisorOn > 0.0 &&') < wetBody.indexOf('if (uWater > 0.0)'));
        assert.ok(wetBody.indexOf('if (uWater > 0.0)') < wetBody.indexOf('mask += dropGlint;'));
    }
});

check('Grade shader resolves its includes, declares exactly the uniforms the pass carries, no descending smoothstep', () => {
    for (const defines of Object.values({ ...VARIANTS, ...CAR_AHEAD_VARIANTS })) {
        const fragment = resolveIncludes(variantSource(GRADE_SHADER.fragmentShader, defines));
        if (defines.includes('PADOK_ONBOARD')) {
            assert.match(fragment, /float perspectiveDepthToViewZ\(/);
        }
    }
    const declared = declaredUniforms(GRADE_SHADER.fragmentShader);
    const carried = new Set(Object.keys(GRADE_SHADER.uniforms));
    assert.deepEqual([...declared].sort(), [...carried].sort());
    // GLSL ES 3.00 §8.3: smoothstep with edge0 >= edge1 is undefined.
    for (const match of GRADE_SHADER.fragmentShader.matchAll(/smoothstep\(\s*(-?\d+\.\d+)\s*,\s*(-?\d+\.\d+)\s*,/g)) {
        assert.ok(Number(match[1]) < Number(match[2]), `descending smoothstep: ${match[0]}`);
    }
    // The Vogel disc: 12 taps, all inside the unit disc, evenly spread.
    const vogel = /const vec2 VOGEL\[12\] = vec2\[12\]\(([^;]*)\);/.exec(GRADE_SHADER.fragmentShader);
    assert.ok(vogel, 'missing the Vogel disc');
    const taps = [...vogel[1].matchAll(/vec2\((-?\d+\.\d+), (-?\d+\.\d+)\)/g)]
        .map((m) => Math.hypot(Number(m[1]), Number(m[2])));
    assert.equal(taps.length, 12);
    assert.ok(taps.every((r) => r > 0 && r <= 1));
    const meanSquare = taps.reduce((sum, r) => sum + r * r, 0) / taps.length;
    assert.ok(Math.abs(meanSquare - 0.5) < 0.01, `uniform disc has E[r²] = 1/2, got ${meanSquare}`);
    // The flare table made it into the GLSL.
    assert.match(GRADE_SHADER.fragmentShader, /const float FLARE_T\[4\] = float\[4\]\(0\.5500, 1\.2500, 1\.6000, 2\.1000\);/);
    assert.equal(FLARE.t.length, 4);
});

check('New uniforms default to the chase path: onboard off, every living stage at 0, nothing bound but the pass\'s own', () => {
    const pass = createGradePass({ aspect: 21 / 9 });
    const u = pass.uniforms;
    assert.equal(u.uOnboard.value, 0);
    assert.equal(u.uDefocusPx.value, 0);
    assert.equal(u.uDirt.value, 0);
    assert.equal(u.tDepth.value, null);
    assert.equal(u.tBloom.value, null);
    for (const name of ['uVisorOn', 'uBrow', 'uHazeCarAmp', 'uWater', 'uWaterMist', 'uFog', 'uShutter']) {
        assert.equal(u[name].value, 0, name);
    }
    assert.deepEqual(u.uJello.value.toArray(), [0, 0, 0, 0]);
    assert.deepEqual(u.uLensGain.value.toArray(), [0, 0, 4, 0]);
    assert.deepEqual(u.uFilm.value.toArray(), [0, 0, VISOR_GRADE.filmEdge, 0]);
    assert.equal(u.uInnerGlint.value, VISOR_GRADE.innerGlint);
    assert.equal(u.tWater.value, pass.waterTexture);
    assert.equal(u.tSunVis.value, pass.lensVis.targets[0].texture, 'the lens visibility texel is never unbound');
    assert.equal(pass.lensVis.material.uniforms.tLensShade.value, pass.lensShadeWhite, 'a white lens-shade texel until U-SHADOW binds its probe');
    assert.equal(pass.lensVis.material.uniforms.uOffFrameVis.value, 1);
    // D2, the plume slots and the spray veil start off, in typed arrays of their own.
    assert.equal(u.uRigidCount.value, 0);
    assert.deepEqual(u.uRigidUnion.value.toArray(), [0, 0, -1, -1]);
    assert.deepEqual(u.uHazeBox.value.toArray(), [0, 0, -1, -1]);
    assert.equal(u.uSpray.value.z, 0);
    for (const [name, length] of [['uRigidRect', RIGID_MAX * 4], ['uRigidBox', RIGID_MAX * 16], ['uRigidity', RIGID_MAX],
        ['uHazeSeg', HAZE_SLOTS * 4], ['uHazeShape', HAZE_SLOTS * 4], ['uHazeNoise', HAZE_SLOTS * 4],
        ['uSprayTau', SPRAY_TAU_SAMPLES], ['uSprayGlow', SPRAY_GLOWS * 4]]) {
        assert.ok(u[name].value instanceof Float32Array && u[name].value.length === length, name);
        assert.notEqual(u[name].value, GRADE_SHADER.uniforms[name].value, `${name}: each pass owns its array (clone shares typed arrays)`);
        assert.ok(u[name].value.every((x) => x === 0), name);
    }
    assert.deepEqual(u.uRigidDepth.value.toArray(), [...GRADE_ONBOARD.rigidDepth]);
    // No car box until updateGradeView gets one: the depth band decides.
    assert.equal(u.uCarReach.value, 0);
    assert.ok(u.uCarBox.value.isMatrix4 && u.uCarBox.value !== GRADE_SHADER.uniforms.uCarBox.value, 'each pass owns its box matrix');
    assert.deepEqual(u.uFlowDepth.value.toArray(), [...GRADE_ONBOARD.flowDepth]);
    assert.deepEqual(u.uNearField.value.toArray(), [...GRADE_ONBOARD.nearField]);
    assert.ok(u.uRigidDepth.value.x < u.uRigidDepth.value.y, 'smoothstep edges must ascend');
    assert.ok(u.uNearField.value.x < u.uNearField.value.y, 'smoothstep edges must ascend');
    assert.equal(u.uAspect.value, 21 / 9);
    assert.equal(u.uSat.value, GRADE_DEFAULTS.sat);
    // The pass got its own uniform objects, not the shared template's.
    assert.notEqual(u.uFlowCenter.value, GRADE_SHADER.uniforms.uFlowCenter.value);
    assert.notEqual(u.uReprojectWorld.value, GRADE_SHADER.uniforms.uReprojectWorld.value);
    // Five program variants over one uniform set; chase is the default and,
    // without visualsV2 (lensVeil), the pinned program with no define.
    assert.equal(pass.material, pass.chaseMaterial);
    assert.deepEqual(pass.chaseMaterial.defines, {});
    const lensPass = createGradePass({ lensVeil: true, carAhead: true });
    assert.deepEqual({ ...lensPass.chaseMaterial.defines }, { PADOK_LENS_VEIL: 1 }, 'visualsV2: the chase lens veil');
    assert.deepEqual({ ...lensPass.onboardMaterial.defines }, { PADOK_ONBOARD: 1, PADOK_CAR_AHEAD: 1 }, 'visualsV2: the car-ahead stages onboard');
    assert.deepEqual({ ...lensPass.broadcastWetMaterial.defines }, { PADOK_ONBOARD: 1, PADOK_BROADCAST: 1, PADOK_VISOR_WET: 1, PADOK_LENS_VEIL: 1, PADOK_CAR_AHEAD: 1 });
    assert.equal(lensPass.carAhead, true);
    assert.equal(pass.carAhead, false);
    lensPass.dispose();
    const expected = {
        onboardMaterial: [{ PADOK_ONBOARD: 1 }, 'PadokGradeOnboard'],
        onboardWetMaterial: [{ PADOK_ONBOARD: 1, PADOK_VISOR_WET: 1 }, 'PadokGradeOnboardWet'],
        broadcastMaterial: [{ PADOK_ONBOARD: 1, PADOK_BROADCAST: 1, PADOK_LENS_VEIL: 1 }, 'PadokGradeBroadcast'],
        broadcastWetMaterial: [{ PADOK_ONBOARD: 1, PADOK_BROADCAST: 1, PADOK_VISOR_WET: 1, PADOK_LENS_VEIL: 1 }, 'PadokGradeBroadcastWet'],
    };
    for (const [key, [defines, name]] of Object.entries(expected)) {
        const material = pass[key];
        assert.equal(material.uniforms, u, key);
        assert.deepEqual({ ...material.defines }, defines, key);
        assert.equal(material.name, name);
        assert.equal(material.fragmentShader, pass.chaseMaterial.fragmentShader);
    }
    // A fullscreen pass must not touch depth: on Ultra it draws into the
    // scene target, whose depth is resolved into the sampled depth texture.
    for (const material of [pass.chaseMaterial, ...Object.keys(expected).map((key) => pass[key]), pass.lensVis.material]) {
        assert.equal(material.depthTest, false);
        assert.equal(material.depthWrite, false);
    }
    assert.equal(pass.variant, 'onboard');
    assert.equal(pass.onboardFallback, false);
    assert.equal(pass.lensPending, false);
    assert.equal(pass.postShutter, 0);
    assert.equal(pass.sprayLive, false);
    assert.equal(pass.lensRefresh, LENS_SOURCE.refresh);
    assert.equal(LENS_SOURCE.refresh, 'halves', 'the wet frame refreshes the lens source by halves (U2 step 1)');
    // The water texture: square texels at the pass's aspect, cleared to "no water".
    assert.equal(pass.waterTexture.image.width, waterTextureWidth(21 / 9));
    assert.equal(pass.waterTexture.image.height, WATER_TEXTURE.height);
    assert.deepEqual([...pass.waterTexture.image.data.subarray(0, 4)], [...WATER_TEXTURE.clear]);
    assert.ok(pass.waterTexture.image.data.byteLength <= 69 * 1024, 'tWater ≤ 69 KB');
    // The lens visibility pass: two 1×1 RGBA float texels (32 B in all).
    for (const target of pass.lensVis.targets) {
        assert.deepEqual([target.width, target.height, target.texture.type, target.texture.format], [1, 1, THREE.FloatType, THREE.RGBAFormat]);
    }
    pass.dispose();
});

check('Onboard bands on the P26 (no car.glb): constants from the boot module, the R1 eye, the onboard post constants', () => {
    // The single sources: the packed GLB's extras (carBoot.generated.js) and
    // the cockpit's eye (cockpitFraming.js, from the same boot data).
    const onboard = PADOK_CAR_BOOT.onboard;
    assert.deepEqual([...GRADE_ONBOARD.rigidDepth], [onboard.rigidDepth[0], onboard.rigidDepth[1]], 'rigidDepth = extras.onboard.rigidDepth');
    assert.ok(Math.abs(GRADE_ONBOARD.nearReach - (onboard.haloDepth[1] + 0.05)) < 1e-12, 'nearReach = the halo\'s farthest depth + 5 cm');
    assert.deepEqual([...GRADE_ONBOARD.nearField], [0.4, 0.48], 'the fallback ramp of P26 spec §6.2');
    const constants = onboard.framing.constants;
    assert.deepEqual(
        { ...ONBOARD_EYE },
        { side: constants.sideMm / 1000, lift: constants.liftMm / 1000, forward: constants.forwardMm / 1000 },
        'the onboard eye is the boot framing\'s (R1): re-measure if it moves'
    );
    assert.deepEqual([DESIGN_EYE_BODY.x, DESIGN_EYE_BODY.y, DESIGN_EYE_BODY.z], [...PADOK_CAR_BOOT.eye.design], 'the design eye is extras.eye.design');
    assert.ok(Math.abs(CHASE_TUNING.onboardPitch - constants.pitchDeg * Math.PI / 180) < 1e-12, 'the onboard pitch is the framing\'s');
    const [rigidFrom, rigidTo] = GRADE_ONBOARD.rigidDepth;
    const [groundLow, groundHigh] = GRADE_ONBOARD.groundHeight;
    assert.ok(rigidFrom < rigidTo && groundLow < groundHigh && GRADE_ONBOARD.nearField[0] < GRADE_ONBOARD.nearField[1], 'smoothstep edges must ascend');
    assert.ok(ONBOARD_CAR_BOX.inflate > 0 && ONBOARD_CAR_BOX.steerX >= 0 && ONBOARD_CAR_BOX.soft > 0 && ONBOARD_CAR_BOX.soft < 0.1);
    // The onboard streak is never longer than the chase camera's at full speed.
    assert.ok(GRADE_ONBOARD.flowDepth[1] <= 1);
    assert.ok(ONBOARD_UNMASKED_SPEED > 0 && ONBOARD_UNMASKED_SPEED < 1);
    // The measured views cover the slider and the head's yaw.
    assert.ok(CHASE_TUNING.onboardFovMin >= 70 && CHASE_TUNING.onboardFovMax <= 105);
    assert.ok(CHASE_TUNING.onboardMaxYaw >= CHASE_TUNING.onboardMaxYawFast);
    // The mask at half resolution: its soft edge (one texel, 2 px) under the blur's 6 px.
    assert.equal(ONBOARD_CAR_MASK.scale, 0.5);
    assert.ok(2 / ONBOARD_CAR_MASK.scale <= DEFOCUS_MAX_PX);
});

check('P26 from the onboard eye (template z-buffer, every view): the car is rigid in its box, the road and walls beside it are world at every yaw; the halo is the near field', () => {
    assert.ok(!ONBOARD_P26.error, `the P26 template did not load: ${ONBOARD_P26.error?.stack ?? ONBOARD_P26.error}`);
    const { summary: s, byYaw } = ONBOARD_P26;
    for (const row of byYaw) {
        console.log(`   yaw ${row.yaw.padStart(3)}°: ${row.views} views, farthest car ${row.carMax.toFixed(3)} m (${row.carMaxPart}), nearest road ${row.roadMin.toFixed(3)} m (${row.roadMinView}), `
            + `road nearer than the band ${(100 * row.roadNearerThanBand / row.roadPixels).toFixed(2)} % (depth alone: frozen), road not world ${row.roadNotWorld}, car not rigid ${row.carNotRigid}`);
    }
    for (const wall of s.walls) {
        console.log(`   wall ±${wall.lateral.toFixed(1)} m: ${wall.pixels} visible pixels from ${wall.nearest.toFixed(3)} m, not world with the car box ${wall.notWorld}; `
            + `the depth band alone would freeze ${(100 * wall.frozenBand / wall.pixels).toFixed(1)} % (partly ${(100 * wall.partialBand / wall.pixels).toFixed(1)} %)`);
    }
    console.log(`   car box reach ${s.reach[0].toFixed(3)}–${s.reach[1].toFixed(3)} m; the depth-band fallback: car not rigid ${s.carNotRigidBand}, road not world ${s.roadNotWorldBand}`);
    console.log(`   halo ${s.halo[0].toFixed(3)}–${s.halo[1].toFixed(3)} m: ${(100 * s.haloInMaskRegion / s.haloPixels).toFixed(1)} % inside the mask's defocus region `
        + `(${(100 * s.haloInRegion / s.haloPixels).toFixed(1)} % inside the depth fallback's, ${(100 * s.haloNearFallback / s.haloPixels).toFixed(1)} % fully near by its ramp); `
        + `mirror glass ${s.mirror[0].toFixed(3)}–${s.mirror[1].toFixed(3)} m (${(100 * s.mirrorNearFallback / s.mirrorPixels).toFixed(1)} % in the fallback's region and ramp); `
        + `lowest car pixel ${s.carMinHeight.toFixed(3)} m above the road (${s.carMinHeightPart})`);
    assert.ok(s.views >= 100, `${s.views} views`);
    // The brief's band: at yaw 0, 16:10–21:9 × 70–105°, every car pixel is nearer than rigidDepth.min.
    assert.ok(s.carMaxYaw0 < GRADE_ONBOARD.rigidDepth[0] - 0.1, `farthest car pixel at yaw 0: ${s.carMaxYaw0.toFixed(3)} m`);
    // With head yaw and head motion too (the band alone keeps the car rigid).
    assert.ok(s.carMax < GRADE_ONBOARD.rigidDepth[0] - 0.05, `farthest car pixel: ${s.carMax.toFixed(3)} m (${s.carMaxPart})`);
    // E31: the road comes nearer than the band, even at yaw 0 on the widest
    // views, so depth alone would freeze it; the road test keeps it world.
    const yawed = byYaw.filter((row) => row.yaw !== '0');
    assert.ok(yawed.every((row) => row.roadMin < GRADE_ONBOARD.rigidDepth[0]), 'the yawed head sees road nearer than the band (else E31 has gone away: re-check)');
    assert.equal(s.roadNotWorld, 0, `road pixels the grade would keep sharp: ${s.roadNotWorld} of ${s.roadPixels}`);
    assert.equal(s.carNotRigid, 0, `car pixels the grade would streak: ${s.carNotRigid}`);
    // The same with the depth band (the fallback without a car box): the band
    // sits past the farthest car pixel, and the road test frees the road.
    assert.equal(s.carNotRigidBand, 0, `car pixels the fallback would streak: ${s.carNotRigidBand}`);
    assert.equal(s.roadNotWorldBand, 0, `road pixels the fallback would keep sharp: ${s.roadNotWorldBand}`);
    // Walls and barriers beside the car (review of the wave-4 post): world
    // with the car box at every distance, view and yaw; the depth band alone
    // froze most of the near ones (the regression the box exists to fix).
    for (const wall of s.walls) {
        assert.ok(wall.pixels > 1000, `wall ±${wall.lateral} m: ${wall.pixels} visible pixels`);
        assert.equal(wall.notWorld, 0, `wall ±${wall.lateral} m: ${wall.notWorld} pixels the grade would keep sharp`);
    }
    assert.ok(s.walls[0].frozenBand > 0.3 * s.walls[0].pixels, 'the depth band freezes the near wall (else this check no longer bites)');
    // The box is only ever evaluated where it can matter: its reach stays
    // under the old band's far end.
    assert.ok(s.reach[1] < GRADE_ONBOARD.rigidDepth[1] && s.reach[0] > s.carMax, `car box reach ${s.reach}`);
    // GTAO's near skip (ultraPostfx AO_NEAR_FADE) exists to keep AO off the
    // chassis around the driver. car.glb ended at 1.33 m; the P26 reaches
    // s.carMax. Two states pass: the fade starts past the car (the fix), or the
    // exact pre-wave [1.2, 1.5] while that one-line change is with INT (it is
    // not this file's owner's module). Any other value fails.
    const aoClearsCar = AO_NEAR_FADE[0] > s.carMax + 0.02;
    const aoPreWave = AO_NEAR_FADE[0] === 1.2 && AO_NEAR_FADE[1] === 1.5;
    if (!aoClearsCar) {
        console.log(`   PENDING (INT hand-off): ultraPostfx AO_NEAR_FADE [${AO_NEAR_FADE}] starts inside the P26 (car to ${s.carMax.toFixed(3)} m): GTAO runs on the nose, sidepods and tyres; set it to [2.3, 2.6]`);
    }
    assert.ok(aoClearsCar || aoPreWave, `AO_NEAR_FADE [${AO_NEAR_FADE}] starts inside the car (${s.carMax.toFixed(3)} m) and is not the pending pre-wave value`);
    // The road test's margin: kerbs and crests below groundHeight[0], the car's
    // lowest visible pixel well above groundHeight[1] (the chassis rolls and
    // pitches on its springs against the road frame by a few cm).
    assert.ok(s.carMinHeight > GRADE_ONBOARD.groundHeight[1] + 0.05, `lowest car pixel ${s.carMinHeight.toFixed(3)} m above the road`);
    assert.ok(GRADE_ONBOARD.groundHeight[0] - KERB_PROFILE.height > 0.02 - 1e-9, 'a kerb crest (7 cm) is road, with 2 cm to spare');
    // The near field: the halo inside the mask's reach and blurred by the eye
    // (CoC over half a texel at 1080 lines); the mirror glass inside the halo's
    // depth range, which is why the near field is the mask, not a depth band.
    assert.ok(s.halo[1] < GRADE_ONBOARD.nearReach, `halo up to ${s.halo[1].toFixed(3)} m, reach ${GRADE_ONBOARD.nearReach}`);
    // The far end agrees with the POV run's haloDepth (the reach is built on it);
    // the near end comes closer with the head's caps, which only blurs more.
    assert.ok(Math.abs(s.halo[1] - PADOK_CAR_BOOT.onboard.haloDepth[1]) < 0.03,
        `halo ${s.halo.map((x) => x.toFixed(3))} vs extras haloDepth ${PADOK_CAR_BOOT.onboard.haloDepth}`);
    assert.equal(s.haloCocBelowHalfTexel, 0, 'every halo pixel is out of focus');
    assert.ok(s.mirror[0] < s.halo[1] && s.mirror[1] > s.halo[0], 'mirrors inside the halo depths');
    // The mask's region (DEFOCUS_FLOOR_ANGLE_MASK, no side bands) holds the whole halo, the pillar's foot
    // included; the depth fallback's leaves the hoop's sides at the screen edges and the pillar's foot sharp.
    assert.equal(s.haloInMaskRegion, s.haloPixels, `${s.haloPixels - s.haloInMaskRegion} halo pixels under the mask's floor`);
    assert.ok(s.haloInRegion < s.haloPixels, 'the fallback region cuts the halo');
});

check('Car box (ONBOARD_CAR_BOX): every P26 tyre vertex stays inside, steered to full lock, cambered, with the body rolled, pitched and heaved over its wheels', () => {
    assert.ok(!ONBOARD_P26.error, 'the P26 template did not load');
    const template = ONBOARD_P26.template;
    const bounds = boundsOf(template);
    // car.js's Ackermann factor (a module constant, not exported): read from its source.
    const ackermann = Number(/const ACKERMANN_INNER = (\d+(?:\.\d+)?);/.exec(readFileSync(join(ROOT, 'resources/js/game/car.js'), 'utf8'))?.[1]);
    assert.ok(ackermann >= 1 && ackermann < 1.5, `ACKERMANN_INNER ${ackermann}`);
    const lock = CAR.maxSteerAngle * ackermann;
    const grow = ONBOARD_CAR_BOX.inflate;
    const lo = [bounds.min[0] - grow - ONBOARD_CAR_BOX.steerX, bounds.min[1] - grow, bounds.min[2] - grow];
    const hi = [bounds.max[0] + grow + ONBOARD_CAR_BOX.steerX, bounds.max[1] + grow, bounds.max[2] + grow];
    // The body's pose over its wheels, generously: car.js MAX_ROLL 0.018 rad and
    // pitch ≤ 0.014 + 0.006 rad, plus carLife's transients (~0.007 rad); heave ±3 cm.
    const POSE = 0.03;
    const HEAVE = 0.03;
    const body = new THREE.Object3D();
    const steer = new THREE.Object3D();
    const camber = new THREE.Object3D();
    steer.add(camber);
    const vertex = new THREE.Vector3();
    const inverse = new THREE.Matrix4();
    let worst = { slack: Infinity, at: '' };
    let tested = 0;
    for (const [key, geometry] of Object.entries(template.geometries.tyres.lod0)) {
        const wheel = template.wheels[key];
        const position = geometry.attributes.position;
        steer.position.fromArray(wheel.hub);
        camber.rotation.z = (wheel.side < 0 ? -1 : 1) * CAMBER_RAD[wheel.axle];
        for (const angle of wheel.axle === 'front' ? [-lock, 0, lock] : [0]) {
            steer.rotation.y = angle;
            steer.updateMatrixWorld(true);
            for (const roll of [-POSE, 0, POSE]) {
                for (const pitch of [-POSE, 0, POSE]) {
                    for (const heave of [-HEAVE, HEAVE]) {
                        body.rotation.set(pitch, 0, roll);
                        body.position.set(0, heave, 0);
                        body.updateMatrixWorld(true);
                        inverse.copy(body.matrixWorld).invert();
                        for (let i = 0; i < position.count; i++) {
                            vertex.fromBufferAttribute(position, i).applyMatrix4(camber.matrixWorld);
                            // Within the road test's band the road classifies the pixel anyway.
                            const onRoad = vertex.y <= GRADE_ONBOARD.groundHeight[1];
                            vertex.applyMatrix4(inverse);
                            tested++;
                            for (let axis = 0; axis < 3; axis++) {
                                if (axis === 1 && onRoad) {
                                    continue;
                                }
                                const value = vertex.getComponent(axis);
                                const slack = Math.min(value - lo[axis], hi[axis] - value);
                                if (slack < worst.slack) {
                                    worst = { slack, at: `${key} axis ${axis} steer ${angle.toFixed(3)} roll ${roll} pitch ${pitch} heave ${heave}` };
                                }
                            }
                        }
                    }
                }
            }
        }
    }
    console.log(`   ${tested} tyre vertex poses; full lock ${THREE.MathUtils.radToDeg(lock).toFixed(1)}°; the least slack inside the box ${(100 * worst.slack).toFixed(1)} cm (${worst.at})`);
    assert.ok(worst.slack > 0.005, `a tyre leaves the car box: ${worst.slack.toFixed(4)} m (${worst.at})`);
    // And not wastefully wide: the box's sides stay within 8 cm of the tyres' widest reach.
    assert.ok(worst.slack < 0.08, `the box is ${worst.slack.toFixed(3)} m wider than it needs`);
    // A wall the brief tests (1.3 m from the centreline) is outside the box with its soft edge.
    assert.ok(hi[0] * (1 + ONBOARD_CAR_BOX.soft) < WALL_LATERALS[0], `the box reaches ${hi[0]} m sideways`);
});

check('Onboard car mask (W4-13): a composer pass into its own half-resolution R8 target, one stock program, the halo only; allocation-free lifecycle', () => {
    const mask = createOnboardCarMask();
    const m = mask.material;
    assert.ok(m.isMeshBasicMaterial && m.type === 'MeshBasicMaterial', 'a stock program');
    assert.equal(m.color.getHex(), 0xffffff, 'coverage 1 in R');
    assert.deepEqual([m.depthTest, m.depthWrite, m.transparent, m.fog, m.toneMapped], [false, false, false, false, false]);
    assert.equal(m.side, THREE.FrontSide);
    const t = mask.target;
    assert.deepEqual([t.texture.format, t.texture.type, t.texture.minFilter, t.texture.magFilter, t.texture.generateMipmaps, t.depthBuffer, t.samples],
        [THREE.RedFormat, THREE.UnsignedByteType, THREE.LinearFilter, THREE.LinearFilter, false, false, 0], 'R8, bilinear, no mips, no depth, no MSAA');
    assert.equal(mask.texture, t.texture);
    // The pass: no buffer swap, sized by the composer at ONBOARD_CAR_MASK.scale, disposes the mask.
    assert.ok(mask.pass.isPass === true || typeof mask.pass.render === 'function');
    assert.equal(mask.pass.needsSwap, false);
    mask.pass.setSize(1921, 1081);
    assert.deepEqual([t.width, t.height], [Math.round(1921 * ONBOARD_CAR_MASK.scale), Math.round(1081 * ONBOARD_CAR_MASK.scale)]);
    assert.equal(mask.texture, t.texture, 'the texture survives a resize (the grade binds it once)');
    assert.equal(mask.meshes.length, 2);
    for (const mesh of mask.meshes) {
        assert.equal(mesh.material, m, 'one material, one program');
        assert.equal(mesh.frustumCulled, false);
        assert.equal(mesh.matrixWorldAutoUpdate, false);
        assert.equal(mesh.parent, mask.scene, 'a private scene, never the game\'s');
    }
    const camera = new THREE.PerspectiveCamera();
    const scene = new THREE.Scene();
    const rig = new THREE.Group();
    const paint = new THREE.MeshStandardMaterial();
    const halo = new THREE.Mesh(new THREE.BoxGeometry(), paint);
    const haloPillar = new THREE.Mesh(new THREE.BoxGeometry(), paint);
    const body = new THREE.Mesh(new THREE.BoxGeometry(), paint);
    rig.add(halo, haloPillar, body);
    scene.add(rig);
    assert.equal(mask.update(camera, true), false, 'no parts: nothing drawn');
    mask.setMeshes({ halo, haloPillar, body });
    assert.equal(mask.meshes[0].geometry, halo.geometry, 'the part\'s own geometry');
    assert.equal(mask.meshes[1].geometry, haloPillar.geometry);
    assert.ok(mask.meshes.every((mesh) => mesh.geometry !== body.geometry), 'the body is not marked');
    assert.equal(mask.update(camera, false), false, 'inactive');
    assert.equal(mask.update(camera, true), true);
    assert.equal(mask.update(null, true), false, 'no camera');
    assert.equal(mask.update(camera, true), true);
    assert.deepEqual(mask.meshes.map((mesh) => mesh.visible), [true, true]);
    // The pillar's ghost (transparent, no depth) and a hidden pillar are not marked.
    haloPillar.material = new THREE.MeshStandardMaterial({ transparent: true, depthWrite: false });
    assert.equal(mask.update(camera, true), true);
    assert.deepEqual(mask.meshes.map((mesh) => mesh.visible), [true, false]);
    haloPillar.material = paint;
    haloPillar.visible = false;
    mask.update(camera, true);
    assert.deepEqual(mask.meshes.map((mesh) => mesh.visible), [true, false]);
    rig.visible = false;
    assert.equal(mask.update(camera, true), false, 'the car hidden');
    rig.visible = true;
    haloPillar.visible = true;
    scene.remove(rig);
    assert.equal(mask.update(camera, true), false, 'parts out of the scene');
    scene.add(rig);
    // The part's world matrix at draw time (onBeforeRender), as the scene render computed it.
    rig.position.set(1, 2, 3);
    scene.updateMatrixWorld();
    mask.meshes[0].onBeforeRender();
    assert.deepEqual(mask.meshes[0].matrixWorld.toArray(), halo.matrixWorld.toArray());
    // draw: renders only when armed, into its own target, and puts the renderer back.
    const calls = [];
    const stub = {
        target: null, autoClear: true, colour: new THREE.Color(0.2, 0.3, 0.4), alpha: 0.5,
        getRenderTarget() { return this.target; },
        setRenderTarget(next) { calls.push(['target', next]); this.target = next; },
        getClearColor(out) { return out.copy(this.colour); },
        getClearAlpha() { return this.alpha; },
        setClearColor(colour, alpha) { calls.push(['clearColor', new THREE.Color(colour).getHex(), alpha]); },
        clear(c, d, st) { calls.push(['clear', c, d, st]); },
        render(sc, cam) { calls.push(['render', sc === mask.scene, cam === camera, this.autoClear]); },
    };
    mask.update(camera, false);
    mask.pass.render(stub);
    assert.equal(calls.length, 0, 'not armed: nothing drawn');
    mask.update(camera, true);
    mask.pass.render(stub);
    assert.deepEqual(calls.map((c) => c[0]), ['target', 'clearColor', 'clear', 'render', 'clearColor', 'target']);
    assert.equal(calls[0][1], t);
    assert.deepEqual(calls[2], ['clear', true, false, false]);
    assert.deepEqual(calls[3], ['render', true, true, false], 'the private scene, the view camera, no auto-clear');
    assert.deepEqual(calls[4], ['clearColor', stub.colour.getHex(), 0.5], 'the clear colour back');
    assert.deepEqual(calls[5], ['target', null], 'the render target back');
    assert.equal(stub.autoClear, true);
    // compile (the warm-up): with the mask's target bound, then the previous one back.
    calls.length = 0;
    stub.compile = (sc, cam) => {
        calls.push(['compile', sc === mask.scene, cam === camera, stub.target === t]);
        return new Set([m]);
    };
    const linked = mask.compile(stub, camera);
    assert.ok(linked.has(m));
    assert.deepEqual(calls.map((c) => c[0]), ['target', 'compile', 'target']);
    assert.deepEqual(calls[1], ['compile', true, true, true]);
    assert.equal(stub.target, null);
    // warm (the warm-up, after compile): one real draw of both parts whether or
    // not they would be armed now (the pillar hidden, not onboard), then disarmed.
    calls.length = 0;
    haloPillar.visible = false;
    mask.update(camera, false);
    let drawnMeshes = null;
    stub.render = (sc, cam) => {
        drawnMeshes = mask.meshes.map((mesh) => mesh.visible);
        calls.push(['render', sc === mask.scene, cam === camera, stub.autoClear]);
    };
    mask.warm(stub, camera);
    assert.deepEqual(calls.map((c) => c[0]), ['target', 'clearColor', 'clear', 'render', 'clearColor', 'target']);
    assert.deepEqual(drawnMeshes, [true, true], 'both parts drawn once');
    assert.deepEqual(mask.meshes.map((mesh) => mesh.visible), [false, false], 'disarmed after');
    calls.length = 0;
    mask.pass.render(stub);
    assert.equal(calls.length, 0, 'warm() leaves the mask unarmed for the next frame');
    haloPillar.visible = true;
    mask.setMeshes(null);
    mask.warm(stub, camera);
    assert.deepEqual(calls.map((c) => c[0]), ['target', 'clearColor', 'clear', 'render', 'clearColor', 'target'], 'no parts: still clears the target once');
    assert.deepEqual(drawnMeshes, [false, false]);
    calls.length = 0;
    mask.warm(stub, null);
    assert.equal(calls.length, 0, 'no camera: nothing');
    mask.setMeshes(null);
    assert.equal(mask.update(camera, true), false);
    mask.setMeshes({ halo, haloPillar });
    let disposals = 0;
    let geometryDisposals = 0;
    m.addEventListener('dispose', () => disposals++);
    t.addEventListener('dispose', () => disposals++);
    halo.geometry.addEventListener('dispose', () => geometryDisposals++);
    mask.pass.dispose();
    mask.dispose();
    assert.equal(disposals, 2, 'material and target once each');
    assert.equal(geometryDisposals, 0, 'shared geometry is the template\'s');
    assert.equal(mask.update(camera, true), false, 'disposed');
    mask.setMeshes({ halo, haloPillar });
    assert.equal(mask.update(camera, true), false, 'disposed stays disposed');
    calls.length = 0;
    mask.warm(stub, camera);
    assert.equal(calls.length, 0, 'disposed: warm() draws nothing');
});

check('Visor dirt is one 256² RGBA8 texture (R = the pre-living bytes), magnified only, owned and freed once by its pass', () => {
    const pass = createGradePass();
    const dirt = pass.uniforms.tDirt.value;
    assert.ok(dirt?.isDataTexture);
    assert.equal(dirt.image.width, VISOR_DIRT_SIZE);
    assert.equal(dirt.image.height, VISOR_DIRT_SIZE);
    assert.equal(VISOR_DIRT_SIZE, 256);
    assert.equal(dirt.format, THREE.RGBAFormat);
    assert.equal(dirt.type, THREE.UnsignedByteType);
    assert.equal(dirt.generateMipmaps, false);
    assert.equal(dirt.minFilter, THREE.LinearFilter);
    assert.equal(dirt.wrapS, THREE.RepeatWrapping);
    assert.equal(dirt.wrapT, THREE.RepeatWrapping);
    assert.equal(dirt.image.data, visorDirtData(), 'CPU data is generated once per page');
    assert.equal(dirt.image.data.byteLength, 256 * 1024, '+192 KB over the R8 texture');
    const red = new Uint8Array(VISOR_DIRT_SIZE * VISOR_DIRT_SIZE);
    for (let i = 0; i < red.length; i++) {
        red[i] = dirt.image.data[i * 4];
    }
    assert.equal(createHash('sha256').update(red).digest('hex'), LEGACY_DIRT_R_SHA256, 'R must stay byte-identical to the pre-living R8 dirt');

    const noise = pass.uniforms.tNoise.value;
    const materials = ['chaseMaterial', 'onboardMaterial', 'onboardWetMaterial', 'broadcastMaterial', 'broadcastWetMaterial'].map((key) => pass[key]);
    const water = pass.waterTexture;
    const vis = pass.lensVis;
    const counts = disposeCounter([dirt, water, noise, vis.material, ...vis.targets, pass.lensShadeWhite, pass.lensSource.material, pass.lensSource.target, ...materials]);
    // Disposing while an onboard variant is the live one frees each once too.
    pass.material = pass.broadcastMaterial;
    pass.dispose();
    pass.dispose();
    for (const [object, count] of counts) {
        assert.equal(count, object === noise ? 0 : 1, `${object.name || object.constructor.name} freed ${count}×`);
    }

    const other = createGradePass();
    assert.notEqual(other.uniforms.tDirt.value, dirt, 'each composer gets a live texture');
    other.dispose();
});

check('Visor dirt data: soft, sparse, tileable smudges; reveal rank, kind and specks where the marks are', () => {
    const data = visorDirtData();
    const size = VISOR_DIRT_SIZE;
    assert.equal(data.length, size * size * 4);
    const at = (x, y) => data[(((y + size) % size) * size + ((x + size) % size)) * 4];
    let sum = 0;
    let marked = 0;
    let peak = 0;
    let interiorStep = 0;
    let seamStep = 0;
    let maxStep = 0;
    let rankSum = 0;
    let kindMarked = 0;
    let bugTexels = 0;
    let specks = 0;
    let emptyRankOk = true;
    for (let y = 0; y < size; y++) {
        for (let x = 0; x < size; x++) {
            const i = (y * size + x) * 4;
            const value = data[i];
            sum += value;
            peak = Math.max(peak, value);
            if (value > 10) {
                marked++;
                rankSum += data[i + 1];
                kindMarked += data[i + 2];
                if (data[i + 2] > 127) {
                    bugTexels++;
                }
            }
            if (value === 0 && data[i + 1] !== 255 && data[i + 2] === 0 && data[i + 1] < 26) {
                emptyRankOk = false;
            }
            if (data[i + 3] > 10) {
                specks++;
            }
            const right = at(x + 1, y);
            const down = at(x, y + 1);
            const step = Math.max(Math.abs(value - right), Math.abs(value - down));
            maxStep = Math.max(maxStep, step);
            if (x === size - 1 || y === size - 1) {
                seamStep += step;
            } else {
                interiorStep += step;
            }
        }
    }
    const mean = sum / (size * size);
    const coverage = marked / (size * size);
    assert.ok(mean > 10 && mean < 50, `mean ${mean.toFixed(1)}`);
    assert.ok(coverage > 0.2 && coverage < 0.6, `coverage ${coverage.toFixed(3)} (clean glass between marks)`);
    assert.equal(peak, 255);
    // Pre-blurred: no hard edge anywhere (a 1-texel step is ~7 px on screen).
    assert.ok(maxStep <= 64, `max neighbour step ${maxStep}`);
    // Tileable: the wrap seam is no rougher than the interior.
    const seamMean = seamStep / (2 * size - 1);
    const interiorMean = interiorStep / ((size - 1) * (size - 1));
    assert.ok(seamMean < interiorMean * 2 + 1, `seam ${seamMean.toFixed(2)} vs interior ${interiorMean.toFixed(2)}`);
    // G: marks reveal across the range; a clean film (level 0) shows none:
    // every rank sits above the reveal window's 0.08 lead.
    const meanRank = rankSum / marked / 255;
    assert.ok(meanRank > 0.3 && meanRank < 0.7, `mean rank ${meanRank.toFixed(3)}`);
    assert.ok(emptyRankOk, 'a texel with dirt must carry its rank');
    // B: both kinds are present (bugs are the clusters).
    const bugShare = bugTexels / marked;
    assert.ok(bugShare > 0.1 && bugShare < 0.9, `bug share ${bugShare.toFixed(3)}`);
    // A: 80 small gravel specks, a few percent of the tile.
    const speckShare = specks / (size * size);
    assert.ok(speckShare > 0.01 && speckShare < 0.1, `speck share ${speckShare.toFixed(3)}`);

    // The sprite list is the same marks: ranks and kinds agree with the texels under them.
    const list = visorDirtSplats();
    assert.equal(list.size, size);
    assert.equal(list.smears, 10);
    assert.ok(list.count > 10 + 7 * 4 - 1 && list.count <= 10 + 7 * 11);
    assert.equal(list.splats.length, list.count * SPLAT_STRIDE);
    assert.equal(list.speckCount, VISOR_DIRT_SPECKS);
    assert.equal(list.specks.length, VISOR_DIRT_SPECKS * SPECK_STRIDE);
    let agree = 0;
    for (let s = 0; s < list.count; s++) {
        const o = s * SPLAT_STRIDE;
        const [x, y, amplitude, sigma, , , kind, rank] = list.splats.subarray(o, o + SPLAT_STRIDE);
        assert.ok(x >= 0 && x < 1 && y >= 0 && y < 1, 'wrapped into the tile');
        assert.ok(amplitude > 0 && sigma > 0 && sigma < 0.1);
        assert.equal(kind, s < list.smears ? 0 : 1);
        assert.ok(rank > 0.08 && rank < 1, `rank ${rank}`);
        const texel = (Math.floor(y * size) * size + Math.floor(x * size)) * 4;
        if (Math.abs(data[texel + 2] / 255 - kind) < 0.5) {
            agree++;
        }
    }
    assert.ok(agree > 0.8 * list.count, `kinds under the sprite centres: ${agree}/${list.count}`);
    assert.equal(visorDirtSplats(), list, 'cached for the page');
    // The list never builds the tile (the lowPower overlay only needs the
    // list): its normalisations are pinned, and the pins must match what the
    // fields give (a change to the marks or specks has to update them).
    const measured = measureVisorDirtNormalisation();
    assert.ok(Math.abs(measured.scale / VISOR_DIRT_NORMALISATION.scale - 1) < 1e-12, `R scale ${measured.scale}`);
    assert.ok(Math.abs(measured.speckPeak / VISOR_DIRT_NORMALISATION.speckPeak - 1) < 1e-12, `speck peak ${measured.speckPeak}`);
    const listFirst = LIST_FIRST_DIRT.visorDirtSplats();
    assert.notEqual(listFirst, list, 'a separate module instance');
    assert.deepEqual([...listFirst.splats], [...list.splats], 'the same list whichever is built first');
    assert.deepEqual([...listFirst.specks], [...list.specks]);
    const dirtSource = readFileSync(resolve(ROOT, 'resources/js/game/visorDirt.js'), 'utf8');
    const listBody = dirtSource.slice(dirtSource.indexOf('export function visorDirtSplats()'), dirtSource.indexOf('export function measureVisorDirtNormalisation()'));
    assert.doesNotMatch(listBody, /markField|buildData|speckRaster/, 'the list builds no field');
});

check('bindGradeInputs takes the scene depth and the bloom composite of a real UnrealBloomPass', () => {
    const pass = createGradePass();
    const bloom = new UnrealBloomPass(new THREE.Vector2(640, 360), 0.16, 0.28, 1.08);
    const depth = new THREE.DepthTexture(64, 64);
    bindGradeInputs(pass, { depthTexture: depth, bloomPass: bloom });
    assert.equal(pass.uniforms.tDepth.value, depth);
    assert.equal(pass.uniforms.tBloom.value, bloom.renderTargetsHorizontal[0].texture);
    assert.equal(bloomTextureOf(bloom), bloom.renderTargetsHorizontal[0].texture);
    // A colour texture is not a depth source; a missing bloom unbinds.
    bindGradeInputs(pass, { depthTexture: new THREE.Texture(), bloomPass: null });
    assert.equal(pass.uniforms.tDepth.value, null);
    assert.equal(pass.uniforms.tBloom.value, null);
    assert.equal(bloomTextureOf({}), null);
    bloom.dispose();
    depth.dispose();
    pass.dispose();
});

check('preserveSceneAlpha keeps the bloom colour add and leaves scene alpha alone', () => {
    const bloom = new UnrealBloomPass(new THREE.Vector2(64, 64), 0.3, 0.28, 1.08);
    assert.equal(bloom.blendMaterial.blending, THREE.AdditiveBlending, 'three changed the bloom composite');
    assert.equal(preserveSceneAlpha(bloom), true);
    const m = bloom.blendMaterial;
    assert.equal(m.blending, THREE.CustomBlending);
    // AdditiveBlending (straight alpha) = blendFuncSeparate(SRC_ALPHA, ONE, ONE, ONE).
    assert.equal(m.blendEquation, THREE.AddEquation);
    assert.equal(m.blendSrc, THREE.SrcAlphaFactor);
    assert.equal(m.blendDst, THREE.OneFactor);
    assert.equal(m.blendEquationAlpha, THREE.AddEquation);
    assert.equal(m.blendSrcAlpha, THREE.ZeroFactor);
    assert.equal(m.blendDstAlpha, THREE.OneFactor);
    // WebGLState falls back with `blendSrcAlpha || blendSrc`: Zero must be truthy.
    assert.ok(THREE.ZeroFactor);
    assert.equal(preserveSceneAlpha(null), false);
    assert.equal(preserveSceneAlpha({}), false);
    bloom.dispose();
});

check('updateGradeView: camera terms every frame, onboard stages only with a depth texture', () => {
    const pass = createGradePass();
    const u = pass.uniforms;
    const camera = new THREE.PerspectiveCamera(66.7, 16 / 9, 0.045, 2500);
    camera.updateMatrixWorld();
    updateGradeView(pass, { camera, onboard: true, defocusPx: 6, dirt: 0.4 });
    assert.equal(u.uNear.value, 0.045);
    assert.equal(u.uFar.value, 2500);
    assert.equal(u.uFocalY.value, camera.projectionMatrix.elements[5]);
    assert.equal(u.uOnboard.value, 0, 'no depth bound: stay on the chase path rather than guess');
    assert.equal(u.uDefocusPx.value, 0);
    assert.equal(u.uDirt.value, 0);

    bindGradeInputs(pass, { depthTexture: new THREE.DepthTexture(8, 8) });
    updateGradeView(pass, { camera, onboard: true, defocusPx: 60, dirt: 0.4 });
    assert.equal(u.uOnboard.value, 1);
    assert.equal(u.uDefocusPx.value, DEFOCUS_MAX_PX, 'clamped');
    assert.equal(u.uDirt.value, 0, 'no bloom bound: nothing for the dirt to catch');

    const bloom = new UnrealBloomPass(new THREE.Vector2(64, 64), 0.16, 0.28, 1.08);
    bindGradeInputs(pass, { depthTexture: u.tDepth.value, bloomPass: bloom });
    updateGradeView(pass, { camera, onboard: true, defocusPx: 6, dirt: 0.4 });
    assert.equal(u.uDirt.value, 0.4);
    assert.equal(u.uDefocusPx.value, 6);

    // The defocus floor sits on the chassis: a view pitched down (camera.js
    // onboardPitch) moves it up the frame by as much, no pitch keeps 6°.
    assert.ok(Math.abs(u.uDefocusFloorTan.value - Math.tan(DEFOCUS_FLOOR_ANGLE)) < 1e-12, 'no pitch: 6° below the view axis');
    const pitch = CHASE_TUNING.onboardPitch;
    // The floor is the chassis's: the R1 pitch (7°) puts the depth fallback's
    // 6° floor 1° above the view axis; the car mask's (13°, under the pillar's
    // foot) stays below it.
    assert.ok(pitch > 0 && pitch < DEFOCUS_FLOOR_ANGLE_MASK, 'the shipped pitch leaves the mask floor below the view axis');
    updateGradeView(pass, { camera, onboard: true, defocusPx: 6, dirt: 0.4, pitch });
    assert.ok(Math.abs(u.uDefocusFloorTan.value - Math.tan(DEFOCUS_FLOOR_ANGLE - pitch)) < 1e-12,
        `the shipped ${THREE.MathUtils.radToDeg(pitch)}° pitch moves the floor up the frame by as much`);
    // The car mask: on only while it was drawn, bound and the onboard finish is live.
    assert.equal(u.uCarMask.value, 0);
    updateGradeView(pass, { camera, onboard: true, defocusPx: 6, dirt: 0.4, pitch, carMask: true });
    assert.equal(u.uCarMask.value, 0, 'no mask bound');
    const carMask = createOnboardCarMask();
    bindGradeInputs(pass, { depthTexture: u.tDepth.value, bloomPass: bloom, carMask });
    assert.equal(u.tCarMask.value, carMask.texture);
    updateGradeView(pass, { camera, onboard: true, defocusPx: 6, dirt: 0.4, pitch, carMask: true });
    assert.equal(u.uCarMask.value, 1);
    assert.ok(Math.abs(u.uDefocusFloorTan.value - Math.tan(DEFOCUS_FLOOR_ANGLE_MASK - pitch)) < 1e-12, 'the mask floor');
    updateGradeView(pass, { camera, onboard: true, defocusPx: 6, dirt: 0.4, pitch, carMask: false });
    assert.equal(u.uCarMask.value, 0, 'not drawn this frame');
    updateGradeView(pass, { camera, onboard: false, defocusPx: 6, dirt: 0.4, pitch, carMask: true });
    assert.equal(u.uCarMask.value, 0, 'the mask means nothing off the onboard finish');
    bindGradeInputs(pass, { depthTexture: u.tDepth.value, bloomPass: bloom });
    assert.equal(u.tCarMask.value, null, 'a rebuilt composer without a mask unbinds it');
    carMask.dispose();

    // The car box: on only onboard with a body matrix and valid bounds; view →
    // box maps the body's own points to their box coordinates; the reach is
    // the farthest corner's view distance; anything else falls back to the band.
    const carBody = new THREE.Matrix4().compose(new THREE.Vector3(3, 0.2, -40), new THREE.Quaternion().setFromEuler(new THREE.Euler(0.01, 2.5, -0.02)), new THREE.Vector3(1, 1, 1));
    const carBounds = { min: [-0.8, 0, -2.3], max: [0.8, 1, 2.3] };
    const eye = new THREE.Vector3(-0.03, 0.7, -0.1).applyMatrix4(carBody);
    camera.position.copy(eye);
    camera.lookAt(new THREE.Vector3(0, 0.3, 10).applyMatrix4(carBody));
    camera.updateMatrixWorld();
    updateGradeView(pass, { camera, onboard: true, carBody, carBounds });
    assert.ok(u.uCarReach.value > 2 && u.uCarReach.value < 3, `reach ${u.uCarReach.value}`);
    const toBox = (bodyPoint) => {
        const p = bodyPoint.clone().applyMatrix4(carBody).applyMatrix4(camera.matrixWorldInverse);
        return new THREE.Vector4(p.x, p.y, p.z, 1).applyMatrix4(u.uCarBox.value);
    };
    const grow = ONBOARD_CAR_BOX.inflate;
    const hx = 0.8 + grow + ONBOARD_CAR_BOX.steerX;
    const near = (a, b) => Math.abs(a - b) < 1e-9;
    const corner = toBox(new THREE.Vector3(hx, 1 + grow, 2.3 + grow));
    assert.ok(near(corner.x, 1) && near(corner.y, 1) && near(corner.z, 1) && near(corner.w, 1), `a box corner maps to (1, 1, 1): ${corner.toArray()}`);
    const centre = toBox(new THREE.Vector3(0, 0.5, 0));
    assert.ok(near(centre.x, 0) && near(centre.y, 0) && near(centre.z, 0), `the box centre: ${centre.toArray()}`);
    const wallPoint = toBox(new THREE.Vector3(-1.3, 0.5, 1));
    assert.ok(Math.abs(wallPoint.x) > 1 + ONBOARD_CAR_BOX.soft, 'a wall 1.3 m beside the car is outside');
    for (const [label, extra] of [['not onboard', { onboard: false }], ['no body', { carBody: null }], ['no bounds', { carBounds: null }],
        ['empty bounds', { carBounds: { min: [0, 0, 0], max: [0, 1, 1] } }], ['NaN bounds', { carBounds: { min: [NaN, 0, 0], max: [1, 1, 1] } }]]) {
        updateGradeView(pass, { camera, onboard: true, carBody, carBounds, ...extra });
        assert.equal(u.uCarReach.value, 0, `${label}: the depth band decides`);
    }
    camera.position.set(0, 0, 0);
    camera.rotation.set(0, 0, 0);
    camera.updateMatrixWorld();

    updateGradeView(pass, { camera, onboard: false, defocusPx: 6, dirt: 0.4 });
    assert.equal(u.uOnboard.value, 0);
    assert.equal(u.uDefocusPx.value, 0);
    assert.equal(u.uDirt.value, 0);
    bloom.dispose();
    pass.dispose();
});

check('Flow centre is the heading on screen, whatever the eye position', () => {
    const pass = createGradePass();
    const u = pass.uniforms;
    bindGradeInputs(pass, { depthTexture: new THREE.DepthTexture(8, 8) });
    const camera = new THREE.PerspectiveCamera(66.7, 16 / 9, 0.045, 2500);
    camera.position.set(120, 3, -40);
    camera.rotation.set(0, 0.7, 0);
    camera.updateMatrixWorld();
    const forward = new THREE.Vector3(0, 0, -1).applyQuaternion(camera.quaternion);
    const view = (velocity) => updateGradeView(pass, { camera, onboard: true, velocity });

    view(forward.clone().multiplyScalar(60));
    assert.ok(Math.abs(u.uFlowCenter.value.x - 0.5) < 1e-6 && Math.abs(u.uFlowCenter.value.y - 0.5) < 1e-6);

    // 10° to the camera's right: x = 0.5 + 0.5·tan(10°)·P00.
    const right = forward.clone().applyAxisAngle(new THREE.Vector3(0, 1, 0), -10 * Math.PI / 180);
    view(right.clone().multiplyScalar(60));
    const expected = 0.5 + 0.5 * Math.tan(10 * Math.PI / 180) * camera.projectionMatrix.elements[0];
    assert.ok(Math.abs(u.uFlowCenter.value.x - expected) < 1e-5, `${u.uFlowCenter.value.x} vs ${expected}`);
    assert.ok(Math.abs(u.uFlowCenter.value.y - 0.5) < 1e-6);

    // Matches three's own projection of a far point along the heading.
    const far = camera.position.clone().addScaledVector(right, 1e5).project(camera);
    assert.ok(Math.abs(u.uFlowCenter.value.x - (far.x + 1) / 2) < 1e-4);

    // Reversing along that line: the world converges on the same point in
    // front (the focus of contraction). Crawling keeps the centre.
    view(right.clone().multiplyScalar(-8));
    assert.ok(Math.abs(u.uFlowCenter.value.x - expected) < 1e-5);
    const before = u.uFlowCenter.value.clone();
    view(new THREE.Vector3(0.3, 0, 0.2));
    assert.deepEqual(u.uFlowCenter.value.toArray(), before.toArray());
    // Sliding sideways puts it off screen, clamped.
    view(new THREE.Vector3(1, 0, 0).applyQuaternion(camera.quaternion).multiplyScalar(30));
    assert.deepEqual(u.uFlowCenter.value.toArray(), [1.5, 0.5]);
    pass.dispose();
});

check('chassisVelocity follows the rig axes: physics.js on the flat, the chassis pitch on a gradient', () => {
    // The rig as car.js builds it: YXZ, heading about Y, slope pitch, bank.
    const root = new THREE.Group();
    root.rotation.order = 'YXZ';
    const heading = 0.9;
    root.rotation.set(0, heading, 0);
    root.position.set(40, 2, -15);
    root.updateMatrixWorld();
    const v = new THREE.Vector3();
    chassisVelocity(v, root.matrixWorld, 70, -4);
    // physics.js integrates x += vF·sin h + vL·cos h, z += vF·cos h − vL·sin h.
    const expected = new THREE.Vector3(
        70 * Math.sin(heading) - 4 * Math.cos(heading),
        0,
        70 * Math.cos(heading) + 4 * Math.sin(heading)
    );
    assert.ok(v.distanceTo(expected) < 1e-9, `${v.toArray()} vs ${expected.toArray()}`);
    // Scale on the rig never scales the velocity.
    root.scale.setScalar(2);
    root.updateMatrixWorld();
    assert.ok(chassisVelocity(new THREE.Vector3(), root.matrixWorld, 70, -4).distanceTo(expected) < 1e-9);
    root.scale.setScalar(1);

    // A 10% climb: the onboard camera pitches with the chassis, so the flow
    // centre stays on the view axis only when the velocity pitches too.
    root.rotation.set(-Math.atan(0.1), heading, 0);
    root.updateMatrixWorld();
    const camera = new THREE.PerspectiveCamera(64, 16 / 9, 0.045, 2500);
    camera.rotation.y = Math.PI; // the onboard camera looks along the rig's +Z
    camera.position.set(0, 0.66, 0.1);
    root.add(camera);
    root.updateMatrixWorld(true);
    const pass = createGradePass();
    bindGradeInputs(pass, { depthTexture: new THREE.DepthTexture(8, 8) });
    updateGradeView(pass, { camera, onboard: true, velocity: chassisVelocity(v, root.matrixWorld, 70) });
    const centre = pass.uniforms.uFlowCenter.value;
    assert.ok(Math.abs(centre.x - 0.5) < 1e-6 && Math.abs(centre.y - 0.5) < 1e-6, centre.toArray());
    // (sensitivity) the horizontal heading alone lands a 5.7° climb off-centre.
    const flat = new THREE.Vector3(Math.sin(heading), 0, Math.cos(heading)).multiplyScalar(70);
    updateGradeView(pass, { camera, onboard: true, velocity: flat });
    assert.ok(centre.y < 0.45, `flat heading on a climb: ${centre.y}`);
    pass.dispose();
});

check('The pass runs the variant the view asks for, links all five, the lens visibility pass and the lens source on its first frame without KHR_parallel_shader_compile, pre-sizes the lens source, and never samples the depth it draws into', () => {
    const pass = createGradePass();
    const u = pass.uniforms;
    const depth = new THREE.DepthTexture(8, 8);
    const sceneTarget = new THREE.WebGLRenderTarget(8, 8, { samples: 4, depthTexture: depth });
    const pingTarget = new THREE.WebGLRenderTarget(8, 8);
    const plainTarget = new THREE.WebGLRenderTarget(8, 8, { depthTexture: depth });
    const bloom = { renderTargetsHorizontal: [{ texture: new THREE.Texture() }] };
    bindGradeInputs(pass, { depthTexture: depth, bloomPass: bloom });
    const camera = new THREE.PerspectiveCamera(64, 16 / 9, 0.045, 2500);
    camera.updateMatrixWorld();
    const view = { camera, onboard: true, velocity: new THREE.Vector3(20, 0, -60), defocusPx: 6, dirt: 0.25 };
    assert.equal(updateGradeView(pass, view), true, 'onboard stages live');
    u.uSpeed.value = 1;
    u.uCenter.value.set(0.3, 0.6);
    const flow = u.uFlowCenter.value.toArray();

    const names = new Map([[sceneTarget, 'scene'], [pingTarget, 'ping'], [plainTarget, 'plain'], [null, 'canvas']]);
    const live = [1, [0.3, 0.6]];
    const unmasked = [ONBOARD_UNMASKED_SPEED, flow];

    // First frame, no KHR_parallel_shader_compile (a link cannot be waited
    // for without blocking): every variant links into a throwaway 1×1 target
    // first, then the lens visibility and lens source programs (neither's
    // own texels touched); then the lens source is sized to the frame and
    // drawn once (prepareLens: no texture is created on the first wet frame).
    const disposed = [];
    const dispose = THREE.WebGLRenderTarget.prototype.dispose;
    THREE.WebGLRenderTarget.prototype.dispose = function () {
        disposed.push(this);
        return dispose.call(this);
    };
    let renderer = recordingRenderer(pass, names);
    try {
        // MSAA renderbuffers: the depth texture is only a resolve target — safe.
        pass.render(renderer, sceneTarget, pingTarget);
    } finally {
        THREE.WebGLRenderTarget.prototype.dispose = dispose;
    }
    assert.deepEqual(renderer.draws.splice(0), [
        ['chase', '1x1', ...live],
        ['onboard', '1x1', ...live],
        ['onboardWet', '1x1', ...live],
        ['broadcast', '1x1', ...live],
        ['broadcastWet', '1x1', ...live],
        ['vis', '1x1', ...live],
        ['lens', '1x1', ...live],
        ['lens', '1x1', ...live],
        ['onboard', 'scene', ...live],
    ]);
    assert.equal(pass.lensPrepared, true);
    assert.equal(disposed.length, 1, 'the warm-up target is freed right away');
    assert.equal(pass.warmed, true);
    assert.equal(pass.onboardFallback, false);

    // Render-to-texture MSAA, and a target without MSAA: the depth texture is
    // the attachment itself, so the chase variant draws instead (it samples
    // no depth), at the pre-mask strength, centred on the heading, and the
    // pass flags the fallback for the visor overlay.
    renderer = recordingRenderer(pass, names, { renderToTexture: true });
    pass.render(renderer, sceneTarget, pingTarget);
    assert.equal(pass.onboardFallback, true);
    pass.render(recordingRenderer(pass, names), plainTarget, pingTarget);
    // The ping-pong partner never holds the scene depth.
    pass.render(renderer, pingTarget, sceneTarget);
    assert.equal(pass.onboardFallback, false);
    assert.deepEqual(renderer.draws.splice(0), [
        ['chase', 'scene', ...unmasked],
        ['onboard', 'ping', ...live],
    ]);
    // Every uniform is back for the next frame.
    assert.equal(u.tDepth.value, depth);
    assert.deepEqual([u.uOnboard.value, u.uDefocusPx.value, u.uDirt.value, u.uSpeed.value], [1, 6, 0.25, 1]);
    assert.deepEqual(u.uCenter.value.toArray(), [0.3, 0.6]);

    // The variant matrix: style × water (uWater: beads, mist or fog).
    const full = fullView(camera);
    full.visorOn = true;
    // A wet program first box-filters the read buffer into the lens source
    // (LENS_SOURCE, 1/8 of it: 1×1 here) and reads it through tLens.
    names.set(pass.lensSource.target, 'lensSource');
    const pick = (variant, mist) => {
        full.variant = variant;
        full.visor.mist = mist;
        updateGradeView(pass, full);
        const r = recordingRenderer(pass, names);
        pass.render(r, pingTarget, sceneTarget);
        return r.draws.map(([name, target]) => (name === 'lens' ? `lens>${target}` : name)).join(' ');
    };
    assert.deepEqual(
        [pick('onboard', 0), pick('onboard', 0.1), pick('broadcast', 0), pick('broadcast', 0.1), pick('pilot?', 0)],
        ['onboard', 'lens>lensSource onboardWet', 'broadcast', 'lens>lensSource broadcastWet', 'onboard'],
        'the dry variant whenever uWater = 0; a wet one after its lens source'
    );
    assert.equal(u.tLens.value, pass.lensSource.target.texture);
    assert.equal(pass.lensSource.material.uniforms.tDiffuse.value, sceneTarget.texture, 'the lens source reads the read buffer');
    assert.deepEqual([pass.lensSource.target.width, pass.lensSource.target.height], [1, 1], 'ceil(8 / 8)');
    // The camera's defocus of a bead's image (final review, Q16): the lens
    // source is mip-mapped, and both tap paths read it at the level of
    // uLensBlur on screen times the bead's minification, from the slope of
    // its offset field (taken before the per-pixel branches: derivatives).
    const lensTexture = pass.lensSource.target.texture;
    assert.ok(lensTexture.generateMipmaps === true && lensTexture.minFilter === THREE.LinearMipmapLinearFilter, 'the lens source is mip-mapped');
    const fragment = GRADE_SHADER.fragmentShader;
    assert.ok(fragment.includes('return log2(max(1.0, uLensBlur * uLensK * min(slope * frameHeight, 40.0) * sourceHeight));'), 'the level of the on-screen blur in the source');
    const waterBlock = fragment.slice(fragment.indexOf('if (uWater > 0.0) {'));
    assert.ok(waterBlock.indexOf('float lensLod = lensDefocusLod(max(abs(dFdx(n.x)), abs(dFdy(n.y))));') < waterBlock.indexOf('if (water.b + water.a > 0.004) {'),
        'the slope is taken in uniform control flow');
    const lensFn = fragment.slice(fragment.indexOf('vec3 lensColor('));
    const lensBody = lensFn.slice(0, lensFn.indexOf('return result;'));
    assert.equal((lensBody.match(/textureLod[(]tLens, [^;]*, lod[)]/g) ?? []).length, 2, 'both tap paths read the defocus level');
    assert.doesNotMatch(lensBody, /textureLod[(]tLens, [^;]*, 0[.]0[)]/, 'no sharp tap left in the lens');
    full.visorOn = false;
    full.visor.mist = 0.2;
    full.variant = 'broadcast';
    updateGradeView(pass, full);
    assert.equal(u.uWater.value, 0, 'visor effects off: no water either');

    // Chase and TV: the chase variant as set, wherever it draws.
    view.onboard = false;
    assert.equal(updateGradeView(pass, view), false);
    renderer = recordingRenderer(pass, names, { renderToTexture: true });
    pass.render(renderer, sceneTarget, pingTarget);
    // The last pass of a chain draws to the canvas.
    view.onboard = true;
    updateGradeView(pass, view);
    pass.renderToScreen = true;
    pass.render(renderer, sceneTarget, pingTarget);
    assert.deepEqual(renderer.draws.splice(0), [
        ['chase', 'scene', ...live],
        ['onboard', 'canvas', ...live],
    ]);
    pass.dispose();
    depth.dispose();
});

/**
 * A renderer stub with KHR_parallel_shader_compile: compile() starts a
 * program (not ready until the test finishes it), a draw of a compiled
 * program that is not ready yet is recorded as BLOCK (a real draw would stall
 * on the link), and a draw of a program never compiled links it on the spot.
 */
function parallelRenderer(pass, names, { renderToTexture = false } = {}) {
    const draws = [];
    const compiles = [];
    const store = new WeakMap();
    let current = null;
    const label = (material) => {
        for (const key of ['chaseMaterial', 'onboardMaterial', 'onboardWetMaterial', 'broadcastMaterial', 'broadcastWetMaterial']) {
            if (material === pass[key]) {
                return key.replace('Material', '');
            }
        }
        if (material === pass.lensSource?.material) {
            return 'lens';
        }
        return material === pass.lensVis?.material ? 'vis' : '?';
    };
    const properties = {
        get: (material) => {
            if (!store.has(material)) {
                store.set(material, {});
            }
            return store.get(material);
        },
    };
    const program = (ready) => ({
        ready,
        isReady() {
            return this.ready;
        },
    });
    return {
        draws,
        compiles,
        properties,
        extensions: { has: (name) => name === 'KHR_parallel_shader_compile' || (renderToTexture && name === 'WEBGL_multisampled_render_to_texture') },
        getRenderTarget: () => current,
        setRenderTarget: (target) => {
            current = target;
        },
        clear() {},
        compile: (group) => {
            const labels = [];
            group.traverse((object) => {
                if (object.isMesh) {
                    labels.push(label(object.material));
                    const entry = properties.get(object.material);
                    entry.currentProgram ??= program(false);
                }
            });
            compiles.push({ labels, target: current ? `${current.width}x${current.height}` : 'canvas' });
            return new Set();
        },
        /** Finishes the background link of these programs. */
        finish: (...labels) => {
            for (const key of labels) {
                const material = key === 'vis' ? pass.lensVis.material : key === 'lens' ? pass.lensSource.material : pass[`${key}Material`];
                properties.get(material).currentProgram.ready = true;
            }
        },
        render: (mesh) => {
            const entry = properties.get(mesh.material);
            const blocked = entry.currentProgram !== undefined && !entry.currentProgram.ready;
            // A draw links whatever it has to (the real renderer blocks there).
            entry.currentProgram ??= program(true);
            entry.currentProgram.ready = true;
            const target = names.get(current) ?? (current ? `${current.width}x${current.height}` : 'canvas');
            draws.push([blocked ? `BLOCK ${label(mesh.material)}` : label(mesh.material), target]);
        },
    };
}

check('With KHR_parallel_shader_compile the first frame links only the chase program; the rest link in the background, settle, and a drawable finish stands in meanwhile', () => {
    const depth = new THREE.DepthTexture(8, 8);
    const scene = new THREE.WebGLRenderTarget(8, 8, { samples: 4, depthTexture: depth });
    const ping = new THREE.WebGLRenderTarget(8, 8);
    const names = new Map([[scene, 'scene'], [ping, 'ping']]);
    const bloom = { renderTargetsHorizontal: [{ texture: new THREE.Texture() }] };
    const camera = new THREE.PerspectiveCamera(64, 16 / 9, 0.045, 2500);
    camera.updateMatrixWorld();
    const cockpit = new THREE.Object3D();
    cockpit.updateMatrixWorld();
    const makeView = () => {
        const view = fullView(camera);
        Object.assign(view, { onboard: false, cockpitMatrix: cockpit.matrixWorld, shutter: 1 / 400, sunVisible: true });
        Object.assign(view.flare, { strength: 1, veil: 1 });
        return view;
    };

    const pass = createGradePass({ style: 'pilot' });
    bindGradeInputs(pass, { depthTexture: depth, bloomPass: bloom });
    // A linked program is left to the driver for PROGRAM_SETTLE_MS before its
    // first draw; the stub's links finish instantly, so the wait is what shows.
    assert.equal(pass.programSettleMs, PROGRAM_SETTLE_MS);
    assert.ok(PROGRAM_SETTLE_MS >= 600, 'measured: a first draw sooner than ~0.6 s after the link still stalls');
    pass.programSettleMs = 1e9;
    const view = makeView();
    const renderer = parallelRenderer(pass, names);
    const seen = [];
    const frame = () => {
        updateGradeView(pass, view);
        pass.render(renderer, ping, scene);
        const draws = renderer.draws.splice(0);
        seen.push(...draws);
        return draws;
    };
    const u = pass.uniforms;

    // First frame (chase view): only the chase program links now; the other
    // six start in the background, the pilot's first (its wet finish with the
    // lens source it reads), keyed as drawn (a render target bound, not the
    // canvas).
    assert.deepEqual(frame(), [['chase', '1x1'], ['chase', 'ping']]);
    assert.deepEqual(renderer.compiles, [{ labels: ['onboard', 'onboardWet', 'lens', 'broadcast', 'broadcastWet', 'vis'], target: '1x1' }]);
    assert.equal(pass.pendingPrograms.length, 6);

    // Onboard before any onboard program can draw: the chase fallback, as on
    // a depth-feedback frame (unmasked blur on the heading, the visor
    // overlay takes the visor), predicted before the frame; no post shutter.
    Object.assign(view, { onboard: true, variant: 'broadcast' });
    u.uSpeed.value = 1;
    updateGradeView(pass, view);
    assert.equal(pass.onboardFallback, true, 'predicted by updateGradeView');
    pass.render(renderer, ping, scene);
    const fallbackDraws = renderer.draws.splice(0);
    seen.push(...fallbackDraws);
    assert.deepEqual(fallbackDraws, [['chase', 'ping']]);
    assert.equal(u.uSpeed.value, 1, 'the unmasked speed is restored after the draw');
    assert.equal(pass.postShutter, 0);
    // Linked but still settling: nothing changes.
    renderer.finish('onboard', 'onboardWet', 'lens', 'broadcast', 'broadcastWet', 'vis');
    assert.deepEqual(frame(), [['chase', 'ping']]);
    assert.equal(pass.pendingPrograms.length, 0);
    assert.equal(pass.settlingPrograms.length, 6);

    // Only the pilot's dry program settled: it stands in for broadcast, with
    // no post shutter (residualShutter keeps the road's own) and no lens step.
    const settle = (...labels) => {
        for (const key of labels) {
            const material = key === 'vis' ? pass.lensVis.material : key === 'lens' ? pass.lensSource.material : pass[`${key}Material`];
            pass.settleSince[pass.settlingPrograms.indexOf(material)] = -1e12;
        }
    };
    settle('onboard');
    updateGradeView(pass, view);
    assert.equal(pass.onboardFallback, false);
    assert.equal(pass.postShutter, 0, 'no broadcast program draws, so no post shutter');
    assert.ok(u.uShutter.value > 0, 'while its history runs on');
    pass.render(renderer, ping, scene);
    const standIn = renderer.draws.splice(0);
    seen.push(...standIn);
    assert.deepEqual(standIn, [['onboard', '1x1'], ['onboard', 'ping']], 'drawn once, then used');
    view.visorOn = true;
    view.visor.mist = 0.2;
    assert.deepEqual(frame(), [['onboard', 'ping']], 'wet broadcast: still the drawable stand-in');

    // Broadcast and the lens visibility settle: drawn once at the start of
    // the next frame, then used; that frame reports its shutter.
    settle('broadcast', 'vis');
    view.visor.mist = 0;
    updateGradeView(pass, view);
    assert.equal(pass.postShutter, 1 / 400, 'the frame that draws broadcast reports its shutter');
    pass.render(renderer, ping, scene);
    const warmed = renderer.draws.splice(0);
    seen.push(...warmed);
    assert.deepEqual(warmed.map(([name]) => name).slice(0, 2).sort(), ['broadcast', 'vis']);
    assert.deepEqual(warmed.slice(2), [['vis', '1x1'], ['broadcast', 'ping']]);
    // Wet while the wet broadcast program settles: the dry broadcast stands in.
    view.visor.mist = 0.2;
    assert.deepEqual(frame(), [['vis', '1x1'], ['broadcast', 'ping']]);
    assert.equal(pass.postShutter, 1 / 400);
    // The wet broadcast program settled but not the lens source it reads:
    // still the dry one.
    settle('broadcastWet');
    assert.deepEqual(frame(), [['broadcastWet', '1x1'], ['vis', '1x1'], ['broadcast', 'ping']], 'no wet frame without its lens source');
    // With the default wait the rest settle on their own (the clock is real).
    // The lens source is sized and drawn once as soon as its program can be
    // (prepareLens), then redrawn whole on this first wet frame.
    pass.programSettleMs = 0;
    const last = frame();
    assert.deepEqual(last.slice(0, 2).map(([name]) => name).sort(), ['lens', 'onboardWet']);
    assert.deepEqual(last.slice(2), [['lens', '1x1'], ['vis', '1x1'], ['lens', '1x1'], ['broadcastWet', 'ping']]);
    assert.equal(pass.pendingPrograms.length + pass.settlingPrograms.length + pass.programsToWarm.length, 0);
    assert.ok(seen.every(([name]) => !name.startsWith('BLOCK')), 'no frame ever waited on a link');
    pass.dispose();

    // linkNow: everything linked at once (a blocking wait, by design).
    const blocking = createGradePass({ style: 'broadcast' });
    bindGradeInputs(blocking, { depthTexture: depth, bloomPass: bloom });
    const r2 = parallelRenderer(blocking, names);
    blocking.linkNow(r2, scene);
    assert.equal(blocking.pendingPrograms.length + blocking.settlingPrograms.length, 0);
    assert.equal(blocking.programsReady.size, 7);
    assert.deepEqual(r2.draws.map(([name]) => name.replace('BLOCK ', '')).sort(),
        ['broadcast', 'broadcastWet', 'chase', 'lens', 'onboard', 'onboardWet', 'vis']);
    assert.deepEqual(r2.compiles[0].labels, ['broadcast', 'vis', 'broadcastWet', 'lens', 'onboard', 'onboardWet'], 'broadcast first when it is the style');
    blocking.dispose();

    // compileGradePrograms: every link starts early (Game.#warmup awaits
    // them behind the loading screen), so the first frame only draws each
    // program once and nothing is left in the background.
    const early = createGradePass({ style: 'broadcast' });
    bindGradeInputs(early, { depthTexture: depth, bloomPass: bloom });
    const r3 = parallelRenderer(early, names, { renderToTexture: true });
    const materials = compileGradePrograms(early, r3);
    assert.equal(materials.size, 7);
    assert.deepEqual(r3.compiles, [{ labels: ['chase', 'onboard', 'onboardWet', 'broadcast', 'broadcastWet', 'vis', 'lens'], target: '1x1' }]);
    assert.equal(compileGradePrograms({}, r3).size, 0, 'anything else: nothing to compile');
    r3.finish('chase', 'onboard', 'onboardWet', 'broadcast', 'broadcastWet', 'vis', 'lens');
    const earlyView = makeView();
    updateGradeView(early, earlyView);
    // Ultra's GTAO swap: the grade draws into the scene target itself.
    early.render(r3, scene, ping);
    assert.deepEqual(r3.draws.splice(0).map(([name]) => name), ['chase', 'onboard', 'onboardWet', 'broadcast', 'broadcastWet', 'vis', 'lens', 'lens', 'chase']);
    assert.equal(early.pendingPrograms.length + early.settlingPrograms.length, 0);
    // The depth fallback is predicted before the frame from the last write
    // target: no post shutter while the chase program has to draw.
    Object.assign(earlyView, { onboard: true, variant: 'broadcast' });
    updateGradeView(early, earlyView);
    updateGradeView(early, earlyView);
    assert.equal(early.onboardFallback, true);
    assert.ok(early.uniforms.uShutter.value > 0);
    assert.equal(early.postShutter, 0);
    early.render(r3, ping, scene);
    updateGradeView(early, earlyView);
    assert.equal(early.onboardFallback, false);
    assert.equal(early.postShutter, 1 / 400);
    early.dispose();
    depth.dispose();
});

check('Without a cockpit view the pass is chase-only: no onboard programs, lens visibility, lens source, dirt or water, never onboard', () => {
    const pass = createGradePass({ onboard: false });
    const u = pass.uniforms;
    for (const key of ['onboardMaterial', 'onboardWetMaterial', 'broadcastMaterial', 'broadcastWetMaterial', 'lensVis', 'lensShadeWhite', 'lensSource', 'dirtTexture', 'waterTexture']) {
        assert.equal(pass[key], null, key);
    }
    assert.equal(u.tDirt.value, null, 'the ~30 ms dirt generation is skipped');
    const depth = new THREE.DepthTexture(8, 8);
    bindGradeInputs(pass, { depthTexture: depth, bloomPass: { renderTargetsHorizontal: [{ texture: new THREE.Texture() }] } });
    const camera = new THREE.PerspectiveCamera(64, 16 / 9, 0.045, 2500);
    camera.updateMatrixWorld();
    const view = fullView(camera);
    Object.assign(view, { velocity: new THREE.Vector3(0, 0, -60), defocusPx: 6, dirt: 0.25, variant: 'broadcast', visorOn: true, shutter: 1 / 400, cockpitMatrix: new THREE.Matrix4() });
    view.flare.strength = 1;
    assert.equal(updateGradeView(pass, view), false, 'Game keeps the chase blur and its 0.7 onboard factor');
    assert.deepEqual([u.uOnboard.value, u.uDefocusPx.value, u.uDirt.value, u.uVisorOn.value, u.uShutter.value], [0, 0, 0, 0, 0]);
    assert.deepEqual(u.uLensGain.value.toArray(), [0, 0, 4, 0]);
    assert.equal(pass.lensPending, false);
    assert.equal(u.uNear.value, 0.045, 'the camera terms still update');

    const draws = [];
    let current = null;
    const renderer = {
        extensions: { has: () => false },
        getRenderTarget: () => current,
        setRenderTarget: (target) => {
            current = target;
        },
        clear() {},
        render: (mesh) => draws.push(mesh.material === pass.chaseMaterial ? 'chase' : '?'),
    };
    // Even a stray uOnboard draws the chase program: there is no other.
    u.uOnboard.value = 1;
    pass.render(renderer, new THREE.WebGLRenderTarget(8, 8), new THREE.WebGLRenderTarget(8, 8));
    assert.deepEqual(draws, ['chase', 'chase'], 'one warm-up draw, one real draw');

    const counts = disposeCounter([pass.chaseMaterial]);
    pass.dispose();
    pass.dispose();
    assert.equal(counts.get(pass.chaseMaterial), 1);
    depth.dispose();
});

check('Tint composer: setGrade keeps the base, the visor tint multiplies it only onboard, chase always gets the base', () => {
    const pass = createGradePass({ grade: { sat: 1.2, warm: [1.05, 1.0, 0.97], contrast: 1.04, grain: 0.8 }, saturationScale: 1.1 });
    const u = pass.uniforms;
    const base = pass.gradeBase;
    assert.ok(Math.abs(base.sat - 1.2 * 1.1) < 1e-12, 'the base is the uniform value, saturation scale included');
    assert.deepEqual([...base.warm], [1.05, 1.0, 0.97]);
    assert.deepEqual([base.contrast, base.grain], [1.04, 0.8]);
    const snapshot = () => [u.uSat.value, ...u.uWarm.value.toArray(), u.uContrast.value, u.uGrain.value];
    const baseline = snapshot();

    bindGradeInputs(pass, { depthTexture: new THREE.DepthTexture(8, 8) });
    const camera = new THREE.PerspectiveCamera(64, 16 / 9, 0.045, 2500);
    camera.updateMatrixWorld();
    const view = fullView(camera);
    view.tint = 1;
    updateGradeView(pass, view);
    const tinted = snapshot();
    assert.ok(Math.abs(tinted[0] - base.sat * VISOR_TINT_SMOKE.sat) < 1e-12);
    for (let c = 0; c < 3; c++) {
        assert.ok(Math.abs(tinted[1 + c] - base.warm[c] * VISOR_TINT_SMOKE.warm[c]) < 1e-7);
    }
    assert.ok(Math.abs(tinted[4] - base.contrast * VISOR_TINT_SMOKE.contrast) < 1e-12);
    assert.equal(tinted[5], base.grain, 'the tint leaves the grain alone');
    // Half a tint is half the multiplier.
    view.tint = 0.5;
    updateGradeView(pass, view);
    assert.ok(Math.abs(u.uSat.value - base.sat * (1 + (VISOR_TINT_SMOKE.sat - 1) * 0.5)) < 1e-12);
    // Tint 0 is the base exactly; leaving the helmet restores it exactly.
    view.tint = 0;
    updateGradeView(pass, view);
    assert.deepEqual(snapshot(), baseline);
    view.tint = 1;
    view.onboard = false;
    updateGradeView(pass, view);
    assert.deepEqual(snapshot(), baseline, 'chase frames always get the base');
    // Style grade multipliers (T8, off by default) and the direct writer.
    view.onboard = true;
    view.tint = 0;
    view.styleGrade = { sat: 0.97, contrast: 1.05, grain: 3 };
    updateGradeView(pass, view);
    assert.ok(Math.abs(u.uSat.value - base.sat * 0.97) < 1e-12);
    assert.ok(Math.abs(u.uContrast.value - base.contrast * 1.05) < 1e-12);
    assert.ok(Math.abs(u.uGrain.value - base.grain * 3) < 1e-12);
    writeOnboardGrade(pass);
    assert.deepEqual(snapshot(), baseline);
    // The direct writer follows the same rule: the tint only while onboard.
    writeOnboardGrade(pass, { tint: 1 });
    assert.ok(Math.abs(u.uSat.value - base.sat * VISOR_TINT_SMOKE.sat) < 1e-12, 'onboard: the tint applies');
    view.onboard = false;
    view.tint = 0;
    view.styleGrade = null;
    updateGradeView(pass, view);
    assert.equal(u.uOnboard.value, 0);
    writeOnboardGrade(pass, { tint: 1, styleSat: 0.9, styleContrast: 1.1, grainGain: 2 });
    assert.deepEqual(snapshot(), baseline, 'uOnboard 0 (chase, TV): the base whatever the values');
    const chaseOnly = createGradePass({ onboard: false, grade: { sat: 1.2 } });
    const chaseBaseline = [chaseOnly.uniforms.uSat.value, ...chaseOnly.uniforms.uWarm.value.toArray(), chaseOnly.uniforms.uContrast.value];
    chaseOnly.uniforms.uOnboard.value = 0;
    writeOnboardGrade(chaseOnly, { tint: 1 });
    assert.deepEqual([chaseOnly.uniforms.uSat.value, ...chaseOnly.uniforms.uWarm.value.toArray(), chaseOnly.uniforms.uContrast.value], chaseBaseline,
        'a chase-only pass never takes the visor tint');
    chaseOnly.dispose();
    // A new circuit grade moves the base (setGrade is the only way in).
    setGrade(pass, {}, 1);
    assert.equal(pass.gradeBase, base, 'the base object is reused');
    assert.equal(base.sat, GRADE_DEFAULTS.sat);
    pass.dispose();
});

check('Visor mapping: levels, film offset, peel slide and edge, veil, water gate and the rasterise contract', () => {
    const pass = createGradePass({ aspect: 16 / 9 });
    const u = pass.uniforms;
    bindGradeInputs(pass, { depthTexture: new THREE.DepthTexture(8, 8) });
    const camera = new THREE.PerspectiveCamera(64, 16 / 9, 0.045, 2500);
    camera.updateMatrixWorld();
    const view = fullView(camera);
    const visor = view.visor;
    Object.assign(visor, { dust: 0.5, grime: 0.7, bugs: 0.3 });
    visor.filmOffset.set([0.25, 0.75]);
    view.veilColor.setRGB(0.1, 0.2, 0.3);
    updateGradeView(pass, view);
    assert.equal(u.uVisorOn.value, 0, 'visorOn false: no visor');
    assert.deepEqual(u.uDirtLevel.value.toArray(), [0, 0, 0]);

    view.visorOn = true;
    updateGradeView(pass, view);
    assert.equal(u.uVisorOn.value, 1);
    assert.deepEqual(u.uDirtLevel.value.toArray(), [1, 0.3, 0.7], 'x = dust + grime above the fresh floor (capped), y = bugs, z = grime veil');
    assert.deepEqual(u.uDirtOffset.value.toArray(), [0.25, 0.75]);
    assert.deepEqual(u.uFilm.value.toArray(), [0, 0, VISOR_GRADE.filmEdge, 0]);
    const veil = u.uVeilColor.value.toArray();
    assert.ok(Math.abs(veil[0] - 0.1) < 1e-6 && Math.abs(veil[1] - 0.2) < 1e-6 && Math.abs(veil[2] - 0.3) < 1e-6);
    assert.equal(u.uWater.value, 0);

    // The peel: the OLD film's dirt slides left by 1.45·p² with its edge.
    visor.peel = 0.5;
    Object.assign(visor.peelFilm, { dust: 0.2, grime: 0.1, bugs: 0.6 });
    visor.peelFilm.offset.set([0.5, 0.125]);
    updateGradeView(pass, view);
    const slide = -VISOR_GRADE.peelSlide * 0.25;
    assert.deepEqual(u.uFilm.value.toArray().map((v) => Number(v.toFixed(6))), [slide, VISOR_GRADE.peelEdgeStart + slide, VISOR_GRADE.filmEdge, 1].map((v) => Number(v.toFixed(6))));
    // 0.2 + 0.1 above the floor: (0.3 − floor) / (1 − floor), as visorOverlay.js reveals it.
    const peelReveal = (0.3 - DIRT_REVEAL_FLOOR) / (1 - DIRT_REVEAL_FLOOR);
    assert.ok(Math.abs(u.uDirtLevel.value.x - peelReveal) < 1e-6 && Math.abs(u.uDirtLevel.value.y - 0.6) < 1e-6);
    assert.deepEqual(u.uDirtOffset.value.toArray(), [0.5, 0.125]);
    // The edge starts off the right edge and leaves past the left one.
    visor.peel = 0;
    updateGradeView(pass, view);
    assert.ok(u.uFilm.value.y - 0.05 > 1, 'p = 0: the film still covers the frame');
    visor.peel = 1;
    updateGradeView(pass, view);
    assert.ok(u.uFilm.value.y + 0.05 < 0, 'p = 1: the film is off the frame');
    visor.peel = -1;

    // Water: rasterised only when the beads changed or the texture is new.
    const calls = [];
    view.rasterizeWater = (data, width, height, aspect, output) => {
        calls.push([data, width, height, aspect, output]);
    };
    visor.dropCount = 3;
    visor.dropsChanged = false;
    const before = pass.waterTexture.version;
    updateGradeView(pass, view);
    assert.equal(u.uWater.value, 1);
    assert.equal(calls.length, 1, 'a fresh texture is filled once');
    assert.equal(calls[0][0], pass.waterTexture.image.data);
    assert.deepEqual(calls[0].slice(1, 4), [160, 90, 16 / 9]);
    assert.equal(calls[0][4], visor);
    assert.equal(pass.waterTexture.version, before + 1, 'a full upload (needsUpdate)');
    updateGradeView(pass, view);
    assert.equal(calls.length, 1, 'unchanged beads: no rasterise, no upload');
    visor.dropsChanged = true;
    updateGradeView(pass, view);
    assert.equal(calls.length, 2);
    // A resize reallocates the texture and refills it.
    const old = pass.waterTexture;
    const disposed = disposeCounter([old]);
    u.uAspect.value = 21 / 9;
    visor.dropsChanged = false;
    updateGradeView(pass, view);
    assert.equal(disposed.get(old), 1);
    assert.notEqual(pass.waterTexture, old);
    assert.equal(u.tWater.value, pass.waterTexture);
    assert.deepEqual(calls.at(-1).slice(1, 4), [waterTextureWidth(21 / 9), 90, 21 / 9]);
    assert.equal(waterTextureWidth(21 / 9), 192, 'capped at 192 texels');
    // Back from chase (visor off meanwhile): the first frame re-rasterises
    // even when visor.js reports no change that frame.
    const beforeChase = calls.length;
    view.onboard = false;
    updateGradeView(pass, view);
    view.onboard = true;
    visor.dropsChanged = false;
    updateGradeView(pass, view);
    assert.equal(calls.length, beforeChase + 1, 'the beads moved while the visor was off: refilled on return');
    updateGradeView(pass, view);
    assert.equal(calls.length, beforeChase + 1);
    // rasterizeWater reports whether a texel changed: no change, no upload.
    view.rasterizeWater = (...args) => {
        calls.push(args);
        return false;
    };
    const version = pass.waterTexture.version;
    visor.dropsChanged = true;
    updateGradeView(pass, view);
    assert.equal(pass.waterTexture.version, version, 'nothing changed: no upload');
    view.rasterizeWater = (...args) => {
        calls.push(args);
        return true;
    };
    updateGradeView(pass, view);
    assert.equal(pass.waterTexture.version, version + 1);
    // Mist or fog alone also selects the wet program; none of it selects dry.
    visor.dropCount = 0;
    visor.mist = 0.2;
    updateGradeView(pass, view);
    assert.deepEqual([u.uWater.value, u.uWaterMist.value], [1, 0.2]);
    visor.mist = 0;
    visor.fog = 0.15;
    updateGradeView(pass, view);
    assert.deepEqual([u.uWater.value, u.uFog.value], [1, 0.15]);
    visor.fog = 0;
    updateGradeView(pass, view);
    assert.equal(u.uWater.value, 0);
    // Inactive: every visor uniform off.
    view.onboard = false;
    visor.mist = 0.3;
    updateGradeView(pass, view);
    assert.deepEqual([u.uVisorOn.value, u.uWater.value, u.uWaterMist.value, u.uFog.value], [0, 0, 0, 0]);
    pass.dispose();
});

check('Heavy rain drops the bead lens to one tap (LENS_COST), with hysteresis; the lite tier always has one', () => {
    const pass = createGradePass({ aspect: 16 / 9 });
    const u = pass.uniforms;
    bindGradeInputs(pass, { depthTexture: new THREE.DepthTexture(8, 8) });
    const camera = new THREE.PerspectiveCamera(64, 16 / 9, 0.045, 2500);
    camera.updateMatrixWorld();
    const view = fullView(camera);
    view.visorOn = true;
    const visor = view.visor;
    // n beads of radius r (screen heights) cover n·π·r²/aspect of the frame.
    const rain = (n, r) => {
        visor.dropCount = n;
        visor.drops.fill(0);
        for (let i = 0; i < n; i++) {
            visor.drops[i * LENS_COST.dropStride + 2] = r;
            visor.drops[i * LENS_COST.dropStride + 3] = r;
        }
        updateGradeView(pass, view);
        return u.uLensTaps.value;
    };
    const cover = (n, r) => n * Math.PI * r * r / (16 / 9);
    // Measured (LENS_COST): 4 taps stay within ~0.5 ms up to ~2 % of the frame.
    assert.ok(LENS_COST.fullBelow < LENS_COST.liteAbove && LENS_COST.liteAbove <= 0.02, 'the gate sits where 4 taps still fit');
    assert.ok(cover(15, 0.02) < LENS_COST.fullBelow && cover(40, 0.02) > LENS_COST.liteAbove);
    assert.equal(rain(15, 0.02), 4, 'light rain: the full lens');
    assert.equal(rain(40, 0.02), 1, 'heavier rain: one tap');
    const between = Math.round((LENS_COST.fullBelow + LENS_COST.liteAbove) / 2 * (16 / 9) / (Math.PI * 0.02 * 0.02));
    assert.ok(cover(between, 0.02) > LENS_COST.fullBelow && cover(between, 0.02) < LENS_COST.liteAbove);
    assert.equal(rain(between, 0.02), 1, 'between the two thresholds it stays where it was');
    assert.equal(rain(15, 0.02), 4);
    assert.equal(rain(between, 0.02), 4);
    // The lite tier (not High, or governor stage > 0) is one tap whatever the rain.
    view.lensTaps = 1;
    assert.equal(rain(4, 0.02), 1);
    view.lensTaps = 4;
    // A dry visor resets the gate.
    rain(90, 0.02);
    view.visorOn = false;
    updateGradeView(pass, view);
    assert.equal(u.uLensTaps.value, 4);
    assert.equal(pass.lensLite, false);
    pass.dispose();
});

check('Two drops that nearly touch leave no grey block between them (step 7 W7): the strip where the offset field jumps takes at most one mip level more blur than the image in the bigger drop; drops from 0.025 screen heights up keep their own', () => {
    const line = /float lensDefocusLod\(float slope\) \{[^}]*return ([^;]+);/.exec(GRADE_SHADER.fragmentShader);
    assert.ok(line, 'the wet stage has its defocus level');
    // Evaluates only this repository's own shader line (no outside input).
    // eslint-disable-next-line no-new-func
    const levelOf = new Function('slope', 'frameHeight', 'sourceHeight', 'uLensBlur', 'uLensK', 'log2', 'max', 'min', `return ${line[1]};`);
    const sourceHeight = (lines) => Math.ceil(lines / LENS_SOURCE.scale);
    const level = (slope, lines) => levelOf(slope, lines, sourceHeight(lines), VISOR_GRADE.lensBlur, VISOR_GRADE.lensK, Math.log2, Math.max, Math.min);
    /** The level of a drop of radius r (screen heights) by itself, unclamped: its blur on screen over its minification. */
    const own = (r, lines) => Math.log2(Math.max(1, (VISOR_GRADE.lensBlur * VISOR_GRADE.lensK * sourceHeight(lines)) / r));
    for (const lines of [900, 1080, 2160]) {
        for (const r of [0.025, 0.03, 0.042, BEADS.radiusMax]) {
            assert.ok(Math.abs(level(1 / (r * lines), lines) - own(r, lines)) < 1e-6, `r ${r} at ${lines} lines keeps its own blur`);
        }
        assert.ok(Math.abs(level(1 / (BEADS.radiusMin * lines), lines) - own(0.025, lines)) < 1e-6, `the smallest drop at ${lines} lines`);
    }

    // Pairs as visor.js leaves them (closer ones merge), at every angle, through its own water texture and the wet stage's bilinear lookups
    // and 2 × 2 derivatives.
    const lines = 900;
    const aspect = 16 / 9;
    const H = WATER_TEXTURE.height;
    const W = waterTextureWidth(aspect);
    const u8 = new Uint8Array(W * H * 4);
    const channel = (x, y, c) => {
        const tx = ((x + 0.5) / (lines * aspect)) * W - 0.5;
        const ty = ((y + 0.5) / lines) * H - 0.5;
        const i = Math.floor(tx);
        const j = Math.floor(ty);
        const at = (a, b) => u8[((j + b) * W + i + a) * 4 + c];
        return (at(0, 0) * (1 - tx + i) + at(1, 0) * (tx - i)) * (1 - ty + j) + (at(0, 1) * (1 - tx + i) + at(1, 1) * (tx - i)) * (ty - j);
    };
    const offset = (x, y, c) => (channel(x, y, c) - 128) / 127;
    let before = 0;
    let after = 0;
    let strips = 0;
    for (const [small, big] of [[0.012, 0.03], [0.016, 0.042], [0.02, 0.05]]) {
        for (const closeness of [BEADS.mergeFactor + 0.02, 0.9, 1]) {
            for (let k = 0; k < 8; k++) {
                const angle = (k * Math.PI) / 4 + 0.1;
                const apart = closeness * (small + big);
                const drops = new Float32Array(2 * LENS_COST.dropStride);
                drops.set([0.5, 0.5, big, big, 1, 0, 0, 1], 0);
                drops.set([0.5 + (Math.cos(angle) * apart) / aspect, 0.5 + Math.sin(angle) * apart, small, small, 1, 0, 0, 1], LENS_COST.dropStride);
                rasterizeWater(u8, W, H, aspect, { drops, dropCount: 2 });
                let worst = 0;
                for (let y = 330; y < 570; y += 2) {
                    for (let x = 680; x < 920; x += 2) {
                        const nx = offset(x, y, 0);
                        const ny = offset(x, y, 1);
                        // The lens image's share of the pixel: none in the rim band and outside the drops.
                        const share = 0.85 * (channel(x, y, 2) / 255) * (1 - THREE.MathUtils.smoothstep(Math.hypot(nx, ny), 0.7, 1));
                        if (share < 0.2) {
                            continue;
                        }
                        const slope = Math.max(Math.abs(offset(x + 1, y, 0) - nx), Math.abs(offset(x, y + 1, 1) - ny));
                        worst = Math.max(worst, own(1 / (slope * lines), lines) - own(big, lines));
                        after = Math.max(after, level(slope, lines) - own(big, lines));
                    }
                }
                before = Math.max(before, worst);
                strips += worst > 1.5 ? 1 : 0;
            }
        }
    }
    console.log(`  the blur beside the bigger drop: up to ${before.toFixed(1)} mip levels more without the clamp (over 1.5 in ${strips} of 72 pairs), ${after.toFixed(2)} with it`);
    assert.ok(before > 2 && strips > 20, `the pairs do ask for it (${before.toFixed(2)}, ${strips})`);
    assert.ok(after < 1.05, `at most one level more (${after.toFixed(2)})`);
});

check('Haze ahead, brow and jello reach the program only when the onboard pass is live (and jello only in broadcast)', () => {
    const pass = createGradePass();
    const u = pass.uniforms;
    bindGradeInputs(pass, { depthTexture: new THREE.DepthTexture(8, 8) });
    const camera = new THREE.PerspectiveCamera(64, 16 / 9, 0.045, 2500);
    camera.updateMatrixWorld();
    const view = fullView(camera);
    const haze = hazeAheadOutput();
    haze.uv.set([0.45, 0.55]);
    haze.radii.set([0.08, 0.05]);
    haze.amp = 0.7;
    haze.depth = 14;
    view.hazeAhead = haze;
    updateGradeView(pass, view);
    assert.equal(u.uHazeCarAmp.value, 0, 'no target picked');
    haze.active = true;
    updateGradeView(pass, view);
    assert.ok(Math.abs(u.uHazeCarAmp.value - 0.7) < 1e-7);
    assert.deepEqual(u.uHazeCar.value.toArray().map((v) => Number(v.toFixed(5))), [0.45, 0.55, 0.08, 0.05]);
    assert.equal(u.uHazeCarDepth.value, 14);
    view.haze = 0;
    updateGradeView(pass, view);
    assert.equal(u.uHazeCarAmp.value, 0, 'governor stage ≥ 2 turns it off');
    view.haze = 1;
    haze.radii[1] = 0;
    updateGradeView(pass, view);
    assert.equal(u.uHazeCarAmp.value, 0, 'a degenerate ellipse never divides by 0');
    haze.radii[1] = 0.05;

    view.brow = 0.2;
    jelloUniform(view.jello, { jolt: 1, distance: 12.3, speed: 60 }, 1);
    updateGradeView(pass, view);
    assert.ok(Math.abs(u.uBrow.value - 0.2) < 1e-9);
    assert.deepEqual(u.uJello.value.toArray(), [0, 0, 0, 0], 'pilot: no jello');
    view.variant = 'broadcast';
    updateGradeView(pass, view);
    assert.ok(u.uJello.value.x > 0 && Math.abs(u.uJello.value.z - view.jello[2]) < 1e-6);
    view.onboard = false;
    updateGradeView(pass, view);
    assert.deepEqual([u.uHazeCarAmp.value, u.uBrow.value, ...u.uJello.value.toArray()], [0, 0, 0, 0, 0, 0]);
    pass.dispose();
});

check('Wet frame (U2 step 1): the lens source refreshes by halves (scissor), whole on the first wet frame, a cut, a program switch or a resize; alternate and full modes; pre-sized at warm-up and after setSize', () => {
    const pass = createGradePass();
    const depth = new THREE.DepthTexture(64, 32);
    bindGradeInputs(pass, { depthTexture: depth, bloomPass: null });
    const camera = new THREE.PerspectiveCamera(64, 2, 0.045, 2500);
    camera.updateMatrixWorld();
    const view = fullView(camera);
    view.visorOn = true;
    view.variant = 'broadcast';
    const ping = new THREE.WebGLRenderTarget(64, 32);
    const scene = new THREE.WebGLRenderTarget(64, 32, { samples: 4, depthTexture: depth });
    const lensTarget = pass.lensSource.target;
    // Records every draw into the lens source: its scissor while drawing.
    let current = null;
    const lensDraws = [];
    const allocations = [];
    const renderer = {
        extensions: { has: () => false },
        getRenderTarget: () => current,
        setRenderTarget: (target) => {
            current = target;
        },
        initTexture: (texture) => allocations.push(texture),
        clear() {},
        render: () => {
            if (current === lensTarget) {
                lensDraws.push(current.scissorTest ? [current.scissor.y, current.scissor.w] : 'whole');
            }
        },
    };
    const frame = (mist) => {
        view.visor.mist = mist;
        updateGradeView(pass, view);
        lensDraws.length = 0;
        pass.render(renderer, ping, scene);
        return lensDraws.slice();
    };
    // Warm-up: the copy is sized (64×32 / 8 = 8×4) and drawn whole once, dry,
    // and the water texture uploaded: nothing is created on the first wet frame.
    assert.deepEqual(frame(0), ['whole']);
    assert.deepEqual([lensTarget.width, lensTarget.height], [8, 4]);
    assert.deepEqual(allocations, [pass.waterTexture], 'the water texture uploads at warm-up');
    assert.deepEqual(frame(0), [], 'dry frames never touch it');
    // First wet frame: whole; then bottom and top halves in turn.
    assert.deepEqual(frame(0.2), ['whole']);
    assert.deepEqual([frame(0.2), frame(0.2), frame(0.2), frame(0.2)], [[[0, 2]], [[2, 2]], [[0, 2]], [[2, 2]]]);
    assert.equal(lensTarget.scissorTest, false, 'the scissor is released after each half');
    // A cut: whole again.
    view.cut = 3;
    assert.deepEqual(frame(0.2), ['whole']);
    assert.deepEqual(frame(0.2), [[0, 2]]);
    // A program switch (broadcast → pilot wet): whole.
    view.variant = 'onboard';
    assert.deepEqual(frame(0.2), ['whole']);
    // A dry frame in between: the next wet one is whole.
    frame(0);
    assert.deepEqual(frame(0.2), ['whole']);
    // A resize: setSize re-prepares at the next frame (wet or dry), whole.
    ping.setSize(128, 72);
    scene.setSize(128, 72);
    pass.setSize(128, 72);
    assert.deepEqual(frame(0), ['whole'], 'pre-sized after the resize, before any wet frame');
    assert.deepEqual([lensTarget.width, lensTarget.height], [16, 9]);
    assert.deepEqual(frame(0.2), ['whole']);
    assert.deepEqual(frame(0.2), [[0, 4]], 'odd heights split floor/ceil');
    assert.deepEqual(frame(0.2), [[4, 5]]);
    // The other modes.
    pass.lensRefresh = 'alternate';
    frame(0);
    assert.deepEqual([frame(0.2), frame(0.2), frame(0.2), frame(0.2), frame(0.2)], [['whole'], [], ['whole'], [], ['whole']]);
    pass.lensRefresh = 'full';
    assert.deepEqual([frame(0.2), frame(0.2)], [['whole'], ['whole']]);
    pass.dispose();
    depth.dispose();
});

/**
 * JS mirror of the grade's rigidKeep(): 1 − how much the pixel at uv (view
 * distance dist, scene alpha) moves with the eye, from the pass's uniforms.
 */
function rigidKeepJs(u, uvx, uvy, dist, alpha) {
    let moves = Math.min(Math.max((alpha - 1) / 64, 0), 1);
    const union = u.uRigidUnion.value;
    if (u.uRigidCount.value > 0 && uvx >= union.x && uvy >= union.y && uvx <= union.z && uvy <= union.w) {
        const ray = u.uViewRay.value;
        const view = new THREE.Vector4((uvx * 2 - 1 + ray.z) * ray.x * dist, (uvy * 2 - 1 + ray.w) * ray.y * dist, -dist, 1);
        for (let i = 0; i < u.uRigidCount.value; i++) {
            const r = u.uRigidRect.value.subarray(i * 4, i * 4 + 4);
            if (uvx >= r[0] && uvy >= r[1] && uvx <= r[2] && uvy <= r[3]) {
                const b = view.clone().applyMatrix4(new THREE.Matrix4().fromArray(u.uRigidBox.value, i * 16));
                if (Math.max(Math.abs(b.x), Math.abs(b.y), Math.abs(b.z)) <= 1) {
                    moves = Math.max(moves, u.uRigidity.value[i]);
                }
            }
        }
    }
    return 1 - moves;
}

/** raceLife.rigidCars' shape with one box per entry: {world matrix of the box, rigidity, rect}. */
function rigidCarsOutput(boxes) {
    const out = { count: boxes.length, boxFromWorld: new Float32Array(8 * 16), rigidity: new Float32Array(8), rect: new Float32Array(8 * 4) };
    boxes.forEach(({ worldFromBox, rigidity, rect }, i) => {
        new THREE.Matrix4().copy(worldFromBox).invert().toArray(out.boxFromWorld, i * 16);
        out.rigidity[i] = rigidity;
        out.rect.set(rect, i * 4);
    });
    return out;
}

check('D2 rigid car boxes: view→box composed on the CPU from raceLife.rigidCars, union early-out, clamped rigidity, ≤ 8, off when not onboard; the rigidKeep mirror: inside a box sharp by its rigidity, outside 1, sparks by alpha', () => {
    // Without the car-ahead stages (visualsV2 off) the feed is ignored.
    const plain = createGradePass();
    bindGradeInputs(plain, { depthTexture: new THREE.DepthTexture(8, 8) });
    const plainCamera = new THREE.PerspectiveCamera(60, 16 / 9, 0.045, 2500);
    plainCamera.updateMatrixWorld();
    updateGradeView(plain, { ...fullView(plainCamera), rigidCars: { count: 1, boxFromWorld: new Float32Array(128), rigidity: new Float32Array(8), rect: new Float32Array(32) } });
    assert.equal(plain.uniforms.uRigidCount.value, 0, 'no PADOK_CAR_AHEAD: no boxes');
    plain.dispose();
    const pass = createGradePass({ carAhead: true });
    const u = pass.uniforms;
    bindGradeInputs(pass, { depthTexture: new THREE.DepthTexture(8, 8) });
    const camera = new THREE.PerspectiveCamera(60, 16 / 9, 0.045, 2500);
    camera.position.set(1200, 3, -800);
    camera.rotation.set(-0.05, 0.6, 0.01);
    camera.updateMatrixWorld();
    // A car body box 20 m ahead, 1.9 × 1.0 × 5 m (half extents), as raceLife builds it.
    const ahead = new THREE.Vector3(0, -0.4, -20).applyMatrix4(camera.matrixWorld);
    const worldFromBox = new THREE.Matrix4().compose(ahead, camera.quaternion, new THREE.Vector3(0.95, 0.5, 2.5));
    const view = fullView(camera);
    view.rigidCars = rigidCarsOutput([{ worldFromBox, rigidity: 0.8, rect: [0.3, 0.3, 0.7, 0.7] }]);
    updateGradeView(pass, view);
    assert.equal(u.uRigidCount.value, 1);
    assert.deepEqual(u.uRigidUnion.value.toArray().map((x) => Math.fround(x)), [0.3, 0.3, 0.7, 0.7].map(Math.fround));
    const e = camera.projectionMatrix.elements;
    assert.deepEqual(u.uViewRay.value.toArray(), [1 / e[0], 1 / e[5], e[8], e[9]]);
    // The box's centre on screen at its depth: rigid; the same pixel on the
    // wall behind it (60 m): world; sparks by alpha anywhere.
    const centre = ahead.clone().project(camera);
    const [cx, cy] = [(centre.x + 1) / 2, (centre.y + 1) / 2];
    const dist = 20;
    assert.ok(Math.abs(rigidKeepJs(u, cx, cy, dist, 1) - 0.2) < 1e-6, `inside: ${rigidKeepJs(u, cx, cy, dist, 1)}`);
    assert.equal(rigidKeepJs(u, cx, cy, 60, 1), 1, 'the wall behind streaks');
    assert.equal(rigidKeepJs(u, 0.1, 0.1, 20, 1), 1, 'outside the union: no test at all');
    assert.equal(rigidKeepJs(u, 0.1, 0.1, 20, 65), 0, 'a rigid spark (a = 1 + 64) stays sharp');
    assert.ok(Math.abs(rigidKeepJs(u, 0.1, 0.1, 20, 2) - (1 - 1 / 64)) < 1e-12, 'an additive layer (a = 2) streaks within 2 %');
    assert.equal(rigidKeepJs(u, 0.1, 0.1, 20, 0.7), 1, 'a ≤ 1: exactly 1');
    // Float32 upload keeps the box test within a millimetre at 1.2 km from the origin.
    const edge = new THREE.Vector3(0.95 * 0.999, 0, 0).applyMatrix4(new THREE.Matrix4().compose(new THREE.Vector3(0, -0.4, -20), new THREE.Quaternion(), new THREE.Vector3(1, 1, 1)));
    const edgeUv = edge.clone().applyMatrix4(camera.projectionMatrix);
    const ex = (edgeUv.x + 1) / 2;
    const ey = (edgeUv.y + 1) / 2;
    assert.ok(rigidKeepJs(u, ex, ey, -edge.z, 1) < 0.5, 'inside, just short of the box side');
    // Clamps: rigidity into 0..1, at most RIGID_MAX boxes.
    const many = rigidCarsOutput(Array.from({ length: 8 }, (_, i) => ({ worldFromBox, rigidity: i === 0 ? 1.7 : -0.3, rect: [0, 0, 1, 1] })));
    many.count = 11;
    view.rigidCars = many;
    updateGradeView(pass, view);
    assert.equal(u.uRigidCount.value, RIGID_MAX);
    assert.equal(u.uRigidity.value[0], 1);
    assert.equal(u.uRigidity.value[1], 0);
    // Off: no feed, zero count, not onboard.
    for (const change of [() => (view.rigidCars = null), () => (view.rigidCars = { ...many, count: 0 }), () => { view.rigidCars = many; view.onboard = false; }]) {
        change();
        updateGradeView(pass, view);
        assert.equal(u.uRigidCount.value, 0);
        assert.deepEqual(u.uRigidUnion.value.toArray(), [0, 0, -1, -1]);
        view.onboard = true;
    }
    pass.dispose();
});

check('Haze slots (car-ahead §2): mapped per slot with the haze gate, F8 stands down while any is live, the union box; empty slots leave F8 alone', () => {
    const pass = createGradePass({ carAhead: true });
    const u = pass.uniforms;
    bindGradeInputs(pass, { depthTexture: new THREE.DepthTexture(8, 8) });
    const camera = new THREE.PerspectiveCamera(64, 16 / 9, 0.045, 2500);
    camera.updateMatrixWorld();
    const view = fullView(camera);
    const haze = hazeAheadOutput();
    Object.assign(haze, { active: true, amp: 0.6, depth: 12 });
    haze.uv.set([0.5, 0.5]);
    haze.radii.set([0.05, 0.04]);
    view.hazeAhead = haze;
    const slots = new Float32Array(48);
    view.hazeSlots = slots;
    view.hazeBox = new THREE.Vector4(0.4, 0.45, 0.6, 0.6);
    updateGradeView(pass, view);
    assert.ok(u.uHazeCarAmp.value > 0, 'all slots empty: F8 as before');
    assert.deepEqual(u.uHazeBox.value.toArray(), [0, 0, -1, -1]);
    // Slot 1 live: p0 (0.48, 0.5) → p1 (0.5, 0.58), r 0.01 → 0.03, amp 0.004 UV, 11 → 13 m.
    slots.set([0.48, 0.5, 0.5, 0.58, 0.01, 0.03, 0.004, 11, 24, 6, 8, 13], 12);
    updateGradeView(pass, view);
    assert.equal(u.uHazeCarAmp.value, 0, 'F8 stands down');
    assert.deepEqual([...u.uHazeSeg.value.subarray(4, 8)], [0.48, 0.5, 0.5, 0.58].map(Math.fround));
    assert.deepEqual([...u.uHazeShape.value.subarray(4, 8)], [0.01, 0.03, 0.004, 11].map(Math.fround));
    assert.deepEqual([...u.uHazeNoise.value.subarray(4, 8)], [24, 6, 8, 13]);
    assert.ok(u.uHazeShape.value.subarray(0, 4).every((x) => x === 0), 'slot 0 empty');
    assert.deepEqual(u.uHazeBox.value.toArray(), [0.4, 0.45, 0.6, 0.6]);
    // raceLife.hazeBox is a Float32Array(4) (u0, v0, u1, v1): the same union.
    view.hazeBox = new Float32Array([0.41, 0.46, 0.61, 0.62]);
    updateGradeView(pass, view);
    assert.deepEqual(u.uHazeBox.value.toArray(), [0.41, 0.46, 0.61, 0.62].map(Math.fround), 'raceLife\'s array box');
    view.hazeBox = new THREE.Vector4(0.4, 0.45, 0.6, 0.6);
    view.haze = 0.5;
    updateGradeView(pass, view);
    assert.ok(Math.abs(u.uHazeShape.value[6] - 0.002) < 1e-9, 'the haze gate scales the amplitude');
    view.haze = 0;
    updateGradeView(pass, view);
    assert.equal(u.uHazeShape.value[6], 0);
    assert.deepEqual(u.uHazeBox.value.toArray(), [0, 0, -1, -1], 'governor stage ≥ 2: every slot off');
    view.haze = 1;
    view.onboard = false;
    updateGradeView(pass, view);
    assert.equal(u.uHazeShape.value[6], 0);
    pass.dispose();
});

check('Spray veil (car-ahead §6.3): τ table and glows copied, the lit spray colour (or the sky light), the horizon row of the levelled heading, the plume top over the eye; off without a table, without PADOK_CAR_AHEAD and on a fallback frame (sprayLive)', () => {
    const plain = createGradePass();
    bindGradeInputs(plain, { depthTexture: new THREE.DepthTexture(8, 8) });
    const plainCamera = new THREE.PerspectiveCamera(55, 16 / 9, 0.045, 2500);
    plainCamera.updateMatrixWorld();
    updateGradeView(plain, { ...fullView(plainCamera), sprayTau: new Float32Array(16).fill(0.2) });
    assert.equal(plain.sprayLive, false, 'no PADOK_CAR_AHEAD: the fog path keeps the veil');
    plain.dispose();
    const pass = createGradePass({ carAhead: true });
    const u = pass.uniforms;
    const depth = new THREE.DepthTexture(8, 8);
    bindGradeInputs(pass, { depthTexture: depth });
    const camera = new THREE.PerspectiveCamera(55, 16 / 9, 0.045, 2500);
    camera.rotation.set(-0.08, 0.3, 0);
    camera.updateMatrixWorld();
    const view = fullView(camera);
    updateGradeView(pass, view);
    assert.equal(u.uSpray.value.z, 0);
    assert.equal(pass.sprayLive, false);
    const tau = new Float32Array(SPRAY_TAU_SAMPLES).map((_, i) => 0.05 * i);
    view.sprayTau = tau;
    view.sprayGlow = new Float32Array([0.52, 0.48, 0.3, 0.02, 0, 0, 0, 0]);
    view.sprayTop = 3;
    view.sprayColor = new THREE.Color(0.4, 0.42, 0.45);
    updateGradeView(pass, view);
    assert.equal(u.uSpray.value.z, 1);
    assert.equal(pass.sprayLive, true);
    assert.deepEqual([...u.uSprayTau.value], [...tau]);
    assert.deepEqual([...u.uSprayGlow.value], [...view.sprayGlow]);
    assert.deepEqual(u.uSprayColor.value.toArray(), [0.4, 0.42, 0.45]);
    assert.ok(Math.abs(u.uSpray.value.y - (3 - 0.95)) < 1e-12, 'the plume top above the eye');
    // The horizon row: a far level point along the heading, as three projects it.
    const heading = new THREE.Vector3(0, 0, -1).applyQuaternion(camera.quaternion).setY(0).normalize();
    const far = camera.position.clone().addScaledVector(heading, 1e5).project(camera);
    assert.ok(Math.abs(u.uSpray.value.x - (far.y + 1) / 2) < 1e-6, `${u.uSpray.value.x} vs ${(far.y + 1) / 2}`);
    assert.ok(u.uSpray.value.x > 0.5, 'looking down 4.6°: the horizon sits above the centre');
    // Without a colour: the visor veil's sky light (VISOR_VEIL_SHARE 0.25) × 4.
    view.sprayColor = null;
    view.veilColor.setRGB(0.1, 0.11, 0.12);
    updateGradeView(pass, view);
    assert.deepEqual(u.uSprayColor.value.toArray().map((x) => Number(x.toFixed(9))), [0.4, 0.44, 0.48]);
    // An all-zero table (dry) is off; not onboard is off.
    view.sprayTau = new Float32Array(SPRAY_TAU_SAMPLES);
    updateGradeView(pass, view);
    assert.equal(u.uSpray.value.z, 0);
    view.sprayTau = tau;
    view.onboard = false;
    updateGradeView(pass, view);
    assert.equal(pass.sprayLive, false, 'chase: the fog path (atmosphere.setVeil) carries the veil');
    view.onboard = true;
    // A depth-feedback frame draws the chase program: the fog path then.
    const scene = new THREE.WebGLRenderTarget(8, 8, { samples: 4, depthTexture: depth });
    const ping = new THREE.WebGLRenderTarget(8, 8);
    const stub = recordingRenderer(pass, new Map(), { renderToTexture: true });
    updateGradeView(pass, view);
    pass.render(stub, scene, ping);
    updateGradeView(pass, view);
    assert.equal(pass.onboardFallback, true);
    assert.equal(pass.sprayLive, false);
    assert.equal(u.uSpray.value.z, 0);
    pass.dispose();
    depth.dispose();
});

check('Broadcast shutter: τ/dt clamped to 4, frame-rate independent, restarts on the first frame, a cut, a projection change, dt < 1 ms, a variant change', () => {
    const pass = createGradePass();
    const u = pass.uniforms;
    bindGradeInputs(pass, { depthTexture: new THREE.DepthTexture(8, 8) });
    const camera = new THREE.PerspectiveCamera(66, 16 / 9, 0.045, 2500);
    camera.position.set(100, 2, -300);
    camera.updateMatrixWorld();
    const cockpit = new THREE.Object3D();
    cockpit.position.copy(camera.position);
    cockpit.updateMatrixWorld();
    const view = fullView(camera);
    view.variant = 'broadcast';
    view.cockpitMatrix = cockpit.matrixWorld;
    const tau = 1 / 400;
    view.shutter = tau;

    updateGradeView(pass, view);
    assert.equal(u.uShutter.value, 0, 'the first frame has no history');
    assert.equal(pass.postShutter, 0);
    for (const hz of [30, 60, 144]) {
        view.dt = 1 / hz;
        updateGradeView(pass, view);
        assert.ok(Math.abs(u.uShutter.value * view.dt - tau) < 1e-12, `${hz} Hz: uShutter·dt = τ`);
        assert.equal(pass.postShutter, tau);
    }
    view.shutter = 1 / 100;
    view.dt = 1 / 500;
    updateGradeView(pass, view);
    assert.equal(u.uShutter.value, SHUTTER.maxRatio, 'clamped to 4');

    const restarts = {
        cut: () => {
            view.cut++;
        },
        fov: () => {
            camera.fov += 5;
            camera.updateProjectionMatrix();
        },
        'Hor+ (aspect)': () => {
            camera.aspect = 21 / 9;
            camera.updateProjectionMatrix();
        },
        near: () => {
            camera.near = 0.1;
            camera.updateProjectionMatrix();
        },
        'dt < 1 ms': () => {
            view.dt = 5e-4;
        },
    };
    for (const [name, change] of Object.entries(restarts)) {
        view.dt = 1 / 60;
        updateGradeView(pass, view);
        assert.ok(u.uShutter.value > 0, `${name}: live before`);
        change();
        updateGradeView(pass, view);
        assert.equal(u.uShutter.value, 0, `${name} restarts the shutter`);
        assert.equal(pass.postShutter, 0);
        assert.ok(u.uReprojectWorld.value.equals(new THREE.Matrix4()), `${name}: identity reprojection`);
        view.dt = 1 / 60;
        updateGradeView(pass, view);
        assert.ok(u.uShutter.value > 0, `${name}: live again the frame after`);
    }
    // A frame in another variant (or chase, or without a shutter) drops the history.
    for (const interrupt of [() => (view.variant = 'onboard'), () => (view.onboard = false), () => (view.shutter = 0), () => (view.cockpitMatrix = null)]) {
        interrupt();
        updateGradeView(pass, view);
        assert.equal(u.uShutter.value, 0);
        Object.assign(view, { variant: 'broadcast', onboard: true, shutter: 1 / 100, cockpitMatrix: cockpit.matrixWorld });
        updateGradeView(pass, view);
        assert.equal(u.uShutter.value, 0, 'the first frame back has no history');
        updateGradeView(pass, view);
        assert.ok(u.uShutter.value > 0);
    }

    // The reprojections: a static world point lands where the previous
    // camera saw it; a point fixed to the chassis lands where it was in the
    // chassis frame.
    const project = (point, cam) => point.clone().project(cam);
    const world = new THREE.Vector3(104, 3.5, -330);
    const inCockpit = new THREE.Vector3(0.1, -0.2, -0.6);
    camera.fov = 66;
    camera.aspect = 16 / 9;
    camera.near = 0.045;
    camera.updateProjectionMatrix();
    view.dt = 1 / 60;
    updateGradeView(pass, view);
    const previousWorld = project(world, camera);
    const previousRigid = project(inCockpit.clone().applyMatrix4(cockpit.matrixWorld), camera);
    // The car moves 1.5 m and yaws; the head (camera) yaws a little more than the chassis.
    cockpit.position.z -= 1.5;
    cockpit.rotation.y = 0.02;
    cockpit.updateMatrixWorld();
    camera.position.z -= 1.5;
    camera.rotation.y = 0.025;
    camera.updateMatrixWorld();
    updateGradeView(pass, view);
    const reproject = (ndc, matrix) => new THREE.Vector4(ndc.x, ndc.y, ndc.z, 1).applyMatrix4(matrix);
    const w = reproject(project(world, camera), u.uReprojectWorld.value);
    assert.ok(Math.abs(w.x / w.w - previousWorld.x) < 1e-9 && Math.abs(w.y / w.w - previousWorld.y) < 1e-9, 'world reprojection');
    const r = reproject(project(inCockpit.clone().applyMatrix4(cockpit.matrixWorld), camera), u.uReprojectRigid.value);
    assert.ok(Math.abs(r.x / r.w - previousRigid.x) < 1e-9 && Math.abs(r.y / r.w - previousRigid.y) < 1e-9, 'rigid reprojection');
    pass.dispose();
});

check('Lens (T6 re-aimed, D3): the visibility pass steps once per game frame with dt > 0, restarts at its targets after a pause, a cut or a fallback frame; gains from lensExposure or the living compat fields', () => {
    const pass = createGradePass();
    const u = pass.uniforms;
    const depth = new THREE.DepthTexture(8, 8);
    // No bloom bound: the lens (unlike living's bloom meter) does not need it.
    bindGradeInputs(pass, { depthTexture: depth, bloomPass: null });
    const camera = new THREE.PerspectiveCamera(64, 16 / 9, 0.045, 2500);
    camera.updateMatrixWorld();
    const view = fullView(camera);
    view.variant = 'broadcast';
    view.flare.strength = 1;
    view.flare.veil = 1;
    view.sunVisible = true;
    view.sunUv.set(0.3, 0.7);
    view.sunColor.setRGB(1, 0.95, 0.85);
    const vis = pass.lensVis.material.uniforms;
    const ping = new THREE.WebGLRenderTarget(8, 8);
    const scene = new THREE.WebGLRenderTarget(8, 8, { samples: 4, depthTexture: depth });
    const names = new Map([[ping, 'ping'], [scene, 'scene']]);
    const frame = (renders = 1, fallback = false) => {
        updateGradeView(pass, view);
        const renderer = recordingRenderer(pass, names, { renderToTexture: fallback });
        for (let i = 0; i < renders; i++) {
            pass.render(renderer, fallback ? scene : ping, fallback ? ping : scene);
        }
        return renderer.draws.filter((draw) => draw[0] === 'vis').length;
    };
    // Compat (the pre-INT Game view): in frame, the onboard v0 under the display cap.
    frame();
    const luma = 0.2126 + 0.7152 * 0.95 + 0.0722 * 0.85;
    const v0 = Math.min(LENS_PROFILES.onboard.v0, 0.2 / luma);
    assert.ok(Math.abs(u.uLensGain.value.x - v0) < 1e-6);
    assert.deepEqual(u.uLensGain.value.toArray().slice(1), [1, 4, 0]);
    assert.deepEqual(u.uLensSun.value.toArray(), [0.3, 0.7, 0, 0]);
    assert.ok(Math.abs(vis.uTap.value.x - 0.3) < 1e-12 && Math.abs(vis.uTap.value.y - 0.7) < 1e-12);
    // The taps' disc: 0.46° at this projection, in frame heights.
    assert.ok(Math.abs(vis.uTap.value.z - 0.5 * Math.tan(0.46 * Math.PI / 180) * camera.projectionMatrix.elements[5]) < 1e-9);
    assert.equal(vis.uStep.value.z, 1, 'in frame');
    assert.equal(vis.uDepthRange.value.z, 1499, 'the sprite\'s own depth test: 1 m short of it');
    const first = u.tSunVis.value;
    assert.equal(frame(), 1);
    assert.equal(vis.uStep.value.y, 1, 'kept after its first step');
    assert.notEqual(u.tSunVis.value, first, 'ping-pong');
    assert.equal(frame(3), 1, 'photo and warm-up style extra renders do not step it');
    view.dt = 0;
    assert.equal(frame(), 0, 'dt 0 advances nothing');
    view.dt = 1 / 60;
    view.cut = 7;
    frame();
    assert.equal(vis.uStep.value.y, 0, 'a cut restarts it at its targets');
    frame();
    assert.equal(vis.uStep.value.y, 1);
    // A fallback frame (the chase program, without the chase lens) does not step it.
    assert.equal(frame(1, true), 0);
    assert.equal(pass.onboardFallback, true);
    frame();
    assert.equal(vis.uStep.value.y, 0, 'back in use: restart at the targets');
    // Night (the style's row 0), pilot: no lens, no step.
    for (const change of [() => { view.flare.strength = 0; view.flare.veil = 0; }, () => (view.variant = 'onboard'), () => (view.sunVisible = false)]) {
        change();
        assert.equal(frame(), 0);
        assert.deepEqual(u.uLensGain.value.toArray().slice(0, 2), [0, 0]);
        Object.assign(view.flare, { strength: 1, veil: 1 });
        view.variant = 'broadcast';
        view.sunVisible = true;
        frame();
        assert.equal(vis.uStep.value.y, 0, 'back in use: restart at the targets');
    }
    // lensExposure drives it once INT feeds view.lens: a golden-hour sun just
    // above the broadcast frame is a veil with no ghosts; the taps sit on the
    // nearest frame edge; the lens shade texel and the far-plane sun ride along.
    const lens = createLensExposure();
    const fovV = camera.fov;
    const e = 5 * Math.PI / 180 + Math.atan(Math.tan(0.5 * fovV * Math.PI / 180));
    lensExposure(lens, { profile: 'onboard', sunDirView: { x: 0.1, y: Math.sin(e), z: -Math.cos(e) }, frame: { fovV, aspect: camera.aspect }, sunColor: view.sunColor, haloVis: 0.3 });
    assert.equal(lens.active, true);
    assert.equal(lens.inFrame, false);
    assert.equal(lens.offFrameVis, 0.3);
    view.lens = lens;
    const shade = new THREE.Texture();
    view.lensShade = shade;
    view.lensFarSun = true;
    assert.equal(frame(), 1);
    assert.ok(Math.abs(u.uLensGain.value.x - lens.veil) < 1e-7);
    assert.equal(u.uLensGain.value.y, 0, 'no ghosts off frame');
    assert.ok(Math.abs(u.uLensSun.value.z - lens.edgeBlend) < 1e-7 && lens.edgeBlend === 1);
    assert.equal(vis.uTap.value.y, 1, 'the taps on the top edge');
    assert.equal(vis.uStep.value.z, 0);
    assert.equal(vis.tLensShade.value, shade, 'the world\'s shade at the lens is the visibility pass\'s, filtered');
    assert.equal(vis.uOffFrameVis.value, 0.3, 'so is the halo: the off-frame occluders are its target, not a raw gain');
    // The far-depth sprite's window depth 1 − FAR_SPRITE_DEPTH_GAP as a view distance, 0.5 % short.
    const spriteDistance = (camera.near * camera.far) / (camera.near + FAR_SPRITE_DEPTH_GAP * (camera.far - camera.near));
    assert.ok(Math.abs(vis.uDepthRange.value.z - 0.995 * spriteDistance) < 1e-6, 'far-depth sun: the sprite depth test');
    assert.ok(spriteDistance > 1800 && spriteDistance < camera.far);
    view.lensTaps = 1;
    frame();
    assert.equal(u.uLensGain.value.z, 3, 'three ghosts on the lite tier (Medium)');
    view.lensShade = null;
    frame();
    assert.equal(vis.tLensShade.value, pass.lensShadeWhite);
    pass.dispose();

    // The chase and TV lens (visualsV2): only a pass built with lensVeil steps
    // on the chase program; the TV profile hands its ghosts to the ghost pass.
    for (const lensVeil of [false, true]) {
        const chase = createGradePass({ lensVeil, onboard: false });
        bindGradeInputs(chase, { depthTexture: depth, bloomPass: null });
        const tv = createLensExposure();
        lensExposure(tv, { profile: 'tv', sunDirView: { x: 0.2, y: 0.15, z: -1 }, frame: { fovV: 30, aspect: 16 / 9 }, sunColor: view.sunColor });
        const chaseView = { camera, onboard: false, dt: 1 / 60, cut: 0, lens: tv, sunColor: view.sunColor };
        for (const [k, target] of (chase.lensVis?.targets ?? []).entries()) {
            names.set(target, `vis${k}`);
        }
        updateGradeView(chase, chaseView);
        const r = recordingRenderer(chase, names);
        chase.render(r, ping, scene);
        // Steps write one of the pass's own texels (the warm-up draws a throwaway one).
        const own = chase.lensVis?.targets ?? [];
        assert.equal(r.draws.filter((d) => d[0] === 'vis' && own.some((t) => names.get(t) === d[1])).length, lensVeil ? 1 : 0, `lensVeil ${lensVeil}`);
        assert.equal(chase.lensGhosts > 0, lensVeil, 'TV ghosts go to the ghost pass');
        assert.equal(chase.uniforms.uLensGain.value.y, 0, 'no in-grade ghosts on the chase program');
        if (lensVeil) {
            assert.ok(chase.uniforms.uLensGain.value.x > 0);
            // The ghost pass: registered with the grade's programs, draws only
            // with ghosts to show, never into a multisampled read buffer.
            const ghosts = createLensGhostPass(chase);
            assert.equal(ghosts.needsSwap, false);
            assert.ok(chase.extraPrograms.includes(ghosts.material));
            assert.equal(compileGradePrograms(chase, { compile() {}, getRenderTarget: () => null, setRenderTarget() {} }).has(ghosts.material), true);
            const drawn = [];
            const stub = { autoClear: true, setRenderTarget: (t) => drawn.push(t), render: () => drawn.push('draw') };
            ghosts.render(stub, ping, ping);
            assert.deepEqual(drawn, [ping, 'draw'], 'adds into the frame the grade just wrote');
            assert.equal(stub.autoClear, true);
            drawn.length = 0;
            ghosts.render(stub, ping, scene);
            assert.deepEqual(drawn, [], 'never into the MSAA scene target');
            const chaseLens = createLensExposure();
            lensExposure(chaseLens, { profile: 'chase', sunDirView: { x: 0.2, y: 0.15, z: -1 }, frame: { fovV: 60, aspect: 16 / 9 } });
            chaseView.lens = chaseLens;
            updateGradeView(chase, chaseView);
            assert.equal(chase.lensGhosts, 0, 'the chase camera: veil only');
            ghosts.render(stub, ping, ping);
            assert.deepEqual(drawn, []);
            const material = ghosts.material;
            ghosts.dispose();
            assert.ok(!chase.extraPrograms.includes(material));
        }
        chase.dispose();
    }
    depth.dispose();
});

check('sunOnScreen projects a direction', () => {
    const camera = new THREE.PerspectiveCamera(70, 16 / 9, 0.1, 1000);
    camera.position.set(10, 2, 5);
    camera.rotation.set(0.1, 0.4, 0);
    camera.updateMatrixWorld();
    const uv = new THREE.Vector2();
    const ahead = new THREE.Vector3(0.1, 0.12, -1).applyQuaternion(camera.quaternion).normalize();
    assert.equal(sunOnScreen(uv, camera, ahead), true);
    const far = camera.position.clone().addScaledVector(ahead, 1e5).project(camera);
    assert.ok(Math.abs(uv.x - (far.x + 1) / 2) < 1e-6 && Math.abs(uv.y - (far.y + 1) / 2) < 1e-6);
    assert.equal(sunOnScreen(uv, camera, ahead.clone().negate()), false, 'behind the camera');
    const aside = new THREE.Vector3(1, 0, -0.2).applyQuaternion(camera.quaternion).normalize();
    assert.equal(sunOnScreen(uv, camera, aside), false, 'in front, off screen');
});

check('Pilot view through onboardPostView reproduces the pre-living Game view exactly (P4)', () => {
    const pass = createGradePass();
    const u = pass.uniforms;
    bindGradeInputs(pass, { depthTexture: new THREE.DepthTexture(8, 8), bloomPass: { renderTargetsHorizontal: [{ texture: new THREE.Texture() }] } });
    const camera = new THREE.PerspectiveCamera(64, 16 / 9, 0.045, 2500);
    camera.updateMatrixWorld();
    const post = createOnboardPostView();
    for (const [highShadows, autoStage] of [[true, 0], [true, 1], [false, 0]]) {
        onboardPostView('pilot', { highShadows, autoStage, reducedMotion: false, motionBlur: true, night: false, tunnel: false, wet: false, preset: 'day' }, post);
        const view = fullView(camera);
        Object.assign(view, { variant: post.variant, defocusPx: post.defocusPx, dirt: post.dirt, shutter: post.shutter, brow: post.brow, haze: post.haze, lensTaps: post.lensTaps, pitch: CHASE_TUNING.onboardPitch });
        jelloUniform(view.jello, { jolt: 1, distance: 3, speed: 70 }, post.jello);
        view.flare.strength = post.flare;
        view.flare.veil = post.flare;
        updateGradeView(pass, view);
        const living = Object.fromEntries(Object.entries(u).map(([name, { value }]) => [name, value?.toArray ? value.toArray() : value]));
        // Game's pre-living view: today's defocus rule, GRADE_ONBOARD dirt.
        updateGradeView(pass, {
            camera,
            onboard: true,
            velocity: null,
            defocusPx: highShadows && autoStage === 0 ? GRADE_ONBOARD.defocusPx : 0,
            dirt: post.dirt,
            pitch: CHASE_TUNING.onboardPitch,
        });
        const legacy = Object.fromEntries(Object.entries(u).map(([name, { value }]) => [name, value?.toArray ? value.toArray() : value]));
        // uLensTaps is read by the wet programs only (the lite tier's one lens tap).
        delete living.uLensTaps;
        delete legacy.uLensTaps;
        assert.deepEqual(living, legacy, `highShadows ${highShadows}, stage ${autoStage}`);
        assert.equal(pass.variant, 'onboard');
    }
    pass.dispose();
});

check('The per-frame path allocates nothing (allocation probe, TurboFan): style decisions, jello, sun, broadcast and pilot views, rain rasterised every frame, 30/60/144 Hz', () => {
    const file = fileURLToPath(import.meta.url);
    const clean = probeAllocations(file, 'clean');
    const leak = probeAllocations(file, 'leak');
    console.log(`   allocation probe: ${clean.toFixed(2)} B/frame clean, ${leak.toFixed(1)} B/frame leak control`);
    assert.ok(leak >= 16, `the control must be seen (${leak} B/frame)`);
    // The probe's floor is ~0.6 B/frame even for an empty frame.
    assert.ok(clean < 2, `${clean} B per frame`);
});

check('GTAO skips everything within AO_NEAR_FADE[0] of the eye and beyond AO_FAR_FADE[1]; the composite fades AO in, out again and honours coverage', () => {
    const fragment = nearSkippingGtaoFragment();
    assert.ok(fragment.includes(`if (depth >= 1.0 || -getViewZ(depth) < ${AO_NEAR_FADE[0].toFixed(4)} || -getViewZ(depth) > ${AO_FAR_FADE[1].toFixed(1)}) {`));
    // getViewZ must exist before main() for the skip to compile.
    assert.ok(fragment.indexOf('float getViewZ(') < fragment.indexOf('void main()'));
    resolveIncludes(fragment);

    const camera = new THREE.PerspectiveCamera(66.7, 16 / 9, 0.045, 2500);
    const depth = new THREE.DepthTexture(64, 36);
    const pass = createUltraGtaoPass({ camera, depthTexture: depth });
    assert.equal(pass.gtaoMaterial.fragmentShader, fragment);
    const composite = pass.compositeMaterial;
    assert.equal(composite.uniforms.tDepth.value, depth);
    assert.deepEqual(composite.uniforms.uNearFade.value.toArray(), [...AO_NEAR_FADE]);
    assert.ok(AO_NEAR_FADE[0] < AO_NEAR_FADE[1]);
    // Out before the nearest ring of the horizon (backdrop.js RADII.front, 1,250 m): there a step of the depth buffer draws lines.
    assert.deepEqual(composite.uniforms.uFarFade.value.toArray(), [...AO_FAR_FADE]);
    assert.ok(AO_NEAR_FADE[1] < AO_FAR_FADE[0] && AO_FAR_FADE[0] < AO_FAR_FADE[1] && AO_FAR_FADE[1] < 1250);
    const compositeSource = resolveIncludes(composite.fragmentShader);
    assert.match(compositeSource, /float perspectiveDepthToViewZ\(/);
    assert.deepEqual(
        [...declaredUniforms(composite.fragmentShader)].sort(),
        Object.keys(composite.uniforms).sort()
    );

    // render() feeds the composite this frame's near/far (onboard 0.045 m).
    const draws = [];
    const renderer = {
        autoClear: true,
        getClearColor: (target) => target.set(0x000000),
        getClearAlpha: () => 1,
        setClearColor() {},
        setRenderTarget() {},
        clear() {},
        render: (mesh) => draws.push(mesh.material),
    };
    pass.setSize(640, 360);
    camera.near = 0.045;
    camera.far = 1800;
    pass.render(renderer, new THREE.WebGLRenderTarget(4, 4), new THREE.WebGLRenderTarget(4, 4));
    assert.equal(draws.length, 3);
    assert.equal(composite.uniforms.cameraNear.value, 0.045);
    assert.equal(composite.uniforms.cameraFar.value, 1800);

    const counts = disposeCounter([pass.gtaoMaterial, pass.denoiseMaterial, composite, pass.aoTarget, pass.denoiseTarget]);
    pass.dispose();
    pass.dispose();
    assert.ok([...counts.values()].every((count) => count === 1));
    assert.equal(depth.version, 0, 'the depth texture belongs to the composer');
});

check('The near-skip patch fails loudly if three changes the GTAO early-out', () => {
    const original = GTAOShader.fragmentShader;
    try {
        GTAOShader.fragmentShader = original.replace('if (depth >= 1.0) {', 'if (depth > 0.9999) {');
        assert.throws(() => nearSkippingGtaoFragment(), /GTAOShader early-out changed/);
    } finally {
        GTAOShader.fragmentShader = original;
    }
});

// ---------------------------------------------------------------- GPU part

/** @returns {string|null} */
function findChromium() {
    const candidates = [
        process.env.PADOK_CHROME,
        'C:/Program Files/Google/Chrome/Application/chrome.exe',
        'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe',
        'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
        'C:/Program Files/Microsoft/Edge/Application/msedge.exe',
        '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
        '/usr/bin/google-chrome',
        '/usr/bin/chromium',
        '/usr/bin/chromium-browser',
    ];

    return candidates.find((path) => path && existsSync(path)) ?? null;
}

const LEGACY_MODULE = `
import * as THREE from 'three';
export const LEGACY_GRADE_SHADER = {
    name: 'PadokGradeLegacy',
    uniforms: {
        tDiffuse: { value: null },
        tNoise: { value: null },
        uSat: { value: 1.08 },
        uWarm: { value: new THREE.Vector3(1.02, 1.0, 0.985) },
        uLift: { value: new THREE.Vector3(0.0, 0.0015, 0.004) },
        uSplitHigh: { value: new THREE.Vector3(0, 0, 0) },
        uContrast: { value: 1.0 },
        uVignette: { value: 0.16 },
        uGrain: { value: 1.0 },
        uAberration: { value: 0.004 },
        uSpeed: { value: 0 },
        uCenter: { value: new THREE.Vector2(0.5, 0.42) },
        uHaze: { value: new THREE.Vector4(0, 0, 0, 0) },
        uTime: { value: 0 },
        uFrame: { value: 0 },
        uAspect: { value: 16 / 9 },
    },
    vertexShader: ${JSON.stringify(LEGACY_GRADE_VERTEX)},
    fragmentShader: ${JSON.stringify(LEGACY_GRADE_FRAGMENT)},
};
export const ONBOARD_LEGACY_FRAGMENT = ${JSON.stringify(ONBOARD_LEGACY_FRAGMENT)};
`;

/**
 * Runs in the browser, as the body of the harness module (its source is sent
 * with Function.prototype.toString, after the module's imports). Synchronous
 * on purpose: --dump-dom serialises the page at the load event, which module
 * scripts delay until they finish.
 */
function gpuHarness() {
    const results = { checks: [], errors: [] };
    const report = document.getElementById('result');
    const originalError = console.error;
    console.error = (...parts) => {
        results.errors.push(parts.map(String).join(' ').slice(0, 2000));
        originalError(...parts);
    };
    const record = (name, ok, detail = '') => results.checks.push({ name, ok: Boolean(ok), detail: String(detail) });

    try {
        const W = 960;
        const H = 540;
        const NEAR = 0.045;
        const FAR = 3000;
        const canvas = document.createElement('canvas');
        const renderer = new THREE.WebGLRenderer({ canvas, antialias: false });
        renderer.setPixelRatio(1);
        renderer.setSize(W, H, false);
        const camera = new THREE.PerspectiveCamera(66.7, W / H, NEAR, FAR);
        camera.updateProjectionMatrix();
        camera.updateMatrixWorld();
        const focalY = camera.projectionMatrix.elements[5];

        // The composer's scene target, minus MSAA: HalfFloat colour + DepthTexture.
        const sceneTarget = new THREE.WebGLRenderTarget(W, H, {
            type: THREE.HalfFloatType,
            depthTexture: new THREE.DepthTexture(W, H),
        });
        const outTarget = new THREE.WebGLRenderTarget(W, H, { type: THREE.FloatType, depthBuffer: false });
        const readOut = (target = outTarget, w = W, h = H) => {
            const pixels = new Float32Array(w * h * 4);
            renderer.readRenderTargetPixels(target, 0, 0, w, h, pixels);
            return pixels;
        };

        // Synthetic onboard frame: exact colour, coverage alpha and depth per region.
        const sceneMaterial = new THREE.ShaderMaterial({
            uniforms: { uNear: { value: NEAR }, uFar: { value: FAR }, uFocalY: { value: focalY } },
            vertexShader: 'varying vec2 vUv; void main() { vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }',
            fragmentShader: `
                #include <packing>
                uniform float uNear;
                uniform float uFar;
                uniform float uFocalY;
                varying vec2 vUv;
                float depthAt(float dist) { return viewZToPerspectiveDepth(-dist, uNear, uFar); }
                float bars(float x, float n) { return step(0.5, fract(x * n)); }
                bool inBox(vec2 p, vec4 b) { return p.x >= b.x && p.x <= b.z && p.y >= b.y && p.y <= b.w; }
                void main() {
                    vec2 p = vUv;
                    vec3 col;
                    float alpha = 1.0;
                    float depth;
                    if (p.y > 0.5) {
                        col = vec3(0.45, 0.6, 0.9) + 0.25 * bars(p.x + 0.3 * p.y, 14.0);
                        depth = 1.0;
                    } else if (p.y > 0.25) {
                        float tanBelow = (1.0 - 2.0 * p.y) / uFocalY;
                        depth = depthAt(0.66 / tanBelow);
                        col = vec3(0.25 + 0.6 * bars(p.x, 24.0));
                    } else {
                        depth = depthAt(0.6);
                        col = vec3(0.03 + 0.05 * bars(p.x, 30.0));
                    }
                    // A wing mirror straddling the horizon, 1.1 m away: rigid, and
                    // not near field (the halo is < 0.5 m, the mirrors > 0.9 m).
                    if (inBox(p, vec4(0.28, 0.47, 0.36, 0.56))) { col = vec3(0.85, 0.1, 0.1); depth = depthAt(1.1); }
                    if (inBox(p, vec4(0.62, 0.26, 0.95, 0.46))) { col = vec3(0.7); }
                    if (inBox(p, vec4(0.70, 0.30, 0.78, 0.40))) { col = vec3(0.02); depth = depthAt(0.8); }
                    if (inBox(p, vec4(0.10, 0.30, 0.20, 0.45))) { col = vec3(0.9, 0.2, 0.2) * (0.5 + 0.5 * bars(p.x, 40.0)); alpha = 0.0; }
                    if (inBox(p, vec4(0.44, 0.45, 0.47, 1.0))) { col = vec3(0.02, 0.03, 0.05); depth = depthAt(0.25); }
                    // The column right of the pillar as MSAA resolves it: colour
                    // half pillar, depth from the one sample that hit the sky.
                    if (p.y >= 0.45 && abs(p.x - 451.5 / 960.0) < 0.5 / 960.0) { col = mix(vec3(0.02, 0.03, 0.05), col, 0.5); }
                    if (inBox(p, vec4(0.60, 0.60, 0.63, 0.90))) { col = vec3(0.8, 0.8, 0.75); depth = depthAt(0.25); alpha = 0.0; }
                    gl_FragColor = vec4(col, alpha);
                    gl_FragDepth = depth;
                }
            `,
            depthTest: true,
            depthFunc: THREE.AlwaysDepth,
            depthWrite: true,
        });
        const sceneQuad = new FullScreenQuad(sceneMaterial);
        renderer.setRenderTarget(sceneTarget);
        renderer.setClearColor(0x000000, 0);
        renderer.clear(true, true, true);
        sceneQuad.render(renderer);

        const legacy = new ShaderPass(LEGACY_GRADE_SHADER);
        legacy.uniforms.tNoise.value = getNoiseTexture(64);
        const grade = createGradePass({ aspect: W / H });
        bindGradeInputs(grade, { depthTexture: sceneTarget.depthTexture });

        const applyParams = (u, params) => {
            u.uAspect.value = W / H;
            u.uTime.value = 3.7;
            u.uFrame.value = 17;
            u.uSpeed.value = params.speed ?? 0;
            u.uCenter.value.set(...(params.center ?? [0.5, 0.42]));
            u.uHaze.value.set(...(params.haze ?? [0, 0, 0, 0]));
            if (u.uOnboard) {
                u.uOnboard.value = params.onboard ?? 0;
                u.uDefocusPx.value = params.defocusPx ?? 0;
                u.uDirt.value = params.dirt ?? 0;
            }
        };
        const run = (pass, params) => {
            applyParams(pass.uniforms, params);
            pass.render(renderer, outTarget, sceneTarget);
            return readOut();
        };
        // Compares two frames over a UV box (inclusive pixel ranges). Speed also
        // deepens the vignette (stage 4, both paths), so speed comparisons skip
        // pixels the vignette reaches: distance(uv, 0.5) > 0.55.
        const compareIn = (a, b, box, w, h, { vignetteFree = false } = {}) => {
            let differ = 0;
            let total = 0;
            let maxAbs = 0;
            let signed = 0;
            const [x0, y0, x1, y1] = box;
            for (let y = Math.floor(y0 * h); y <= Math.min(h - 1, Math.floor(y1 * h)); y++) {
                for (let x = Math.floor(x0 * w); x <= Math.min(w - 1, Math.floor(x1 * w)); x++) {
                    if (vignetteFree && Math.hypot((x + 0.5) / w - 0.5, (y + 0.5) / h - 0.5) > 0.549) continue;
                    const i = (y * w + x) * 4;
                    let pixelDiffers = false;
                    for (let c = 0; c < 3; c++) {
                        const d = b[i + c] - a[i + c];
                        maxAbs = Math.max(maxAbs, Math.abs(d));
                        signed += d;
                        if (d !== 0) pixelDiffers = true;
                    }
                    total++;
                    if (pixelDiffers) differ++;
                }
            }
            return { differ, total, maxAbs, meanSigned: signed / (3 * Math.max(total, 1)) };
        };
        const compare = (a, b, box, options) => compareIn(a, b, box, W, H, options);
        const FULL = [0, 0, 1, 1];
        const SPEED = { vignetteFree: true };

        // 1. Chase path bit-identical to the pre-onboard grade.
        const chaseCases = [
            { speed: 0 },
            { speed: 0.55 },
            { speed: 1, center: [0.3, 0.6] },
            { speed: 0.8, haze: [0.5, 0.3, 0.2, 0.18] },
        ];
        for (const params of chaseCases) {
            const a = run(legacy, params);
            const b = run(grade, { ...params, onboard: 0 });
            const r = compare(a, b, FULL);
            record('chase identical to legacy ' + JSON.stringify(params), r.differ === 0, JSON.stringify(r));
        }
        // Only chase frames so far, yet every onboard variant, the lens
        // visibility pass and the lens source are compiled: all linked on the first frame without
        // KHR_parallel_shader_compile; with it the chase program then and the
        // rest in the background.
        const gradePrograms = (renderer.info.programs ?? []).map((program) => program.name);
        const expectedPrograms = ['PadokGrade', 'PadokGradeOnboard', 'PadokGradeOnboardWet', 'PadokGradeBroadcast', 'PadokGradeBroadcastWet', 'PadokLensVisibility', 'PadokLensSource'];
        const parallelLink = renderer.extensions.has('KHR_parallel_shader_compile');
        const linkedFirst = [...grade.programsReady].map((material) => material.name);
        const background = grade.pendingPrograms.length + grade.settlingPrograms.length;
        record('every grade variant, the lens visibility pass and the lens source compile on the first frame; the chase program links then',
            expectedPrograms.every((name) => gradePrograms.includes(name))
                && linkedFirst.includes('PadokGrade')
                && (parallelLink || linkedFirst.length === expectedPrograms.length)
                && linkedFirst.length + background === expectedPrograms.length,
            JSON.stringify({ parallelLink, programs: gradePrograms, linkedFirst, background }));
        // The checks below compare finished programs, never a stand-in.
        grade.linkNow(renderer, sceneTarget);

        // 2. Onboard speed blur.
        updateGradeView(grade, { camera, onboard: true, velocity: new THREE.Vector3(0, 0, -60) });
        const center = grade.uniforms.uFlowCenter.value;
        record('flow centre on the heading', Math.abs(center.x - 0.5) < 1e-6 && Math.abs(center.y - 0.5) < 1e-6, center.toArray());
        const still = run(grade, { onboard: 1, speed: 0 });
        const fast = run(grade, { onboard: 1, speed: 1 });
        const rigid = compare(still, fast, [0, 0, 1, 0.24], SPEED);
        record('chassis (rigid by depth) stays sharp at full speed', rigid.differ === 0, JSON.stringify(rigid));
        const skyLeft = compare(still, fast, [0, 0.52, 0.4, 1], SPEED);
        const skyRight = compare(still, fast, [0.66, 0.52, 1, 1], SPEED);
        record('sky stays still (flow ~ 1/Z)', skyLeft.differ === 0 && skyRight.differ === 0 && skyLeft.total + skyRight.total > 50000, JSON.stringify([skyLeft, skyRight]));
        const overlay = compare(still, fast, [0.105, 0.305, 0.195, 0.445], SPEED);
        record('cockpit layer (coverage alpha 0) over the road stays sharp', overlay.differ === 0, JSON.stringify(overlay));
        const road = compare(still, fast, [0.22, 0.27, 0.6, 0.45], SPEED);
        record('road streaks', road.differ > 0.2 * road.total, JSON.stringify(road));
        const bleedBox = [0.782, 0.31, 0.798, 0.39];
        const bleed = compare(still, fast, bleedBox, SPEED);
        record('no chassis colour in the streaks next to a rigid block', bleed.maxAbs < 2e-5, JSON.stringify(bleed));
        const legacyStill = run(legacy, { speed: 0, center: [0.5, 0.5] });
        const legacyFast = run(legacy, { speed: 1, center: [0.5, 0.5] });
        const legacyBleed = compare(legacyStill, legacyFast, bleedBox, SPEED);
        record('(sensitivity) the legacy radial blur does bleed there', legacyBleed.meanSigned < -0.01, JSON.stringify(legacyBleed));
        const neutral = compare(run(legacy, { speed: 0 }), still, FULL);
        record('onboard at rest without defocus/dirt equals the chase grade', neutral.differ === 0, JSON.stringify(neutral));

        // 3. Near-field defocus (radius cap 6 px at 1080 lines = 3 px here).
        const soft = run(grade, { onboard: 1, speed: 0, defocusPx: 6 });
        const pillarRight = 0.47;
        const edge = compare(still, soft, [pillarRight + 1.5 / W, 0.6, pillarRight + 1.5 / W, 0.9]);
        record('pillar edge spills softly over the sky', edge.meanSigned < -0.02 && edge.differ === edge.total, JSON.stringify(edge));
        const clear = compare(still, soft, [pillarRight + 6.5 / W, 0.6, 0.58, 0.9]);
        record('sky beyond the blur radius stays sharp', clear.differ === 0, JSON.stringify(clear));
        const farSky = compare(still, soft, [0.15, 0.55, 0.4, 0.98]);
        record('sky away from near geometry untouched', farSky.differ === 0, JSON.stringify(farSky));
        const belowFloor = compare(still, soft, [0, 0, 1, 0.40]);
        record('nothing below the region floor (coaming, wheel, chassis) is defocused', belowFloor.differ === 0, JSON.stringify(belowFloor));
        const layer = compare(still, soft, [0.595, 0.6, 0.64, 0.9]);
        record('a near cockpit layer (coverage 0) neither blurs nor spills', layer.differ === 0, JSON.stringify(layer));
        // Across the pillar's right edge (dark → bright sky) the defocused
        // luminance must rise monotonically: an MSAA silhouette pixel whose depth
        // missed the pillar must not stay behind as a dark line.
        let dips = 0;
        let rows = 0;
        let worstDip = 0;
        let worstRow = '';
        for (let y = Math.floor(0.6 * H); y <= Math.floor(0.9 * H); y++) {
            const v = (y + 0.5) / H;
            // Skip rows where a sky bar edge falls inside the probed span.
            if (Math.floor((444 / W + 0.3 * v) * 28) !== Math.floor((460 / W + 0.3 * v) * 28)) continue;
            rows++;
            let previous = -Infinity;
            const profile = [];
            for (let x = 444; x <= 459; x++) {
                const i = (y * W + x) * 4;
                const luma = 0.2126 * soft[i] + 0.7152 * soft[i + 1] + 0.0722 * soft[i + 2];
                profile.push(luma.toFixed(3));
                if (luma < previous - 0.01) dips++;
                if (previous - luma > worstDip) {
                    worstDip = previous - luma;
                    worstRow = y + ': ' + profile.join(' ');
                }
                previous = Math.max(previous, luma);
            }
        }
        record('defocused pillar edge has no dark line at an MSAA silhouette', rows > 50 && dips === 0, JSON.stringify({ rows, dips, worstDip, worstRow }));

        // 3b. The distance gate. A longer lens (20° vertical) makes the eye's
        // circle of confusion for the 1.1 m mirror ~2 px here, more than the
        // 1.3 px it has at 1080 lines through the onboard FOV: it must stay crisp.
        const u = grade.uniforms;
        const savedFocalY = u.uFocalY.value;
        const nearField = u.uNearField.value.clone();
        const mirrorBox = [0.28 - 5 / W, 0.47 - 5 / H, 0.36 + 5 / W, 0.56 + 5 / H];
        u.uFocalY.value = 1 / Math.tan(10 * Math.PI / 180);
        const gated = compare(still, run(grade, { onboard: 1, speed: 0, defocusPx: 6 }), mirrorBox);
        record('a mirror at 1.1 m stays crisp even where its circle of confusion spans 2 px', gated.differ === 0, JSON.stringify(gated));
        u.uNearField.value.set(5, 6);
        const ungated = compare(still, run(grade, { onboard: 1, speed: 0, defocusPx: 6 }), mirrorBox);
        record('(sensitivity) without the distance gate that mirror is defocused', ungated.maxAbs > 0.05, JSON.stringify(ungated));
        u.uNearField.value.copy(nearField);
        u.uFocalY.value = savedFocalY;

        // 3c. Defocus and speed blur together, the heading far right so the road
        // beside the pillar streaks away from it.
        const flowCenter = u.uFlowCenter.value.clone();
        u.uFlowCenter.value.set(0.9, 0.5);
        const fastSharp = run(grade, { onboard: 1, speed: 1 });
        const fastSoft = run(grade, { onboard: 1, speed: 1, defocusPx: 6 });
        const softOnly = run(grade, { onboard: 1, speed: 0, defocusPx: 6 });
        u.uFlowCenter.value.copy(flowCenter);
        const roadAway = compare(fastSharp, fastSoft, [0.22, 0.27, 0.42, 0.45], SPEED);
        record('with both on, the road away from the near field is exactly the speed-blurred frame', roadAway.differ === 0 && roadAway.total > 10000, JSON.stringify(roadAway));
        // The two road columns right of the pillar's foot take its spill. Each
        // pixel must show both the spill (≠ speed blur alone) and its own
        // streak (≠ defocus alone); skipping the streak under any spill, as the
        // first version did, leaves a frozen ring there (both = 0).
        let both = 0;
        let spilledOnly = 0;
        let ringTotal = 0;
        for (let y = Math.floor(0.455 * H); y <= Math.floor(0.49 * H); y++) {
            for (let x = 451; x <= 452; x++) {
                const i = (y * W + x) * 4;
                const spilled = [0, 1, 2].some((c) => fastSoft[i + c] !== fastSharp[i + c]);
                const streamed = [0, 1, 2].some((c) => fastSoft[i + c] !== softOnly[i + c]);
                ringTotal++;
                if (spilled && streamed) both++;
                if (spilled && !streamed) spilledOnly++;
            }
        }
        record('road under a faint spill keeps both: the spill and its streak', both > 0.4 * ringTotal && both + spilledOnly === ringTotal, JSON.stringify({ both, spilledOnly, ringTotal }));

        // 4. Visor dirt: only where bloom is.
        const bloomSize = [32, 18];
        const bloomData = new Uint16Array(bloomSize[0] * bloomSize[1] * 4);
        for (let y = 0; y < bloomSize[1]; y++) {
            for (let x = 0; x < bloomSize[0] / 2; x++) {
                const i = (y * bloomSize[0] + x) * 4;
                bloomData[i] = THREE.DataUtils.toHalfFloat(2.0);
                bloomData[i + 1] = THREE.DataUtils.toHalfFloat(1.6);
                bloomData[i + 2] = THREE.DataUtils.toHalfFloat(1.2);
                bloomData[i + 3] = THREE.DataUtils.toHalfFloat(0.48);
            }
        }
        const bloomTexture = new THREE.DataTexture(bloomData, bloomSize[0], bloomSize[1], THREE.RGBAFormat, THREE.HalfFloatType);
        bloomTexture.magFilter = THREE.LinearFilter;
        bloomTexture.minFilter = THREE.LinearFilter;
        bloomTexture.needsUpdate = true;
        bindGradeInputs(grade, { depthTexture: sceneTarget.depthTexture, bloomPass: { renderTargetsHorizontal: [{ texture: bloomTexture }] } });
        const dirty = run(grade, { onboard: 1, speed: 0, dirt: 0.4 });
        const dark = compare(still, dirty, [0.6, 0, 1, 1]);
        record('no dirt without bloom', dark.differ === 0, JSON.stringify(dark));
        const lit = compare(still, dirty, [0, 0, 0.4, 1]);
        let darker = 0;
        for (let y = 0; y < H; y++) {
            for (let x = 0; x < Math.floor(0.4 * W); x++) {
                const i = (y * W + x) * 4;
                if (dirty[i] + dirty[i + 1] + dirty[i + 2] < still[i] + still[i + 1] + still[i + 2] - 1e-6) darker++;
            }
        }
        record('dirt glints under bloom, never darkens', lit.differ > 0.05 * lit.total && darker === 0, JSON.stringify({ ...lit, darker }));

        // 5. Ultra GTAO: no AO on anything near the eye or on a cockpit layer.
        const gtao = createUltraGtaoPass({ camera, depthTexture: sceneTarget.depthTexture });
        gtao.setSize(W, H);
        gtao.render(renderer, outTarget, sceneTarget);
        const shaded = readOut();
        // Reference: the same scene copied straight into a float target.
        const copy = new ShaderPass(CopyShader);
        copy.render(renderer, outTarget, sceneTarget);
        const raw = readOut();
        copy.dispose();
        const nearAo = compare(raw, shaded, [0, 0, 1, 0.24]);
        record('GTAO leaves the chassis (0.6 m) untouched', nearAo.differ === 0, JSON.stringify(nearAo));
        const blockAo = compare(raw, shaded, [0.705, 0.305, 0.775, 0.395]);
        record('GTAO leaves a 0.8 m part untouched', blockAo.differ === 0, JSON.stringify(blockAo));
        const layerAo = compare(raw, shaded, [0.105, 0.305, 0.195, 0.445]);
        record('GTAO leaves a cockpit layer (coverage 0) untouched', layerAo.differ === 0, JSON.stringify(layerAo));
        gtao.dispose();

        // 6. ONBOARD_LEGACY: the living pilot program with the visor, brow and
        //    haze ahead at 0, against the pinned pre-living one, same uniforms.
        const legacyOnboard = new THREE.ShaderMaterial({
            name: 'PadokGradeOnboardLegacy',
            defines: { PADOK_ONBOARD: 1 },
            uniforms: grade.uniforms,
            vertexShader: grade.chaseMaterial.vertexShader,
            fragmentShader: ONBOARD_LEGACY_FRAGMENT,
            depthTest: false,
            depthWrite: false,
        });
        const legacyQuad = new FullScreenQuad(legacyOnboard);
        const pinCases = [
            { onboard: 1, speed: 0 },
            { onboard: 1, speed: 1 },
            { onboard: 1, speed: 0.7, defocusPx: 6 },
            { onboard: 1, speed: 0.4, dirt: 0.4 },
        ];
        const gradeCar = createGradePass({ aspect: W / H, carAhead: true });
        const legacyCar = legacyOnboard.clone();
        legacyCar.uniforms = gradeCar.uniforms;
        const legacyCarQuad = new FullScreenQuad(legacyCar);
        bindGradeInputs(gradeCar, { depthTexture: sceneTarget.depthTexture });
        gradeCar.linkNow(renderer, sceneTarget);
        updateGradeView(gradeCar, { camera, onboard: true, velocity: new THREE.Vector3(0, 0, -60) });
        for (const [pinPass, params] of [...pinCases.map((p) => [grade, p]), ...pinCases.map((p) => [gradeCar, { ...p, carAhead: true }])]) {
            const live = run(pinPass, params);
            pinPass.uniforms.tDiffuse.value = sceneTarget.texture;
            // The pinned program reads the same uniforms as the pass it is compared with.
            renderer.setRenderTarget(outTarget);
            (pinPass === grade ? legacyQuad : legacyCarQuad).render(renderer);
            const pinned = readOut();
            const r = compare(pinned, live, FULL);
            record('pilot program with its living stages at 0 within 1 LSB of ONBOARD_LEGACY ' + JSON.stringify(params), r.maxAbs <= 1 / 255, JSON.stringify(r));
        }
        gradeCar.dispose();
        legacyCar.dispose();
        legacyCarQuad.dispose();
        legacyQuad.dispose();
        legacyOnboard.dispose();

        // 7. T2: the broadcast program with its uniforms at 0 and no speed is the
        //    pilot one without defocus.
        grade.variant = 'broadcast';
        const broadcastRest = run(grade, { onboard: 1, speed: 0 });
        const usedBroadcast = grade.material === grade.broadcastMaterial;
        grade.variant = 'onboard';
        const pilotRest = run(grade, { onboard: 1, speed: 0 });
        const t2 = compare(pilotRest, broadcastRest, FULL);
        record('broadcast program with its uniforms at 0 equals the pilot one at rest without defocus (T2)', usedBroadcast && t2.differ === 0, JSON.stringify(t2));

        // ---- The living stages, on a 640×360 frame with an identity grade
        //      (stages 3–5 then pass colour through, dither off), so pixel
        //      values measure the stage under test directly.
        const W2 = 640;
        const H2 = 360;
        const camera2 = new THREE.PerspectiveCamera(66.7, W2 / H2, NEAR, FAR);
        camera2.updateProjectionMatrix();
        camera2.updateMatrixWorld();
        const scene2 = new THREE.WebGLRenderTarget(W2, H2, { type: THREE.HalfFloatType, depthTexture: new THREE.DepthTexture(W2, H2) });
        const out2 = new THREE.WebGLRenderTarget(W2, H2, { type: THREE.FloatType, depthBuffer: false });
        // With the car-ahead stages (visualsV2): every living check below runs
        // on those programs too (the stages are inert without their feeds).
        const grade2 = createGradePass({ aspect: W2 / H2, carAhead: true });
        const IDENTITY = { sat: 1, warm: [1, 1, 1], lift: [0, 0, 0], splitHigh: [0, 0, 0], contrast: 1, vignette: 0, grain: 0, aberration: 0 };
        setGrade(grade2, IDENTITY);
        grade2.linkNow(renderer, scene2);
        const blackBloom = new THREE.DataTexture(new Uint16Array(4 * 4 * 4), 4, 4, THREE.RGBAFormat, THREE.HalfFloatType);
        blackBloom.needsUpdate = true;
        const bindBloom2 = (texture) => bindGradeInputs(grade2, { depthTexture: scene2.depthTexture, bloomPass: { renderTargetsHorizontal: [{ texture }] } });
        bindBloom2(blackBloom);
        const compare2 = (a, b, box) => compareIn(a, b, box, W2, H2);

        const painter = new THREE.ShaderMaterial({
            uniforms: { uNear: { value: NEAR }, uFar: { value: FAR } },
            vertexShader: 'varying vec2 vUv; void main() { vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }',
            fragmentShader: 'void main() { gl_FragColor = vec4(0.0); }',
            depthTest: true,
            depthFunc: THREE.AlwaysDepth,
            depthWrite: true,
        });
        const paintQuad = new FullScreenQuad(painter);
        const paint = (body) => {
            painter.fragmentShader = `
                #include <packing>
                uniform float uNear;
                uniform float uFar;
                varying vec2 vUv;
                float depthAt(float dist) { return viewZToPerspectiveDepth(-dist, uNear, uFar); }
                float bars(float x, float n) { return step(0.5, fract(x * n)); }
                bool inBox(vec2 p, vec4 b) { return p.x >= b.x && p.x <= b.z && p.y >= b.y && p.y <= b.w; }
                void main() {
                    vec2 p = vUv;
                    vec3 col = vec3(0.5);
                    float alpha = 1.0;
                    float depth = 1.0;
                    ${body}
                    gl_FragColor = vec4(col, alpha);
                    gl_FragDepth = depth;
                }
            `;
            painter.needsUpdate = true;
            renderer.setRenderTarget(scene2);
            renderer.setClearColor(0x000000, 0);
            renderer.clear(true, true, true);
            paintQuad.render(renderer);
        };
        const makeVisor = () => ({
            dust: 0, bugs: 0, grime: 0, filmOffset: new Float32Array(2), peel: -1,
            peelFilm: { dust: 0, bugs: 0, grime: 0, offset: new Float32Array(2) },
            dropCount: 0, dropsChanged: false, mist: 0, fog: 0, tint: 0,
        });
        const baseView = () => ({
            camera: camera2, onboard: true, velocity: null, defocusPx: 0, dirt: 0, pitch: 0, variant: 'onboard',
            dt: 1 / 60, cut: 0, shutter: 0, cockpitMatrix: null, jello: new Float32Array(4),
            flare: { strength: 0, veil: 0 }, sunUv: new THREE.Vector2(0.5, 0.5), sunVisible: false,
            sunColor: new THREE.Color(1, 1, 1), visor: makeVisor(), visorOn: false, veilColor: new THREE.Color(0, 0, 0),
            rasterizeWater: null, lensTaps: 4, hazeAhead: null, haze: 1, brow: 0, tint: 0, styleGrade: null,
        });
        const draw2 = (view) => {
            const u2 = grade2.uniforms;
            u2.uTime.value = 3.7;
            u2.uFrame.value = 17;
            u2.uSpeed.value = 0;
            camera2.updateMatrixWorld();
            updateGradeView(grade2, view);
            grade2.render(renderer, out2, scene2);
            return readOut(out2, W2, H2);
        };
        const luma = (px, i) => 0.2126 * px[i] + 0.7152 * px[i + 1] + 0.0722 * px[i + 2];

        // 8. The dry visor on a flat grey world with a cockpit layer (coverage 0).
        const COCKPIT_BOX = [0.1, 0.3, 0.25, 0.5];
        paint(`if (inBox(p, vec4(0.1, 0.3, 0.25, 0.5))) { alpha = 0.0; depth = depthAt(0.5); }`);
        const clean = draw2(baseView());
        const dirtyAt = (level, bugs = level) => {
            const view = baseView();
            view.visorOn = true;
            Object.assign(view.visor, { dust: level, bugs, grime: 0 });
            view.visor.filmOffset.set([0.13, 0.41]);
            return draw2(view);
        };
        const fullDirt = dirtyAt(1);
        let brighter = 0;
        let worst = 1;
        let darkened = 0;
        let coveredDirty = 0;
        for (let y = 0; y < H2; y++) {
            for (let x = 0; x < W2; x++) {
                const i = (y * W2 + x) * 4;
                let pixelDarker = false;
                for (let c = 0; c < 3; c++) {
                    if (fullDirt[i + c] > clean[i + c] + 1e-6) brighter++;
                    worst = Math.min(worst, fullDirt[i + c] / clean[i + c]);
                    if (fullDirt[i + c] < clean[i + c] - 1e-4) pixelDarker = true;
                }
                if (pixelDarker) {
                    darkened++;
                    const u0 = (x + 0.5) / W2;
                    const v0 = (y + 0.5) / H2;
                    if (u0 >= COCKPIT_BOX[0] && u0 <= COCKPIT_BOX[2] && v0 >= COCKPIT_BOX[1] && v0 <= COCKPIT_BOX[3]) coveredDirty++;
                }
            }
        }
        // The absorption's own bound: 1 − ABSORB_MAX·(1 − the darkest tint
        // channel, the bug tint's blue 0.52) = 0.856. A fully revealed mark
        // must still darken visibly (≥ 5 %), so the effect cannot vanish.
        const absorbFloor = 1 - VISOR_GRADE.absorbMax * (1 - 0.52);
        record('dry visor: outer dirt only absorbs (veil 0), within its tint bound, and visibly',
            brighter === 0 && worst >= absorbFloor - 1e-5 && worst <= 0.95 && darkened > 0.1 * W2 * H2,
            JSON.stringify({ brighter, worst, absorbFloor, darkened }));
        record('the visor sits in front of cockpit layers too (V3)', coveredDirty > 50, JSON.stringify({ coveredDirty }));
        const counts = [0, 0.3, 0.6].map((level) => {
            const frame = dirtyAt(level);
            let n = 0;
            for (let i = 0; i < frame.length; i += 4) if (frame[i + 1] < clean[i + 1] - 1e-4) n++;
            return n;
        });
        record('a clean film (level 0) is exactly clean; more dirt reveals more marks', counts[0] === 0 && counts[1] > 0 && counts[2] > counts[1] && darkened > counts[2], JSON.stringify({ counts, full: darkened }));
        const offView = baseView();
        const visorOff = draw2(offView);
        record('visor off draws the same frame as a clean visor', compare2(clean, visorOff, [0, 0, 1, 1]).differ === 0);

        // 8b. The peel at p = 0.5: left of the edge band the OLD film's dirt,
        //     shifted by the slide; right of it the view is clean.
        const slide = -VISOR_GRADE.peelSlide * 0.25;
        const peelView = baseView();
        peelView.visorOn = true;
        peelView.visor.peel = 0.5;
        Object.assign(peelView.visor.peelFilm, { dust: 1, bugs: 1, grime: 0 });
        peelView.visor.peelFilm.offset.set([0.13, 0.41]);
        const peeled = draw2(peelView);
        const shiftedView = baseView();
        shiftedView.visorOn = true;
        Object.assign(shiftedView.visor, { dust: 1, bugs: 1, grime: 0 });
        shiftedView.visor.filmOffset.set([0.13 - slide, 0.41]);
        const shifted = draw2(shiftedView);
        const peelLeft = compare2(shifted, peeled, [0, 0, 0.82, 1]);
        const peelRight = compare2(clean, peeled, [0.975, 0, 1, 1]);
        // Same dirt texel; only the float rounding of (x − slide) + offset differs.
        record('peel at p = 0.5: left of the edge, the old film shifted by the slide', peelLeft.maxAbs < 1e-5 && peelLeft.total > 100000, JSON.stringify(peelLeft));
        record('peel at p = 0.5: right of the edge, the clean view', peelRight.differ === 0 && peelRight.total > 1000, JSON.stringify(peelRight));
        // The peel is one smooth transition: no 25 % block changes its mean
        // luminance by ≥ 10 % between frames (WCAG 2.3.1).
        let worstStep = 0;
        let previousBlocks = null;
        for (let f = 0; f < 16; f++) {
            const view = baseView();
            view.visorOn = true;
            view.visor.peel = f / 15;
            Object.assign(view.visor.peelFilm, { dust: 1, bugs: 1, grime: 1 });
            view.veilColor.setRGB(0.3, 0.3, 0.3);
            const frame = draw2(view);
            const blocks = [0, 0, 0, 0];
            for (let y = 0; y < H2; y++) {
                for (let x = 0; x < W2; x++) {
                    blocks[(y < H2 / 2 ? 0 : 2) + (x < W2 / 2 ? 0 : 1)] += luma(frame, (y * W2 + x) * 4);
                }
            }
            if (previousBlocks) {
                for (let b = 0; b < 4; b++) worstStep = Math.max(worstStep, Math.abs(blocks[b] - previousBlocks[b]) / previousBlocks[b]);
            }
            previousBlocks = blocks;
        }
        record('the peel never changes a quarter of the frame by ≥ 10 % between frames', worstStep < 0.1, worstStep.toFixed(4));

        // 8c. After a pull only the inner layer glints: uInnerGlint × the legacy mask.
        bindBloom2(bloomTexture);
        const glintView = (visorOn, dirt) => {
            const view = baseView();
            view.visorOn = visorOn;
            view.dirt = dirt;
            return draw2(view);
        };
        const noGlint = glintView(true, 0);
        const fresh = glintView(true, 0.4);
        const legacyGlint = glintView(false, 0.4);
        let glintError = 0;
        let glintSeen = 0;
        for (let i = 0; i < fresh.length; i += 4) {
            for (let c = 0; c < 3; c++) {
                const expected = VISOR_GRADE.innerGlint * (legacyGlint[i + c] - noGlint[i + c]);
                glintError = Math.max(glintError, Math.abs(fresh[i + c] - noGlint[i + c] - expected));
                glintSeen = Math.max(glintSeen, expected);
            }
        }
        record('after a tear-off the glint is exactly uInnerGlint × the inner smudge', glintError < 2e-4 && glintSeen > 0.01, JSON.stringify({ glintError, glintSeen }));
        bindBloom2(blackBloom);

        // 8d. F9 brow: the top rows darken by at most uBrow; below 88 % nothing changes.
        const browView = baseView();
        browView.brow = 0.2;
        const brow = draw2(browView);
        let browWorst = 1;
        let topRow = 1;
        for (let y = Math.floor(0.95 * H2); y < H2; y++) {
            for (let x = 0; x < W2; x++) {
                const i = (y * W2 + x) * 4;
                browWorst = Math.min(browWorst, brow[i + 1] / clean[i + 1]);
                if (y === H2 - 1) topRow = Math.min(topRow, brow[i + 1] / clean[i + 1]);
            }
        }
        const browBelow = compare2(clean, brow, [0, 0, 1, 0.88]);
        record('brow: the top 5 % darkens by at most uBrow, visibly at the edge', browWorst >= 0.8 - 1e-6 && topRow < 0.9, JSON.stringify({ browWorst, topRow }));
        record('brow: rows below 88 % of the height are unchanged', browBelow.differ === 0, JSON.stringify(browBelow));

        // 9. Water on the visor: one bead over sky above / road below.
        paint(`if (p.y > 0.5) { col = vec3(0.45, 0.6, 0.9); } else { col = vec3(0.5); depth = depthAt(20.0); }`);
        const bead = { x: 0.3, y: 0.5, r: 0.08 };
        const smooth = (a, b, x) => {
            const t = Math.min(Math.max((x - a) / (b - a), 0), 1);
            return t * t * (3 - 2 * t);
        };
        const rasterBead = (data, width, height, aspect) => {
            for (let ty = 0; ty < height; ty++) {
                for (let tx = 0; tx < width; tx++) {
                    const i = (ty * width + tx) * 4;
                    const nx = ((tx + 0.5) / width - bead.x) * aspect / bead.r;
                    const ny = ((ty + 0.5) / height - bead.y) / bead.r;
                    const len = Math.hypot(nx, ny);
                    if (len > 1.25) {
                        data[i] = 128;
                        data[i + 1] = 128;
                        data[i + 2] = 0;
                        data[i + 3] = 0;
                        continue;
                    }
                    data[i] = Math.round(128 + 127 * Math.max(-1, Math.min(1, nx)));
                    data[i + 1] = Math.round(128 + 127 * Math.max(-1, Math.min(1, ny)));
                    data[i + 2] = Math.round(255 * (1 - smooth(0.9, 1.1, len)));
                    data[i + 3] = 0;
                }
            }
        };
        const dryView = baseView();
        dryView.visorOn = true;
        const dry = draw2(dryView);
        const usedDry = grade2.material === grade2.onboardMaterial;
        const wetView = baseView();
        wetView.visorOn = true;
        wetView.visor.dropCount = 1;
        wetView.visor.dropsChanged = true;
        wetView.rasterizeWater = rasterBead;
        const wet = draw2(wetView);
        const usedWet = grade2.material === grade2.onboardWetMaterial;
        let upper = 0;
        let upperN = 0;
        let lower = 0;
        let lowerN = 0;
        let outsideWorst = 0;
        for (let y = 0; y < H2; y++) {
            for (let x = 0; x < W2; x++) {
                const i = (y * W2 + x) * 4;
                const nx = ((x + 0.5) / W2 - bead.x) * (W2 / H2) / bead.r;
                const ny = ((y + 0.5) / H2 - bead.y) / bead.r;
                const len = Math.hypot(nx, ny);
                if (len < 0.65 && ny > 0.2) {
                    upper += wet[i + 2] - wet[i];
                    upperN++;
                } else if (len < 0.65 && ny < -0.2) {
                    lower += wet[i + 2] - wet[i];
                    lowerN++;
                } else if (len > 1.35) {
                    for (let c = 0; c < 3; c++) outsideWorst = Math.max(outsideWorst, Math.abs(wet[i + c] - dry[i + c]));
                }
            }
        }
        upper /= upperN;
        lower /= lowerN;
        record('the dry program draws whenever the visor has no water, the wet one when it has', usedDry && usedWet);
        record('a bead shows the world inverted: road in its upper half, sky in its lower half', upper < 0.15 && lower > 0.25, JSON.stringify({ upper, lower, upperN, lowerN }));
        record('pixels away from the bead are unchanged (≤ 1 LSB)', outsideWorst <= 1 / 255, outsideWorst);
        // Through a bead the world is minified and soft: fine stripes lose their local contrast.
        const localStd = (frame) => {
            let sum = 0;
            let n = 0;
            for (let y = 1; y < H2 - 1; y++) {
                for (let x = 1; x < W2 - 1; x++) {
                    const nx = ((x + 0.5) / W2 - bead.x) * (W2 / H2) / bead.r;
                    const ny = ((y + 0.5) / H2 - bead.y) / bead.r;
                    if (Math.hypot(nx, ny) > 0.6) continue;
                    let m = 0;
                    let m2 = 0;
                    for (let dy = -1; dy <= 1; dy++) {
                        for (let dx = -1; dx <= 1; dx++) {
                            const v = frame[((y + dy) * W2 + x + dx) * 4 + 1];
                            m += v;
                            m2 += v * v;
                        }
                    }
                    m /= 9;
                    sum += Math.sqrt(Math.max(m2 / 9 - m * m, 0));
                    n++;
                }
            }
            return sum / n;
        };
        bead.x = 0.5;
        bead.r = 0.1;
        // Stripe contrast through the bead, against the stripes' own in the
        // same place without water, with the defocus taps (soft) and without
        // them (sharp, uLensBlur 0).
        const stripeContrast = (perWidth) => {
            paint('col = vec3(0.2 + 0.6 * bars(p.x, ' + perWidth.toFixed(1) + ')); depth = depthAt(20.0);');
            const plain = localStd(draw2(baseView()));
            wetView.visor.dropsChanged = true;
            const soft = draw2(wetView);
            const blur = grade2.uniforms.uLensBlur.value;
            grade2.uniforms.uLensBlur.value = 0;
            const sharp = draw2(wetView);
            grade2.uniforms.uLensBlur.value = blur;
            return { soft: localStd(soft) / plain, sharp: localStd(sharp) / plain };
        };
        const [fine8, fine16, coarse27] = [80, 40, 24].map(stripeContrast);
        // The lens source (1/8 box) removes what the minified view would
        // alias (8-16 px stripes); the defocus taps soften what it keeps; the
        // coarse flipped world still reads (measured 0.14 / 0.38 / 0.45 of
        // the stripes' own contrast; soft/sharp 1.0 / 0.34 / 0.37).
        record('inside a bead the view is out of focus: fine detail mostly gone, coarse structure soft but readable',
            fine8.soft < 0.3 && fine16.soft < 0.5 && coarse27.soft < 0.6 && coarse27.soft > 0.15
                && fine16.soft < 0.6 * fine16.sharp && coarse27.soft < 0.6 * coarse27.sharp,
            JSON.stringify({ period8px: fine8, period16px: fine16, period27px: coarse27 }));

        // INT R4 (Q16 desktop): no 2-px steps in a bead's image. Each pixel
        // makes its own lookup, so over a coordinate ramp seen through the
        // lens, the steps between pixel pairs inside a 2×2 quad match those
        // across quad edges (a shared quad lookup made them 3× larger).
        paint('col = vec3(p.x, p.y, 0.5); depth = depthAt(20.0);');
        wetView.visor.dropsChanged = true;
        const ramp = draw2(wetView);
        let inQuad = 0;
        let acrossQuad = 0;
        for (let y = 0; y < H2; y++) {
            for (let x = 0; x < W2 - 1; x++) {
                const nx = ((x + 1) / W2 - bead.x) * (W2 / H2) / bead.r;
                const ny = ((y + 0.5) / H2 - bead.y) / bead.r;
                if (Math.hypot(nx, ny) > 0.6) continue;
                const i = (y * W2 + x) * 4;
                const step = Math.abs(ramp[i + 4] - ramp[i]);
                if (x % 2 === 0) inQuad += step; else acrossQuad += step;
            }
        }
        record('the image in a bead has no 2-px quad steps (each pixel makes its own lookup)', inQuad > 0 && acrossQuad / inQuad < 1.3, JSON.stringify({ acrossQuad, inQuad }));

        // INT R4: the soft margin (|n| clamped to 1 by visor.js, padded one
        // texel past the coverage) darkens but never shows the lens image.
        // Red here, blue 0.3 screen heights to the right: a lens lookup from
        // the margin's left side would bring blue in.
        paint('col = p.x > 0.5 ? vec3(0.1, 0.2, 0.9) : vec3(0.9, 0.2, 0.1); depth = depthAt(20.0);');
        const marginDry = draw2(baseView());
        const marginView = baseView();
        marginView.visorOn = true;
        const single = { x: 0.48, y: 0.5, r: 0.05 };
        marginView.visor.drops = new Float32Array([single.x, single.y, single.r, single.r, 0, 1, 0, 1]);
        marginView.visor.dropCount = 1;
        marginView.visor.dropsChanged = true;
        marginView.rasterizeWater = rasterizeWater;
        const marginWet = draw2(marginView);
        let leak = 0;
        let lensBlue = 0;
        for (let y = 0; y < H2; y++) {
            for (let x = 0; x < W2; x++) {
                const nx = ((x + 0.5) / W2 - single.x) * (W2 / H2) / single.r;
                const ny = ((y + 0.5) / H2 - single.y) / single.r;
                const rho = Math.hypot(nx, ny);
                const i = (y * W2 + x) * 4;
                if (rho > 1.05 && nx < 0 && (x + 0.5) / W2 < 0.5) {
                    leak = Math.max(leak, marginWet[i + 2] - marginDry[i + 2]);
                } else if (rho < 0.5 && nx < -0.2) {
                    lensBlue = Math.max(lensBlue, marginWet[i + 2] - marginDry[i + 2]);
                }
            }
        }
        record('the soft margin of a bead shows no lens image (no far colour leaks in); its centre does', leak <= 2 / 255 && lensBlue > 0.2, JSON.stringify({ leak, lensBlue }));

        // 10. T4 jello on a coordinate ramp (colour = source UV): the output
        //     colour tells each pixel where it was read from.
        paint(`col = vec3(p.x, p.y, 0.0);`);
        const jelloView = baseView();
        jelloView.variant = 'broadcast';
        const jelloRef = draw2(jelloView);
        jelloUniform(jelloView.jello, { jolt: 1, distance: 0.37, speed: 80 }, 1);
        const jelloFrame = draw2(jelloView);
        let maxRowShift = 0;
        let maxRowDrop = 0;
        const middleShifts = [];
        for (let y = 0; y < H2; y++) {
            let dx = 0;
            let dy = 0;
            let n = 0;
            for (let x = Math.floor(0.2 * W2); x < Math.floor(0.8 * W2); x++) {
                const i = (y * W2 + x) * 4;
                dx += jelloFrame[i] - jelloRef[i];
                dy += jelloFrame[i + 1] - jelloRef[i + 1];
                n++;
            }
            dx /= n;
            dy /= n;
            // In pixels of a 1920×1080 frame.
            maxRowShift = Math.max(maxRowShift, Math.abs(dx) * 1920);
            maxRowDrop = Math.max(maxRowDrop, Math.abs(dy) * 1080);
            if (y === H2 / 2 - 1 || y === H2 / 2) middleShifts.push(Math.abs(dx) * 1920);
        }
        record('jello: at most 4.5 px sideways per row (1080p), about 1 px down, and it does move', maxRowShift <= 4.5 && maxRowShift > 1 && maxRowDrop <= 1.2, JSON.stringify({ maxRowShift, maxRowDrop }));
        record('jello: the middle rows stay still', middleShifts.every((s) => s < 0.05), JSON.stringify(middleShifts));
        jelloUniform(jelloView.jello, { jolt: 0, distance: 0.37, speed: 80 }, 1);
        record('jello: amplitude 0 is bit-identical to none', compare2(jelloRef, draw2(jelloView), [0, 0, 1, 1]).differ === 0);
        const pilotJello = baseView();
        jelloUniform(pilotJello.jello, { jolt: 1, distance: 0.37, speed: 80 }, 1);
        record('jello: the pilot program never shakes', compare2(draw2(baseView()), draw2(pilotJello), [0, 0, 1, 1]).differ === 0);

        // 11. T7 shutter blur by reprojection. Stripes of 64 px, 0.2/0.8; the
        //     streak length L is measured from the blurred area around edges:
        //     a centred box of length L over a unit step leaves L/4 of area.
        paint(`col = vec3(0.2 + 0.6 * bars(p.x, 10.0));`);
        const cockpitRig = new THREE.Object3D();
        const shutterRef = draw2(baseView());
        const shutterView = (tau, dt) => {
            const view = baseView();
            view.variant = 'broadcast';
            view.shutter = tau;
            view.dt = dt;
            view.cockpitMatrix = cockpitRig.matrixWorld;
            return view;
        };
        // Sets up the previous frame, records it, sets up this one and draws.
        const shutterFrame = (tau, dt, previous, current, patch) => {
            const view = shutterView(tau, dt);
            previous();
            camera2.updateMatrixWorld();
            cockpitRig.updateMatrixWorld();
            updateGradeView(grade2, view);
            current();
            camera2.updateMatrixWorld();
            cockpitRig.updateMatrixWorld();
            if (patch) patch(view);
            return draw2(view);
        };
        const pose = (cameraYaw, cockpitYaw, cameraZ = 0) => () => {
            camera2.rotation.set(0, cameraYaw, 0);
            camera2.position.set(0, 0, cameraZ);
            cockpitRig.rotation.set(0, cockpitYaw, 0);
            cockpitRig.position.set(0, 0, cameraZ);
        };
        // Mean streak length (px) over rows y0..y1 and pixel columns x0..x1.
        const streak = (frame, x0, x1, y0, y1) => {
            let area = 0;
            let edges = 0;
            for (let y = y0; y <= y1; y++) {
                for (let x = x0; x <= x1; x++) {
                    const i = (y * W2 + x) * 4;
                    area += Math.abs(frame[i + 1] - shutterRef[i + 1]) / 0.6;
                    if (x < x1 && Math.abs(shutterRef[i + 5] - shutterRef[i + 1]) > 0.3) edges++;
                }
            }
            return 4 * area / Math.max(edges, 1);
        };
        const P00 = camera2.projectionMatrix.elements[0];
        // Expected streak for a yaw δ over the edges in [x0, x1] (exact projection).
        const expectedYaw = (delta, ratio, x0, x1) => {
            let sum = 0;
            let n = 0;
            for (let x = x0; x < x1; x++) {
                if (Math.abs(shutterRef[(Math.floor(H2 / 2) * W2 + x + 1) * 4 + 1] - shutterRef[(Math.floor(H2 / 2) * W2 + x) * 4 + 1]) > 0.3) {
                    const ndc = ((x + 1) / W2) * 2 - 1;
                    const moved = P00 * Math.tan(Math.atan(ndc / P00) + delta);
                    sum += Math.abs(moved - ndc) * 0.5 * W2 * ratio;
                    n++;
                }
            }
            return sum / n;
        };
        const BAND = [208, 432];
        const ROWS = [150, 210];
        const omega = 5;
        const tau = 1 / 100;
        const dt60 = 1 / 60;
        const yawFrame = shutterFrame(tau, dt60, pose(omega * dt60, omega * dt60), pose(0, 0));
        const yawL = streak(yawFrame, BAND[0], BAND[1], ROWS[0], ROWS[1]);
        const yawExpected = expectedYaw(omega * dt60, tau / dt60, BAND[0], BAND[1]);
        record('shutter: a pure yaw blurs by ω·τ·focal (±15 %)', Math.abs(yawL / yawExpected - 1) < 0.15, JSON.stringify({ yawL, yawExpected }));
        const fixedCentre = compare2(shutterRef, yawFrame, [0, 0, 1, 1]);
        record('(sensitivity) the yaw does blur the frame', fixedCentre.differ > 0.2 * fixedCentre.total, JSON.stringify(fixedCentre));
        // Frame-rate independence: the same angular speed at 30 and 144 Hz.
        const omegaSlow = 2;
        const tauLong = 1 / 40;
        const at30 = streak(shutterFrame(tauLong, 1 / 30, pose(omegaSlow / 30, omegaSlow / 30), pose(0, 0)), BAND[0], BAND[1], ROWS[0], ROWS[1]);
        const at144 = streak(shutterFrame(tauLong, 1 / 144, pose(omegaSlow / 144, omegaSlow / 144), pose(0, 0)), BAND[0], BAND[1], ROWS[0], ROWS[1]);
        record('shutter: 30 Hz and 144 Hz agree within 5 %', Math.abs(at30 / at144 - 1) < 0.05, JSON.stringify({ at30, at144 }));
        // Cap: never longer than 0.05 of the frame height.
        const capped = streak(shutterFrame(4 / 60, dt60, pose(0.2, 0.2), pose(0, 0)), BAND[0], BAND[1], ROWS[0], ROWS[1]);
        record('shutter: no streak longer than 0.05 of the frame height', capped <= 0.05 * H2 * 1.1 && capped >= 0.05 * H2 * 0.8, JSON.stringify({ capped, cap: 0.05 * H2 }));
        // A cut or a projection change: exactly no blur.
        const cutFrame = shutterFrame(tau, dt60, pose(omega * dt60, omega * dt60), pose(0, 0), (view) => {
            view.cut = 1;
        });
        record('shutter: a camera cut gives exactly no blur', compare2(shutterRef, cutFrame, [0, 0, 1, 1]).differ === 0);
        const zoomFrame = shutterFrame(tau, dt60, pose(omega * dt60, omega * dt60), () => {
            pose(0, 0)();
            camera2.fov = 70;
            camera2.updateProjectionMatrix();
        });
        camera2.fov = 66.7;
        camera2.updateProjectionMatrix();
        record('shutter: a projection change (FOV, Hor+, near) gives exactly no blur', compare2(shutterRef, zoomFrame, [0, 0, 1, 1]).differ === 0);
        const stillFrame = shutterFrame(tau, dt60, pose(0.1, 0.1, 3), pose(0.1, 0.1, 3));
        record('shutter: zero motion is bit-identical to no blur', compare2(shutterRef, stillFrame, [0, 0, 1, 1]).differ === 0);

        // Translation: a wall at 10 m (left) and 20 m (right); the streak goes as 1/Z.
        paint(`col = vec3(0.2 + 0.6 * bars(p.x, 10.0)); depth = depthAt(p.x < 0.5 ? 10.0 : 20.0);`);
        const wallRef = draw2(baseView());
        const d = 1;
        const wall = shutterFrame(tau, dt60, pose(0, 0, d), pose(0, 0, 0));
        const bandL = [112, 240];
        const bandR = [400, 528];
        const centreRows = [H2 / 2 - 4, H2 / 2 + 3];
        const wallStreak = (x0, x1) => {
            let area = 0;
            let edges = 0;
            for (let y = centreRows[0]; y <= centreRows[1]; y++) {
                for (let x = x0; x <= x1; x++) {
                    const i = (y * W2 + x) * 4;
                    area += Math.abs(wall[i + 1] - wallRef[i + 1]) / 0.6;
                    if (x < x1 && Math.abs(wallRef[i + 5] - wallRef[i + 1]) > 0.3) edges++;
                }
            }
            return 4 * area / Math.max(edges, 1);
        };
        const expectedWall = (x0, x1, Z) => {
            let sum = 0;
            let n = 0;
            for (let x = x0; x < x1; x++) {
                const y = H2 / 2;
                if (Math.abs(wallRef[(y * W2 + x + 1) * 4 + 1] - wallRef[(y * W2 + x) * 4 + 1]) > 0.3) {
                    const ndc = ((x + 1) / W2) * 2 - 1;
                    sum += Math.abs(ndc * d / (Z + d)) * 0.5 * W2 * (tau / dt60);
                    n++;
                }
            }
            return sum / n;
        };
        const nearL = wallStreak(bandL[0], bandL[1]);
        const farL = wallStreak(bandR[0], bandR[1]);
        const nearExpected = expectedWall(bandL[0], bandL[1], 10);
        const farExpected = expectedWall(bandR[0], bandR[1], 20);
        record('shutter: forward motion streaks ∝ 1/Z (10 m and 20 m, ±15 %)',
            Math.abs(nearL / nearExpected - 1) < 0.15 && Math.abs(farL / farExpected - 1) < 0.15,
            JSON.stringify({ nearL, nearExpected, farL, farExpected }));
        const flowCentre = compare2(wallRef, wall, [0.5 - 4 / W2, 0.5 - 4 / H2, 0.5 + 3 / W2, 0.5 + 3 / H2]);
        record('shutter: nothing moves at the flow centre', flowCentre.differ === 0, JSON.stringify(flowCentre));

        // World and chassis never mix: a cockpit layer (coverage 0) over the world.
        paint(`col = vec3(0.2 + 0.6 * bars(p.x, 10.0)); if (inBox(p, vec4(0.4, 0.3, 0.6, 0.5))) { alpha = 0.0; depth = depthAt(0.5); }`);
        const layerRef = draw2(baseView());
        const COCKPIT = [0.4 + 2 / W2, 0.3 + 2 / H2, 0.6 - 2 / W2, 0.5 - 2 / H2];
        const worldOnly = shutterFrame(tau, dt60, pose(omega * dt60, omega * dt60), pose(0, 0));
        const worldOnlyLayer = compare2(layerRef, worldOnly, COCKPIT);
        const worldOnlySky = compare2(layerRef, worldOnly, [0, 0.6, 1, 1]);
        record('shutter: head and chassis turning together leave the cockpit layer bit-identical', worldOnlyLayer.differ === 0 && worldOnlySky.differ > 0, JSON.stringify({ worldOnlyLayer, worldOnlySky }));
        const rigidOnly = shutterFrame(tau, dt60, pose(0, omega * dt60), pose(0, 0));
        const rigidLayer = compare2(layerRef, rigidOnly, COCKPIT);
        const rigidSky = compare2(layerRef, rigidOnly, [0, 0, 0.39, 1]);
        record('shutter: the head moving against the chassis blurs the cockpit and leaves the sky unchanged', rigidLayer.differ > 0 && rigidSky.differ === 0, JSON.stringify({ rigidLayer, rigidSky }));
        paint(`if (inBox(p, vec4(0.4, 0.3, 0.6, 0.5))) { col = vec3(0.02); alpha = 0.0; depth = depthAt(0.5); }`);
        const greyRef = draw2(baseView());
        const greyYaw = shutterFrame(tau, dt60, pose(omega * dt60, omega * dt60), pose(0, 0));
        const aroundLayer = compare2(greyRef, greyYaw, [0.4 - 30 / W2, 0.3 - 30 / H2, 0.6 + 30 / W2, 0.5 + 30 / H2]);
        // One dark tap of ten would pull a world pixel down by ~0.05.
        record('shutter: no cockpit colour bleeds into the world streaks around it', aroundLayer.maxAbs < 1e-4, JSON.stringify(aroundLayer));

        // The shell's early-Z lid (cockpitShell.js: depth only, at 1.1·near)
        // under a camera-space layer (coverage 0, lower box), and the same
        // depth without the coverage mask (upper box). The head slides
        // sideways against the chassis: both must streak as the wheel plane
        // (SHUTTER.cockpitDepth) would, not as the lid ~5 cm away (~12×,
        // capped: the R3 kerb smear with its seam at the lid's edge).
        paint(`col = vec3(0.2 + 0.6 * bars(p.x, 10.0));
            if (inBox(p, vec4(0.3, 0.1, 0.7, 0.45))) { alpha = 0.0; depth = depthAt(${NEAR * 1.1}); }
            if (inBox(p, vec4(0.3, 0.55, 0.7, 0.9))) { depth = depthAt(${NEAR * 1.1}); }`);
        const lidRef = draw2(baseView());
        // Mean streak (px) inside the lower (masked) and upper (unmasked) box.
        const lidStreaks = (headSlide) => {
            const frame = shutterFrame(tau, dt60, () => {
                pose(0, 0)();
            }, () => {
                pose(0, 0)();
                camera2.position.x = headSlide;
            });
            const inRows = (y0, y1) => {
                let area = 0;
                let edges = 0;
                for (let y = y0; y <= y1; y++) {
                    for (let x = 200; x <= 440; x++) {
                        const i = (y * W2 + x) * 4;
                        area += Math.abs(frame[i + 1] - lidRef[i + 1]) / 0.6;
                        if (x < 440 && Math.abs(lidRef[i + 5] - lidRef[i + 1]) > 0.3) edges++;
                    }
                }
                return 4 * area / Math.max(edges, 1);
            };
            return { masked: inRows(45, 150), unmasked: inRows(207, 315) };
        };
        // A sideways slide moves every point at view depth Z by P00·slide/Z in NDC.
        const slideStreak = (headSlide, Z) => Math.min(P00 * headSlide / Z * 0.5 * W2 * (tau / dt60), SHUTTER.cap * H2);
        // A few mm (a kerb strike): short, under 2 px. Two taps snap to
        // texels, so a streak this short measures ~25 % under its length.
        const small = lidStreaks(0.005);
        const smallWheel = slideStreak(0.005, SHUTTER.cockpitDepth);
        record('shutter: a few mm of head slide streaks a cockpit layer over the early-Z lid by ≤ 2 px (the lid would give > 8×)',
            small.masked <= 2 && small.unmasked <= 2 && small.masked > 0.5 * smallWheel && small.unmasked > 0.5 * smallWheel
                && slideStreak(0.005, NEAR * 1.1) > 8 * smallWheel,
            JSON.stringify({ small, smallWheel, atLid: slideStreak(0.005, NEAR * 1.1) }));
        // 2 cm: long enough to measure the depth it was reprojected at.
        const long = lidStreaks(0.02);
        const longWheel = slideStreak(0.02, SHUTTER.cockpitDepth);
        record('shutter: over the lid, masked or not, the streak is the wheel plane’s (±20 %)',
            Math.abs(long.masked / longWheel - 1) < 0.2 && Math.abs(long.unmasked / longWheel - 1) < 0.2,
            JSON.stringify({ long, longWheel, atLid: slideStreak(0.02, NEAR * 1.1) }));
        pose(0, 0)();
        camera2.updateMatrixWorld();

        {
        // 12. T6 re-aimed (D3): the lens visibility pass and the veil/ghosts.
        //     The 1×1 visibility texel is read back through a copy quad.
        const visCopy = new THREE.ShaderMaterial({
            uniforms: { tVis: { value: null } },
            vertexShader: 'void main() { gl_Position = vec4(position.xy, 0.0, 1.0); }',
            fragmentShader: 'uniform sampler2D tVis; void main() { gl_FragColor = texelFetch(tVis, ivec2(0), 0); }',
        });
        const visQuad = new FullScreenQuad(visCopy);
        const visTarget = new THREE.WebGLRenderTarget(1, 1, { type: THREE.FloatType, depthBuffer: false });
        const readVis = (pass) => {
            visCopy.uniforms.tVis.value = pass.uniforms.tSunVis.value;
            renderer.setRenderTarget(visTarget);
            visQuad.render(renderer);
            const px = new Float32Array(4);
            renderer.readRenderTargetPixels(visTarget, 0, 0, 1, 1, px);
            return px;
        };
        // A lens as lensFlare.js lensExposure hands it over, set by hand here.
        const makeLens = (u, v, veil, ghosts, inFrame = true, edgeBlend = 0) => ({
            active: veil > 0 || ghosts > 0, inFrame, sunUv: new Float64Array([u, v]), veil, ghosts, edgeBlend, profile: 'onboard',
        });
        const lensView = (lens) => {
            const view = baseView();
            view.variant = 'broadcast';
            view.lens = lens;
            return view;
        };
        // Left half of the frame a near wall (5 m), right half sky; a ridge at
        // 1800 m and one at 1200 m in the upper right; a cockpit layer
        // (coverage 0) over sky in the lower right.
        paint(`
            col = vec3(0.2);
            if (p.x < 0.5) { depth = depthAt(5.0); }
            if (inBox(p, vec4(0.6, 0.75, 0.7, 0.95))) { depth = depthAt(1800.0); }
            if (inBox(p, vec4(0.8, 0.75, 0.9, 0.95))) { depth = depthAt(1200.0); }
            if (inBox(p, vec4(0.7, 0.1, 0.9, 0.3))) { alpha = 0.0; }
        `);
        // A new cut serial restarts the filter at its targets: one frame reads them.
        let cutSerial = 1000;
        const visAt = (u, v, farSun = false) => {
            const view = lensView(makeLens(u, v, 0.1, 1));
            view.lensFarSun = farSun;
            view.cut = ++cutSerial;
            draw2(view);
            return readVis(grade2);
        };
        // The sun on the wall/sky boundary: half its disc behind the wall.
        const half = visAt(0.5, 0.6);
        record('lens: a bar over half the disc gives R = 0.5 ± 0.08 (24 Vogel taps)', Math.abs(half[0] - 0.5) <= 0.08 && Math.abs(half[1] - half[0]) < 1e-3, JSON.stringify([...half]));
        const ridge1800 = visAt(0.65, 0.85);
        const ridge1200 = visAt(0.85, 0.85);
        const ridgeFar = visAt(0.65, 0.85, true);
        record('lens: a ridge at 1800 m does not hide the sprite at 1500 m (the sprite\'s own depth test), one at 1200 m does; with the far-depth sprite (P1) 1800 m hides it too',
            ridge1800[0] > 0.99 && ridge1200[0] < 0.01 && ridgeFar[0] < 0.01, JSON.stringify({ ridge1800: ridge1800[0], ridge1200: ridge1200[0], ridgeFar: ridgeFar[0] }));
        const cockpitVis = visAt(0.8, 0.2);
        record('lens: behind a cockpit layer (coverage 0) the sun is invisible (R = G = 0)', cockpitVis[0] === 0 && cockpitVis[1] === 0, JSON.stringify([...cockpitVis]));
        // Off frame: R 0 (no ghosts), G from the edge taps blended to 1.
        const offView = lensView(makeLens(0.75, 1.1, 0.1, 0, false, 1));
        offView.cut = ++cutSerial;
        draw2(offView);
        const off = readVis(grade2);
        record('lens: off frame no ghosts (R 0) and the veil handed to the CPU model (G 1)', off[0] === 0 && Math.abs(off[1] - 1) < 1e-3, JSON.stringify([...off]));
        // Off frame the hard occluders are the visibility pass's target: the
        // halo (lens.offFrameVis) × the lens shade texel's A (U-SHADOW).
        const shadeTexel = new THREE.DataTexture(new Uint8Array([255, 255, 255, 128]), 1, 1, THREE.RGBAFormat, THREE.UnsignedByteType);
        shadeTexel.needsUpdate = true;
        const occludedView = lensView({ ...makeLens(0.75, 1.1, 0.1, 0, false, 1), offFrameVis: 0.4 });
        occludedView.lensShade = shadeTexel;
        occludedView.cut = ++cutSerial;
        draw2(occludedView);
        const occluded = readVis(grade2);
        const occludedRef = lensVeilTarget(off[1], 0.4, 128 / 255, 1);
        record('lens: off frame the veil\'s target is the halo × the lens shade texel (A), not 1', Math.abs(occluded[1] - occludedRef) < 2e-3 && occluded[0] === 0,
            JSON.stringify({ occluded: [...occluded], occludedRef }));
        // The halo edge rocked across the sun by the head's 7 Hz buzz (the
        // review's case): the GPU filter matches lensVisibilityStep on the
        // off-frame target, and the veil at the sun ripples < 2 % of the
        // display at the cap once the guard engages (60 Hz, 3 s).
        {
            const state = new Float64Array(4);
            const buzzView = lensView({ ...makeLens(0.75, 1.1, 0.2, 0, false, 1), offFrameVis: 1 });
            buzzView.cut = ++cutSerial;
            let worst = 0;
            let low = Infinity;
            let high = -Infinity;
            for (let f = 0; f < 180; f++) {
                const buzz = Math.sin(2 * Math.PI * 7 * (f / 60));
                const halo = buzz > 0 ? 0.98 : 0.05;
                buzzView.lens.offFrameVis = halo;
                draw2(buzzView);
                const texel = readVis(grade2);
                lensVisibilityStep(state, 0, lensVeilTarget(off[1], halo, 1, 1), 1 / 60, f === 0 ? 0 : 1);
                worst = Math.max(worst, Math.abs(texel[1] - state[1]), Math.abs(texel[2] - state[2]) / Math.max(1, state[2]));
                if (f >= 120) {
                    low = Math.min(low, 0.2 * texel[1]);
                    high = Math.max(high, 0.2 * texel[1]);
                }
            }
            record('lens: a 7 Hz halo-edge flicker off frame: the GPU filter follows lensVisibilityStep (5e-4) and the veil at the cap (0.2) ripples < 2 %',
                worst < 5e-4 && high - low < 0.02, JSON.stringify({ worst, ripple: high - low }));
        }
        shadeTexel.dispose();

        // The filter against lensVisibilityStep: the sun jumps between the sky
        // and the wall; 120 frames at 60 Hz, then 30 and 144 Hz.
        const filterRun = (hz, frames, pattern) => {
            const state = new Float64Array(4);
            const view = lensView(makeLens(0.75, 0.6, 0.1, 1));
            view.cut = ++cutSerial;
            view.dt = 1 / hz;
            let worst = 0;
            for (let f = 0; f < frames; f++) {
                const on = pattern(f);
                view.lens.sunUv[0] = on ? 0.75 : 0.25;
                draw2(view);
                const texel = readVis(grade2);
                lensVisibilityStep(state, on ? 1 : 0, on ? 1 : 0, 1 / hz, f === 0 ? 0 : 1);
                for (let c = 0; c < 4; c++) worst = Math.max(worst, Math.abs(texel[c] - state[c]) / (c === 2 ? Math.max(1, state[c]) : 1));
            }
            return worst;
        };
        const filterErrors = [[60, (f) => f < 40 || f >= 80], [30, (f) => f % 20 < 10], [144, (f) => f % 50 < 25]].map(([hz, pattern]) => filterRun(hz, 120, pattern));
        record('lens: the GPU filter follows lensVisibilityStep within 5e-4 at 60, 30 and 144 Hz', filterErrors.every((e) => e < 5e-4), JSON.stringify(filterErrors));
        // Three renders after one view update step it once.
        const onceView = lensView(makeLens(0.75, 0.6, 0.1, 1));
        onceView.cut = ++cutSerial;
        draw2(onceView);
        onceView.lens.sunUv[0] = 0.25;
        updateGradeView(grade2, onceView);
        for (let r = 0; r < 3; r++) grade2.render(renderer, out2, scene2);
        const once = readVis(grade2);
        const onceRef = lensVisibilityStep(new Float64Array([1, 1, 0, 1]), 0, 0, 1 / 60, 1);
        record('lens: three renders after one view update step it once', Math.abs(once[1] - onceRef[1]) < 5e-4, JSON.stringify({ once: [...once], onceRef: [...onceRef] }));

        // The veil on a flat grey frame (all sky), the sun at (0.3, 0.7).
        paint(`col = vec3(0.2);`);
        const veilOff = draw2(baseView());
        const veilView = lensView(makeLens(0.3, 0.7, 0.2, 0));
        veilView.cut = ++cutSerial;
        const veilOn = draw2(veilView);
        const addedAt = (frame, u, v) => {
            const i = (Math.floor(v * H2) * W2 + Math.floor(u * W2)) * 4;
            return frame[i + 1] - veilOff[i + 1];
        };
        let monotonic = true;
        let previousAdded = Infinity;
        for (let k = 0; k <= 20; k++) {
            const a = addedAt(veilOn, 0.3 + 0.03 * k, 0.7);
            if (a > previousAdded + 1e-6) monotonic = false;
            previousAdded = a;
        }
        const atSun = addedAt(veilOn, 0.3, 0.7);
        record('lens: the veil falls off monotonically from the sun, ≈ the gain at the sun', monotonic && Math.abs(atSun - 0.2) < 0.01, JSON.stringify({ atSun, far: previousAdded }));
        // Visibility 0 with V0 0 (and the sun occluded with V0 > 0): bit-identical to no lens.
        const zeroView = lensView(makeLens(0.3, 0.7, 0, 0));
        const zero = draw2(zeroView);
        paint(`col = vec3(0.2); depth = depthAt(5.0);`);
        const blockedRef = draw2(baseView());
        const blockedView = lensView(makeLens(0.3, 0.7, 0.2, 1));
        blockedView.cut = ++cutSerial;
        const blocked = draw2(blockedView);
        record('lens: V0 0, and a fully occluded sun, are bit-identical to no lens',
            compare2(veilOff, zero, [0, 0, 1, 1]).differ === 0 && compare2(blockedRef, blocked, [0, 0, 1, 1]).differ === 0);
        // Flicker (trees): after the guard engages the veil's ripple at the sun
        // stays under 2 % of the display at the cap (gain 0.2).
        paint(`col = vec3(0.2); if (p.x < 0.5) { depth = depthAt(5.0); }`);
        const flickerRef = draw2(baseView());
        for (const [hz, halfPeriod] of [[5, 6], [10, 3]]) {
            const view = lensView(makeLens(0.53, 0.6, 0.2, 1));
            view.cut = ++cutSerial;
            let low = Infinity;
            let high = -Infinity;
            for (let f = 0; f < 180; f++) {
                // The sun steps 0.03 across the wall's edge: in the sky, then behind it.
                const on = Math.floor(f / halfPeriod) % 2 === 0;
                view.lens.sunUv[0] = on ? 0.53 : 0.47;
                const frame = draw2(view);
                if (f >= 120) {
                    // The pixel between both sun positions: the veil's full gain there.
                    const i = (Math.floor(0.6 * H2) * W2 + Math.floor(0.5 * W2)) * 4;
                    const value = frame[i + 1] - flickerRef[i + 1];
                    low = Math.min(low, value);
                    high = Math.max(high, value);
                }
            }
            record(`lens: a ${hz} Hz flicker leaves the veil within 2 % peak-to-trough`, high - low < 0.02, JSON.stringify({ ripple: high - low }));
        }
        // Night (the style's row 0): nothing added, the visibility pass never steps.
        paint(`col = vec3(0.2);`);
        const nightPost = onboardPostView('broadcast', { highShadows: true, autoStage: 0, reducedMotion: false, motionBlur: true, night: true, tunnel: false, wet: false, preset: 'night' }, createOnboardPostView());
        const nightLens = createLensExposure();
        lensExposure(nightLens, { profile: 'onboard', sunDirView: { x: 0, y: 0.1, z: -1 }, frame: { fovV: camera2.fov, aspect: W2 / H2 }, night: true, gain: nightPost.flare });
        const visBefore = grade2.uniforms.tSunVis.value;
        const night = draw2(lensView(nightLens));
        record('lens: night is exactly no lens, and the visibility pass does not step', nightPost.flare === 0 && nightLens.active === false
            && compare2(veilOff, night, [0, 0, 1, 1]).differ === 0 && grade2.uniforms.tSunVis.value === visBefore);

        // In-grade ghosts (onboard broadcast): on the sun→centre line, ≤ 0.05 added in total.
        const ghostUv = [0.25, 0.7];
        const ghostView = lensView(makeLens(ghostUv[0], ghostUv[1], 0, 1));
        ghostView.cut = ++cutSerial;
        const ghostOn = draw2(ghostView);
        const ghostVis = readVis(grade2)[0];
        let maxAdded = 0;
        for (let i = 0; i < ghostOn.length; i += 4) {
            for (let c = 0; c < 3; c++) maxAdded = Math.max(maxAdded, ghostOn[i + c] - veilOff[i + c]);
        }
        const ghostChecks = FLARE.t.map((t, g) => {
            const gx = ghostUv[0] + t * (0.5 - ghostUv[0]);
            const gy = ghostUv[1] + t * (0.5 - ghostUv[1]);
            if (gx < 0 || gx >= 1 || gy < 0 || gy >= 1) return true;
            const i = (Math.floor(gy * H2) * W2 + Math.floor(gx * W2)) * 4;
            const added = Math.max(ghostOn[i] - veilOff[i], ghostOn[i + 1] - veilOff[i + 1], ghostOn[i + 2] - veilOff[i + 2]);
            return added > 0.7 * FLARE.gain[g] * Math.max(...FLARE.tint[g]) * ghostVis;
        });
        const farCorner = ((H2 - 10) * W2 + (W2 - 10)) * 4;
        record('lens: ghosts sit on the sun→centre line and add at most 0.05 in total; nothing far from the line',
            maxAdded <= 0.05 && ghostChecks.every(Boolean) && ghostVis > 0.99 && Math.abs(ghostOn[farCorner + 1] - veilOff[farCorner + 1]) < 1e-6,
            JSON.stringify({ maxAdded, ghostChecks, ghostVis }));

        // TV ghosts (visualsV2): the chase program with the lens veil, then the
        // instanced ghost pass adding into the frame the grade wrote.
        const gradeTv = createGradePass({ aspect: W2 / H2, lensVeil: true, onboard: false });
        setGrade(gradeTv, IDENTITY);
        gradeTv.linkNow(renderer, scene2);
        bindGradeInputs(gradeTv, { depthTexture: scene2.depthTexture });
        const ghostPass = createLensGhostPass(gradeTv);
        gradeTv.linkNow(renderer, scene2);
        const tvLens = { active: true, inFrame: true, sunUv: new Float64Array([0.8, 0.72]), veil: 0, ghosts: 1, edgeBlend: 0, profile: 'tv' };
        const tvView = { camera: camera2, onboard: false, dt: 1 / 60, cut: 0, lens: tvLens, sunColor: new THREE.Color(1, 1, 1) };
        const tvFrame = (withGhosts) => {
            gradeTv.uniforms.uTime.value = 3.7;
            gradeTv.uniforms.uFrame.value = 17;
            updateGradeView(gradeTv, tvView);
            gradeTv.render(renderer, out2, scene2);
            if (withGhosts) {
                ghostPass.render(renderer, null, out2);
            }
            return readOut(out2, W2, H2);
        };
        tvFrame(false);
        const tvPlain = tvFrame(false);
        const tvGhosts = tvFrame(true);
        const s = [(2 * 0.8 - 1) * (W2 / H2), 2 * 0.72 - 1];
        let onLine = 0;
        let offLine = 0;
        for (let y = 0; y < H2; y += 2) {
            for (let x = 0; x < W2; x += 2) {
                const i = (y * W2 + x) * 4;
                const added = tvGhosts[i] + tvGhosts[i + 1] + tvGhosts[i + 2] - tvPlain[i] - tvPlain[i + 1] - tvPlain[i + 2];
                if (added < 1e-4) continue;
                const px = (((x + 0.5) / W2) * 2 - 1) * (W2 / H2);
                const py = ((y + 0.5) / H2) * 2 - 1;
                const across = Math.abs(px * s[1] - py * s[0]) / Math.hypot(s[0], s[1]);
                if (across < 0.25) onLine++; else offLine++;
            }
        }
        record('TV ghost pass: ghosts appear, all near the sun→centre line', onLine > 50 && offLine === 0, JSON.stringify({ onLine, offLine }));
        tvLens.ghosts = 0;
        const tvNone = tvFrame(true);
        record('TV ghost pass: no ghosts to show, no pixel changes', compare2(tvPlain, tvNone, [0, 0, 1, 1]).differ === 0);
        ghostPass.dispose();
        gradeTv.dispose();
        }

        // 13. Haze ahead (car spec F8) on a coordinate ramp at 10 m, with a
        //     cockpit layer (blue, coverage 0) and a near halo strip (0.25 m)
        //     inside the ellipse.
        paint(`
            col = vec3(p.x, p.y, 0.0);
            depth = depthAt(10.0);
            if (inBox(p, vec4(0.44, 0.44, 0.49, 0.56))) { col = vec3(0.0, 0.0, 1.0); alpha = 0.0; depth = depthAt(0.5); }
            if (inBox(p, vec4(0.53, 0.40, 0.55, 0.60))) { col = vec3(0.0, 0.0, 0.5); depth = depthAt(0.25); }
        `);
        const hazeRef = draw2(baseView());
        const hazeView = baseView();
        hazeView.hazeAhead = { active: true, uv: new Float32Array([0.5, 0.5]), radii: new Float32Array([0.15, 0.12]), amp: 1, depth: 10 };
        const hazed = draw2(hazeView);
        let outsideMoved = 0;
        let nearMoved = 0;
        let stolen = 0;
        let stolenMax = 0;
        let maxShift = 0;
        for (let y = 0; y < H2; y++) {
            for (let x = 0; x < W2; x++) {
                const i = (y * W2 + x) * 4;
                const uvx = (x + 0.5) / W2;
                const uvy = (y + 0.5) / H2;
                const inEllipse = ((uvx - 0.5) / 0.15) ** 2 + ((uvy - 0.5) / 0.12) ** 2 < 1;
                const inLayer = uvx >= 0.44 && uvx <= 0.49 && uvy >= 0.44 && uvy <= 0.56;
                const inHalo = uvx >= 0.53 && uvx <= 0.55 && uvy >= 0.40 && uvy <= 0.60;
                const changed = [0, 1, 2].some((c) => hazed[i + c] !== hazeRef[i + c]);
                if (!inEllipse && changed) outsideMoved++;
                if ((inLayer || inHalo) && changed) nearMoved++;
                if (!inLayer && !inHalo) {
                    if (hazed[i + 2] !== 0) {
                        stolen++;
                        stolenMax = Math.max(stolenMax, hazed[i + 2]);
                    }
                    else maxShift = Math.max(maxShift, Math.hypot((hazed[i] - hazeRef[i]) * W2, (hazed[i + 1] - hazeRef[i + 1]) * H2));
                }
            }
        }
        const limit = 4 * H2 / 1080 + 0.35;
        record('haze ahead: nothing outside the ellipse moves', outsideMoved === 0, outsideMoved);
        record('haze ahead: pixels nearer than 1.4 m (halo, cockpit layer) are unchanged', nearMoved === 0, nearMoved);
        // Nearest-filtered corner checks can miss a texel whose bilinear weight
        // rounds to ~1e-5 at a texel boundary: far below one 8-bit step.
        record('haze ahead: no world pixel takes a visible colour from a cockpit or halo pixel', stolenMax < 1 / 1024, JSON.stringify({ stolen, stolenMax }));
        record('haze ahead: no pixel moves more than 4 px at 1080 lines, and some do move', maxShift <= limit && maxShift > 0.3, JSON.stringify({ maxShift, limit }));

        {
        // 14. D2 rigid car boxes. A striped world at 10 m, a "rival" 2 × 1 m
        //     patch at 20 m right of centre (stripes of its own); the pilot's
        //     flow blur at full speed, then the broadcast shutter under a yaw.
        const RIVAL = [0.7, 0.45, 0.8, 0.55];
        const rivalBody = (alphaExpr) => `
            col = vec3(0.2 + 0.6 * bars(p.x, 12.0));
            depth = depthAt(10.0);
            if (inBox(p, vec4(${RIVAL.join(', ')}))) { col = vec3(0.9, 0.3 + 0.5 * bars(p.x, 80.0), 0.1); depth = depthAt(20.0); alpha = ${alphaExpr}; }
        `;
        // The rival's box in view space: its screen rect at 20 m, ±1 m deep.
        const P = camera2.projectionMatrix.elements;
        const rectToView = (u, v, z) => [((u * 2 - 1) + P[8]) * z / P[0], ((v * 2 - 1) + P[9]) * z / P[5]];
        const [x0, y0] = rectToView(RIVAL[0] + 0.004, RIVAL[1] + 0.006, 20);
        const [x1, y1] = rectToView(RIVAL[2] - 0.004, RIVAL[3] - 0.006, 20);
        const rivalWorldFromBox = new THREE.Matrix4().compose(
            new THREE.Vector3((x0 + x1) / 2, (y0 + y1) / 2, -20).applyMatrix4(camera2.matrixWorld),
            camera2.quaternion,
            new THREE.Vector3((x1 - x0) / 2 + 0.05, (y1 - y0) / 2 + 0.05, 1)
        );
        const rigidFeed = (rigidity) => {
            const out = { count: 1, boxFromWorld: new Float32Array(8 * 16), rigidity: new Float32Array(8), rect: new Float32Array(8 * 4) };
            new THREE.Matrix4().copy(rivalWorldFromBox).invert().toArray(out.boxFromWorld, 0);
            out.rigidity[0] = rigidity;
            out.rect.set([RIVAL[0] - 0.01, RIVAL[1] - 0.01, RIVAL[2] + 0.01, RIVAL[3] + 0.01], 0);
            return out;
        };
        const pilotBlur = (rigidCars, speed = 1) => {
            const view = baseView();
            view.velocity = new THREE.Vector3(0, 0, -60).applyQuaternion(camera2.quaternion);
            view.rigidCars = rigidCars;
            const u2 = grade2.uniforms;
            u2.uTime.value = 3.7;
            u2.uFrame.value = 17;
            camera2.updateMatrixWorld();
            updateGradeView(grade2, view);
            u2.uSpeed.value = speed;
            grade2.render(renderer, out2, scene2);
            return readOut(out2, W2, H2);
        };
        // The rival's interior, clear of its own edges (the world may streak into them).
        const INNER = [RIVAL[0] + 0.012, RIVAL[1] + 0.02, RIVAL[2] - 0.012, RIVAL[3] - 0.02];
        paint(rivalBody('1.0'));
        const rivalStill = pilotBlur(null, 0);
        const rivalStreaked = pilotBlur(null);
        const rivalRigid = pilotBlur(rigidFeed(1));
        const rivalNoFeed = pilotBlur({ ...rigidFeed(1), count: 0 });
        const streakedInner = compare2(rivalStill, rivalStreaked, INNER);
        const rigidInner = compare2(rivalStill, rivalRigid, INNER);
        const worldAround = compare2(rivalStreaked, rivalRigid, [0.05, 0.1, 0.6, 0.4]);
        record('D2 pilot: a rival box moving with the eye stays sharp inside while the world streaks; the world away from it is untouched',
            streakedInner.differ > 0.3 * streakedInner.total && rigidInner.differ === 0 && worldAround.differ === 0,
            JSON.stringify({ streakedInner, rigidInner, worldAround }));
        record('D2 pilot: count 0 is bit-identical to no feed', compare2(rivalStreaked, rivalNoFeed, [0, 0, 1, 1]).differ === 0);
        const halfRigid = pilotBlur(rigidFeed(0.5));
        const halfInner = compare2(rivalStill, halfRigid, INNER);
        record('D2 pilot: a half-rigid rival streaks, less than the world would', halfInner.maxAbs > 0 && halfInner.maxAbs < streakedInner.maxAbs, JSON.stringify({ halfInner, full: streakedInner.maxAbs }));
        // Sparks: a = 65 is rigid, a = 2 (additive) streaks within 2 % of a = 1.
        paint(rivalBody('65.0'));
        const sparkStill = pilotBlur(null, 0);
        const sparkBlur = pilotBlur(null);
        record('D2 pilot: a spark with a = 65 stays sharp', compare2(sparkStill, sparkBlur, INNER).differ === 0);
        paint(rivalBody('2.0'));
        const additive = pilotBlur(null);
        // The streak's energy (Σ|blurred − still| over the interior): a = 2
        // keeps 1 − 1/64 of the world weight, so ~1.6 % less; single pixels
        // may flip a texel-snapped tap, so the energy is the measure.
        const energy = (frame) => {
            let sum = 0;
            for (let y = Math.floor(INNER[1] * H2); y <= Math.floor(INNER[3] * H2); y++) {
                for (let x = Math.floor(INNER[0] * W2); x <= Math.floor(INNER[2] * W2); x++) {
                    const i = (y * W2 + x) * 4;
                    sum += Math.abs(frame[i + 1] - rivalStill[i + 1]);
                }
            }
            return sum;
        };
        const additiveRatio = energy(additive) / energy(rivalStreaked);
        record('D2 pilot: an additive layer (a = 2) streaks within 2 % of a = 1', Math.abs(additiveRatio - 1) < 0.02 && energy(rivalStreaked) > 0, JSON.stringify({ additiveRatio }));
        // Broadcast shutter: head and chassis yaw together; the rigid rival
        // reprojects with the chassis (no streak), the world streaks.
        paint(rivalBody('1.0'));
        const shutterRival = (rigidCars) => shutterFrame(tau, dt60, pose(omega * dt60, omega * dt60), pose(0, 0), (view) => {
            view.rigidCars = rigidCars;
        });
        const bcStill = draw2(baseView());
        const bcStreaked = shutterRival(null);
        const bcRigid = shutterRival(rigidFeed(1));
        const bcStreakInner = compare2(bcStill, bcStreaked, INNER);
        const bcRigidInner = compare2(bcStill, bcRigid, INNER);
        record('D2 broadcast: under a yaw the rigid rival stays sharp inside, the free one streaks',
            bcStreakInner.differ > 0.2 * bcStreakInner.total && bcRigidInner.maxAbs < 1e-4, JSON.stringify({ bcStreakInner, bcRigidInner }));
        pose(0, 0)();
        camera2.updateMatrixWorld();
        }

        {
        // 15. Haze slots (car-ahead §2): a coordinate ramp at 10 m, a halo strip
        //     at 0.25 m and a cockpit layer inside the capsule.
        paint(`
            col = vec3(p.x, p.y, 0.0);
            depth = depthAt(10.0);
            if (inBox(p, vec4(0.44, 0.46, 0.47, 0.5))) { col = vec3(0.0, 0.0, 1.0); alpha = 0.0; depth = depthAt(0.5); }
            if (inBox(p, vec4(0.52, 0.40, 0.535, 0.62))) { col = vec3(0.0, 0.0, 0.5); depth = depthAt(0.25); }
        `);
        const slotRef = draw2(baseView());
        const slotAmp = 4 / 1080;
        const slotView = (amp) => {
            const view = baseView();
            view.hazeSlots = new Float32Array(48);
            // p0 (0.45, 0.42) → p1 (0.55, 0.62), r 0.04 → 0.07, 9.5 m (the wall behind).
            view.hazeSlots.set([0.45, 0.42, 0.55, 0.62, 0.04, 0.07, amp, 9.5, 12, 4, 6, 9.5], 0);
            view.hazeBox = new THREE.Vector4(0.3, 0.3, 0.7, 0.75);
            return view;
        };
        const slotted = draw2(slotView(slotAmp));
        const toHeight = W2 / H2;
        let slotOutside = 0;
        let slotNear = 0;
        let slotStolen = 0;
        let slotShift = 0;
        for (let y = 0; y < H2; y++) {
            for (let x = 0; x < W2; x++) {
                const i = (y * W2 + x) * 4;
                const uvx = (x + 0.5) / W2;
                const uvy = (y + 0.5) / H2;
                const ax = (uvx - 0.45) * toHeight;
                const ay = uvy - 0.42;
                const bx = 0.1 * toHeight;
                const by = 0.2;
                const h = Math.min(Math.max((ax * bx + ay * by) / (bx * bx + by * by), 0), 1);
                const inside = Math.hypot(ax - bx * h, ay - by * h) < 0.04 + 0.03 * h;
                const inLayer = uvx >= 0.44 && uvx <= 0.47 && uvy >= 0.46 && uvy <= 0.5;
                const inHalo = uvx >= 0.52 && uvx <= 0.535 && uvy >= 0.40 && uvy <= 0.62;
                const changed = [0, 1, 2].some((c) => slotted[i + c] !== slotRef[i + c]);
                if (!inside && changed) slotOutside++;
                if ((inLayer || inHalo) && changed) slotNear++;
                if (!inLayer && !inHalo) {
                    if (slotted[i + 2] !== 0) slotStolen = Math.max(slotStolen, slotted[i + 2]);
                    else slotShift = Math.max(slotShift, Math.hypot((slotted[i] - slotRef[i]) * W2, (slotted[i + 1] - slotRef[i + 1]) * H2));
                }
            }
        }
        const slotLimit = slotAmp * H2 + 1;
        record('haze slots: nothing outside the capsule moves', slotOutside === 0, slotOutside);
        record('haze slots: pillar and cockpit-layer pixels are bit-identical', slotNear === 0, slotNear);
        record('haze slots: no world pixel takes a visible colour from them', slotStolen < 1 / 1024, slotStolen);
        record('haze slots: displacement at most the amplitude + 1 px, and some pixels move', slotShift <= slotLimit && slotShift > 0.3, JSON.stringify({ slotShift, slotLimit }));
        record('haze slots: every amplitude 0 is bit-identical to none', compare2(slotRef, draw2(slotView(0)), [0, 0, 1, 1]).differ === 0);
        }

        {
        // 16. The spray veil (car-ahead §6.3): sky above the horizon, a road
        //     below (distance from the eye height 0.95 m), τ growing with d.
        paint(`
            if (p.y > 0.5) { col = vec3(0.3, 0.45, 0.8); }
            else { float tanBelow = (1.0 - 2.0 * p.y) / ${camera2.projectionMatrix.elements[5].toFixed(6)}; depth = depthAt(0.95 / max(tanBelow, 1e-4)); col = vec3(0.25 + 0.5 * bars(p.x, 16.0)); }
        `);
        const sprayRef = draw2(baseView());
        const sprayView = (glowIntensity = 0) => {
            const view = baseView();
            // σ 0.03/m out to 20 m, a thinner tail beyond (a car 20 m ahead in spray).
            view.sprayTau = new Float32Array(16).map((_, k) => {
                const d = 1.5 * 100 ** (k / 15);
                return 0.03 * Math.min(d, 20) + 0.005 * Math.max(d - 20, 0);
            });
            view.sprayTop = 3;
            view.sprayColor = new THREE.Color(0.6, 0.6, 0.62);
            view.sprayGlow = new Float32Array([0.5, 0.45, glowIntensity, 0.03, 0, 0, 0, 0]);
            return view;
        };
        const sprayed = draw2(sprayView());
        const veilAt = (u, v) => {
            const i = (Math.floor(v * H2) * W2 + Math.floor(u * W2)) * 4;
            // The share of the way to the spray colour (blue channel: sky 0.8 → 0.62).
            return (sprayed[i + 2] - sprayRef[i + 2]) / (0.62 - sprayRef[i + 2]);
        };
        const nearHorizon = veilAt(0.5, 0.505);
        const highSky = veilAt(0.5, 0.95);
        record('spray veil: the sky just above the horizon is veiled, the sky high above the plume top stays readable',
            nearHorizon > 0.5 && highSky < 0.1 && highSky < 0.15 * nearHorizon, JSON.stringify({ nearHorizon, highSky }));
        const roadNear = (sprayed[(Math.floor(0.2 * H2) * W2 + 5) * 4 + 1] - sprayRef[(Math.floor(0.2 * H2) * W2 + 5) * 4 + 1]);
        record('spray veil: the road a few metres ahead is barely veiled', Math.abs(roadNear) < 0.05, roadNear);
        const glowFrame = draw2(sprayView(0.4));
        const glowAt = (frame, u, v) => frame[(Math.floor(v * H2) * W2 + Math.floor(u * W2)) * 4];
        const glowCentre = glowAt(glowFrame, 0.5, 0.45) - glowAt(sprayed, 0.5, 0.45);
        const glowAway = glowAt(glowFrame, 0.8, 0.45) - glowAt(sprayed, 0.8, 0.45);
        record('spray veil: the rain light glows red at its spot and fades away from it', Math.abs(glowCentre - 0.4) < 0.02 && glowAway < 1e-4, JSON.stringify({ glowCentre, glowAway }));
        const noSpray = baseView();
        noSpray.sprayTau = new Float32Array(16);
        record('spray veil: an all-zero table is bit-identical to no spray', compare2(sprayRef, draw2(noSpray), [0, 0, 1, 1]).differ === 0);
        }

        {
        // 17. Car wave 4 (W4-13, E31) in the grade: the road test and the halo
        //     mask, on the unpitched 640×360 frame: the eye 0.7 m above a
        //     striped road, the sky above the horizon, a car part above the
        //     road at 0.8 m, a halo bar at 0.4 m (in a half-resolution R8
        //     mask, as createOnboardCarMask draws it) and a mirror at 0.38 m.
        const focal2 = camera2.projectionMatrix.elements[5];
        const EYE_HEIGHT = 0.7;
        const roadDepthAt = (v) => EYE_HEIGHT / ((1 - 2 * v) / focal2);
        paint(`
            if (p.y > 0.5) { col = vec3(0.45, 0.6, 0.9) + 0.25 * bars(p.x + 0.3 * p.y, 14.0); }
            else { float tanBelow = (1.0 - 2.0 * p.y) / ${focal2.toFixed(6)}; depth = depthAt(${EYE_HEIGHT.toFixed(2)} / tanBelow); col = vec3(0.2 + 0.6 * bars(p.x, 40.0)); }
            if (inBox(p, vec4(0.40, 0.04, 0.60, 0.16))) { col = vec3(0.6, 0.1, 0.1) * (0.5 + 0.5 * bars(p.x, 60.0)); depth = depthAt(0.8); }
            if (inBox(p, vec4(0.30, 0.55, 0.33, 0.95))) { col = vec3(0.03); depth = depthAt(0.4); }
            if (inBox(p, vec4(0.70, 0.62, 0.80, 0.72))) { col = vec3(0.9, 0.85, 0.2) * (0.6 + 0.4 * bars(p.x, 80.0)); depth = depthAt(0.38); }
        `);
        const roadGround = new THREE.Matrix4().makeTranslation(0, -EYE_HEIGHT, 0);
        const drawMoving = (view) => {
            const u2 = grade2.uniforms;
            u2.uTime.value = 3.7;
            u2.uFrame.value = 17;
            camera2.updateMatrixWorld();
            updateGradeView(grade2, view);
            u2.uSpeed.value = view.speed ?? 0;
            grade2.render(renderer, out2, scene2);
            return readOut(out2, W2, H2);
        };
        const movingView = (extra) => Object.assign(baseView(), { velocity: new THREE.Vector3(0, 0, -80), speed: 1 }, extra);
        const still = drawMoving(baseView());
        const legacyMoving = drawMoving(movingView({}));
        const roadMoving = drawMoving(movingView({ ground: roadGround }));
        // The car box over the same frame: a P26-sized body whose eye is the
        // camera (body +Z = the view's forward), the car part and the bars inside it.
        const carBody = new THREE.Matrix4().makeRotationY(Math.PI).setPosition(0, -EYE_HEIGHT, -0.1);
        const carBounds = { min: [-0.805, 0, -2.3], max: [0.805, 0.982, 2.3] };
        const boxMoving = drawMoving(movingView({ ground: roadGround, carBody, carBounds }));
        const rigidFrom = GRADE_ONBOARD_RIGID[0];
        let nearRoad = 0;
        let nearRoadLegacy = 0;
        let nearRoadStreaked = 0;
        let nearRoadBox = 0;
        let carMoved = 0;
        let carMovedBox = 0;
        let skyMoved = 0;
        let skyMovedBox = 0;
        let farRoadDiffer = 0;
        for (let y = 0; y < H2; y++) {
            const v = (y + 0.5) / H2;
            for (let x = 0; x < W2; x++) {
                const uvx = (x + 0.5) / W2;
                const i = (y * W2 + x) * 4;
                const moved = (frame) => Math.abs(frame[i] - still[i]) + Math.abs(frame[i + 1] - still[i + 1]) + Math.abs(frame[i + 2] - still[i + 2]) > 1e-4;
                // Speed deepens the vignette beyond distance(uv, 0.5) = 0.55 (stage 4): compare inside it.
                if (Math.hypot(uvx - 0.5, v - 0.5) > 0.54) {
                    continue;
                }
                const inCar = uvx >= 0.40 && uvx <= 0.60 && v >= 0.04 && v <= 0.16;
                const nearCar = uvx >= 0.36 && uvx <= 0.64 && v <= 0.2;
                if (inCar) {
                    carMoved += moved(roadMoving) ? 1 : 0;
                    carMovedBox += moved(boxMoving) ? 1 : 0;
                } else if (v > 0.5) {
                    if (!(uvx >= 0.29 && uvx <= 0.34) && !(uvx >= 0.69 && uvx <= 0.81 && v >= 0.61 && v <= 0.73) && Math.abs(v - 0.5) > 0.02) {
                        skyMoved += moved(roadMoving) ? 1 : 0;
                        skyMovedBox += moved(boxMoving) ? 1 : 0;
                    }
                } else if (!nearCar && roadDepthAt(v) < rigidFrom && Math.hypot((uvx - 0.5) * W2 / H2, v - 0.5) > 0.4) {
                    nearRoad++;
                    nearRoadLegacy += moved(legacyMoving) ? 1 : 0;
                    nearRoadStreaked += moved(roadMoving) ? 1 : 0;
                    nearRoadBox += moved(boxMoving) ? 1 : 0;
                } else if (!nearCar && roadDepthAt(v) > GRADE_ONBOARD_RIGID[1] + 0.5) {
                    // Beyond the band the road test changes nothing.
                    farRoadDiffer += [0, 1, 2].some((c) => roadMoving[i + c] !== legacyMoving[i + c]) ? 1 : 0;
                }
            }
        }
        record('road test: the road nearer than the rigid band streaks with the ground frame (E31) and stays frozen without it',
            nearRoad > 1000 && nearRoadStreaked > 0.6 * nearRoad && nearRoadLegacy < 0.05 * nearRoad, JSON.stringify({ nearRoad, nearRoadStreaked, nearRoadLegacy }));
        record('road test: a car part above the road at 0.8 m stays bit-identical at speed', carMoved === 0, carMoved);
        record('road test: the sky never streaks; the road beyond the band is unchanged by the test', skyMoved === 0 && farRoadDiffer === 0, JSON.stringify({ skyMoved, farRoadDiffer }));
        record('road test: no ground frame is bit-identical to the pre-wave grade path', compare2(legacyMoving, drawMoving(movingView({ ground: null })), [0, 0, 1, 1]).differ === 0);
        record('car box: the car part inside the box stays bit-identical at speed, the near road streaks, the sky never moves',
            carMovedBox === 0 && nearRoadBox > 0.6 * nearRoad && skyMovedBox === 0, JSON.stringify({ carMovedBox, nearRoadBox, nearRoad, skyMovedBox }));
        record('car box: a car box off the onboard view (onboard false) changes nothing in the chase program',
            compare2(drawMoving(Object.assign(movingView({ ground: roadGround, carBody, carBounds }), { onboard: false })),
                drawMoving(Object.assign(movingView({}), { onboard: false })), [0, 0, 1, 1]).differ === 0);

        // The halo mask in the pilot's defocus (uCarMask): the masked bar blurs
        // over the sky, the mirror at 0.38 m stays sharp; without the mask the
        // 0.40–0.48 m depth ramp blurs the mirror too.
        const MW = W2 * ONBOARD_CAR_MASK.scale;
        const MH = H2 * ONBOARD_CAR_MASK.scale;
        const maskData = new Uint8Array(MW * MH);
        for (let y = 0; y < MH; y++) {
            for (let x = 0; x < MW; x++) {
                const mu = (x + 0.5) / MW;
                const mv = (y + 0.5) / MH;
                maskData[y * MW + x] = mu >= 0.30 && mu <= 0.33 && mv >= 0.55 && mv <= 0.95 ? 255 : 0;
            }
        }
        const maskTexture = new THREE.DataTexture(maskData, MW, MH, THREE.RedFormat, THREE.UnsignedByteType);
        maskTexture.magFilter = THREE.LinearFilter;
        maskTexture.minFilter = THREE.LinearFilter;
        maskTexture.needsUpdate = true;
        bindGradeInputs(grade2, { depthTexture: scene2.depthTexture, bloomPass: { renderTargetsHorizontal: [{ texture: blackBloom }] }, carMask: { texture: maskTexture } });
        const sharp = drawMoving(baseView());
        const defocusView = (carMask) => Object.assign(baseView(), { defocusPx: 6, carMask });
        const masked = drawMoving(defocusView(true));
        const fallback = drawMoving(defocusView(false));
        const changedIn = (frame, box) => {
            let n = 0;
            for (let y = Math.floor(box[1] * H2); y < Math.ceil(box[3] * H2); y++) {
                for (let x = Math.floor(box[0] * W2); x < Math.ceil(box[2] * W2); x++) {
                    const i = (y * W2 + x) * 4;
                    n += [0, 1, 2].some((c) => Math.abs(frame[i + c] - sharp[i + c]) > 1e-4) ? 1 : 0;
                }
            }
            return n;
        };
        const haloSpill = changedIn(masked, [0.27, 0.6, 0.36, 0.9]);
        const mirrorMasked = changedIn(masked, [0.69, 0.61, 0.81, 0.73]);
        const mirrorFallback = changedIn(fallback, [0.69, 0.61, 0.81, 0.73]);
        record('halo mask: the masked halo is the near field (blurred over the sky), the mirror inside its depths stays bit-identical',
            haloSpill > 200 && mirrorMasked === 0, JSON.stringify({ haloSpill, mirrorMasked }));
        record('halo mask: without the mask the depth ramp (0.40–0.48 m) blurs that mirror', mirrorFallback > 50, mirrorFallback);
        record('halo mask: drawn but not bound (uCarMask 0) is the depth fallback exactly', (() => {
            bindBloom2(blackBloom);
            return compare2(fallback, drawMoving(defocusView(true)), [0, 0, 1, 1]).differ === 0;
        })());
        maskTexture.dispose();
        }

        {
        // 18. The car mask on the P26 itself (W4-13): the shipped template's
        //     LOD0 body, halo, pillar and mirror glass over a road, from the R1
        //     eye, in a 4× MSAA HalfFloat target with a depth texture (the
        //     composer's scene target), the car in a lit-less physical paint
        //     (a program unlike the mask's).
        if (!P26_GPU) {
            record('car mask on the P26: the template', false, 'the P26 template did not load in Node');
        } else {
            const decode = (b64, Type) => {
                const bin = atob(b64);
                const bytes = new Uint8Array(bin.length);
                for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
                return new Type(bytes.buffer);
            };
            const geometries = {};
            for (const [name, part] of Object.entries(P26_GPU.parts)) {
                const geometry = new THREE.BufferGeometry();
                geometry.setAttribute('position', new THREE.BufferAttribute(decode(part.position, Float32Array), 3));
                geometry.setIndex(new THREE.BufferAttribute(decode(part.index, Uint32Array), 1));
                geometries[name] = geometry;
            }
            const checker = new THREE.DataTexture(new Uint8Array([40, 40, 40, 255, 220, 220, 220, 255, 220, 220, 220, 255, 40, 40, 40, 255]), 2, 2);
            checker.wrapS = THREE.RepeatWrapping;
            checker.wrapT = THREE.RepeatWrapping;
            checker.magFilter = THREE.NearestFilter;
            checker.repeat.set(4000, 4000);
            checker.needsUpdate = true;
            const roadGeometry = new THREE.PlaneGeometry(400, 400).rotateX(-Math.PI / 2);
            const paint3 = new THREE.MeshPhysicalMaterial({ color: 0x101820, emissive: 0x303844, clearcoat: 1 });
            const haloPaint = new THREE.MeshPhysicalMaterial({ color: 0x101010, emissive: 0x902020, clearcoat: 1 });
            // Walls 1.3 m either side of the centreline, 0–1 m high, a 10 cm checker
            // (hidden but for the wall check).
            const WALL_X = 1.3;
            const wallChecker = checker.clone();
            wallChecker.repeat.set(850, 10);
            wallChecker.needsUpdate = true;
            const wallGeometry = (side) => new THREE.PlaneGeometry(85, 1).rotateY(-side * Math.PI / 2).translate(side * WALL_X, 0.5, 37.5);
            const ids = { road: 1, body: 2, halo: 3, halo_pillar: 4, mirror_glass: 5, wall: 6 };
            const buildScene = (idMode) => {
                const scene = new THREE.Scene();
                const material = (name, fallback) => (idMode ? new THREE.MeshBasicMaterial({ color: new THREE.Color(ids[name] / 8, 0, 0), side: THREE.DoubleSide }) : fallback);
                const road = new THREE.Mesh(roadGeometry, material('road', new THREE.MeshBasicMaterial({ map: checker })));
                const wall = new THREE.Group();
                for (const side of [-1, 1]) {
                    wall.add(new THREE.Mesh(wallGeometry(side), material('wall', new THREE.MeshBasicMaterial({ map: wallChecker, side: THREE.DoubleSide }))));
                }
                wall.visible = false;
                const meshes = { road, wall };
                scene.add(road, wall);
                for (const name of ['body', 'halo', 'halo_pillar', 'mirror_glass']) {
                    const fallback = name === 'mirror_glass' ? new THREE.MeshBasicMaterial({ color: 0xe0d060 }) : name.startsWith('halo') ? haloPaint : paint3;
                    meshes[name] = new THREE.Mesh(geometries[name], material(name, fallback));
                    scene.add(meshes[name]);
                }
                return { scene, meshes };
            };
            const real = buildScene(false);
            const idScene = buildScene(true);
            const mask = createOnboardCarMask();
            mask.setMeshes({ halo: real.meshes.halo, haloPillar: real.meshes.halo_pillar, body: real.meshes.body });
            const W3 = 480;
            for (const view of P26_GPU.views) {
                const H3 = Math.round(W3 / view.aspect);
                const camera3 = new THREE.PerspectiveCamera(view.fovV, view.aspect, NEAR, 2200);
                camera3.position.fromArray(view.position);
                camera3.quaternion.fromArray(view.quaternion);
                camera3.updateMatrixWorld();
                camera3.updateProjectionMatrix();
                const msaa = new THREE.WebGLRenderTarget(W3, H3, { type: THREE.HalfFloatType, samples: 4, depthTexture: new THREE.DepthTexture(W3, H3) });
                mask.pass.setSize(W3, H3);
                const MW3 = mask.target.width;
                const MH3 = mask.target.height;
                const idTarget = new THREE.WebGLRenderTarget(MW3, MH3, { type: THREE.FloatType });
                const copyTarget = new THREE.WebGLRenderTarget(MW3, MH3, { type: THREE.FloatType, depthBuffer: false });
                const copy = new FullScreenQuad(new THREE.ShaderMaterial({
                    uniforms: { tMask: { value: mask.texture } },
                    vertexShader: 'varying vec2 vUv; void main() { vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }',
                    fragmentShader: 'uniform sampler2D tMask; varying vec2 vUv; void main() { gl_FragColor = vec4(texture2D(tMask, vUv).r); }',
                    depthTest: false,
                    depthWrite: false,
                }));
                const drawScene = () => {
                    renderer.setRenderTarget(msaa);
                    renderer.setClearColor(new THREE.Color(0.5, 0.7, 1.0), 1);
                    renderer.clear(true, true, true);
                    renderer.render(real.scene, camera3);
                };
                // The composer's order: the scene, then the mask pass (it reads the world matrices the scene render left).
                const drawMask = () => {
                    drawScene();
                    const drawn = mask.update(camera3, true);
                    mask.pass.render(renderer);
                    renderer.setRenderTarget(copyTarget);
                    copy.render(renderer);
                    return { drawn, pixels: readOut(copyTarget, MW3, MH3) };
                };
                const drawIds = () => {
                    renderer.setRenderTarget(idTarget);
                    renderer.setClearColor(0x000000, 1);
                    renderer.clear(true, true, true);
                    renderer.render(idScene.scene, camera3);
                    return readOut(idTarget, MW3, MH3);
                };
                const interiorOf = (pixels) => {
                    const at = (x, y) => Math.round(pixels[(y * MW3 + x) * 4] * 8);
                    return (x, y) => {
                        const id = at(x, y);
                        return x > 0 && y > 0 && x < MW3 - 1 && y < MH3 - 1 && at(x - 1, y) === id && at(x + 1, y) === id && at(x, y - 1) === id && at(x, y + 1) === id ? id : -1;
                    };
                };
                const markStats = (frame, interior) => {
                    const stats = { halo: 0, haloMarked: 0, pillar: 0, pillarMarked: 0, other: 0, otherMarked: 0, bodyMarked: 0 };
                    for (let y = 0; y < MH3; y++) {
                        for (let x = 0; x < MW3; x++) {
                            const id = interior(x, y);
                            if (id < 0) continue;
                            const coverage = frame[(y * MW3 + x) * 4];
                            if (id === ids.halo) { stats.halo++; stats.haloMarked += coverage > 0.99 ? 1 : 0; }
                            else if (id === ids.halo_pillar) { stats.pillar++; stats.pillarMarked += coverage > 0.99 ? 1 : 0; }
                            else {
                                stats.other++;
                                stats.otherMarked += coverage > 0.01 ? 1 : 0;
                                stats.bodyMarked += coverage > 0.01 && id === ids.body ? 1 : 0;
                            }
                        }
                    }
                    return stats;
                };
                const idPixels = drawIds();
                const interior = interiorOf(idPixels);
                const first = drawMask();
                const marked = markStats(first.pixels, interior);
                // Undepth-tested by design: where the hoop's legs and the pillar's foot run into the
                // body (0.5 % of the halo's projection on the template) the body counts as halo.
                record(`car mask on the P26 (${view.name}): every interior halo and pillar texel is in the mask; only body texels at their roots besides`,
                    first.drawn && marked.halo > 100 && marked.haloMarked >= 0.995 * marked.halo && marked.pillar > 5 && marked.pillarMarked >= 0.995 * marked.pillar
                        && marked.otherMarked === marked.bodyMarked && marked.bodyMarked <= 0.02 * (marked.halo + marked.pillar),
                    JSON.stringify(marked));
                // The pillar's ghost writes no depth: not in the mask. What shows through
                // it (the ID render without the pillar) is masked only where it is hoop.
                const pillarPaint = real.meshes.halo_pillar.material;
                real.meshes.halo_pillar.material = new THREE.MeshBasicMaterial({ color: 0x902020, transparent: true, opacity: 0.35, depthWrite: false });
                idScene.meshes.halo_pillar.visible = false;
                const ghostIds = drawIds();
                idScene.meshes.halo_pillar.visible = true;
                const ghostFrame = drawMask();
                const ghost = markStats(ghostFrame.pixels, interiorOf(ghostIds));
                record(`car mask on the P26 (${view.name}): the pillar's ghost is not in the mask, the hoop still is`,
                    ghostFrame.drawn && mask.meshes[1].visible === false && ghost.pillar === 0 && ghost.haloMarked >= 0.995 * ghost.halo
                        && ghost.otherMarked === ghost.bodyMarked, JSON.stringify(ghost));
                real.meshes.halo_pillar.material.dispose();
                real.meshes.halo_pillar.material = pillarPaint;

                // The grade on this frame: rigid car, world road (the road test),
                // the masked halo the near field and the mirrors sharp.
                drawMask();
                // A full-resolution ID frame for the grade's classes.
                const idFullTarget = new THREE.WebGLRenderTarget(W3, H3, { type: THREE.FloatType });
                renderer.setRenderTarget(idFullTarget);
                renderer.setClearColor(0x000000, 1);
                renderer.clear(true, true, true);
                renderer.render(idScene.scene, camera3);
                const idFull = readOut(idFullTarget, W3, H3);
                const idAtFull = (x, y) => Math.round(idFull[(y * W3 + x) * 4] * 8);
                const interiorFull = (x, y) => {
                    const id = idAtFull(x, y);
                    return x > 0 && y > 0 && x < W3 - 1 && y < H3 - 1 && idAtFull(x - 1, y) === id && idAtFull(x + 1, y) === id && idAtFull(x, y - 1) === id && idAtFull(x, y + 1) === id ? id : -1;
                };
                const grade3 = createGradePass({ aspect: view.aspect, carAhead: true });
                setGrade(grade3, { sat: 1, warm: [1, 1, 1], lift: [0, 0, 0], splitHigh: [0, 0, 0], contrast: 1, vignette: 0, grain: 0, aberration: 0 });
                grade3.linkNow(renderer, msaa);
                bindGradeInputs(grade3, { depthTexture: msaa.depthTexture, bloomPass: { renderTargetsHorizontal: [{ texture: blackBloom }] }, carMask: mask });
                const out3 = new THREE.WebGLRenderTarget(W3, H3, { type: THREE.FloatType, depthBuffer: false });
                const draw3 = (extra, speed = 0) => {
                    const u3 = grade3.uniforms;
                    u3.uTime.value = 3.7;
                    u3.uFrame.value = 17;
                    updateGradeView(grade3, Object.assign(baseView(), { camera: camera3, pitch: view.pitch }, extra));
                    u3.uSpeed.value = speed;
                    grade3.render(renderer, out3, msaa);
                    return readOut(out3, W3, H3);
                };
                const rest = draw3({});
                // The car drives forward (+Z in its frame), the eye with it. The
                // body frame is the world's (the car at the origin, the road its
                // XZ plane): the ground frame and the body matrix are identities.
                const forward = new THREE.Vector3(0, 0, 80);
                const identity = new THREE.Matrix4();
                const moving = (extra) => draw3(Object.assign({ velocity: forward, carMask: true }, extra), 1);
                const withBox = moving({ ground: identity, carBody: identity, carBounds: P26_GPU.bounds });
                const withRoad = moving({ ground: identity });
                const withoutRoad = moving({ ground: null });
                const dir = new THREE.Vector3();
                const fy3 = camera3.projectionMatrix.elements[5];
                const fx3 = camera3.projectionMatrix.elements[0];
                // Per pixel: the view distance of the road plane and of the walls (rows bottom-up, as read back).
                const roadDepth = new Float64Array(W3 * H3);
                const wallDepth = new Float64Array(W3 * H3);
                for (let y = 0; y < H3; y++) {
                    for (let x = 0; x < W3; x++) {
                        dir.set(((x + 0.5) / W3 * 2 - 1) / fx3, ((y + 0.5) / H3 * 2 - 1) / fy3, -1).applyQuaternion(camera3.quaternion);
                        roadDepth[y * W3 + x] = dir.y < 0 ? -camera3.position.y / dir.y : Infinity;
                        const t = ((dir.x < 0 ? -WALL_X : WALL_X) - camera3.position.x) / dir.x;
                        wallDepth[y * W3 + x] = t > 0 ? t : Infinity;
                    }
                }
                let near = 0;
                let nearStreaked = 0;
                let nearStreakedBox = 0;
                let nearFrozen = 0;
                let carMoved3 = 0;
                let carMovedBox = 0;
                for (let y = 0; y < H3; y++) {
                    for (let x = 0; x < W3; x++) {
                        const id = interiorFull(x, y);
                        const i = (y * W3 + x) * 4;
                        const differs = (frame) => [0, 1, 2].some((c) => Math.abs(frame[i + c] - rest[i + c]) > 1e-4);
                        if (id === ids.road && roadDepth[y * W3 + x] < GRADE_ONBOARD_RIGID[0]) {
                            near++;
                            nearStreaked += differs(withRoad) ? 1 : 0;
                            nearStreakedBox += differs(withBox) ? 1 : 0;
                            nearFrozen += differs(withoutRoad) ? 0 : 1;
                        } else if (id === ids.body || id === ids.mirror_glass || id === ids.halo || id === ids.halo_pillar) {
                            carMoved3 += differs(withRoad) ? 1 : 0;
                            carMovedBox += differs(withBox) ? 1 : 0;
                        }
                    }
                }
                let roadIds = 0;
                let roadMin = Infinity;
                for (let k = 0; k < W3 * H3; k++) {
                    if (idAtFull(k % W3, Math.floor(k / W3)) === ids.road) { roadIds++; roadMin = Math.min(roadMin, roadDepth[k]); }
                }
                record(`P26 frame (${view.name}): the road nearer than the band streaks with the car box and with the band's road test, the car stays bit-identical in both`,
                    near > 0 && nearStreaked > 0.5 * near && nearStreakedBox > 0.5 * near && carMoved3 === 0 && carMovedBox === 0,
                    JSON.stringify({ near, nearStreaked, nearStreakedBox, nearFrozenWithoutRoad: nearFrozen, carMoved3, carMovedBox, roadIds, roadMin }));

                // Walls 1.3 m beside the car (review of the wave-4 post): with the
                // car box the near wall streaks like the road; the depth band
                // alone (no car box) keeps it frozen; the car never moves.
                real.meshes.wall.visible = true;
                idScene.meshes.wall.visible = true;
                drawMask();
                renderer.setRenderTarget(idFullTarget);
                renderer.setClearColor(0x000000, 1);
                renderer.clear(true, true, true);
                renderer.render(idScene.scene, camera3);
                const idWall = readOut(idFullTarget, W3, H3);
                const wallIdAt = (x, y) => Math.round(idWall[(y * W3 + x) * 4] * 8);
                const wallInterior = (x, y) => {
                    const id = wallIdAt(x, y);
                    return x > 0 && y > 0 && x < W3 - 1 && y < H3 - 1 && wallIdAt(x - 1, y) === id && wallIdAt(x + 1, y) === id && wallIdAt(x, y - 1) === id && wallIdAt(x, y + 1) === id ? id : -1;
                };
                const restWall = draw3({});
                const wallBox = moving({ ground: identity, carBody: identity, carBounds: P26_GPU.bounds });
                const wallBand = moving({ ground: identity });
                const walls = { near: 0, streakedBox: 0, frozenBand: 0, nearest: Infinity, carMoved: 0 };
                for (let y = 0; y < H3; y++) {
                    for (let x = 0; x < W3; x++) {
                        const id = wallInterior(x, y);
                        const i = (y * W3 + x) * 4;
                        const differs = (frame) => [0, 1, 2].some((c) => Math.abs(frame[i + c] - restWall[i + c]) > 1e-4);
                        if (id === ids.wall && wallDepth[y * W3 + x] < GRADE_ONBOARD_RIGID[1]) {
                            walls.near++;
                            walls.nearest = Math.min(walls.nearest, wallDepth[y * W3 + x]);
                            walls.streakedBox += differs(wallBox) ? 1 : 0;
                            walls.frozenBand += differs(wallBand) ? 0 : 1;
                        } else if (id === ids.body || id === ids.mirror_glass || id === ids.halo || id === ids.halo_pillar) {
                            walls.carMoved += differs(wallBox) ? 1 : 0;
                        }
                    }
                }
                record(`P26 frame (${view.name}) with walls ${WALL_X} m beside the car: the wall nearer than the band's end streaks with the car box (the depth band alone kept it frozen), the car stays bit-identical`,
                    walls.near > 200 && walls.streakedBox > 0.6 * walls.near && walls.frozenBand > 0.3 * walls.near && walls.carMoved === 0, JSON.stringify(walls));
                real.meshes.wall.visible = false;
                idScene.meshes.wall.visible = false;
                drawMask();

                // Near field: with the mask the mirror glass is never defocused; the hoop is.
                const defocused = draw3({ defocusPx: 6, carMask: true, variant: 'onboard' });
                const fallbackDefocus = draw3({ defocusPx: 6, carMask: false, variant: 'onboard' });
                // Where the depth fallback's region is 0 (under its 6° floor, or in its side bands):
                // the pillar's foot and the hoop's sides at the frame edges blur only through the mask.
                const fallbackFloorY = 0.5 - 0.5 * Math.tan(DEFOCUS_FLOOR_ANGLE - view.pitch) * fy3;
                let mirrorChanged = 0;
                let haloChanged = 0;
                // The zone: the halo's pixels there, and every pixel the defocus changed there
                // (a uniform surface changes only along its blurred edges and in its spill).
                const edges = { halo: 0, changedMask: 0, haloChangedMask: 0, changedFallback: 0 };
                for (let y = 0; y < H3; y++) {
                    for (let x = 0; x < W3; x++) {
                        const i = (y * W3 + x) * 4;
                        const differs = (frame) => [0, 1, 2].some((c) => Math.abs(frame[i + c] - rest[i + c]) > 1e-4);
                        const id = idAtFull(x, y);
                        if (interiorFull(x, y) === ids.mirror_glass) mirrorChanged += differs(defocused) ? 1 : 0;
                        if ((id === ids.halo || id === ids.halo_pillar) && differs(defocused)) haloChanged++;
                        const uvx = (x + 0.5) / W3;
                        const uvy = (y + 0.5) / H3;
                        if (uvx <= 0.08 || uvx >= 0.92 || uvy <= fallbackFloorY) {
                            const halo = id === ids.halo || id === ids.halo_pillar;
                            edges.halo += halo ? 1 : 0;
                            edges.changedMask += differs(defocused) ? 1 : 0;
                            edges.haloChangedMask += halo && differs(defocused) ? 1 : 0;
                            edges.changedFallback += differs(fallbackDefocus) ? 1 : 0;
                        }
                    }
                }
                record(`P26 frame (${view.name}): with the mask the halo blurs and the mirror glass stays sharp`,
                    haloChanged > 50 && mirrorChanged === 0, JSON.stringify({ haloChanged, mirrorChanged }));
                record(`P26 frame (${view.name}): the halo outside the depth fallback's region (the pillar's foot, the hoop's sides at the frame edges) blurs with the mask and stays sharp without it`,
                    edges.halo > 200 && edges.haloChangedMask > 100 && edges.changedMask > edges.haloChangedMask && edges.changedFallback === 0, JSON.stringify(edges));
                grade3.dispose();
                out3.dispose();
                msaa.depthTexture.dispose();
                msaa.dispose();
                idTarget.dispose();
                idFullTarget.dispose();
                copyTarget.dispose();
                copy.dispose();
            }
            mask.dispose();
        }
        }

        const programs = renderer.info.programs ?? [];
        const broken = programs.filter((program) => program.diagnostics && program.diagnostics.runnable === false);
        record('every program compiled and linked', broken.length === 0, broken.map((p) => p.name).join(', '));
        grade.dispose();
        grade2.dispose();
        legacy.dispose();
    } catch (error) {
        results.errors.push(String(error && error.stack || error));
    }
    report.textContent = btoa(unescape(encodeURIComponent(JSON.stringify(results))));
}

/** The browser module: its imports, then gpuHarness's own source, run once. */
const HARNESS_MODULE = [
    "import * as THREE from 'three';",
    "import { FullScreenQuad } from 'three/addons/postprocessing/Pass.js';",
    "import { ShaderPass } from 'three/addons/postprocessing/ShaderPass.js';",
    "import { CopyShader } from 'three/addons/shaders/CopyShader.js';",
    "import { DEFOCUS_FLOOR_ANGLE, FLARE, GRADE_ONBOARD, ONBOARD_CAR_MASK, SHUTTER, VISOR_GRADE, bindGradeInputs, createGradePass, createLensGhostPass, createOnboardCarMask, setGrade, updateGradeView } from '/game/postfx.js';",
    "import { P26_GPU } from '/p26-parts.js';",
    "const GRADE_ONBOARD_RIGID = GRADE_ONBOARD.rigidDepth;",
    "import { createLensExposure, lensExposure, lensVeilTarget, lensVisibilityStep } from '/game/lensFlare.js';",
    "import { createOnboardPostView, jelloUniform, onboardPostView } from '/game/onboardPostView.js';",
    "import { createUltraGtaoPass } from '/game/ultraPostfx.js';",
    "import { getNoiseTexture } from '/game/noiseTex.js';",
    "import { rasterizeWater } from '/game/visor.js';",
    "import { LEGACY_GRADE_SHADER, ONBOARD_LEGACY_FRAGMENT } from '/legacy.js';",
    `(${gpuHarness.toString()})();`,
].join('\n');

const HARNESS_HTML = `<!doctype html>
<html><head><meta charset="utf-8">
<script type="importmap">{"imports":{"three":"/three/build/three.module.js","three/addons/":"/three/examples/jsm/"}}</script>
</head><body><pre id="result">pending</pre><script type="module" src="/harness.js"></script></body></html>`;

const MOUNTS = [
    ['/three/', join(ROOT, 'node_modules', 'three')],
    ['/game/', join(ROOT, 'resources', 'js', 'game')],
];
const MEMORY = new Map([
    ['/harness.html', ['text/html', HARNESS_HTML]],
    ['/harness.js', ['text/javascript', HARNESS_MODULE]],
    ['/legacy.js', ['text/javascript', LEGACY_MODULE]],
    ['/p26-parts.js', ['text/javascript', p26GpuModule()]],
]);

/**
 * The P26 parts and the R1 views for GPU check 18 as a module (the harness
 * stays synchronous: no fetch of the GLB in the page): the template's LOD0
 * body, halo, pillar and mirror glass, positions and indices as base64, its
 * bounds (the car box) and two onboard cameras. P26_GPU = null when the
 * template did not load.
 *
 * @returns {string}
 */
function p26GpuModule() {
    if (ONBOARD_P26.error) {
        return 'export const P26_GPU = null;';
    }
    const lod0 = ONBOARD_P26.template.geometries.lod0;
    const b64 = (array) => Buffer.from(array.buffer, array.byteOffset, array.byteLength).toString('base64');
    const parts = {};
    for (const name of ['body', 'halo', 'halo_pillar', 'mirror_glass']) {
        const geometry = lod0[name];
        parts[name] = {
            position: b64(Float32Array.from(geometry.attributes.position.array)),
            index: b64(Uint32Array.from(geometry.index.array)),
        };
    }
    const views = [
        { name: '16:9 90° yaw 0', aspect: 16 / 9, fovH: 90, horPlus: false, yaw: 0 },
        { name: '21:9 105° yaw −15°', aspect: 21 / 9, fovH: 105, horPlus: true, yaw: -CHASE_TUNING.onboardMaxYaw },
    ].map((view) => {
        const camera = onboardP26Camera(view);
        return {
            name: view.name,
            aspect: view.aspect,
            fovV: camera.fov,
            pitch: CHASE_TUNING.onboardPitch,
            position: camera.position.toArray(),
            quaternion: camera.quaternion.toArray(),
        };
    });
    return `export const P26_GPU = ${JSON.stringify({ parts, views, bounds: boundsOf(ONBOARD_P26.template) })};`;
}

/** Read-only static server for the harness: two mounted folders plus the generated files. */
function startServer() {
    const server = createServer((request, response) => {
        const path = decodeURIComponent(new URL(request.url, 'http://127.0.0.1').pathname);
        if (MEMORY.has(path)) {
            const [type, body] = MEMORY.get(path);
            response.writeHead(200, { 'content-type': type });
            response.end(body);
            return;
        }
        for (const [prefix, folder] of MOUNTS) {
            if (!path.startsWith(prefix)) {
                continue;
            }
            const file = normalize(join(folder, path.slice(prefix.length)));
            if (!file.startsWith(folder + sep) || !existsSync(file)) {
                break;
            }
            const type = extname(file) === '.js' ? 'text/javascript' : 'application/octet-stream';
            response.writeHead(200, { 'content-type': type });
            response.end(readFileSync(file));
            return;
        }
        response.writeHead(404);
        response.end();
    });

    return new Promise((ready) => server.listen(0, '127.0.0.1', () => ready(server)));
}

/**
 * @param {string} browser
 * @param {string} url
 * @returns {Promise<string>} The DOM Chromium dumped
 */
function dumpDom(browser, url) {
    const profile = mkdtempSync(join(tmpdir(), 'padok-post-'));
    const child = spawn(browser, [
        '--headless=new',
        '--disable-gpu',
        '--use-angle=swiftshader',
        '--enable-unsafe-swiftshader',
        '--no-first-run',
        '--no-default-browser-check',
        '--disable-extensions',
        `--user-data-dir=${profile}`,
        '--dump-dom',
        url,
    ], { stdio: ['ignore', 'pipe', 'ignore'] });
    let output = '';
    child.stdout.on('data', (chunk) => {
        output += chunk;
    });

    return new Promise((done, fail) => {
        const timer = setTimeout(() => {
            child.kill();
            fail(new Error(`headless Chromium timed out after ${GPU_TIMEOUT_S} s (PADOK_GPU_TIMEOUT_S raises it on a loaded machine)`));
        }, GPU_TIMEOUT_S * 1000);
        child.on('error', fail);
        child.on('close', () => {
            clearTimeout(timer);
            rmSync(profile, { recursive: true, force: true });
            done(output);
        });
    });
}

/** The headless Chromium run's limit (s): PADOK_GPU_TIMEOUT_S, else 420 (a loaded machine may need more). */
const GPU_TIMEOUT_S = gpuTimeoutSeconds(420);

/**
 * @param {number} fallback seconds
 * @returns {number}
 */
function gpuTimeoutSeconds(fallback) {
    const value = Number(process.env.PADOK_GPU_TIMEOUT_S);

    return Number.isFinite(value) && value > 0 ? value : fallback;
}

async function gpuChecks() {
    if (args.has('--no-gpu')) {
        console.log('GPU checks skipped (--no-gpu).');
        return 0;
    }
    const browser = findChromium();
    if (!browser) {
        assert.ok(!args.has('--gpu'), 'no Chromium found for --gpu (set PADOK_CHROME)');
        console.log('GPU checks skipped: no Chromium found (set PADOK_CHROME).');
        return 0;
    }
    const server = await startServer();
    try {
        const { port } = server.address();
        const dom = await dumpDom(browser, `http://127.0.0.1:${port}/harness.html`);
        const match = /<pre id="result">([^<]*)<\/pre>/.exec(dom);
        assert.ok(match && match[1] !== 'pending', 'the GPU harness did not report (module failed to load?)');
        const results = JSON.parse(Buffer.from(match[1], 'base64').toString('utf8'));
        let passed = 0;
        for (const { name, ok, detail } of results.checks) {
            if (ok) {
                passed++;
                console.log(`OK gpu: ${name}${args.has('--verbose') ? ` ${detail}` : ''}`);
            } else {
                console.error(`FAIL gpu: ${name} ${detail}`);
            }
        }
        for (const error of results.errors) {
            console.error(`GPU error: ${error}`);
        }
        assert.equal(results.errors.length, 0, 'the GPU harness logged errors');
        assert.ok(results.checks.length >= 70, `only ${results.checks.length} GPU checks ran`);
        assert.equal(passed, results.checks.length, 'GPU checks failed');

        return passed;
    } finally {
        server.close();
    }
}

const gpuPassed = await gpuChecks();
console.log(`${checks} cockpit post checks passed${gpuPassed ? ` + ${gpuPassed} on the GPU (SwiftShader)` : ''}.`);
