/**
 * Post-processing на десктоп: „broadcast" грейд + ефекти в ЕДИН fullscreen
 * проход върху линейния HDR буфер на composer-а, ПРЕДИ OutputPass (tone
 * mapping + sRGB). Телефонът няма composer (виж Game.js) — там няма и грейд.
 *
 * Всичко е uniform, за да го пълнят другите пакети без нов шейдър:
 *   - atmosphere задава грейда по писта (circuit.look.grade → setGrade);
 *   - car-model пълни uHaze (x, y, радиус, амплитуда — в UV на екрана) за
 *     трептенето над ауспуха;
 *   - Game.js пълни uSpeed/uCenter/uTime/uFrame/uAspect всеки кадър, а
 *     HUD-ът гаси motion blur/зърно през Game.setQuality.
 * Стойностите по подразбиране възпроизвеждат днешната картина 1:1 при
 * uSpeed = 0 (без размазване, без аберация, дитърът е под прага на окото).
 *
 * Ред на операциите във фрагмента:
 *   1. heat haze — UV трептене около uHaze.xy със шум от tNoise;
 *   2. радиален speed blur: 8 tap-а от uCenter навън, маска ∝ uSpeed², плюс
 *      хроматична аберация R/B по същата посока — само в размазаната зона,
 *      т.е. при покой пикселът се чете веднъж, без аберация;
 *   3. контраст около средно сиво (0.18 в линейно пространство — не 0.5,
 *      което линейно е почти бяло), наситеност по luma, топъл баланс
 *      (uWarm), повдигане на сенките (uLift), тониране на светлините
 *      (uSplitHigh, мултипликативно — не мести черното);
 *   4. винетка, по-плътна със скоростта;
 *   5. дитър ±½ LSB на ИЗХОДА. Проходът е преди sRGB кодирането, чийто
 *      наклон в сенките е ~6× по-стръмен от този в средните тонове —
 *      константен дитър в линейно пространство би бил или зърно в нощното
 *      небе, или нищо срещу бандинга на дневното. Амплитудата се
 *      компенсира по luma (обратната производна на sRGB: ∝ L^0.58).
 *
 * Onboard (driver's-eye) finish — uOnboard > 0 selects one of four onboard
 * program variants that replace stage 2 and add the helmet's own layers
 * between stages 2 and 3. The chase/TV variant is the code above, untouched in
 * source and in cost without PADOK_LENS_VEIL (the selftest pins that variant
 * to the pre-onboard source and compares it on the GPU). Every variant
 * compiles by the pass's first frame (GradePass: without
 * KHR_parallel_shader_compile all link then; with it only the chase program
 * does and the rest link in the background while a drawable finish stands in
 * — compileGradePrograms lets a loading screen wait for all of them without
 * blocking), plus the 1×1 lens visibility pass and the lens source:
 *
 *   {PADOK_ONBOARD}                                pilot („Като пилот“)
 *   {PADOK_ONBOARD, PADOK_VISOR_WET}               pilot, water on the visor
 *   {PADOK_ONBOARD, PADOK_BROADCAST, PADOK_LENS_VEIL}  broadcast („Като по телевизията“)
 *   {PADOK_ONBOARD, PADOK_BROADCAST, PADOK_VISOR_WET, PADOK_LENS_VEIL}
 *   {} or {PADOK_LENS_VEIL}                        chase/TV (the veil with visualsV2)
 *
 * With visualsV2 every onboard finish also carries PADOK_CAR_AHEAD (D2's
 * rigid car boxes, the plume slots, the spray veil: raceLife feeds them only
 * then), so a pass still links one program per finish.
 *
 * Onboard stage order (camera-modes spec, POSTFX PROGRAM STRUCTURE):
 *   1.  uv + the car heat haze (stage 1, shared);
 *   1c. heat haze above the car ahead (car spec F8, uHazeCar*): a noise
 *       offset inside the target's ellipse, world pixels at its depth only,
 *       dropped when the displaced sample lands on anything nearer (second
 *       depth check) or on a cockpit layer; with the ultra U2 plume slots
 *       (rivalHaze, uHazeSeg/Shape/Noise[4]) the same guards over up to four
 *       plume capsules from the cars ahead, F8 then standing down;
 *   1d. rolling-shutter "jello" (broadcast, T4): a per-row sideways sine
 *       while the head takes a big kerb strike; the middle row never moves;
 *   2'. pilot: near-field defocus + depth-aware flow blur (below);
 *       broadcast: shutter blur by camera reprojection (T7), no defocus;
 *       in both, the cars that move with the eye (D2: raceLife's rigid car
 *       boxes, tested against each pixel's view position from depth; rigid
 *       sparks by alpha) stay sharp: rigidKeep() scales the world weight;
 *   +   spray veil (car-ahead §6.3): 1 − e^−τ(d) towards the lit spray,
 *       capped at the plume top, and the rain lights' steady glow in it;
 *   +   dry visor (visor spec F2, F5): the outer film's dirt absorbs and
 *       veils the view, gravel specks, and during a tear-off the old film
 *       slides left with a thin prism edge;
 *   +   wet visor (F7, F10; wet variants only): water beads act as tiny
 *       inverted lenses, trails, a total-internal-reflection rim, spray mist
 *       and breath fog low on the visor;
 *   +   glint: bloom × (inner smudge · uInnerGlint + outer dirt + drop glint);
 *   +   helmet brow (F9): a soft dark band along the top edge;
 *   +   veiling glare and sun ghosts (broadcast, T6 re-aimed by ultra D3):
 *       the lens model (lensFlare.js) sets the veil in and out of frame,
 *       the lens visibility pass (depth taps over the disc) gates it and the
 *       ghosts; the chase/TV program gets the veil under PADOK_LENS_VEIL
 *       (visualsV2) and the TV its ghosts in createLensGhostPass;
 *   3–5 byte-identical in every variant (the selftest asserts it).
 *
 *   1b. near-field defocus (uDefocusPx > 0): the eye focuses ~50 m ahead
 *       through a 3 mm pupil, so the halo 0.09–0.5 m away is soft. Only
 *       geometry closer than uNearField counts as near: the mirrors and
 *       front tyres (0.9 m and beyond), which the raised eye exists to show,
 *       stay crisp although a real eye would blur them by ~1.3 px too. A
 *       12-tap scatter-as-gather lets the blurred edge spill over what lies
 *       behind instead of blurring only inward; far pixels stay sharp.
 *   2'. depth-aware speed blur: optic flow of a forward-moving eye is ∝ r/Z,
 *       so the same radial taps, centred on the heading (uFlowCenter), are
 *       scaled by uFlowDepth.x / Z. The sky stays still, near barriers
 *       streak, and whatever moves with the eye (the car inside its box,
 *       the cockpit by coverage) stays sharp. Every tap is weighted by its own
 *       "world" factor, so the dark chassis never bleeds into the streaks.
 *       It streams the world under a faint defocus spill too, so a blurred
 *       edge leaves no frozen ring in the road. No chromatic split onboard.
 *
 * Inputs and their contracts:
 *   - tDepth: the scene target's resolved DepthTexture (bindGradeInputs).
 *     Onboard stages switch themselves off without it (updateGradeView), and
 *     for any draw into the framebuffer that texture is attached to
 *     (GradePass.render: Ultra's GTAO swap on WEBGL_multisampled_render_to_
 *     texture) — sampling it there is a feedback loop WebGL rejects. Such a
 *     frame draws the chase program and sets pass.onboardFallback, so the
 *     visor overlay (visorOverlay.js) draws the visor instead.
 *   - Scene alpha is a cockpit COVERAGE mask. The world never lowers it
 *     (opaque writes 1; Normal/Additive blending keep dst alpha ≥ its value;
 *     the alpha-to-coverage fence resolves to ≥ 0.75). Camera-space cockpit
 *     layers lower it with CustomBlending, colour as NormalBlending and alpha
 *     (blendSrcAlpha, blendDstAlpha) = (ZeroFactor, OneMinusSrcAlphaFactor):
 *     coverage then follows opacity, an opaque layer writes 0 and a fading
 *     glow or fringe marks only as much as it hides. (ZeroFactor, ZeroFactor)
 *     also works but marks the world under a fragment's whole footprint,
 *     alpha-0 fringe included, as cockpit. Covered pixels count as rigid even
 *     over far depth: never streaked, defocused or given AO. Bloom must not
 *     add to alpha for that to hold: preserveSceneAlpha(bloomPass). Without
 *     the mask alpha is ≥ 1 everywhere and the depth test alone decides.
 *     The visor sits in front of everything: its dirt and water ignore
 *     coverage (visor spec V3).
 *   - Alpha above 1 (D2, composer tiers): additive layers lift it by at most
 *     ~1 per full layer, so they keep streaking; the spark pool writes
 *     a = 1 + SPARK_RIGID_ALPHA · rigidity (CustomBlending into the RGBA16F
 *     target), which rigidKeep() reads as "moves with the eye", so the post
 *     blur does not streak sparks the particle shader already streaked.
 *   - tCarMask (car spec D3, errata E31; bindGradeInputs carMask): the
 *     player's halo hoop and pillar as coverage in R at half resolution
 *     (createOnboardCarMask). While it was drawn this frame (uCarMask) the
 *     pilot's near-field defocus takes THAT as the near field instead of a
 *     depth band, because the mirrors sit inside the halo's depth range.
 *   - The player's car (uCarBox, from view.carBody + view.carBounds): what
 *     moves with the eye is what lies inside the car's own box (its measured
 *     AABB in the sprung body's frame, inflated by ONBOARD_CAR_BOX), tested
 *     against each pixel's view position from depth. Everything outside it
 *     is world at any depth: a wall or barrier a metre beside the sidepods
 *     streaks like the road. Without a car box (uCarReach 0) the rigid depth
 *     band GRADE_ONBOARD.rigidDepth decides instead.
 *   - The road (uGround, from view.ground): a pixel within GRADE_ONBOARD.
 *     groundHeight of the road plane under the car is world at any depth,
 *     inside the box too (the road under the front wing and between the
 *     wheels) and under the fallback band (E31: with the head yawed, or a
 *     wide FOV, the road comes nearer than the farthest car pixel).
 */

import * as THREE from 'three';
import { ShaderPass } from 'three/addons/postprocessing/ShaderPass.js';
// Step 7 W5.2: three's Pass through the Game chunk's anchor (roomStatic.js PassBase).
import { PassBase as Pass, createVisorDirtTexture } from './roomStatic.js';
import { PADOK_CAR_BOOT } from './carBoot.generated.js';
import { getNoiseTexture } from './noiseTex.js';
import { DIRT_REVEAL_FLOOR } from './cockpitShared.js';
import { VISOR_DIRT_SIZE, visorDirtData, visorDirtSplats } from './visorDirt.js';
import {
    GHOST_QUADS,
    HELMET_APERTURE,
    LENS_FILTER,
    LENS_PROFILES,
    LENS_VEIL_CAP,
    SUN_DISC_RADIUS,
    SUN_SPRITE_DISTANCE,
    VEIL_DIRT_GAIN,
} from './lensFlare.js';

// The dirt generator moved to visorDirt.js (shared with the lowPower overlay);
// these stay importable from here for the existing callers.
export { VISOR_DIRT_SIZE, visorDirtData, visorDirtSplats };
// Step 7 W5.2: phones and every tier run these, so they live in roomStatic.js
// (the Game chunk) while this module is the desktop room's; same callers.
export { chassisVelocity, setGradeFlickerSafe } from './roomStatic.js';

/**
 * Днешният вид на грейда. atmosphere пакетът подава частичен обект със
 * същите ключове (circuit.look.grade); липсващите вземат тези стойности.
 *
 * @type {{sat: number, warm: [number, number, number], lift: [number, number, number],
 *         splitHigh: [number, number, number], contrast: number, vignette: number,
 *         grain: number, aberration: number, fineBlur?: boolean}}
 */
export const GRADE_DEFAULTS = Object.freeze({
    sat: 1.08,
    warm: [1.02, 1.0, 0.985],
    lift: [0.0, 0.0015, 0.004],
    splitHigh: [0.0, 0.0, 0.0],
    contrast: 1.0,
    vignette: 0.16,
    grain: 1.0,
    aberration: 0.004,
});

/**
 * Tuning of the onboard stages; the uniforms start with these values. The
 * car numbers are the Padok P26's (carBoot.generated.js, the packed GLB's
 * extras.padok.onboard), seen from the R1 eye (design eye + (−30, +40, −20)
 * mm, 7° pitch) and re-measured over the game's own views by
 * cockpit-post-selftest (CPU z-buffer of the shipped template: 16:10, 16:9 and
 * 21:9 × 70–105° with and without Hor+, head yaw 0 and ±15°/±16°, the slow
 * cap; the camera-space cockpit left out, so every car pixel counts).
 *
 * - rigidDepth: the FALLBACK classification, used only while no car box is
 *   passed (view.carBody / view.carBounds; Game always passes the player
 *   rig's, the procedural stand-in's before the GLB too): the view distance
 *   (m) over which a pixel above the road turns from "moves with the eye"
 *   to "world", extras rigidDepth = [maxCarDepth + 0.1, minRoadDepth − 0.2]
 *   of the POV run. The farthest car pixel in the game's views is 2.04 m at
 *   yaw 0 and 2.12 m at yaw −16°, 2.26 m with the head's pitch and sideways
 *   caps on top (the body's front; 2.25 m in the POV run's matrix). The road
 *   comes as near as 1.87 m at yaw 0 (21:9, 105°, beside the sidepods;
 *   1.76 m with the head caps) and 1.21 m at yaw −15° (21:9, 105°; 1.13 m),
 *   nearer than the front tyres (≤ 1.70 m) and the suspension links
 *   (≤ 1.49 m), and a wall 1.3–2 m beside the car fills the same depths.
 *   Depth alone cannot split those (E31): the band freezes 50–65 % of such a
 *   wall, which is why the car box decides whenever it is there.
 * - groundHeight: height (m) above the road plane under the car (view.ground,
 *   the rig root: the surface the car stands on, slope and bank included)
 *   over which a pixel stops counting as road. Every car pixel the eye sees
 *   is ≥ 0.28 m above the road at rest (the sidepods; tyres 0.33, links 0.44,
 *   halo 0.62), ≥ 0.22 m with the head's pitch and sideways caps; the body's
 *   roll and pitch on its springs move that by a few cm. The kerbs' crests
 *   (mesh.js KERB_PROFILE, 7 cm) and the crown of the track stay under the
 *   lower edge.
 * - flowDepth: [K, cap] — the blur length is scaled by min(K·(1/Z − 1/far), cap):
 *   Z ≤ 10 m gets 1× (the chase camera's full-speed length), 20 m 0.5×,
 *   200 m 0.05×, the sky 0. A longer cap turns the 8 taps into visible steps.
 * - nearField: the depth ramp (m) over which geometry stops counting as near
 *   for the defocus when no car mask is drawn (P26 spec §6.2's fallback: the
 *   procedural stand-in, or no mask wired). The halo spans 0.12–0.63 m
 *   (hoop ≤ 0.47, pillar 0.40–0.63) and the mirror glass 0.36–0.54 m, inside
 *   it, so no depth band can blur the one and keep the other sharp: with the
 *   mask (tCarMask) the halo's own pixels are the near field.
 * - nearReach: the defocus pre-test's depth reach with the mask: nothing
 *   beyond the halo's farthest pixel (haloDepth[1]) + 5 cm can be halo.
 * - defocusPx: largest near-field blur radius at 1080 lines (desktop High/Ultra).
 * - dirt: visor dirt strength in the onboard view (a taste call: check it at a
 *   night circuit and with the sun in frame). The styles pick their own
 *   (onboardPostView.js: pilot 0.15, broadcast 0.25).
 *
 * @type {{rigidDepth: [number, number], groundHeight: [number, number], flowDepth: [number, number],
 *         nearField: [number, number], nearReach: number, defocusPx: number, dirt: number}}
 */
export const GRADE_ONBOARD = Object.freeze({
    rigidDepth: Object.freeze([PADOK_CAR_BOOT.onboard.rigidDepth[0], PADOK_CAR_BOOT.onboard.rigidDepth[1]]),
    groundHeight: Object.freeze([0.09, 0.15]),
    flowDepth: Object.freeze([10, 1.0]),
    nearField: Object.freeze([0.4, 0.48]),
    nearReach: PADOK_CAR_BOOT.onboard.haloDepth[1] + 0.05,
    defocusPx: 6,
    dirt: 0.25,
});

/**
 * The onboard car mask (createOnboardCarMask; car spec D3, errata E31).
 *
 * - scale: its resolution against the scene target's. Half: the halo's edge
 *   in the defocus is soft over ~2 px of the frame, under the blur's 6.
 *   Measured on the Iris Plus at 1080p (GPU timer queries, cost per frame
 *   from ×17 against ×1 draws): this mask 0.06–0.07 ms (quarter: 0.04);
 *   with mips for a one-fetch pre-test 0.14; with the LOD0 body as a depth
 *   occluder on top 0.23; marking the halo in the 4× MSAA HalfFloat scene
 *   target itself (a re-draw with alpha blending, the halo ~12 % of the
 *   frame) 0.64, and a second render into that target is a full-frame
 *   resolve.
 */
export const ONBOARD_CAR_MASK = Object.freeze({
    scale: 0.5,
});

/**
 * The player's car box in the onboard blurs (uCarBox; writeCarBox): the rig's
 * measured AABB (descriptors.bounds: LOD0, the tyres at rest included) in the
 * sprung body's frame, grown so that everything the car draws stays inside
 * while the body rolls, pitches and heaves over its wheels and the fronts
 * steer. Outside it, only the road test can call a pixel anything but world.
 *
 * - inflate: every face (m). The body's roll (≤ 0.018 rad + life) and pitch
 *   (≤ 0.02 rad + life) move the unsprung tyres against the body frame by
 *   ≤ 1.5 cm sideways at their tops and ≤ 3.5 cm up or down at the axles,
 *   the heave a few cm more; presentation camber (≤ 2.5°) pushes a tyre's
 *   foot out by 1.3 cm. The floor face sits under the road: the road inside
 *   the box is the road test's to call.
 * - steerX: the x faces on top (m): a front tyre at full lock (physics
 *   maxSteerAngle × car.js ACKERMANN_INNER, 38°) reaches 0.95 m from the
 *   centreline on the P26, 0.15 m past the AABB. cockpit-post-selftest
 *   checks every tyre vertex, steered, cambered and rolled, against the box.
 * - soft: the edge ramp in box units (1 → 1 + soft): 2 cm across, 1 cm up,
 *   5 cm along; a wall the car scrapes does not show a hard seam.
 *
 * The box is 2.0 m wide in all: a wall 1.3 m from the centreline (the
 * closest the brief's walls come; the tyres' outer faces are at 0.80 m) is
 * world, where the fallback depth band froze 50–65 % of it.
 */
export const ONBOARD_CAR_BOX = Object.freeze({
    inflate: 0.05,
    steerX: 0.15,
    soft: 0.02,
});

/** uGround's "no road" value: every pixel is far above the plane, so the depth band alone decides. */
const GROUND_OFF = 1e4;

/**
 * Speed-blur scale when a frame has to fall back to the chase grade while
 * onboard (see GradePass.render): the strength the onboard view used before
 * the cockpit was masked, when the radial blur smeared the cockpit too.
 */
export const ONBOARD_UNMASKED_SPEED = 0.7;

/** Hard cap on uDefocusPx: beyond this the 12-tap disc turns into visible copies. */
export const DEFOCUS_MAX_PX = 6;

/**
 * Floor of the defocus region: this far below the CHASSIS horizontal
 * (radians, 6°). Above it sit the halo and the mirrors; below it the car's
 * cockpit rim and the camera-space wheel, which the depth fallback would
 * otherwise blur (with the car mask: DEFOCUS_FLOOR_ANGLE_MASK). updateGradeView
 * turns it into a view-axis tangent with the view's pitch.
 */
export const DEFOCUS_FLOOR_ANGLE = (6 * Math.PI) / 180;

/**
 * The defocus region's floor with the car mask (uCarMask): the mask is the
 * near field, so the region only spares the pre-test the lower frame, where
 * no halo can be. Just under the pillar's foot: 10.9° below the chassis
 * horizontal from the R1 eye with the head's pitch cap, plus the floor's
 * 0.02 UV ramp (≤ 1.7°); no side bands (the hoop's sides at the screen edges,
 * 0.12–0.25 m from the eye, are its most out-of-focus part: 38 % of its
 * pixels). cockpit-post-selftest measures both on the template.
 */
export const DEFOCUS_FLOOR_ANGLE_MASK = (13 * Math.PI) / 180;

/**
 * The helmet visor in the grade (visor spec F2, F5, F7). [E] = estimates to
 * tune on screen.
 *
 * - innerGlint: the inner smudge layer a tear-off never cleans, as a share
 *   of the legacy glint mask, so a low sun still glints after a pull.
 * - absorbMax: the most a fully revealed outer mark darkens the view (the
 *   wheel display must stay readable).
 * - filmEdge: half-width (UV) of the soft edge of a film sliding off.
 * - peelSlide, peelEdgeStart: the old film slides by −peelSlide·p² while
 *   its edge runs from peelEdgeStart (off the right edge) past the left one.
 * - lensK: how far a bead's lens looks away, in UV per bead radius (~±17°
 *   of the world, whatever the bead's size) [E].
 * - lensBlur: radius (screen heights) of the camera's defocus of a bead and
 *   the image in it, on screen (see lensColor).
 * - lensBlurBead: a bead smaller than this (screen heights) is blurred like one
 *   of this size (see lensDefocusLod).
 */
export const VISOR_GRADE = Object.freeze({
    innerGlint: 0.35,
    absorbMax: 0.3,
    filmEdge: 0.015,
    peelSlide: 1.45,
    peelEdgeStart: 1.25,
    lensK: 0.3,
    lensBlur: 0.02,
    lensBlurBead: 0.025,
});

/**
 * A smoke visor after auto-exposure (visor spec F8, owner D15), blended in
 * by the visor's `tint` (0 clear … 1 tinted): warm, saturation and contrast
 * multipliers on the circuit's grade. VISOR_TINT_GOLD is the A/B option.
 */
export const VISOR_TINT_SMOKE = Object.freeze({ warm: Object.freeze([0.985, 0.995, 1.02]), sat: 1.04, contrast: 1.03 });
export const VISOR_TINT_GOLD = Object.freeze({ warm: Object.freeze([1.02, 1.0, 0.95]), sat: 1.04, contrast: 1.03 });

/**
 * Broadcast shutter blur (camera-modes spec T7).
 *
 * - maxRatio: uShutter = τ/dt is clamped here, which keeps the blur frame-rate
 *   independent up to 1/(4·τ) — 1600 Hz at 1/400 s, 400 Hz at 1/100 s.
 * - cap: longest streak, in frame heights (54 px at 1080p, 10 taps of 5.4 px).
 * - chassisTapPx: the tap spacing on chassis-class pixels (gloves, wheel,
 *   tub), whose taps sit on a fixed comb instead of the world's per-pixel
 *   jitter: 10 taps cover a 20 px streak evenly, longer ones step.
 * - resetDt: a frame shorter than this (photo and warm-up renders) restarts
 *   the history instead of dividing by it.
 * - cockpitDepth: view depth (m) at which a camera-space cockpit pixel is
 *   reprojected with the chassis: the wheel plane (cockpit.js WHEEL_DEPTH),
 *   where the display, the gloves and the buttons are. Those layers draw
 *   without depth, so the buffer under them holds the shell's early-Z lid
 *   (1.1·near) or the world, never their own distance (see shutterColor).
 * - lidGuard: a depth nearer than lidGuard·near is the lid, not geometry
 *   (the nearest real chassis part, the halo, is 2·near away).
 */
export const SHUTTER = Object.freeze({ maxRatio: 4, cap: 0.05, tapPx: 5.4, chassisTapPx: 2, resetDt: 1e-3, cockpitDepth: 0.62, lidGuard: 1.5 });

/**
 * Living T6's sun-meter filter, retired with its bloom-texture meter (ultra
 * plan v2 D3): the lens visibility pass (lensFlare.js LENS_FILTER) replaced
 * it. Kept only because Game.js derives FLARE_HOLD_SECONDS from it until the
 * U2 INT slot swaps the sunOnScreen gate for lensExposure (U-POST hand-off).
 */
export const SUN_METER = Object.freeze({ attack: 0.15, release: 0.5 });

/**
 * Sun ghosts (T6, onboard broadcast): positions along the sun→centre line
 * (0 = the sun, 1 = the frame centre), radii in frame heights and gains on
 * the linear sun colour. `veil` is living's old veil gain, unused since the
 * lens model (lensFlare.js LENS_PROFILES) sets it.
 */
export const FLARE = Object.freeze({
    t: Object.freeze([0.55, 1.25, 1.6, 2.1]),
    radius: Object.freeze([0.035, 0.08, 0.02, 0.12]),
    gain: Object.freeze([0.02, 0.012, 0.03, 0.008]),
    // amber, teal, violet, green
    tint: Object.freeze([
        Object.freeze([1.0, 0.62, 0.28]),
        Object.freeze([0.3, 0.9, 0.85]),
        Object.freeze([0.62, 0.42, 1.0]),
        Object.freeze([0.5, 1.0, 0.5]),
    ]),
    veil: 0.012,
});

/**
 * Heat haze above the car ahead (car spec F8): the offset per unit of
 * amplitude and its cap, in pixels at 1080 lines (like uDefocusPx).
 */
export const HAZE_AHEAD = Object.freeze({ px: 3, maxPx: 4 });

/*
 * The U2 grade stages (GLSL comments are kept terse: they ship in the chunk).
 *
 * - lensVeilGain() / lensVeil(gain, dirt): veiling glare (T6 re-aimed, D3).
 *   lensFlare.js's gain (uLensGain.x) × the sun's filtered visibility
 *   (tSunVis G: the disc's depth taps in frame; outside, the halo
 *   (uOffFrameVis) × the world's shade at the lens (tLensShade A, U-SHADOW),
 *   both through the visibility filter), over the veil's radial profile
 *   (lensFlare.js veilShape) around uLensSun.xy, × (1 + 3·dirt) onboard; the
 *   per-pixel part is skipped while that gain is 0 (a shaded lens costs a
 *   texel fetch). The broadcast block adds living's four ghosts (three on the lite
 *   tier, uLensGain.z) while the disc is in frame and visible (tSunVis R);
 *   the chase/TV program adds the veil only (PADOK_LENS_VEIL, visualsV2).
 * - rigidPick(p, alpha) / rigidKeep(p, alpha): D2, the share of a pixel
 *   that does NOT move with the eye. rigidPick (the blur's centre pixel): a
 *   car box it falls in (view → unit box, exact) or a rigid spark's alpha
 *   (a = 1 + 64 r), the view position from the depth (uViewRay); it also
 *   picks the one candidate box the blur's taps are tested against
 *   (RIGID_REACH). rigidKeep (every tap): the candidate's rect and view
 *   distance range (uRigidRange), and the spark alpha. Exactly 1 with no box
 *   and a ≤ 1 (bit-identical to D2 off); the constant 1 without
 *   PADOK_CAR_AHEAD.
 * - rivalHaze(uv): the cars ahead's plume capsules (uHazeSeg p0, p1;
 *   uHazeShape r0, r1, amp, dist0; uHazeNoise cells along, across, scroll,
 *   dist1) inside uHazeBox. A pixel inside a capsule and behind the plume
 *   (the halo pillar and the chassis never move) takes a noise offset
 *   scrolling along the plume, at most the strongest slot's amplitude; F8's
 *   second depth check and cockpit guard keep the displaced sample off
 *   anything nearer and off cockpit layers. F8 stands down while any slot
 *   is live (updateGradeView).
 * - sprayTau(d) / sprayVeil(col, uv): the spray veil, 1 − e^−τ at the pixel's
 *   distance from the 16-entry log table (linear from 0 below `near`),
 *   capped where the view ray climbs over the plume top (uSpray.y m above
 *   the eye; the ray rises (v − horizon)·2/uFocalY per metre), towards the
 *   lit spray's colour, plus the rain lights' steady glow (uSprayGlow: uv,
 *   intensity, width). Optics between the eye and the world: before the visor.
 */

/**
 * Rigid car boxes (ultra plan v2 D2, §5.4): the onboard blur keeps the cars
 * that move with the eye sharp. raceLife.rigidCars gives, per rival on
 * screen, the matrix from world space into its body box ([−1, 1]³, from
 * descriptors.bounds) and its rigidity (1 = same velocity as the eye); the
 * grade rebuilds each pixel's view position from depth and takes the
 * rigidity of the box it falls in. No rival material changes (D2 replaces the
 * alpha encoding); only the spark pool keeps alpha rigidity, a = 1 + 64·r
 * (SPARK_RIGID_ALPHA), on the composer tiers.
 */
export const RIGID_MAX = 8;
export const SPARK_RIGID_ALPHA = 64;

/**
 * D2's cost split: the pixel itself gets the exact box test (rigidPick, once
 * per pixel, ≤ 8 boxes), which also picks ONE candidate box for its blur
 * taps: the box it is in, else the first whose rect lies within RIGID_REACH
 * (UV) of it, the longest streak either blur draws. Each tap then only tests
 * that box's screen rect and its view-distance range (rigidKeep: a slab that
 * contains the box), so the tap loops grow by a compare or two, not by an
 * inner loop (a box loop per tap cost 1.6 ms on the Iris Plus at 1080p even
 * with no car on screen: ANGLE/FXC unrolled it into the tap loop).
 */
export const RIGID_REACH = 0.06;

/**
 * Heat haze from the cars ahead (car-ahead spec §2): up to four plume
 * capsules in UV, each with its own depth range, over F8's single ellipse
 * (hazeAhead), which stays the fallback while every slot is empty.
 * `cellTexels`: tNoise texels per noise cell (the 64² fbm repeats every 8
 * cells).
 */
export const HAZE_SLOTS = 4;
export const RIVAL_HAZE = Object.freeze({ depthMargin: 0.3, cellTexels: 8, capScale: 1 });

/**
 * The spray veil (car-ahead spec §6.3): optical depth τ(d) at
 * SPRAY_TAU_SAMPLES log-spaced distances, near … far (m), from raceLife;
 * a pixel's veil is 1 − e^−τ at its depth, capped where the view ray climbs
 * over the plume top (sprayTop above eyeHeight): treetops and the sky stay
 * readable in spray, as in the real thing. Up to SPRAY_GLOWS rain lights
 * glow steadily in it (rainRed, linear).
 */
export const SPRAY_TAU_SAMPLES = 16;

/** tan of the sun disc's angular radius (the visibility taps' spread). */
const SUN_DISC_TAN = Math.tan(SUN_DISC_RADIUS);

/** The plume top (m) when raceLife gives none (ultra O10: H_p 3 m). */
const SPRAY_DEFAULT_TOP = 3;

/** Game's VISOR_VEIL_SHARE: view.veilColor is the sky's light at this share. */
const VISOR_VEIL_SHARE_POST = 0.25;

/**
 * The far-depth sun sprite (U-ATMOS P1, atmosphere.js farDepthSprite) draws
 * at NDC z = 1 − 1e-6: window depth 1 − FAR_SPRITE_DEPTH_GAP. Its depth test
 * (LessEqual) shows it where the stored depth is at least that, i.e. at view
 * distance ≥ n·f / (n + gap·(f − n)) (2,147 m onboard, 2,195 m chase at far
 * 2,200 m), so a tap counts as sun from there on (writeLens), less
 * LENS_FAR_SUN_SLACK for float32 depth maths near 1.
 */
export const FAR_SPRITE_DEPTH_GAP = 5e-7;
const LENS_FAR_SUN_SLACK = 0.995;

export const SPRAY_GLOWS = 2;
export const SPRAY_VEIL = Object.freeze({ near: 1.5, far: 150, eyeHeight: 0.95, rainRed: Object.freeze([1.0, 0.06, 0.03]) });

/**
 * The visor water texture (visor spec F7), filled by visor.js
 * rasterizeWater(data, width, height, aspect, output):
 * height WATER_TEXTURE.height, width waterTextureWidth(aspect), RGBA8, y up
 * (row 0 at the bottom of the frame), linear filtering.
 *
 * - R, G: the offset from the bead centre in bead radii, n = (byte − 128)/127,
 *   signed, 128 = 0. Linear inside a bead, so bilinear filtering reproduces it
 *   on coarse texels; beyond the rim clamped radially to |n| = 1, over the
 *   soft margin and 1.5 texels past it (B = 0 there), so a filtered lookup at
 *   a bead's edge never mixes in the clear n = 0. Other texels are `clear`.
 * - B: bead coverage, soft over the defocus margin.
 * - A: thin-film trail coverage.
 */
export const WATER_TEXTURE = Object.freeze({ height: 90, maxWidth: 192, clear: Object.freeze([128, 128, 0, 0]) });

/**
 * The bead lens's cost gate. Above `liteAbove` of the frame in beads (cover
 * = Σπ·rx·ry; the soft margins come on top) the lens drops to 1 tap, back to
 * 4 below `fullBelow` (hysteresis: the switch never toggles frame to frame).
 * The taps read the small LENS_SOURCE copy, which stays in the texture
 * cache, so each pixel makes its own lookup. `maxMinify` is the tap
 * spread's scale inside a bead (its lens minifies by far more; the cap
 * keeps the 4 taps from turning into copies). visor.js `drops` layout:
 * DROP_STRIDE floats per bead, radii (screen heights) at 2 and 3.
 */
export const LENS_COST = Object.freeze({ liteAbove: 0.02, fullBelow: 0.015, maxMinify: 3, dropStride: 8 });

/**
 * The water texture (visor spec F7, 160×90 RGBA8 at 16:9, 56 KB) is
 * rasterised and uploaded only when visor.js reports a change, and at most
 * about 60 times a second: a 144 Hz display used to upload it on 83% of its
 * frames (6.6 MB/s) with beads moving less than a texel between uploads.
 * `interval` is 0.9 of 1/60 s, so a 60 Hz display still refreshes it every
 * frame. Plan §7's upload budget counts it: ≤ 56 KB a frame, only in the wet.
 */
export const WATER_UPLOAD = Object.freeze({ interval: 0.9 / 60 });

/**
 * The bead lens's source (visor spec F7): the frame box-filtered to
 * 1/`scale` on each axis (scale² texels per texel, scale²/4 bilinear taps)
 * into a HalfFloat target, drawn once per wet onboard frame just before the
 * grade. A bead minifies the world 7–25×, so a lookup into the full frame
 * aliases: fine detail (carbon weave, the display's text, tree edges) turns
 * into colour speckle and staircase shards inside the beads (INT R4, Q16).
 * The small copy is the prefilter that minification needs, like a mip level
 * made once per frame. A thin-film trail shows it unshifted: the local view,
 * softened. Measured on the Iris Plus at 1080p (grade pass, wet minus dry,
 * GPU timer queries): the draw costs ≈ 0.65 ms, reading the whole frame
 * once (4 taps cost the same as 16); the per-pixel lens that reads it costs
 * ≈ 0.2 ms less than the old quad-shared full-resolution lens: ≈ +0.5 ms a
 * wet frame over INT R4.
 *
 * `refresh` (ultra U2, the wet-frame budget): the copy no longer reads the
 * whole frame every wet frame. 'halves' redraws the bottom half of the copy
 * on one frame and the top half on the next (a scissored draw reads only its
 * half of the frame: half the cost every frame, each half at most one frame
 * old); 'alternate' redraws the whole copy every other frame (the same mean,
 * a 0.65 ms draw on every second frame); 'full' is the living behaviour. The
 * whole copy is always redrawn on the first wet frame after a dry one, a
 * camera cut, a program switch and a resize, so it never shows another view.
 * The mip chain is rebuilt after every draw into it (three), once a frame.
 */
export const LENS_SOURCE = Object.freeze({ scale: 8, refresh: 'halves' });

/**
 * The defocus of the image inside a bead, in both tap paths. The bead sits
 * ~4 cm from a camera focused far away, so its image is blurred by
 * VISOR_GRADE.lensBlur ON SCREEN; in the lens source that is lensBlur times
 * the bead's minification uLensK / r. The shader reads r from the slope of
 * the bead's offset field (n = (p − c) / r, so |dn| = 1 / (r · H) a pixel)
 * and samples the mip-mapped lens source at the level whose texel is that
 * blur: a small bead (7–25×) shows a soft inverted gradient, never a
 * readable picture; a big one keeps more of its view. Without it the 1-tap
 * path (heavy rain, LENS_COST) read the 1/8 copy unfiltered, 0.3–1.1 px of
 * blur after the minification, and every bead held a sharp miniature of the
 * wheel display, its LED row and the nose (final review, Q16 at Spa). With
 * uLensBlur 0 the level is 0 (the sharp reference the selftest compares).
 */

/**
 * How long (ms) a program that finished linking in the background is left
 * alone before its first draw. KHR_parallel_shader_compile reports the link
 * done while the driver still turns it into GPU code: on the Iris Plus
 * (ANGLE/D3D11) a first draw right then took 220–250 ms, 250 ms later
 * 20–80 ms, 600 ms later ~10 ms, 1200 ms later the steady 5–8 ms.
 */
export const PROGRAM_SETTLE_MS = 1000;

/**
 * @param {number} aspect Canvas width / height
 * @returns {number} Width of the water texture for that aspect (square texels, ≤ 192)
 */
export function waterTextureWidth(aspect) {
    const width = Math.round(WATER_TEXTURE.height * (Number.isFinite(aspect) && aspect > 0 ? aspect : 16 / 9));

    return Math.min(WATER_TEXTURE.maxWidth, Math.max(1, width));
}

const DEFOCUS_TAPS = 12;

/**
 * A float uniform written every frame. A class of its own, not a `{ value }`
 * literal: every literal uniform (three's UniformsUtils.clone makes them all
 * that way) shares one hidden class whose `value` field holds textures,
 * vectors and numbers, so V8 keeps it tagged and boxes each fractional store
 * in a new HeapNumber (16 B per uniform per frame). This class only ever
 * holds a number, so its field stays a double stored in place
 * (rearLights.js FloatUniform, same reason).
 */
class FloatUniform {
    /** @param {number} value */
    constructor(value) {
        this.value = value;
    }
}

/**
 * Swaps every numeric uniform of a (cloned) uniform set for a FloatUniform,
 * before any material using the set is drawn. three looks the entries up by
 * name on every upload, so the swap is invisible to it.
 *
 * @param {Record<string, {value: unknown}>} uniforms
 */
function unboxScalarUniforms(uniforms) {
    for (const name of Object.keys(uniforms)) {
        const value = uniforms[name].value;
        if (typeof value === 'number') {
            uniforms[name] = new FloatUniform(value);
        }
    }
}

/**
 * Vogel (golden-angle) disc: points that fill the unit disc evenly, so every
 * tap stands for the same share of the pupil.
 *
 * @param {number} count
 * @param {string} [name='VOGEL'] The GLSL constant's name
 * @returns {string} GLSL const array declaration
 */
function vogelDiscGlsl(count, name = 'VOGEL') {
    const golden = Math.PI * (3 - Math.sqrt(5));
    const points = [];
    for (let i = 0; i < count; i++) {
        const radius = Math.sqrt((i + 0.5) / count);
        const angle = i * golden;
        points.push(`vec2(${(radius * Math.cos(angle)).toFixed(6)}, ${(radius * Math.sin(angle)).toFixed(6)})`);
    }

    return `const vec2 ${name}[${count}] = vec2[${count}](${points.join(', ')});`;
}

/**
 * @param {ReadonlyArray<number>} values
 * @returns {string} GLSL float literal list
 */
function floatList(values) {
    return values.map((value) => value.toFixed(4)).join(', ');
}

/*
 * GRADE_SHADER notes: the fragment's comments live here, not in the GLSL
 * (a template literal ships verbatim in the Game chunk). Each note sits
 * under the GLSL line it documents.
 *
 * `float hashPixel(vec2 p, float frame) {`
 *   pcg3d (Jarzynski & Olano, 2020): целочислен хеш, стабилен при големи
 *   координати/кадри — sin-базираните се разпадат на шарки, щом аргументът
 *   надхвърли точността на float.
 *
 * `const float PUPIL_DIAMETER = 0.003;`
 *   The driver's eye: ~3 mm pupil, focused far down the road.
 *
 * `const float REFERENCE_LINES = 1080.0;`
 *   uDefocusPx is specified at this many lines; UV radii scale with it.
 *
 * `uniform float uDefocusFloorTan;`
 *   Defocus region floor as a tangent below the view axis: 6° below the chassis
 *   horizontal, less the view's pitch (DEFOCUS_FLOOR_ANGLE).
 *
 * `uniform vec4 uViewRay;`
 *   (1/P00, 1/P11, P8, P9) of the projection: a UV and a view distance give
 *   the view-space point (rigid boxes, the road test). Written every frame.
 *
 * `uniform vec4 uGround;`
 *   The road plane under the car in view space: (n, c) with the height of a
 *   view point p above it = n·p + c (writeGround). GROUND_OFF in w: no road.
 *
 * `uniform mat4 uCarBox;`
 *   View space → the player's car box, [-1, 1]³ inside (writeCarBox,
 *   ONBOARD_CAR_BOX).
 *
 * `uniform float uCarReach;`
 *   The farthest view distance of the box's corners: no pixel beyond it can
 *   be in the box, so its matrix is never applied there. 0 = no car box: the
 *   depth band (uRigidDepth) classifies instead.
 *
 * `uniform float uCarMask;`
 *   1 while createOnboardCarMask drew tCarMask this frame: the defocus then
 *   takes the halo's coverage as the near field (nearness, haloNearby).
 *
 * `const float DIRT_RESPONSE = 8.0;`
 *   Visor dirt gain on faint bloom: a full-density smudge adds up to
 *   DIRT_RESPONSE · uDirt times the glow it sits in, saturating at uDirt near a
 *   light's core (1 − 1/e of it where the glow is 1/DIRT_RESPONSE).
 *
 * `uniform float uVisorOn;`
 *   The outer visor film (visor spec F2, F5) and its inner smudge layer, the
 *   helmet brow (F9) and the haze above the car ahead (car spec F8).
 *
 * `${vogelDiscGlsl(4, 'LENS_DISC')}`
 *   The bead's out-of-focus lens view: 4 taps spread over a disc (a Vogel
 *   spiral, not a ring: a ring of 4 barely filters detail whose period is near
 *   its radius).
 *
 * `float interleavedGradientNoise(vec2 p) {`
 *   Spatially even per-pixel rotation/jitter (Jimenez 2014). Frame- constant on
 *   purpose: without TAA a per-frame seed only shimmers.
 *
 * `float viewDistance(vec2 p) {`
 *   Linear view distance (m); the cleared sky reads as uFar.
 *
 * `float coverage(float alpha) {`
 *   Cockpit coverage from scene alpha (see the header): 0 = camera-space cockpit
 *   layer, 1 = world. Soft, because MSAA resolves edge alpha.
 *
 * `vec3 viewPoint(vec2 p, float dist) {`
 *   The view-space point a UV shows at view distance dist.
 *
 * `float onGround(vec3 view) {`
 *   1 = the view point lies on the road under the car (within
 *   GRADE_ONBOARD.groundHeight of its plane), 0 = above it.
 *
 * `float worldWeight(vec2 p, float dist, float alpha) {`
 *   1 = world (may streak), 0 = moves with the eye (stays sharp). With the car
 *   box (uCarReach > 0) a pixel moves with the eye only inside the player's
 *   box and above the road: a wall or barrier beside the car is world at any
 *   depth, and so is the road (E31). Beyond uCarReach nothing is computed.
 *   Without the box the depth band decides above the road (the fallback); the
 *   road test then runs only inside the band, where it can matter.
 *
 * `vec2 texelCentre(vec2 p, vec2 size) {`
 *   Taps read colour, coverage and depth from ONE texel. Bilinear colour beside
 *   nearest-filtered depth would let a rigid edge's colour into a tap whose
 *   depth says "world" (a dark fringe in the streaks).
 *
 * `float cocRadius(float dist) {`
 *   Radius of the eye's circle of confusion in screen-height units: angle =
 *   pupil · |1/d − 1/focus|, and uFocalY = cot(vfov/2) turns an angle into NDC
 *   (half of it into UV).
 *
 * `float nearField(float dist) {`
 *   1 = close enough to count as near field (the halo), 0 = not. Distance
 *   decides, not the circle of confusion: an eye focused at 50 m blurs the
 *   mirrors and front tyres by ~1.3 px as well, and they are what the raised eye
 *   exists to show. The fallback without the car mask.
 *
 * `float nearness(vec2 p, float dist) {`
 *   The near-field class: the halo's coverage in tCarMask (bilinear, soft over
 *   one mask texel) with the car mask, else the depth ramp. On the P26 the
 *   mirror glass (0.36–0.54 m) sits inside the halo's depths (0.12–0.63 m),
 *   so only the mask keeps the mirrors sharp.
 *
 * `float tapMask = uCarMask > 0.5 ? textureLod(tCarMask, q, 0.0).r : 1.0;`
 *   With the car mask a tap off the halo is far whatever its depth: its depth
 *   (only its circle of confusion needs it) is not fetched.
 *
 * `bool haloNearby(vec2 p, vec2 ax, vec2 ay) {`
 *   The pre-test with the car mask: the halo's coverage at the pixel and at the
 *   four taps the depth pre-test reads (0.85 of the largest radius away). The
 *   depth taps then run only beside the halo.
 *
 * `vec4 nearFieldDefocus(vec2 uv, vec4 c0, float d0, vec2 size) {`
 *   Stage 1b. The defocused pixel is rgb + a · (its own world colour): a = 1
 *   where no near-field light lands, 0 where only the blurred near field and the
 *   local far average show. Keeping the own colour out of rgb lets the speed
 *   blur stream it (onboardColor), so a faint spill does not freeze a ring of
 *   road around a blurred edge. Single exit throughout: ANGLE's HLSL backend
 *   warns about early returns ("potentially uninitialized variable") on every
 *   compile.
 *
 * `float limit = uDefocusPx / REFERENCE_LINES;`
 *   Pre-test: no near field within the largest possible radius means no
 *   near-field light can land here. With the car mask the region is only
 *   the floor under the pillar's foot (DEFOCUS_FLOOR_ANGLE_MASK), the mask
 *   says whether any halo is within reach (haloNearby, before any depth
 *   tap), and nothing beyond NEAR_REACH (the halo's farthest depth + 5 cm)
 *   can be halo.
 *
 * `float spin = 6.2831853 * interleavedGradientNoise(gl_FragCoord.xy);`
 *   Scatter-as-gather over a disc of radius reach. Each of the 13 samples
 *   (centre + disc) stands for 1/13 of the pupil. A near sample spreads its
 *   light over its own circle of confusion: it lands here only if that circle
 *   reaches this pixel, and a smaller circle is proportionally brighter
 *   (reach²/coc², capped so one tap cannot dominate). Far samples only supply
 *   what a blurred near edge reveals behind it.
 *
 * `float own = (1.0 - centreNear) * (1.0 - smoothstep(0.0, 0.3, occlusion));`
 *   Behind the spilled near light: a near pixel's blurred edge reveals the far
 *   surface around it (farColor). A far pixel keeps its own colour under a faint
 *   spill but takes the local far average under a strong one: MSAA resolves
 *   depth from ONE sample, so a silhouette pixel can read "far" while its colour
 *   is half pillar — kept as is, it would leave a dark line along the blurred
 *   edge. own = the share of the pixel's own colour.
 *
 * `vec3 onboardColor(vec2 uv) {`
 *   Stages 1b + 2' (onboard replacement of stage 2).
 *
 * `vec3 own = c0.rgb;`
 *   The pixel's own world colour, streamed by the speed blur unless the defocus
 *   left none of it.
 *
 * `float flow = mix(1.0, clamp(uFlowDepth.x * (1.0 / max(d0, 1e-3) - 1.0 / uFar), 0.0, uFlowD`
 *   1/d − 1/far: the cleared sky is at infinity, not at the far plane.
 *
 * `float jitter = interleavedGradientNoise(gl_FragCoord.xy) - 0.5;`
 *   Tap 0 is the pixel itself; the jitter turns the 7 other copies' steps into
 *   fine noise at the long onboard lengths.
 *
 * `vec2 hazeAhead(vec2 uv) {`
 *   Stage 1c (car spec F8): shimmer in the hot exhaust air above the car ahead.
 *   Inside the target's ellipse, world pixels at about its depth take a
 *   scrolling noise offset (≤ HAZE_MAX_PX at 1080 lines). The offset is dropped
 *   when the displaced sample would blend anything nearer than the car (second
 *   depth check) or a cockpit layer, so the halo and the wheel never get pulled
 *   into the plume. Outside the ellipse nothing is fetched.
 *
 * `vec2 halfTexel = 0.5 / vec2(textureSize(tDiffuse, 0));`
 *   The displaced sample is bilinear: check all four texels it blends. Depth is
 *   nearest-filtered, so one fetch per corner; alpha below 1 anywhere in the
 *   footprint means a cockpit layer would bleed in.
 *
 * `float rigidDepth(float depth, float dist, float alpha) {`
 *   Stage 2'' (T7): what a helmet camera's shutter records while the camera and
 *   the chassis move during the exposure. Each pixel is reprojected into the
 *   previous frame as world (uReprojectWorld) or as chassis (uReprojectRigid:
 *   the cockpit and the car around the eye, which move with the car and only
 *   relative to the head), and the streak is uShutter = τ/dt of that frame's
 *   motion, centred on the pixel, capped at SHUTTER_CAP frame heights. Every tap
 *   is weighted by how well its world/chassis class matches the pixel's, so the
 *   cockpit and the world never bleed into each other. Under 0.75 px the pixel
 *   keeps its own colour: zero motion is bit-identical to no blur. The chassis
 *   reprojection needs the depth of what the pixel shows, and a camera-space
 *   cockpit layer has none in the buffer: it draws without depth over the
 *   shell's early-Z lid (1.1·near, ~5 cm) across the tub opening and over the
 *   world above it. Reprojected at the lid, 1 mm of head travel against the
 *   chassis moved the wheel's lower half, its display and the gloves ~12× too
 *   far (a smear on every kerb, with a seam at the lid's edge). So a covered
 *   pixel, and any depth nearer than SHUTTER_LID_GUARD·near, reprojects at the
 *   wheel plane. Perspective depth is affine in 1/Z, so mixing it by coverage
 *   mixes the parallax: resolved edges stay soft.
 *
 * `bool chassis = world0 < 0.5;`
 *   The chassis class (the gloves, the wheel, the tub) has short streaks and
 *   hard edges against each other: there the taps sit on one fixed, denser comb,
 *   the same for every pixel, so an edge blurs into a clean ramp. The per-pixel
 *   jitter the world's long streaks need (it turns their tap steps into fine
 *   noise) tore a glove's edge into horizontal striations without TAA to resolve
 *   them. A chassis streak shorter than two comb steps keeps the jitter: its two
 *   fixed taps would snap to the pixel itself.
 *
 * `float lensDefocusLod(float slope) {`
 *   The camera's defocus of a bead's image as a mip level of tLens: the bead
 *   minifies by uLensK / r, and r comes from the slope of its offset field (n =
 *   (p - c) / r: 1 / (r * H) a pixel), so uLensBlur on screen is uLensBlur *
 *   uLensK * slope * H screen heights in the source. The slope must come from
 *   uniform control flow (derivatives). It is clamped at the slope of a bead of
 *   VISOR_GRADE.lensBlurBead: where two beads nearly touch, n jumps from one to
 *   the other within a texel, and that strip, blurred to the mean of the whole
 *   frame, stood there as a grey block.
 *
 * `vec3 lensColor(vec2 n, float lod) {`
 *   A water bead is a tiny wide-angle lens: at offset n from its centre (in bead
 *   radii) it shows the world uLensK·n away, inverted and minified by |1 −
 *   uLensK/r| (7–25× for every bead radius). The bead sits ~4 cm from a lens
 *   focused far away, so the camera sees it, and the image in it, out of focus:
 *   the view is averaged over a disc of radius uLensBlur (screen heights) ON
 *   SCREEN, which in the source is that disc times the minification, capped at
 *   LENS_MINIFY (the four taps would turn into copies beyond it). A thin-film
 *   trail has no lens: it shows the local view through tLens. Four taps on
 *   desktop High (a fixed Vogel spiral: a per-pixel rotation would turn the
 *   average into screen-fixed grain the bead's moving image shimmers through),
 *   all independent of each other; one on the lite tier and in heavy rain
 *   (LENS_COST). The taps read tLens, the frame box-filtered to
 *   1/LENS_SOURCE.scale: the minified view needs that prefilter (a lookup into
 *   the full frame turned fine detail into speckle and 2-px staircase shards),
 *   and the small copy stays in the texture cache, so every pixel makes its own
 *   lookup from its own n. Both paths read it at lod, the mip level of the
 *   camera's defocus (lensDefocusLod): the one lite tap too, which otherwise
 *   showed a sharp miniature of the cockpit.
 *
 * `if (uHaze.w > 0.0 && uHaze.z > 0.0) {`
 *   1. Heat haze над ауспуха: uHaze = (x, y, радиус, амплитуда). Ръбовете на
 *   smoothstep са ВЪЗХОДЯЩИ (GLSL ES 3.00 §8.3: edge0 >= edge1 е недефинирано),
 *   а радиус 0 се прескача — иначе делението вътре дава NaN, който тече в UV-то
 *   и във всеки следващ tap от tDiffuse.
 *
 * `uv = hazeAhead(uv);`
 *   1c. Heat haze above the car ahead (car spec F8).
 *
 * `if (uJello.x > 0.0) {`
 *   1d. Rolling-shutter jello (T4): uJello = (ampX, ampY, phase0, span). The
 *   sensor reads rows top to bottom while the head rings, so each row is shifted
 *   by the sine at its readout time, relative to the middle row, which never
 *   moves. Half the swing each way keeps the shift within amp (≤ 4.2 px across
 *   at 1080p).
 *
 * `col = shutterColor(uv);`
 *   2''. Broadcast: shutter blur, no defocus (the helmet camera's micro-lens
 *   holds the halo and the wheel in focus).
 *
 * `float outerDirt = 0.0;`
 *   The outer visor film (visor spec F2, F5): its dirt absorbs a little of the
 *   light (≤ ABSORB_MAX), adds a milky veil and a few gravel specks. Marks
 *   appear as the film's level passes their reveal rank (G): dust and smears (B
 *   = 0) with the dust + grime level, low on the visor; bugs and dried drops (B
 *   = 1) with the bug level, high on it. During a tear-off the old film slides
 *   left (uFilm.x) and right of its edge the new, clean film shows; the edge
 *   catches a thin prism of light. A clean film at rest (every level 0, no peel)
 *   changes no pixel (reveal ranks ≥ 0.1), so the block is skipped then.
 *
 * `float n = 0.1 + 0.9 * textureLod(tNoise, duv * 2.0, 0.0).r;`
 *   Remapped to 0.1..1: a clean film (level 0) shows no speck at all.
 *
 * `float dropGlint = 0.0;`
 *   Water on the visor (visor spec F7, F10). tWater: RG = the offset from the
 *   bead centre in bead radii (128 = 0), B = bead coverage, A = trail coverage.
 *   A bead shows the world around uLensK·n away, inverted; its rim darkens
 *   (total internal reflection). A thin-film trail softens the view behind it.
 *   Spray mist veils the whole view; breath fog starts low on the visor.
 *
 * `float lensLod = lensDefocusLod(max(abs(dFdx(n.x)), abs(dFdy(n.y))));`
 *   The bead's defocus level (lensDefocusLod), from the offset field's slope:
 *   taken here, before the per-pixel branches, where derivatives are defined.
 *
 * `float edge = smoothstep(0.7, 1.0, length(n));`
 *   The rim band (|n| → 1) and the soft margin beyond it (visor.js stores |n| =
 *   1 there, and 1.5 texels past the coverage) show no lens image: only the
 *   darkening. Bilinear n falling back towards 0 at a bead's edge would
 *   otherwise sweep the lens across the whole view within one texel (a thin
 *   shard).
 *
 * `if (uDirt > 0.0) {`
 *   Visor dirt catches the light where bloom is (sun, lamp heads) and nowhere
 *   else. The bloom target's alpha is its blend weight, so rgb·a is what bloom
 *   adds to the frame. The response is linear in faint glow (a smudge adds at
 *   most DIRT_RESPONSE · uDirt times the glow under it) and saturates at uDirt:
 *   visible bloom spans ~0.005 in a halo to ~8 at the sun's core, so a plain
 *   linear gain is either unseen in the halo or a white blob at the core.
 *
 * `float mask = uVisorOn > 0.0 ? uInnerGlint * dirt + outerDirt : dirt;`
 *   With the living visor the smudge texture is the inner layer (uInnerGlint of
 *   it: tear-offs never clean it) plus the outer film's revealed dirt and the
 *   water.
 *
 * `if (uBrow > 0.0) {`
 *   The helmet brow (visor spec F9): the top edge of the visor opening, locked
 *   to the helmet, a little lower on the left (the helmet centreline side).
 *   Never animates.
 *
 * `if (uLensGain.x + uLensGain.y > 0.0) {`
 *   T6: veiling glare, and sun ghosts while the disc is visible.
 *
 * `vec2 dir = uv - uCenter;`
 *   2. Радиално размазване + хроматична аберация (само със скорост).
 *
 * `col = max(mix(vec3(0.18), col, uContrast), 0.0);`
 *   3. Грейд.
 *
 * `float d = distance(vUv, vec2(0.5));`
 *   4. Винетка.
 *
 * `float outLuma = max(dot(col, LUMA), 1e-4);`
 *   5. Дитър ±½ LSB на изхода (виж заглавния коментар).
 */
export const GRADE_SHADER = {
    name: 'PadokGrade',
    uniforms: {
        tDiffuse: { value: null },
        tNoise: { value: null },
        tDepth: { value: null },
        tBloom: { value: null },
        tDirt: { value: null },
        uSat: { value: GRADE_DEFAULTS.sat },
        uWarm: { value: new THREE.Vector3().fromArray(GRADE_DEFAULTS.warm) },
        uLift: { value: new THREE.Vector3().fromArray(GRADE_DEFAULTS.lift) },
        uSplitHigh: { value: new THREE.Vector3().fromArray(GRADE_DEFAULTS.splitHigh) },
        uContrast: { value: GRADE_DEFAULTS.contrast },
        uVignette: { value: GRADE_DEFAULTS.vignette },
        uGrain: { value: GRADE_DEFAULTS.grain },
        uAberration: { value: GRADE_DEFAULTS.aberration },
        uSpeed: { value: 0 },
        uCenter: { value: new THREE.Vector2(0.5, 0.42) },
        uHaze: { value: new THREE.Vector4(0, 0, 0, 0) },
        uTime: { value: 0 },
        uFrame: { value: 0 },
        uAspect: { value: 16 / 9 },
        uOnboard: { value: 0 },
        uFlowCenter: { value: new THREE.Vector2(0.5, 0.5) },
        uFlowDepth: { value: new THREE.Vector2().fromArray(GRADE_ONBOARD.flowDepth) },
        uRigidDepth: { value: new THREE.Vector2().fromArray(GRADE_ONBOARD.rigidDepth) },
        uNearField: { value: new THREE.Vector2().fromArray(GRADE_ONBOARD.nearField) },
        // The road under the car and the halo mask (car spec D3, E31).
        uGround: { value: new THREE.Vector4(0, 0, 0, GROUND_OFF) },
        uCarBox: { value: new THREE.Matrix4() },
        uCarReach: { value: 0 },
        tCarMask: { value: null },
        uCarMask: { value: 0 },
        uNear: { value: 0.1 },
        uFar: { value: 1000 },
        uFocalY: { value: 1 },
        uDefocusPx: { value: 0 },
        uDefocusFloorTan: { value: Math.tan(DEFOCUS_FLOOR_ANGLE) },
        uDirt: { value: 0 },
        // Living visor, brow and haze ahead (every onboard variant).
        uVisorOn: { value: 0 },
        uDirtLevel: { value: new THREE.Vector3() },
        uDirtOffset: { value: new THREE.Vector2() },
        uFilm: { value: new THREE.Vector4(0, 0, VISOR_GRADE.filmEdge, 0) },
        uVeilColor: { value: new THREE.Vector3() },
        uInnerGlint: { value: VISOR_GRADE.innerGlint },
        uBrow: { value: 0 },
        uHazeCar: { value: new THREE.Vector4(0.5, 0.5, 0.1, 0.1) },
        uHazeCarAmp: { value: 0 },
        uHazeCarDepth: { value: 10 },
        // Water on the visor (wet variants).
        tWater: { value: null },
        tLens: { value: null },
        uWater: { value: 0 },
        uLensK: { value: VISOR_GRADE.lensK },
        uLensBlur: { value: VISOR_GRADE.lensBlur },
        uLensTaps: { value: 4 },
        uWaterMist: { value: 0 },
        uFog: { value: 0 },
        // Broadcast camera (broadcast variants).
        uJello: { value: new THREE.Vector4(0, 0, 0, 0) },
        uReprojectWorld: { value: new THREE.Matrix4() },
        uReprojectRigid: { value: new THREE.Matrix4() },
        uShutter: { value: 0 },
        // The lens (T6 re-aimed, D3; broadcast variants and PADOK_LENS_VEIL).
        uLensSun: { value: new THREE.Vector4(0.5, 0.5, 0, 0) },
        uLensGain: { value: new THREE.Vector4(0, 0, 4, 0) },
        uSunColor: { value: new THREE.Vector3(1, 1, 1) },
        tSunVis: { value: null },
        // Rigid car boxes (D2; every onboard variant). The typed arrays are
        // replaced per pass (UniformsUtils.clone shares typed arrays).
        uRigidCount: { value: 0 },
        uRigidUnion: { value: new THREE.Vector4(0, 0, -1, -1) },
        uRigidRect: { value: new Float32Array(RIGID_MAX * 4) },
        uRigidBox: { value: new Float32Array(RIGID_MAX * 16) },
        uRigidity: { value: new Float32Array(RIGID_MAX) },
        uRigidRange: { value: new Float32Array(RIGID_MAX * 2) },
        // The view ray of a UV (the rigid boxes and the road test).
        uViewRay: { value: new THREE.Vector4(1, 1, 0, 0) },
        // Haze slots above the cars ahead (car-ahead §2; every onboard variant).
        uHazeSeg: { value: new Float32Array(HAZE_SLOTS * 4) },
        uHazeShape: { value: new Float32Array(HAZE_SLOTS * 4) },
        uHazeNoise: { value: new Float32Array(HAZE_SLOTS * 4) },
        uHazeBox: { value: new THREE.Vector4(0, 0, -1, -1) },
        // Spray veil and the rain lights' glow in it (car-ahead §6.3).
        uSprayTau: { value: new Float32Array(SPRAY_TAU_SAMPLES) },
        uSprayGlow: { value: new Float32Array(SPRAY_GLOWS * 4) },
        uSpray: { value: new THREE.Vector4(0.5, 2, 0, 0) },
        uSprayColor: { value: new THREE.Vector3() },
    },
    vertexShader: /* glsl */ `
        varying vec2 vUv;
        void main() {
            vUv = uv;
            gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
        }
    `,
    fragmentShader: /* glsl */ `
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

        #ifdef PADOK_LENS_VEIL
        uniform vec4 uLensSun;
        uniform vec4 uLensGain;
        uniform vec3 uSunColor;
        uniform sampler2D tSunVis;
        const float VEIL_DIRT = ${VEIL_DIRT_GAIN.toFixed(4)};

        float lensVeilGain() {
            return uLensGain.x * texelFetch(tSunVis, ivec2(0), 0).g;
        }

        vec3 lensVeil(float gain, float dirt) {
            float r = length((vUv - uLensSun.xy) * vec2(uAspect, 1.0));
            float q = r / 0.35;
            return uSunColor * (gain * (0.7 * exp(-q * q) + 0.3 * exp(-r / 1.1)) * (1.0 + VEIL_DIRT * dirt));
        }
        #endif

        #ifdef PADOK_ONBOARD
        #include <packing>

        const float PUPIL_DIAMETER = 0.003;
        const float FOCUS_DISTANCE = 50.0;
        const float REFERENCE_LINES = 1080.0;
        uniform float uDefocusFloorTan;
        uniform vec4 uViewRay;
        uniform vec4 uGround;
        uniform mat4 uCarBox;
        uniform float uCarReach;
        uniform sampler2D tCarMask;
        uniform float uCarMask;
        const float CAR_BOX_EDGE = ${(1 + ONBOARD_CAR_BOX.soft).toFixed(4)};
        const float NEAR_REACH = ${GRADE_ONBOARD.nearReach.toFixed(4)};
        const int DEFOCUS_TAPS = ${DEFOCUS_TAPS};
        const float DIRT_RESPONSE = 8.0;
        ${vogelDiscGlsl(DEFOCUS_TAPS)}

        uniform float uVisorOn;
        uniform vec3 uDirtLevel;
        uniform vec2 uDirtOffset;
        uniform vec4 uFilm;
        uniform vec3 uVeilColor;
        uniform float uInnerGlint;
        uniform float uBrow;
        uniform vec4 uHazeCar;
        uniform float uHazeCarAmp;
        uniform float uHazeCarDepth;
        const float ABSORB_MAX = ${VISOR_GRADE.absorbMax.toFixed(4)};
        const float HAZE_PX = ${HAZE_AHEAD.px.toFixed(4)};
        const float HAZE_MAX_PX = ${HAZE_AHEAD.maxPx.toFixed(4)};
        #ifdef PADOK_CAR_AHEAD
        uniform float uRigidCount;
        uniform vec4 uRigidUnion;
        uniform vec4 uRigidRect[${RIGID_MAX}];
        uniform mat4 uRigidBox[${RIGID_MAX}];
        uniform float uRigidity[${RIGID_MAX}];
        uniform vec2 uRigidRange[${RIGID_MAX}];
        uniform vec4 uHazeSeg[${HAZE_SLOTS}];
        uniform vec4 uHazeShape[${HAZE_SLOTS}];
        uniform vec4 uHazeNoise[${HAZE_SLOTS}];
        uniform vec4 uHazeBox;
        uniform float uSprayTau[${SPRAY_TAU_SAMPLES}];
        uniform vec4 uSprayGlow[${SPRAY_GLOWS}];
        uniform vec4 uSpray;
        uniform vec3 uSprayColor;
        const int RIGID_MAX = ${RIGID_MAX};
        const float SPARK_RIGID = ${SPARK_RIGID_ALPHA.toFixed(1)};
        const float RIGID_REACH = ${RIGID_REACH.toFixed(4)};
        vec4 rigidRect = vec4(2.0, 2.0, -1.0, -1.0);
        vec2 rigidRange = vec2(0.0);
        float rigidAmount = 0.0;
        const int HAZE_SLOTS = ${HAZE_SLOTS};
        const float HAZE_DEPTH_MARGIN = ${RIVAL_HAZE.depthMargin.toFixed(4)};
        const float HAZE_CELL = ${(RIVAL_HAZE.cellTexels / 64).toFixed(6)};
        const float HAZE_CAP = ${RIVAL_HAZE.capScale.toFixed(4)};
        const float SPRAY_NEAR = ${SPRAY_VEIL.near.toFixed(4)};
        const float SPRAY_STEPS = ${((SPRAY_TAU_SAMPLES - 1) / Math.log(SPRAY_VEIL.far / SPRAY_VEIL.near)).toFixed(6)};
        const int SPRAY_LAST = ${SPRAY_TAU_SAMPLES - 1};
        const int SPRAY_GLOWS = ${SPRAY_GLOWS};
        const vec3 RAIN_RED = vec3(${floatList(SPRAY_VEIL.rainRed)});
        #endif

        #ifdef PADOK_VISOR_WET
        uniform sampler2D tWater;
        uniform sampler2D tLens;
        uniform float uWater;
        uniform float uLensK;
        uniform float uLensBlur;
        uniform float uLensTaps;
        uniform float uWaterMist;
        uniform float uFog;
        ${vogelDiscGlsl(4, 'LENS_DISC')}
        const float LENS_MINIFY = ${LENS_COST.maxMinify.toFixed(1)};
        #endif

        #ifdef PADOK_BROADCAST
        uniform vec4 uJello;
        uniform mat4 uReprojectWorld;
        uniform mat4 uReprojectRigid;
        uniform float uShutter;
        const float SHUTTER_CAP = ${SHUTTER.cap.toFixed(4)};
        const float SHUTTER_TAP_PX = ${SHUTTER.tapPx.toFixed(4)};
        const float SHUTTER_CHASSIS_TAP_PX = ${SHUTTER.chassisTapPx.toFixed(4)};
        const float SHUTTER_COCKPIT_DEPTH = ${SHUTTER.cockpitDepth.toFixed(4)};
        const float SHUTTER_LID_GUARD = ${SHUTTER.lidGuard.toFixed(4)};
        const float FLARE_T[4] = float[4](${floatList(FLARE.t)});
        const float FLARE_R[4] = float[4](${floatList(FLARE.radius)});
        const float FLARE_GAIN[4] = float[4](${floatList(FLARE.gain)});
        const vec3 FLARE_TINT[4] = vec3[4](${FLARE.tint.map((c) => `vec3(${floatList(c)})`).join(', ')});
        #endif

        float interleavedGradientNoise(vec2 p) {
            return fract(52.9829189 * fract(dot(p, vec2(0.06711056, 0.00583715))));
        }

        float viewDistance(vec2 p) {
            return -perspectiveDepthToViewZ(textureLod(tDepth, p, 0.0).r, uNear, uFar);
        }

        float coverage(float alpha) {
            return smoothstep(0.2, 0.6, alpha);
        }

        vec3 viewPoint(vec2 p, float dist) {
            return vec3((p * 2.0 - 1.0 + uViewRay.zw) * uViewRay.xy * dist, -dist);
        }

        float onGround(vec3 view) {
            return 1.0 - smoothstep(${GRADE_ONBOARD.groundHeight[0].toFixed(4)}, ${GRADE_ONBOARD.groundHeight[1].toFixed(4)}, dot(uGround.xyz, view) + uGround.w);
        }

        float worldWeight(vec2 p, float dist, float alpha) {
            float world = 1.0;
            if (uCarReach > 0.0) {
                if (dist < uCarReach) {
                    vec3 view = viewPoint(p, dist);
                    vec3 b = abs((uCarBox * vec4(view, 1.0)).xyz);
                    world = max(smoothstep(1.0, CAR_BOX_EDGE, max(max(b.x, b.y), b.z)), onGround(view));
                }
            } else {
                world = smoothstep(uRigidDepth.x, uRigidDepth.y, dist);
                if (world < 1.0) {
                    world = max(world, onGround(viewPoint(p, dist)));
                }
            }
            return mix(1.0, world * coverage(alpha), clamp(uOnboard, 0.0, 1.0));
        }

        vec2 texelCentre(vec2 p, vec2 size) {
            return (floor(p * size) + 0.5) / size;
        }

        float rigidPick(vec2 p, float alpha) {
            #ifdef PADOK_CAR_AHEAD
            float moves = clamp((alpha - 1.0) / SPARK_RIGID, 0.0, 1.0);
            rigidAmount = 0.0;
            if (uRigidCount > 0.0 && p.x >= uRigidUnion.x - RIGID_REACH && p.y >= uRigidUnion.y - RIGID_REACH
                && p.x <= uRigidUnion.z + RIGID_REACH && p.y <= uRigidUnion.w + RIGID_REACH) {
                float dist = viewDistance(p);
                vec4 view = vec4((p * 2.0 - 1.0 + uViewRay.zw) * uViewRay.xy * dist, -dist, 1.0);
                for (int i = 0; i < RIGID_MAX; i++) {
                    if (float(i) >= uRigidCount) {
                        break;
                    }
                    vec4 rect = uRigidRect[i];
                    if (p.x >= rect.x - RIGID_REACH && p.y >= rect.y - RIGID_REACH && p.x <= rect.z + RIGID_REACH && p.y <= rect.w + RIGID_REACH) {
                        vec3 b = abs((uRigidBox[i] * view).xyz);
                        bool inside = p.x >= rect.x && p.y >= rect.y && p.x <= rect.z && p.y <= rect.w && max(b.x, max(b.y, b.z)) <= 1.0;
                        if (inside) {
                            moves = max(moves, uRigidity[i]);
                        }
                        if (inside || rigidAmount == 0.0) {
                            rigidRect = rect;
                            rigidRange = uRigidRange[i];
                            rigidAmount = uRigidity[i];
                        }
                    }
                }
            }
            return 1.0 - moves;
            #else
            return 1.0;
            #endif
        }

        float rigidKeep(vec2 p, float alpha) {
            #ifdef PADOK_CAR_AHEAD
            float moves = clamp((alpha - 1.0) / SPARK_RIGID, 0.0, 1.0);
            if (rigidAmount > 0.0 && p.x >= rigidRect.x && p.y >= rigidRect.y && p.x <= rigidRect.z && p.y <= rigidRect.w) {
                float dist = viewDistance(p);
                moves = max(moves, rigidAmount * step(rigidRange.x, dist) * step(dist, rigidRange.y));
            }
            return 1.0 - moves;
            #else
            return 1.0;
            #endif
        }

        float cocRadius(float dist) {
            return PUPIL_DIAMETER * abs(1.0 / max(dist, 1e-3) - 1.0 / FOCUS_DISTANCE) * uFocalY * 0.25;
        }

        float nearField(float dist) {
            return 1.0 - smoothstep(uNearField.x, uNearField.y, dist);
        }

        #ifndef PADOK_BROADCAST
        float nearness(vec2 p, float dist) {
            return uCarMask > 0.5 ? textureLod(tCarMask, p, 0.0).r : nearField(dist);
        }

        bool haloNearby(vec2 p, vec2 ax, vec2 ay) {
            return uCarMask < 0.5 || max(max(textureLod(tCarMask, p, 0.0).r, textureLod(tCarMask, p + ax, 0.0).r),
                max(textureLod(tCarMask, p - ax, 0.0).r, max(textureLod(tCarMask, p + ay, 0.0).r, textureLod(tCarMask, p - ay, 0.0).r))) > 0.0;
        }

        vec4 nearFieldDefocus(vec2 uv, vec4 c0, float d0, vec2 size) {
            vec4 result = vec4(0.0, 0.0, 0.0, 1.0);
            float texel = 1.0 / size.y;
            float floorY = 0.5 - 0.5 * uDefocusFloorTan * uFocalY;
            float region = smoothstep(floorY, floorY + 0.02, uv.y);
            if (uCarMask < 0.5) {
                region = region * smoothstep(0.08, 0.16, uv.x) * (1.0 - smoothstep(0.84, 0.92, uv.x));
            }
            float centreCover = coverage(c0.a);
            if (region * centreCover > 0.0) {
                float limit = uDefocusPx / REFERENCE_LINES;
                vec2 ax = vec2(0.85 * limit / uAspect, 0.0);
                vec2 ay = vec2(0.0, 0.85 * limit);
                float nearest = haloNearby(uv, ax, ay) ? min(
                    min(d0, viewDistance(uv + ax)),
                    min(viewDistance(uv - ax), min(viewDistance(uv + ay), viewDistance(uv - ay)))
                ) : uFar;
                float reach = min(cocRadius(nearest), limit);
                if (nearest < (uCarMask > 0.5 ? NEAR_REACH : uNearField.y) && reach >= texel) {
                    float spin = 6.2831853 * interleavedGradientNoise(gl_FragCoord.xy);
                    mat2 rotation = mat2(cos(spin), sin(spin), -sin(spin), cos(spin));
                    float nearCoc = 0.5 * texel;
                    float centreCoc = min(cocRadius(d0), limit);
                    float centreNearness = step(nearCoc, centreCoc) * nearness(uv, d0);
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
                        float tapMask = uCarMask > 0.5 ? textureLod(tCarMask, q, 0.0).r : 1.0;
                        float tapDist = tapMask > 0.0 ? viewDistance(q) : uFar;
                        float tapCoc = min(cocRadius(tapDist), limit);
                        float tapCover = coverage(tap.a);
                        float tapNear = step(nearCoc, tapCoc) * (uCarMask > 0.5 ? tapMask : nearField(tapDist));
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
                        float own = (1.0 - centreNear) * (1.0 - smoothstep(0.0, 0.3, occlusion));
                        vec3 spilled = (1.0 - occlusion) * (1.0 - own) * farColor + occlusion * nearColor;
                        result = vec4(region * spilled, 1.0 - region + region * (1.0 - occlusion) * own);
                    }
                }
            }
            return result;
        }

        vec3 onboardColor(vec2 uv) {
            vec4 c0 = texture2D(tDiffuse, uv);
            float d0 = viewDistance(uv);
            vec2 size = vec2(textureSize(tDiffuse, 0));
            vec4 defocused = vec4(0.0, 0.0, 0.0, 1.0);
            if (uDefocusPx > 0.0) {
                defocused = nearFieldDefocus(uv, c0, d0, size);
            }

            vec3 own = c0.rgb;
            if (defocused.a > 0.001) {
                float onboard = clamp(uOnboard, 0.0, 1.0);
                vec2 dir = uv - mix(uCenter, uFlowCenter, onboard);
                float world0 = worldWeight(uv, d0, c0.a) * rigidPick(uv, c0.a);
                float flow = mix(1.0, clamp(uFlowDepth.x * (1.0 / max(d0, 1e-3) - 1.0 / uFar), 0.0, uFlowDepth.y), onboard);
                float mask = smoothstep(0.03, 0.35, length(dir * vec2(uAspect, 1.0)))
                    * uSpeed * uSpeed * world0 * flow;
                if (mask > 0.002) {
                    float jitter = interleavedGradientNoise(gl_FragCoord.xy) - 0.5;
                    vec3 sum = c0.rgb * world0;
                    float weight = world0;
                    for (int i = 1; i < 8; i++) {
                        vec2 o = texelCentre(uv - dir * ((float(i) + jitter) / 8.0) * 0.045 * mask, size);
                        vec4 tap = textureLod(tDiffuse, o, 0.0);
                        float w = worldWeight(o, viewDistance(o), tap.a) * rigidKeep(o, tap.a);
                        sum += tap.rgb * w;
                        weight += w;
                    }
                    own = sum / weight;
                }
            }
            return defocused.rgb + own * defocused.a;
        }
        #endif

        vec2 hazeAhead(vec2 uv) {
            vec2 result = uv;
            if (uHazeCarAmp > 0.0) {
                vec2 q = (vUv - uHazeCar.xy) / uHazeCar.zw;
                float r2 = dot(q, q);
                if (r2 < 1.0) {
                    float d0 = viewDistance(vUv);
                    float mask = (1.0 - r2) * (1.0 - r2)
                        * smoothstep(uHazeCarDepth - 1.5, uHazeCarDepth - 0.5, d0)
                        * worldWeight(vUv, d0, textureLod(tDiffuse, vUv, 0.0).a);
                    if (mask > 0.0) {
                        vec2 n = textureLod(tNoise, q * vec2(1.5, 3.0) + vec2(0.0, -2.2 * uTime), 0.0).xy - 0.5;
                        vec2 px = n * (2.0 * HAZE_PX * uHazeCarAmp * mask);
                        float len = length(px);
                        if (len > HAZE_MAX_PX) {
                            px *= HAZE_MAX_PX / len;
                        }
                        vec2 moved = uv + px * vec2(1.0 / uAspect, 1.0) / REFERENCE_LINES;
                        vec2 halfTexel = 0.5 / vec2(textureSize(tDiffuse, 0));
                        vec2 across = vec2(halfTexel.x, -halfTexel.y);
                        float nearest = min(
                            min(viewDistance(moved + halfTexel), viewDistance(moved - halfTexel)),
                            min(viewDistance(moved + across), viewDistance(moved - across))
                        );
                        if (nearest >= uHazeCarDepth - 1.5 && textureLod(tDiffuse, moved, 0.0).a >= 1.0) {
                            result = moved;
                        }
                    }
                }
            }
            return result;
        }

        #ifdef PADOK_CAR_AHEAD
        vec2 rivalHaze(vec2 uv) {
            vec2 result = uv;
            if (vUv.x >= uHazeBox.x && vUv.y >= uHazeBox.y && vUv.x <= uHazeBox.z && vUv.y <= uHazeBox.w) {
                float d0 = viewDistance(vUv);
                vec2 toHeight = vec2(uAspect, 1.0);
                vec2 offset = vec2(0.0);
                float cap = 0.0;
                float plume = uFar;
                for (int i = 0; i < HAZE_SLOTS; i++) {
                    vec4 shape = uHazeShape[i];
                    if (shape.z > 0.0) {
                        vec4 seg = uHazeSeg[i];
                        vec4 cells = uHazeNoise[i];
                        vec2 ab = (seg.zw - seg.xy) * toHeight;
                        vec2 ap = (vUv - seg.xy) * toHeight;
                        float h = clamp(dot(ap, ab) / max(dot(ab, ab), 1e-10), 0.0, 1.0);
                        float r = mix(shape.x, shape.y, h);
                        float d = length(ap - ab * h);
                        float depth = mix(shape.w, cells.w, h);
                        if (r > 0.0 && d < r && d0 >= depth - HAZE_DEPTH_MARGIN) {
                            float m = shape.z * (1.0 - smoothstep(0.35, 1.0, d / r)) * smoothstep(0.0, 0.15, h) * (1.0 - 0.6 * h);
                            vec2 q = vec2(h * cells.x - uTime * cells.z, (d / r) * cells.y) * HAZE_CELL;
                            vec2 n = 0.65 * textureLod(tNoise, q, 0.0).xy + 0.35 * textureLod(tNoise, q * 2.0 + 0.37, 0.0).xy - 0.5;
                            offset += n * (2.0 * m);
                            cap = max(cap, m);
                            plume = min(plume, depth);
                        }
                    }
                }
                float len = length(offset);
                if (len > 0.0) {
                    float limit = HAZE_CAP * cap;
                    if (len > limit) {
                        offset *= limit / len;
                    }
                    vec2 moved = uv + offset * vec2(1.0 / uAspect, 1.0);
                    vec2 halfTexel = 0.5 / vec2(textureSize(tDiffuse, 0));
                    vec2 across = vec2(halfTexel.x, -halfTexel.y);
                    float nearest = min(
                        min(viewDistance(moved + halfTexel), viewDistance(moved - halfTexel)),
                        min(viewDistance(moved + across), viewDistance(moved - across))
                    );
                    if (nearest >= plume - HAZE_DEPTH_MARGIN && textureLod(tDiffuse, moved, 0.0).a >= 1.0) {
                        result = moved;
                    }
                }
            }
            return result;
        }

        float sprayTau(float d) {
            float x = log(max(d, 1e-3) / SPRAY_NEAR) * SPRAY_STEPS;
            float tau = uSprayTau[0] * clamp(d / SPRAY_NEAR, 0.0, 1.0);
            if (x > 0.0) {
                float f = min(x, float(SPRAY_LAST));
                int i = int(floor(f));
                int j = min(i + 1, SPRAY_LAST);
                tau = mix(uSprayTau[i], uSprayTau[j], f - float(i));
            }
            return tau;
        }

        vec3 sprayVeil(vec3 col, vec2 uv) {
            float cover = coverage(textureLod(tDiffuse, uv, 0.0).a);
            float d = viewDistance(uv);
            float slope = (vUv.y - uSpray.x) * 2.0 / uFocalY;
            if (slope > 1e-4) {
                d = min(d, uSpray.y / slope);
            }
            vec3 result = mix(col, uSprayColor, (1.0 - exp(-sprayTau(d))) * cover);
            for (int i = 0; i < SPRAY_GLOWS; i++) {
                vec4 glow = uSprayGlow[i];
                if (glow.z > 0.0 && glow.w > 0.0) {
                    vec2 g = (vUv - glow.xy) * vec2(uAspect, 1.0) / glow.w;
                    result += RAIN_RED * (glow.z * exp(-dot(g, g)) * cover);
                }
            }
            return result;
        }
        #endif

        #ifdef PADOK_BROADCAST
        float rigidDepth(float depth, float dist, float alpha) {
            float trust = coverage(alpha) * step(uNear * SHUTTER_LID_GUARD, dist);
            return mix(viewZToPerspectiveDepth(-SHUTTER_COCKPIT_DEPTH, uNear, uFar), depth, trust);
        }

        vec3 shutterColor(vec2 uv) {
            vec4 c0 = texture2D(tDiffuse, uv);
            vec3 result = c0.rgb;
            if (uShutter > 0.0) {
                vec2 size = vec2(textureSize(tDiffuse, 0));
                float depth = textureLod(tDepth, uv, 0.0).r;
                float dist0 = -perspectiveDepthToViewZ(depth, uNear, uFar);
                float world0 = worldWeight(uv, dist0, c0.a) * rigidPick(uv, c0.a);
                vec4 clip = vec4(uv * 2.0 - 1.0, depth * 2.0 - 1.0, 1.0);
                vec4 world = uReprojectWorld * clip;
                vec4 rigid = uReprojectRigid * vec4(clip.xy, rigidDepth(depth, dist0, c0.a) * 2.0 - 1.0, 1.0);
                vec2 prevWorld = world.w > 1e-6 ? world.xy / world.w : clip.xy;
                vec2 prevRigid = rigid.w > 1e-6 ? rigid.xy / rigid.w : clip.xy;
                vec2 streak = (clip.xy - mix(prevRigid, prevWorld, world0)) * (0.5 * uShutter);
                float len = length(streak * vec2(uAspect, 1.0));
                if (len > SHUTTER_CAP) {
                    streak *= SHUTTER_CAP / len;
                    len = SHUTTER_CAP;
                }
                float px = len * size.y;
                if (px >= 0.75) {
                    bool chassis = world0 < 0.5;
                    int taps = int(clamp(ceil(px / (chassis ? SHUTTER_CHASSIS_TAP_PX : SHUTTER_TAP_PX)), 2.0, 10.0));
                    float jitter = chassis && px >= 2.0 * SHUTTER_CHASSIS_TAP_PX ? 0.5 : interleavedGradientNoise(gl_FragCoord.xy);
                    vec3 sum = vec3(0.0);
                    float weight = 0.0;
                    for (int i = 0; i < 10; i++) {
                        if (i >= taps) {
                            break;
                        }
                        float t = (float(i) + jitter) / float(taps) - 0.5;
                        vec2 q = texelCentre(uv - streak * t, size);
                        vec4 tap = textureLod(tDiffuse, q, 0.0);
                        float w = 1.0 - abs(worldWeight(q, viewDistance(q), tap.a) * rigidKeep(q, tap.a) - world0);
                        sum += tap.rgb * w;
                        weight += w;
                    }
                    if (weight > 1e-4) {
                        result = sum / weight;
                    }
                }
            }
            return result;
        }
        #endif

        #ifdef PADOK_VISOR_WET
        float lensDefocusLod(float slope) {
            float frameHeight = float(textureSize(tDiffuse, 0).y);
            float sourceHeight = float(textureSize(tLens, 0).y);
            return log2(max(1.0, uLensBlur * uLensK * min(slope * frameHeight, ${(1 / VISOR_GRADE.lensBlurBead).toFixed(1)}) * sourceHeight));
        }

        vec3 lensColor(vec2 n, float lod) {
            vec2 lensUv = clamp(vUv - uLensK * vec2(n.x / uAspect, n.y), 0.0, 1.0);
            vec3 result;
            if (uLensTaps > 1.5) {
                vec2 toUv = vec2(uLensBlur / uAspect, uLensBlur) * LENS_MINIFY;
                result = vec3(0.0);
                for (int i = 0; i < 4; i++) {
                    result += textureLod(tLens, clamp(lensUv + LENS_DISC[i] * toUv, 0.0, 1.0), lod).rgb;
                }
                result *= 0.25;
            } else {
                result = textureLod(tLens, lensUv, lod).rgb;
            }
            return result;
        }
        #endif
        #endif

        void main() {
            vec2 uv = vUv;

            // 1.
            if (uHaze.w > 0.0 && uHaze.z > 0.0) {
                vec2 d = (vUv - uHaze.xy) * vec2(uAspect, 1.0);
                float m = uHaze.w * (1.0 - smoothstep(uHaze.z * 0.3, uHaze.z, length(d)));
                vec2 n = texture2D(tNoise, vUv * vec2(6.0, 12.0) + vec2(0.0, -uTime * 1.6)).xy - 0.5;
                uv += n * 0.018 * m;
            }

            vec3 col;
            #ifdef PADOK_ONBOARD
                // 1c.
                uv = hazeAhead(uv);
                #ifdef PADOK_CAR_AHEAD
                uv = rivalHaze(uv);
                #endif
                #ifdef PADOK_BROADCAST
                // 1d.
                if (uJello.x > 0.0) {
                    float ph = uJello.z + uJello.w * (1.0 - vUv.y);
                    float mid = uJello.z + 0.5 * uJello.w;
                    uv += 0.5 * vec2(uJello.x * (sin(ph) - sin(mid)), uJello.y * (cos(ph) - cos(mid)));
                }
                // 2''.
                col = shutterColor(uv);
                #else
                col = onboardColor(uv);
                #endif

                #ifdef PADOK_CAR_AHEAD
                if (uSpray.z > 0.0) {
                    col = sprayVeil(col, uv);
                }
                #endif

                float outerDirt = 0.0;
                if (uVisorOn > 0.0 && uDirtLevel.x + uDirtLevel.y + uDirtLevel.z + uFilm.w > 0.0) {
                    float slide = uFilm.w > 0.0 ? uFilm.x : 0.0;
                    vec2 duv = vec2(vUv.x - slide, vUv.y / uAspect) + uDirtOffset;
                    vec4 marks = textureLod(tDirt, duv, 0.0);
                    float level = mix(uDirtLevel.x, uDirtLevel.y, marks.b);
                    float bias = mix(1.25 - 0.5 * vUv.y, 0.6 + 0.6 * vUv.y, marks.b);
                    float speck = 0.0;
                    if (marks.a > 0.004) {
                        float n = 0.1 + 0.9 * textureLod(tNoise, duv * 2.0, 0.0).r;
                        speck = marks.a * smoothstep(n - 0.1, n + 0.1, uDirtLevel.x) * (1.25 - 0.5 * vUv.y);
                    }
                    float cover = 1.0;
                    if (uFilm.w > 0.0) {
                        float y = vUv.y - 0.5;
                        float edgeX = uFilm.y + 0.05 * y * y - 0.04 * y;
                        cover = 1.0 - smoothstep(edgeX - uFilm.z, edgeX + uFilm.z, vUv.x);
                        float e = (vUv.x - edgeX) / 0.012;
                        e = exp(-e * e);
                        if (e > 0.01) {
                            vec3 prism = textureLod(tDiffuse, uv + vec2(0.004 * e, 0.0), 0.0).rgb;
                            col = mix(col, prism, e) * (1.0 + 0.04 * e);
                        }
                    }
                    outerDirt = clamp(marks.r * smoothstep(marks.g - 0.08, marks.g + 0.02, level) * bias + speck, 0.0, 1.0) * cover;
                    col *= mix(vec3(1.0), mix(vec3(0.80, 0.77, 0.70), vec3(0.74, 0.70, 0.52), marks.b), outerDirt * ABSORB_MAX);
                    col += uVeilColor * (outerDirt * 0.06 + uDirtLevel.z * 0.04 * cover);
                }

                #ifdef PADOK_VISOR_WET
                float dropGlint = 0.0;
                if (uWater > 0.0) {
                    vec4 water = textureLod(tWater, vUv, 0.0);
                    vec2 n = (water.rg * 255.0 - 128.0) / 127.0;
                    float lensLod = lensDefocusLod(max(abs(dFdx(n.x)), abs(dFdy(n.y))));
                    if (water.b + water.a > 0.004) {
                        float edge = smoothstep(0.7, 1.0, length(n));
                        if (water.a > 0.0) {
                            col = mix(col, textureLod(tLens, vUv, 0.0).rgb, min(0.5 * water.a, 1.0));
                        }
                        if (water.b > 0.0 && edge < 1.0) {
                            col = mix(col, lensColor(n, lensLod), 0.85 * water.b * (1.0 - edge));
                        }
                        float rim = edge * water.b;
                        col *= 1.0 - 0.35 * rim;
                        col = mix(col, uVeilColor, 0.06 * (water.b + water.a));
                        dropGlint = 0.35 * (0.5 * water.b + rim);
                    }
                    col = mix(col, uVeilColor, uWaterMist);
                    float breath = 0.4 + 0.6 * (1.0 - smoothstep(0.0, 0.6, vUv.y));
                    col = mix(col, uVeilColor * 1.1, uFog * breath);
                }
                #endif

                if (uDirt > 0.0) {
                    vec4 glow = textureLod(tBloom, vUv, 0.0);
                    vec3 visible = glow.rgb * glow.a;
                    float level = dot(visible, LUMA);
                    vec3 tint = min(visible / max(level, 1e-4), vec3(3.0));
                    float dirt = textureLod(tDirt, vec2(vUv.x, vUv.y / uAspect), 0.0).r;
                    float mask = uVisorOn > 0.0 ? uInnerGlint * dirt + outerDirt : dirt;
                    #ifdef PADOK_VISOR_WET
                    mask += dropGlint;
                    #endif
                    col += tint * (1.0 - exp(-DIRT_RESPONSE * level)) * mask * uDirt;
                }

                if (uBrow > 0.0) {
                    col *= 1.0 - uBrow * smoothstep(${HELMET_APERTURE.browStart.toFixed(2)}, ${HELMET_APERTURE.browEnd.toFixed(2)}, vUv.y + ${HELMET_APERTURE.browSkew.toFixed(2)} * (0.5 - vUv.x));
                }

                #ifdef PADOK_BROADCAST
                if (uLensGain.x + uLensGain.y > 0.0) {
                    float veilGain = lensVeilGain();
                    if (veilGain > 0.0) {
                        col += lensVeil(veilGain, textureLod(tDirt, vec2(vUv.x, vUv.y / uAspect), 0.0).r * uDirt);
                    }
                    float ghostVis = texelFetch(tSunVis, ivec2(0), 0).r * uLensGain.y;
                    if (ghostVis > 0.0) {
                        vec2 toCentre = vec2(0.5) - uLensSun.xy;
                        vec2 toHeight = vec2(uAspect, 1.0);
                        vec3 ghosts = vec3(0.0);
                        for (int i = 0; i < 4; i++) {
                            if (float(i) >= uLensGain.z) {
                                break;
                            }
                            float r = length((vUv - (uLensSun.xy + toCentre * FLARE_T[i])) * toHeight) / FLARE_R[i];
                            float g = 1.0 - smoothstep(0.0, 1.0, r);
                            ghosts += FLARE_TINT[i] * (FLARE_GAIN[i] * g * g);
                        }
                        col += uSunColor * ghosts * ghostVis;
                    }
                }
                #endif
            #else
                // 2.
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
                #ifdef PADOK_LENS_VEIL
                if (uLensGain.x > 0.0) {
                    float veilGain = lensVeilGain();
                    if (veilGain > 0.0) {
                        col += lensVeil(veilGain, 0.0);
                    }
                }
                #endif
            #endif

            // 3.
            col = max(mix(vec3(0.18), col, uContrast), 0.0);
            float luma = dot(col, LUMA);
            col = mix(vec3(luma), col, uSat);
            col *= uWarm;
            col += uLift * max(0.0, 1.0 - luma);
            col *= 1.0 + uSplitHigh * smoothstep(0.5, 1.5, luma);

            // 4.
            float d = distance(vUv, vec2(0.5));
            col *= 1.0 - smoothstep(0.55, 0.95, d) * (uVignette + 0.14 * uSpeed);

            // 5.
            float outLuma = max(dot(col, LUMA), 1e-4);
            float lsb = (1.0 / 255.0) * clamp(2.3 * pow(outLuma, 0.58), 0.15, 1.5);
            col += (hashPixel(gl_FragCoord.xy, uFrame) - 0.5) * lsb * uGrain;

            gl_FragColor = vec4(col, 1.0);
        }
    `,
};

/** Depth taps over the sun disc in the lens visibility pass (a Vogel disc). */
const SUN_TAPS = 24;

/**
 * The lens visibility pass (T6 re-aimed, D3; camera spec §3.1): one RGBA32F
 * texel, ping-pong, stepped once per game frame (lensPending). 24 Vogel taps
 * over the sun disc (in frame) or at the nearest frame edge (outside) count
 * the share that is sky beyond the sun sprite (view distance >= uDepth.z,
 * the sprite's own depth test) and not cockpit (coverage). R: the ghosts'
 * visibility (in frame only), G: the veil's, handing over outside the frame
 * to the hard-edged occluders there, uOffFrameVis (the halo hoop at the eye,
 * lens.offFrameVis) × the lens shade texel's A (U-SHADOW: the world's shade
 * at the lens, look-ahead guarded; a white texel without it), so the rise
 * and fall times and the reversal guard cover them as they cover the disc
 * (lensFlare.js lensVeilTarget); B: the flicker count, A: the lit state;
 * filtered exactly as lensFlare.js lensVisibilityStep (the selftest compares
 * them). uStep.y 0 restarts at the targets (first use, a cut).
 */
const LENS_VISIBILITY_SHADER = {
    name: 'PadokLensVisibility',
    uniforms: {
        tDepth: { value: null },
        tScene: { value: null },
        tPrev: { value: null },
        uTap: { value: new THREE.Vector4(0.5, 0.5, 0.004, 16 / 9) },
        uStep: { value: new THREE.Vector4(0, 0, 0, 0) },
        uDepthRange: { value: new THREE.Vector3(0.1, 1000, SUN_SPRITE_DISTANCE - 1) },
        tLensShade: { value: null },
        uOffFrameVis: { value: 1 },
    },
    fragmentShader: /* glsl */ `
        #include <packing>
        uniform sampler2D tDepth;
        uniform sampler2D tScene;
        uniform sampler2D tPrev;
        uniform sampler2D tLensShade;
        uniform vec4 uTap;
        uniform vec4 uStep;
        uniform vec3 uDepthRange;
        uniform float uOffFrameVis;
        varying vec2 vUv;

        ${vogelDiscGlsl(SUN_TAPS, 'SUN_TAPS')}

        void main() {
            float sum = 0.0;
            for (int i = 0; i < ${SUN_TAPS}; i++) {
                vec2 p = clamp(uTap.xy + SUN_TAPS[i] * uTap.z * vec2(1.0 / uTap.w, 1.0), 0.0, 1.0);
                float dist = -perspectiveDepthToViewZ(textureLod(tDepth, p, 0.0).r, uDepthRange.x, uDepthRange.y);
                sum += step(uDepthRange.z, dist) * smoothstep(0.2, 0.6, textureLod(tScene, p, 0.0).a);
            }
            float disc = sum / ${SUN_TAPS.toFixed(1)};
            float targetR = disc * uStep.z;
            float targetG = mix(disc, uOffFrameVis * texelFetch(tLensShade, ivec2(0), 0).a, uStep.w);
            vec4 prev = texelFetch(tPrev, ivec2(0), 0);
            vec4 next = vec4(targetR, targetG, 0.0, targetG > 0.5 ? 1.0 : 0.0);
            if (uStep.y > 0.0) {
                float lit = prev.a;
                float state = targetG > ${LENS_FILTER.stateHigh.toFixed(4)} ? 1.0 : (targetG < ${LENS_FILTER.stateLow.toFixed(4)} ? 0.0 : lit);
                float flips = prev.b * exp(-uStep.x / ${LENS_FILTER.flickerTau.toFixed(4)}) + abs(state - lit);
                float guard = smoothstep(${LENS_FILTER.flickerOn.toFixed(4)}, ${LENS_FILTER.flickerFull.toFixed(4)}, flips);
                float tauR = mix(${LENS_FILTER.ghostTau.toFixed(4)}, ${LENS_FILTER.guardTau.toFixed(4)}, guard);
                float tauG = mix(targetG > prev.g ? ${LENS_FILTER.veilRise.toFixed(4)} : ${LENS_FILTER.veilFall.toFixed(4)}, ${LENS_FILTER.guardTau.toFixed(4)}, guard);
                next = vec4(
                    prev.r + (targetR - prev.r) * (1.0 - exp(-uStep.x / tauR)),
                    prev.g + (targetG - prev.g) * (1.0 - exp(-uStep.x / tauG)),
                    flips,
                    state
                );
            }
            gl_FragColor = next;
        }
    `,
};

/**
 * The lens source (LENS_SOURCE): a box of scale × scale source texels
 * around this texel's centre, as (scale/2)² bilinear taps, each halfway
 * between four texel centres (a 2×2 average), at odd offsets ±1, ±3, …
 */
const LENS_SOURCE_TAPS = LENS_SOURCE.scale / 2;
const LENS_SOURCE_SHADER = {
    name: 'PadokLensSource',
    uniforms: {
        tDiffuse: { value: null },
        uTexel: { value: new THREE.Vector2(1 / 1920, 1 / 1080) },
    },
    fragmentShader: /* glsl */ `
        uniform sampler2D tDiffuse;
        uniform vec2 uTexel;
        varying vec2 vUv;

        void main() {
            vec3 sum = vec3(0.0);
            for (int j = 0; j < ${LENS_SOURCE_TAPS}; j++) {
                for (int i = 0; i < ${LENS_SOURCE_TAPS}; i++) {
                    vec2 offset = vec2(float(i), float(j)) * 2.0 - ${(LENS_SOURCE_TAPS - 1).toFixed(1)};
                    sum += textureLod(tDiffuse, vUv + offset * uTexel, 0.0).rgb;
                }
            }
            gl_FragColor = vec4(sum * ${(1 / (LENS_SOURCE_TAPS * LENS_SOURCE_TAPS)).toFixed(6)}, 1.0);
        }
    `,
};

/**
 * The onboard stages compile into their own programs. Behind a uniform branch
 * they cost the chase program registers even when skipped (ANGLE/D3D11, Iris
 * Plus, 1080p: +0.6 ms at rest, +1.7 ms at full speed), so chase and TV
 * cameras run the pre-onboard program, and the pilot, broadcast and wet
 * finishes each their own.
 */
const ONBOARD_DEFINES = Object.freeze({ PADOK_ONBOARD: 1 });
const ONBOARD_WET_DEFINES = Object.freeze({ PADOK_ONBOARD: 1, PADOK_VISOR_WET: 1 });
// The broadcast finishes always carry the lens (T6 is cockpit-only, no flag);
// the chase program gets PADOK_LENS_VEIL only with visualsV2 (createGradePass lensVeil).
const BROADCAST_DEFINES = Object.freeze({ PADOK_ONBOARD: 1, PADOK_BROADCAST: 1, PADOK_LENS_VEIL: 1 });
const BROADCAST_WET_DEFINES = Object.freeze({ PADOK_ONBOARD: 1, PADOK_BROADCAST: 1, PADOK_VISOR_WET: 1, PADOK_LENS_VEIL: 1 });
// The car-ahead stages (D2 rigid boxes, the plume slots, the spray veil) are
// compiled into the onboard finishes only with visualsV2 (createGradePass
// carAhead), whose raceLife feeds them: without it the onboard programs stay
// the living ones plus the lens (no register cost behind a skipped branch).
const CAR_AHEAD_DEFINES = Object.freeze({ PADOK_CAR_AHEAD: 1 });

/**
 * The grade pass: five program variants over one uniform set (chase/TV, and
 * the pilot and broadcast finishes, each dry and wet), picked per frame by
 * uOnboard, `variant` and uWater; the lens visibility pass (T6 re-aimed);
 * and the textures it owns (visor dirt, visor water, the lens source, the
 * 1×1 lens-shade stand-in). Without an onboard view (no cockpit for this
 * player) only the chase variant exists: no onboard program to link, no dirt
 * texture to generate, and no lens unless the chase lens is on (lensVeil,
 * visualsV2). Every resource is freed once with the pass.
 *
 * Program warm-up: linking the four big onboard programs and the meter back
 * to back blocked the main thread for 1.8–2.4 s on the Iris Plus with a cold
 * shader cache (0.9–1.5 s warm). With KHR_parallel_shader_compile the first
 * frame now links only the chase program (and whatever compileGradePrograms
 * already finished); the rest compile on the driver's threads
 * (pendingPrograms), are left PROGRAM_SETTLE_MS to the driver once linked
 * (settlingPrograms), then drawn once into a 1×1 target and used. Until then
 * the nearest drawable finish stands in: the style's dry one for a wet
 * frame, the other style's, else the chase program exactly as on a
 * depth-feedback frame (onboardFallback, the visor overlay takes the visor).
 * Without the extension a link cannot be waited for without blocking, so
 * everything links on the first frame as before. updateGradeView polls every
 * frame; compileGradePrograms starts every link early, for a loading screen
 * that waits on them; linkNow blocks until all are linked.
 *
 * Per-frame fields other code reads or sets:
 * - variant: 'onboard' | 'broadcast' (updateGradeView);
 * - onboardFallback: this onboard frame draws the chase program: the depth
 *   feedback loop (drawsIntoSampledDepth, predicted by updateGradeView from
 *   the last write target and confirmed by render()) or no onboard program
 *   linked yet; the visor overlay covers the visor then;
 * - lensPending: updateGradeView asks for one lens visibility step; render()
 *   draws it and clears the flag, so extra renders (photo, warm-up) never
 *   step it (living's sunMeterPending semantics, D9);
 * - onboardUsable: the onboard finish can draw on this composer (no depth
 *   feedback loop: always with PadokComposer); Game routes the spray veil to
 *   the fog path while it is false (car-ahead spec P0);
 * - sprayLive: this frame's spray veil is drawn in the grade (INT then keeps
 *   atmosphere.setVeil at 0: exactly one path per frame);
 * - postShutter: the shutter (s) the grade applies this frame, 0 when none
 *   (no broadcast, a reset, the chase fallback, or a stand-in while the
 *   broadcast program links): what residualShutter subtracts from the road's
 *   own motion filter;
 * - gradeBase: the circuit's grade as setGrade resolved it (writeOnboardGrade).
 */
class GradePass extends ShaderPass {
    /**
     * @param {{onboard?: boolean, aspect?: number, style?: 'broadcast'|'pilot', lensVeil?: boolean, carAhead?: boolean}} [options]
     *        style: the player's onboard style, whose programs link first;
     *        lensVeil: the chase/TV program carries the lens veil
     *        (PADOK_LENS_VEIL; Game passes visualsV2); carAhead: the onboard
     *        finishes carry the car-ahead stages (PADOK_CAR_AHEAD; visualsV2)
     */
    constructor({ onboard = true, aspect = 16 / 9, style = 'broadcast', lensVeil = false, carAhead = false } = {}) {
        super(GRADE_SHADER);
        // The chase material holds this same object, so it sees the swap too.
        unboxScalarUniforms(this.uniforms);
        // UniformsUtils.clone shares typed arrays: each pass owns its own.
        const u = this.uniforms;
        u.uRigidRect.value = new Float32Array(RIGID_MAX * 4);
        u.uRigidBox.value = new Float32Array(RIGID_MAX * 16);
        u.uRigidity.value = new Float32Array(RIGID_MAX);
        u.uRigidRange.value = new Float32Array(RIGID_MAX * 2);
        u.uHazeSeg.value = new Float32Array(HAZE_SLOTS * 4);
        u.uHazeShape.value = new Float32Array(HAZE_SLOTS * 4);
        u.uHazeNoise.value = new Float32Array(HAZE_SLOTS * 4);
        u.uSprayTau.value = new Float32Array(SPRAY_TAU_SAMPLES);
        u.uSprayGlow.value = new Float32Array(SPRAY_GLOWS * 4);
        this.chaseMaterial = this.material;
        this.chaseLens = lensVeil === true;
        if (this.chaseLens) {
            this.chaseMaterial.defines.PADOK_LENS_VEIL = 1;
        }
        this.carAhead = carAhead === true;
        const variant = (suffix, defines) => new THREE.ShaderMaterial({
            name: `${GRADE_SHADER.name}${suffix}`,
            defines: this.carAhead ? { ...defines, ...CAR_AHEAD_DEFINES } : { ...defines },
            uniforms: this.uniforms,
            vertexShader: GRADE_SHADER.vertexShader,
            fragmentShader: GRADE_SHADER.fragmentShader,
        });
        this.onboardMaterial = onboard ? variant('Onboard', ONBOARD_DEFINES) : null;
        this.onboardWetMaterial = onboard ? variant('OnboardWet', ONBOARD_WET_DEFINES) : null;
        this.broadcastMaterial = onboard ? variant('Broadcast', BROADCAST_DEFINES) : null;
        this.broadcastWetMaterial = onboard ? variant('BroadcastWet', BROADCAST_WET_DEFINES) : null;
        for (const material of this.#variants()) {
            // A fullscreen pass has no business with depth. On Ultra the
            // grade draws into the scene target (GTAO's swap), and the quad's
            // depth (z = 0) would be resolved into the depth texture the next
            // frame's soft particles and GTAO read.
            material.depthTest = false;
            material.depthWrite = false;
        }
        this.warmed = false;
        this.savedCenter = new THREE.Vector2();
        this.dirtTexture = onboard ? createVisorDirtTexture() : null;
        this.uniforms.tDirt.value = this.dirtTexture;
        this.waterTexture = onboard ? createWaterTexture(waterTextureWidth(aspect)) : null;
        this.uniforms.tWater.value = this.waterTexture;
        // A resized water texture holds no beads until the next rasterise.
        this.waterStale = true;
        // Seconds since the water texture was last rasterised (WATER_UPLOAD).
        this.waterClock = 1;
        // The aspect handed to rasterizeWater. A field that only ever holds a
        // number is stored unboxed, and a double passed to a call is boxed
        // into a fresh heap number every time (16 B per rainy frame). null
        // first keeps this one a tagged field, so the number stored in it is
        // passed as is; it is rewritten only when the aspect changes.
        this.waterAspect = null;
        this.waterAspectKey = -1.5;
        // LENS_COST: heavy rain drops the bead lens to one tap.
        this.lensLite = false;
        // The lens (T6 re-aimed): the visibility pass and the lens-shade
        // stand-in (a white texel until U-SHADOW's probe lens texel is bound).
        this.lensVis = onboard || this.chaseLens ? createLensVisibility() : null;
        this.lensShadeWhite = this.lensVis !== null ? createWhiteTexel() : null;
        u.tSunVis.value = this.lensVis !== null ? this.lensVis.targets[0].texture : null;
        if (this.lensVis !== null) {
            this.lensVis.material.uniforms.tLensShade.value = this.lensShadeWhite;
        }
        this.lensPending = false;
        this.lensInUse = false;
        this.lensVisCut = 0;
        // What the TV ghost pass draws this frame (createLensGhostPass).
        this.lensGhosts = 0;
        this.lensFov = 48;
        this.sprayLive = false;
        // setGradeFlickerSafe: no sun ghosts.
        this.flickerSafe = false;
        // Programs of passes that draw with this one's lens (the TV ghosts):
        // linked, warmed and awaited with the grade's own.
        this.extraPrograms = [];
        // The finish of the television's cameras (tvShutter.js), where a session has one.
        this.television = null;
        // LENS_SOURCE: sized to the read buffer and drawn once at warm-up and
        // after every resize (prepareLens), so no GPU texture is created on
        // the first wet frame mid-drive; then refreshed per lensRefresh.
        this.lensSource = onboard ? createLensSource() : null;
        this.uniforms.tLens.value = this.lensSource ? this.lensSource.target.texture : null;
        this.lensRefresh = LENS_SOURCE.refresh;
        // Frames since the copy's refresh pattern started (halves/alternate).
        this.lensPhase = 0;
        // The copy was refreshed on the last drawn frame (else redraw it whole).
        this.lensDrawnLast = false;
        // The wet program that last read the copy, and the cut it was drawn in.
        this.lensMaterial = null;
        this.lensCut = 0;
        this.lensCutDrawn = 0;
        // The copy's size and the water texture's width match the frame.
        this.lensPrepared = false;
        this.variant = 'onboard';
        // The finish whose programs link first (the player's style).
        this.preferredVariant = style === 'pilot' ? 'onboard' : 'broadcast';
        // Programs: the renderer they belong to; the drawable ones; those
        // linking in the background; those linked and left to the driver
        // (settleSince: performance.now() of the link, same index); those
        // drawable since the last render but not yet drawn once.
        this.renderer = null;
        this.programsReady = new Set();
        this.pendingPrograms = [];
        this.settlingPrograms = [];
        this.settleSince = new Float64Array(8);
        this.programSettleMs = PROGRAM_SETTLE_MS;
        this.programsToWarm = [];
        this.lastWriteTarget = null;
        this.onboardFallback = false;
        this.postShutter = 0;
        // Shutter history (T7): last frame's view-projection and cockpit
        // matrices, projection elements 0/5/10/14 and cut serial.
        this.shutterHistory = false;
        this.shutterCut = 0;
        this.shutterProjection = new Float64Array(4);
        this.prevViewProj = new THREE.Matrix4();
        this.prevCockpit = new THREE.Matrix4();
        this.gradeBase = null;
        this.disposed = false;
    }

    /**
     * The program variants this pass draws with.
     *
     * @returns {THREE.ShaderMaterial[]}
     */
    #variants() {
        return this.onboardMaterial
            ? [this.chaseMaterial, this.onboardMaterial, this.onboardWetMaterial, this.broadcastMaterial, this.broadcastWetMaterial]
            : [this.chaseMaterial];
    }

    /**
     * Every program the pass links: the variants, the lens visibility pass, the lens source.
     *
     * @returns {THREE.ShaderMaterial[]}
     */
    #programs() {
        const programs = this.#variants();
        if (this.lensVis) {
            programs.push(this.lensVis.material);
        }
        for (const material of this.extraPrograms) {
            programs.push(material);
        }
        if (this.lensSource) {
            programs.push(this.lensSource.material);
        }

        return programs;
    }

    /**
     * Background link order: the preferred style's dry finish (with the
     * lens visibility pass for broadcast), its wet one, then the other style's.
     *
     * @param {THREE.ShaderMaterial} material
     * @returns {number} Lower links first
     */
    #linkOrder(material) {
        const broadcastFirst = this.preferredVariant === 'broadcast';
        if (material === this.lensVis?.material) {
            return broadcastFirst ? 1 : 5;
        }
        if (material === this.lensSource?.material) {
            // With the preferred style's wet finish, which cannot draw without it.
            return 2;
        }
        const broadcast = material === this.broadcastMaterial || material === this.broadcastWetMaterial;
        const wet = material === this.onboardWetMaterial || material === this.broadcastWetMaterial;

        return (broadcast === broadcastFirst ? 0 : 3) + (wet ? 2 : 0);
    }

    /**
     * Whether a program can be drawn without a blocking link. Before the
     * first frame every program counts (the first frame links what it draws).
     *
     * @param {THREE.ShaderMaterial} material
     * @returns {boolean}
     */
    #drawable(material) {
        return !this.warmed || this.programsReady.has(material);
    }

    /**
     * The onboard program for this frame: the style's finish, wet while the
     * visor carries water, mist or fog (uWater > 0). While that program (or
     * the lens source a wet one reads) still links, the style's dry one
     * stands in, else the other style's dry one; null when no onboard program
     * is drawable yet (render() then takes the chase fallback).
     *
     * @returns {THREE.ShaderMaterial|null}
     */
    #onboardVariant() {
        const wet = this.uniforms.uWater.value > 0;
        const broadcast = this.variant === 'broadcast';
        const dry = broadcast ? this.broadcastMaterial : this.onboardMaterial;
        const wanted = wet ? (broadcast ? this.broadcastWetMaterial : this.onboardWetMaterial) : dry;
        if (this.#drawable(wanted) && (!wet || this.lensSource === null || this.#drawable(this.lensSource.material))) {
            return wanted;
        }
        if (this.#drawable(dry)) {
            return dry;
        }
        const other = broadcast ? this.onboardMaterial : this.broadcastMaterial;

        return this.#drawable(other) ? other : null;
    }

    /**
     * Whether an onboard program can draw this frame (else the chase
     * fallback does). Call only on a pass with onboard variants.
     *
     * @returns {boolean}
     */
    drawsOnboard() {
        return this.#onboardVariant() !== null;
    }

    /**
     * Whether this frame's onboard program is a broadcast one (it applies the
     * shutter, jello and flare). Call only on a pass with onboard variants.
     *
     * @returns {boolean}
     */
    drawsBroadcast() {
        const material = this.#onboardVariant();

        return material === this.broadcastMaterial || material === this.broadcastWetMaterial;
    }

    /**
     * Advances the background links: a program whose link finished is left
     * to the driver for programSettleMs, then becomes drawable (and queued
     * for render() to draw once). updateGradeView calls it every frame;
     * nothing to do once all are drawable. Allocation-free.
     */
    pollPrograms() {
        const pending = this.pendingPrograms;
        const settling = this.settlingPrograms;
        const renderer = this.renderer;
        if (renderer === null || (pending.length === 0 && settling.length === 0)) {
            return;
        }
        const now = performance.now();
        const since = this.settleSince;
        for (let i = pending.length - 1; i >= 0; i--) {
            const material = pending[i];
            if (programLinked(renderer, material)) {
                since[settling.length] = now;
                settling.push(material);
                pending[i] = pending[pending.length - 1];
                pending.pop();
            }
        }
        for (let i = settling.length - 1; i >= 0; i--) {
            if (now - since[i] >= this.programSettleMs) {
                const material = settling[i];
                this.programsReady.add(material);
                this.programsToWarm.push(material);
                const last = settling.length - 1;
                settling[i] = settling[last];
                since[i] = since[last];
                settling.pop();
            }
        }
    }

    /**
     * Starts every program's compile and link without waiting for it (with
     * KHR_parallel_shader_compile the driver links on its own threads).
     *
     * @param {THREE.WebGLRenderer} renderer
     * @returns {Set<THREE.Material>} Every program's material, for a caller that polls isReady()
     */
    compilePrograms(renderer) {
        if (this.renderer === null) {
            this.renderer = renderer;
        }
        const programs = this.#programs();
        compileMaterials(renderer, programs);

        return new Set(programs);
    }

    /**
     * Links every program now, blocking until each is done (the first frame's
     * warm-up included): for callers that prefer one stall to a stand-in
     * finish, and for tests.
     *
     * @param {THREE.WebGLRenderer} renderer
     * @param {THREE.WebGLRenderTarget} readBuffer Any target (its texture is bound as tDiffuse)
     */
    linkNow(renderer, readBuffer) {
        if (!this.warmed) {
            this.#warmUp(renderer, readBuffer);
        }
        for (const material of [...this.pendingPrograms.splice(0), ...this.settlingPrograms.splice(0)]) {
            this.programsToWarm.push(material);
        }
        this.#drawOnce(renderer, readBuffer, this.programsToWarm);
        this.programsToWarm.length = 0;
    }

    /**
     * ShaderPass.render with the variant uOnboard asks for. A draw that would
     * sample the bound depth texture through the write buffer's own attachment
     * (drawsIntoSampledDepth) takes the chase variant instead, and onboard its
     * radial blur is centred on the heading at the strength it had before the
     * cockpit was masked; the uniforms are restored after the draw, so
     * updateGradeView's values stand for the next frame. That frame flags
     * onboardFallback (so does a frame with no onboard program linked yet)
     * and steps the lens only if the chase program carries it. Programs that
     * became drawable since the last frame
     * are drawn once first (into a throwaway 1×1 target), so their first real
     * frame does no first-use work.
     *
     * @param {THREE.WebGLRenderer} renderer
     * @param {THREE.WebGLRenderTarget} writeBuffer
     * @param {THREE.WebGLRenderTarget} readBuffer
     * @param {number} [deltaTime]
     * @param {boolean} [maskActive]
     */
    render(renderer, writeBuffer, readBuffer, deltaTime, maskActive) {
        if (!this.warmed) {
            this.#warmUp(renderer, readBuffer);
        } else if (this.programsToWarm.length > 0) {
            this.#drawOnce(renderer, readBuffer, this.programsToWarm);
            this.programsToWarm.length = 0;
        }
        if (!this.lensPrepared) {
            this.#prepareLens(renderer, readBuffer);
        }
        const u = this.uniforms;
        const target = this.renderToScreen ? null : writeBuffer;
        this.lastWriteTarget = target;
        const onboard = u.uOnboard.value > 0 && this.onboardMaterial !== null;
        const stepLens = this.lensPending;
        this.lensPending = false;
        const variant = onboard ? this.#onboardVariant() : null;
        if (onboard) {
            this.onboardFallback = variant === null || drawsIntoSampledDepth(renderer, target, u.tDepth.value);
        }
        const television = !onboard && this.television?.on === true && this.#drawable(this.television.material)
            && u.tDepth.value !== null && !drawsIntoSampledDepth(renderer, target, u.tDepth.value);
        const chase = television ? this.television.material : this.chaseMaterial;
        const material = !onboard || this.onboardFallback ? chase : variant;
        if (stepLens) {
            // Only a program that shows the lens steps it; a frame that does
            // not restarts it at its targets when it is next used.
            const shows = material === this.broadcastMaterial || material === this.broadcastWetMaterial
                || (material === chase && this.chaseLens);
            if (shows && this.lensVis !== null && this.#drawable(this.lensVis.material) && u.tDepth.value !== null) {
                this.#stepLens(renderer, readBuffer);
            } else {
                this.lensInUse = false;
            }
        }
        if (!onboard || !this.onboardFallback) {
            if (material === this.onboardWetMaterial || material === this.broadcastWetMaterial) {
                this.#drawLensSource(renderer, readBuffer, material);
            } else {
                this.lensDrawnLast = false;
            }
            this.material = material;
            super.render(renderer, writeBuffer, readBuffer, deltaTime, maskActive);
            return;
        }
        this.lensDrawnLast = false;
        const speed = u.uSpeed.value;
        this.savedCenter.copy(u.uCenter.value);
        u.uSpeed.value = speed * ONBOARD_UNMASKED_SPEED;
        u.uCenter.value.copy(u.uFlowCenter.value);
        this.material = this.chaseMaterial;
        try {
            super.render(renderer, writeBuffer, readBuffer, deltaTime, maskActive);
        } finally {
            u.uSpeed.value = speed;
            u.uCenter.value.copy(this.savedCenter);
        }
    }

    /**
     * One lens visibility step: reads the last texel, writes the other one
     * from this frame's depth and coverage (readBuffer's alpha), and points
     * the grade (and the TV ghost pass) at it.
     *
     * @param {THREE.WebGLRenderer} renderer
     * @param {THREE.WebGLRenderTarget} readBuffer
     */
    #stepLens(renderer, readBuffer) {
        const vis = this.lensVis;
        const read = vis.targets[vis.index];
        const write = vis.targets[1 - vis.index];
        const lu = vis.material.uniforms;
        lu.tPrev.value = read.texture;
        lu.tScene.value = readBuffer.texture;
        lu.tDepth.value = this.uniforms.tDepth.value;
        renderer.setRenderTarget(write);
        this._fsQuad.material = vis.material;
        this._fsQuad.render(renderer);
        vis.index = 1 - vis.index;
        this.uniforms.tSunVis.value = write.texture;
    }

    /**
     * Whether the onboard finish can draw on this composer: false while the
     * grade writes into the target whose depth it samples on a
     * WEBGL_multisampled_render_to_texture context (Ultra without
     * PadokComposer). Game routes the spray veil to the fog path then.
     *
     * @returns {boolean}
     */
    get onboardUsable() {
        const renderer = this.renderer;

        return this.onboardMaterial !== null
            && !(renderer !== null && drawsIntoSampledDepth(renderer, this.lastWriteTarget, this.uniforms.tDepth.value));
    }

    /**
     * The lens source (LENS_SOURCE) of this frame, for a wet program:
     * readBuffer box-filtered into the small target, all of it or the half
     * lensRefresh asks for (see LENS_SOURCE). A resize, the first wet frame
     * after a dry one, a cut or a program switch redraws it whole.
     * ShaderPass.render binds the write target right after.
     *
     * @param {THREE.WebGLRenderer} renderer
     * @param {THREE.WebGLRenderTarget} readBuffer
     * @param {THREE.ShaderMaterial} material The wet program that reads it
     */
    #drawLensSource(renderer, readBuffer, material) {
        const resized = this.#sizeLensSource(readBuffer);
        const whole = resized || !this.lensDrawnLast || material !== this.lensMaterial || this.lensCut !== this.lensCutDrawn;
        this.lensDrawnLast = true;
        this.lensMaterial = material;
        this.lensCutDrawn = this.lensCut;
        const mode = this.lensRefresh;
        if (whole || mode === 'full') {
            this.lensPhase = 0;
            this.#drawLensPart(renderer, readBuffer, 0);
            return;
        }
        this.lensPhase = (this.lensPhase + 1) & 1023;
        if (mode === 'alternate') {
            if ((this.lensPhase & 1) === 0) {
                this.#drawLensPart(renderer, readBuffer, 0);
            }
            return;
        }
        // 'halves': bottom on odd frames, top on even ones.
        this.#drawLensPart(renderer, readBuffer, (this.lensPhase & 1) === 1 ? 1 : 2);
    }

    /**
     * Resizes the lens source to the read buffer (a resize reallocates it).
     *
     * @param {THREE.WebGLRenderTarget} readBuffer
     * @returns {boolean} true when it was resized
     */
    #sizeLensSource(readBuffer) {
        const target = this.lensSource.target;
        const scale = LENS_SOURCE.scale;
        const width = Math.max(1, Math.ceil(readBuffer.width / scale));
        const height = Math.max(1, Math.ceil(readBuffer.height / scale));
        if (target.width === width && target.height === height) {
            return false;
        }
        target.setSize(width, height);

        return true;
    }

    /**
     * One draw into the lens source: part 0 the whole copy, 1 its bottom
     * half, 2 its top half (a scissor on the target: three applies a target's
     * own scissor when it binds it).
     *
     * @param {THREE.WebGLRenderer} renderer
     * @param {THREE.WebGLRenderTarget} readBuffer
     * @param {number} part
     */
    #drawLensPart(renderer, readBuffer, part) {
        const source = this.lensSource;
        const target = source.target;
        const u = source.material.uniforms;
        u.tDiffuse.value = readBuffer.texture;
        u.uTexel.value.x = 1 / readBuffer.width;
        u.uTexel.value.y = 1 / readBuffer.height;
        if (part !== 0) {
            const half = target.height >> 1;
            target.scissor.x = 0;
            target.scissor.y = part === 1 ? 0 : half;
            target.scissor.z = target.width;
            target.scissor.w = part === 1 ? half : target.height - half;
            target.scissorTest = true;
        }
        renderer.setRenderTarget(target);
        this._fsQuad.material = source.material;
        this._fsQuad.render(renderer);
        if (part !== 0) {
            target.scissorTest = false;
            target.scissor.y = 0;
            target.scissor.w = target.height;
        }
        this.uniforms.tLens.value = target.texture;
    }

    /**
     * Sizes the lens source and the visor-water texture to the frame and
     * draws the copy once, so their GPU textures (and the copy's mip chain)
     * exist before the first wet frame: at warm-up, and on the first frame
     * after a resize (setSize), wet or dry. Skipped until the lens program is
     * drawable (a background link finishes first, drawOnce then retries).
     *
     * @param {THREE.WebGLRenderer} renderer
     * @param {THREE.WebGLRenderTarget} readBuffer
     */
    #prepareLens(renderer, readBuffer) {
        if (this.lensSource === null) {
            this.lensPrepared = true;
            return;
        }
        if (!this.#drawable(this.lensSource.material) || !this.programsReady.has(this.lensSource.material)) {
            return;
        }
        this.lensPrepared = true;
        const water = this.waterFor();
        if (water !== null && typeof renderer.initTexture === 'function') {
            renderer.initTexture(water);
        }
        const previous = renderer.getRenderTarget();
        this.#sizeLensSource(readBuffer);
        this.#drawLensPart(renderer, readBuffer, 0);
        renderer.setRenderTarget(previous);
        this.lensDrawnLast = false;
    }

    /**
     * EffectComposer calls this on every resize (and when the pass is added):
     * the lens source and the water texture are re-sized at the next frame.
     *
     * @param {number} width
     * @param {number} height
     */
    setSize(width, height) {
        super.setSize?.(width, height);
        this.lensPrepared = false;
    }

    /**
     * The first frame's program work (see the class comment). Without
     * KHR_parallel_shader_compile every program links now; with it, the chase
     * program and any that already finished (compileGradePrograms) are drawn
     * once, and the rest start linking in the background, the preferred
     * style's first. Game's warm-up renders frames behind the loading screen.
     *
     * @param {THREE.WebGLRenderer} renderer
     * @param {THREE.WebGLRenderTarget} readBuffer
     */
    #warmUp(renderer, readBuffer) {
        this.warmed = true;
        this.renderer = renderer;
        const parallel = renderer.extensions?.has?.('KHR_parallel_shader_compile') === true;
        const now = [];
        const later = [];
        for (const material of this.#programs()) {
            if (!parallel || material === this.chaseMaterial || programLinked(renderer, material)) {
                now.push(material);
            } else {
                later.push(material);
            }
        }
        if (later.length > 0) {
            later.sort((a, b) => this.#linkOrder(a) - this.#linkOrder(b));
            compileMaterials(renderer, later);
            for (const material of later) {
                this.pendingPrograms.push(material);
            }
        }
        this.#drawOnce(renderer, readBuffer, now);
    }

    /**
     * Draws each program once into a throwaway 1×1 target (every render
     * target gives the same program key: linear output, no tone mapping; no
     * feedback loop is possible): the link, if not done yet, and three's
     * first-use work happen here. The meter's own texels are not touched.
     *
     * @param {THREE.WebGLRenderer} renderer
     * @param {THREE.WebGLRenderTarget} readBuffer
     * @param {THREE.ShaderMaterial[]} materials
     */
    #drawOnce(renderer, readBuffer, materials) {
        if (materials.length === 0) {
            return;
        }
        const target = new THREE.WebGLRenderTarget(1, 1, { depthBuffer: false });
        const previous = renderer.getRenderTarget();
        this.uniforms.tDiffuse.value = readBuffer.texture;
        renderer.setRenderTarget(target);
        for (const material of materials) {
            if (this.lensVis !== null && material === this.lensVis.material) {
                // Its own texels are not touched (the 1×1 throwaway target).
                material.uniforms.tPrev.value = this.lensVis.targets[0].texture;
                material.uniforms.tScene.value = readBuffer.texture;
                material.uniforms.tDepth.value = this.uniforms.tDepth.value;
            }
            if (this.lensSource !== null && material === this.lensSource.material) {
                material.uniforms.tDiffuse.value = readBuffer.texture;
            }
            this._fsQuad.material = material;
            this._fsQuad.render(renderer);
            this.programsReady.add(material);
        }
        renderer.setRenderTarget(previous);
        target.dispose();
    }

    /**
     * The water texture at the size the pass's aspect (uAspect) asks for; a
     * resize reallocates it (rare, never per frame).
     *
     * @returns {THREE.DataTexture|null}
     */
    waterFor() {
        if (this.waterTexture === null) {
            return null;
        }
        const width = waterTextureWidth(this.uniforms.uAspect.value);
        if (this.waterTexture.image.width !== width) {
            this.waterTexture.dispose();
            this.waterTexture = createWaterTexture(width);
            this.uniforms.tWater.value = this.waterTexture;
            this.waterStale = true;
        }

        return this.waterTexture;
    }

    dispose() {
        if (this.disposed) {
            return;
        }
        this.disposed = true;
        this.pendingPrograms.length = 0;
        this.settlingPrograms.length = 0;
        this.programsToWarm.length = 0;
        this.programsReady.clear();
        this.renderer = null;
        this.lastWriteTarget = null;
        this.dirtTexture?.dispose();
        this.waterTexture?.dispose();
        this.onboardMaterial?.dispose();
        this.onboardWetMaterial?.dispose();
        this.broadcastMaterial?.dispose();
        this.broadcastWetMaterial?.dispose();
        if (this.lensVis) {
            this.lensVis.material.dispose();
            for (const target of this.lensVis.targets) {
                target.dispose();
            }
        }
        this.lensShadeWhite?.dispose();
        this.television?.material.dispose();
        if (this.lensSource) {
            this.lensSource.material.dispose();
            this.lensSource.target.dispose();
        }
        // ShaderPass.dispose frees this.material (and the quad): the chase one.
        this.material = this.chaseMaterial;
        super.dispose();
    }
}

/**
 * The TV camera's lens ghosts (camera spec §3.2, ultra plan v2 D3; behind
 * visualsV2): one instanced draw of GHOST_QUADS quads after the grade, six
 * aperture ghosts (rounded 9-gons with amber, green and magenta coatings) at
 * −k·s on the line from the sun through the centre, and the 9-blade iris's
 * 18-spike starburst on the sun, while the disc is in frame and visible (the
 * grade's lens visibility R). Positions come from uniforms, so nothing is
 * uploaded per frame; a quad whose gain is ~0 collapses in the vertex shader.
 *
 * Additive in colour (ONE, ONE), alpha untouched (ZERO, ONE), needsSwap
 * false: it adds into the frame the grade just wrote, never into the MSAA
 * scene target (a multisampled read buffer, Ultra without PadokComposer,
 * skips it). Ghosts are small and dim: no flash risk (spec §3.5).
 */
const GHOST_VERTEX = /* glsl */ `
    attribute vec4 aGhost;
    attribute vec3 aTint;
    uniform sampler2D tSunVis;
    uniform vec4 uGhostSun;
    uniform float uAspect;
    varying vec2 vLocal;
    varying vec3 vTint;
    varying float vStar;
    void main() {
        float visible = texelFetch(tSunVis, ivec2(0), 0).r * uGhostSun.z;
        vec2 s = (uGhostSun.xy * 2.0 - 1.0) * vec2(uAspect, 1.0);
        float star = step(0.5, aGhost.w);
        float gain = aGhost.z * visible * mix(smoothstep(0.05, 0.3, length(s)), 1.0, star);
        vec2 centre = mix(-aGhost.x * s, s, star);
        vLocal = position.xy;
        vTint = aTint * gain;
        vStar = star;
        gl_Position = gain < 1e-4
            ? vec4(2.0, 2.0, 2.0, 1.0)
            : vec4((centre + position.xy * aGhost.y * uGhostSun.w) / vec2(uAspect, 1.0), 0.0, 1.0);
    }
`;

const GHOST_FRAGMENT = /* glsl */ `
    uniform vec3 uSunColor;
    varying vec2 vLocal;
    varying vec3 vTint;
    varying float vStar;
    const float SECTOR = 6.2831853 / 9.0;
    void main() {
        float r = length(vLocal);
        float a = atan(vLocal.y, vLocal.x);
        vec3 light;
        if (vStar > 0.5) {
            float spikes = pow(abs(cos(9.0 * a)), 48.0);
            light = vTint * ((spikes * exp(-3.0 * r) + 0.25 * exp(-16.0 * r * r)) * (1.0 - smoothstep(0.8, 1.0, r)));
        } else {
            float edge = cos(0.5 * SECTOR) / cos(mod(a + 3.14159265, SECTOR) - 0.5 * SECTOR);
            float d = r / edge;
            light = vTint * ((1.0 - smoothstep(0.82, 1.0, d)) * (0.55 + 0.45 * d * d));
        }
        gl_FragColor = vec4(uSunColor * light, 1.0);
    }
`;

/**
 * @param {GradePass} gradePass The composer's grade pass (its lens visibility and TV lens state)
 * @returns {Pass}
 */
export function createLensGhostPass(gradePass) {
    return new LensGhostPass(gradePass);
}

class LensGhostPass extends Pass {
    /** @param {GradePass} gradePass */
    constructor(gradePass) {
        super();
        this.name = 'lens-ghosts';
        this.needsSwap = false;
        this.gradePass = gradePass;
        const tv = LENS_PROFILES.tv;
        const geometry = new THREE.InstancedBufferGeometry();
        geometry.setAttribute('position', new THREE.Float32BufferAttribute([-1, -1, 0, 1, -1, 0, 1, 1, 0, -1, 1, 0], 3));
        geometry.setIndex([0, 1, 2, 0, 2, 3]);
        const ghost = new Float32Array(GHOST_QUADS * 4);
        const tint = new Float32Array(GHOST_QUADS * 3);
        for (let i = 0; i < 6; i++) {
            ghost[i * 4] = tv.ghostK[i];
            ghost[i * 4 + 1] = tv.ghostRadius[i];
            ghost[i * 4 + 2] = tv.ghostGain[i];
            tint.set(tv.ghostTint[i], i * 3);
        }
        ghost[24] = 0;
        ghost[25] = tv.starburst.radius;
        ghost[26] = tv.starburst.gain;
        ghost[27] = 1;
        tint.set([1, 0.96, 0.9], 18);
        geometry.setAttribute('aGhost', new THREE.InstancedBufferAttribute(ghost, 4));
        geometry.setAttribute('aTint', new THREE.InstancedBufferAttribute(tint, 3));
        geometry.instanceCount = GHOST_QUADS;
        this.material = new THREE.ShaderMaterial({
            name: 'PadokLensGhosts',
            uniforms: {
                tSunVis: { value: null },
                uGhostSun: { value: new THREE.Vector4() },
                uAspect: { value: 16 / 9 },
                uSunColor: { value: new THREE.Vector3(1, 1, 1) },
            },
            vertexShader: GHOST_VERTEX,
            fragmentShader: GHOST_FRAGMENT,
            depthTest: false,
            depthWrite: false,
            toneMapped: false,
            blending: THREE.CustomBlending,
            blendEquation: THREE.AddEquation,
            blendSrc: THREE.OneFactor,
            blendDst: THREE.OneFactor,
            blendEquationAlpha: THREE.AddEquation,
            blendSrcAlpha: THREE.ZeroFactor,
            blendDstAlpha: THREE.OneFactor,
        });
        unboxScalarUniforms(this.material.uniforms);
        this.mesh = new THREE.Mesh(geometry, this.material);
        this.mesh.frustumCulled = false;
        this.camera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
        // The grade pass links (and warms) this program with its own.
        gradePass.extraPrograms.push(this.material);
        this.drawn = false;
    }

    render(renderer, writeBuffer, readBuffer) {
        const grade = this.gradePass;
        this.drawn = false;
        if (grade.disposed || !(grade.lensGhosts > 0) || readBuffer.samples > 0 || grade.lensVis === null) {
            return;
        }
        const u = this.material.uniforms;
        const gu = grade.uniforms;
        u.tSunVis.value = gu.tSunVis.value;
        const sun = u.uGhostSun.value;
        sun.x = gu.uLensSun.value.x;
        sun.y = gu.uLensSun.value.y;
        sun.z = grade.lensGhosts;
        sun.w = Math.sqrt(LENS_PROFILES.tv.ghostFovDeg / grade.lensFov);
        u.uAspect.value = gu.uAspect.value;
        u.uSunColor.value.copy(gu.uSunColor.value);
        const autoClear = renderer.autoClear;
        renderer.autoClear = false;
        renderer.setRenderTarget(this.renderToScreen ? null : readBuffer);
        renderer.render(this.mesh, this.camera);
        renderer.autoClear = autoClear;
        this.drawn = true;
    }

    dispose() {
        const extra = this.gradePass.extraPrograms;
        const index = extra.indexOf(this.material);
        if (index >= 0) {
            extra.splice(index, 1);
        }
        this.mesh.geometry.dispose();
        this.material.dispose();
    }
}

/**
 * Whether a program's background link is done (KHR_parallel_shader_compile:
 * a non-blocking query). A material that was never compiled counts as not.
 *
 * @param {THREE.WebGLRenderer} renderer
 * @param {THREE.Material} material
 * @returns {boolean}
 */
function programLinked(renderer, material) {
    const program = renderer.properties?.get(material)?.currentProgram;

    return program !== undefined && program !== null && program.isReady() === true;
}

/** Geometry and camera for renderer.compile: never drawn, so never uploaded. */
let compileGeometry = null;
const compileCamera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);

/**
 * renderer.compile for fullscreen-pass materials, keyed as the pass draws
 * them: into a render target (linear output, no tone mapping; a canvas-keyed
 * program would be a different one), on a plain position + uv mesh like
 * FullScreenQuad's. Starts the links without waiting for them.
 *
 * @param {THREE.WebGLRenderer} renderer
 * @param {THREE.Material[]} materials
 */
function compileMaterials(renderer, materials) {
    if (typeof renderer.compile !== 'function' || materials.length === 0) {
        return;
    }
    if (compileGeometry === null) {
        compileGeometry = new THREE.BufferGeometry();
        compileGeometry.setAttribute('position', new THREE.Float32BufferAttribute([-1, 3, 0, -1, -1, 0, 3, -1, 0], 3));
        compileGeometry.setAttribute('uv', new THREE.Float32BufferAttribute([0, 2, 0, 0, 2, 0], 2));
    }
    const group = new THREE.Group();
    for (const material of materials) {
        group.add(new THREE.Mesh(compileGeometry, material));
    }
    const previous = renderer.getRenderTarget();
    const target = new THREE.WebGLRenderTarget(1, 1, { depthBuffer: false });
    try {
        renderer.setRenderTarget(target);
        renderer.compile(group, compileCamera);
    } finally {
        renderer.setRenderTarget(previous);
        target.dispose();
    }
}

/**
 * Starts compiling every program of a grade pass without blocking, for a
 * loading screen that waits for them: Game.#warmup adds the returned
 * materials to the set its #awaitPrograms polls (program.isReady()), so the
 * pass's first render only draws each program once (the driver's last bit
 * of compiling, measured ~0.25 s for all six, behind the loading screen) and
 * no stand-in finish is ever shown. Optional: without it the pass links in
 * the background by itself. Without KHR_parallel_shader_compile isReady() is
 * true at once and the first render links as before. Once per pass (a
 * composer rebuild makes a new one).
 *
 * @param {ShaderPass} pass createGradePass's pass
 * @param {THREE.WebGLRenderer} renderer
 * @returns {Set<THREE.Material>}
 */
export function compileGradePrograms(pass, renderer) {
    return typeof pass?.compilePrograms === 'function' ? pass.compilePrograms(renderer) : new Set();
}

/**
 * Whether a draw into `target` would sample `depthTexture` while that texture
 * is attached to the bound framebuffer: a feedback loop WebGL 2 rejects with
 * INVALID_OPERATION, dropping the draw. A multisampled target draws into its
 * own renderbuffers and only resolves into the texture, which is safe, unless
 * three renders it through WEBGL_multisampled_render_to_texture (r180
 * WebGLTextures.useMultisampledRTT): then, as without MSAA, the texture itself
 * is the attachment.
 *
 * @param {THREE.WebGLRenderer} renderer
 * @param {THREE.WebGLRenderTarget|null} target null = the canvas
 * @param {THREE.Texture|null} depthTexture
 * @returns {boolean}
 */
function drawsIntoSampledDepth(renderer, target, depthTexture) {
    if (target === null || depthTexture === null || target.depthTexture !== depthTexture) {
        return false;
    }

    return !(target.samples > 0) || renderer.extensions?.has('WEBGL_multisampled_render_to_texture') === true;
}

/**
 * The visor-water texture (WATER_TEXTURE), cleared. Uploaded whole whenever
 * the beads change (a partial upload allocates an update range per call).
 *
 * @param {number} width
 * @returns {THREE.DataTexture}
 */
function createWaterTexture(width) {
    const height = WATER_TEXTURE.height;
    const data = new Uint8Array(width * height * 4);
    const [r, g, b, a] = WATER_TEXTURE.clear;
    for (let i = 0; i < data.length; i += 4) {
        data[i] = r;
        data[i + 1] = g;
        data[i + 2] = b;
        data[i + 3] = a;
    }
    const water = new THREE.DataTexture(data, width, height, THREE.RGBAFormat, THREE.UnsignedByteType);
    water.name = 'padok-visor-water';
    water.magFilter = THREE.LinearFilter;
    water.minFilter = THREE.LinearFilter;
    water.generateMipmaps = false;
    water.needsUpdate = true;

    return water;
}

/**
 * The lens visibility pass: two 1×1 RGBA float targets (ping-pong) and its
 * program. Four channels, not the spec's RG: the flicker count and the lit
 * state ride along. 32-bit, not 16: a half float stalls a slow filter up to
 * ~1 % short of its target (the increment rounds away), and wherever the
 * composer runs (WebGL 2 with EXT_color_buffer_float, which its RGBA16F MSAA
 * target already needs) RGBA32F renders too. 32 B of memory in all.
 *
 * @returns {{material: THREE.ShaderMaterial, targets: THREE.WebGLRenderTarget[], index: number}}
 */
function createLensVisibility() {
    const options = {
        type: THREE.FloatType,
        depthBuffer: false,
        minFilter: THREE.NearestFilter,
        magFilter: THREE.NearestFilter,
        generateMipmaps: false,
    };
    const uniforms = THREE.UniformsUtils.clone(LENS_VISIBILITY_SHADER.uniforms);
    const material = new THREE.ShaderMaterial({
        name: LENS_VISIBILITY_SHADER.name,
        uniforms,
        vertexShader: GRADE_SHADER.vertexShader,
        fragmentShader: LENS_VISIBILITY_SHADER.fragmentShader,
        depthTest: false,
        depthWrite: false,
        toneMapped: false,
    });
    const targets = [new THREE.WebGLRenderTarget(1, 1, options), new THREE.WebGLRenderTarget(1, 1, options)];
    targets[0].texture.name = 'padok-lens-visibility-a';
    targets[1].texture.name = 'padok-lens-visibility-b';

    return { material, targets, index: 0 };
}

/**
 * A 1×1 white RGBA8 texel: the lens-shade stand-in (a fully lit lens) until
 * U-SHADOW's probe lens texel is bound (view.lensShade).
 *
 * @returns {THREE.DataTexture}
 */
function createWhiteTexel() {
    const texel = new THREE.DataTexture(new Uint8Array([255, 255, 255, 255]), 1, 1, THREE.RGBAFormat, THREE.UnsignedByteType);
    texel.name = 'padok-lens-shade-white';
    texel.magFilter = THREE.NearestFilter;
    texel.minFilter = THREE.NearestFilter;
    texel.generateMipmaps = false;
    texel.needsUpdate = true;

    return texel;
}


/**
 * The lens source (LENS_SOURCE): its program and a HalfFloat target, 1×1
 * until the first wet frame sizes it.
 *
 * @returns {{material: THREE.ShaderMaterial, target: THREE.WebGLRenderTarget}}
 */
function createLensSource() {
    const uniforms = THREE.UniformsUtils.clone(LENS_SOURCE_SHADER.uniforms);
    const material = new THREE.ShaderMaterial({
        name: LENS_SOURCE_SHADER.name,
        uniforms,
        vertexShader: GRADE_SHADER.vertexShader,
        fragmentShader: LENS_SOURCE_SHADER.fragmentShader,
        depthTest: false,
        depthWrite: false,
        toneMapped: false,
    });
    // Mip-mapped: the lens reads the level of a bead's defocus (lensDefocusLod).
    // three regenerates the chain after each draw into it (a few µs at 1/8).
    const target = new THREE.WebGLRenderTarget(1, 1, {
        type: THREE.HalfFloatType,
        depthBuffer: false,
        minFilter: THREE.LinearMipmapLinearFilter,
        magFilter: THREE.LinearFilter,
        generateMipmaps: true,
    });
    target.texture.name = 'padok-lens-source';

    return { material, target };
}

/**
 * Грейдът на пистата: първо новата таблица circuit.look (atmosphere
 * пакетът), после старото място в atmosphere, иначе празно (= defaults).
 *
 * @param {object} circuit Стилът от circuits.js
 * @returns {object} Частичен грейд със същите ключове като GRADE_DEFAULTS
 */
export function gradeFor(circuit) {
    return circuit?.look?.grade ?? circuit?.atmosphere?.grade ?? {};
}

/**
 * Създава ShaderPass-а на грейда с шумовата текстура и стойностите на пистата.
 *
 * @param {{grade?: object, saturationScale?: number, aspect?: number, onboard?: boolean,
 *          style?: 'broadcast'|'pilot', lensVeil?: boolean, carAhead?: boolean}} [options]
 *        saturationScale компенсира tone mapping-а (AgX десатурира спрямо ACES);
 *        aspect = ширина/височина на canvas-а (Game.resize го обновява);
 *        onboard = false when the player has no cockpit view: the chase
 *        variant only, and updateGradeView always reports inactive;
 *        style = the player's effective onboard style, whose programs link
 *        first (see GradePass; default broadcast, the desktop default);
 *        lensVeil = the chase/TV program carries the lens veil (D3,
 *        PADOK_LENS_VEIL; Game passes visualsV2): without it the chase
 *        program is the pinned pre-onboard one exactly;
 *        carAhead = the onboard finishes carry D2's rigid boxes, the plume
 *        slots and the spray veil (PADOK_CAR_AHEAD; Game passes visualsV2,
 *        whose raceLife feeds them)
 * @returns {ShaderPass}
 */
export function createGradePass({ grade = {}, saturationScale = 1, aspect = 16 / 9, onboard = true, style = 'broadcast', lensVeil = false, carAhead = false } = {}) {
    const pass = new GradePass({ onboard, aspect, style, lensVeil, carAhead });
    // Текстурата се закача СЛЕД клонирането на uniform-ите: UniformsUtils.clone
    // клонира и Texture обекти, а ние искаме споделения от noiseTex.js.
    pass.uniforms.tNoise.value = getNoiseTexture(64);
    pass.uniforms.uAspect.value = aspect;
    if (grade.fineBlur === true) {
        fineSpeedBlur(pass.chaseMaterial);
    }
    setGrade(pass, grade, saturationScale);

    return pass;
}

/**
 * The speed blur in 16 steps, each shifted a little from pixel to pixel: eight
 * even ones combed photographed twigs against the sky into dotted lines
 * (circuits.js realNature). Before the program's first link; every other
 * circuit and tier keeps its text.
 *
 * @param {THREE.ShaderMaterial} material  The chase program
 */
function fineSpeedBlur(material) {
    const [loop, step, share] = ['for (int i = 0; i < 8; i++) {', 'vec2 o = uv - dir * (float(i) / 8.0) * 0.045 * mask;', 'col *= 0.125;'];
    const text = material.fragmentShader;
    if (![loop, step, share].every((part) => text.split(part).length === 2)) {
        throw new Error('fineSpeedBlur: the speed blur has another text');
    }
    material.fragmentShader = text
        .replace(loop, `float combed = 0.5 * (fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715)))) - 0.5);
                    for (int i = 0; i < 16; i++) {`)
        .replace(step, 'vec2 o = uv - dir * ((float(i) + combed) / 16.0) * 0.045 * mask;')
        .replace(share, 'col *= 0.0625;');
}

/**
 * Прилага (частичен) грейд върху жив pass — без нова програма, само uniform-и.
 * The resolved values are also kept in pass.gradeBase: the onboard composer
 * (writeOnboardGrade) multiplies the visor tint onto them and puts them back
 * whenever the view leaves the helmet. Anything that changes the grade must
 * come through here.
 *
 * @param {ShaderPass} pass
 * @param {object} [grade] Частичен обект с ключовете на GRADE_DEFAULTS
 * @param {number} [saturationScale=1]
 */
export function setGrade(pass, grade = {}, saturationScale = 1) {
    const resolved = { ...GRADE_DEFAULTS, ...grade };
    const u = pass.uniforms;
    u.uSat.value = resolved.sat * saturationScale;
    u.uWarm.value.fromArray(resolved.warm);
    u.uLift.value.fromArray(resolved.lift);
    u.uSplitHigh.value.fromArray(resolved.splitHigh);
    u.uContrast.value = resolved.contrast;
    u.uVignette.value = resolved.vignette;
    u.uGrain.value = resolved.grain;
    u.uAberration.value = resolved.aberration;
    if (!pass.gradeBase) {
        pass.gradeBase = { sat: 0, warm: new Float64Array(3), contrast: 0, grain: 0 };
    }
    const base = pass.gradeBase;
    base.sat = u.uSat.value;
    base.warm[0] = u.uWarm.value.x;
    base.warm[1] = u.uWarm.value.y;
    base.warm[2] = u.uWarm.value.z;
    base.contrast = u.uContrast.value;
    base.grain = u.uGrain.value;
}

/**
 * The onboard grade composer (plan X7): the circuit's grade (pass.gradeBase)
 * times the visor tint (VISOR_TINT_SMOKE blended by `tint`) and the style's
 * grade multipliers (camera-modes T8, owner D9: off, all 1). updateGradeView
 * runs the same composer every frame, with the view's values while the
 * onboard pass is live and the base otherwise, so chase and TV frames always
 * get exactly the base grade. This writer follows the same rule: while
 * uOnboard is 0 (chase, TV, a chase-only pass) it writes the base whatever
 * the values. Allocation-free.
 *
 * @param {ShaderPass} pass
 * @param {{tint?: number, styleSat?: number, styleContrast?: number, grainGain?: number}} [values]
 */
export function writeOnboardGrade(pass, { tint = 0, styleSat = 1, styleContrast = 1, grainGain = 1 } = {}) {
    const values = _gradeValues;
    values.tint = tint;
    values.styleGrade.sat = styleSat;
    values.styleGrade.contrast = styleContrast;
    values.styleGrade.grain = grainGain;
    writeOnboardGradeFor(pass, pass.uniforms.uOnboard.value > 0 ? values : null);
}

/** writeOnboardGrade's arguments in the view's shape (reused). */
const _gradeValues = { tint: 0, styleGrade: { sat: 1, contrast: 1, grain: 1 } };

/**
 * The bloom composite UnrealBloomPass blends over the scene (half resolution,
 * alpha = its blend weight). An internal three field, hence one accessor.
 *
 * @param {import('three/addons/postprocessing/UnrealBloomPass.js').UnrealBloomPass|null|undefined} bloomPass
 * @returns {THREE.Texture|null}
 */
export function bloomTextureOf(bloomPass) {
    return bloomPass?.renderTargetsHorizontal?.[0]?.texture ?? null;
}

/**
 * Binds the textures the onboard stages read. Call after every composer
 * (re)build — they belong to that composer and die with it.
 *
 * @param {ShaderPass} pass The grade pass
 * @param {{depthTexture?: THREE.DepthTexture|null, bloomPass?: object|null, carMask?: {texture: THREE.Texture}|null}} inputs
 *        depthTexture = the scene target's resolved depth; bloomPass = the
 *        composer's UnrealBloomPass (for the visor dirt), null without bloom;
 *        carMask = the composer's createOnboardCarMask (the halo's near
 *        field), null without one
 */
export function bindGradeInputs(pass, { depthTexture = null, bloomPass = null, carMask = null } = {}) {
    pass.uniforms.tDepth.value = depthTexture?.isDepthTexture ? depthTexture : null;
    pass.uniforms.tBloom.value = bloomTextureOf(bloomPass);
    pass.uniforms.tCarMask.value = carMask?.texture ?? null;
}

/**
 * Makes the bloom composite leave scene alpha alone, so the cockpit coverage
 * mask survives to the grade pass. Colour is unchanged: the same
 * (SRC_ALPHA, ONE) add as AdditiveBlending; alpha becomes (ZERO, ONE).
 * Harmless before the cockpit writes the mask (nothing after bloom reads
 * alpha but the grade, and the canvas has alpha: false).
 *
 * @param {object|null|undefined} bloomPass UnrealBloomPass
 * @returns {boolean} false when the pass has no blend material (three changed)
 */
export function preserveSceneAlpha(bloomPass) {
    const material = bloomPass?.blendMaterial;
    if (!material?.isMaterial) {
        return false;
    }
    material.blending = THREE.CustomBlending;
    material.blendEquation = THREE.AddEquation;
    material.blendSrc = THREE.SrcAlphaFactor;
    material.blendDst = THREE.OneFactor;
    material.blendEquationAlpha = THREE.AddEquation;
    material.blendSrcAlpha = THREE.ZeroFactor;
    material.blendDstAlpha = THREE.OneFactor;

    return true;
}

/**
 * The onboard car mask (car spec D3, errata E31, car wave 4 W4-13): the
 * player's halo hoop and pillar as coverage, so the pilot's near-field
 * defocus blurs exactly them while the mirror glass, which sits inside the
 * halo's depth range on the P26, stays sharp.
 *
 * A pass of its own in the composer, after the RenderPass and before the
 * grade, into a target of its own at ONBOARD_CAR_MASK.scale (R8, linear, no
 * depth, no mips): the hoop and the pillar write 1 with one stock
 * MeshBasicMaterial program, on the parts' own geometry, at the world
 * matrices the scene render left them. 0.06–0.07 ms on the Iris Plus at 1080p
 * (ONBOARD_CAR_MASK has the alternatives measured). Nothing is depth-tested:
 * the halo is the nearest thing in the car but where its legs and the
 * pillar's foot run into the body (0.5 % of its projection, measured on the
 * template); those body pixels count as halo and blur with it. A depth
 * occluder there (the LOD0 body) cost +0.09 ms. Camera-space cockpit layers
 * over the halo are excluded by coverage (alpha), as always.
 *
 * Only the halo is marked. The car's rigidity needs no mask: the car box
 * (uCarBox) and the road test (uGround) classify it from depth, in the grade
 * itself, at every head yaw (setMeshes takes rig.parts as it is; its body is
 * not used). A part that does not draw its own depth (the pillar's ghost, a
 * hidden part) is not marked: the world behind it is not near.
 *
 * Wiring (Game.js): create it with the composer, insert `pass` right before
 * the grade, bindGradeInputs(grade, { …, carMask }), compile() and warm() in
 * the warm-up, setMeshes(rig.parts) whenever the car attaches, and every
 * frame before the composer renders hand update(camera, onboard && the
 * defocus runs) to updateGradeView as view.carMask. Allocation-free per
 * frame. The composer disposes it with its passes. Phones, tier R and
 * desktop Low have no composer and get no mask.
 *
 * @returns {{pass: Pass, texture: THREE.Texture, target: THREE.WebGLRenderTarget, scene: THREE.Scene,
 *            material: THREE.MeshBasicMaterial, meshes: THREE.Mesh[],
 *            setMeshes: (parts: {halo?: THREE.Mesh|null, haloPillar?: THREE.Mesh|null, body?: THREE.Mesh|null}|null) => void,
 *            update: (camera: THREE.Camera|null, active: boolean) => boolean, draw: (renderer: THREE.WebGLRenderer) => void,
 *            compile: (renderer: THREE.WebGLRenderer, camera: THREE.Camera) => Set<THREE.Material>,
 *            warm: (renderer: THREE.WebGLRenderer, camera: THREE.Camera) => void,
 *            setSize: (width: number, height: number) => void, dispose: () => void}}
 */
export function createOnboardCarMask() {
    const target = new THREE.WebGLRenderTarget(1, 1, {
        format: THREE.RedFormat,
        type: THREE.UnsignedByteType,
        minFilter: THREE.LinearFilter,
        magFilter: THREE.LinearFilter,
        generateMipmaps: false,
        depthBuffer: false,
        stencilBuffer: false,
    });
    target.texture.name = 'car-onboard-mask';
    const material = new THREE.MeshBasicMaterial({ name: 'car-onboard-mask', color: 0xffffff, depthTest: false, depthWrite: false, fog: false, toneMapped: false });
    const placeholder = new THREE.BufferGeometry();
    const scene = new THREE.Scene();
    // The meshes take their world matrices in onBeforeRender: nothing to update.
    scene.matrixWorldAutoUpdate = false;
    const meshes = ['halo', 'halo-pillar'].map((part) => {
        const mesh = new THREE.Mesh(placeholder, material);
        mesh.name = `car-onboard-mask-${part}`;
        mesh.frustumCulled = false;
        mesh.matrixAutoUpdate = false;
        mesh.matrixWorldAutoUpdate = false;
        mesh.visible = false;
        mesh.userData.source = null;
        mesh.onBeforeRender = copySourceMatrix;
        scene.add(mesh);
        return mesh;
    });
    const clearColour = new THREE.Color();
    let view = null;
    let disposed = false;

    const mask = {
        pass: null,
        texture: target.texture,
        target,
        scene,
        material,
        meshes,
        /**
         * The player's parts (rig.parts when the car attaches; null when it
         * is gone): the halo hoop and pillar to mark (`body` is not used).
         * Shared geometry: the mask never disposes it.
         *
         * @param {{halo?: THREE.Mesh|null, haloPillar?: THREE.Mesh|null, body?: THREE.Mesh|null}|null} parts
         */
        setMeshes(parts) {
            const sources = [parts?.halo ?? null, parts?.haloPillar ?? null];
            for (let i = 0; i < meshes.length; i++) {
                const source = !disposed && sources[i]?.isMesh === true ? sources[i] : null;
                meshes[i].userData.source = source;
                meshes[i].geometry = source !== null ? source.geometry : placeholder;
                meshes[i].visible = false;
            }
            view = null;
        },
        /**
         * Arms this frame's mask: drawn when `active` and the hoop or the
         * pillar draws with its own depth. Call before the composer renders.
         *
         * @param {THREE.Camera|null} camera The camera the composer renders with
         * @param {boolean} active Onboard, and the near-field defocus runs
         * @returns {boolean} Whether the halo is in the mask this frame (view.carMask)
         */
        update(camera, active) {
            let drawn = false;
            const live = active === true && !disposed && camera !== null;
            for (let i = 0; i < meshes.length; i++) {
                const source = meshes[i].userData.source;
                const on = live && source !== null && drawsOwnDepth(source);
                meshes[i].visible = on;
                drawn = drawn || on;
            }
            view = drawn ? camera : null;
            return drawn;
        },
        /**
         * Draws the armed mask into `target` (the pass's render): nothing
         * unless update() armed it this frame.
         *
         * @param {THREE.WebGLRenderer} renderer
         */
        draw(renderer) {
            if (view === null) {
                return;
            }
            const previous = renderer.getRenderTarget();
            const autoClear = renderer.autoClear;
            renderer.getClearColor(clearColour);
            const clearAlpha = renderer.getClearAlpha();
            renderer.setRenderTarget(target);
            renderer.setClearColor(0x000000, 0);
            renderer.clear(true, false, false);
            renderer.autoClear = false;
            renderer.render(scene, view);
            renderer.autoClear = autoClear;
            renderer.setClearColor(clearColour, clearAlpha);
            renderer.setRenderTarget(previous);
        },
        /**
         * Links the mask's program behind the loading screen (Game's warm-up
         * awaits the returned materials), with the mask's target bound as
         * draw() binds it: three picks the linear, untone-mapped variant from
         * the bound target.
         *
         * @param {THREE.WebGLRenderer} renderer
         * @param {THREE.Camera} camera
         * @returns {Set<THREE.Material>}
         */
        compile(renderer, camera) {
            const previous = renderer.getRenderTarget();
            renderer.setRenderTarget(target);
            try {
                return renderer.compile(scene, camera);
            } finally {
                renderer.setRenderTarget(previous);
            }
        },
        /**
         * One real draw behind the loading screen, after compile():
         * renderer.compile links the program but leaves the target's
         * storage and the first draw with the halo's buffers to the first
         * onboard pilot frame, and the warm-up's own frames never arm the
         * mask (#render does not run the view update, and the default
         * broadcast style has no defocus). Draws the hoop and the pillar
         * whether or not they are on screen now, then disarms; with no
         * parts set it still clears the target once. Not per frame.
         *
         * @param {THREE.WebGLRenderer} renderer
         * @param {THREE.Camera} camera
         */
        warm(renderer, camera) {
            if (disposed || camera === null || camera === undefined) {
                return;
            }
            for (let i = 0; i < meshes.length; i++) {
                meshes[i].visible = meshes[i].userData.source !== null;
            }
            view = camera;
            try {
                mask.draw(renderer);
            } finally {
                for (let i = 0; i < meshes.length; i++) {
                    meshes[i].visible = false;
                }
                view = null;
            }
        },
        /**
         * Sizes the target to the composer's (physical pixels) × scale.
         *
         * @param {number} width
         * @param {number} height
         */
        setSize(width, height) {
            target.setSize(
                Math.max(1, Math.round(width * ONBOARD_CAR_MASK.scale)),
                Math.max(1, Math.round(height * ONBOARD_CAR_MASK.scale)),
            );
        },
        /** Frees the target and the materials (idempotent; the composer calls it with its passes). */
        dispose() {
            if (disposed) {
                return;
            }
            disposed = true;
            view = null;
            for (const mesh of meshes) {
                mesh.userData.source = null;
                mesh.geometry = placeholder;
                mesh.visible = false;
            }
            target.dispose();
            material.dispose();
            placeholder.dispose();
        },
    };
    mask.pass = new OnboardCarMaskPass(mask);

    return mask;
}

/**
 * The car mask in the composer: draws into its own target, so it neither
 * reads nor writes the composer's buffers (needsSwap false). Insert it before
 * the grade; EffectComposer sizes it (setSize) and disposes it with the rest.
 */
class OnboardCarMaskPass extends Pass {
    /** @param {{draw: Function, setSize: Function, dispose: Function}} mask */
    constructor(mask) {
        super();
        this.name = 'OnboardCarMaskPass';
        this.needsSwap = false;
        this.mask = mask;
    }

    /** @param {THREE.WebGLRenderer} renderer */
    render(renderer) {
        this.mask.draw(renderer);
    }

    /**
     * @param {number} width
     * @param {number} height
     */
    setSize(width, height) {
        this.mask.setSize(width, height);
    }

    dispose() {
        this.mask.dispose();
    }
}

/**
 * onBeforeRender of a mask mesh: its part's world matrix, as this frame's
 * scene render computed it (three then derives the model-view matrix).
 *
 * @this {THREE.Mesh}
 */
function copySourceMatrix() {
    const source = this.userData.source;
    if (source !== null) {
        this.matrixWorld.copy(source.matrixWorld);
    }
}

/**
 * Whether a part draws opaque with its own depth this frame: in a scene and
 * visible up its whole chain, with one visible, depth-writing, opaque
 * material. Allocation-free.
 *
 * @param {THREE.Object3D} mesh
 * @returns {boolean}
 */
function drawsOwnDepth(mesh) {
    const material = mesh.material;
    if (material === null || material === undefined || Array.isArray(material) || material.visible !== true
        || material.depthWrite !== true || material.depthTest !== true || material.transparent === true) {
        return false;
    }
    let node = mesh;
    while (node.parent !== null) {
        if (node.visible !== true) {
            return false;
        }
        node = node.parent;
    }
    return node.visible === true && node.isScene === true;
}

const _flowDirection = new THREE.Vector3();
const _cockpitInverse = new THREE.Matrix4();

// The per-frame writers below keep doubles out of calls: a double passed to,
// or returned from, a call TurboFan does not inline is boxed into a fresh
// heap number, and with every stage live updateGradeView outgrows the
// inlining budget. So no clamp helpers and no Vector.set() with computed
// arguments: comparisons inline (NaN and undefined fail every one of them,
// so they fall back to the "off" value) and component stores.

/**
 * Per-frame view state of the grade pass. Call right before composer.render(),
 * after the camera moved and its near plane was set for this frame (onboard
 * uses 0.045 m, camera.js), with an up-to-date camera.matrixWorldInverse.
 * Allocation-free as long as the caller reuses one `view` object and the
 * objects it points to. Every field but `camera` and `onboard` is optional;
 * a missing one leaves its stage off, so the pre-living view object gives
 * exactly the pre-living pilot finish. It also polls the programs linking in
 * the background (GradePass), so call it every frame, chase included.
 *
 * Onboard stages need the depth texture; without one (bindGradeInputs not
 * called) the pass stays on the chase path rather than guess, as does a pass
 * built without its onboard variants (createGradePass onboard: false).
 *
 * @param {ShaderPass} pass The grade pass
 * @param {object} view
 * @param {THREE.PerspectiveCamera} view.camera The rendering camera
 * @param {boolean} view.onboard The driver's-eye camera is live (not chase/TV)
 * @param {THREE.Vector3|null} [view.velocity] World-space velocity of the eye
 *        (chassisVelocity); its heading centres the flow blur. Below 0.5 m/s
 *        the last centre is kept.
 * @param {number} [view.defocusPx=0] Near-field blur cap at 1080 lines, 0 = off
 *        (onboardPostView: 6 for the pilot on High at governor stage 0);
 *        clamped to DEFOCUS_MAX_PX
 * @param {number} [view.dirt=0] Visor glint strength (onboardPostView: pilot
 *        0.15, broadcast 0.25); needs bloom
 * @param {number} [view.pitch=0] How far the view looks below the chassis
 *        horizontal (rad, camera.js onboardPitch): keeps the defocus floor on
 *        the chassis, under the halo and clear of the coaming
 * @param {'onboard'|'broadcast'} [view.variant='onboard'] The style's finish
 *        (onboardPostView out.variant)
 * @param {number} [view.dt=0] Frame time (s): the shutter's τ/dt and the sun
 *        meter's step. 0 (photo, warm-up) advances neither.
 * @param {number} [view.cut=0] Camera cut serial (chaseCamera.cut +
 *        tvDirector.cutSerial, plan X11): any change restarts the shutter
 * @param {number} [view.shutter=0] Broadcast shutter τ (s, onboardPostView
 *        out.shutter from cameraModel); 0 = no shutter blur
 * @param {THREE.Matrix4|null} [view.cockpitMatrix] World matrix of the chassis
 *        frame the cockpit is locked to (Game: halo.matrixWorld after
 *        halo.updateWorldMatrix(false, false)); the shutter needs it
 * @param {Float32Array|null} [view.jello] (ampX, ampY, phase0, span), from
 *        onboardPostView.jelloUniform; broadcast only
 * @param {import('./lensFlare.js').LensExposure|null} [view.lens] The lens's
 *        exposure to the sun for the live camera (lensFlare.js lensExposure:
 *        'onboard' with the style's flare row as gain for the broadcast
 *        finish, 'tv' or 'chase' for the chase program with PADOK_LENS_VEIL)
 * @param {THREE.Texture|null} [view.lensShade] U-SHADOW's probe lens texel
 *        (1×1; A = the lit share a veil should use, look-ahead guarded), the
 *        off-frame veil's world shade through the visibility filter; a white
 *        texel without it
 * @param {boolean} [view.lensFarSun=false] The sun sprite draws at the far
 *        plane (U-ATMOS P1): a tap is sun only at the far plane then
 * @param {{strength: number, veil: number}|null} [view.flare] Living's flare
 *        gains: without view.lens they drive the lens in frame only (compat)
 * @param {THREE.Vector2|null} [view.sunUv] The sun on screen (compat)
 * @param {boolean|number} [view.sunVisible] false when off screen or behind (compat)
 * @param {{r: number, g: number, b: number}|null} [view.sunColor] Linear sun colour
 * @param {object|null} [view.visor] visor.js `output` (dust, bugs, grime,
 *        filmOffset, peel, peelFilm, dropCount, dropsChanged, mist, fog)
 * @param {boolean} [view.visorOn=false] Visor effects on (setVisorEffects)
 * @param {{r: number, g: number, b: number}|null} [view.veilColor] Milky veil
 *        colour, linear (Game: the light rig's hemisphere sky × 0.25)
 * @param {Function|null} [view.rasterizeWater] visor.js rasterizeWater: called
 *        with (data, width, height, aspect, visor) whenever the beads changed
 * @param {number} [view.lensTaps=4] 1 on the lite tier (not High, or governor
 *        stage > 0), else 4; heavy rain drops it to 1 as well (LENS_COST)
 * @param {{active: boolean, uv: Float32Array, radii: Float32Array, amp: number, depth: number}|null} [view.hazeAhead]
 *        raceLife.hazeAhead: the car ahead's haze ellipse (UV centre and
 *        radii) and its depth (m)
 * @param {number} [view.haze=1] Gate on the haze ahead (onboardPostView out.haze)
 * @param {number} [view.brow=0] Helmet brow strength (onboardPostView out.brow)
 * @param {number} [view.tint=0] Visor tint (visor output.tint, 0 clear … 1 smoke)
 * @param {{sat: number, contrast: number, grain: number}|null} [view.styleGrade]
 *        Style grade multipliers (T8; off by default)
 * @param {{count: number, boxFromWorld: Float32Array, rigidity: Float32Array, rect: Float32Array}|null} [view.rigidCars]
 *        raceLife.rigidCars (D2): cars that move with the eye stay sharp in
 *        both onboard blurs
 * @param {Float32Array|null} [view.hazeSlots] 4 plume slots (car-ahead §2,
 *        plan §5.5); while any is live F8's hazeAhead stands down
 * @param {ArrayLike<number>|{x: number, y: number, z: number, w: number}|null} [view.hazeBox] Their union (UV;
 *        raceLife.hazeBox is a Float32Array(4): u0, v0, u1, v1)
 * @param {Float32Array|null} [view.sprayTau] τ at 16 log-spaced distances
 *        (car-ahead §6.3); with sprayGlow, sprayTop and sprayColor (writeSpray)
 * @param {THREE.Matrix4|null} [view.ground] World matrix of the frame whose
 *        XZ plane is the road under the car (Game: carRig.root.matrixWorld,
 *        current after camera.js placed the eye); without it only the car
 *        box (or, without that, the depth band) decides, and the road where
 *        it comes nearer than the band stays sharp (E31)
 * @param {THREE.Matrix4|null} [view.carBody] World matrix of the player's
 *        sprung body (Game: carRig.body.matrixWorld, current after camera.js
 *        placed the eye); with view.carBounds it gives the car box (uCarBox,
 *        ONBOARD_CAR_BOX). Without either the depth band GRADE_ONBOARD.
 *        rigidDepth decides what moves with the eye, and a wall within it
 *        stays sharp
 * @param {{min: ArrayLike<number>, max: ArrayLike<number>}|null} [view.carBounds]
 *        The player rig's AABB in its body frame (Game: carRig.descriptors.
 *        bounds; the procedural stand-in's before the GLB has loaded)
 * @param {boolean} [view.carMask=false] createOnboardCarMask drew the halo
 *        mark this frame (its update() result): the defocus takes the marked
 *        halo as the near field instead of the depth ramp
 * @returns {boolean} true when the onboard stages run: the car and cockpit
 *          are masked out of the speed blur, which may then run at full
 *          strength (otherwise ONBOARD_UNMASKED_SPEED of it)
 */
export function updateGradeView(pass, view) {
    const camera = view.camera;
    const u = pass.uniforms;
    u.uNear.value = camera.near;
    u.uFar.value = camera.far;
    u.uFocalY.value = camera.projectionMatrix.elements[5];
    const active = view.onboard === true && u.tDepth.value !== null && pass.onboardMaterial !== null;
    // The halo's coverage is the near field while the mask was drawn and is bound.
    const carMask = active && view.carMask === true && u.tCarMask.value !== null;
    u.uCarMask.value = carMask ? 1 : 0;
    const pitch = view.pitch;
    u.uDefocusFloorTan.value = Math.tan((carMask ? DEFOCUS_FLOOR_ANGLE_MASK : DEFOCUS_FLOOR_ANGLE) - (pitch > -1 && pitch < 1 ? pitch : 0));

    const broadcast = active && view.variant === 'broadcast';
    u.uOnboard.value = active ? 1 : 0;
    pass.variant = broadcast ? 'broadcast' : 'onboard';
    const defocus = view.defocusPx;
    u.uDefocusPx.value = active && defocus > 0 ? (defocus < DEFOCUS_MAX_PX ? defocus : DEFOCUS_MAX_PX) : 0;
    const dirt = view.dirt;
    u.uDirt.value = active && u.tBloom.value !== null && dirt > 0 ? dirt : 0;
    const velocity = view.velocity ?? null;
    if (active && velocity) {
        aimFlow(u.uFlowCenter.value, camera, velocity);
    }

    writeVisor(pass, view, active);
    // A cut redraws the whole lens source (LENS_SOURCE.refresh).
    const cut = view.cut;
    pass.lensCut = cut === undefined ? 0 : cut;
    writeHazeAhead(u, active ? view.hazeAhead ?? null : null, view.haze);
    // The car-ahead stages (PADOK_CAR_AHEAD passes only): the plume slots
    // take over from F8's single ellipse while any is live.
    const carAhead = active && pass.carAhead === true;
    if (writeHazeSlots(u, carAhead ? view.hazeSlots ?? null : null, view.hazeBox ?? null, view.haze)) {
        u.uHazeCarAmp.value = 0;
    }
    writeRigid(u, carAhead ? view.rigidCars ?? null : null, camera);
    writeGround(u.uGround.value, active ? view.ground ?? null : null, camera);
    writeCarBox(u, active ? view.carBody ?? null : null, view.carBounds ?? null, camera);
    const brow = view.brow;
    u.uBrow.value = active && brow > 0 ? (brow < 1 ? brow : 1) : 0;
    writeOnboardGradeFor(pass, active ? view : null);
    writeJello(u, broadcast ? view.jello ?? null : null);

    // Which program this frame draws, as render() will pick it: the
    // background links first (a program that became drawable is drawn from
    // this frame on), then the chase fallback: no onboard program linked yet,
    // or the depth feedback loop, predicted from the target the pass last
    // drew into (it only changes when the composer does).
    pass.pollPrograms?.();
    if (active) {
        const renderer = pass.renderer ?? null;
        pass.onboardFallback = pass.drawsOnboard?.() === false
            || (renderer !== null && drawsIntoSampledDepth(renderer, pass.lastWriteTarget ?? null, u.tDepth.value));
    }
    const shutterDrawn = broadcast && !pass.onboardFallback && pass.drawsBroadcast?.() !== false;
    writeShutter(pass, view, broadcast, shutterDrawn);
    writeLens(pass, view, broadcast, active);
    pass.sprayLive = writeSpray(u, carAhead && !pass.onboardFallback ? view : null, camera);

    return active;
}

/**
 * The visor uniforms from visor.js's output (visor spec F2, F5, F7, F10).
 * During a peel the dirt shown is the OLD film's (peelFilm), sliding by
 * −peelSlide·p²; right of its edge the new film is clean.
 *
 * @param {ShaderPass} pass
 * @param {object} view
 * @param {boolean} active
 */
function writeVisor(pass, view, active) {
    const u = pass.uniforms;
    const visor = view.visor ?? null;
    const on = active && view.visorOn === true && visor !== null;
    u.uVisorOn.value = on ? 1 : 0;
    const level = u.uDirtLevel.value;
    const film = u.uFilm.value;
    if (!on) {
        level.x = 0;
        level.y = 0;
        level.z = 0;
        film.x = 0;
        film.y = 0;
        film.w = 0;
        u.uWater.value = 0;
        u.uWaterMist.value = 0;
        u.uFog.value = 0;
        u.uLensTaps.value = 4;
        pass.lensLite = false;
        // The beads kept moving meanwhile: the first frame back re-rasterises
        // even if visor.js reports no change that frame.
        pass.waterStale = true;
        return;
    }
    const peel = visor.peel;
    const peeling = peel >= 0 && visor.peelFilm;
    const source = peeling ? visor.peelFilm : visor;
    const dust = source.dust;
    const bugs = source.bugs;
    const grime = source.grime;
    const dustLevel = dust > 0 ? (dust < 1 ? dust : 1) : 0;
    const grimeLevel = grime > 0 ? (grime < 1 ? grime : 1) : 0;
    // Dust + grime reveal above visor.js's fresh-film floor, as on the
    // overlay path (visorOverlay.js): a fresh or race-grid film shows no
    // mark, and at rest the whole dirt block is skipped.
    const raw = dustLevel + grimeLevel;
    const reveal = raw > DIRT_REVEAL_FLOOR ? (raw - DIRT_REVEAL_FLOOR) / (1 - DIRT_REVEAL_FLOOR) : 0;
    level.x = reveal < 1 ? reveal : 1;
    level.y = bugs > 0 ? (bugs < 1 ? bugs : 1) : 0;
    level.z = grimeLevel;
    const offset = peeling ? visor.peelFilm.offset : visor.filmOffset;
    const dirtOffset = u.uDirtOffset.value;
    dirtOffset.x = offset ? offset[0] : 0;
    dirtOffset.y = offset ? offset[1] : 0;
    if (peeling) {
        const p = peel < 1 ? peel : 1;
        const slide = -VISOR_GRADE.peelSlide * p * p;
        film.x = slide;
        film.y = VISOR_GRADE.peelEdgeStart + slide;
        film.w = 1;
    } else {
        film.x = 0;
        film.y = 0;
        film.w = 0;
    }
    const veil = view.veilColor ?? null;
    if (veil !== null) {
        const tone = u.uVeilColor.value;
        tone.x = veil.r;
        tone.y = veil.g;
        tone.z = veil.b;
    }

    const mist = visor.mist;
    const fog = visor.fog;
    const mistLevel = mist > 0 ? (mist < 1 ? mist : 1) : 0;
    const fogLevel = fog > 0 ? (fog < 1 ? fog : 1) : 0;
    u.uWaterMist.value = mistLevel;
    u.uFog.value = fogLevel;
    const count = visor.dropCount;
    u.uWater.value = count > 0 || mistLevel > 0 || fogLevel > 0 ? 1 : 0;
    // How much of the frame the beads cover (π·rx·ry each, in UV area).
    const drops = visor.drops ?? null;
    let cover = 0;
    if (drops !== null && count > 0) {
        const stride = LENS_COST.dropStride;
        const last = Math.min(count, drops.length / stride);
        for (let i = 0; i < last; i++) {
            cover += drops[i * stride + 2] * drops[i * stride + 3];
        }
        cover *= Math.PI / u.uAspect.value;
    }
    pass.lensLite = pass.lensLite ? cover > LENS_COST.fullBelow : cover > LENS_COST.liteAbove;
    u.uLensTaps.value = view.lensTaps === 1 || pass.lensLite ? 1 : 4;
    const water = pass.waterFor();
    const rasterize = view.rasterizeWater ?? null;
    // About 60 rasters (and 56 KB uploads) a second at most (WATER_UPLOAD):
    // a change on a frame in between waits for the next one (waterStale).
    // Without a frame time (tests, still frames) every frame may raster.
    const frameTime = view.dt;
    const clock = pass.waterClock + (frameTime > 0 ? frameTime : WATER_UPLOAD.interval);
    pass.waterClock = clock < 1 ? clock : 1;
    if (visor.dropsChanged === true) {
        pass.waterStale = true;
    }
    if (water !== null && typeof rasterize === 'function' && pass.waterStale && pass.waterClock >= WATER_UPLOAD.interval) {
        const left = pass.waterClock - WATER_UPLOAD.interval;
        pass.waterClock = left < WATER_UPLOAD.interval ? left : 0;
        // The aspect goes over as the number already stored in the tagged
        // waterAspect field (see the constructor): no heap number per call.
        const aspect = u.uAspect.value;
        if (aspect !== pass.waterAspectKey) {
            pass.waterAspectKey = aspect;
            pass.waterAspect = aspect;
        }
        // A full upload (a partial one allocates an update range per call),
        // skipped when rasterizeWater reports that no texel changed.
        if (rasterize(water.image.data, water.image.width, water.image.height, pass.waterAspect, visor) !== false) {
            water.needsUpdate = true;
        }
        pass.waterStale = false;
    }
}

/**
 * @param {object} u Grade uniforms
 * @param {object|null} haze raceLife.hazeAhead
 * @param {number|undefined} gain onboardPostView out.haze (1 when absent)
 */
function writeHazeAhead(u, haze, gain) {
    const g = gain === undefined || gain === null ? 1 : gain > 0 ? (gain < 1 ? gain : 1) : 0;
    if (haze !== null && haze.active === true && g > 0 && haze.radii[0] > 0 && haze.radii[1] > 0) {
        const ellipse = u.uHazeCar.value;
        ellipse.x = haze.uv[0];
        ellipse.y = haze.uv[1];
        ellipse.z = haze.radii[0];
        ellipse.w = haze.radii[1];
        const amp = haze.amp * g;
        u.uHazeCarAmp.value = amp > 0 ? (amp < 1 ? amp : 1) : 0;
        const depth = haze.depth;
        u.uHazeCarDepth.value = depth > 0 ? depth : 0;
    } else {
        u.uHazeCarAmp.value = 0;
    }
}

/**
 * The plume slots above the cars ahead (car-ahead spec §2, plan §5.5):
 * view.hazeSlots = 4 × {p0.xy, p1.xy | r0, r1, amp, dist0 | cellsAlong,
 * cellsAcross, scroll, dist1} (UV, UV-y, UV-y amplitude, m; raceLife) and
 * view.hazeBox = their union (UV min x, min y, max x, max y). Amplitudes take
 * the same gate as F8 (onboardPostView out.haze).
 *
 * @param {object} u Grade uniforms
 * @param {Float32Array|null} slots
 * @param {ArrayLike<number>|{x: number, y: number, z: number, w: number}|null} box raceLife.hazeBox (u0, v0, u1, v1) or a Vector4
 * @param {number|undefined} gain
 * @returns {boolean} true when any slot is live (F8 then stands down)
 */
function writeHazeSlots(u, slots, box, gain) {
    const g = gain === undefined || gain === null ? 1 : gain > 0 ? (gain < 1 ? gain : 1) : 0;
    const seg = u.uHazeSeg.value;
    const shape = u.uHazeShape.value;
    const cells = u.uHazeNoise.value;
    const union = u.uHazeBox.value;
    let live = false;
    for (let i = 0; i < HAZE_SLOTS; i++) {
        const o = i * 12;
        const amp = slots !== null && g > 0 ? slots[o + 6] * g : 0;
        const on = amp > 0 && slots[o + 4] >= 0 && slots[o + 5] > 0;
        for (let k = 0; k < 4; k++) {
            seg[i * 4 + k] = on ? slots[o + k] : 0;
            shape[i * 4 + k] = on ? slots[o + 4 + k] : 0;
            cells[i * 4 + k] = on ? slots[o + 8 + k] : 0;
        }
        if (on) {
            shape[i * 4 + 2] = amp;
            live = true;
        }
    }
    // raceLife hands a Float32Array(4) (u0, v0, u1, v1); a Vector4-like box works too.
    const indexed = box !== null && box.length === 4;
    if (live && box !== null) {
        union.x = indexed ? box[0] : box.x;
        union.y = indexed ? box[1] : box.y;
        union.z = indexed ? box[2] : box.z;
        union.w = indexed ? box[3] : box.w;
    } else if (live) {
        union.x = 0;
        union.y = 0;
        union.z = 1;
        union.w = 1;
    } else {
        union.x = 0;
        union.y = 0;
        union.z = -1;
        union.w = -1;
    }

    return live;
}

const _boxFromWorld = new THREE.Matrix4();
const _viewFromBox = new THREE.Matrix4();

/**
 * The rigid car boxes (D2, plan §5.4): raceLife.rigidCars = {count,
 * boxFromWorld: Float32Array(8·16) (world → unit body box), rigidity:
 * Float32Array(8), rect: Float32Array(8·4) (UV min x, min y, max x, max y)}.
 * Each box goes to view space here (box ← world ← view, composed in float64
 * on the CPU, so the GPU sees small numbers), with the union of the rects as
 * the early-out. Allocation-free.
 *
 * @param {object} u Grade uniforms
 * @param {{count: number, boxFromWorld: Float32Array, rigidity: Float32Array, rect: Float32Array}|null} rigid
 * @param {THREE.PerspectiveCamera} camera
 */
function writeRigid(u, rigid, camera) {
    const e = camera.projectionMatrix.elements;
    const ray = u.uViewRay.value;
    ray.x = e[0] !== 0 ? 1 / e[0] : 1;
    ray.y = e[5] !== 0 ? 1 / e[5] : 1;
    ray.z = e[8];
    ray.w = e[9];
    const union = u.uRigidUnion.value;
    const raw = rigid !== null ? rigid.count : 0;
    const count = raw > 0 ? (raw < RIGID_MAX ? raw | 0 : RIGID_MAX) : 0;
    u.uRigidCount.value = count;
    if (count === 0) {
        union.x = 0;
        union.y = 0;
        union.z = -1;
        union.w = -1;
        return;
    }
    const boxes = u.uRigidBox.value;
    const rects = u.uRigidRect.value;
    const rigidity = u.uRigidity.value;
    const ranges = u.uRigidRange.value;
    let minX = 2;
    let minY = 2;
    let maxX = -1;
    let maxY = -1;
    for (let i = 0; i < count; i++) {
        _boxFromWorld.fromArray(rigid.boxFromWorld, i * 16).multiply(camera.matrixWorld).toArray(boxes, i * 16);
        // The box's view-distance range, from its corners (view ← box).
        _viewFromBox.copy(_boxFromWorld).invert();
        const m = _viewFromBox.elements;
        let near = Infinity;
        let far = 0;
        for (let corner = 0; corner < 8; corner++) {
            const bx = (corner & 1) === 0 ? -1 : 1;
            const by = (corner & 2) === 0 ? -1 : 1;
            const bz = (corner & 4) === 0 ? -1 : 1;
            const z = m[2] * bx + m[6] * by + m[10] * bz + m[14];
            const w = m[3] * bx + m[7] * by + m[11] * bz + m[15];
            const d = -z / (w !== 0 ? w : 1);
            near = d < near ? d : near;
            far = d > far ? d : far;
        }
        ranges[i * 2] = near;
        ranges[i * 2 + 1] = far;
        const r = rigid.rigidity[i];
        rigidity[i] = r > 0 ? (r < 1 ? r : 1) : 0;
        const o = i * 4;
        rects[o] = rigid.rect[o];
        rects[o + 1] = rigid.rect[o + 1];
        rects[o + 2] = rigid.rect[o + 2];
        rects[o + 3] = rigid.rect[o + 3];
        minX = rects[o] < minX ? rects[o] : minX;
        minY = rects[o + 1] < minY ? rects[o + 1] : minY;
        maxX = rects[o + 2] > maxX ? rects[o + 2] : maxX;
        maxY = rects[o + 3] > maxY ? rects[o + 3] : maxY;
    }
    union.x = minX;
    union.y = minY;
    union.z = maxX;
    union.w = maxY;
}

/**
 * uGround: the road plane under the car in the camera's view space, (n, c)
 * with a view point's height above the road = n·p + c. The plane is the
 * ground frame's XZ plane (its +Y the normal, its origin on it); the camera's
 * matrixWorldInverse must be current. Off (GROUND_OFF: everything far above
 * it) without a frame or for a degenerate one. Allocation-free.
 *
 * @param {THREE.Vector4} g uGround's value
 * @param {THREE.Matrix4|null} ground
 * @param {THREE.Camera} camera
 */
function writeGround(g, ground, camera) {
    const m = ground !== null ? ground.elements : null;
    const nx = m !== null ? m[4] : 0;
    const ny = m !== null ? m[5] : 0;
    const nz = m !== null ? m[6] : 0;
    const length = Math.sqrt(nx * nx + ny * ny + nz * nz);
    if (m === null || !(length > 1e-9)) {
        g.x = 0;
        g.y = 0;
        g.z = 0;
        g.w = GROUND_OFF;
        return;
    }
    const v = camera.matrixWorldInverse.elements;
    const wx = nx / length;
    const wy = ny / length;
    const wz = nz / length;
    const x = v[0] * wx + v[4] * wy + v[8] * wz;
    const y = v[1] * wx + v[5] * wy + v[9] * wz;
    const z = v[2] * wx + v[6] * wy + v[10] * wz;
    const ox = v[0] * m[12] + v[4] * m[13] + v[8] * m[14] + v[12];
    const oy = v[1] * m[12] + v[5] * m[13] + v[9] * m[14] + v[13];
    const oz = v[2] * m[12] + v[6] * m[13] + v[10] * m[14] + v[14];
    g.x = x;
    g.y = y;
    g.z = z;
    g.w = -(x * ox + y * oy + z * oz);
}

const _carView = new THREE.Matrix4();

/**
 * uCarBox and uCarReach: the player's car box (ONBOARD_CAR_BOX) from the
 * sprung body's world matrix and the rig's AABB in that frame. uCarBox maps
 * view space to the box's [-1, 1]³ (box ← body ← world ← view, composed in
 * float64 on the CPU, so the GPU sees small numbers; the body's world matrix
 * may carry any invertible affine transform). uCarReach is the farthest view
 * distance of the box's eight corners. Off (uCarReach 0: the depth band
 * decides) without a body matrix or bounds, or for empty bounds. The
 * camera's matrixWorld and matrixWorldInverse must be current.
 * Allocation-free.
 *
 * @param {object} u Grade uniforms
 * @param {THREE.Matrix4|null} body
 * @param {{min: ArrayLike<number>, max: ArrayLike<number>}|null} bounds
 * @param {THREE.Camera} camera
 */
function writeCarBox(u, body, bounds, camera) {
    const min = bounds !== null ? bounds.min : null;
    const max = bounds !== null ? bounds.max : null;
    if (body === null || min === null || min === undefined || max === null || max === undefined
        || !(max[0] > min[0]) || !(max[1] > min[1]) || !(max[2] > min[2])) {
        u.uCarReach.value = 0;
        return;
    }
    const grow = ONBOARD_CAR_BOX.inflate;
    const x0 = min[0] - grow - ONBOARD_CAR_BOX.steerX;
    const x1 = max[0] + grow + ONBOARD_CAR_BOX.steerX;
    const y0 = min[1] - grow;
    const y1 = max[1] + grow;
    const z0 = min[2] - grow;
    const z1 = max[2] + grow;
    const cx = (x0 + x1) * 0.5;
    const cy = (y0 + y1) * 0.5;
    const cz = (z0 + z1) * 0.5;
    const hx = (x1 - x0) * 0.5;
    const hy = (y1 - y0) * 0.5;
    const hz = (z1 - z0) * 0.5;
    // body⁻¹ · view → body frame, then each row i: (row − cᵢ · row 3) / hᵢ.
    const box = u.uCarBox.value.copy(body).invert().multiply(camera.matrixWorld).elements;
    for (let column = 0; column < 16; column += 4) {
        const w = box[column + 3];
        box[column] = (box[column] - cx * w) / hx;
        box[column + 1] = (box[column + 1] - cy * w) / hy;
        box[column + 2] = (box[column + 2] - cz * w) / hz;
    }
    const v = _carView.multiplyMatrices(camera.matrixWorldInverse, body).elements;
    let reach = 0;
    for (let corner = 0; corner < 8; corner++) {
        const bx = (corner & 1) === 0 ? x0 : x1;
        const by = (corner & 2) === 0 ? y0 : y1;
        const bz = (corner & 4) === 0 ? z0 : z1;
        const d = -(v[2] * bx + v[6] * by + v[10] * bz + v[14]);
        reach = d > reach ? d : reach;
    }
    // A box wholly behind the eye still counts as a box (nothing reaches it).
    u.uCarReach.value = reach > 1e-3 ? reach : 1e-3;
}

/**
 * The spray veil (car-ahead spec §6.3, plan §5.5): view.sprayTau
 * (Float32Array(16), τ at SPRAY_VEIL near..far, log-spaced), view.sprayGlow
 * (Float32Array(8): 2 × {uv.xy, intensity, width}; intensity is already the
 * in-scattered share I·(1 − e^−τ(d)), width in frame heights), view.sprayTop
 * (the plume top, m above the road) and view.sprayColor (linear: the lit
 * spray, the lighting snapshot's horizon/fog colour × the overcast factor;
 * without it the visor veil colour / VISOR_VEIL_SHARE, the sky's light).
 * Off (uSpray.z 0) without a table, with an all-zero one, or with view null.
 *
 * @param {object} u Grade uniforms
 * @param {object|null} view The onboard view while the onboard finish draws
 * @param {THREE.PerspectiveCamera} camera
 * @returns {boolean} true when the veil is drawn in the grade this frame
 */
function writeSpray(u, view, camera) {
    const spray = u.uSpray.value;
    const tau = view !== null ? view.sprayTau ?? null : null;
    let peak = 0;
    if (tau !== null) {
        const table = u.uSprayTau.value;
        for (let i = 0; i < SPRAY_TAU_SAMPLES; i++) {
            const t = tau[i];
            table[i] = t > 0 ? t : 0;
            peak = table[i] > peak ? table[i] : peak;
        }
    }
    if (peak === 0) {
        spray.z = 0;
        return false;
    }
    const glows = u.uSprayGlow.value;
    const source = view.sprayGlow ?? null;
    for (let i = 0; i < SPRAY_GLOWS * 4; i++) {
        glows[i] = source !== null ? source[i] : 0;
    }
    const colour = view.sprayColor ?? null;
    const veil = u.uSprayColor.value;
    const sky = view.veilColor ?? null;
    if (colour !== null) {
        veil.x = colour.r;
        veil.y = colour.g;
        veil.z = colour.b;
    } else if (sky !== null) {
        veil.x = sky.r / VISOR_VEIL_SHARE_POST;
        veil.y = sky.g / VISOR_VEIL_SHARE_POST;
        veil.z = sky.b / VISOR_VEIL_SHARE_POST;
    }
    // The horizon row straight ahead: the camera's heading, levelled.
    const w = camera.matrixWorld.elements;
    const fx = -w[8];
    const fz = -w[10];
    const level = Math.sqrt(fx * fx + fz * fz);
    let horizon = 1.5;
    if (level > 1e-3) {
        const m = camera.matrixWorldInverse.elements;
        const vx = m[0] * fx + m[8] * fz;
        const vy = m[1] * fx + m[9] * fz;
        const vz = m[2] * fx + m[10] * fz;
        const e = camera.projectionMatrix.elements;
        const cw = e[3] * vx + e[7] * vy + e[11] * vz;
        if (cw > 1e-6) {
            horizon = ((e[1] * vx + e[5] * vy + e[9] * vz) / cw + 1) * 0.5;
        }
    }
    const top = view.sprayTop;
    const above = (top > 0 ? top : SPRAY_DEFAULT_TOP) - SPRAY_VEIL.eyeHeight;
    spray.x = horizon;
    spray.y = above > 0.05 ? above : 0.05;
    spray.z = 1;

    return true;
}

/**
 * The onboard grade composer, per frame: the view's tint and style grade
 * while the onboard pass is live (view), the base grade otherwise (null).
 *
 * @param {ShaderPass} pass
 * @param {object|null} view
 */
function writeOnboardGradeFor(pass, view) {
    const base = pass.gradeBase;
    if (!base) {
        return;
    }
    const u = pass.uniforms;
    const tint = view !== null ? view.tint : 0;
    const t = tint > 0 ? (tint < 1 ? tint : 1) : 0;
    const style = view !== null ? view.styleGrade ?? null : null;
    const sat = style !== null && style.sat > 0 ? style.sat : 1;
    const contrast = style !== null && style.contrast > 0 ? style.contrast : 1;
    const grain = style !== null && style.grain >= 0 ? style.grain : 1;
    const warm = u.uWarm.value;
    if (t === 0) {
        warm.x = base.warm[0];
        warm.y = base.warm[1];
        warm.z = base.warm[2];
        u.uSat.value = base.sat * sat;
        u.uContrast.value = base.contrast * contrast;
    } else {
        const smoke = VISOR_TINT_SMOKE;
        warm.x = base.warm[0] * (1 + (smoke.warm[0] - 1) * t);
        warm.y = base.warm[1] * (1 + (smoke.warm[1] - 1) * t);
        warm.z = base.warm[2] * (1 + (smoke.warm[2] - 1) * t);
        u.uSat.value = base.sat * (1 + (smoke.sat - 1) * t) * sat;
        u.uContrast.value = base.contrast * (1 + (smoke.contrast - 1) * t) * contrast;
    }
    u.uGrain.value = base.grain * grain;
}

/**
 * @param {object} u Grade uniforms
 * @param {ArrayLike<number>|null} jello (ampX, ampY, phase0, span)
 */
function writeJello(u, jello) {
    const target = u.uJello.value;
    if (jello !== null && jello[0] > 0) {
        target.x = jello[0];
        target.y = jello[1] > 0 ? jello[1] : 0;
        target.z = jello[2];
        target.w = jello[3];
    } else {
        target.x = 0;
        target.y = 0;
        target.z = 0;
        target.w = 0;
    }
}

/**
 * The broadcast shutter's reprojection (T7). Matrices combine in float64 on
 * the CPU (three's Matrix4) and upload as float32:
 *   world = prevVP · camera.matrixWorld · P⁻¹           (a static world point)
 *   rigid = prevVP · prevCockpit · cockpit⁻¹ · camera.matrixWorld · P⁻¹
 *                                                       (a point fixed to the chassis)
 * Restarts (uShutter 0, history := this frame) on the first frame, a cut, a
 * projection change (elements 0/5/10/14: FOV, Hor+, near), dt < resetDt and
 * any frame that was not broadcast-onboard before.
 *
 * pass.postShutter is the shutter the grade really applies this frame: τ,
 * or 0 on a reset and whenever no broadcast program draws (the chase
 * fallback, or the pilot stand-in while the broadcast program links). INT
 * hands it to residualShutter; onboardPostView's out.shutter is only the
 * style's request.
 *
 * @param {GradePass} pass
 * @param {object} view
 * @param {boolean} broadcast
 * @param {boolean} drawn A broadcast program draws this frame
 */
function writeShutter(pass, view, broadcast, drawn) {
    const u = pass.uniforms;
    const camera = view.camera;
    const cockpit = view.cockpitMatrix ?? null;
    const tau = view.shutter;
    const shutter = tau > 0 ? tau : 0;
    if (!broadcast || shutter === 0 || cockpit === null) {
        u.uShutter.value = 0;
        pass.shutterHistory = false;
        pass.postShutter = 0;
        return;
    }
    const frameTime = view.dt;
    const dt = frameTime > 0 ? frameTime : 0;
    const cut = view.cut === undefined ? 0 : view.cut;
    const e = camera.projectionMatrix.elements;
    const history = pass.shutterProjection;
    const reset = !pass.shutterHistory || cut !== pass.shutterCut || dt < SHUTTER.resetDt
        || e[0] !== history[0] || e[5] !== history[1] || e[10] !== history[2] || e[14] !== history[3];
    if (reset) {
        u.uShutter.value = 0;
        u.uReprojectWorld.value.identity();
        u.uReprojectRigid.value.identity();
    } else {
        u.uReprojectWorld.value.multiplyMatrices(camera.matrixWorld, camera.projectionMatrixInverse)
            .premultiply(pass.prevViewProj);
        _cockpitInverse.copy(cockpit).invert();
        u.uReprojectRigid.value.multiplyMatrices(_cockpitInverse, camera.matrixWorld)
            .multiply(camera.projectionMatrixInverse)
            .premultiply(pass.prevCockpit)
            .premultiply(pass.prevViewProj);
        const ratio = shutter / dt;
        u.uShutter.value = ratio < SHUTTER.maxRatio ? ratio : SHUTTER.maxRatio;
    }
    pass.prevViewProj.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
    pass.prevCockpit.copy(cockpit);
    history[0] = e[0];
    history[1] = e[5];
    history[2] = e[10];
    history[3] = e[14];
    pass.shutterCut = cut;
    pass.shutterHistory = true;
    pass.postShutter = reset || !drawn ? 0 : shutter;
}

/** The compat lens (a view without `lens`: living's flare fields), reused. */
const _compatLens = { active: false, inFrame: false, sunUv: new Float64Array(2), veil: 0, offFrameVis: 1, ghosts: 0, edgeBlend: 0, profile: 'onboard' };

/**
 * The lens (T6 re-aimed, D3): gains, the sun's place and the visibility
 * pass's inputs from view.lens (lensFlare.js lensExposure for the live
 * camera: 'onboard' for the broadcast finish, 'tv' or 'chase' for the chase
 * program with PADOK_LENS_VEIL). The pass steps once per frame with dt > 0
 * (lensPending) while the lens shows, restarts at its targets after a pause
 * or a cut. Without view.lens, living's fields drive it (flare, sunUv,
 * sunVisible: the sun in frame only), until INT feeds lensExposure.
 *
 * @param {GradePass} pass
 * @param {object} view
 * @param {boolean} broadcast The broadcast finish is live (onboard)
 * @param {boolean} active The onboard pass is live
 */
function writeLens(pass, view, broadcast, active) {
    const u = pass.uniforms;
    const gains = u.uLensGain.value;
    gains.x = 0;
    gains.y = 0;
    pass.lensGhosts = 0;
    const vis = pass.lensVis;
    let lens = view.lens ?? null;
    if (lens === null && broadcast) {
        lens = compatLens(view);
    }
    const shows = broadcast || (pass.chaseLens && !active);
    if (!shows || vis === null || lens === null || lens.active !== true || u.tDepth.value === null) {
        pass.lensPending = false;
        pass.lensInUse = false;
        return;
    }
    const tv = lens.profile === 'tv';
    const veil = lens.veil;
    const ghosts = lens.ghosts;
    gains.x = veil > 0 ? veil : 0;
    // Onboard: living's in-grade ghosts (3 on the lite tier, Medium); TV:
    // the ghost pass (createLensGhostPass); chase: none.
    const noGhosts = pass.flickerSafe === true;
    gains.y = broadcast && ghosts > 0 && !noGhosts ? ghosts : 0;
    gains.z = view.lensTaps === 1 ? 3 : 4;
    pass.lensGhosts = tv && ghosts > 0 && !noGhosts ? ghosts : 0;
    const fov = view.camera.fov;
    pass.lensFov = fov > 1 ? fov : 48;
    const sunU = lens.sunUv[0];
    const sunV = lens.sunUv[1];
    const blend = lens.edgeBlend;
    const place = u.uLensSun.value;
    place.x = sunU;
    place.y = sunV;
    place.z = blend > 0 ? (blend < 1 ? blend : 1) : 0;
    const sunColor = view.sunColor ?? null;
    if (sunColor !== null) {
        const colour = u.uSunColor.value;
        colour.x = sunColor.r;
        colour.y = sunColor.g;
        colour.z = sunColor.b;
    }

    // The visibility pass: taps over the disc, or at the nearest frame edge
    // when the sun is outside; the disc's radius from the live projection.
    // Outside, the hard-edged occluders are its target (the halo, the world's
    // shade texel), filtered and flicker-guarded like the disc.
    const lu = vis.material.uniforms;
    const shade = view.lensShade ?? null;
    lu.tLensShade.value = shade !== null ? shade : pass.lensShadeWhite;
    const offFrame = lens.offFrameVis;
    lu.uOffFrameVis.value = offFrame >= 0 ? (offFrame < 1 ? offFrame : 1) : 1;
    const tap = lu.uTap.value;
    tap.x = sunU < 0 ? 0 : sunU > 1 ? 1 : sunU;
    tap.y = sunV < 0 ? 0 : sunV > 1 ? 1 : sunV;
    tap.z = 0.5 * SUN_DISC_TAN * u.uFocalY.value;
    tap.w = u.uAspect.value;
    const frameTime = view.dt;
    const dt = frameTime > 0 ? (frameTime < 0.25 ? frameTime : 0.25) : 0;
    const cut = view.cut === undefined ? 0 : view.cut;
    const step = lu.uStep.value;
    step.x = dt;
    step.y = pass.lensInUse && cut === pass.lensVisCut ? 1 : 0;
    step.z = lens.inFrame === true ? 1 : 0;
    step.w = place.z;
    const range = lu.uDepthRange.value;
    const near = view.camera.near;
    const far = view.camera.far;
    range.x = near;
    range.y = far;
    // The sprite's own depth test: at SUN_SPRITE_DISTANCE, or just short of
    // the far plane once U-ATMOS draws it there (view.lensFarSun: a ridge
    // beyond 1500 m then hides both; FAR_SPRITE_DEPTH_GAP).
    range.z = view.lensFarSun === true
        ? LENS_FAR_SUN_SLACK * ((near * far) / (near + FAR_SPRITE_DEPTH_GAP * (far - near)))
        : SUN_SPRITE_DISTANCE - 1;
    pass.lensVisCut = cut;
    pass.lensPending = dt > 0;
    pass.lensInUse = pass.lensInUse || dt > 0;
}

/**
 * Living's flare fields as a lens (in frame only, onboard profile): what the
 * pre-INT Game view drives, so T6 keeps working until lensExposure is fed.
 *
 * @param {object} view
 * @returns {object|null}
 */
function compatLens(view) {
    const flare = view.flare ?? null;
    const sunUv = view.sunUv ?? null;
    const visible = view.sunVisible;
    const lens = _compatLens;
    if (flare === null || sunUv === null || !(visible === true || visible > 0)) {
        return null;
    }
    const strength = flare.strength > 0 ? (flare.strength < 1 ? flare.strength : 1) : 0;
    const veil = flare.veil > 0 ? (flare.veil < 1 ? flare.veil : 1) : 0;
    const colour = view.sunColor ?? null;
    const luma = colour !== null ? 0.2126 * colour.r + 0.7152 * colour.g + 0.0722 * colour.b : 1;
    const cap = LENS_VEIL_CAP / (luma > 1e-6 ? luma : 1e-6);
    const v = LENS_PROFILES.onboard.v0 * veil;
    lens.active = strength + veil > 0;
    lens.inFrame = true;
    lens.sunUv[0] = sunUv.x;
    lens.sunUv[1] = sunUv.y;
    lens.veil = v < cap ? v : cap;
    lens.ghosts = strength;
    lens.edgeBlend = 0;
    lens.profile = 'onboard';

    return lens;
}

/**
 * Where the sun (a direction, at infinity) lands on screen. Allocation-free.
 *
 * @param {THREE.Vector2} target UV, written in place (untouched when behind)
 * @param {THREE.PerspectiveCamera} camera With a current matrixWorldInverse
 * @param {THREE.Vector3} direction World direction towards the sun
 * @returns {boolean} true when the sun is in front of the camera and on screen
 */
export function sunOnScreen(target, camera, direction) {
    // Spelled out rather than Vector3.transformDirection + Vector2.set: those
    // calls are not always inlined, and a double passed to a call TurboFan
    // does not inline is boxed (3 heap numbers a frame, measured). The length
    // does not matter: a projected direction is scale-invariant.
    const m = camera.matrixWorldInverse.elements;
    const sx = direction.x;
    const sy = direction.y;
    const sz = direction.z;
    const vx = m[0] * sx + m[4] * sy + m[8] * sz;
    const vy = m[1] * sx + m[5] * sy + m[9] * sz;
    const vz = m[2] * sx + m[6] * sy + m[10] * sz;
    const e = camera.projectionMatrix.elements;
    const w = e[3] * vx + e[7] * vy + e[11] * vz;
    if (!(w > 1e-9)) {
        return false;
    }
    const x = ((e[0] * vx + e[4] * vy + e[8] * vz) / w + 1) * 0.5;
    const y = ((e[1] * vx + e[5] * vy + e[9] * vz) / w + 1) * 0.5;
    target.x = x;
    target.y = y;

    return x >= 0 && x <= 1 && y >= 0 && y <= 1;
}

/**
 * Focus of expansion: where the heading meets the screen (a point at
 * infinity, so the eye's position does not matter). Reversing, the world
 * converges on the opposite point instead — the one in front.
 *
 * @param {THREE.Vector2} target UV, written in place
 * @param {THREE.PerspectiveCamera} camera
 * @param {THREE.Vector3} velocity World space
 */
function aimFlow(target, camera, velocity) {
    if (velocity.lengthSq() < 0.25) {
        return;
    }
    const d = _flowDirection.copy(velocity).transformDirection(camera.matrixWorldInverse);
    if (d.z > 0) {
        d.negate();
    }
    const e = camera.projectionMatrix.elements;
    const w = e[3] * d.x + e[7] * d.y + e[11] * d.z;
    if (w < 1e-4) {
        // Heading perpendicular to the view: the centre is off to the side.
        target.set(d.x >= 0 ? 1.5 : -0.5, 0.5);
        return;
    }
    // Component stores, no clamp calls: see the note above updateGradeView.
    const x = ((e[0] * d.x + e[4] * d.y + e[8] * d.z) / w + 1) * 0.5;
    const y = ((e[1] * d.x + e[5] * d.y + e[9] * d.z) / w + 1) * 0.5;
    target.x = x < -0.5 ? -0.5 : x > 1.5 ? 1.5 : x;
    target.y = y < -0.5 ? -0.5 : y > 1.5 ? 1.5 : y;
}
