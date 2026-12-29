/**
 * Един композируем повърхностен шейдър за настилките на пистата: асфалт,
 * run-off асфалт, трева/банкет, чакъл, терен и кербове.
 *
 * ЗАЩО един модул: пет отделни предложения искаха да подменят едни и същи
 * chunk-ове (map_fragment, roughnessmap_fragment, normal_fragment_maps,
 * lights_fragment_begin) — всяко за свой ефект. Тук всички повърхностни
 * ефекти живеят в ЕДНА именувана кръпка („surface") върху materialPatch.js,
 * с флагове по вид настилка и по устройство; никой друг пакет не пипа тези
 * chunk-ове. Мъглата (fog_*) е на atmosphere.js — тук не се докосва, и
 * кръпката компилира със или без нейния override (chunk-овете не се
 * пресичат).
 *
 * Модулът НЕ създава материали — получава ги (mesh.js / terrain.js) и ги
 * кърпи. Същите обекти остават и след като Game.js им сложи PBR картите
 * (само map/normalMap/roughnessMap се сменят → three прекомпилира с
 * USE_MAP и кръпката влиза отново).
 *
 * Данни за реда (къде е състезателната линия, колко е остър завоят, има ли
 * спиране, равно ли е): споделеният договор на геометрията дава само
 * aLateral / aAlong / aHalfWidth. Всичко останало се пече ВЕДНЪЖ в 1-D
 * „профилна" текстура (count × 1 RGBA8), индексирана по aAlong — един евтин
 * texture fetch вместо пет допълнителни атрибута, и геометрията не зависи
 * от този модул. R: отместване на линията (±10 m), G: мрамори (|кривина|
 * на линията), B: спирачна зона, A: равнинност (за локвите).
 *
 * Матрица на ефектите (D = десктоп, M = lowPower):
 *
 *   вид       антитайл  макро  гума/износване  линии+решетка  кръпки  detail-N  облаци  мокро     банкет  тунел*
 *   asphalt   D         DM     DM (мрамори D)  DM             D       D         DM      DM (локви D)       DM
 *   runoff    D         DM     -               -              -       D         DM      DM (локви D)       DM
 *   grass     D         DM     -               -              -       -         DM      леко         DM    DM
 *   gravel    D         DM     -               -              -       -         DM      леко
 *   terrain   D (world) DM     -               -              -       -         DM      леко      + distance fade
 *   kerb      -         -      -               -              -       -         DM      блясък
 *   (* тунел: само писти с circuit.tunnel; инертен до setTunnelLighting({on: true}))
 *   By tier: grid on P/B/H/U; S2 motion (every kind but terrain) and the
 *   kerb Nyquist fade on B/H/U, on P behind FEATURE_GAME_VISUALS_V2 (S2 is
 *   fed only with the flag, but for the desktop gravel: GRAVEL_MOTION); S3
 *   specular AA on asphalt + run-off at B/H/U, its normal kernel term at H/U;
 *   rescue (R) compiles none of them. The run-off (M column above) is patched
 *   on phones only behind the same flag and never in rescue (surfacePatched).
 *
 * Near-track phase 3 (ultra plan v2 U-ROAD): FEATURE_GAME_VISUALS_V2 only,
 * never on R. Its GLSL, uniforms and bakes ship in the lazily loaded
 * trackWear.js chunk (loadSurfacePhase3; `ready` re-patches once it lands):
 *
 *   item                          asphalt   runoff    grass  kerb  tiers
 *   S1 wear atlas (one fetch)     ✓         ✓         ✓      ✓     B/H/U
 *   R1 rubber v2, R2 lock-ups     atlas     -         -      -     B/H/U; P: analytic two lanes
 *   marbles from the atlas        ✓         -         -      -     B/H/U
 *   K4 / G3 / O4 tyre wear        -         O4        G3     K4    B/H/U
 *   W1 water potential            atlas A   atlas A   -      -     B/H/U; P: profile A × edge
 *   W2 layered wet                ✓         ✓         -      0.08  P/B/H/U
 *   W3 reflection occluder        ✓         ✓         -      -     B/H/U horizon row; P backdrop
 *                                                                  (+ street wall on street circuits)
 *   A2 micro tile, L3 worn paint  ✓ (L3)    micro     -      -     B/H/U (replaces the 2nd normal tap)
 *   O3 painted run-off band       -         look      -      -     P/B/H/U
 *   G1 mown, G2 edge, G5 turf     -         -         look   -     P/B/H/U (G2 noisy on B/H/U)
 *   K2 kerb ribs                  -         -         -      look  B/H/U
 *   A6 sealed cracks, A7 street   look      -         -      -     B/H/U
 *   clouds under the sheets       every cloud-shadowed kind         P/B/H/U
 *
 *   "look" = per circuit (surfaceLooks.js). K1 kerb profiles and K3 kerb
 *   paint are geometry and canvas (mesh.js), also flag-only and never R.
 *
 * Paint (edge lines, start band, grid boxes) is one analytic layer with
 * box-filtered coverage (surfBand / surfChecker): thin lines fade into their
 * area coverage instead of shimmering, and the grid boxes are painted where
 * race.js gridSlot() actually stands the cars (exact by construction).
 *
 * Cloud shadows sample the cloud texture's ALPHA (coverage), per the
 * atmosphere.js contract. The red channel is the sky shade (1 in clear sky),
 * which darkened 100 % of the road by 16–30 % and lit the cloud cores instead.
 * cloudShadowAt(x, z) is the CPU mirror for the car and cockpit (S0).
 *
 * Tiers (renderTier.js surface letter; resolved only in setQuality, never on
 * governor scale steps): R rescue keeps the plain program (no grid loop, no
 * motion gradients, no specular AA — the driver that needed rescue mode
 * must not meet new shader constructs); P phone; B desktop Low/Medium; H
 * High; U Ultra. Motion-aware filtering (S2) runs on P/B/H/U: the road's
 * along-track travel during the camera exposure (uSurfMotion, from
 * cameraModel's shutter) is added to the texture footprint, so anisotropic
 * filtering integrates the blur at zero extra fetches, and the kerb fades
 * to its block average near the display's Nyquist speed (uKerbFade — on by
 * default on P; on B/H/U since step 7 W3a, from a lower speed, KERB_DESKTOP,
 * with or without visuals v2, to the average's grey: RB-FLASH; P takes the
 * desktop's on KERB_PHONE.band's circuits); in
 * flicker-safe mode it fades on every tier from 3 Hz of colour cycles up
 * (KERB_FLICKER, photosensitivity). R compiles no fade: its kerb takes
 * mesh.js's low-contrast paint instead (KERB_RESCUE_PAINT, texture data), and
 * so does P without visuals v2 on KERB_PHONE.paint's circuits.
 * Specular AA (S3,
 * B/H/U asphalt and run-off) turns the length of each fetched normal-map tap
 * into GGX variance (Toksvig, per tap so the anti-tile blend does not fake
 * roughness; 8-bit quantisation sits under a bias); H/U add the screen-space
 * normal kernel term.
 *
 * Мобилен път (lowPower): асфалтът добавя 1 шумов + 1 профилен fetch (и 1
 * облачен, ако пистата има облаци) към единствения diffuse tap — това е
 * гумираната линия, макро тонът и линиите, без хеширани тайлове. Теренът
 * там е MeshLambertMaterial (terrain.js) — без roughness изобщо, така че
 * кръпката пропуска `roughnessmap_fragment` за него: Lambert няма този
 * chunk и materialPatch би гръмнал при компилация (счупен кадър на всеки
 * телефон, болидът не се рисува). Решава се по класа на материала при
 * кърпенето, не по lowPower — същият материал може да дойде и от другаде.
 *
 * Анти-тайлинг: техниката на Quilez (два виртуални тайла с хеширани
 * отмествания, смесени по нискочестотен шум) с textureGrad, за да не
 * гърмят mip производните на границите. Умишлено НЕ е вариантът с
 * `floor(uv)` клетки — там отместването скача на всяка граница на тайла и
 * шевът се вижда. Същите отмествания и тегло се ползват за map, normalMap
 * и roughnessMap, така че релефът съвпада с албедото.
 *
 * Тестова бележка: заменените chunk-ове са `map_fragment`,
 * `roughnessmap_fragment` (само Standard/Physical), `normal_fragment_maps`,
 * `lights_fragment_begin` (последният се запазва като include и само се
 * допълва), `lights_fragment_end` (само тунелните писти, също запазен като
 * include), `lights_fragment_maps` (phase 3 W3, kept as an include and
 * appended to) — имената са проверени срещу
 * node_modules/three/src/renderers/shaders/ShaderChunk за 0.180; липсващ
 * chunk гърми при компилация през materialPatch, което
 * scripts/game/shader-patch-selftest.mjs проверява за всеки вид × клас
 * материал без WebGL (кръпката се пуска върху ShaderLib текста). Използвани
 * псевдоними от префикса на three за WebGL2: texture2D → texture,
 * texture2DGradEXT → textureGrad, texture2DLodEXT → textureLod (само във
 * фрагмента). Ползвани вградени символи: `rand(vec2)` (common),
 * `nonPerturbedNormal` (normal_fragment_begin), `vViewPosition`, `tbn`,
 * `normalScale`, `reflectedLight`, `irradiance`/`iblIrradiance`/`radiance`
 * (lights_fragment_begin). Никакъв код тук не пипа window/document —
 * модулът се зарежда и в Node.
 */

import * as THREE from 'three';

import { applyPatch, removePatch } from './materialPatch.js';
import { getNoiseTexture } from './noiseTex.js';
import { RACE_OPPONENTS, gridSlot } from './race.js';
import { resolveRenderTier } from './renderTier.js';
import { curvatureRanges } from './sim.js';
import { surfaceLookFor } from './surfaceLooks.js';
import { TUNNEL_LIGHT, TUNNEL_OPENNESS_GLSL, writeTunnelUniform } from './tunnelLight.js';

/** Име на кръпката в materialPatch — една на материал. */
export const PATCH_NAME = 'surface';

/** Patch name of the tunnel wall/ceiling openness (decor.js buildTunnel). */
export const TUNNEL_PATCH_NAME = 'tunnel-openness';

/**
 * Метричната UV на геометрията е u = aLateral / 4, v = aAlong / 4 (4 m на
 * единица); texture.repeat = UV_METRE_UNIT / tile дава тайл в метри.
 */
export const UV_METRE_UNIT = 4;

/** Размер на тайла в метри по вид настилка (десктоп и телефон еднакво). */
export const SURFACE_TILES = Object.freeze({
    asphalt: 2.0,
    runoff: 2.0,
    grass: 2.5,
    gravel: 3.0,
    terrain: 2.6,
});

/** Видовете, които applySurfaceShaders разпознава в подадения обект. */
export const SURFACE_KINDS = Object.freeze(['asphalt', 'runoff', 'grass', 'gravel', 'terrain', 'kerb']);

/**
 * White track paint (edge lines, start band, grid boxes). Linear albedo 0.62
 * ± 0.06: road paint is not paper white and must not clip under the 2.7×
 * sun. Dry 0.60 roughness (anti-skid beads), 0.05 wet (lines shine in the
 * rain). The paint follows the aggregate: only 40 % of the relief is
 * flattened.
 */
export const PAINT = Object.freeze({
    albedo: 0.62,
    albedoNoise: 0.06,
    roughness: 0.6,
    wetRoughness: 0.05,
    flatten: 0.4,
});

/**
 * Edge line: 12 cm wide (ISC App. O: at least 10 cm), with a 2 cm strip of
 * asphalt outside it. Distances are inward from the asphalt edge; the kerb
 * lip (mesh.js KERB_LIP 0.02) covers exactly that strip.
 */
export const EDGE_LINE = Object.freeze({ from: 0.02, to: 0.14 });

/** Dry asphalt roughness floor. 0.65 (not 0.68) leaves room for a 0.66 rubbered line. */
export const DRY_ROUGHNESS_FLOOR = 0.65;

/**
 * Painted grid box around each race.js gridSlot() (metres). front: bar ahead
 * of the sim reference point — the front of the GLB front tyre (axle 1.21 +
 * radius 0.34) plus 0.35 m, so the wing overhangs the bar as on a real grid.
 * The side bars run 2.8 m back past the front tyres; halfWidth leaves 10 cm
 * clear of the tyre sidewalls.
 */
export const GRID_BOX = Object.freeze({ front: 1.9, depth: 2.8, halfWidth: 1.15, line: 0.15 });

/** A real 22-car grid; slots beyond the start straight are skipped (never below the race field). */
export const GRID_SLOTS = 22;

/**
 * Specular anti-aliasing (S3). bias: 8-bit normal-map quantisation leaves
 * |n| within ±0.0048 of 1 at mip 0 of createAsphaltTextures (p99.9 0.0044), so
 * a variance under 0.006 is treated as none — the near wet road keeps its
 * mirror. k: GGX α² gained per unit of Toksvig variance (a vMF lobe of mean
 * length 1 − ε has slope variance ≈ ε per axis, α² ≈ 2ε for Beckmann/GGX; 1
 * keeps the low end of the vetted [1, 2] and loses less of the wet look).
 * kernelMax: Kaplanyan's cap on the screen-space normal term (H/U).
 */
export const SPEC_AA = Object.freeze({ bias: 0.006, k: 1, kernelMax: 0.18 });

/**
 * Motion-aware filtering (S2). capM: the road travel added to the texture
 * footprint is capped (3 m: beyond that the footprint is a smear anyway).
 * The kerb fades to its block average between 40 % and 50 % of the Nyquist
 * speed of its colour cycle (v / (cycle · fps) = 0.5 aliases: wagon wheel).
 * footprint: anisotropic + trilinear filtering widen a requested gradient
 * footprint to ≈ 1.25 × a box of that length (kerb fundamental measured on
 * SwiftShader against the box-shutter model), so the texture footprint gets
 * 0.8 × the travel; the analytic paint filters are exact boxes and take 1.
 */
export const MOTION = Object.freeze({ capM: 3, nyquistFrom: 0.4, nyquistTo: 0.5, footprint: 0.8 });

/**
 * Flicker-safe kerb (photosensitivity, plan D10): the red/white cycle passes
 * any screen point over the kerb at speed / cycle Hz, whatever the distance,
 * and a wheel on the kerb fills a large part of the view with it. WCAG 2.3.1
 * allows at most 3 flashes a second, and the Nyquist fade alone leaves the
 * real 3–30 Hz band (30 m/s on the 1.8 m cycle is 16.7 Hz) at full contrast.
 * In flicker-safe mode the kerb fades to its block average from 2 Hz, fully
 * at 3 Hz (5.4 m/s on the 1.8 m cycle): no kerb flash survives at any speed
 * or frame rate. Without it the phone keeps the Nyquist fade and the desktop
 * its own, earlier one (KERB_DESKTOP, step 7 W3a, RB-FLASH); under them the
 * broadcast-like strobe stays (owner decision, D10).
 */
export const KERB_FLICKER = Object.freeze({ fromHz: 2, toHz: 3 });

/**
 * The desktop's kerb fade (B/H/U, step 7 W3a KRB, RB-FLASH), in colour cycles
 * per frame (speed / (cycle · fps)): none under `from`, full from `to`, and
 * full above. A kerb close to the chase camera is a few big blocks, and each
 * frame its red/white edges sweep a large part of the view in one direction:
 * the meter reads that as a field flashing, from about a fifth of a cycle a
 * frame (the Red Bull Ring T3 hairpin at 0.22–0.27: its kerb windows go with
 * this band), and at the in-step flip near half a cycle (Les Combes at
 * 0.43–0.45, 7 → 2). A fade still ramping where the car drives made it worse
 * on the strong PC, because the partly faded kerb still sweeps the view: the
 * phone's 0.4 → 0.5 band (Les Combes wet 3 → 5), 0.3 → 0.4 (Spa 8 → 9 and
 * 18 → 19) and 0.1 → 0.2 at the corner apexes, 12–17 m/s (nine scan variants
 * rose, KRB-2). So the ramp sits under the corner speeds, at 2–3 colour cycles
 * a second on a 60 Hz display: the toggle's KERB_FLICKER band in cycles per
 * frame. Its strength comes from the speed, the frame rate and the kerb's
 * cycle alone (LD-A7: no distance or car-position edge); above 60 Hz the
 * controller keeps the 60 Hz curve (FIX-KRB-HZ: the fade never starts later,
 * in colour cycles a second, than at 60 Hz). Art cost (LD-12, the FYI sheet):
 * the kerbs show their grey average (KERB_DESKTOP_TARGET) from 16 km/h
 * (19 km/h with the visuals v2 kerb) on a 60 Hz desktop and above.
 */
export const KERB_DESKTOP = Object.freeze({ from: 0.0333, to: 0.05 });

/**
 * What the desktop kerb fades to (B/H/U, step 7 W3a KRB): the paint's block
 * average at its own relative luminance, keeping `chroma` of its colour. W2's
 * lesson (plan §4.7, D-W2-RED): the red/white average drew a pink band, so the
 * target is neither pink nor saturated red; 0 is the average's grey, 1 would
 * be the pink average itself. The luminance stays, so what the flash meter
 * reads (linear luminance; red only falls with the chroma) and the kerb's
 * brightness at speed do not move. A uniform value per tier: 0 programs, no
 * shader text. P keeps the block average (its Nyquist fade, frames unchanged
 * since W2) except on KERB_PHONE.band's circuits; R compiles no fade.
 */
export const KERB_DESKTOP_TARGET = Object.freeze({ chroma: 0 });

/**
 * The phone's kerb guard, by circuit (step 7 W3a KRB-M, RB-FLASH). P's
 * Nyquist fade starts at 0.4 colour cycles a frame, far above the speeds at
 * which a kerb close to the chase camera already flashes a field: the Monaco
 * catch-fence path (the kerb at 1026–1044 m; the reference ghost leaves Loews
 * at about 11 m/s through 950–1150 m). So on these circuits only:
 * - `band`: P with visuals v2 (S2: the fade is compiled) runs the desktop's
 *   band and grey target (KERB_DESKTOP, KERB_DESKTOP_TARGET) as its uniform
 *   values: on the 1.8 m kerb grey from 2.7 m/s at 30 Hz, 5.4 m/s at 60 Hz.
 *   Monaco, and the two phone cells a frame named as a kerb (Red Bull Ring
 *   2000–2500 m, Silverstone 3500–4000 m: visuals v2, 30 fps).
 * - `paint`: P without visuals v2 compiles no fade, so its kerb takes tier
 *   R's low-contrast paint (mesh.js KERB_RESCUE_PAINT) as texture data, still
 *   or moving; it is the toggle's level there too. Its strength does not come
 *   from speed, frame rate and cycle (LD-A7 item 2, extended by name).
 * Chosen by `track.slug`, never by where the car is (LD-A7). R, B/H/U and
 * every other circuit's P are unchanged: 0 programs, no shader text. Art cost
 * (LD-12, the FYI sheet): grey phone kerbs at speed there, faint stripes on
 * Monaco's phones without visuals v2.
 */
export const KERB_PHONE = Object.freeze({
    band: Object.freeze(['monaco', 'red_bull_ring', 'silverstone']),
    paint: Object.freeze(['monaco']),
});

/**
 * Near-track phase 3 (ultra plan v2, U-ROAD), compiled only with
 * FEATURE_GAME_VISUALS_V2 and never on R. W2 layered wet: a 0.12 film that
 * keeps half the normal detail, puddles at three's 0.0525 floor and 90 %
 * flat, paint 0.05, kerbs 0.08. R1 v2: albedo ×(1 − 0.35·R), rubbered line
 * 0.68, off-line dust 0.88 and ×1.06 (the 0.65 dry floor stays). R2 lock-up
 * streaks ×0.55 at 0.6. Micro tile (A2) 0.25 m.
 */
export const PHASE3 = Object.freeze({ film: 0.12, puddle: 0.0525, kerbWet: 0.08, rubber: 0.35, line: 0.68, dust: 0.88, lock: 0.6, microM: 0.25 });

/** Metres of kerb/verge beyond the half width inside the wear atlas span (trackWear.js). */
export const WEAR_MARGIN = 3.5;

/** W3 analytic street wall (decor.js buildStreetWalls): half + 1.45, opaque to 0.95 m, 40 % fence to 3.6 m. */
export const STREET_WALL = Object.freeze({ offset: 1.45, wall: 0.95, fence: 3.6, fenceCover: 0.4 });

/**
 * Phase 3 ships in the lazily loaded trackWear.js chunk: its GLSL
 * (phase3Patch), the wear atlas, the micro tile and the horizon row (plan D8:
 * flag-only code stays out of the Game chunk every player downloads). null
 * until loadSurfacePhase3() resolves; phase-3 features switch on only then.
 *
 * @type {typeof import('./trackWear.js')|null}
 */
let phase3 = null;
/** @type {Promise<typeof import('./trackWear.js')|null>|null} */
let phase3Loading = null;

/**
 * Loads the phase-3 chunk once per page. Never rejects: a failed fetch keeps
 * the road on today's programs (null); the browser caches a failed dynamic
 * import, so there is no retry.
 *
 * @returns {Promise<typeof import('./trackWear.js')|null>}
 */
export function loadSurfacePhase3() {
    phase3Loading ??= import('./trackWear.js').then(
        (module) => (phase3 = module),
        () => null
    );

    return phase3Loading;
}

/** buildPatch's splice points without phase 3. */
const NO_PHASE3 = Object.freeze({
    vertexHead: [],
    vertexMain: [],
    fragmentHead: [],
    uniformNames: [],
    cloudHead: null,
    mapPre: [],
    rubber: null,
    marbles: null,
    paintWorn: [],
    afterLines: [],
    shoulder: null,
    ground: [],
    wet: null,
    roughMap: null,
    roughRubber: null,
    roughLate: [],
    roughWet: null,
    normalMicro: [],
    normalScale: null,
    ribs: null,
    cloudTap: null,
    occl: null,
    direct: null,
});

/**
 * S2 on the phone tier (motion-aware gradients on every road map and the kerb
 * Nyquist fade): off by default. On a 30 Hz-pinned phone any added GPU work is
 * invisible to the governor until it trips the cadence lock for the session
 * (ultra-plan §0 fact 4), and explicit-gradient taps can run at half rate on
 * Apple/Mali/Adreno — so it ships behind the rollout flag (options.visualsV2,
 * FEATURE_GAME_VISUALS_V2; options.phoneMotion overrides it for S2 alone) and
 * is judged by telemetry.
 */
export const PHONE_MOTION_DEFAULT = false;

/**
 * FEATURE_GAME_VISUALS_V2 on phones (options.visualsV2): every phone item that
 * adds texture fetches waits for it, for the same cadence-lock reason as S2 —
 * the painted run-off patch (O1: map + noise + profile + cloud on 2–5k px) and
 * the asphalt diffuse map (asphaltMapsFor: Game.#loadTrackTextures never
 * reached the asphalt before U1, so today's phones run it without a map).
 * Off by default: phones keep exactly what they render today.
 */
export const PHONE_VISUALS_V2_DEFAULT = false;

/**
 * Whether Game should put the procedural asphalt maps on the asphalt (and
 * share them with the painted run-off). Desktop yes; phones only behind
 * FEATURE_GAME_VISUALS_V2 (+1 fetch on every asphalt pixel, 25–60k px);
 * rescue never — the maps never reached any device before U1, so a rescue
 * program with them would be new shader code (M20).
 *
 * @param {{lowPower?: boolean, quality?: object|null, visualsV2?: boolean|null}} [input]
 * @returns {boolean}
 */
export function asphaltMapsFor(input = {}) {
    const lowPower = input.lowPower === true;
    if (surfaceTierFor({ lowPower, quality: input.quality ?? null }) === 'R') {
        return false;
    }

    return !lowPower || (input.visualsV2 ?? PHONE_VISUALS_V2_DEFAULT) === true;
}

/**
 * Whether a surface kind is patched at a tier. The painted run-off (O1) is a
 * surface that had no program before U1: rescue keeps it unpatched (M20: no
 * new shader code), phones only behind FEATURE_GAME_VISUALS_V2.
 *
 * @param {string} kind
 * @param {'R'|'P'|'B'|'H'|'U'} tier
 * @param {boolean} visualsV2
 * @returns {boolean}
 */
export function surfacePatched(kind, tier, visualsV2 = PHONE_VISUALS_V2_DEFAULT) {
    if (kind !== 'runoff') {
        return true;
    }

    return tier !== 'R' && (tier !== 'P' || visualsV2 === true);
}

/**
 * Kerb colour cycle when mesh.js stamps none: red + white block (2 × 0.75 m).
 * mesh.js puts {cycle, mean} on the kerb material's userData.kerbPaint.
 */
const KERB_CYCLE_DEFAULT = 1.5;

/** Диапазон на кодираното отместване на линията в профила: ±SPAN/2 метра. */
const LINE_SPAN = 20;

/** Условна височина на облачния слой (m) — за отместването на сянката по слънцето. */
const CLOUD_HEIGHT = 600;

/** Период на облачния шум по земята (m) — същият в GLSL (1.0 / 900.0). */
const CLOUD_PERIOD = 900;

/** Period of the second (detail) cloud tap, metres — same in GLSL (1.0 / 390.0). */
const CLOUD_DETAIL_PERIOD = 390;

/** Channel of the cloud texture that holds coverage (atmosphere.js makeCloudTexture: A). */
const CLOUD_CHANNEL = 3;

/** Дрейф на облаците в UV единици/секунда при speed 1 (≈ 3.6 m/s вятър). */
const CLOUD_DRIFT = 0.004;

/** |curvature| under which a row counts as straight (same as decor.js findStartStraight). */
const STRAIGHT_CURVATURE = 0.006;

/**
 * texture.repeat за карта върху метрична UV, така че тайлът да е
 * SURFACE_TILES[kind] метра и по двете оси.
 *
 * @param {string} kind
 * @returns {number}
 */
export function surfaceRepeat(kind) {
    return UV_METRE_UNIT / (SURFACE_TILES[kind] ?? SURFACE_TILES.asphalt);
}

/**
 * The surface letter for the current quality (renderTier.js): 'R' rescue,
 * 'P' phone, 'B' desktop Low/Medium, 'H' High, 'U' Ultra.
 *
 * @param {{lowPower?: boolean, quality?: object|null, autoStage?: number}} input
 * @returns {'R'|'P'|'B'|'H'|'U'}
 */
export function surfaceTierFor(input = {}) {
    return resolveRenderTier(input).surface;
}

/**
 * Kerb fade toward its block average (S2 Nyquist fade): 0 below 40 % of the
 * colour cycle's Nyquist speed, 1 from 50 %. At 30 Hz and the 1.5 m cycle
 * that is 18 → 22.5 m/s; at 60 Hz 36 → 45 m/s.
 *
 * @param {number} speed  Along-track speed of the road under the camera, m/s
 * @param {number} fps    Presented frame rate
 * @param {number} [cycle] Metres per red + white pair
 * @returns {number} 0..1
 */
export function kerbNyquistFade(speed, fps, cycle = KERB_CYCLE_DEFAULT) {
    if (!(fps > 0) || !(cycle > 0)) {
        return 0;
    }

    return smoothstep(MOTION.nyquistFrom, MOTION.nyquistTo, Math.abs(speed) / (cycle * fps));
}

/**
 * The desktop's kerb fade toward its block average (KERB_DESKTOP): 0 under
 * `from` colour cycles per frame, 1 from `to`. At 60 Hz and the 1.5 m cycle
 * (visuals v2 off) that is 3.0 → 4.5 m/s; the 1.8 m cycle 3.6 → 5.4 m/s; at
 * 144 Hz 7.2 → 10.8 m/s and 8.6 → 13.0 m/s.
 *
 * @param {number} speed  Along-track speed of the road under the camera, m/s
 * @param {number} fps    Presented frame rate
 * @param {number} [cycle] Metres per red + white pair
 * @returns {number} 0..1
 */
export function kerbDesktopFade(speed, fps, cycle = KERB_CYCLE_DEFAULT) {
    if (!(fps > 0) || !(cycle > 0) || !Number.isFinite(speed)) {
        return 0;
    }

    return smoothstep(KERB_DESKTOP.from, KERB_DESKTOP.to, Math.abs(speed) / (cycle * fps));
}

/**
 * The colour the kerb fades to on a tier (uKerbMean, linear RGB): on B/H/U
 * the block average's grey at its relative luminance with
 * KERB_DESKTOP_TARGET.chroma of its colour; on P (and R, which compiles no
 * fade) the block average itself. The controller passes 'B' for P on
 * KERB_PHONE.band's circuits (KRB-M: the desktop's fade and grey).
 *
 * @param {ArrayLike<number>} mean  The paint's block average, linear RGB (mesh.js kerbPaint.mean)
 * @param {'R'|'P'|'B'|'H'|'U'} tier  The tier whose fade the kerb runs
 * @param {number[]} [out]
 * @returns {number[]} out
 */
export function kerbFadeTarget(mean, tier, out = [0, 0, 0]) {
    const desktop = tier === 'B' || tier === 'H' || tier === 'U';
    const luminance = 0.2126 * mean[0] + 0.7152 * mean[1] + 0.0722 * mean[2];
    const chroma = desktop ? KERB_DESKTOP_TARGET.chroma : 1;
    for (let channel = 0; channel < 3; channel++) {
        out[channel] = chroma === 1 ? mean[channel] : luminance + chroma * (mean[channel] - luminance);
    }

    return out;
}

/**
 * Flicker-safe kerb fade toward its block average (KERB_FLICKER): 0 under
 * 2 Hz of colour cycles, 1 from 3 Hz.
 *
 * @param {number} speed  Along-track speed of the road under the camera, m/s
 * @param {number} [cycle] Metres per red + white pair
 * @returns {number} 0..1
 */
export function kerbFlickerFade(speed, cycle = KERB_CYCLE_DEFAULT) {
    if (!(cycle > 0) || !Number.isFinite(speed)) {
        return 0;
    }

    return smoothstep(KERB_FLICKER.fromHz, KERB_FLICKER.toHz, Math.abs(speed) / cycle);
}

/**
 * Box-shutter model of the kerb strobe: what a viewer sees of the red/white
 * square wave moving at `speed` under a `shutter`-second exposure, sampled at
 * `fps`. contrast is the surviving fundamental (|sinc(blur / cycle)|);
 * aliasHz the apparent frequency after sampling (0 = frozen).
 *
 * @param {number} speed   m/s
 * @param {number} fps     Hz
 * @param {number} shutter s (1/(2·fps) is a 180° shutter)
 * @param {number} [cycle] m
 * @param {{aliasHz: number, contrast: number}} [out]
 * @returns {{aliasHz: number, contrast: number}}
 */
export function kerbStrobe(speed, fps, shutter, cycle = KERB_CYCLE_DEFAULT, out = { aliasHz: 0, contrast: 1 }) {
    const f = Math.abs(speed) / cycle;
    const wrapped = ((f % fps) + fps) % fps;
    out.aliasHz = Math.min(wrapped, fps - wrapped);
    const x = (Math.abs(speed) * Math.max(0, shutter)) / cycle;
    out.contrast = x === 0 ? 1 : Math.abs(Math.sin(Math.PI * x) / (Math.PI * x));

    return out;
}

/**
 * @typedef {object} SurfaceFeatures
 * @property {boolean} attributes   Чете aLateral/aAlong/aHalfWidth (varying vSurf)
 * @property {boolean} worldUv      UV от световните xz (терен) вместо vMapUv
 * @property {boolean} antiTile     Хеширани 2 tap-а за map/normal/roughness
 * @property {boolean} macro        Нискочестотен тон от шума
 * @property {boolean} rubber       Гумирана състезателна линия (+ спирачно износване)
 * @property {boolean} marbles      Тъмни мрамори извън линията в завоите
 * @property {boolean} streak       Отделен шумов tap за ивиците по линията
 * @property {boolean} lines        Аналитични крайни линии, стартова лента и решетка
 * @property {boolean} patches      Ремонтни кръпки 4×9 m
 * @property {boolean} detailNormal Второ семплиране на normalMap отблизо
 * @property {boolean} shoulder     Изтъркан кафяв банкет до асфалта (трева)
 * @property {boolean} cloud        Облачни сенки върху директната светлина
 * @property {boolean} cloudDetail  Втори облачен tap
 * @property {'full'|'sheen'|'mild'|false} wet  Режим на мокрото
 * @property {boolean} puddles      Локви (само wet 'full' на десктоп)
 * @property {boolean} distanceFade Избледняване на тайла към средния цвят далече
 * @property {boolean} nightSheen   По-гланцов асфалт под прожектори
 * @property {boolean} fineNoise    Нужен е вторият (фин) шумов tap
 * @property {boolean} tunnel       Tunnel openness + luminaire (circuits with a tunnel, attribute kinds)
 * @property {boolean} grid         Grid boxes (lines, every tier but R)
 * @property {boolean} motion       S2: road travel added to the texture footprint (not terrain, not R)
 * @property {boolean} nyquist      S2: kerb fade to its block average near Nyquist (kerb, not R)
 * @property {boolean} specAA       S3: Toksvig variance from the normal-map taps (B/H/U asphalt, run-off)
 * @property {boolean} specKernel   S3: screen-space normal kernel term (H/U)
 * @property {boolean} v3           Phase 3 plumbing (FEATURE_GAME_VISUALS_V2, not R): clouds under the visible sheets
 * @property {boolean} wear         S1 atlas fetch (B/H/U): R1 rubber, R2 lock-ups, K4, G3, O4, W1
 * @property {boolean} rubber2      R1 on P: the analytic two-lane rubber from the profile texel
 * @property {boolean} water        W1: puddles where water gathers (atlas A, or profile A × edge on P)
 * @property {boolean} wet2         W2 layered wet (film, puddles, paint, kerbs)
 * @property {boolean} micro        A2 micro tile (replaces the second normal tap)
 * @property {boolean} worn         L3 paint worn through on the aggregate peaks
 * @property {number} occl          W3 reflection occluder: 0 off, 1 backdrop (+ street wall), 2 + the horizon row
 * @property {boolean} wall         W3 analytic street wall
 * @property {boolean} roPaint      O3 painted run-off band
 * @property {boolean} mown         G1 mown stripes (aTangent)
 * @property {boolean} paved        The strip between a street circuit's road and its wall: its dirt is grey (as dark as soil), not a lawn's brown
 * @property {number} edge2         G2: 1 contact band + look shoulder, 2 + noisy soil/grass boundary
 * @property {boolean} turf         G5 astroturf band
 * @property {boolean} ribs         K2 kerb ribs
 * @property {boolean} cracks       A6 sealed transverse cracks (look.age ≥ 0.5)
 * @property {boolean} furniture    A7 manholes and ghost lane markings (street circuits)
 */

/**
 * Флаговете на ефектите за даден вид настилка и устройство.
 *
 * @param {string} kind
 * @param {{detail?: boolean, cloud?: boolean, night?: boolean, tunnel?: boolean, tier?: 'R'|'P'|'B'|'H'|'U', phoneMotion?: boolean}} [context]
 * @returns {SurfaceFeatures}
 */
export function surfaceFeatures(kind, context = {}) {
    const detail = context.detail !== false;
    const cloud = context.cloud === true;
    const night = context.night === true;
    // Only kinds that carry aAlong can place the portals; the tunnel exists on
    // one circuit, so every other circuit keeps its programs byte-identical.
    const tier = ['R', 'P', 'B', 'H', 'U'].includes(context.tier) ? context.tier : detail ? 'B' : 'P';
    const modern = tier !== 'R';
    const tunnel = context.tunnel === true && modern;
    // Phone S2 only behind the rollout flag (PHONE_MOTION_DEFAULT).
    const moving = modern && (tier !== 'P' || (context.phoneMotion ?? PHONE_MOTION_DEFAULT) === true);
    const specAA = detail && (tier === 'B' || tier === 'H' || tier === 'U') && (kind === 'asphalt' || kind === 'runoff');
    // Phase 3: only with FEATURE_GAME_VISUALS_V2, never on R.
    const v3 = context.v3 === true && modern;
    const desk = v3 && detail && (tier === 'B' || tier === 'H' || tier === 'U');
    const look = context.look ?? surfaceLookFor(null);
    const road = kind === 'asphalt' || kind === 'runoff';

    const base = {
        attributes: false,
        worldUv: false,
        antiTile: false,
        macro: false,
        rubber: false,
        marbles: false,
        streak: false,
        lines: false,
        patches: false,
        detailNormal: false,
        shoulder: false,
        cloud,
        cloudDetail: cloud && detail,
        wet: false,
        puddles: false,
        distanceFade: false,
        nightSheen: false,
        fineNoise: false,
        tunnel: false,
        // No tier label here: the GLSL (and so the program key) follows the
        // flags alone, so tiers that compile the same code share one program.
        grid: false,
        // Every kind whose v runs along the track (not the world-mapped terrain).
        motion: moving && kind !== 'terrain',
        nyquist: moving && kind === 'kerb',
        specAA,
        specKernel: specAA && (tier === 'H' || tier === 'U'),
        v3,
        wear: desk && kind !== 'gravel' && kind !== 'terrain',
        rubber2: v3 && !detail && kind === 'asphalt',
        water: v3 && road,
        wet2: v3 && (road || kind === 'kerb'),
        micro: desk && road,
        worn: desk && kind === 'asphalt',
        occl: v3 && road ? (desk ? 2 : 1) : 0,
        wall: v3 && road && context.street === true,
        roPaint: v3 && kind === 'runoff' && look.runoffPaint !== null,
        mown: v3 && kind === 'grass' && look.mown !== null && context.mown === true,
        edge2: v3 && kind === 'grass' ? (desk ? 2 : 1) : 0,
        paved: kind === 'grass' && context.street === true,
        turf: v3 && kind === 'grass' && look.astroturf !== null,
        ribs: desk && kind === 'kerb' && look.kerb.ribbed === true,
        // Sealed cracks belong to old public-road asphalt, not to resurfaced circuits.
        cracks: desk && kind === 'asphalt' && look.age >= 0.5,
        furniture: desk && kind === 'asphalt' && look.furniture === true,
    };

    switch (kind) {
        case 'asphalt':
            return {
                ...base,
                attributes: true,
                antiTile: detail,
                macro: true,
                rubber: true,
                marbles: detail,
                // The atlas replaces the streak noise tap (B stays at 14 fetches).
                streak: detail && !desk,
                lines: true,
                grid: modern,
                patches: detail,
                detailNormal: detail && !desk,
                wet: 'full',
                puddles: detail,
                nightSheen: night,
                fineNoise: detail,
                tunnel,
            };
        case 'runoff':
            return {
                ...base,
                attributes: true,
                antiTile: detail,
                macro: true,
                detailNormal: detail && !desk,
                wet: 'full',
                puddles: detail,
                nightSheen: night,
                fineNoise: detail,
                tunnel,
            };
        case 'grass':
            return { ...base, attributes: true, antiTile: detail, macro: true, shoulder: true, wet: 'mild', fineNoise: desk, tunnel };
        case 'gravel':
            return { ...base, antiTile: detail, macro: true, wet: 'mild' };
        case 'terrain':
            return { ...base, worldUv: true, antiTile: detail, macro: true, distanceFade: true, wet: 'mild' };
        case 'kerb':
            // K4 reads the atlas through the kerb's own aLateral/aAlong/aHalfWidth. The
            // kerb geometry always carries them, so in a tunnel it takes the openness
            // too (P0): a sky-lit kerb line in a dark bore read as a glowing stripe.
            return { ...base, attributes: base.wear || tunnel, wet: 'sheen', nightSheen: night, tunnel };
        default:
            throw new RangeError(`surfaceShader: непознат вид настилка „${kind}"`);
    }
}

/**
 * Пече профилната текстура на пистата (count × 1, RGBA8, RepeatWrapping по
 * u, за да се затвори кръгът на S/F).
 *
 *   R: raceOffset (±LINE_SPAN/2 m → 0..1)
 *   G: мрамори = clamp(|raceCurv| · 60) — пълни при радиус ≤ 50 m
 *   B: спирачна зона 0..1 (същите събития като табелите/следите в decor:
 *      curvatureRanges(0.02, 3), слети под 12 реда, 110 m преди, 12 m след)
 *   A: равнинност 1 − clamp(|банкинг|·40 + |наклон|·25) — локвите стоят
 *      само където напречният наклон е под ~2.5 %
 *
 * Phase 3 on B/H/U adds a second row (W3): the horizon elevation seen from
 * the centreline towards (forward, back, left, right), elevation / 45° —
 * sampled at v 0.75, the profile row at 0.25. One-row programs keep 0.5.
 *
 * @param {import('./track.js').Track} track
 * @param {Uint8Array|null} [horizon] count × 4 bytes (bakeHorizonRow)
 * @returns {THREE.DataTexture}
 */
export function buildTrackProfileTexture(track, horizon = null) {
    const { count, spacing, raceOffset, raceCurv, bankSlope, gradient } = track;
    const data = new Uint8Array(count * (horizon ? 8 : 4));
    if (horizon) {
        data.set(horizon, count * 4);
    }
    const brake = new Float32Array(count);

    const events = [];
    for (const range of curvatureRanges(track, 0.02, 3)) {
        const last = events[events.length - 1];
        if (last && range.from - last.to < 12) {
            last.to = range.to;
        } else {
            events.push({ from: range.from, to: range.to });
        }
    }
    const lead = Math.round(110 / spacing);
    const tail = Math.round(12 / spacing);
    for (const event of events) {
        const rows = lead + tail + 1;
        for (let r = 0; r < rows; r++) {
            const i = (((event.from - lead + r) % count) + count) % count;
            brake[i] = Math.max(brake[i], smoothstep(0.15, 0.95, r / rows));
        }
    }

    for (let i = 0; i < count; i++) {
        const offset = raceOffset ? raceOffset[i] : 0;
        const curv = raceCurv ? Math.abs(raceCurv[i]) : 0;
        const bank = bankSlope ? Math.abs(bankSlope[i]) : 0;
        const grade = gradient ? Math.abs(gradient[i]) : 0;
        data[i * 4] = toByte(offset / LINE_SPAN + 0.5);
        data[i * 4 + 1] = toByte(curv * 60);
        data[i * 4 + 2] = toByte(brake[i]);
        data[i * 4 + 3] = toByte(1 - Math.min(1, bank * 40 + grade * 25));
    }

    const texture = new THREE.DataTexture(data, count, horizon ? 2 : 1, THREE.RGBAFormat, THREE.UnsignedByteType);
    texture.name = `surface-profile-${track.slug ?? 'track'}`;
    texture.wrapS = THREE.RepeatWrapping;
    texture.wrapT = THREE.ClampToEdgeWrapping;
    texture.magFilter = THREE.LinearFilter;
    texture.minFilter = THREE.LinearFilter;
    texture.generateMipmaps = false;
    texture.needsUpdate = true;

    return texture;
}

/**
 * @typedef {object} GridLayout
 * @property {Float32Array} along    Per slot: metres along the track from the start line (negative = behind), in sStartD space
 * @property {Float32Array} lateral  Per slot: metres along the track normal (+ = right), as aLateral
 * @property {Int32Array} rows       Per slot: track row of the sim reference point (gridSlot().index)
 * @property {number} count          Slots painted (≥ the race field, ≤ GRID_SLOTS)
 * @property {number} fitA           along ≈ fitA + fitB·i (candidate pick in GLSL)
 * @property {number} fitB
 * @property {number} fitResidual    max |along_i − fit(i)|, metres
 * @property {number} rangeFrom      sStartD span the shader tests (box extents included)
 * @property {number} rangeTo
 */

/**
 * Where the grid boxes go: race.js gridSlot() for every slot, re-expressed
 * in the surface coordinates (aAlong relative to the start line, aLateral).
 * The positions are read back from gridSlot() itself rather than from its
 * private constants, so replays and paint can never disagree.
 *
 * @param {import('./track.js').Track} track
 * @param {number} [startS] Start line position along aAlong (uStartS)
 * @returns {GridLayout}
 */
export function gridLayoutFor(track, startS = 0) {
    const { count: rowCount, spacing, xs, zs, nx, nz, curvature } = track;
    const lapLength = rowCount * spacing;
    const along = new Float32Array(GRID_SLOTS);
    const lateral = new Float32Array(GRID_SLOTS);
    const rows = new Int32Array(GRID_SLOTS);

    for (let i = 0; i < GRID_SLOTS; i++) {
        const slot = gridSlot(track, i);
        const row = slot.index;
        rows[i] = row;
        along[i] = wrapSigned(row * spacing - startS, lapLength);
        lateral[i] = (slot.x - xs[row]) * nx[row] + (slot.z - zs[row]) * nz[row];
    }

    // Contiguous straight behind row 0, as decor.js findStartStraight: boxes
    // stop where the straight bends, but never below the cars on the grid.
    const limit = Math.min(180, Math.floor(rowCount / 3));
    let straightRows = 0;
    while (straightRows < limit && Math.abs(curvature[(((-straightRows - 1) % rowCount) + rowCount) % rowCount]) < STRAIGHT_CURVATURE) {
        straightRows++;
    }
    const straightMetres = straightRows * spacing;
    let count = 0;
    while (count < GRID_SLOTS && -(along[count] + GRID_BOX.front - GRID_BOX.depth) <= straightMetres + 0.5) {
        count++;
    }
    count = Math.max(count, Math.min(GRID_SLOTS, RACE_OPPONENTS + 1));

    // Least-squares line through the painted slots; GLSL rounds to the
    // nearest index and tests it ±1.
    let sumI = 0;
    let sumA = 0;
    let sumII = 0;
    let sumIA = 0;
    for (let i = 0; i < count; i++) {
        sumI += i;
        sumA += along[i];
        sumII += i * i;
        sumIA += i * along[i];
    }
    const denominator = count * sumII - sumI * sumI;
    const fitB = denominator !== 0 ? (count * sumIA - sumI * sumA) / denominator : -1;
    const fitA = (sumA - fitB * sumI) / count;
    let fitResidual = 0;
    let lowest = Infinity;
    let highest = -Infinity;
    for (let i = 0; i < count; i++) {
        fitResidual = Math.max(fitResidual, Math.abs(along[i] - (fitA + fitB * i)));
        lowest = Math.min(lowest, along[i]);
        highest = Math.max(highest, along[i]);
    }
    const margin = GRID_BOX.line + 0.5;

    return {
        along,
        lateral,
        rows,
        count,
        fitA,
        fitB,
        fitResidual,
        rangeFrom: lowest + GRID_BOX.front - GRID_BOX.depth - margin,
        rangeTo: highest + GRID_BOX.front + margin,
    };
}

/**
 * Tunnel uniforms are shared by reference between the road patch and the
 * decor.js wall/ceiling patch, so one setTunnelLighting() drives both.
 *
 * @type {WeakMap<object, Record<string, {value: unknown}>>}
 */
const tunnelUniformCache = new WeakMap();

/**
 * Shared tunnel uniforms for this track (created once per track object), on
 * the tunnelLight.js contract. uTunnel: writeTunnelUniform (from, to, rampM,
 * kInside) — no tunnel packs from > to, read as open everywhere. uTunnelOn:
 * 0 keeps today's look until auto-exposure can lift the dark interior.
 * uTunnelLuminance: TUNNEL_LIGHT.luminance, added as irradiance·(1 − k).
 * uTunnelPlaneA/B: portal planes for the gallery walls (depth =
 * dot(p.xz, P.xy) + P.z, positive inside). uTunnelDirect: also gate DIRECT
 * light by k — only where the tunnel casts no shadow (phones strip decor
 * casters) and has no spot lamps (nightLights puts 2 near the car on desktop).
 *
 * @param {import('./track.js').Track} track
 * @param {{from: number, to: number}|null|undefined} tunnel circuit.tunnel (metres)
 * @returns {Record<string, {value: unknown}>}
 */
export function tunnelUniformsFor(track, tunnel) {
    let uniforms = tunnelUniformCache.get(track);
    if (uniforms) {
        return uniforms;
    }
    const planeA = new THREE.Vector3(0, 0, -1);
    const planeB = new THREE.Vector3(0, 0, -1);
    if (tunnel && tunnel.to > tunnel.from) {
        // Same rows as decor.js buildTunnel: the planes stand on the portal geometry.
        const { spacing, count } = track;
        const a = ((Math.round(tunnel.from / spacing) % count) + count) % count;
        const b = ((Math.round(tunnel.to / spacing) % count) + count) % count;
        planeA.set(track.tx[a], track.tz[a], -(track.xs[a] * track.tx[a] + track.zs[a] * track.tz[a]));
        planeB.set(-track.tx[b], -track.tz[b], track.xs[b] * track.tx[b] + track.zs[b] * track.tz[b]);
    }
    const luminance = TUNNEL_LIGHT.luminance;
    uniforms = {
        uTunnel: { value: writeTunnelUniform(tunnel ?? null, new THREE.Vector4()) },
        uTunnelOn: { value: 0 },
        uTunnelLuminance: { value: new THREE.Vector3(luminance[0], luminance[1], luminance[2]) },
        uTunnelDirect: { value: 0 },
        uTunnelPlaneA: { value: planeA },
        uTunnelPlaneB: { value: planeB },
    };
    tunnelUniformCache.set(track, uniforms);

    return uniforms;
}

/**
 * Patches a wall material in or around the tunnel with the openness term.
 * space 'world' (the gallery's own walls and ceiling): depth from the two
 * portal planes — a wedge, not a bounded volume, so the material must belong
 * to the tunnel alone. space 'along': depth from the geometry's aAlong
 * attribute (decor.js strips/walls), exact for materials that run the whole
 * lap, like the street barriers and fences; an InstancedBufferAttribute
 * aAlong works the same (fence poles). Direct light follows uTunnelDirect as
 * on the road: phones have no tunnel shadow casters, so without it a
 * sun-facing wall would stay sunlit beside a dark road.
 *
 * @param {THREE.Material} material
 * @param {import('./track.js').Track} track
 * @param {{from: number, to: number}} tunnel
 * @param {{space?: 'world'|'along'}} [options]
 * @returns {THREE.Material}
 */
export function applyTunnelOpenness(material, track, tunnel, options = {}) {
    const shared = tunnelUniformsFor(track, tunnel);
    const along = options.space === 'along';
    // Along: exactly tunnelLight's padokTunnelOpenness. World: the same ramp on
    // the plane depth (the gallery is curved; planes stand at the portals).
    const openness = along
        ? 'padokTunnelOpenness(vTunnelAlong, uTunnel)'
        : 'mix(1.0, uTunnel.w, uTunnel.y > uTunnel.x ? smoothstep(0.0, max(uTunnel.z, 1e-3), min(dot(vTunnelWorld.xz, uTunnelPlaneA.xy) + uTunnelPlaneA.z, dot(vTunnelWorld.xz, uTunnelPlaneB.xy) + uTunnelPlaneB.z)) : 0.0)';
    const names = ['uTunnel', 'uTunnelOn', 'uTunnelLuminance', 'uTunnelDirect'];

    return applyPatch(material, {
        name: TUNNEL_PATCH_NAME,
        uniforms: pickUniforms(shared, along ? names : [...names, 'uTunnelPlaneA', 'uTunnelPlaneB']),
        vertexHead: along ? 'attribute float aAlong;\nvarying float vTunnelAlong;' : 'varying vec3 vTunnelWorld;',
        vertexMain: along
            ? 'vTunnelAlong = aAlong;'
            : [
                '{',
                '    vec4 sTw = vec4(transformed, 1.0);',
                '    #ifdef USE_INSTANCING',
                '    sTw = instanceMatrix * sTw;',
                '    #endif',
                '    vTunnelWorld = (modelMatrix * sTw).xyz;',
                '}',
            ].join('\n'),
        fragmentHead: [
            along ? 'varying float vTunnelAlong;' : 'varying vec3 vTunnelWorld;',
            'uniform vec4 uTunnel;',
            'uniform float uTunnelOn;',
            'uniform vec3 uTunnelLuminance;',
            'uniform float uTunnelDirect;',
            ...(along ? [TUNNEL_OPENNESS_GLSL] : ['uniform vec3 uTunnelPlaneA;', 'uniform vec3 uTunnelPlaneB;']),
        ].join('\n'),
        replace: [['lights_fragment_end', [
            '{',
            `    float sTunK = mix(1.0, ${openness}, uTunnelOn);`,
            // Direct light is already summed here; same gate as the road.
            '    float sTunDirect = mix(1.0, sTunK, uTunnelDirect);',
            '    reflectedLight.directDiffuse *= sTunDirect;',
            '    reflectedLight.directSpecular *= sTunDirect;',
            TUNNEL_INDIRECT_GLSL,
            '}',
            '#include <lights_fragment_end>',
        ].join('\n')]],
    });
}

/**
 * Scales the indirect terms by sTunK and adds the luminaire (lights_fragment_end
 * prefix). Declared by lights_fragment_begin: irradiance/iblIrradiance under
 * RE_IndirectDiffuse, radiance under RE_IndirectSpecular (Lambert has no IBL).
 */
const TUNNEL_INDIRECT_GLSL = [
    '    #if defined( RE_IndirectDiffuse )',
    '    irradiance = irradiance * sTunK + uTunnelLuminance * (1.0 - sTunK);',
    '    iblIrradiance *= sTunK;',
    '    #endif',
    '    #if defined( RE_IndirectSpecular )',
    '    radiance *= sTunK;',
    '    #endif',
].join('\n');

/**
 * A float uniform of its own hidden class, for values written every frame.
 * three.js reads only `.value` (WebGLUniforms.upload). A `{ value }` literal
 * shares one map with every other uniform, and that map's field also holds
 * objects, so each double written to it boxes (16 B a frame). Here the field
 * stays a double, and V8 stores it in place.
 */
class FloatUniform {
    constructor() {
        // A non-integer first, so the field's representation starts as Double.
        this.value = 0.5;
        this.value = 0;
    }
}

/**
 * Споделените uniform обекти — ЕДИН набор за всички кърпени материали
 * (пазят се по референция в кръпките; сменя се само .value).
 *
 * @param {import('./track.js').Track} track
 * @param {{cloudTexture?: THREE.Texture|null, noiseTexture?: THREE.Texture|null, startS?: number, tunnel?: {from: number, to: number}|null}} [options]
 * @returns {Record<string, {value: unknown}>}
 */
export function createSurfaceUniforms(track, options = {}) {
    const noise = options.noiseTexture ?? getNoiseTexture(256);
    const period = track.count * track.spacing;
    const startS = Number.isFinite(options.startS) ? options.startS : 0;

    const uniforms = {
        uTime: { value: 0 },
        uWet: { value: 0 },
        uNightSheen: { value: 0 },
        uStartS: { value: startS },
        uStartCells: { value: startCellsFor(track, startS) },
        uTrackLength: { value: period },
        uProfileScale: { value: 1 / period },
        // Тексел i е центриран на (i + 0.5) / count, а ред i е на i·spacing.
        uProfileOffset: { value: 0.5 / track.count },
        uCloudOffset: { value: new THREE.Vector2() },
        uCloudStrength: { value: 0 },
        tNoise: { value: noise },
        tCloud: { value: options.cloudTexture ?? noise },
        tProfile: { value: buildTrackProfileTexture(track) },
        // Two slots per vec4 (along, lateral): 11 uniform vectors, not 22.
        uGridSlots: { value: Array.from({ length: GRID_SLOTS / 2 }, () => new THREE.Vector4()) },
        uGridFit: { value: new THREE.Vector4() },
        uGridRange: { value: new THREE.Vector2(1, -1) },
        // S2: metres of along-track road travel during the exposure, and the
        // kerb's fade to its block average (setMotion; a FloatUniform, since
        // it follows the speed through the Nyquist ramp frame by frame).
        uSurfMotion: { value: 0 },
        uKerbFade: new FloatUniform(),
        uKerbMean: { value: new THREE.Color(0.5, 0.25, 0.24) },
        // Phase 3 clouds under the visible sheets: atmosphere's cloudShadow
        // offset (by reference once setCloudSource runs) and tile, contract
        // vec2(x, −z) / tile + offset. The other phase-3 uniforms arrive with
        // the lazy chunk (trackWear.js createPhase3State).
        uCloudUv: { value: new THREE.Vector2() },
        uCloudTile: { value: 1000 },
    };
    writeGridUniforms(uniforms, gridLayoutFor(track, startS));
    Object.assign(uniforms, tunnelUniformsFor(track, options.tunnel ?? null));

    return uniforms;
}

/**
 * Chequer cells across the start band: ~0.6 m squares from edge to edge.
 *
 * @param {import('./track.js').Track} track
 * @param {number} startS
 * @returns {number}
 */
function startCellsFor(track, startS) {
    const row = ((Math.round(startS / track.spacing) % track.count) + track.count) % track.count;

    return Math.max(2, Math.round((2 * track.halfWidths[row]) / 0.6));
}

/**
 * @param {Record<string, {value: any}>} uniforms
 * @param {GridLayout} layout
 */
function writeGridUniforms(uniforms, layout) {
    const slots = uniforms.uGridSlots.value;
    for (let i = 0; i < GRID_SLOTS; i += 2) {
        slots[i / 2].set(layout.along[i], layout.lateral[i], layout.along[i + 1], layout.lateral[i + 1]);
    }
    uniforms.uGridFit.value.set(layout.fitA, layout.fitB, Math.max(0, layout.count - 1), layout.count);
    if (layout.count > 0) {
        uniforms.uGridRange.value.set(layout.rangeFrom, layout.rangeTo);
    } else {
        uniforms.uGridRange.value.set(1, -1);
    }
}

/**
 * Кърпи един материал за даден вид настилка. По-ниското ниво на
 * applySurfaceShaders — за клонинги (buildOpponentRig не кърпи настилки,
 * но terrain.js може да върне повече от един материал).
 *
 * @param {THREE.Material} material
 * @param {string} kind
 * @param {SurfaceFeatures} features
 * @param {Record<string, {value: unknown}>} uniforms
 * @param {Record<string, {value: unknown}>|null} [own] Uniform objects this material binds
 *   instead of the shared ones of the same name (the same GLSL, so the same program)
 * @returns {THREE.Material}
 */
export function patchSurfaceMaterial(material, kind, features, uniforms, own = null) {
    if (!material?.isMaterial) {
        throw new TypeError(`surfaceShader: „${kind}" не е three.js Material`);
    }
    // Standard/Physical (isMeshStandardMaterial е true и за Physical) имат
    // roughness pipeline; Lambert/Basic/Phong — не, и техният шейдър няма
    // <roughnessmap_fragment>. Определя се по материала, за да не гърми
    // materialPatch при подмяна на липсващ chunk.
    // mesh.js stamps the kerb paint's colour cycle and block average.
    const kerbPaint = kind === 'kerb' ? material.userData.kerbPaint ?? null : null;
    if (kerbPaint && Array.isArray(kerbPaint.mean) && uniforms.uKerbMean) {
        uniforms.uKerbMean.value.setRGB(kerbPaint.mean[0], kerbPaint.mean[1], kerbPaint.mean[2]);
    }
    const uvPerMetre = kind === 'kerb'
        ? 1 / (kerbPaint?.cycle > 0 ? kerbPaint.cycle : KERB_CYCLE_DEFAULT)
        : 1 / (SURFACE_TILES[kind] ?? SURFACE_TILES.asphalt);
    const patch = buildPatch(kind, features, { pbr: material.isMeshStandardMaterial === true, uvPerMetre });
    patch.uniforms = pickUniforms(own ? { ...uniforms, ...own } : uniforms, patch.uniformNames);
    delete patch.uniformNames;
    material.userData.surface = { kind, features };

    return applyPatch(material, patch);
}

/**
 * The program-key part of the material's surface patch ('' = not patched).
 *
 * @param {THREE.Material} material
 * @returns {string}
 */
function surfacePatchKey(material) {
    return material.userData.patches?.find((patch) => patch.name === PATCH_NAME)?.key ?? '';
}

/**
 * @typedef {object} TunnelLighting
 * @property {boolean} [on]          Enable openness + luminaire (default off: today's look)
 * @property {number} [kInside]      Indirect scale deep inside (TUNNEL_LIGHT.kInside)
 * @property {number} [rampM]        Portal ramp length, metres (TUNNEL_LIGHT.rampM)
 * @property {number[]} [luminance]  Luminaire irradiance, linear rgb (TUNNEL_LIGHT.luminance)
 * @property {boolean} [direct]      Also gate direct light (phones: no tunnel shadow casters, no spots)
 */

/**
 * @typedef {object} SurfaceController
 * @property {Record<string, {value: unknown}>} uniforms
 * @property {Record<string, SurfaceFeatures>} features  По вид, само за кърпените материали
 * @property {(dt: number, camera?: THREE.Camera, sunDir?: THREE.Vector3) => void} update
 * @property {(value: number) => void} setWet             0 сухо … 1 мокро (без прекомпилация)
 * @property {(value: number) => void} setCloudStrength   0..1 (действа само ако видът е компилиран с облаци)
 * @property {(value: number) => void} setNightSheen      0..1
 * @property {(metres: number) => void} setStartS         Позиция на стартовата лента по aAlong (решетката се мести с нея)
 * @property {(x: number, z: number) => number} cloudShadowAt  CPU mirror of the road's cloud factor on direct light (1 = no cloud)
 * @property {(options: TunnelLighting) => void} setTunnelLighting  P0 tunnel openness (no recompile)
 * @property {(alongSpeed: number, fps: number, shutter: number, road?: boolean) => void} setMotion
 *           S2 feed, every frame: the road's along-track speed under the camera (m/s; 0 for
 *           TV/static cameras), the presented frame rate and the pre-filter shutter
 *           (cameraModel residualShutter: camera shutter minus what post blur already smears).
 *           road false (FEATURE_GAME_VISUALS_V2 off): only the gravel's own travel is written, on
 *           the desktop tiers (step 7 W2, GRAVEL_MOTION); every other kind stays at rest. The
 *           kerb's fade is written either way (step 7 W3a)
 * @property {(kind: string, tiles: number) => void} setMapTiles
 *           Step 7 W2: the grass's or the gravel's map repeats `tiles` times per surface tile
 *           (SURFACE_TILES; the CC0 ground maps hold one set: 2, Game.js GROUND_MAP_TILES), so its
 *           S2 travel is scaled by the same factor (1 until a map that needs it is applied)
 * @property {(on: boolean) => void} setFlickerSafe      „Без мигащи ефекти": the kerb fades from 3 Hz of colour cycles up (KERB_FLICKER), every tier but R
 * @property {(tier: 'R'|'P'|'B'|'H'|'U') => boolean} setTier  Re-patches for a new surface tier; true only when a
 *           program's GLSL changed (warm up then — H ↔ U and B ↔ H on grass/gravel/terrain/kerb change nothing).
 *           Also writes the tier's kerb fade target (kerbFadeTarget) and switches R's kerb paint (step 7 W3a)
 * @property {() => 'R'|'P'|'B'|'H'|'U'} getTier
 * @property {() => void} dispose                         Освобождава профила и маха кръпките
 */

/**
 * Кърпи всички подадени повърхностни материали и връща контролера им.
 *
 * @param {Partial<Record<'asphalt'|'runoff'|'grass'|'gravel'|'terrain'|'kerb', THREE.Material|THREE.Material[]>>} materials
 * @param {import('./track.js').Track} track
 * @param {import('./circuits.js').CircuitStyle} circuit
 * @param {{
 *   lowPower?: boolean,
 *   quality?: object,
 *   detail?: boolean,
 *   cloudTexture?: THREE.Texture|null,
 *   noiseTexture?: THREE.Texture|null,
 *   cloudStrength?: number|null,
 *   wet?: number,
 *   startS?: number,
 *   tier?: 'R'|'P'|'B'|'H'|'U',
 *   autoStage?: number,
 *   flickerSafe?: boolean,
 *   visualsV2?: boolean,
 *   phoneMotion?: boolean,
 *   rescueGrid?: THREE.Object3D|null,
 *   phase3?: boolean,
 *   paintGain?: readonly number[],
 *   cloudShadow?: {offset: THREE.Vector2, tileMetres: number, strength?: number}|null,
 *   maxAniso?: number,
 *   maxTextureSize?: number,
 *   grandstands?: Array<{cx: number, cz: number, radius: number, top: number}>|null,
 * }} [options] tier: the surface letter (surfaceTierFor); by default resolved
 *   from lowPower + quality + autoStage (0). visualsV2: FEATURE_GAME_VISUALS_V2,
 *   the phone rollout flag (S2 and the painted run-off on P; default
 *   PHONE_VISUALS_V2_DEFAULT, off). phoneMotion: overrides it for S2 alone.
 *   phase3: near-track phase 3 (U-ROAD) with the flag; only a Game that
 *   joins `ready` into its warm-up passes it (hand-off rows G2/G3), so a tree
 *   without that wiring never loads the chunk or re-patches mid-session.
 *   paintGain: linear r g b on the painted run-off's own colours, which no
 *   material colour reaches (nightFlood.js `road`; none: as authored).
 *   rescueGrid: decor.js's unlit grid mesh, shown only while the tier is R
 *   (the shader paints the boxes on every other tier).
 * @returns {SurfaceController}
 */
export function applySurfaceShaders(materials, track, circuit, options = {}) {
    const lowPower = options.lowPower === true;
    const detail = options.detail ?? !lowPower;
    let tier = options.tier ?? surfaceTierFor({ lowPower, quality: options.quality ?? null, autoStage: options.autoStage ?? 0 });
    let flickerSafe = options.flickerSafe === true;
    // Fixed for the Game's life: flipping it would recompile mid-race.
    const visualsV2 = (options.visualsV2 ?? PHONE_VISUALS_V2_DEFAULT) === true;
    // Near-track phase 3: the flag, and a caller that waits for `ready`.
    const phase3Wanted = visualsV2 && options.phase3 === true;
    const phoneMotion = (options.phoneMotion ?? options.visualsV2 ?? PHONE_MOTION_DEFAULT) === true;
    const rescueGrid = options.rescueGrid?.isObject3D ? options.rescueGrid : null;
    const look = circuit?.look ?? {};
    const night = circuit?.atmosphere?.night === true || look.preset === 'night';
    const cloudStrength = clamp01(options.cloudStrength ?? cloudStrengthFor(look, night));
    const tunnel = circuit?.tunnel ?? null;

    const uniforms = createSurfaceUniforms(track, { ...options, tunnel });
    // Step 7 W2: the grass and the gravel bind S2 travel objects of their own
    // (same uniform name, same GLSL: no program and no shader text change):
    // - GRAVEL_MOTION (the W2 INT review's blocker): without
    //   FEATURE_GAME_VISUALS_V2 the desktop tiers feed the gravel alone
    //   (setMotion with `road` false) while every other kind keeps
    //   uSurfMotion at 0. Without it the CC0 gravel streamed past the chase
    //   camera at Monza T1 at 4 flashes a second (WCAG 2.3.1 allows 3). With
    //   the flag both take the road's travel.
    // - setMapTiles: a CC0 ground map holds one set and repeats twice per
    //   surface tile, so its UV runs twice as fast per metre as the GLSL's
    //   uvPerMetre: the travel is scaled by the same factor, and the motion
    //   footprint in texels stays what it was with four copies in one file.
    const groundTravel = { grass: { uSurfMotion: new FloatUniform() }, gravel: { uSurfMotion: new FloatUniform() } };
    const mapTiles = { grass: 1, gravel: 1 };
    uniforms.uCloudStrength.value = cloudStrength;
    uniforms.uWet.value = clamp01(options.wet ?? 0);
    uniforms.uNightSheen.value = night ? 1 : 0;

    // Phase 3 inputs: the per-circuit look (surfaceLooks.js); its uniforms
    // join the shared set once the lazy chunk is in (attachPhase3).
    const surfaceLook = surfaceLookFor(track.slug ?? circuit?.slug);
    const street = circuit?.streetWalls === true;
    let phase3State = null;
    const attachPhase3 = () => {
        if (phase3Wanted && phase3 && !phase3State) {
            phase3State = phase3.createPhase3State(track, circuit, surfaceLook, options.paintGain);
            Object.assign(uniforms, phase3State.uniforms);
        }
    };
    const legacyProfile = uniforms.tProfile.value;
    let horizonProfile = null;

    /** @type {Array<[string, THREE.Material]>} */
    const byKind = [];
    for (const kind of SURFACE_KINDS) {
        const entry = materials?.[kind];
        for (const material of Array.isArray(entry) ? entry : entry ? [entry] : []) {
            byKind.push([kind, material]);
        }
    }
    // G1 needs the verge's aTangent (mesh.js builds it with the flag only).
    const mown = byKind.some(([kind, material]) => kind === 'grass' && material.userData.surfaceTangent === true);
    /** @type {Record<string, SurfaceFeatures>} */
    const features = {};
    // Phase 3 switches on once its lazy chunk is in (loadSurfacePhase3).
    const featureContext = () => ({ detail, cloud: cloudStrength > 0, night, tunnel: tunnel !== null, tier, phoneMotion, v3: phase3Wanted && phase3 !== null, look: surfaceLook, street, mown });
    let cloudFeatures = null;
    let baked = false;
    let disposed = false;
    let bakes = Promise.resolve();

    /**
     * The textures a tier's programs read: the two-row profile for the W3
     * horizon, and the desktop bakes (wear atlas, micro tile, horizon row),
     * baked once the first time a desktop tier needs them, off the main
     * thread in a browser (trackWear.js bakeInto: neutral stand-ins until
     * they land; `ready` waits for them at load).
     */
    const syncTextures = () => {
        const all = Object.values(features);
        if (all.some((f) => f.occl === 2)) {
            horizonProfile ??= buildTrackProfileTexture(track, new Uint8Array(track.count * 4));
            uniforms.tProfile.value = horizonProfile;
        } else {
            uniforms.tProfile.value = legacyProfile;
        }
        if (!baked && all.some((f) => f.wear || f.micro || f.occl === 2)) {
            baked = true;
            horizonProfile ??= buildTrackProfileTexture(track, new Uint8Array(track.count * 4));
            bakes = phase3.bakeInto(uniforms, horizonProfile, track, circuit, options, () => disposed);
        }
    };

    /**
     * Brings every material's surface patch to the current tier (patch,
     * re-patch or remove). A material whose flags did not change is left
     * alone, so its program is kept.
     *
     * @returns {boolean} Whether any program's GLSL changed
     */
    const syncPatches = () => {
        attachPhase3();
        for (const kind of SURFACE_KINDS) {
            delete features[kind];
        }
        for (const [kind] of byKind) {
            if (!features[kind] && surfacePatched(kind, tier, visualsV2)) {
                features[kind] = surfaceFeatures(kind, featureContext());
            }
        }
        syncTextures();
        // The CPU mirror follows the road the car drives on.
        cloudFeatures = features.asphalt ?? Object.values(features).find((f) => f.cloud) ?? null;
        let changed = false;
        for (const [kind, material] of byKind) {
            const before = surfacePatchKey(material);
            const wanted = features[kind];
            if (wanted && (before === '' || JSON.stringify(material.userData.surface?.features) !== JSON.stringify(wanted))) {
                patchSurfaceMaterial(material, kind, wanted, uniforms, groundTravel[kind] ?? null);
            } else if (wanted) {
                material.userData.surface = { kind, features: wanted };
            } else if (before !== '') {
                removePatch(material, PATCH_NAME);
                delete material.userData.surface;
            }
            changed ||= surfacePatchKey(material) !== before;
        }

        return changed;
    };
    const syncRescueGrid = () => {
        if (rescueGrid && rescueGrid.visible !== (tier === 'R')) {
            rescueGrid.visible = tier === 'R';
            return true;
        }
        return false;
    };
    syncPatches();
    syncRescueGrid();
    const kerbCycle = [materials?.kerb].flat().find((m) => m?.userData?.kerbPaint?.cycle > 0)?.userData.kerbPaint.cycle ?? KERB_CYCLE_DEFAULT;
    // Step 7 W3a KRB: the kerb's fade target follows the tier (the desktop's
    // grey, KERB_DESKTOP_TARGET; P's block average), and tier R, which
    // compiles no fade, takes mesh.js's low-contrast paint (setRescue:
    // KERB_RESCUE_PAINT, texture data). After every syncPatches, which puts
    // the block average back when it re-patches the kerb.
    const kerbPaints = [materials?.kerb].flat().map((m) => m?.userData?.kerbPaint).filter((paint) => paint);
    const kerbMean = kerbPaints.find((paint) => Array.isArray(paint.mean))?.mean ?? null;
    const kerbTarget = [0, 0, 0];
    // KRB-M (KERB_PHONE.band): the tier whose kerb fade and target run here;
    // P with S2 (the fade is compiled) on these circuits runs the desktop's
    // ('B'), as uniform values only. P without it is left as it was.
    const phoneKerbBand = phoneMotion && KERB_PHONE.band.includes(track.slug ?? circuit?.slug);
    let kerbTier = tier;
    const syncKerb = () => {
        kerbTier = tier === 'P' && phoneKerbBand ? 'B' : tier;
        if (kerbMean) {
            kerbFadeTarget(kerbMean, kerbTier, kerbTarget);
            uniforms.uKerbMean.value.setRGB(kerbTarget[0], kerbTarget[1], kerbTarget[2]);
        }
        for (const paint of kerbPaints) {
            paint.setRescue?.(tier === 'R');
        }
    };
    syncKerb();

    // Посоката на вятъра е детерминирана по пистата — една и съща при всяко
    // зареждане (визуален шум, не сим).
    const windAngle = (hashString(track.slug ?? 'track') % 360) * (Math.PI / 180);
    const windDir = new THREE.Vector2(Math.cos(windAngle), Math.sin(windAngle));
    const cloudSpeed = Number.isFinite(look.clouds?.speed) ? look.clouds.speed : 1;
    const drift = new THREE.Vector2();
    const projection = new THREE.Vector2();
    // Phase 3 clouds: atmosphere's shared offset once setCloudSource runs;
    // until then an own drift in the same (x, −z) / tile space.
    let cloudSource = null;
    const setCloudSource = (source) => {
        cloudSource = source?.offset?.isVector2 ? source : null;
        uniforms.uCloudUv.value = cloudSource ? cloudSource.offset : new THREE.Vector2();
        uniforms.uCloudTile.value = cloudSource?.tileMetres > 0 ? cloudSource.tileMetres : 1000;
    };
    setCloudSource(options.cloudShadow ?? null);
    // Phase 3 (FEATURE_GAME_VISUALS_V2 + options.phase3): load the lazy chunk,
    // re-patch, and wait for the bakes. Game joins `ready` before its
    // warm-up, so the phase-3 programs link and the bakes land behind the
    // loading screen. Never rejects.
    const ready = phase3Wanted
        ? loadSurfacePhase3()
            .then(() => {
                if (!disposed && phase3) {
                    syncPatches();
                    // A re-patch of the kerb puts its block average back in
                    // uKerbMean; Game builds the controller before this
                    // chunk loads, so the tier's target is set again here.
                    syncKerb();
                }
                return bakes;
            })
            .then(
                () => undefined,
                () => undefined
            )
        : Promise.resolve();

    /**
     * @param {number} dt
     * @param {THREE.Camera} [camera] Част от общия договор; засега няма камерно-зависим ефект
     * @param {THREE.Vector3} [sunDir] Единичен вектор КЪМ слънцето
     */
    const update = (dt, camera, sunDir) => {
        if (disposed || !(dt > 0)) {
            return;
        }
        uniforms.uTime.value = (uniforms.uTime.value + dt) % 1000;
        drift.addScaledVector(windDir, dt * CLOUD_DRIFT * cloudSpeed);
        if (sunDir && sunDir.y > 0.05) {
            // Сянката на облак на височина H пада на H·tan(зенитен ъгъл) встрани
            // от него — по посока, обратна на слънцето.
            const k = -(CLOUD_HEIGHT / CLOUD_PERIOD) / Math.max(sunDir.y, 0.2);
            projection.set(sunDir.x * k, sunDir.z * k);
        }
        uniforms.uCloudOffset.value.set(drift.x + projection.x, drift.y + projection.y);
        if (!cloudSource) {
            uniforms.uCloudUv.value.set(drift.x * 0.9, -drift.y * 0.9);
        } else if (cloudFeatures?.v3 && Number.isFinite(cloudSource.strength)) {
            // Phase 3: the sheet's strength too (atmosphere eases it with the
            // weather). Written only on a change: a uniform double boxes.
            const strength = clamp01(cloudSource.strength);
            if (strength !== uniforms.uCloudStrength.value) {
                uniforms.uCloudStrength.value = strength;
            }
        }
    };

    /**
     * The road's cloud factor on direct light at world (x, z), exactly as the
     * lights_fragment_begin block computes it (bilinear, repeat, texel centres).
     * Allocation-free (the taps land in a scratch array: a double returned
     * from a call that V8 does not inline is a new HeapNumber); 1 when the
     * road was compiled without clouds.
     *
     * @param {number} x
     * @param {number} z
     * @returns {number}
     */
    const cloudShadowAt = (x, z) => {
        const strength = uniforms.uCloudStrength.value;
        const image = uniforms.tCloud.value?.image;
        if (disposed || !cloudFeatures?.cloud || !(strength > 0) || !image?.data) {
            return 1;
        }
        let c;
        if (cloudFeatures.v3) {
            // One tap under the visible sheet (atmosphere's contract).
            const uv = uniforms.uCloudUv.value;
            const tile = uniforms.uCloudTile.value;
            sampleTexelInto(image, x / tile + uv.x, -z / tile + uv.y, CLOUD_CHANNEL, cloudTaps, 0);
            c = cloudTaps[0];
        } else {
            const offset = uniforms.uCloudOffset.value;
            sampleTexelInto(image, x / CLOUD_PERIOD + offset.x, z / CLOUD_PERIOD + offset.y, CLOUD_CHANNEL, cloudTaps, 0);
            c = cloudTaps[0];
            if (cloudFeatures.cloudDetail) {
                sampleTexelInto(image, x / CLOUD_DETAIL_PERIOD - offset.x * 0.6, z / CLOUD_DETAIL_PERIOD - offset.y * 0.6, CLOUD_CHANNEL, cloudTaps, 1);
                c = c * 0.7 + cloudTaps[1] * 0.3;
            }
        }
        // smoothstep(0.35, 0.75, c), inline.
        const t = Math.min(1, Math.max(0, (c - 0.35) / 0.4));

        return 1 - 0.55 * (t * t * (3 - 2 * t)) * strength;
    };

    return {
        uniforms,
        features,
        update,
        cloudShadowAt,
        setWet: (value) => {
            uniforms.uWet.value = clamp01(value);
        },
        setCloudStrength: (value) => {
            uniforms.uCloudStrength.value = clamp01(value);
        },
        setNightSheen: (value) => {
            uniforms.uNightSheen.value = clamp01(value);
        },
        setStartS: (metres) => {
            uniforms.uStartS.value = Number.isFinite(metres) ? metres : 0;
            uniforms.uStartCells.value = startCellsFor(track, uniforms.uStartS.value);
            writeGridUniforms(uniforms, gridLayoutFor(track, uniforms.uStartS.value));
        },
        setTunnelLighting: (settings = {}) => {
            const packed = uniforms.uTunnel.value;
            uniforms.uTunnelOn.value = settings.on === true && tunnel !== null ? 1 : 0;
            if (Number.isFinite(settings.rampM) && settings.rampM > 0) {
                packed.z = settings.rampM;
            }
            if (Number.isFinite(settings.kInside)) {
                packed.w = clamp01(settings.kInside);
            }
            const luminance = settings.luminance ?? settings.irradiance;
            if (luminance && luminance.length >= 3) {
                uniforms.uTunnelLuminance.value.set(luminance[0], luminance[1], luminance[2]);
            }
            if (typeof settings.direct === 'boolean') {
                uniforms.uTunnelDirect.value = settings.direct ? 1 : 0;
            }
        },
        setMotion: (alongSpeed, fps, shutter, road = true) => {
            const speed = Number.isFinite(alongSpeed) ? Math.abs(alongSpeed) : 0;
            const travel = Math.min(MOTION.capM, speed * (Number.isFinite(shutter) && shutter > 0 ? shutter : 0));
            if (road) {
                uniforms.uSurfMotion.value = travel;
            }
            // The ground's own travel (groundTravel, FloatUniform: stored in
            // place, no allocation): the road's when the road takes it, else
            // only the desktop gravel's (GRAVEL_MOTION); times the map's tiles.
            // Taken from `travel`, the number the road was just given: reading
            // it back from the road's shared `{ value }` field boxed both
            // ground copies on TurboFan (+32 B a frame, step 7 W3a M1).
            const gravel = road ? travel : tier === 'B' || tier === 'H' || tier === 'U' ? travel : 0;
            groundTravel.gravel.uSurfMotion.value = mapTiles.gravel === 1 ? gravel : gravel * mapTiles.gravel;
            const grass = road ? travel : 0;
            groundTravel.grass.uSurfMotion.value = mapTiles.grass === 1 ? grass : grass * mapTiles.grass;
            // The kerb's fade, with or without the road's travel: B/H/U
            // compile it whatever the flag (P only with S2, R never). P: the
            // Nyquist fade (the wagon wheel). B/H/U since step 7 W3a: the
            // desktop fade (KERB_DESKTOP, RB-FLASH: the in-step flip of a
            // sharp kerb, Les Combes on desktop High chase with the flag
            // off), and P on KERB_PHONE.band's circuits (kerbTier, KRB-M).
            // Its strength comes from the speed, the frame rate and
            // the kerb's cycle alone, never from where the car is (LD-A7);
            // the desktop's band takes the frame rate up to 60 Hz only, so
            // it never starts later, in colour cycles a second, than at
            // 60 Hz (FIX-KRB-HZ).
            // Flicker-safe: every kerb flash rate from 3 Hz up (KERB_FLICKER).
            let fade = 0;
            if (tier !== 'R' && (tier !== 'P' || phoneMotion)) {
                const bandFps = Math.min(fps, 60);
                fade = kerbTier === 'P' ? kerbNyquistFade(speed, fps, kerbCycle) : kerbDesktopFade(speed, bandFps, kerbCycle);
                fade = flickerSafe ? Math.max(fade, kerbFlickerFade(speed, kerbCycle)) : fade;
            }
            uniforms.uKerbFade.value = fade;
        },
        setFlickerSafe: (on) => {
            // The next setMotion writes the fade for the new setting.
            flickerSafe = on === true;
        },
        setMapTiles: (kind, tiles) => {
            if (kind === 'grass' || kind === 'gravel') {
                mapTiles[kind] = Number.isFinite(tiles) && tiles > 0 ? tiles : 1;
            }
        },
        /** Resolves once phase 3 is patched and baked (at once without the flag); Game joins it to its ready. */
        ready,
        setCloudSource,
        /** W3 occluder light, every frame: U-ATMOS's lightingSnapshot or the scene lights (no-op without phase 3). */
        setLighting: (snapshot) => {
            if (snapshot && !disposed) {
                phase3State?.setLighting(snapshot);
            }
        },
        getTier: () => tier,
        setTier: (next) => {
            if (disposed || !['R', 'P', 'B', 'H', 'U'].includes(next) || next === tier) {
                return false;
            }
            tier = next;
            // Same patch name: applyPatch replaces it; the key changes only with the GLSL.
            const programs = syncPatches();
            // The kerb's fade target and R's paint (uniform value and texture data, no program).
            syncKerb();
            // Entering R shows the unlit grid mesh: its program needs the warm-up too.
            const grid = syncRescueGrid();
            if (tier === 'R' || !(tier === 'P' || flickerSafe)) {
                uniforms.uKerbFade.value = 0;
            }
            if (tier === 'R') {
                uniforms.uSurfMotion.value = 0;
                groundTravel.gravel.uSurfMotion.value = 0;
                groundTravel.grass.uSurfMotion.value = 0;
            }

            return programs || (grid && tier === 'R');
        },
        dispose: () => {
            if (disposed) {
                return;
            }
            disposed = true;
            for (const [, material] of byKind) {
                removePatch(material, PATCH_NAME);
                delete material.userData.surface;
            }
            legacyProfile.dispose();
            horizonProfile?.dispose();
            if (phase3State) {
                // The stand-ins too while the worker still bakes: its result
                // lands on a disposed controller and is dropped.
                uniforms.tWear.value?.dispose();
                uniforms.tMicro.value?.dispose();
                uniforms.tWear.value = null;
                uniforms.tMicro.value = null;
            }
        },
    };
}

// ── GLSL ────────────────────────────────────────────────────────────────

/**
 * Box-filtered coverage helpers. fwidth over-estimates the footprint by up to
 * √2, which only softens edges slightly. Every caller passes widths computed in
 * uniform control flow (derivatives inside a divergent branch are undefined).
 */
const FILTER_GLSL = [
    // Exact box-filter coverage of [a, b] by a footprint w centred on x: a 2 cm
    // line under a 20 cm footprint gives 0.1 — thin paint fades, never shimmers.
    'float surfBand(float x, float a, float b, float w) {',
    '    w = max(w, 1e-4);',
    '    return clamp((min(x + 0.5 * w, b) - max(x - 0.5 * w, a)) / w, 0.0, 1.0);',
    '}',
    // Box-filtered step at e (width w).
    'float surfStep(float e, float x, float w) {',
    '    return clamp((x - e) / max(w, 1e-4) + 0.5, 0.0, 1.0);',
    '}',
    // Quilez's box-filtered checker: 1 where floor(p.x) + floor(p.y) is odd.
    'float surfChecker(vec2 p, vec2 w) {',
    '    w = max(w, vec2(1e-4));',
    '    vec2 i = 2.0 * (abs(fract((p - 0.5 * w) * 0.5) - 0.5) - abs(fract((p + 0.5 * w) * 0.5) - 0.5)) / w;',
    '    return 0.5 - 0.5 * i.x * i.y;',
    '}',
].join('\n');

/**
 * One painted grid box: a front bar across and two side bars back, relative
 * to the slot's sim reference point (q = lateral, along).
 */
const GRID_GLSL = [
    'float surfGridBox(vec2 q, vec2 w) {',
    `    const float F = ${glslFloat(GRID_BOX.front)};`,
    `    const float D = ${glslFloat(GRID_BOX.depth)};`,
    `    const float H = ${glslFloat(GRID_BOX.halfWidth)};`,
    `    const float T = ${glslFloat(GRID_BOX.line)};`,
    '    float front = surfBand(q.y, F - T, F, w.y) * surfBand(q.x, -H, H, w.x);',
    '    float sides = surfBand(q.y, F - D, F, w.y) * (surfBand(q.x, -H, -H + T, w.x) + surfBand(q.x, H - T, H, w.x));',
    '    return max(front, sides);',
    '}',
].join('\n');

/**
 * S2 motion: the road's along-track travel during the exposure (uSurfMotion,
 * metres), added to the texture footprint along v — the screen axis whose
 * derivative is more along the track takes it. Anisotropic filtering then
 * integrates the blur at zero extra fetches. `scale` is UV units per metre.
 */
const MOTION_GLSL = [
    'uniform float uSurfMotion;',
    'void surfMotionGrad(inout vec2 dx, inout vec2 dy, float scale) {',
    `    float m = uSurfMotion * scale * ${glslFloat(MOTION.footprint)};`,
    '    if (abs(dy.y) >= abs(dx.y)) {',
    '        dy.y += dy.y < 0.0 ? -m : m;',
    '    } else {',
    '        dx.y += dx.y < 0.0 ? -m : m;',
    '    }',
    '}',
].join('\n');

/**
 * S3: a tap's Toksvig variance, (1 − |n|)/|n| less the 8-bit bias, and the
 * GGX combination α'² = α² + v. Separate functions so the selftest can run
 * their bodies in Node.
 */
const SPEC_AA_GLSL = [
    'float surfTapVar(vec3 n) {',
    '    float l = length(n);',
    `    return max(0.0, (1.0 - l) / max(l, 1e-3) - ${glslFloat(SPEC_AA.bias)});`,
    '}',
    'float surfSpecAA(float r, float v) {',
    '    float a2 = r * r;',
    '    a2 *= a2;',
    '    return sqrt(sqrt(min(a2 + max(v, 0.0), 1.0)));',
    '}',
].join('\n');

/**
 * Сглобява кръпката за вид + флагове. Целият GLSL се генерира от флаговете,
 * така че ключът на програмата (materialPatch хешира текста) различава
 * наборите; еднакви набори споделят програма.
 *
 * @param {string} kind
 * @param {SurfaceFeatures} f
 * @param {{pbr?: boolean, uvPerMetre?: number}} [target]  pbr=false: материал без
 *   roughness (Lambert) — без подмяна на `roughnessmap_fragment`; uvPerMetre: map
 *   UV units per metre along the track (S2)
 * @returns {import('./materialPatch.js').MaterialPatch & {uniformNames: string[]}}
 */
function buildPatch(kind, f, target = {}) {
    const pbr = target.pbr !== false;
    if (f.v3 && !phase3) {
        throw new Error('surfaceShader: phase-3 features need loadSurfacePhase3() first');
    }
    // Phase 3 on B/H/U reads rubber, marbles and water from the wear atlas:
    // the profile row is then fetched only for the W3 horizon (v 0.75).
    const profile = f.attributes && (f.rubber || f.marbles || f.wet === 'full') && !f.wear;
    const horizon = f.occl === 2;
    const flatten = f.lines || f.puddles;
    const filters = f.lines || f.patches || f.marbles || f.roPaint || f.turf || f.edge2 > 0 || f.mown || f.furniture || f.cracks;
    const tunnel = f.tunnel && f.attributes;
    const motion = f.motion === true && !f.worldUv;
    const specAA = f.specAA === true && pbr;
    const uvpm = glslFloat(Number.isFinite(target.uvPerMetre) && target.uvPerMetre > 0 ? target.uvPerMetre : 0.5);
    const uniformNames = ['tNoise'];
    const mapUv = f.worldUv ? 'sUv' : 'vMapUv';
    const roughUv = f.worldUv ? 'sUv' : 'vRoughnessMapUv';
    const normalUv = f.worldUv ? 'sUv' : 'vNormalMapUv';
    const sample = (sampler, uv) => {
        if (f.antiTile) {
            return `surfNoTile(${sampler}, ${uv}, sOffA, sOffB, sBlend)`;
        }
        return motion ? `surfTex(${sampler}, ${uv})` : `texture2D(${sampler}, ${uv})`;
    };
    const motionLine = (scale) => (motion ? [`    surfMotionGrad(dx, dy, ${scale});`] : []);
    // Near-track phase 3 (the lazy trackWear.js chunk) or nothing.
    const p3 = f.v3 ? phase3.phase3Patch(kind, f, { uvpm, motion, motionLine, sample, roughUv, horizon, specAA, lineSpan: LINE_SPAN }) : NO_PHASE3;

    // ── Вертекс ──
    const vertexHead = [];
    const vertexMain = [];
    if (f.attributes) {
        vertexHead.push('attribute float aLateral;', 'attribute float aAlong;', 'attribute float aHalfWidth;', 'varying vec3 vSurf;');
        vertexMain.push('vSurf = vec3(aLateral, aAlong, aHalfWidth);');
    }
    vertexHead.push(...p3.vertexHead);
    vertexMain.push(...p3.vertexMain);
    vertexHead.push('varying vec3 vSurfWorld;');
    vertexMain.push(
        '{',
        '    vec4 sWp = vec4(transformed, 1.0);',
        '    #ifdef USE_INSTANCING',
        '    sWp = instanceMatrix * sWp;',
        '    #endif',
        '    vSurfWorld = (modelMatrix * sWp).xyz;',
        '}'
    );

    // ── Фрагмент: декларации ──
    const fragmentHead = [`// surfaceShader: ${kind}`];
    if (f.attributes) {
        fragmentHead.push('varying vec3 vSurf;');
    }
    fragmentHead.push('varying vec3 vSurfWorld;', 'uniform sampler2D tNoise;');
    if (profile || horizon) {
        fragmentHead.push('uniform sampler2D tProfile;', 'uniform float uProfileScale;', 'uniform float uProfileOffset;');
        uniformNames.push('tProfile', 'uProfileScale', 'uProfileOffset');
    }
    if (f.lines) {
        fragmentHead.push('uniform float uStartS;', 'uniform float uStartCells;', 'uniform float uTrackLength;');
        uniformNames.push('uStartS', 'uStartCells', 'uTrackLength');
    }
    if (f.grid) {
        fragmentHead.push(`uniform vec4 uGridSlots[${GRID_SLOTS / 2}];`, 'uniform vec4 uGridFit;', 'uniform vec2 uGridRange;');
        uniformNames.push('uGridSlots', 'uGridFit', 'uGridRange');
    }
    if (f.wet) {
        fragmentHead.push('uniform float uWet;');
        uniformNames.push('uWet');
    }
    if (f.nightSheen) {
        fragmentHead.push('uniform float uNightSheen;');
        uniformNames.push('uNightSheen');
    }
    if (p3.cloudHead) {
        fragmentHead.push(...p3.cloudHead);
    } else if (f.cloud) {
        fragmentHead.push('uniform sampler2D tCloud;', 'uniform vec2 uCloudOffset;', 'uniform float uCloudStrength;');
        uniformNames.push('tCloud', 'uCloudOffset', 'uCloudStrength');
    }
    if (tunnel) {
        fragmentHead.push('uniform vec4 uTunnel;', 'uniform float uTunnelOn;', 'uniform vec3 uTunnelLuminance;', 'uniform float uTunnelDirect;', TUNNEL_OPENNESS_GLSL);
        uniformNames.push('uTunnel', 'uTunnelOn', 'uTunnelLuminance', 'uTunnelDirect');
    }
    if (f.nyquist) {
        fragmentHead.push('uniform float uKerbFade;', 'uniform vec3 uKerbMean;');
        uniformNames.push('uKerbFade', 'uKerbMean');
    }
    if (motion) {
        fragmentHead.push(MOTION_GLSL);
        uniformNames.push('uSurfMotion');
    }
    if (filters) {
        fragmentHead.push(FILTER_GLSL);
    }
    if (f.grid) {
        fragmentHead.push(GRID_GLSL);
    }
    if (specAA) {
        fragmentHead.push(SPEC_AA_GLSL);
    }
    if (f.antiTile) {
        fragmentHead.push(
            // Quilez „texture repetition" #1: две виртуални копия с хеширани
            // отмествания, смесени по нискочестотен индекс. textureGrad с
            // производните на НЕотместеното uv — отместването е константа по
            // парче и не бива да влиза в избора на mip ниво.
            'vec4 surfNoTile(sampler2D tex, vec2 uv, vec2 offA, vec2 offB, float blend) {',
            '    vec2 dx = dFdx(uv);',
            '    vec2 dy = dFdy(uv);',
            ...motionLine(uvpm),
            '    return mix(texture2DGradEXT(tex, uv + offA, dx, dy), texture2DGradEXT(tex, uv + offB, dx, dy), blend);',
            '}'
        );
        if (specAA) {
            fragmentHead.push(
                // The normal-map taps: mixed normal in xyz, the per-tap
                // variance in w — mixing two uncorrelated taps shortens |n|
                // by itself, which must not read as roughness.
                'vec4 surfNoTileN(sampler2D tex, vec2 uv, vec2 offA, vec2 offB, float blend) {',
                '    vec2 dx = dFdx(uv);',
                '    vec2 dy = dFdy(uv);',
                ...motionLine(uvpm),
                '    vec3 a = texture2DGradEXT(tex, uv + offA, dx, dy).xyz * 2.0 - 1.0;',
                '    vec3 b = texture2DGradEXT(tex, uv + offB, dx, dy).xyz * 2.0 - 1.0;',
                '    return vec4(mix(a, b, blend), mix(surfTapVar(a), surfTapVar(b), blend));',
                '}'
            );
        }
    } else if (motion) {
        fragmentHead.push(
            'vec4 surfTex(sampler2D tex, vec2 uv) {',
            '    vec2 dx = dFdx(uv);',
            '    vec2 dy = dFdy(uv);',
            ...motionLine(uvpm),
            '    return texture2DGradEXT(tex, uv, dx, dy);',
            '}'
        );
    }

    fragmentHead.push(...p3.fragmentHead);
    uniformNames.push(...p3.uniformNames);

    // ── map_fragment: общите локали живеят до края на main() ──
    const map = ['vec4 sNoiseL = texture2D(tNoise, vSurfWorld.xz * (1.0 / 90.0));'];
    if (f.fineNoise) {
        map.push('vec4 sNoiseH = texture2D(tNoise, vSurfWorld.xz * (1.0 / 6.0));');
    }
    if (f.antiTile) {
        map.push(
            'vec2 sOffA;',
            'vec2 sOffB;',
            'float sBlend;',
            '{',
            '    float sIdx = sNoiseL.g * 8.0;',
            '    float sIa = floor(sIdx);',
            '    sOffA = sin(vec2(3.0, 7.0) * sIa);',
            '    sOffB = sin(vec2(3.0, 7.0) * (sIa + 1.0));',
            '    sBlend = smoothstep(0.2, 0.8, fract(sIdx));',
            '}'
        );
    }
    if (f.worldUv) {
        map.push(`vec2 sUv = vSurfWorld.xz * (1.0 / ${glslFloat(SURFACE_TILES.terrain)});`);
    }
    if (f.distanceFade) {
        map.push('float sFade = smoothstep(150.0, 300.0, length(vViewPosition));');
    }
    // Блоковете под USE_MAP/USE_ROUGHNESSMAP се емитират винаги (кербът днес
    // няма карта, но ако получи — да не бъде тихо игнорирана).
    map.push('#ifdef USE_MAP', `    vec4 sampledDiffuseColor = ${sample('map', mapUv)};`);
    map.push('    #ifdef DECODE_VIDEO_TEXTURE', '    sampledDiffuseColor = sRGBTransferEOTF( sampledDiffuseColor );', '    #endif');
    if (f.distanceFade) {
        // Далече тайлът избледнява към средния цвят на картата (най-грубото
        // mip ниво) — mip moiré и повторението изчезват преди мъглата.
        map.push(`    sampledDiffuseColor.rgb = mix(sampledDiffuseColor.rgb, texture2DLodEXT(map, ${mapUv}, 10.0).rgb, sFade);`);
    }
    map.push('    diffuseColor *= sampledDiffuseColor;');
    if (f.nyquist) {
        // Near the Nyquist speed the red/white cycle wagon-wheels: fade the
        // paint (u past the concrete lip) to its block average. ALU only.
        map.push('    diffuseColor.rgb = mix(diffuseColor.rgb, uKerbMean * diffuse, uKerbFade * smoothstep(0.06, 0.1, vMapUv.x));');
    }
    map.push('#endif');
    if (f.macro) {
        map.push('diffuseColor.rgb *= 0.85 + 0.3 * sNoiseL.r;');
    }
    if (f.attributes) {
        // Стара геометрия без атрибути → aHalfWidth = 0 → ефектите по линията
        // се изключват, вместо да рисуват боклук.
        map.push('float sHas = step(0.05, vSurf.z);');
    }
    if (filters) {
        // Footprints in metres (lateral, along), taken in uniform control flow;
        // the along one also carries the road's travel during the exposure.
        map.push(`vec2 sLw = vec2(fwidth(vSurf.x), fwidth(vSurf.y)${motion ? ' + uSurfMotion' : ''});`);
    }
    if (profile) {
        map.push('vec4 sProf = texture2D(tProfile, vec2(vSurf.y * uProfileScale + uProfileOffset, 0.5));');
    }
    map.push(...p3.mapPre);
    if (p3.rubber) {
        map.push(...p3.rubber);
    } else if (f.rubber) {
        map.push(`float sD = vSurf.x - (sProf.r - 0.5) * ${glslFloat(LINE_SPAN)};`);
        if (f.streak) {
            // Ивици: бавен шум по дължина (период 45 m), бърз напречно (2.5 m).
            map.push('vec4 sStreak = texture2D(tNoise, vec2(vSurf.x * 0.4, vSurf.y * 0.022));', 'float sStreakK = sStreak.r;', 'float sWearK = sStreak.g;');
        } else {
            map.push('float sStreakK = sNoiseL.b;', 'float sWearK = 0.5;');
        }
        map.push(
            // Гаусов профил σ ≈ 0.9 m около линията.
            'float sRub = exp(-sD * sD * 0.625) * (0.85 + 0.3 * sStreakK) * sHas;',
            'diffuseColor.rgb *= 1.0 - 0.32 * sRub;',
            // Спирачни зони: по-тъмни ивици точно по гумата.
            'float sBrake = sProf.b * sRub;',
            'diffuseColor.rgb *= 1.0 - 0.2 * sBrake * (0.6 + 0.4 * sWearK);'
        );
    }
    if (p3.marbles) {
        map.push(...p3.marbles);
    } else if (f.marbles) {
        map.push(
            // Marbles are loose rubber: DARKER than the road (the old ×1.1 lit
            // them). Density off the line in corners, clumped by the fine noise
            // through a filtered threshold (the old step() shimmered at range).
            'float sAd = abs(sD);',
            'float sMarb = smoothstep(1.8, 2.6, sAd) * (1.0 - smoothstep(3.2, 4.0, sAd)) * sProf.g * sHas;',
            'sMarb *= 0.45 + 0.55 * surfStep(0.62, sNoiseH.r, fwidth(sNoiseH.r));',
            'diffuseColor.rgb *= 1.0 - 0.25 * sMarb;'
        );
    }
    if (f.patches) {
        map.push(
            // Ремонтни кръпки: хеш-клетки 4 × 9 m в координатите на лентата,
            // ~7 % от клетките. Crisp saw-cut edges, box-filtered in cell units
            // (fwidth of the continuous coordinate, not of fract()).
            'vec2 sPc = vec2(vSurf.x * 0.25, vSurf.y * (1.0 / 9.0));',
            'vec2 sPw = sLw * vec2(0.25, 1.0 / 9.0);',
            'vec2 sPf = fract(sPc);',
            'float sPatch = step(0.93, rand(floor(sPc) * 0.013 + 0.29))',
            '    * surfBand(sPf.x, 0.04, 0.96, sPw.x) * surfBand(sPf.y, 0.02, 0.98, sPw.y)',
            '    * surfStep(0.4, vSurf.z - abs(vSurf.x), sLw.x) * sHas;',
            'diffuseColor.rgb *= 1.0 - 0.18 * sPatch;'
        );
    }
    if (f.lines) {
        map.push(
            // Крайна линия: 12 cm с 2 cm асфалт отвън; box-filtered coverage.
            'float sE = vSurf.z - abs(vSurf.x);',
            `float sLine = surfBand(sE, ${glslFloat(EDGE_LINE.from)}, ${glslFloat(EDGE_LINE.to)}, sLw.x) * sHas;`
        );
        if (f.fineNoise) {
            map.push('sLine *= 0.92 + 0.08 * sNoiseH.g;');
        }
        map.push(
            // Стартова лента ±0.6 m около uStartS: two rows of ~0.6 m squares,
            // edge to edge (uStartCells across, as the old start-line mesh).
            'float sStartD = mod(vSurf.y - uStartS + 0.5 * uTrackLength, uTrackLength) - 0.5 * uTrackLength;',
            'vec2 sChk = vec2((vSurf.x / max(vSurf.z, 0.05) + 1.0) * 0.5 * uStartCells, (sStartD + 0.6) * (1.0 / 0.6));',
            'vec2 sChkW = vec2(fwidth(sChk.x), sLw.y * (1.0 / 0.6));',
            'float sStart = surfBand(sStartD, -0.6, 0.6, sLw.y) * surfChecker(sChk, sChkW) * sHas;',
            'float sGrid = 0.0;'
        );
        if (f.grid) {
            map.push(
                // Grid boxes where race.js gridSlot() stands the cars: nearest
                // slot index from the linear fit, tested ±1 (the fit residual is
                // < 2.5 m, slots are 7 m apart). Only in the span before the line.
                'if (sStartD > uGridRange.x && sStartD < uGridRange.y) {',
                '    float sGi = floor((sStartD - uGridFit.x) / uGridFit.y + 0.5);',
                '    for (int k = -1; k <= 1; k++) {',
                '        int j = int(clamp(sGi + float(k), 0.0, uGridFit.z));',
                '        vec4 sPair = uGridSlots[j >> 1];',
                '        vec2 sSlot = (j & 1) == 0 ? sPair.xy : sPair.zw;',
                '        sGrid = max(sGrid, surfGridBox(vec2(vSurf.x - sSlot.y, sStartD - sSlot.x), sLw));',
                '    }',
                '    sGrid *= sHas;',
                '}'
            );
        }
        map.push('float sPaint = max(max(sLine, sStart), sGrid);', ...p3.paintWorn);
        map.push(
            `float sPaintAlbedo = ${glslFloat(PAINT.albedo)} + ${glslFloat(2 * PAINT.albedoNoise)} * (${f.fineNoise ? 'sNoiseH.g' : 'sNoiseL.g'} - 0.5);`,
            'diffuseColor.rgb = mix(diffuseColor.rgb, vec3(sPaintAlbedo), sPaint);'
        );
        if (f.rubber) {
            // Rubber lies ON the paint: apexes and track-outs black the line.
            map.push('diffuseColor.rgb *= 1.0 - 0.6 * sPaint * min(sRub, 1.0) * (0.4 + 0.6 * sStreakK);');
        }
    }
    map.push(...p3.afterLines);
    if (f.shoulder) {
        map.push(
            `float sShoulder = (1.0 - smoothstep(${p3.shoulder ?? '0.2, 1.4'}, abs(vSurf.x) - vSurf.z)) * sHas;`,
            `diffuseColor.rgb = mix(diffuseColor.rgb, diffuseColor.rgb * vec3(${f.paved ? '0.533' : '0.62, 0.52, 0.40'}), sShoulder * (0.5 + 0.5 * sNoiseL.b));`
        );
    }
    map.push(...p3.ground);
    if (p3.wet) {
        map.push(...p3.wet);
    } else if (f.wet === 'full') {
        if (f.puddles) {
            map.push('float sPuddle = smoothstep(0.62, 0.72, sNoiseL.a * 0.6 + sNoiseH.b * 0.4) * sProf.a * uWet * sHas;');
        } else {
            map.push('float sPuddle = 0.0;');
        }
        map.push('float sWetK = uWet * mix(0.55, 1.0, sPuddle);', 'diffuseColor.rgb *= mix(1.0, 0.42, sWetK);');
    } else if (f.wet === 'sheen') {
        map.push('float sWetK = uWet * 0.8;', 'diffuseColor.rgb *= mix(1.0, 0.6, uWet);');
    } else if (f.wet === 'mild') {
        map.push('diffuseColor.rgb *= mix(1.0, 0.72, uWet);');
    }

    // ── roughnessmap_fragment ──
    const rough = ['float roughnessFactor = roughness;'];
    if (p3.roughMap) {
        rough.push(...p3.roughMap);
    } else {
        rough.push('#ifdef USE_ROUGHNESSMAP', `    vec4 texelRoughness = ${sample('roughnessMap', roughUv)};`, '    roughnessFactor *= texelRoughness.g;', '#endif');
    }
    if (p3.roughRubber) {
        rough.push(...p3.roughRubber);
    } else if (f.rubber) {
        // Гумата полира леко агрегата, без сухият асфалт да изглежда мокър.
        rough.push('roughnessFactor *= 1.0 - 0.10 * sRub;', 'roughnessFactor *= 1.0 - 0.12 * sBrake;');
    }
    if (f.patches) {
        rough.push('roughnessFactor -= 0.06 * sPatch;');
    }
    if (f.marbles) {
        rough.push('roughnessFactor += 0.05 * sMarb;');
    }
    if (kind === 'asphalt') {
        // Прагът е само за сухия агрегат. Боята, нощното осветление и локвите
        // запазват собствения си блясък в следващите слоеве.
        rough.push(`roughnessFactor = max(roughnessFactor, ${glslFloat(DRY_ROUGHNESS_FLOOR)});`);
    }
    rough.push(...p3.roughLate);
    if (f.lines) {
        rough.push(`roughnessFactor = mix(roughnessFactor, ${glslFloat(PAINT.roughness)}, sPaint);`);
    }
    if (f.shoulder) {
        rough.push('roughnessFactor = mix(roughnessFactor, 1.0, sShoulder);');
    }
    if (f.nightSheen) {
        rough.push('roughnessFactor *= mix(1.0, 0.65, uNightSheen);');
    }
    if (p3.roughWet) {
        // W2 layered wet (phase 3).
        rough.push(p3.roughWet);
    } else if (f.wet === 'full') {
        const wetTarget = f.lines ? `mix(0.06, ${glslFloat(PAINT.wetRoughness)}, sPaint)` : '0.06';
        rough.push(`roughnessFactor = mix(roughnessFactor, ${wetTarget}, sWetK);`);
    } else if (f.wet === 'sheen') {
        rough.push('roughnessFactor = mix(roughnessFactor, 0.12, sWetK);');
    } else if (f.wet === 'mild') {
        rough.push('roughnessFactor *= mix(1.0, 0.8, uWet);');
    }
    rough.push('roughnessFactor = clamp(roughnessFactor, 0.03, 1.0);');

    // ── normal_fragment_maps (само където има какво да се промени) ──
    const replace = [['map_fragment', map.join('\n')]];
    if (pbr) {
        replace.push(['roughnessmap_fragment', rough.join('\n')]);
    }
    if (f.antiTile || f.detailNormal || flatten || specAA) {
        const normal = [];
        if (specAA) {
            normal.push('float sVar = 0.0;');
        }
        normal.push(
            '#ifdef USE_NORMALMAP_OBJECTSPACE',
            '    normal = texture2D( normalMap, vNormalMapUv ).xyz * 2.0 - 1.0;',
            '    #ifdef FLIP_SIDED',
            '        normal = - normal;',
            '    #endif',
            '    #ifdef DOUBLE_SIDED',
            '        normal = normal * faceDirection;',
            '    #endif',
            '    normal = normalize( normalMatrix * normal );',
            '#elif defined( USE_NORMALMAP_TANGENTSPACE )'
        );
        if (specAA && f.antiTile) {
            normal.push(
                `    vec4 sNv = surfNoTileN(normalMap, ${normalUv}, sOffA, sOffB, sBlend);`,
                '    vec3 mapN = sNv.xyz;',
                '    sVar = sNv.w;'
            );
        } else {
            normal.push(`    vec3 mapN = ${sample('normalMap', normalUv)}.xyz * 2.0 - 1.0;`);
        }
        normal.push(...p3.normalMicro);
        if (f.detailNormal) {
            // Зърното на асфалта отблизо: второ семплиране ×8.3 (UDN
            // смесване по xy), угасва между 25 и 60 m.
            normal.push('    {', '        float sDetailK = 0.45 * (1.0 - smoothstep(25.0, 60.0, length(vViewPosition)));');
            if (motion) {
                normal.push(
                    `        vec2 sDuv = ${normalUv} * 8.3;`,
                    '        vec2 dx = dFdx(sDuv);',
                    '        vec2 dy = dFdy(sDuv);',
                    `        surfMotionGrad(dx, dy, ${glslFloat(8.3)} * ${uvpm});`,
                    '        vec3 sN2 = texture2DGradEXT(normalMap, sDuv, dx, dy).xyz * 2.0 - 1.0;'
                );
            } else {
                normal.push(`        vec3 sN2 = texture2D(normalMap, ${normalUv} * 8.3).xyz * 2.0 - 1.0;`);
            }
            normal.push('        mapN.xy += sN2.xy * sDetailK;');
            if (specAA) {
                normal.push('        sVar += sDetailK * sDetailK * surfTapVar(sN2);');
            }
            normal.push('    }');
        }
        normal.push(
            p3.normalScale ?? '    mapN.xy *= normalScale;',
            '    normal = normalize( tbn * mapN );',
            '#elif defined( USE_BUMPMAP )',
            '    normal = perturbNormalArb( - vViewPosition, normal, dHdxy_fwd(), faceDirection );',
            '#endif'
        );
        const terms = [];
        if (f.lines) {
            terms.push(`sPaint * ${glslFloat(PAINT.flatten)}`);
        }
        if (f.puddles) {
            terms.push('sPuddle * 0.9');
        }
        if (flatten) {
            // Боята и локвите са гладки: релефът на картата се приглажда към
            // геометричната нормала (geometryNormal още не съществува тук).
            normal.push(`normal = normalize(mix(normal, nonPerturbedNormal, clamp(${terms.join(' + ')}, 0.0, 1.0)));`);
        }
        if (specAA) {
            // Flattened paint and puddles keep their mirror: their relief is
            // gone, and so is its variance. Water half-fills the texture.
            const flat = terms.length > 0 ? `clamp(${terms.join(' + ')}, 0.0, 1.0)` : '0.0';
            normal.push(
                '{',
                `    float sFlat = ${flat};`,
                `    float sAA = ${glslFloat(SPEC_AA.k)} * sVar * (1.0 - sFlat) * (1.0 - sFlat)${f.wet === 'full' ? ' * (1.0 - 0.5 * sWetK)' : ''};`
            );
            if (f.specKernel) {
                // Kaplanyan & Hoffman 2016: screen-space variance of the
                // shading normal, capped.
                normal.push(
                    '    vec3 sDnx = dFdx(normal);',
                    '    vec3 sDny = dFdy(normal);',
                    `    sAA += min(0.5 * (dot(sDnx, sDnx) + dot(sDny, sDny)), ${glslFloat(SPEC_AA.kernelMax)});`
                );
            }
            normal.push('    roughnessFactor = surfSpecAA(roughnessFactor, sAA);', '}');
        }
        replace.push(['normal_fragment_maps', normal.join('\n')]);
    } else if (p3.ribs) {
        replace.push(['normal_fragment_maps', p3.ribs.join('\n')]);
    }

    // ── lights_fragment_begin: облачни сенки САМО върху директната светлина ──
    const begin = [];
    if (f.cloud) {
        // Coverage lives in ALPHA (atmosphere.js); red is the sky shade.
        // Phase 3: one tap under the visible sheet (atmosphere's contract).
        begin.push('{', p3.cloudTap ?? '    float sC1 = texture2D(tCloud, vSurfWorld.xz * (1.0 / 900.0) + uCloudOffset).a;');
        if (f.cloudDetail && !p3.cloudTap) {
            begin.push(
                `    float sC2 = texture2D(tCloud, vSurfWorld.xz * (1.0 / ${glslFloat(CLOUD_DETAIL_PERIOD)}) - uCloudOffset * 0.6).a;`,
                '    float sCloud = smoothstep(0.35, 0.75, sC1 * 0.7 + sC2 * 0.3);'
            );
        } else {
            begin.push('    float sCloud = smoothstep(0.35, 0.75, sC1);');
        }
        begin.push(
            '    float sCloudK = 1.0 - 0.55 * sCloud * uCloudStrength;',
            '    reflectedLight.directDiffuse *= sCloudK;',
            '    reflectedLight.directSpecular *= sCloudK;',
            '}'
        );
    }
    if (tunnel) {
        // Openness by the lap position (tunnelLight.js, exact on the curved
        // Monaco gallery). Direct light only where the tunnel casts no shadow.
        begin.push(
            'float sTunK = mix(1.0, padokTunnelOpenness(vSurf.y, uTunnel), uTunnelOn);',
            '{',
            '    float sTunDirect = mix(1.0, sTunK, uTunnelDirect);',
            '    reflectedLight.directDiffuse *= sTunDirect;',
            '    reflectedLight.directSpecular *= sTunDirect;',
            '}'
        );
        replace.push(['lights_fragment_end', ['{', TUNNEL_INDIRECT_GLSL, '}', '#include <lights_fragment_end>'].join('\n')]);
    }
    if (p3.direct) {
        begin.push(...p3.direct);
    }
    if (begin.length > 0) {
        replace.push(['lights_fragment_begin', ['#include <lights_fragment_begin>', ...begin].join('\n')]);
    }
    if (p3.occl) {
        replace.push(['lights_fragment_maps', p3.occl.join('\n')]);
    }

    return {
        name: PATCH_NAME,
        uniformNames,
        vertexHead: vertexHead.join('\n'),
        vertexMain: vertexMain.join('\n'),
        fragmentHead: fragmentHead.join('\n'),
        replace,
    };
}

// ── Помощни ─────────────────────────────────────────────────────────────

/**
 * Only the uniforms the GLSL declares (keeps the patch key and upload clean).
 *
 * @param {Record<string, {value: unknown}>} uniforms
 * @param {string[]} names
 * @returns {Record<string, {value: unknown}>}
 */
function pickUniforms(uniforms, names) {
    const picked = {};
    for (const name of names) {
        picked[name] = uniforms[name];
    }

    return picked;
}

/** cloudShadowAt's two taps (module scratch: the mirror is synchronous). */
const cloudTaps = new Float64Array(2);

/**
 * GPU-equivalent bilinear sample of one channel: repeat wrap, texel centres
 * at (i + 0.5)/size, level 0. Uint8 data is normalised like UNORM8. Writes
 * out[slot] instead of returning, so a non-inlined call boxes nothing.
 *
 * @param {{data: ArrayLike<number>, width: number, height: number}} image
 * @param {number} u
 * @param {number} v
 * @param {number} channel
 * @param {Float64Array} out
 * @param {number} slot
 */
function sampleTexelInto(image, u, v, channel, out, slot) {
    const { data, width, height } = image;
    const scale = data instanceof Uint8Array || data instanceof Uint8ClampedArray ? 1 / 255 : 1;
    const x = u * width - 0.5;
    const y = v * height - 0.5;
    const x0 = Math.floor(x);
    const y0 = Math.floor(y);
    const fx = x - x0;
    const fy = y - y0;
    const i0 = ((x0 % width) + width) % width;
    const i1 = (i0 + 1) % width;
    const j0 = ((y0 % height) + height) % height;
    const j1 = (j0 + 1) % height;
    const a = data[(j0 * width + i0) * 4 + channel];
    const b = data[(j0 * width + i1) * 4 + channel];
    const c = data[(j1 * width + i0) * 4 + channel];
    const d = data[(j1 * width + i1) * 4 + channel];
    out[slot] = ((a + (b - a) * fx) * (1 - fy) + (c + (d - c) * fx) * fy) * scale;
}

/**
 * Сила на облачните сенки по look: boolean → 0.7, число → clamp, липсва →
 * 0.6 денем (нула нощем — прожекторите нямат облаци).
 *
 * @param {object} look
 * @param {boolean} night
 * @returns {number}
 */
function cloudStrengthFor(look, night) {
    const value = look.cloudShadow;
    if (typeof value === 'number') {
        return clamp01(value);
    }
    if (typeof value === 'boolean') {
        return value ? 0.7 : 0;
    }

    return night ? 0 : 0.6;
}

/**
 * Число като GLSL float литерал (винаги с десетична точка).
 *
 * @param {number} value
 * @returns {string}
 */
function glslFloat(value) {
    const text = String(value);

    return text.includes('.') || text.includes('e') ? text : `${text}.0`;
}

/**
 * Metres wrapped into [−period/2, period/2).
 *
 * @param {number} value
 * @param {number} period
 * @returns {number}
 */
function wrapSigned(value, period) {
    return ((((value + period / 2) % period) + period) % period) - period / 2;
}

/**
 * @param {number} value
 * @returns {number}
 */
function clamp01(value) {
    return Number.isFinite(value) ? Math.min(1, Math.max(0, value)) : 0;
}

/**
 * @param {number} value 0..1
 * @returns {number} 0..255
 */
function toByte(value) {
    return Math.round(Math.min(1, Math.max(0, value)) * 255);
}

/**
 * @param {number} edge0
 * @param {number} edge1
 * @param {number} x
 * @returns {number}
 */
function smoothstep(edge0, edge1, x) {
    const t = Math.min(1, Math.max(0, (x - edge0) / (edge1 - edge0)));

    return t * t * (3 - 2 * t);
}

/**
 * FNV-1a хеш на низ (копие — без зависимост към Game.js).
 *
 * @param {string} value
 * @returns {number}
 */
function hashString(value) {
    let hash = 2166136261;

    for (let i = 0; i < value.length; i++) {
        hash ^= value.charCodeAt(i);
        hash = Math.imul(hash, 16777619);
    }

    return hash >>> 0;
}
