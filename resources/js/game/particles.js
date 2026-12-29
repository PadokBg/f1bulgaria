/**
 * Частици: дим от гумите, lock-up дим отпред, титаниеви искри от планката,
 * прах/камъни/туфи по повърхност, спрей в дъжд, конфети и искри при удар.
 *
 * Три pool-а от InstancedMesh билбордове (PlaneGeometry × capacity) с общ
 * шейдър: „дим" (normal blending, осветен, депт-мек), „искри" (additive, HDR,
 * velocity-stretched) и „спрей" (лениво, само при мокро). Един draw call на
 * pool. Всички буфери са заделени веднъж; spawn-ът върти ring указател,
 * мъртвите частици са с размер 0 (дегенериран quad). Нула алокации на кадър.
 *
 * ЗАЩО билбордове вместо gl.POINTS: точката се реже ЦЯЛА щом центърът ѝ излезе
 * от кадъра (онборд камерата вижда как облакът изчезва на ръба), а размерът ѝ
 * е ограничен от драйвера (511 px на iOS/Metal, 64-256 на някои Android) —
 * пораснал облак „подскача". Quad-ът няма нито едно от двете, а размерът му е
 * в метри: проекцията го смалява сама, без емпирична константа, независимо от
 * FOV анимацията, DPR и стъпката на резолюционния governor.
 *
 * Мъглата на atmosphere.js важи (fog chunk-овете са глобални). При наличен
 * depth texture (десктоп, composerTarget.depthTexture) частиците гаснат меко
 * там, където пресичат пътя/дифузьора; без него (телефон) резултатът е твърд,
 * но идентичен като форма.
 *
 * Модулът е чисто презентационен: чете sim state, никога не го пипа.
 *
 * Публично:
 *   new ParticleEffects(scene, { lowPower, quality, circuit, sunDir, sunColor, sunIntensity, visualsV2 })
 *   effects.createEmitter(rig, { ownCar }) → емитер за една кола (играч, съперник, реплей)
 *   emitter.emit(dt, state, surface, sim, input, out)
 *   emitter.wheelSurface(probe, dirt, dirtOffset) → прах от колелата извън ръба (living CL F7)
 *   effects.update(dt, camera)         → остаряване + bounding sphere, веднъж на кадър
 *   effects.setDepth(textureOrGetter)  → меки частици (null = твърди)
 *   effects.setSun / setAmbient / setNight / setWet / setWind / setDensity / setVisualsV2
 *   effects.burst / impactSparks / confetti / emitterFor
 *   createTyreSignals / updateTyreSignals → общите евристики (и за skidmarks.js)
 *
 * Living cockpit (WEAR, car spec CL F4/F7), only while visualsV2 is on
 * (features.game_visuals_v2, lead decision L4; raceWear.js switches it on,
 * so with the flag off every emission path is today's: same rates, places
 * and formulas; only the pools now draw each particle's life, spin and
 * sprite from a xorshift32 instead of Math.random, which allocates in V8):
 *   - wet: droplets at 150/s × min(1.5, v/80) into a 768 × capacityScale
 *     spray pool (desktop), the plume of mist behind every car (a lazy
 *     512 × capacityScale pool on desktop, the spray pool on phones) and the
 *     player's own front-tyre mist in the smoke pool (`ownCar`);
 *   - uNearCull (vec2, in the one shared vertex shader: no new program)
 *     collapses quads nearer than x and fades them up to y, so nothing the
 *     car throws sits in the lens: smoke (0.7, 1.3), spray (3, 7), mist (4, 8);
 *   - the fill guard: uSizeCap (the same shader) caps a spray or mist quad
 *     at 0.35 or 0.3 m per metre of view depth, and a governor scales the
 *     mist rate so its pool's estimated full-screen layers stay near
 *     MIST_FILL.budget × density (a train of wet cars ahead otherwise put
 *     3–5 blended layers on screen);
 *   - wheelSurface: rising-edge puffs, stones or grass clumps, the stream
 *     while running wide and the dirt trail after, from surfaceRule's probe.
 * Spawn points come from rig.descriptors.wheels (lead decision L3), never
 * mesh or node names. The new paths allocate nothing: scalars ride in typed
 * arrays (pool.spawnFrom), no closures.
 *
 * Реплеят: replayDriver.js подава ReplayOut (x, z, heading, vForward, yawRate,
 * slip, height, gradient, bank, offSurface, onKerb, brake, throttle) — един и
 * същ обект върши работа за state, surface, sim и input на emit().
 */

import * as THREE from 'three';
import { getNoiseTexture } from './noiseTex.js';
import { isRescueTier, resolveRenderTier } from './renderTier.js';
import { POSE, SURFACE, wheelAt } from './surfaceRule.js';

// ─── Sprite sheet (4×4 клетки, 512², процедурно) ─────────────────────────────

const SHEET_SIZE = 512;
const CELLS = 4;
const CELL_PX = SHEET_SIZE / CELLS;

/** Индекси на клетките в листа. Пуфовете и прахът са по 4 варианта. */
const CELL = Object.freeze({
    puff: 0, // 0..3 меки FBM пуфове (дим)
    stone: 4, // 4..5 твърди камъни
    clump: 6, // 6..7 туфи трева
    streak: 8, // искра: ярка глава, гаснеща опашка по +u
    droplet: 9, // капка спрей
    confetti: 10, // конфета (твърд правоъгълник)
    disc: 11, // мек диск (пясъчна диря, lock-up мараня)
    dust: 12, // 12..15 по-груби пуфове (прах)
});

/**
 * Билинеен прочит на канал от споделения шум (CPU страна, за генериране на
 * листа и на alphaMap-а на следите). Координатите са в texel-и, wrap по size.
 *
 * @param {Uint8Array} data RGBA texel-и (getNoiseTexture().image.data)
 * @param {number} size Страна на текстурата (степен на двойката)
 * @param {number} x @param {number} y
 * @param {number} channel 0..3
 * @returns {number} 0..1
 */
export function sampleNoiseData(data, size, x, y, channel) {
    const x0 = Math.floor(x);
    const y0 = Math.floor(y);
    const fx = x - x0;
    const fy = y - y0;
    const at = (ix, iy) => data[(((iy & (size - 1)) * size + (ix & (size - 1))) << 2) + channel] / 255;
    const a = at(x0, y0);
    const b = at(x0 + 1, y0);
    const c = at(x0, y0 + 1);
    const d = at(x0 + 1, y0 + 1);
    return (a + (b - a) * fx) * (1 - fy) + (c + (d - c) * fx) * fy;
}

function smoothstep(e0, e1, x) {
    const t = Math.min(1, Math.max(0, (x - e0) / (e1 - e0)));
    return t * t * (3 - 2 * t);
}

/**
 * `count` xorshift32 steps on a one-slot Uint32Array, as numbers in [0, 1)
 * written into `out`. Math.random allocates in V8 (a heap number per call
 * where it is not inlined, and on each refill of its cache), and so would a
 * helper returning a double from a call that is not inlined; this does not.
 *
 * @param {Uint32Array} state
 * @param {Float64Array} out
 * @param {number} count
 */
function fillUnits(state, out, count) {
    let x = state[0] | 0;
    for (let k = 0; k < count; k++) {
        x ^= x << 13;
        x ^= x >>> 17;
        x ^= x << 5;
        out[k] = (x >>> 0) / 4294967296;
    }
    state[0] = x;
}

let rngSeed = 0x2545f491;

/** @returns {Uint32Array} A fresh xorshift32 state (never 0). */
function createRng() {
    rngSeed = (Math.imul(rngSeed, 1664525) + 1013904223) >>> 0;
    const state = new Uint32Array(1);
    state[0] = rngSeed || 1;
    return state;
}

/**
 * The sheet's pixels, drawn once per page (step 7 W5.3): they are
 * deterministic, and drawing them was most of a ParticleEffects' build.
 * Read-only once drawn; every instance uploads them to its own texture.
 *
 * @type {Uint8Array|null}
 */
let sheetPixels = null;

/**
 * Листът: alpha = плътност (за ерозията по възраст), rgb = вътрешно засенчване.
 * Чисто аритметичен (без canvas) — работи и в node за selftest-ове.
 * Its own texture per ParticleEffects (dispose frees only that one).
 *
 * @returns {THREE.DataTexture}
 */
function buildSpriteSheet() {
    sheetPixels ??= drawSpriteSheet();
    const texture = new THREE.DataTexture(sheetPixels, SHEET_SIZE, SHEET_SIZE, THREE.RGBAFormat, THREE.UnsignedByteType);
    texture.colorSpace = THREE.NoColorSpace;
    texture.minFilter = THREE.LinearMipmapLinearFilter;
    texture.magFilter = THREE.LinearFilter;
    texture.generateMipmaps = true;
    texture.wrapS = THREE.ClampToEdgeWrapping;
    texture.wrapT = THREE.ClampToEdgeWrapping;
    texture.needsUpdate = true;
    return texture;
}

/** @returns {Uint8Array} The sheet's RGBA pixels, SHEET_SIZE² */
function drawSpriteSheet() {
    const noise = getNoiseTexture(256);
    const nd = noise.image.data;
    const ns = noise.image.width;
    const data = new Uint8Array(SHEET_SIZE * SHEET_SIZE * 4);

    const fbm = (x, y, channel, octaves) => {
        let sum = 0;
        let amp = 0.5;
        let freq = 1;
        let norm = 0;
        for (let o = 0; o < octaves; o++) {
            sum += sampleNoiseData(nd, ns, x * freq, y * freq, channel) * amp;
            norm += amp;
            amp *= 0.5;
            freq *= 2;
        }
        return sum / norm;
    };

    for (let cell = 0; cell < CELLS * CELLS; cell++) {
        const cx = (cell % CELLS) * CELL_PX;
        const cy = Math.floor(cell / CELLS) * CELL_PX;
        const variant = cell & 3;
        for (let py = 0; py < CELL_PX; py++) {
            for (let px = 0; px < CELL_PX; px++) {
                // u, v ∈ [0,1) в клетката; ux, uy ∈ [-0.5, 0.5).
                const u = (px + 0.5) / CELL_PX;
                const v = (py + 0.5) / CELL_PX;
                const ux = u - 0.5;
                const uy = v - 0.5;
                const r = Math.hypot(ux, uy);
                let alpha = 0;
                let shade = 1;

                if (cell < 4 || cell >= CELL.dust) {
                    // Пуф: радиален спад × FBM. Прахът е по-груб (по-малко октави,
                    // по-силен контраст) — на ТВ прахта е на парцали, димът е коприна.
                    // Шумът е с праг: под него пуфът е на дупки (парцаливи
                    // ръбове, не мек диск — дискът чете като сапунен мехур).
                    const coarse = cell >= CELL.dust;
                    const n = fbm(cx * 0.5 + px * (coarse ? 1.6 : 1.0), cy * 0.5 + py * (coarse ? 1.6 : 1.0), variant, coarse ? 2 : 3);
                    const radial = smoothstep(0.5, coarse ? 0.2 : 0.1, r);
                    alpha = Math.min(1, radial * (coarse ? 1.7 * n - 0.4 : 1.25 * n - 0.12));
                    shade = 0.75 + 0.5 * (n - 0.5) + 0.12 * (0.5 - r);
                } else if (cell === CELL.stone || cell === CELL.stone + 1) {
                    // Камък: неправилен твърд контур, осветен отгоре.
                    const ang = Math.atan2(uy, ux);
                    const wobble = sampleNoiseData(nd, ns, 40 + Math.cos(ang) * 9 + variant * 50, 40 + Math.sin(ang) * 9, 1);
                    const radius = 0.24 + 0.1 * (wobble - 0.5) * 2;
                    alpha = smoothstep(radius + 0.012, radius - 0.012, r);
                    shade = 0.45 + 0.55 * smoothstep(0.4, -0.3, uy) + 0.15 * (wobble - 0.5);
                } else if (cell === CELL.clump || cell === CELL.clump + 1) {
                    // Туфа: 5-6 стръка от долния център, ветрило нагоре.
                    const blades = 5 + (variant & 1);
                    let inside = 0;
                    for (let b = 0; b < blades; b++) {
                        const dir = -0.35 + (0.7 * b) / (blades - 1) + 0.12 * (sampleNoiseData(nd, ns, b * 17 + variant * 7, 3, 2) - 0.5);
                        const bx = ux - dir * (uy + 0.45) * 1.1;
                        const len = 0.55 + 0.3 * sampleNoiseData(nd, ns, b * 13, variant * 5, 3);
                        const along = (uy + 0.45) / len;
                        if (along < 0 || along > 1) continue;
                        const width = 0.035 * (1 - along * 0.8);
                        inside = Math.max(inside, smoothstep(width + 0.008, width - 0.008, Math.abs(bx)));
                    }
                    alpha = inside;
                    shade = 0.7 + 0.5 * (uy + 0.45);
                } else if (cell === CELL.streak) {
                    // Искра: главата е при +u, опашката гасне към -u.
                    const across = Math.max(0, 1 - Math.abs(uy) * 2.2);
                    const head = 1 - smoothstep(0.86, 1.0, u);
                    alpha = Math.pow(u, 1.6) * head * across * across;
                    shade = 0.55 + 0.45 * u;
                } else if (cell === CELL.droplet) {
                    alpha = smoothstep(0.34, 0.08, r) * 0.9;
                    shade = 0.9 + 0.2 * (0.34 - r);
                } else if (cell === CELL.confetti) {
                    alpha = Math.abs(ux) < 0.4 && Math.abs(uy) < 0.22 ? 1 : 0;
                    shade = 0.85 + 0.3 * (uy + 0.22);
                } else if (cell === CELL.disc) {
                    const n = fbm(cx + px * 0.7, cy + py * 0.7, 0, 2);
                    alpha = smoothstep(0.5, 0.05, r) * (0.55 + 0.45 * n);
                    shade = 0.9 + 0.2 * (n - 0.5);
                }

                const i = ((cy + py) * SHEET_SIZE + cx + px) << 2;
                const s = Math.round(Math.min(1, Math.max(0, shade)) * 255);
                data[i] = s;
                data[i + 1] = s;
                data[i + 2] = s;
                data[i + 3] = Math.round(Math.min(1, Math.max(0, alpha)) * 255);
            }
        }
    }
    return data;
}

// ─── Шейдъри ─────────────────────────────────────────────────────────────────

const VERTEX = /* glsl */ `
    attribute vec3 aPos;
    attribute vec3 aVel;
    attribute vec3 aColor;
    // x: размер (м), y: alpha, z: ротация (rad), w: възраст 0..1
    attribute vec4 aParam;
    // x: клетка от листа, y: вид (0 билборд, 1 опънат по скоростта, 2 пърхащ)
    attribute vec2 aSprite;

    // projectionMatrix[5] · bufferHeight / 2 — пиксели на метър при z = 1.
    uniform float uPixelScale;
    uniform float uMinPixels;
    // Near cull (view depth, m): quads nearer than x collapse, alpha fades in
    // up to y. (0, 0) = off. A uniform, not a define: every pool keeps the
    // one program.
    uniform vec2 uNearCull;
    // The fill guard: the largest quad per metre of view depth. 0 = off.
    uniform float uSizeCap;

    varying vec2 vUv;
    varying vec2 vLocal;
    varying vec3 vColor;
    varying float vAlpha;
    varying float vAge;
    varying float vViewZ;
    #include <fog_pars_vertex>

    void main() {
        vec4 mvPosition = modelViewMatrix * vec4(aPos, 1.0);
        float size = aParam.x;
        float alpha = aParam.y;
        float rot = aParam.z;
        float age = aParam.w;
        float kind = aSprite.y;
        vec2 corner = position.xy;

        // Под ~1.5 px билбордът трепти/изчезва при MSAA — държим минимален
        // екранен размер и компенсираме с alpha (същата енергия на пиксел).
        float dist = max(0.05, -mvPosition.z);
        float minSize = uMinPixels * dist / uPixelScale;
        float drawSize = max(size, minSize);
        alpha *= size / max(drawSize, 1e-5);

        // near-cull:begin
        float nearFade = 1.0;
        if (uNearCull.y > 0.0) {
            nearFade = smoothstep(uNearCull.x, uNearCull.y, dist);
            drawSize *= step(uNearCull.x, dist);
        }
        alpha *= nearFade;
        // Big puffs close to the lens shrink instead of covering the frame
        // (the fill guard). Nothing compensates their alpha: the fill is
        // what this saves. Far quads never reach the cap.
        if (uSizeCap > 0.0) {
            drawSize = min(drawSize, uSizeCap * dist);
        }
        // near-cull:end

        vec2 offset;
        if (kind > 0.5 && kind < 1.5) {
            // Опънат по скоростта в екранната равнина: искри и капки са
            // комети, не топчета. Дължина от view-space скоростта.
            vec3 vView = mat3(viewMatrix) * aVel;
            float planar = length(vView.xy);
            vec2 dir = planar > 1e-4 ? vView.xy / planar : vec2(1.0, 0.0);
            float len = clamp(length(vView) * 0.02, drawSize, 0.6);
            vec2 perp = vec2(-dir.y, dir.x);
            offset = dir * (corner.x * len) + perp * (corner.y * drawSize);
        } else {
            // Конфетите пърхат: видимата ширина осцилира с възрастта.
            float flutter = kind > 1.5 ? mix(0.25, 1.0, abs(cos(age * 11.0 + rot))) : 1.0;
            float c = cos(rot);
            float s = sin(rot);
            vec2 local = vec2(corner.x * flutter, corner.y) * drawSize;
            offset = vec2(c * local.x - s * local.y, s * local.x + c * local.y);
        }
        mvPosition.xyz += vec3(offset, 0.0);

        float cell = aSprite.x;
        vec2 cellUv = vec2(mod(cell, 4.0), floor(cell / 4.0));
        vUv = (corner + 0.5 + cellUv) * 0.25;
        vLocal = corner;
        vColor = aColor;
        vAlpha = alpha;
        vAge = age;
        vViewZ = mvPosition.z;
        gl_Position = projectionMatrix * mvPosition;
        #include <fog_vertex>
    }
`;

const FRAGMENT = /* glsl */ `
    uniform sampler2D uSheet;
    uniform vec3 uSunView;
    uniform vec3 uSunColor;
    uniform vec3 uAmbient;
    uniform float uErode;
    #ifdef SOFT
        uniform sampler2D uDepth;
        uniform vec2 uResolution;
        uniform float uNear;
        uniform float uFar;
        uniform float uSoftRange;
        #include <packing>
    #endif

    varying vec2 vUv;
    varying vec2 vLocal;
    varying vec3 vColor;
    varying float vAlpha;
    varying float vAge;
    varying float vViewZ;
    #include <fog_pars_fragment>

    void main() {
        vec4 tex = texture2D(uSheet, vUv);
        // Ерозия: с възрастта първо изчезват редките части на пуфа, накрая
        // ядрото — облакът се разкъсва, не избледнява като плака. Подът 0.1
        // държи ръба парцалив и на прясно роден пуф.
        float erode = 0.1 + vAge * uErode;
        float alpha = smoothstep(erode, erode + 0.25, tex.a) * vAlpha;

        // Transparent texels (the sprite's corners) and faded quads stop
        // here, before the soft particles' depth fetch. The soft factor only
        // lowers alpha, so the picture is the same.
        if (alpha < 0.003) discard;

        #ifdef SOFT
            // Депт-меки частици: гаснат в 0.6 m преди повърхността зад тях,
            // вместо да се режат по права линия от пътя/дифузьора.
            vec2 suv = gl_FragCoord.xy / uResolution;
            float sceneZ = perspectiveDepthToViewZ(texture2D(uDepth, suv).r, uNear, uFar);
            alpha *= smoothstep(0.0, uSoftRange, vViewZ - sceneZ);
            if (alpha < 0.003) discard;
        #endif

        #ifdef UNLIT
            vec3 rgb = vColor * tex.rgb;
        #else
            // Фалшива нормала от билборда: слънчевата страна на пуфа е светла,
            // сенчестата тъмна. Плоска (z = 1.1) и с мек диапазон — сферична
            // нормала прави пуфа на лъскава топка, не на облак.
            vec3 n = normalize(vec3(vLocal * 0.8, 1.1));
            float ndl = dot(n, uSunView) * 0.5 + 0.5;
            vec3 rgb = vColor * tex.rgb * (uAmbient + uSunColor * mix(0.5, 1.0, ndl));
        #endif
        gl_FragColor = vec4(rgb, alpha);

        #ifdef ADDITIVE
            vec3 unfogged = gl_FragColor.rgb;
        #endif
        #include <fog_fragment>
        #if defined(ADDITIVE) && defined(USE_FOG)
            // Адитивен материал не бива да СВЕТИ с цвета на мъглата — гасне
            // към нула. fogFactor е локалната от chunk-а (и в override-а на
            // atmosphere.js, и в оригинала на three).
            gl_FragColor.rgb = unfogged * (1.0 - fogFactor);
        #endif
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
    }
`;

// ─── Ultra U2 program variants ───────────────────────────────────────────────
//
// Derived from VERTEX / FRAGMENT by splicing, so the programs the rescue tier
// R links are today's text, byte for byte (plan fact 3: three keys a
// ShaderMaterial by shader id, so R must never see new GLSL). Only non-R
// tiers with visualsV2 use these.
//
// STREAK (ultra 1.2), sparks and wet droplets: velocity-stretched quads are
// camera-relative streaks. The head is the particle's view position, the
// tail the head minus its velocity relative to the camera (uCamVel) over the
// shutter (uExposure), clamped in front of the eye; both ends are projected
// and the quad is built in pixels (width max(size, uMinPixels), caps half a
// width long), each end keeping its own w so the varyings stay perspective
// correct, and mvPosition stays the head's for the fog and the soft depth.
// Alpha × clamp(√(w / (w + len)), 0.3, 1) (the energy a longer smear spreads)
// × smoothstep(0.6, 1.6, dist) (nothing flashes in the lens); the length is
// capped at uMaxStreakPx. A collapsed quad (near cull) stays collapsed.
// TITANIUM (sparks, ultra 1.3): the colour is a blackbody-like ramp over
// age, (4.0, 3.3, 2.4) → (3.2, 1.8, 0.55) at 0.35 → (1.2, 0.28, 0.04),
// times the heat in aParam.z (sparks have no spin), with a per-spark,
// per-frame twinkle 0.8–1.2.
const STREAK_HEAD = /* glsl */ `
    uniform vec3 uCamVel;
    uniform float uExposure;
    uniform float uMaxStreakPx;
    uniform vec2 uResolution;
    uniform float uFrame;
`;
const STREAK_BODY = /* glsl */ `
        if (kind > 0.5 && kind < 1.5) {
            vec3 head = mvPosition.xyz;
            vec3 tail = head - mat3(viewMatrix) * (aVel - uCamVel) * uExposure;
            if (tail.z > -0.05) tail = mix(head, tail, clamp((-0.05 - head.z) / max(tail.z - head.z, 1e-6), 0.0, 1.0));
            vec4 ch = projectionMatrix * vec4(head, 1.0);
            vec4 ct = projectionMatrix * vec4(tail, 1.0);
            vec2 halfRes = 0.5 * uResolution;
            vec2 sh = ch.xy / ch.w * halfRes;
            vec2 st = ct.xy / ct.w * halfRes;
            vec2 d = sh - st;
            float len = length(d);
            if (len > uMaxStreakPx) {
                st = sh - d * (uMaxStreakPx / len);
                len = uMaxStreakPx;
            }
            vec2 dir = len > 1e-3 ? d / len : vec2(1.0, 0.0);
            float w = drawSize > 0.0 ? max(drawSize * uPixelScale / dist, uMinPixels) : 0.0;
            vAlpha *= clamp(sqrt(w / (w + len + 1e-6)), 0.3, 1.0) * smoothstep(0.6, 1.6, dist) * step(1e-6, w);
            vec4 clip = corner.x > 0.0 ? ch : ct;
            vec2 end = (corner.x > 0.0 ? sh : st) + (dir * corner.x + vec2(-dir.y, dir.x) * corner.y) * w;
            gl_Position = vec4(end / halfRes * clip.w, clip.z, clip.w);
            #ifdef TITANIUM
                vec3 hot = age < 0.35
                    ? mix(vec3(4.0, 3.3, 2.4), vec3(3.2, 1.8, 0.55), age / 0.35)
                    : mix(vec3(3.2, 1.8, 0.55), vec3(1.2, 0.28, 0.04), (age - 0.35) / 0.65);
                vColor = hot * rot * (0.8 + 0.4 * fract(sin(float(gl_InstanceID) * 12.9898 + uFrame * 78.233) * 43758.5453));
            #endif
        }
`;

// MIST_LIT (ultra 6.2), the wet mist: a Henyey–Greenstein sun term
// (g 0.55, normalised to 1 for isotropic scattering) and the rain lights'
// in-scatter Σ₄ I·red·HG(0.4)/(1 + d²/1.44) at each puff's centre, from the
// lamps' mean intensity (steady: no flash reaches the mist).
const MIST_HEAD = /* glsl */ `
    uniform vec3 uSunWorld;
    uniform vec4 uRearLights[4];
    uniform vec3 uRainRed;
    varying vec3 vScatter;
    varying float vSunPhase;
    float hgPhase(float c, float g) {
        return (1.0 - g * g) / pow(1.0 + g * g - 2.0 * g * c, 1.5);
    }
`;
const MIST_BODY = /* glsl */ `
        vec3 toEye = normalize(cameraPosition - aPos);
        vSunPhase = hgPhase(dot(-uSunWorld, toEye), 0.55);
        vScatter = vec3(0.0);
        for (int k = 0; k < 4; k++) {
            vec3 fromLamp = aPos - uRearLights[k].xyz;
            float d2 = dot(fromLamp, fromLamp);
            vScatter += uRainRed * (uRearLights[k].w * hgPhase(dot(fromLamp * inversesqrt(max(d2, 1e-4)), toEye), 0.4) / (1.0 + d2 / 1.44));
        }
`;

/** Brightens the mist toward the sun (× the HG phase, 1 when isotropic) [E]. */
export const MIST_SUN_GAIN = 0.35;

/** The rain lights' in-scatter into the mist: LAMP linear red × this [E]. */
export const MIST_SCATTER_RED = Object.freeze([1.0, 0.0625, 0.03]);

/** Splices `insert` after `anchor` in `source`; throws if the anchor is missing (the selftest keeps them). */
function splice(source, anchor, insert, replace = false) {
    const at = source.indexOf(anchor);
    if (at < 0) {
        throw new Error(`particles.js: shader anchor missing: ${anchor}`);
    }
    return source.slice(0, at) + (replace ? '' : anchor) + insert + source.slice(at + anchor.length);
}

// Anchors are GLSL code, never comment text: the client build strips the
// comments of `/* glsl */` literals (scripts/game/glsl-comment-strip.mjs).
const KIND1_BRANCH = 'if (kind > 0.5 && kind < 1.5) {';
const PROJECT = 'gl_Position = projectionMatrix * mvPosition;';
const SIZE_CAP_DECL = 'uniform float uSizeCap;';

/**
 * The streak vertex program: a kind-1 quad keeps the particle's centre
 * (the view-plane stretch is left unreachable), and the camera-relative
 * streak overrides gl_Position.
 */
export const VERTEX_STREAK = splice(
    splice(
        splice(VERTEX, SIZE_CAP_DECL, STREAK_HEAD),
        KIND1_BRANCH,
        'if (kind > 0.5 && kind < 1.5) {\n            offset = vec2(0.0);\n        } else if (kind < -1.0) {',
        true,
    ),
    PROJECT,
    STREAK_BODY,
);

/**
 * A spark's energy against the comet sprite's mean alpha (0.1) [E]. A chip is
 * an emitter, so it keeps its energy at any size: no age erosion (a 2–3 px
 * chip reads the sprite's low mips, whose mean alpha sits under the erosion
 * floor, and vanished in the game); it cools by the TITANIUM ramp and fades
 * by its alpha instead.
 */
export const SPARK_ENERGY = 10;

/**
 * Sparks on composer tiers write a = 1 + 64·α (CustomBlending): the onboard
 * blur leaves the streaked sparks alone (ultra D2). The colour is
 * premultiplied (blend One, One) before the fog, the tone map and the output
 * transfer: on L and P the pool draws straight to the canvas, and scaling the
 * already tone-mapped, sRGB-encoded colour by an energy above 1 clipped every
 * chip to white (the titanium ramp only showed on the composer tiers).
 */
export const FRAGMENT_SPARK = splice(
    splice(
        splice(
            splice(FRAGMENT, 'uniform float uErode;', '\n    uniform float uAlphaGain;'),
            'float alpha = smoothstep(erode, erode + 0.25, tex.a) * vAlpha;',
            `float alpha = tex.a * vAlpha * ${SPARK_ENERGY.toFixed(1)};`,
            true,
        ),
        'gl_FragColor = vec4(rgb, alpha);',
        '\n        gl_FragColor.rgb *= alpha;',
    ),
    '#include <colorspace_fragment>',
    '\n        gl_FragColor.a *= uAlphaGain;',
);

export const VERTEX_MIST = splice(splice(VERTEX, SIZE_CAP_DECL, MIST_HEAD), PROJECT, MIST_BODY);

export const FRAGMENT_MIST = splice(
    splice(FRAGMENT, 'uniform float uErode;', `
    uniform float uMistSun;
    varying vec3 vScatter;
    varying float vSunPhase;`),
    'vec3 rgb = vColor * tex.rgb * (uAmbient + uSunColor * mix(0.5, 1.0, ndl));',
    'vec3 rgb = vColor * tex.rgb * (uAmbient + uSunColor * (mix(0.5, 1.0, ndl) + uMistSun * vSunPhase)) + vScatter;',
    true,
);

// ─── Пресети на частиците ────────────────────────────────────────────────────

/**
 * @typedef {object} ParticlePreset
 * @property {number} lifeMin
 * @property {number} lifeMax
 * @property {number} growth Растеж на размера, m/s
 * @property {number} gravity m/s²
 * @property {number} drag 1/s — спад на скоростта към вятъра (или нулата)
 * @property {number} bounce Коефициент на отскок от земята (0 = без)
 * @property {number} cell Първа клетка от листа
 * @property {number} cellCount Брой варианти след нея
 * @property {number} kind 0 билборд, 1 опънат, 2 пърхащ
 * @property {number} spinMax Максимална скорост на въртене, rad/s
 * @property {number} fade 0 линейно гаснене, 1 задържане и бързо гаснене,
 *   2 като 1, а листът ерозира четири пъти по-бавно (водният шлейф)
 * @property {number} wind Дял на вятъра в дрейфа (0..1)
 * @property {number} erode Сила на ерозията (0..1)
 * @property {number} maxSize Cap on the grown size (m); 0 = none. Growth is
 *   slowed at spawn so size + growth · life stays under it.
 */

/**
 * Every preset has the same keys in the same order (one hidden class, so
 * spawn's property loads stay monomorphic).
 *
 * @type {Record<string, ParticlePreset>}
 */
export const PRESET = Object.freeze({
    smoke: { lifeMin: 0.9, lifeMax: 1.3, growth: 2.2, gravity: -0.4, drag: 2.5, bounce: 0, cell: CELL.puff, cellCount: 4, kind: 0, spinMax: 0.8, fade: 0, wind: 1, erode: 0.8, maxSize: 0 },
    lockSmoke: { lifeMin: 0.9, lifeMax: 1.2, growth: 3.0, gravity: -0.5, drag: 2.5, bounce: 0, cell: CELL.puff, cellCount: 4, kind: 0, spinMax: 1.0, fade: 0, wind: 1, erode: 0.8, maxSize: 0 },
    scrub: { lifeMin: 0.5, lifeMax: 0.8, growth: 1.6, gravity: -0.3, drag: 3.0, bounce: 0, cell: CELL.puff, cellCount: 4, kind: 0, spinMax: 0.6, fade: 0, wind: 1, erode: 0.8, maxSize: 0 },
    dust: { lifeMin: 1.3, lifeMax: 1.9, growth: 2.5, gravity: -0.15, drag: 1.8, bounce: 0, cell: CELL.dust, cellCount: 4, kind: 0, spinMax: 0.5, fade: 0, wind: 1, erode: 0.7, maxSize: 0 },
    wake: { lifeMin: 1.0, lifeMax: 1.4, growth: 1.5, gravity: -0.1, drag: 2.0, bounce: 0, cell: CELL.disc, cellCount: 1, kind: 0, spinMax: 0.3, fade: 0, wind: 1, erode: 0.5, maxSize: 0 },
    stone: { lifeMin: 0.5, lifeMax: 0.8, growth: 0, gravity: 14, drag: 0.3, bounce: 0.35, cell: CELL.stone, cellCount: 2, kind: 2, spinMax: 12, fade: 1, wind: 0, erode: 0.2, maxSize: 0 },
    clump: { lifeMin: 0.6, lifeMax: 0.9, growth: 0, gravity: 9, drag: 1.2, bounce: 0.15, cell: CELL.clump, cellCount: 2, kind: 2, spinMax: 6, fade: 1, wind: 0, erode: 0.2, maxSize: 0 },
    spark: { lifeMin: 0.25, lifeMax: 0.45, growth: 0, gravity: 22, drag: 0.6, bounce: 0.4, cell: CELL.streak, cellCount: 1, kind: 1, spinMax: 0, fade: 0, wind: 0, erode: 0.3, maxSize: 0 },
    spray: { lifeMin: 0.45, lifeMax: 0.65, growth: 1.5, gravity: 3, drag: 3.0, bounce: 0, cell: CELL.droplet, cellCount: 1, kind: 1, spinMax: 0, fade: 0, wind: 0.3, erode: 0.5, maxSize: 0 },
    confetti: { lifeMin: 3.5, lifeMax: 5.5, growth: 0, gravity: 1.6, drag: 1.4, bounce: 0, cell: CELL.confetti, cellCount: 1, kind: 2, spinMax: 7, fade: 1, wind: 1, erode: 0.1, maxSize: 0 },
    // ── Living cockpit (visualsV2), CL F4/F7 ──
    /**
     * Droplets: longer-lived (0.55–0.85 s), so fewer are needed (150/s
     * instead of 220/s). Drawn with the ragged FBM puff cells, stretched
     * along their velocity, and eroded as they age: the solid droplet disc
     * (grown to 1.6 m) read as a white ball near the chase camera and as a
     * string of pearls behind a car 60 m ahead (final review). Under 1 m.
     */
    sprayV2: { lifeMin: 0.55, lifeMax: 0.85, growth: 1.5, gravity: 3, drag: 3.0, bounce: 0, cell: CELL.puff, cellCount: 4, kind: 1, spinMax: 0, fade: 0, wind: 0.3, erode: 0.6, maxSize: 0.9 },
    /**
     * The plume of mist behind a car, on every device: large puffs that hold
     * through a short life, so the water stands over the road where it is
     * looked at, 8–20 m behind the tail, and is gone some 50 m back. Small
     * puffs with 1.3–2.1 s to live lay along 100 m of road and never covered
     * 5 % of what stood behind them.
     */
    mist: { lifeMin: 0.7, lifeMax: 1.0, growth: 6, gravity: -0.25, drag: 1.4, bounce: 0, cell: CELL.puff, cellCount: 4, kind: 0, spinMax: 0.4, fade: 2, wind: 0.6, erode: 0.2, maxSize: 4.4 },
    /** The player's own front-tyre mist (smoke pool): small, thin, gone past the lower corners. */
    ownMist: { lifeMin: 0.5, lifeMax: 0.8, growth: 1.5, gravity: -0.3, drag: 1.6, bounce: 0, cell: CELL.puff, cellCount: 4, kind: 0, spinMax: 0.6, fade: 0, wind: 0.5, erode: 0.85, maxSize: 1.6 },
    /** Dust off a wheel running wide: spawned small (0.45–0.7 m) near the eye, grows. */
    wheelDust: { lifeMin: 1.1, lifeMax: 1.7, growth: 2.2, gravity: -0.15, drag: 1.8, bounce: 0, cell: CELL.dust, cellCount: 4, kind: 0, spinMax: 0.5, fade: 0, wind: 1, erode: 0.7, maxSize: 4 },
    // ── Ultra U2 (visualsV2, never on the rescue tier) ──
    /**
     * Titanium chips (ultra 1.1): drag 6/s toward each chip's own air target on every axis.
     * Life 0.15–0.30 s (the spec's 0.35 made 15 m trails at 80 m/s, over its own 3–13 m).
     */
    sparkV2: { lifeMin: 0.15, lifeMax: 0.3, growth: 0, gravity: 14, drag: 6, bounce: 0.4, cell: CELL.streak, cellCount: 1, kind: 1, spinMax: 0, fade: 0, wind: 0, erode: 0.3, maxSize: 0 },
    /** A micro-burst's fragments (ultra 1.4). */
    sparkMicro: { lifeMin: 0.05, lifeMax: 0.1, growth: 0, gravity: 14, drag: 6, bounce: 0.4, cell: CELL.streak, cellCount: 1, kind: 1, spinMax: 0, fade: 0, wind: 0, erode: 0.3, maxSize: 0 },
    /** Wet droplets (ultra 6.1): 0.3–0.5 s under gravity, toward the wake's air target, streaked. */
    sprayStreak: { lifeMin: 0.3, lifeMax: 0.5, growth: 1.5, gravity: 9.8, drag: 3.0, bounce: 0, cell: CELL.puff, cellCount: 4, kind: 1, spinMax: 0, fade: 0, wind: 0, erode: 0.6, maxSize: 0.9 },
});

/**
 * Ultra U2 sparks (1.1–1.7): capacity per device class, the ×6 / ×3 burst,
 * the spawn budget, the hero LOD reach, micro-bursts and the phone rule.
 */
export const SPARKS_V2 = Object.freeze({
    capacity: 768,
    phoneCapacity: 128,
    heroBurst: 6,
    burst: 3,
    /** Above this share of the pool alive, emitters below heroMin weight stop spawning sparks. */
    budget: 0.85,
    heroMin: 0.5,
    /** Heroes keep lod 1 out to this distance (m). */
    heroReach: 100,
    /** 15% of the chips crossing age 0.55 split into 2–3 fragments (H and U only). */
    microAge: 0.55,
    microChance: 0.15,
    pending: 64,
    /** Phones: the rank-0 hero's sparks-only emitter, at this density. */
    phoneDensity: 0.5,
    /** a = 1 + alphaGain·α on composer tiers. */
    alphaGain: 64,
    /** The smoothed spark rate carEffects' road glow reads (s). */
    rateTau: 0.25,
    /** The straight's trickle comes as spurts of clusterMin–clusterMax chips (step 6 r2). */
    clusterMin: 8,
    clusterMax: 15,
});

/** Ultra 6.1 droplets: 180/s·(v/80)^1.3 for heroes (and the player's car in chase), 90/s·min(1.5, v/80) for the rest. */
export const SPRAY_V2 = Object.freeze({ hero: 180, heroExponent: 1.3, other: 90 });

/** Camera motion for the streaks (ultra 1.2): the speed is clamped here (m/s). */
export const CAMERA_MOTION_MAX = 120;

/**
 * Living spawn colours (linear): wet mist, and grass clumps. Plain arrays
 * like DUST's (a frozen array stores its numbers boxed, which would make
 * the colour loads polymorphic); never written.
 */
const MIST_COLOR = [0.8, 0.82, 0.86];
const GRASS_CLUMP = [0.3, 0.42, 0.14];

const CONFETTI_COLORS = [
    [0.9, 0.08, 0.1],
    [0.95, 0.95, 0.95],
    [0.95, 0.72, 0.1],
    [0.1, 0.45, 0.9],
    [0.15, 0.7, 0.3],
];

// ─── Pool ────────────────────────────────────────────────────────────────────

const _v2 = new THREE.Vector2();
const _sunView = new THREE.Vector3();

// spawnFrom's slots.
const SPAWN_X = 0;
const SPAWN_Y = 1;
const SPAWN_Z = 2;
const SPAWN_VX = 3;
const SPAWN_VY = 4;
const SPAWN_VZ = 5;
const SPAWN_SIZE_M = 6;
const SPAWN_ALPHA = 7;
const SPAWN_R = 8;
const SPAWN_G = 9;
const SPAWN_B = 10;
const SPAWN_ROT = 11;
const SPAWN_GROUND = 12;
/** An air-target pool's target velocity (m/s) and whether the particle may micro-burst (1). */
const SPAWN_AX = 13;
const SPAWN_AY = 14;
const SPAWN_AZ = 15;
const SPAWN_BURST = 16;
const SPAWN_SIZE = 17;

/**
 * uNearCull per pool while visualsV2 is on (view depth, m): collapse below
 * x, fade in up to y. The spray pool's fade reaches past the chase camera's
 * distance to its own car, so the player's droplets never pass the lens as
 * discs.
 */
export const NEAR_CULL = Object.freeze({
    smoke: Object.freeze([0.7, 1.3]),
    spray: Object.freeze([3.0, 7.0]),
    mist: Object.freeze([4.0, 8.0]),
});

/**
 * The fill guard's uSizeCap per pool with visualsV2 (metres of quad per
 * metre of view depth; 0 = none). 0.3 keeps one quad under about 7% of a
 * 75° frame; a 4.4 m mist puff reaches it only nearer than 15 m, where the
 * camera already sits in the veil's fog. The smoke pool keeps its size
 * (chase-view smoke clouds).
 */
export const SIZE_CAP = Object.freeze({ smoke: 0, spray: 0.35, mist: 0.3 });

/**
 * The mist's fill governor (CL F4 cost: 0.5–2.5 ms at 1440p in the worst
 * case). Each frame the mist's pool (phones: the spray pool, droplets
 * included) estimates the full-screen layers its live quads cover from the
 * camera (clipped to the frame, after the near cull and the size cap); the
 * mist rate is scaled so that estimate settles near budget × density: the
 * rate that would give the budget at the observed fill per unit of rate
 * (fill over the life-averaged scale), eased in over `tau` s. One wet rival
 * never reaches the budget; a train of them thins its mist instead of
 * stacking 3–5 layers.
 */
export const MIST_FILL = Object.freeze({ budget: 1.2, minScale: 0.15, tau: 0.5, lifeTau: 0.9 });

/** ParticleEffects.view slots: the camera's position, basis and 1 / tan(half FOV). */
const VIEW_X = 0;
const VIEW_RIGHT = 3;
const VIEW_UP = 6;
const VIEW_BACK = 9;
const VIEW_INV_TAN_H = 12;
const VIEW_INV_TAN_V = 13;
const VIEW_SIZE = 14;

/** ParticleEffects.mistGovernor slots. */
const GOV_SCALE = 0;
const GOV_SCALE_AVG = 1;
const GOV_FILL = 2;
const GOV_SIZE = 3;

/** Pool capacities before capacityScale (the living spray pool is desktop only; phones keep 512). */
export const POOL_CAPACITY = Object.freeze({ smoke: 512, sparks: 192, spray: 512, sprayV2: 768, mist: 512 });

/**
 * An attribute's `updateRanges` stand-in: the one range a pool uploads a
 * frame. three's addUpdateRange pushes an object literal (35 B a call in
 * V8), and pushing onto the array it has cleared with `length = 0`
 * reallocates its store (47 B); this holder is reused (0 B). three r180's
 * updateBuffer reads only length, sort(), [i] and writes length.
 */
class UploadRange {
    constructor() {
        this[0] = { start: 0, count: 0 };
        this.length = 0;
    }

    sort() {
        return this;
    }
}

class ParticlePool {
    /**
     * @param {number} capacity
     * @param {THREE.Texture} sheet
     * @param {{blending: THREE.Blending, unlit: boolean, additive: boolean, uploadsVelocity: boolean, velocityUnused?: boolean,
     *   airTargets?: boolean, titanium?: boolean, vertexShader?: string, fragmentShader?: string, uniforms?: object}} options
     *   velocityUnused — the pool never spawns a velocity-stretched sprite (kind 1), so aVel never goes to the GPU;
     *   airTargets — ultra U2: every particle drags toward its own air velocity (updateAir), and only the ring's
     *   touched window uploads; titanium — the ultra spark pool (heat in aParam.z, micro-bursts);
     *   vertexShader / fragmentShader / uniforms — a variant program and its extra uniforms (shared by reference)
     */
    constructor(capacity, sheet, options) {
        this.capacity = capacity;
        this.head = 0;
        this.alive = 0;
        this.uploadsVelocity = options.uploadsVelocity;
        this.velocityUnused = options.velocityUnused === true;
        this.titanium = options.titanium === true;
        const air = options.airTargets === true;
        /** Ultra U2: per-particle air target (m/s), micro-burst flag, the touched mask and the pending fragments. */
        this.airX = air ? new Float32Array(capacity) : null;
        this.airY = air ? new Float32Array(capacity) : null;
        this.airZ = air ? new Float32Array(capacity) : null;
        this.canBurst = air ? new Uint8Array(capacity) : null;
        this.touched = air ? new Uint8Array(capacity) : null;
        /** Micro-burst fragments waiting for the end of updateAir: x y z vx vy vz heat size (SPARKS_V2.pending of them). */
        this.pending = this.titanium ? new Float32Array(SPARKS_V2.pending * 8) : null;
        this.pendingCount = 0;
        /** updateAir's per-frame scalars: the micro-burst chance, the spawns since the last update. */
        this.airVars = new Float64Array(2);
        this.spawnedSince = 0;

        // GPU атрибути (InstancedBufferAttribute).
        this.positions = new Float32Array(capacity * 3);
        this.velocities = new Float32Array(capacity * 3);
        this.colors = new Float32Array(capacity * 3);
        this.params = new Float32Array(capacity * 4);
        this.sprites = new Float32Array(capacity * 2);

        // Симулационно състояние (не отива към GPU).
        this.life = new Float32Array(capacity);
        this.maxLife = new Float32Array(capacity);
        this.growth = new Float32Array(capacity);
        this.gravity = new Float32Array(capacity);
        this.drag = new Float32Array(capacity);
        this.bounce = new Float32Array(capacity);
        this.baseAlpha = new Float32Array(capacity);
        this.ground = new Float32Array(capacity);
        this.spin = new Float32Array(capacity);
        this.fade = new Uint8Array(capacity);
        this.windWeight = new Float32Array(capacity);

        const geometry = new THREE.InstancedBufferGeometry().copy(new THREE.PlaneGeometry(1, 1));
        geometry.instanceCount = capacity;
        const attr = (array, itemSize) =>
            new THREE.InstancedBufferAttribute(array, itemSize).setUsage(THREE.DynamicDrawUsage);
        geometry.setAttribute('aPos', attr(this.positions, 3));
        geometry.setAttribute('aVel', attr(this.velocities, 3));
        geometry.setAttribute('aColor', attr(this.colors, 3));
        geometry.setAttribute('aParam', attr(this.params, 4));
        geometry.setAttribute('aSprite', attr(this.sprites, 2));

        // Мъглата на three: fogColor/fogNear/fogFar + допълнителните uniforms на
        // atmosphere.js (голи обекти, копирани по референция от clone()).
        // Нашите uniforms се добавят ПО РЕФЕРЕНЦИЯ — UniformsUtils.clone би
        // клонирал и depth текстурата.
        const uniforms = Object.assign(THREE.UniformsUtils.clone(THREE.UniformsLib.fog), {
            uSheet: { value: sheet },
            uSunView: { value: new THREE.Vector3(0, 1, 0) },
            uSunColor: { value: new THREE.Color(0.9, 0.85, 0.75) },
            uAmbient: { value: new THREE.Color(0.3, 0.32, 0.36) },
            uErode: { value: 0.8 },
            uPixelScale: { value: 500 },
            uMinPixels: { value: 1.5 },
            uDepth: { value: null },
            uResolution: { value: new THREE.Vector2(1, 1) },
            uNear: { value: 0.5 },
            uFar: { value: 2200 },
            uSoftRange: { value: 0.6 },
            uNearCull: { value: new THREE.Vector2(0, 0) },
            uSizeCap: { value: 0 },
        }, options.uniforms ?? {});

        const defines = {};
        if (options.unlit) defines.UNLIT = '';
        if (options.additive) defines.ADDITIVE = '';
        if (this.titanium) defines.TITANIUM = '';

        const material = new THREE.ShaderMaterial({
            vertexShader: options.vertexShader ?? VERTEX,
            fragmentShader: options.fragmentShader ?? FRAGMENT,
            uniforms,
            defines,
            transparent: true,
            depthWrite: false,
            depthTest: true,
            blending: options.blending,
            side: THREE.DoubleSide,
            fog: true,
        });

        this.mesh = new THREE.InstancedMesh(geometry, material, capacity);
        this.mesh.count = capacity;
        // Обектната сфера (InstancedMesh я ползва пред геометрията) се сеща
        // всеки кадър от живите частици — камерата на реплея реже облака,
        // когато не го вижда.
        this.mesh.boundingSphere = new THREE.Sphere(new THREE.Vector3(), 1);
        this.mesh.frustumCulled = true;
        this.mesh.renderOrder = 3;
        this.mesh.visible = false;
        this.mesh.matrixAutoUpdate = false;

        this.uniforms = uniforms;
        this.spawned = false;
        this.wind = { x: 0, z: 0 };
        /** Whether the renderer has drawn (uploaded) the last range; aColor / aSprite still owed. */
        this.uploaded = false;
        this.colourPending = false;
        if (air) {
            const attributes = geometry.attributes;
            this.ranges = [attributes.aPos, attributes.aVel, attributes.aParam, attributes.aColor, attributes.aSprite].map((attribute) => {
                const range = new UploadRange();
                attribute.updateRanges = range;
                return range;
            });
            attributes.aPos.onUpload(() => {
                this.uploaded = true;
            });
            attributes.aColor.onUpload(() => {
                this.colourPending = false;
            });
        }
        if (this.titanium) {
            // Every spark is the streak cell, stretched: set once, never uploaded again.
            for (let i = 0; i < capacity; i++) {
                this.sprites[i * 2] = CELL.streak;
                this.sprites[i * 2 + 1] = 1;
            }
        }
        /** spawn()'s arguments, handed to spawnFrom (SPAWN_* slots). */
        this.scratch = new Float64Array(SPAWN_SIZE);
        /** Per-particle life, spin and sprite variant (xorshift: no allocation). */
        this.rng = createRng();
        this.units = new Float64Array(3);
        /** setWarmDraw's saved visibility and culling (declared here: no shape change later). */
        this.warmSaved = false;
        this.warmVisible = false;
        this.warmCulled = true;
    }

    /**
     * @param {number} x @param {number} y @param {number} z
     * @param {number} vx @param {number} vy @param {number} vz
     * @param {ParticlePreset} preset
     * @param {number} size
     * @param {number} alpha
     * @param {number} r @param {number} g @param {number} b
     * @param {number} rot
     * @param {number} ground Височина на земята под частицата (за отскок)
     */
    spawn(x, y, z, vx, vy, vz, preset, size, alpha, r, g, b, rot, ground) {
        const s = this.scratch;
        s[SPAWN_X] = x;
        s[SPAWN_Y] = y;
        s[SPAWN_Z] = z;
        s[SPAWN_VX] = vx;
        s[SPAWN_VY] = vy;
        s[SPAWN_VZ] = vz;
        s[SPAWN_SIZE_M] = size;
        s[SPAWN_ALPHA] = alpha;
        s[SPAWN_R] = r;
        s[SPAWN_G] = g;
        s[SPAWN_B] = b;
        s[SPAWN_ROT] = rot;
        s[SPAWN_GROUND] = ground;
        // Callers of spawn() know nothing of air targets: still air, no micro-burst.
        s[SPAWN_AX] = 0;
        s[SPAWN_AY] = 0;
        s[SPAWN_AZ] = 0;
        s[SPAWN_BURST] = 0;
        this.spawnFrom(s, preset);
    }

    /**
     * spawn() with its scalars in a Float64Array (SPAWN_* slots): a call
     * that is not inlined boxes every fractional argument, an array does not.
     *
     * @param {Float64Array} s
     * @param {ParticlePreset} preset
     */
    spawnFrom(s, preset) {
        const u = this.units;
        const i = this.head;
        this.head = (this.head + 1) % this.capacity;

        this.positions[i * 3] = s[SPAWN_X];
        this.positions[i * 3 + 1] = s[SPAWN_Y];
        this.positions[i * 3 + 2] = s[SPAWN_Z];
        this.velocities[i * 3] = s[SPAWN_VX];
        this.velocities[i * 3 + 1] = s[SPAWN_VY];
        this.velocities[i * 3 + 2] = s[SPAWN_VZ];
        this.colors[i * 3] = s[SPAWN_R];
        this.colors[i * 3 + 1] = s[SPAWN_G];
        this.colors[i * 3 + 2] = s[SPAWN_B];
        const size = s[SPAWN_SIZE_M];
        const alpha = s[SPAWN_ALPHA];
        const rot = s[SPAWN_ROT];
        const ground = s[SPAWN_GROUND];

        const rng = this.rng;
        fillUnits(rng, u, 3);
        const life = preset.lifeMin + u[0] * (preset.lifeMax - preset.lifeMin);
        this.life[i] = life;
        this.maxLife[i] = life;
        let growth = preset.growth;
        if (preset.maxSize > 0 && size + growth * life > preset.maxSize) {
            growth = preset.maxSize > size ? (preset.maxSize - size) / life : 0;
        }
        this.growth[i] = growth;
        this.gravity[i] = preset.gravity;
        this.drag[i] = preset.drag;
        this.bounce[i] = preset.bounce;
        this.baseAlpha[i] = alpha;
        this.ground[i] = ground;
        this.spin[i] = (u[1] * 2 - 1) * preset.spinMax;
        this.fade[i] = preset.fade;
        this.windWeight[i] = preset.wind;

        this.params[i * 4] = size;
        this.params[i * 4 + 1] = 0; // първият update я вдига (fade-in)
        // The ultra spark pool carries the chip's heat in the spin slot: the
        // callers' colour is 3·heat in red (spawn's legacy (3.0, 1.8, 0.6)·heat).
        this.params[i * 4 + 2] = this.titanium ? s[SPAWN_R] / 3 : rot;
        this.params[i * 4 + 3] = 0;
        if (!this.titanium) {
            this.sprites[i * 2] = preset.cell + Math.floor(u[2] * preset.cellCount);
            this.sprites[i * 2 + 1] = preset.kind;
        }
        if (this.airX !== null) {
            this.airX[i] = s[SPAWN_AX];
            this.airY[i] = s[SPAWN_AY];
            this.airZ[i] = s[SPAWN_AZ];
            this.canBurst[i] = s[SPAWN_BURST] > 0 ? 1 : 0;
            this.spawnedSince++;
        }
        this.spawned = true;
    }

    /** @param {number} dt */
    update(dt) {
        if (this.airX !== null) {
            this.updateAir(dt);
            return;
        }
        const n = this.capacity;
        const pos = this.positions;
        const vel = this.velocities;
        const params = this.params;
        const wx = this.wind.x;
        const wz = this.wind.z;
        let alive = 0;
        let minX = Infinity;
        let minY = Infinity;
        let minZ = Infinity;
        let maxX = -Infinity;
        let maxY = -Infinity;
        let maxZ = -Infinity;

        for (let i = 0; i < n; i++) {
            if (this.life[i] <= 0) {
                continue;
            }

            this.life[i] -= dt;
            if (this.life[i] <= 0) {
                params[i * 4] = 0;
                params[i * 4 + 1] = 0;
                continue;
            }
            alive++;

            const i3 = i * 3;
            const i4 = i * 4;
            const t = this.life[i] / this.maxLife[i];
            const age = 1 - t;

            // Съпротивление към вятъра (дим) или към нулата (искри/камъни).
            const k = Math.min(1, this.drag[i] * dt);
            const ww = this.windWeight[i];
            vel[i3] += (wx * ww - vel[i3]) * k;
            vel[i3 + 1] -= vel[i3 + 1] * k * 0.5 + this.gravity[i] * dt;
            vel[i3 + 2] += (wz * ww - vel[i3 + 2]) * k;
            // Лек curl: пуфовете не се движат по конец.
            if (ww > 0) {
                const phase = age * 4 + i * 0.37;
                vel[i3] += Math.sin(phase) * 0.5 * dt;
                vel[i3 + 2] += Math.cos(phase * 1.3) * 0.5 * dt;
            }

            pos[i3] += vel[i3] * dt;
            pos[i3 + 1] += vel[i3 + 1] * dt;
            pos[i3 + 2] += vel[i3 + 2] * dt;

            // Отскок от асфалта: искрите рикошират и блещукат, вместо да
            // догарят под пътя (където depthTest ги реже — празен fill).
            const bounce = this.bounce[i];
            if (bounce > 0 && pos[i3 + 1] < this.ground[i]) {
                pos[i3 + 1] = this.ground[i];
                vel[i3 + 1] = -vel[i3 + 1] * bounce;
                vel[i3] *= 0.7;
                vel[i3 + 2] *= 0.7;
                if (vel[i3 + 1] < 0.25) {
                    vel[i3 + 1] = 0;
                    this.bounce[i] = 0;
                }
            }

            const fadeIn = Math.min(1, age * 10);
            const fade = this.fade[i];
            const fadeOut = fade > 0 ? Math.min(1, t * 5) : t;
            params[i4] += this.growth[i] * dt;
            params[i4 + 1] = this.baseAlpha[i] * fadeIn * fadeOut;
            params[i4 + 2] += this.spin[i] * dt;
            // A billboard's age only erodes it: at full pace the plume was torn away before it had risen.
            params[i4 + 3] = fade === 2 ? age * 0.25 : age;

            const x = pos[i3];
            const y = pos[i3 + 1];
            const z = pos[i3 + 2];
            if (x < minX) minX = x;
            if (x > maxX) maxX = x;
            if (y < minY) minY = y;
            if (y > maxY) maxY = y;
            if (z < minZ) minZ = z;
            if (z > maxZ) maxZ = z;
        }

        // Празен pool = нула GPU трафик и нула draw call-ове. Умиращите частици
        // пак стигат до GPU: в кадъра на смъртта alive още брои останалите или
        // spawned е вдигнат от същия кадър.
        const previouslyVisible = this.mesh.visible;
        this.alive = alive;
        this.mesh.visible = alive > 0;
        if (alive === 0 && !this.spawned && !previouslyVisible) {
            return;
        }

        if (alive > 0) {
            const sphere = this.mesh.boundingSphere;
            // Field stores and sqrt, not set(…) and Math.hypot: a call that is
            // not inlined boxes its double arguments, and hypot is variadic
            // (64 B a frame with live particles, measured).
            const center = sphere.center;
            center.x = (minX + maxX) * 0.5;
            center.y = (minY + maxY) * 0.5;
            center.z = (minZ + maxZ) * 0.5;
            const dx = maxX - minX;
            const dy = maxY - minY;
            const dz = maxZ - minZ;
            // Плюс най-големия възможен билборд (пораснал пуф ≈ 4 m).
            sphere.radius = Math.sqrt(dx * dx + dy * dy + dz * dz) * 0.5 + 4;
        }

        const attributes = this.mesh.geometry.attributes;
        attributes.aPos.needsUpdate = true;
        attributes.aParam.needsUpdate = true;
        if (this.uploadsVelocity) {
            attributes.aVel.needsUpdate = true;
        }
        // Цвят и спрайт се пишат само в spawn() — качват се само при нови.
        if (this.spawned) {
            attributes.aColor.needsUpdate = true;
            attributes.aSprite.needsUpdate = true;
            if (!this.uploadsVelocity && !this.velocityUnused) {
                attributes.aVel.needsUpdate = true;
            }
            this.spawned = false;
        }
    }

    /**
     * Ultra U2 pools (sparks 1.1, droplets 6.1): each particle relaxes toward
     * its own air velocity at `drag` per second on all three axes, under
     * gravity, integrated exactly over the frame (v∞ = air − g/drag on y), so
     * a trail is the same at 30, 60 and 144 Hz. The titanium pool splits 15%
     * of the chips crossing SPARKS_V2.microAge into 2–3 fragments (the
     * chance in airVars[0]; 0 below H) from a pending ring, spawned after
     * the loop. Only the ring's touched window uploads, as one range per
     * attribute (the whole buffer when it wraps, or when the last range was
     * never drawn, e.g. while culled).
     *
     * @param {number} dt
     */
    updateAir(dt) {
        const n = this.capacity;
        const pos = this.positions;
        const vel = this.velocities;
        const params = this.params;
        const touched = this.touched;
        const micro = this.titanium ? this.airVars[0] : 0;
        const units = this.units;
        const life = this.life;
        const maxLife = this.maxLife;
        const drag = this.drag;
        const gravity = this.gravity;
        const airX = this.airX;
        const airY = this.airY;
        const airZ = this.airZ;
        const bounces = this.bounce;
        const ground = this.ground;
        const canBurst = this.canBurst;
        const growth = this.growth;
        const baseAlpha = this.baseAlpha;
        const fade = this.fade;
        // A pool's chips share their preset's drag, so e^(−k·dt) is one exp a frame, not one a chip.
        let lastDrag = -1;
        let decay = 1;
        let alive = 0;
        let minX = Infinity;
        let minY = Infinity;
        let minZ = Infinity;
        let maxX = -Infinity;
        let maxY = -Infinity;
        let maxZ = -Infinity;
        let any = this.spawnedSince > 0;
        touched.fill(0);
        for (let i = 0; i < n; i++) {
            if (life[i] <= 0) {
                continue;
            }
            touched[i] = 1;
            any = true;
            const remaining = life[i] - dt;
            life[i] = remaining;
            if (remaining <= 0) {
                params[i * 4] = 0;
                params[i * 4 + 1] = 0;
                continue;
            }
            alive++;
            const i3 = i * 3;
            const i4 = i * 4;
            const t = remaining / maxLife[i];
            const age = 1 - t;
            const k = drag[i];
            const g = gravity[i];
            if (k > 1e-4) {
                if (k !== lastDrag) {
                    lastDrag = k;
                    decay = Math.exp(-k * dt);
                }
                const e = decay;
                const reach = (1 - e) / k;
                const ax = airX[i];
                const ay = airY[i] - g / k;
                const az = airZ[i];
                pos[i3] += ax * dt + (vel[i3] - ax) * reach;
                pos[i3 + 1] += ay * dt + (vel[i3 + 1] - ay) * reach;
                pos[i3 + 2] += az * dt + (vel[i3 + 2] - az) * reach;
                vel[i3] = ax + (vel[i3] - ax) * e;
                vel[i3 + 1] = ay + (vel[i3 + 1] - ay) * e;
                vel[i3 + 2] = az + (vel[i3 + 2] - az) * e;
            } else {
                vel[i3 + 1] -= g * dt;
                pos[i3] += vel[i3] * dt;
                pos[i3 + 1] += vel[i3 + 1] * dt;
                pos[i3 + 2] += vel[i3 + 2] * dt;
            }
            const bounce = bounces[i];
            if (bounce > 0 && pos[i3 + 1] < ground[i]) {
                pos[i3 + 1] = ground[i];
                vel[i3 + 1] = -vel[i3 + 1] * bounce;
                vel[i3] *= 0.7;
                vel[i3 + 2] *= 0.7;
                if (vel[i3 + 1] < 0.25) {
                    vel[i3 + 1] = 0;
                    bounces[i] = 0;
                }
            }
            if (micro > 0 && canBurst[i] === 1 && age >= SPARKS_V2.microAge) {
                canBurst[i] = 0;
                fillUnits(this.rng, units, 3);
                if (units[0] < micro) {
                    const fragments = units[1] < 0.5 ? 2 : 3;
                    for (let f = 0; f < fragments && this.pendingCount < SPARKS_V2.pending; f++) {
                        const at = this.pendingCount * 8;
                        this.pending[at] = pos[i3];
                        this.pending[at + 1] = pos[i3 + 1];
                        this.pending[at + 2] = pos[i3 + 2];
                        this.pending[at + 3] = vel[i3];
                        this.pending[at + 4] = vel[i3 + 1];
                        this.pending[at + 5] = vel[i3 + 2];
                        this.pending[at + 6] = params[i4 + 2];
                        this.pending[at + 7] = params[i4] * 0.6;
                        this.pendingCount++;
                    }
                }
            }
            const fadeIn = age * 10 < 1 ? age * 10 : 1;
            params[i4] += growth[i] * dt;
            params[i4 + 1] = baseAlpha[i] * fadeIn * (fade[i] === 1 ? (t * 5 < 1 ? t * 5 : 1) : t);
            if (!this.titanium) {
                params[i4 + 2] += this.spin[i] * dt;
            }
            params[i4 + 3] = age;
            const x = pos[i3];
            const y = pos[i3 + 1];
            const z = pos[i3 + 2];
            if (x < minX) minX = x;
            if (x > maxX) maxX = x;
            if (y < minY) minY = y;
            if (y > maxY) maxY = y;
            if (z < minZ) minZ = z;
            if (z > maxZ) maxZ = z;
        }
        if (this.pendingCount > 0) {
            alive += this.spawnPending();
            any = true;
        }
        const previouslyVisible = this.mesh.visible;
        this.alive = alive;
        this.mesh.visible = alive > 0;
        const spawned = this.spawnedSince > 0;
        this.spawnedSince = 0;
        this.spawned = false;
        if (!any && !previouslyVisible) {
            return;
        }
        if (alive > 0) {
            const sphere = this.mesh.boundingSphere;
            const center = sphere.center;
            center.x = (minX + maxX) * 0.5;
            center.y = (minY + maxY) * 0.5;
            center.z = (minZ + maxZ) * 0.5;
            const dx = maxX - minX;
            const dy = maxY - minY;
            const dz = maxZ - minZ;
            // Fragments start at their parents' positions, inside these bounds.
            sphere.radius = Math.sqrt(dx * dx + dy * dy + dz * dz) * 0.5 + 4;
        }
        this.uploadWindow(spawned);
    }

    /**
     * Spawns the pending micro-burst fragments (velocity + an isotropic
     * 4–7 m/s, life 0.05–0.10 s, size × 0.6, no further bursts).
     *
     * @returns {number} How many more particles are alive now
     */
    spawnPending() {
        const s = this.scratch;
        const u = this.units;
        const count = this.pendingCount;
        let overwritten = 0;
        for (let f = 0; f < count; f++) {
            const at = f * 8;
            fillUnits(this.rng, u, 3);
            const cosTheta = u[0] * 2 - 1;
            const sinTheta = Math.sqrt(1 - cosTheta * cosTheta);
            const phi = u[1] * 6.283185307179586;
            const speed = 4 + u[2] * 3;
            s[SPAWN_X] = this.pending[at];
            s[SPAWN_Y] = this.pending[at + 1];
            s[SPAWN_Z] = this.pending[at + 2];
            s[SPAWN_VX] = this.pending[at + 3] + speed * sinTheta * Math.cos(phi);
            s[SPAWN_VY] = this.pending[at + 4] + speed * cosTheta;
            s[SPAWN_VZ] = this.pending[at + 5] + speed * sinTheta * Math.sin(phi);
            s[SPAWN_SIZE_M] = this.pending[at + 7];
            s[SPAWN_ALPHA] = 1;
            s[SPAWN_R] = 3 * this.pending[at + 6];
            s[SPAWN_G] = 0;
            s[SPAWN_B] = 0;
            s[SPAWN_ROT] = 0;
            s[SPAWN_GROUND] = this.pending[at + 1] - 1;
            s[SPAWN_AX] = 0;
            s[SPAWN_AY] = 0;
            s[SPAWN_AZ] = 0;
            s[SPAWN_BURST] = 0;
            const i = this.head;
            if (this.life[i] > 0) {
                // A live particle (already counted) makes way.
                overwritten++;
            }
            this.spawnFrom(s, PRESET.sparkMicro);
            this.touched[i] = 1;
        }
        this.pendingCount = 0;
        return count - overwritten;
    }

    /**
     * One update range per attribute: the ring's touched arc, found from
     * the head backwards (the newest) and forwards (the oldest). aColor and
     * aSprite only on a frame that spawned (never on the titanium pool,
     * whose colour rides in aParam and whose sprite is fixed).
     *
     * @param {boolean} spawned
     */
    uploadWindow(spawned) {
        const n = this.capacity;
        const touched = this.touched;
        const head = this.head;
        let first = -1;
        for (let k = 0; k < n; k++) {
            if (touched[(head + k) % n] === 1) {
                first = k;
                break;
            }
        }
        let last = first;
        for (let k = n - 1; k > first; k--) {
            if (touched[(head + k) % n] === 1) {
                last = k;
                break;
            }
        }
        const start = first < 0 ? 0 : (head + first) % n;
        const items = first < 0 ? 0 : last - first + 1;
        // Wrapped, or the last range never drawn (culled): the whole buffer.
        const whole = items === 0 || start + items > n || !this.uploaded;
        this.uploaded = false;
        const attributes = this.mesh.geometry.attributes;
        this.setRange(0, attributes.aPos, 3, start, items, whole);
        this.setRange(1, attributes.aVel, 3, start, items, whole);
        this.setRange(2, attributes.aParam, 4, start, items, whole);
        if (spawned && !this.titanium) {
            this.colourPending = true;
        }
        if (this.colourPending) {
            this.setRange(3, attributes.aColor, 3, start, items, whole);
            this.setRange(4, attributes.aSprite, 2, start, items, whole);
        }
    }

    /**
     * @param {number} slot  this.ranges index
     * @param {THREE.BufferAttribute} attribute
     * @param {number} size  Floats per item
     * @param {number} start  First item
     * @param {number} items
     * @param {boolean} whole
     */
    setRange(slot, attribute, size, start, items, whole) {
        const range = this.ranges[slot];
        range[0].start = start * size;
        range[0].count = items * size;
        range.length = whole ? 0 : 1;
        attribute.needsUpdate = true;
    }

    /**
     * The fill guard's estimate: how many full-screen layers the live quads
     * cover from the camera in `view` (ParticleEffects.view), each clipped
     * to the frame, after this pool's near cull and size cap, as the vertex
     * shader sizes them (the minimum-pixel growth is left out: sub-pixel
     * quads cost nothing). Written to out[slot], not returned: a returned
     * double is boxed where the call is not inlined.
     *
     * @param {Float64Array} view
     * @param {Float64Array} out
     * @param {number} slot
     */
    measureFill(view, out, slot) {
        const n = this.capacity;
        const pos = this.positions;
        const params = this.params;
        const collapse = this.uniforms.uNearCull.value.x;
        const cap = this.uniforms.uSizeCap.value;
        const cx = view[VIEW_X];
        const cy = view[VIEW_X + 1];
        const cz = view[VIEW_X + 2];
        const invTanH = view[VIEW_INV_TAN_H];
        const invTanV = view[VIEW_INV_TAN_V];
        let sum = 0;
        for (let i = 0; i < n; i++) {
            if (this.life[i] <= 0) {
                continue;
            }
            const i3 = i * 3;
            const dx = pos[i3] - cx;
            const dy = pos[i3 + 1] - cy;
            const dz = pos[i3 + 2] - cz;
            const depth = -(dx * view[VIEW_BACK] + dy * view[VIEW_BACK + 1] + dz * view[VIEW_BACK + 2]);
            if (depth <= 0.05 || depth < collapse) {
                continue;
            }
            let size = params[i * 4];
            if (cap > 0 && size > cap * depth) {
                size = cap * depth;
            }
            const half = size * 0.5;
            const x = dx * view[VIEW_RIGHT] + dy * view[VIEW_RIGHT + 1] + dz * view[VIEW_RIGHT + 2];
            const y = dx * view[VIEW_UP] + dy * view[VIEW_UP + 1] + dz * view[VIEW_UP + 2];
            const sx = invTanH / depth;
            const sy = invTanV / depth;
            let x0 = (x - half) * sx;
            let x1 = (x + half) * sx;
            let y0 = (y - half) * sy;
            let y1 = (y + half) * sy;
            x0 = x0 < -1 ? -1 : x0;
            x1 = x1 > 1 ? 1 : x1;
            y0 = y0 < -1 ? -1 : y0;
            y1 = y1 > 1 ? 1 : y1;
            if (x1 > x0 && y1 > y0) {
                sum += (x1 - x0) * (y1 - y0) * 0.25;
            }
        }
        out[slot] = sum;
    }

    /**
     * Смяна на SOFT режима (депт текстура). Рядко: при setDepth, не по кадър.
     *
     * @param {THREE.Texture|null} texture
     */
    setDepthTexture(texture) {
        const material = this.mesh.material;
        if (this.uniforms.uDepth.value === texture) {
            return;
        }
        this.uniforms.uDepth.value = texture;
        const soft = texture !== null;
        if (soft !== ('SOFT' in material.defines)) {
            if (soft) {
                material.defines.SOFT = '';
            } else {
                delete material.defines.SOFT;
            }
            material.needsUpdate = true;
        }
    }

    /**
     * Switches the program text (a tier change across R). Rare, never per
     * frame; the warm-up after setQuality links the new one.
     *
     * @param {string} vertexShader
     * @param {string} fragmentShader
     */
    setProgram(vertexShader, fragmentShader) {
        const material = this.mesh.material;
        if (material.vertexShader !== vertexShader || material.fragmentShader !== fragmentShader) {
            material.vertexShader = vertexShader;
            material.fragmentShader = fragmentShader;
            material.needsUpdate = true;
        }
    }

    dispose() {
        this.mesh.geometry.dispose();
        this.mesh.material.dispose();
        this.mesh.dispose();
    }
}

/**
 * A float uniform with a class of its own: a `{ value }` literal shares a
 * map whose `value` is tagged (texture and colour uniforms), so a fractional
 * store into it boxes (rearLights.js FloatUniform).
 */
class FloatValue {
    /** @param {number} value */
    constructor(value) {
        this.value = value;
    }
}

// ─── Общи евристики за гумите (споделени със skidmarks.js) ───────────────────

/**
 * @typedef {object} TyreSignals
 * @property {number} speed |vForward|
 * @property {number} slip state.slip
 * @property {number} brake 0..1
 * @property {number} throttle 0..1
 * @property {number} gLong Изгладено надлъжно ускорение, m/s² (отрицателно при спиране)
 * @property {number} rear 0..1 — плъзгане/буксуване на задните гуми
 * @property {number} frontLock 0..1 — заключени предни
 * @property {number} understeer 0..1 — предните се плъзгат, задните държат
 * @property {number} inside −1|1 — локалният x на вътрешното колело в завоя
 * @property {boolean} hasOut Дали телеметрията на sim-v3 е налична
 */

/** @returns {TyreSignals & {_prevV: number}} */
export function createTyreSignals() {
    return {
        speed: 0,
        slip: 0,
        brake: 0,
        throttle: 0,
        gLong: 0,
        rear: 0,
        frontLock: 0,
        understeer: 0,
        inside: 1,
        hasOut: false,
        _prevV: 0,
    };
}

/**
 * Изчислява сигналите от sim-v3 телеметрията (state.out), а без нея — от
 * slip/input евристики. Праговете (brake>0.85, v>35, gLong<−30 за lock-up)
 * са същите, които sound.js ползва за lockLevel — визия и звук се
 * задействат заедно.
 *
 * @param {TyreSignals} sig
 * @param {number} dt
 * @param {{vForward: number, yawRate?: number, slip?: number}} state
 * @param {{brake?: number, throttle?: number}|null} input
 * @param {object|undefined} out sim.state.out
 * @returns {TyreSignals}
 */
export function updateTyreSignals(sig, dt, state, input, out) {
    const v = state.vForward ?? 0;
    const speed = Math.abs(v);
    sig.speed = speed;
    sig.slip = state.slip ?? 0;
    sig.brake = input?.brake ?? 0;
    sig.throttle = input?.throttle ?? 0;

    const rawLong = dt > 0 ? Math.max(-50, Math.min(50, (v - sig._prevV) / dt)) : 0;
    sig._prevV = v;
    sig.gLong += (rawLong - sig.gLong) * (1 - Math.exp(-6 * dt));

    const slipTerm = Math.min(1, Math.max(0, (sig.slip - 0.25) / 0.5));
    sig.hasOut = out !== undefined && out !== null;
    if (sig.hasOut) {
        const rhoR = out.rhoR ?? 0;
        const rhoF = out.rhoF ?? 0;
        sig.rear = Math.max(slipTerm, Math.min(1, Math.max(0, (rhoR - 0.85) / 0.15)), out.spin ?? 0, out.lockR ?? 0);
        sig.frontLock = out.lockF ?? 0;
        sig.understeer = rhoF > 0.97 && rhoR < 0.8 ? Math.min(1, (rhoF - 0.97) / 0.03) : 0;
    } else {
        sig.rear = slipTerm;
        sig.frontLock = sig.brake > 0.85 && speed > 35 && sig.gLong < -30 ? 1 : 0;
        sig.understeer = 0;
    }

    // Вътрешното колело: обратно на страничното ускорение (виж updateCarRig —
    // кренът е навън, т.е. положителен yawRate·v ляга на +x → вътре е −x).
    const lateralAccel = (state.yawRate ?? 0) * v;
    if (Math.abs(lateralAccel) > 2) {
        sig.inside = lateralAccel > 0 ? -1 : 1;
    }
    return sig;
}

// ─── Емитер за една кола ─────────────────────────────────────────────────────

/** Резервни оси за емитер без rig (колата излага своите като rig.axles; skidmarks.js ползва същия резерв). */
export const DEFAULT_AXLES = Object.freeze({
    front: { z: 1.21, x: 0.7, radius: 0.34 },
    rear: { z: -1.83, x: 0.7, radius: 0.36 },
});

/** Съперници по-далеч от това от камерата не емитират (нищо не се вижда). */
const CULL_DISTANCE = 120;

/**
 * Цветове на праха по повърхност (линейни). По-тъмни от настилката: прахът е
 * сянката ѝ, осветен отгоре от шейдъра — със самия цвят на чакъла (0.73)
 * облакът излиза избелял.
 */
const DUST = Object.freeze({
    gravel: [0.6, 0.54, 0.38],
    grass: [0.4, 0.36, 0.25],
    sand: [0.78, 0.68, 0.48],
    asphalt: [0.45, 0.45, 0.45],
});

// CarEmitter.frame slots: the car's frame and this call's scalars, shared by
// the spawn helpers (no closures, no boxed arguments).
const FR_CX = 0;
const FR_CZ = 1;
const FR_FWDX = 2;
const FR_FWDZ = 3;
const FR_LATX = 4;
const FR_LATZ = 5;
const FR_HEIGHT = 6;
const FR_GRADIENT = 7;
const FR_BANK = 8;
const FR_LX = 9;
const FR_LZ = 10;
const FR_SPEED = 11;
const FR_DENSITY = 12;
const FR_DT = 13;
const FRAME_SIZE = 14;

// CarEmitter.living slots: the living (visualsV2) spawn accumulators.
const LV_MIST = 0;
const LV_OWN = 1;
/** Four slots: each wheel's stream while it runs wide. */
const LV_STREAM = 2;
/** Four slots: each wheel's dirt trail after it rejoins. */
const LV_TRAIL = 6;
const LIVING_SIZE = 10;

/** CarEmitter.hubs: [x, y, z, radius] per wheel in surfaceRule WHEEL_ORDER (fl, fr, rl, rr). */
const HUB_STRIDE = 4;

// #wheelPuff kinds.
const PUFF_EDGE = 0;
const PUFF_STREAM = 1;
const PUFF_TRAIL = 2;
const PUFF_DEBRIS = 3;

/** CL F7 wheel dust (rates per second). */
export const WHEEL_DUST = Object.freeze({
    /** Rising edge: dust puffs, plus stones on gravel or grass clumps. */
    edgePuffs: 10,
    edgeStones: 8,
    edgeClumps: 5,
    /** Asphalt run-off: a faint grey grit puff, no stones. */
    edgeGrit: 3,
    gritAlpha: 0.1,
    puffAlpha: 0.28,
    /** While wide: rate × min(2, v / streamSpeed) × density per off wheel, the rears × rearFactor. */
    stream: 26,
    streamSpeed: 40,
    rearFactor: 1.3,
    streamAlpha: 0.22,
    /** After rejoining: trail × dirt puffs per second while the tyre's dirt > trailMin. */
    trail: 7,
    trailMin: 0.08,
    trailSize: 0.35,
    trailAlpha: 0.12,
    minSpeed: 5,
});

/** CL F4 wet emission (per second, per car). */
export const WET_SPRAY = Object.freeze({
    /** Droplets: rate × min(1.5, v / 80); spawn 1.5·r up, rising 2–4 m/s. */
    droplets: 150,
    dropletAlpha: 0.3,
    /**
     * Mist: rate × smoothstep(from, to, v), close to v², from both rear tyres'
     * top-back and the diffuser. The wake carries a puff along at mistWake·v:
     * at 0.22 the puffs rushed at a follower's eye and flickered in every line
     * of sight. It climbs at up to mistClimb·v, is born mistHead seconds up
     * that climb (a slow car keeps a low spray) and spreads at up to
     * mistSpread m/s (a narrow plume of the same water hides the car ahead).
     */
    mist: 56,
    mistFrom: 18,
    mistTo: 90,
    mistWake: 0.65,
    mistClimb: 0.075,
    mistHead: 0.2,
    mistSpread: 3,
    /**
     * The player's own front-tyre mist (smoke pool): rate × min(1, v / ownSpeed),
     * flung off the tread's top at ownFling·v (world, ± ownFlingSpread).
     */
    ownMist: 10,
    ownSpeed: 40,
    ownAlpha: 0.07,
    ownFling: 1.0,
    ownFlingSpread: 0.1,
});

class CarEmitter {
    /**
     * @param {ParticleEffects} effects
     * @param {{axles?: object, descriptors?: object}|null} rig
     * @param {{ownCar?: boolean}} [options]  ownCar: the player's car (its own front-tyre mist, CL F4)
     */
    constructor(effects, rig, options = {}) {
        this.effects = effects;
        // Rig-ът, не rig.axles: car.js ПОДМЕНЯ обекта axles, когато GLB-то
        // пристигне (процедурната кола → P26 1.23/−1.66) — четем го при всеки emit.
        this.rig = rig;
        this.ownCar = options.ownCar === true;
        /** Ultra 1.6: a phone rival's emitter makes sparks, only as the rank-0 hero, and its plume of mist in the wet; nothing else. */
        this.sparksOnly = options.sparksOnly === true;
        /** Ultra M11, written by raceLife each frame: [hero weight 0..1, hero rank 0 | 1 | −1]. */
        this.hero = new Float64Array(2);
        this.hero[1] = -1;
        /** Ultra 1.7: the smoothed rate of plank sparks (per second), carEffects' night road glow. */
        this.sparkLevel = new Float64Array(1);
        /** Сигналите от последния emit() — skidmarks.js ги чете, не ги смята втори път. */
        this.sig = createTyreSignals();
        /** Ниво на lock-up-а отпред 0..1 за този кадър (телеметрия или евристика с таймер). */
        this.lock = 0;

        // Спаун акумулатори — темпото не зависи от кадровата честота.
        this.accum = { smoke: 0, lock: 0, scrub: 0, spark: 0, cluster: 0, dust: 0, debris: 0, spray: 0, wake: 0, scrape: 0 };
        this.lockTimer = 0;
        this.sparkBurst = 0;
        /** The next trickle spurt's chip count, and 1 while a spurt's chips spawn (the wide cone). */
        this.sparkClusterSize = 12;
        this.sparkWide = 0;
        this.wasBrakingHard = false;
        this.prevGradient = 0;
        this.hasGradient = false;
        this.vertCurv = 0;
        this.sideToggle = 1;

        /** The car's frame for the spawn helpers (FR_* slots). */
        this.frame = new Float64Array(FRAME_SIZE);
        /** Living spawn accumulators (LV_* slots). */
        this.living = new Float64Array(LIVING_SIZE);
        /** Hubs from rig.descriptors (or the axles), refreshed per call. */
        this.hubs = new Float64Array(4 * HUB_STRIDE);
        /** Each wheel's surface code last frame (surfaceRule SURFACE), −1 unknown: no edge. */
        this.wheelPrev = new Int8Array(4).fill(-1);
        /** Each wheel's last off-track surface code, for its trail's colour. */
        this.wheelKind = new Int8Array(4).fill(SURFACE.GRAVEL);
        /** The living paths' randomness (xorshift: no allocation). */
        this.rng = createRng();
        /** fillUnits' output: numbers are handed over in an array, never returned (a returned double is boxed where the call is not inlined). */
        this.units = new Float64Array(16);
    }

    /**
     * Ефектите на една кола за този кадър. Чете, не пише.
     *
     * @param {number} dt  The time in which the car moved to `state`: in a replay the replay's own (0.5×, 2×)
     * @param {{x: number, z: number, heading: number, vForward: number, yawRate?: number, slip?: number, out?: object}} state
     *        Интерполираното състояние (render) на колата
     * @param {{height: number, gradient?: number, bank?: number}} surface sim.surface
     * @param {{offSurface?: string|null, onKerb?: boolean}|null} sim Симулацията (или shim)
     * @param {{brake?: number, throttle?: number, steer?: number}|null} [input]
     * @param {object|undefined} [out] sim.state.out (по подразбиране state.out)
     */
    emit(dt, state, surface, sim, input = null, out = state.out) {
        const fx = this.effects;
        const sig = updateTyreSignals(this.sig, dt, state, input, out);
        const speed = sig.speed;
        const gradient = surface.gradient ?? 0;
        const bank = surface.bank ?? 0;

        // Вертикална кривина на пътя (1/m): производна на наклона по изминатия
        // път, изгладена — гърбиците и компресиите изкарват искри от планката.
        const ds = speed * dt;
        if (this.hasGradient && ds > 0.05) {
            const raw = (gradient - this.prevGradient) / ds;
            this.vertCurv += (raw - this.vertCurv) * (1 - Math.exp(-4 * dt));
        }
        this.prevGradient = gradient;
        this.hasGradient = true;
        this.lock = 0;

        if (dt <= 0) {
            return;
        }

        // Далечни съперници: нищо не се вижда — спестяваме fill и pool място.
        let lod = 1;
        if (fx.hasCamera) {
            const d2 = (state.x - fx.camPos.x) ** 2 + (state.z - fx.camPos.z) ** 2;
            // In the wet the car that the cameras follow keeps its water however far a TV lens stands: the plume began at 120 m, in the picture.
            if (d2 > CULL_DISTANCE * CULL_DISTANCE && !(this.ownCar && fx.wet && fx.visualsV2)) {
                return;
            }
            lod = d2 < 1600 ? 1 : 1 - 0.65 * Math.min(1, (Math.sqrt(d2) - 40) / (CULL_DISTANCE - 40));
            // Ultra 1.5: heroes keep their full density out to SPARKS_V2.heroReach.
            if (fx.sparksV2 !== null && this.hero[0] >= SPARKS_V2.heroMin && d2 < SPARKS_V2.heroReach * SPARKS_V2.heroReach) {
                lod = 1;
            }
        }
        const density = fx.density * lod;

        const sin = Math.sin(state.heading);
        const cos = Math.cos(state.heading);
        const fwdX = sin;
        const fwdZ = cos;
        const latX = cos;
        const latZ = -sin;
        const cx = state.x;
        const cz = state.z;
        const height = surface.height;
        const axles = this.rig?.axles ?? DEFAULT_AXLES;
        const offSurface = sim?.offSurface ?? null;
        const onKerb = sim?.onKerb === true;
        const night = fx.night;
        const smoke = fx.smoke;
        const sparks = fx.sparks;

        // Локални → световни; y по наклона на оста и банкинга. surface.height
        // е под ЦЕНТЪРА на колата: на Eau Rouge (18 %) асфалтът под задната ос
        // е 0.33 m по-ниско, а банкингът на Зандвоорт мести колелото с 0.2 m.
        // Знакът на банкинга: нормалата на трасето е (−dz, dx) = локалното −x,
        // а лентата слиза по нормалата (y −= lateral·bank) → +x се качва.
        //   x = cx + fwdX·lz + latX·lx, z = cz + fwdZ·lz + latZ·lx,
        //   y = height + lz·gradient + lx·bank
        // written out inline (no per-call closures), and kept in `frame` for
        // #spark and the living paths.
        const frame = this.frame;
        frame[FR_CX] = cx;
        frame[FR_CZ] = cz;
        frame[FR_FWDX] = fwdX;
        frame[FR_FWDZ] = fwdZ;
        frame[FR_LATX] = latX;
        frame[FR_LATZ] = latZ;
        frame[FR_HEIGHT] = height;
        frame[FR_GRADIENT] = gradient;
        frame[FR_BANK] = bank;
        frame[FR_SPEED] = speed;
        frame[FR_DENSITY] = density;
        frame[FR_DT] = dt;
        const sparksV2 = fx.sparks === fx.sparksV2;
        const wetTrack = fx.wet && offSurface === null;
        if (fx.visualsV2) {
            this.#plume(wetTrack);
        }
        if (this.sparksOnly) {
            // Ultra 1.6 (phones): only the rank-0 hero's sparks.
            if (sparksV2 && this.hero[1] === 0) {
                this.#sparksV2(sig, onKerb, out);
            }
            return;
        }

        // ── Дим от задните гуми (плъзгане/буксуване) ─────────────────────
        const rear = sig.rear;
        if (rear > 0.04 && speed > 6) {
            this.accum.smoke += dt * (45 + 45 * rear) * density;
            const size = 0.45 + 0.5 * rear;
            const alpha = (0.2 + 0.16 * rear) * (fx.wet ? 0.5 : 1);
            const grey = fx.wet ? 0.6 : 0.42;
            while (this.accum.smoke >= 1) {
                this.accum.smoke -= 1;
                this.sideToggle = -this.sideToggle;
                const lx = this.sideToggle * (axles.rear.x + 0.1);
                const lz = axles.rear.z - 0.2;
                const g = grey + Math.random() * 0.12;
                smoke.spawn(
                    cx + fwdX * lz + latX * lx + (Math.random() - 0.5) * 0.3,
                    height + lz * gradient + lx * bank + axles.rear.radius * 0.5,
                    cz + fwdZ * lz + latZ * lx + (Math.random() - 0.5) * 0.3,
                    (Math.random() - 0.5) * 1.5 - fwdX * speed * 0.12 + latX * this.sideToggle * 0.8,
                    0.8 + Math.random() * 0.8 + rear,
                    (Math.random() - 0.5) * 1.5 - fwdZ * speed * 0.12 + latZ * this.sideToggle * 0.8,
                    PRESET.smoke, size, alpha, g, g, g, Math.random() * 6.28, height
                );
            }
        } else {
            this.accum.smoke = 0;
        }

        // ── Lock-up на вътрешното предно колело ──────────────────────────
        // Без sim-v3 телеметрия lock-up-ът е евристика (спирачка + силно
        // отрицателно gLong) и трае 0.3-0.8 s; с lockF е непрекъснат.
        let lock = 0;
        if (sig.hasOut) {
            lock = sig.frontLock > 0.3 ? sig.frontLock : 0;
        } else {
            if (sig.frontLock > 0 && this.lockTimer <= 0 && !this.wasBrakingHard) {
                this.lockTimer = 0.3 + Math.random() * 0.5;
            }
            this.wasBrakingHard = sig.frontLock > 0;
            if (this.lockTimer > 0) {
                this.lockTimer -= dt;
                lock = sig.brake > 0.5 ? 1 : 0;
            }
        }
        this.lock = lock;
        if (lock > 0 && speed > 8) {
            this.accum.lock += dt * 80 * lock * density;
            const lx = sig.inside * (axles.front.x + 0.12);
            const lz = axles.front.z;
            while (this.accum.lock >= 1) {
                this.accum.lock -= 1;
                const w = 0.84 + Math.random() * 0.08;
                smoke.spawn(
                    cx + fwdX * lz + latX * lx + (Math.random() - 0.5) * 0.25,
                    height + lz * gradient + lx * bank + 0.15,
                    cz + fwdZ * lz + latZ * lx + (Math.random() - 0.5) * 0.25,
                    fwdX * speed * 0.08 + (Math.random() - 0.5) * 1.2 + latX * sig.inside * 0.6,
                    1.2 + Math.random() * 0.6,
                    fwdZ * speed * 0.08 + (Math.random() - 0.5) * 1.2 + latZ * sig.inside * 0.6,
                    PRESET.lockSmoke, 0.45, 0.32 * (fx.wet ? 0.5 : 1), w, w, w, Math.random() * 6.28, height
                );
            }
        } else {
            this.accum.lock = 0;
        }

        // ── Подзавиване: дребни сиви пуфове от двете предни ───────────────
        if (sig.understeer > 0.05 && speed > 10) {
            this.accum.scrub += dt * 30 * sig.understeer * density;
            while (this.accum.scrub >= 1) {
                this.accum.scrub -= 1;
                this.sideToggle = -this.sideToggle;
                const lx = this.sideToggle * (axles.front.x + 0.1);
                const lz = axles.front.z;
                const g = 0.5 + Math.random() * 0.1;
                smoke.spawn(
                    cx + fwdX * lz + latX * lx, height + lz * gradient + lx * bank + 0.12, cz + fwdZ * lz + latZ * lx,
                    (Math.random() - 0.5) * 1.0 - fwdX * speed * 0.1,
                    0.6 + Math.random() * 0.5,
                    (Math.random() - 0.5) * 1.0 - fwdZ * speed * 0.1,
                    PRESET.scrub, 0.3, 0.15, g, g, g, Math.random() * 6.28, height
                );
            }
        } else {
            this.accum.scrub = 0;
        }

        // ── Титаниеви искри от планката ──────────────────────────────────
        // Непрекъснато над 72 m/s (пружините са долу на пода), плюс при спиране
        // от висока скорост, компресии/гърбици и кербове над 62 m/s; ×6 burst
        // 0.3 s при натискане на спирачката от максимална скорост.
        // Ultra U2 (visualsV2, not on R): titanium chips, ×6 / ×3 bursts, the spawn budget.
        if (sparksV2) {
            this.#sparksV2(sig, onKerb, out);
        } else {
            let sparkRate = 0;
            if (speed > 72) {
                sparkRate = 10 + 40 * smoothstep(72, 90, speed);
            }
            if (speed > 62 && (sig.gLong < -22 || Math.abs(this.vertCurv) > 0.004 || onKerb)) {
                sparkRate = Math.max(sparkRate, 90 + 60 * smoothstep(62, 85, speed));
            }
            if (speed > 72 && sig.gLong < -25 && this.sparkBurst <= 0 && sig.brake > 0.5) {
                this.sparkBurst = 0.3;
            }
            if (this.sparkBurst > 0) {
                this.sparkBurst -= dt;
                sparkRate = Math.max(sparkRate, 60) * 6;
            }
            if (night) {
                sparkRate *= 1.5;
            }
            if (sparkRate > 0) {
                this.accum.spark += dt * sparkRate * density;
                while (this.accum.spark >= 1) {
                    this.accum.spark -= 1;
                    frame[FR_LX] = (Math.random() - 0.5) * 1.0;
                    frame[FR_LZ] = -1.2 + Math.random() * 2.2;
                    this.#spark();
                }
            } else {
                this.accum.spark = 0;
            }

            // ── Стъргане по стена (sim-v3 wallHit) ───────────────────────────
            const wall = out?.wallHit ?? null;
            if (wall !== null && wall !== undefined && speed > 4) {
                const nLocal = wall.nx * latX + wall.nz * latZ;
                const side = nLocal > 0 ? -1 : 1;
                this.accum.scrape += dt * 140 * Math.min(1, 0.4 + wall.impulse / 6) * density;
                while (this.accum.scrape >= 1) {
                    this.accum.scrape -= 1;
                    frame[FR_LX] = side * 0.95;
                    frame[FR_LZ] = -1.5 + Math.random() * 3;
                    this.#spark();
                }
            } else {
                this.accum.scrape = 0;
            }
        }

        // ── Прах и отломки по повърхност (4-те колела) ───────────────────
        if (offSurface !== null && offSurface !== 'asphalt' && speed > 5) {
            const surfaceKind = fx.terrainKind === 'sand' && offSurface === 'grass' ? 'sand' : offSurface;
            const colour = DUST[surfaceKind] ?? DUST.grass;
            this.accum.dust += dt * 40 * Math.min(2, speed / 40) * density;
            while (this.accum.dust >= 1) {
                this.accum.dust -= 1;
                const w = Math.floor(Math.random() * 4);
                const axle = w < 2 ? axles.rear : axles.front;
                const lx = (w & 1 ? 1 : -1) * axle.x;
                const lz = axle.z;
                const tint = 0.9 + Math.random() * 0.2;
                smoke.spawn(
                    cx + fwdX * lz + latX * lx, height + lz * gradient + lx * bank + 0.2, cz + fwdZ * lz + latZ * lx,
                    (Math.random() - 0.5) * 2 - fwdX * speed * 0.25 + latX * Math.sign(lx) * 1.2,
                    1.0 + Math.random() * 1.5,
                    (Math.random() - 0.5) * 2 - fwdZ * speed * 0.25 + latZ * Math.sign(lx) * 1.2,
                    PRESET.dust, 1.2, 0.22, colour[0] * tint, colour[1] * tint, colour[2] * tint, Math.random() * 6.28, height
                );
            }

            // Камъни (чакъл) или туфи (трева): твърди, отскачат, тумбят се.
            const debrisPreset = offSurface === 'gravel' ? PRESET.stone : PRESET.clump;
            const debrisRate = offSurface === 'gravel' ? 45 : 14;
            this.accum.debris += dt * debrisRate * Math.min(1.5, speed / 30) * density;
            while (this.accum.debris >= 1) {
                this.accum.debris -= 1;
                const lx = (Math.random() > 0.5 ? 1 : -1) * (axles.rear.x + (Math.random() - 0.5) * 0.4);
                const lz = axles.rear.z + 0.2;
                const tint = 0.85 + Math.random() * 0.3;
                const c = offSurface === 'gravel' ? DUST.gravel : GRASS_CLUMP;
                const ground = height + lz * gradient + lx * bank;
                smoke.spawn(
                    cx + fwdX * lz + latX * lx, ground + 0.1, cz + fwdZ * lz + latZ * lx,
                    (Math.random() - 0.5) * 4 - fwdX * speed * 0.35,
                    2 + Math.random() * 3.5,
                    (Math.random() - 0.5) * 4 - fwdZ * speed * 0.35,
                    debrisPreset, offSurface === 'gravel' ? 0.14 + Math.random() * 0.1 : 0.22 + Math.random() * 0.12,
                    1, c[0] * tint, c[1] * tint, c[2] * tint, Math.random() * 6.28, ground
                );
            }
        } else {
            this.accum.dust = 0;
            this.accum.debris = 0;
        }

        // ── Пясъчна диря по асфалта на пустинните писти ──────────────────
        if (fx.terrainKind === 'sand' && offSurface === null && speed > 40 && !fx.wet) {
            this.accum.wake += dt * 8 * density;
            while (this.accum.wake >= 1) {
                this.accum.wake -= 1;
                const lx = (Math.random() > 0.5 ? 1 : -1) * axles.rear.x;
                const lz = axles.rear.z - 0.5;
                smoke.spawn(
                    cx + fwdX * lz + latX * lx, height + lz * gradient + lx * bank + 0.1, cz + fwdZ * lz + latZ * lx,
                    (Math.random() - 0.5) * 1.0, 0.3 + Math.random() * 0.4, (Math.random() - 0.5) * 1.0,
                    PRESET.wake, 1.0, 0.06, DUST.sand[0], DUST.sand[1], DUST.sand[2], Math.random() * 6.28, height
                );
            }
        } else {
            this.accum.wake = 0;
        }

        // ── Спрей в дъжд (weather-wet: setWet) ───────────────────────────
        const spray = fx.spray;
        if (spray !== null && wetTrack && speed > 20) {
            if (fx.visualsV2) {
                this.#loadHubs();
                if (spray.airX !== null) {
                    this.#dropletsV2();
                } else {
                    this.#droplets();
                }
            } else {
                this.accum.spray += dt * 220 * Math.min(1.5, speed / 80) * density;
                while (this.accum.spray >= 1) {
                    this.accum.spray -= 1;
                    const rearWheel = Math.random() < 0.75;
                    const axle = rearWheel ? axles.rear : axles.front;
                    const lx = (Math.random() > 0.5 ? 1 : -1) * axle.x;
                    const lz = axle.z - 0.3;
                    spray.spawn(
                        cx + fwdX * lz + latX * lx + (Math.random() - 0.5) * 0.2,
                        height + lz * gradient + lx * bank + 0.1,
                        cz + fwdZ * lz + latZ * lx + (Math.random() - 0.5) * 0.2,
                        (Math.random() - 0.5) * 3 - fwdX * speed * 0.5 + latX * Math.sign(lx) * 1.5,
                        1.0 + Math.random() * 2.0,
                        (Math.random() - 0.5) * 3 - fwdZ * speed * 0.5 + latZ * Math.sign(lx) * 1.5,
                        PRESET.spray, 0.25, 0.25, 0.85, 0.88, 0.92, 0, height
                    );
                }
            }
        } else {
            this.accum.spray = 0;
        }

        // ── Living cockpit (visualsV2): the own front-tyre mist ──────────
        if (fx.visualsV2) {
            const living = this.living;
            if (this.ownCar && wetTrack && speed > 20) {
                this.#loadHubs();
                living[LV_OWN] += dt * WET_SPRAY.ownMist * Math.min(1, speed / WET_SPRAY.ownSpeed) * fx.density;
                this.#ownMist();
            } else {
                living[LV_OWN] = 0;
            }
        }
    }

    /**
     * Dust from the wheels while the car runs wide (living cockpit CL F7):
     * the centre is on track (sim.offSurface === null) while a wheel is not.
     * Rising edge per wheel: dust puffs plus stones (gravel) or grass clumps
     * flicked off the tyre's top; while wide, a stream behind each off wheel
     * (the rears more); after rejoining, a trail while the tyre is dirty. On
     * asphalt run-off only a faint grey grit. The centre-off path in emit()
     * stays untouched, and this one emits nothing while the centre is off,
     * so nothing doubles: the centre's verdict is probe.counts[1], which
     * raceWear sets to the sim's own (surfaceRule applySimCentre), the one
     * emit() reads. Runs only while visualsV2 is on (raceWear calls it).
     *
     * @param {import('./surfaceRule.js').WheelProbe} probe  Probed this frame; pose carries dt and speed
     * @param {Float64Array|null} [dirt]  Tyre dirt per wheel (carWear DIRT slots) for the trail
     * @param {number} [dirtOffset]
     */
    wheelSurface(probe, dirt = null, dirtOffset = 0) {
        const fx = this.effects;
        const pose = probe.pose;
        const dt = pose[POSE.DT];
        const surface = probe.surface;
        const prev = this.wheelPrev;
        if (!fx.visualsV2 || !(dt > 0)) {
            return;
        }
        const speedSigned = pose[POSE.SPEED];
        const speed = speedSigned < 0 ? -speedSigned : speedSigned;
        const centreOn = probe.counts[1] <= SURFACE.KERB;
        const living = this.living;
        if (this.sparksOnly) {
            // Ultra 1.6: a phone rival's emitter makes sparks and its plume, no dust.
            return;
        }

        let lod = 1;
        if (fx.hasCamera) {
            const dx = pose[POSE.X] - fx.camPos.x;
            const dz = pose[POSE.Z] - fx.camPos.z;
            const d2 = dx * dx + dz * dz;
            lod = d2 > CULL_DISTANCE * CULL_DISTANCE ? 0 : d2 < 1600 ? 1 : 1 - 0.65 * Math.min(1, (Math.sqrt(d2) - 40) / (CULL_DISTANCE - 40));
        }
        if (!centreOn || speed <= WHEEL_DUST.minSpeed || lod <= 0) {
            for (let w = 0; w < 4; w++) {
                // The centre-off path owns the dust; a wheel that stays off
                // after the centre rejoins is no new edge.
                prev[w] = surface[w];
                living[LV_STREAM + w] = 0;
                living[LV_TRAIL + w] = 0;
            }
            return;
        }

        const heading = pose[POSE.HEADING];
        const frame = this.frame;
        const sin = Math.sin(heading);
        const cos = Math.cos(heading);
        frame[FR_CX] = pose[POSE.X];
        frame[FR_CZ] = pose[POSE.Z];
        frame[FR_FWDX] = sin;
        frame[FR_FWDZ] = cos;
        frame[FR_LATX] = cos;
        frame[FR_LATZ] = -sin;
        frame[FR_HEIGHT] = pose[POSE.HEIGHT];
        frame[FR_GRADIENT] = pose[POSE.GRADIENT];
        frame[FR_BANK] = pose[POSE.BANK];
        frame[FR_SPEED] = speed;
        frame[FR_DENSITY] = fx.density * lod;
        this.#loadHubs();

        const density = frame[FR_DENSITY];
        const streamRate = WHEEL_DUST.stream * Math.min(2, speed / WHEEL_DUST.streamSpeed) * density;
        for (let w = 0; w < 4; w++) {
            const code = surface[w];
            const was = prev[w];
            prev[w] = code;
            if (code >= SURFACE.GRAVEL) {
                this.wheelKind[w] = code;
                living[LV_TRAIL + w] = 0;
                if (was === SURFACE.TRACK || was === SURFACE.KERB) {
                    this.#wheelEdge(w, code);
                }
                living[LV_STREAM + w] += dt * streamRate * (w >= 2 ? WHEEL_DUST.rearFactor : 1) * (code === SURFACE.ASPHALT ? 1 / 3 : 1);
                while (living[LV_STREAM + w] >= 1) {
                    living[LV_STREAM + w] -= 1;
                    this.#wheelPuff(w, code, PUFF_STREAM);
                }
            } else {
                living[LV_STREAM + w] = 0;
                const dirty = dirt !== null ? dirt[dirtOffset + w] : 0;
                if (dirty > WHEEL_DUST.trailMin) {
                    living[LV_TRAIL + w] += dt * WHEEL_DUST.trail * dirty * density;
                    while (living[LV_TRAIL + w] >= 1) {
                        living[LV_TRAIL + w] -= 1;
                        this.#wheelPuff(w, this.wheelKind[w], PUFF_TRAIL);
                    }
                } else {
                    living[LV_TRAIL + w] = 0;
                }
            }
        }
    }

    /** Forgets the wheels' surfaces (a teleport or a new session): the next frame fires no edge. */
    resetWheelSurface() {
        this.wheelPrev.fill(-1);
        for (let i = 0; i < LIVING_SIZE; i++) {
            this.living[i] = 0;
        }
    }

    /**
     * The four hubs from rig.descriptors.wheels (L3), else the axles.
     */
    #loadHubs() {
        const hubs = this.hubs;
        const wheels = this.rig !== null && this.rig.descriptors ? this.rig.descriptors.wheels : null;
        if (wheels) {
            for (let w = 0; w < 4; w++) {
                const wheel = wheelAt(wheels, w);
                const at = w * HUB_STRIDE;
                hubs[at] = wheel.hub[0];
                hubs[at + 1] = wheel.hub[1];
                hubs[at + 2] = wheel.hub[2];
                hubs[at + 3] = wheel.radius;
            }
            return;
        }
        const axles = this.rig?.axles ?? DEFAULT_AXLES;
        for (let w = 0; w < 4; w++) {
            const axle = w < 2 ? axles.front : axles.rear;
            const at = w * HUB_STRIDE;
            hubs[at] = (w & 1 ? -1 : 1) * axle.x;
            hubs[at + 1] = axle.radius;
            hubs[at + 2] = axle.z;
            hubs[at + 3] = axle.radius;
        }
    }

    /**
     * Living droplets (CL F4): 150/s × min(1.5, v/80), 75 % from the rears,
     * off the tyre's back at 1.5·r, rising 2–4 m/s, 0.55–0.85 s.
     */
    #droplets() {
        const u = this.units;
        const f = this.frame;
        const dt = f[FR_DT];
        const hubs = this.hubs;
        const speed = f[FR_SPEED];
        const pool = this.effects.spray;
        const s = pool.scratch;
        this.accum.spray += dt * WET_SPRAY.droplets * Math.min(1.5, speed / 80) * f[FR_DENSITY];
        while (this.accum.spray >= 1) {
            this.accum.spray -= 1;
            fillUnits(this.rng, u, 7);
            const w = (u[0] < 0.75 ? 2 : 0) + (u[1] > 0.5 ? 0 : 1);
            const at = w * HUB_STRIDE;
            const lx = hubs[at];
            const lz = hubs[at + 2] - 0.3;
            const out = lx < 0 ? -1 : 1;
            const ground = f[FR_HEIGHT] + lz * f[FR_GRADIENT] + lx * f[FR_BANK];
            s[SPAWN_X] = f[FR_CX] + f[FR_FWDX] * lz + f[FR_LATX] * lx + (u[2] - 0.5) * 0.2;
            s[SPAWN_Y] = ground + 1.5 * hubs[at + 3];
            s[SPAWN_Z] = f[FR_CZ] + f[FR_FWDZ] * lz + f[FR_LATZ] * lx + (u[3] - 0.5) * 0.2;
            s[SPAWN_VX] = (u[4] - 0.5) * 3 - f[FR_FWDX] * speed * 0.5 + f[FR_LATX] * out * 1.5;
            s[SPAWN_VY] = 2 + u[5] * 2;
            s[SPAWN_VZ] = (u[6] - 0.5) * 3 - f[FR_FWDZ] * speed * 0.5 + f[FR_LATZ] * out * 1.5;
            s[SPAWN_SIZE_M] = 0.25;
            s[SPAWN_ALPHA] = WET_SPRAY.dropletAlpha;
            s[SPAWN_R] = 0.85;
            s[SPAWN_G] = 0.88;
            s[SPAWN_B] = 0.92;
            s[SPAWN_ROT] = 0;
            s[SPAWN_GROUND] = ground;
            pool.spawnFrom(s, PRESET.sprayV2);
        }
    }

    /**
     * The plume of mist (CL F4): from both rear tyres' top-back (z = hub
     * − 0.35, y = 1.2·r) and the diffuser centre, carried along the road,
     * climbing and spreading as WET_SPRAY says. The player's own is not made
     * while its camera sits in front of it.
     *
     * @param {boolean} wetTrack
     */
    #plume(wetTrack) {
        const fx = this.effects;
        const u = this.units;
        const f = this.frame;
        const hubs = this.hubs;
        const living = this.living;
        const speed = f[FR_SPEED];
        if (!wetTrack || speed <= WET_SPRAY.mistFrom || (this.ownCar && fx.onboard)) {
            living[LV_MIST] = 0;
            return;
        }
        this.#loadHubs();
        // As many puffs on Low and Medium as on High, and for the car that the cameras follow at any distance: with fewer the water does not
        // stand. The fill governor holds a lighter quality to its own budget. A phone makes half as many (see their opacity below).
        const share = fx.lowPower ? fx.density : Math.min(1, 2 * fx.density);
        const lod = this.ownCar ? 1 : f[FR_DENSITY] / fx.density;
        living[LV_MIST] += f[FR_DT] * WET_SPRAY.mist * smoothstep(WET_SPRAY.mistFrom, WET_SPRAY.mistTo, speed) * share * lod * fx.mistGovernor[GOV_SCALE];
        const pool = fx.mist ?? fx.spray;
        const s = pool.scratch;
        while (living[LV_MIST] >= 1) {
            living[LV_MIST] -= 1;
            fillUnits(fx.rng, u, 6);
            const pick = u[0] * 3;
            let lx;
            let lz;
            let ly;
            let out;
            if (pick < 2) {
                const at = (pick < 1 ? 2 : 3) * HUB_STRIDE;
                lx = hubs[at];
                lz = hubs[at + 2] - 0.35;
                ly = 1.2 * hubs[at + 3];
                out = lx < 0 ? -1 : 1;
            } else {
                lx = 0;
                lz = (hubs[2 * HUB_STRIDE + 2] + hubs[3 * HUB_STRIDE + 2]) * 0.5 - 0.35;
                ly = 0.45;
                out = u[1] - 0.5;
            }
            const ground = f[FR_HEIGHT] + lz * f[FR_GRADIENT] + lx * f[FR_BANK];
            const along = speed * WET_SPRAY.mistWake;
            const up = speed * WET_SPRAY.mistClimb * u[2];
            out *= WET_SPRAY.mistSpread;
            s[SPAWN_X] = f[FR_CX] + f[FR_FWDX] * lz + f[FR_LATX] * lx;
            s[SPAWN_Y] = ground + ly + up * WET_SPRAY.mistHead;
            s[SPAWN_Z] = f[FR_CZ] + f[FR_FWDZ] * lz + f[FR_LATZ] * lx;
            s[SPAWN_VX] = f[FR_FWDX] * along + f[FR_LATX] * out;
            // The wake follows the road: carried along level, the water ran into a climb and hung over a descent. 0.9: the pool slows y half as
            // much as x and z, so the full slope would outrun the road.
            s[SPAWN_VY] = up + 0.9 * along * f[FR_GRADIENT];
            s[SPAWN_VZ] = f[FR_FWDZ] * along + f[FR_LATZ] * out;
            s[SPAWN_SIZE_M] = 1.4 + speed * 0.016 + u[3] * 0.6;
            // A phone makes half the puffs (its density), each twice as dense: the same water.
            s[SPAWN_ALPHA] = (0.07 + u[4] * 0.03) * (fx.lowPower ? 2 : 1);
            s[SPAWN_R] = MIST_COLOR[0];
            s[SPAWN_G] = MIST_COLOR[1];
            s[SPAWN_B] = MIST_COLOR[2];
            s[SPAWN_ROT] = u[5] * 6.28;
            s[SPAWN_GROUND] = ground;
            pool.spawnFrom(s, PRESET.mist);
        }
    }

    /**
     * The player's own front-tyre mist (CL F4, smoke pool, both tiers): off
     * the tread just above the front tyre's top (z = hub + 0.05,
     * y = 2·r + 0.05, just outboard), flung forward with the tread
     * (world forward·v·(0.9–1.1)) + 0.6 out + 0.8 up. It hangs over the tyre
     * for a moment, then the still air (the preset's drag) sweeps it back
     * past the cockpit's sides, and the smoke pool's near cull fades it as
     * it passes the eye (0.7–1.3 m). The first numbers (z = hub − 0.25,
     * forward·v·0.35) spawned it inside that fade, and it left the view
     * within a frame or two: onboard it never showed.
     */
    #ownMist() {
        const u = this.units;
        const f = this.frame;
        const hubs = this.hubs;
        const living = this.living;
        const speed = f[FR_SPEED];
        const pool = this.effects.smoke;
        const s = pool.scratch;
        while (living[LV_OWN] >= 1) {
            living[LV_OWN] -= 1;
            fillUnits(this.rng, u, 5);
            this.sideToggle = -this.sideToggle;
            const at = (this.sideToggle > 0 ? 0 : 1) * HUB_STRIDE;
            const hx = hubs[at];
            const out = hx < 0 ? -1 : 1;
            const lx = hx + out * 0.05;
            const lz = hubs[at + 2] + 0.05;
            const ground = f[FR_HEIGHT] + lz * f[FR_GRADIENT] + lx * f[FR_BANK];
            const fling = speed * (WET_SPRAY.ownFling + (u[4] - 0.5) * 2 * WET_SPRAY.ownFlingSpread);
            s[SPAWN_X] = f[FR_CX] + f[FR_FWDX] * lz + f[FR_LATX] * lx;
            s[SPAWN_Y] = ground + 2 * hubs[at + 3] + 0.05;
            s[SPAWN_Z] = f[FR_CZ] + f[FR_FWDZ] * lz + f[FR_LATZ] * lx;
            s[SPAWN_VX] = f[FR_FWDX] * fling + f[FR_LATX] * out * 0.6 + (u[0] - 0.5) * 0.4;
            s[SPAWN_VY] = 0.8 + (u[1] - 0.5) * 0.4;
            s[SPAWN_VZ] = f[FR_FWDZ] * fling + f[FR_LATZ] * out * 0.6 + (u[2] - 0.5) * 0.4;
            s[SPAWN_SIZE_M] = 0.35;
            s[SPAWN_ALPHA] = WET_SPRAY.ownAlpha;
            s[SPAWN_R] = MIST_COLOR[0];
            s[SPAWN_G] = MIST_COLOR[1];
            s[SPAWN_B] = MIST_COLOR[2];
            s[SPAWN_ROT] = u[3] * 6.28;
            s[SPAWN_GROUND] = ground;
            pool.spawnFrom(s, PRESET.ownMist);
        }
    }

    /**
     * A wheel's rising edge off the track: dust puffs and stones (gravel) or
     * grass clumps flicked off the tyre's top (forward·v·0.15–0.35, 2.5–4.5 up,
     * 1–2.5 out); on asphalt run-off a faint grey grit only. Every particle
     * goes through #wheelPuff, which the stream keeps hot: an edge is a rare
     * call, and a rarely called function runs unoptimised, boxing its maths.
     *
     * @param {number} w  Wheel (WHEEL_ORDER)
     * @param {number} code  Its SURFACE code
     */
    #wheelEdge(w, code) {
        const density = this.frame[FR_DENSITY];
        if (code === SURFACE.ASPHALT) {
            const grit = Math.round(WHEEL_DUST.edgeGrit * density);
            for (let i = 0; i < grit; i++) {
                this.#wheelPuff(w, code, PUFF_EDGE);
            }
            return;
        }
        const puffs = Math.round(WHEEL_DUST.edgePuffs * density);
        for (let i = 0; i < puffs; i++) {
            this.#wheelPuff(w, code, PUFF_EDGE);
        }
        const debris = Math.round((code === SURFACE.GRAVEL ? WHEEL_DUST.edgeStones : WHEEL_DUST.edgeClumps) * density);
        for (let i = 0; i < debris; i++) {
            this.#wheelPuff(w, code, PUFF_DEBRIS);
        }
    }

    /**
     * One particle off wheel `w`, by kind:
     *   PUFF_EDGE    an edge dust puff (0.45–0.7 m, alpha 0.28);
     *   PUFF_STREAM  the while-wide stream (−forward·v·0.18 + 1.2 out + 1–2 up);
     *   PUFF_TRAIL   the trail after rejoining (0.35 m, alpha 0.12);
     *   PUFF_DEBRIS  a stone (gravel) or grass clump flicked off the tyre's top.
     * Grey grit (alpha 0.1) instead of dust on asphalt run-off.
     *
     * @param {number} w
     * @param {number} code  The surface it comes from
     * @param {number} kind
     */
    #wheelPuff(w, code, kind) {
        const u = this.units;
        const f = this.frame;
        const hubs = this.hubs;
        const at = w * HUB_STRIDE;
        const radius = hubs[at + 3];
        const speed = f[FR_SPEED];
        const pool = this.effects.smoke;
        const s = pool.scratch;
        fillUnits(this.rng, u, 7);
        const out = hubs[at] < 0 ? -1 : 1;
        const asphalt = code === SURFACE.ASPHALT;
        const gravel = code === SURFACE.GRAVEL;
        const debris = kind === PUFF_DEBRIS;
        const colour = debris
            ? gravel ? DUST.gravel : GRASS_CLUMP
            : asphalt
                ? DUST.asphalt
                : gravel
                    ? DUST.gravel
                    : this.effects.terrainKind === 'sand' ? DUST.sand : DUST.grass;
        // Initialised: an uninitialised let merges undefined into the double
        // phi, and TurboFan then boxes every value stored into it.
        let lx = hubs[at];
        let lz = hubs[at + 2];
        let lift = 0.15;
        let along = 0;
        let side = 0;
        let up = 0;
        let size = 0;
        let alpha = 0;
        let tint = 0.9 + u[5] * 0.2;
        if (debris) {
            lx += (u[0] - 0.5) * 0.2;
            lz -= 0.3 * radius;
            lift = 1.9 * radius;
            along = speed * (0.15 + u[1] * 0.2);
            side = out * (1 + u[2] * 1.5);
            up = 2.5 + u[3] * 2;
            size = gravel ? 0.14 + u[4] * 0.1 : 0.22 + u[4] * 0.12;
            alpha = 1;
            tint = 0.85 + u[5] * 0.3;
        } else {
            lx += out * (u[0] * 0.1);
            lz -= (kind === PUFF_EDGE ? 0.1 : 0.8) * radius;
            if (kind === PUFF_EDGE) {
                along = -speed * 0.1;
                side = out * 0.6 + (u[1] - 0.5) * 1.2;
                up = 0.8 + u[2] * 0.8;
                size = 0.45 + u[3] * 0.25;
                alpha = WHEEL_DUST.puffAlpha;
            } else if (kind === PUFF_STREAM) {
                along = -speed * 0.18;
                side = out * 1.2 + (u[1] - 0.5) * 0.6;
                up = 1 + u[2];
                size = 0.45 + u[3] * 0.25;
                alpha = WHEEL_DUST.streamAlpha;
            } else {
                along = -speed * 0.12;
                side = out * 0.4 + (u[1] - 0.5) * 0.4;
                up = 0.3 + u[2] * 0.4;
                size = WHEEL_DUST.trailSize;
                alpha = WHEEL_DUST.trailAlpha;
            }
            if (asphalt) {
                alpha = WHEEL_DUST.gritAlpha;
            }
        }
        const ground = f[FR_HEIGHT] + lz * f[FR_GRADIENT] + lx * f[FR_BANK];
        s[SPAWN_X] = f[FR_CX] + f[FR_FWDX] * lz + f[FR_LATX] * lx;
        s[SPAWN_Y] = ground + lift;
        s[SPAWN_Z] = f[FR_CZ] + f[FR_FWDZ] * lz + f[FR_LATZ] * lx;
        s[SPAWN_VX] = f[FR_FWDX] * along + f[FR_LATX] * side;
        s[SPAWN_VY] = up;
        s[SPAWN_VZ] = f[FR_FWDZ] * along + f[FR_LATZ] * side;
        s[SPAWN_SIZE_M] = size;
        s[SPAWN_ALPHA] = alpha;
        s[SPAWN_R] = colour[0] * tint;
        s[SPAWN_G] = colour[1] * tint;
        s[SPAWN_B] = colour[2] * tint;
        s[SPAWN_ROT] = u[6] * 6.28;
        s[SPAWN_GROUND] = ground;
        pool.spawnFrom(s, debris ? (gravel ? PRESET.stone : PRESET.clump) : PRESET.wheelDust);
    }

    /**
     * Една искра от пода: назад по посоката на движение, леко встрани и нагоре,
     * HDR цвят (bloom-ва нощем), отскача от асфалта. Мястото е frame[FR_LX/LZ].
     */
    #spark() {
        const f = this.frame;
        const lx = f[FR_LX];
        const lz = f[FR_LZ];
        const speed = f[FR_SPEED];
        const fwdX = f[FR_FWDX];
        const fwdZ = f[FR_FWDZ];
        const latX = f[FR_LATX];
        const latZ = f[FR_LATZ];
        const y = f[FR_HEIGHT] + lz * f[FR_GRADIENT] + lx * f[FR_BANK];
        const back = speed * (0.8 + Math.random() * 0.15);
        const side = (Math.random() - 0.5) * 3;
        const heat = 0.8 + Math.random() * 0.4;
        this.effects.sparks.spawn(
            f[FR_CX] + fwdX * lz + latX * lx, y + 0.03, f[FR_CZ] + fwdZ * lz + latZ * lx,
            -fwdX * back + latX * side,
            0.3 + Math.random() * 2.2,
            -fwdZ * back + latZ * side,
            PRESET.spark, 0.035 + Math.random() * 0.02, 1,
            3.0 * heat, 1.8 * heat, 0.6 * heat, 0, y + 0.01
        );
    }

    /**
     * Ultra sparks (1.1, 1.5, 1.7): today's triggers and rates, the brake
     * burst ×6 for the player's car and heroes (×3 otherwise, halved under
     * flicker-safe); the player's plank chips are skipped onboard (they fly
     * behind the eye); past SPARKS_V2.budget of the pool only heroes spawn.
     * Keeps sparkLevel (the smoothed plank rate) for the road glow. Reads the
     * frame slots emit() filled.
     *
     * @param {TyreSignals} sig
     * @param {boolean} onKerb
     * @param {object|undefined} out
     */
    #sparksV2(sig, onKerb, out) {
        const fx = this.effects;
        const f = this.frame;
        const dt = f[FR_DT];
        const speed = f[FR_SPEED];
        const pool = fx.sparks;
        const hero = this.ownCar || this.hero[0] >= SPARKS_V2.heroMin;
        let trickle = 0;
        if (speed > 72) {
            // The plank grazing a straight: real sparks come at compressions, bumps, kerbs and heavy braking
            // (the bursts below), so the trickle is half today's, and a fifth in the wet (the cars run
            // higher; step 6: a stream of orange dots on every straight, rain included). It spawns as
            // spurts of SPARKS_V2.cluster chips at the same mean count, in a wide cone: one chip at a
            // time flew down the chase camera's axis as 1–4 pale dots, embers, not sparks (step 6 r2).
            let t = (speed - 72) / 18;
            t = t > 1 ? 1 : t;
            trickle = (5 + 20 * t * t * (3 - 2 * t)) * (fx.wet ? 0.2 : 1);
        }
        let rate = 0;
        if (speed > 62 && (sig.gLong < -22 || this.vertCurv > 0.004 || this.vertCurv < -0.004 || onKerb)) {
            let t = (speed - 62) / 23;
            t = t > 1 ? 1 : t;
            rate = 90 + 60 * t * t * (3 - 2 * t);
        }
        if (speed > 72 && sig.gLong < -25 && this.sparkBurst <= 0 && sig.brake > 0.5) {
            this.sparkBurst = 0.3;
        }
        if (this.sparkBurst > 0) {
            this.sparkBurst -= dt;
            rate = (rate > 60 ? rate : 60) * (hero ? SPARKS_V2.heroBurst : SPARKS_V2.burst) * (fx.flickerSafe ? 0.5 : 1);
        }
        if (fx.night) {
            rate *= 1.5;
            trickle *= 1.5;
        }
        const level = rate > trickle ? rate : trickle;
        this.sparkLevel[0] += (level - this.sparkLevel[0]) * (1 - Math.exp(-dt / SPARKS_V2.rateTau));
        const full = pool.alive + pool.spawnedSince > SPARKS_V2.budget * pool.capacity && !hero;
        const density = f[FR_DENSITY] * (this.sparksOnly ? SPARKS_V2.phoneDensity : 1);
        if (level > 0 && rate <= 0 && !full && !(this.ownCar && fx.onboard)) {
            // The trickle's spurt: every chip from one spot of the plank, in the wide cone.
            this.accum.cluster += dt * trickle * density;
            const n = this.sparkClusterSize;
            if (this.accum.cluster >= n) {
                this.accum.cluster -= n;
                fillUnits(this.rng, this.units, 3);
                const u = this.units;
                f[FR_LX] = (u[1] - 0.5) * 0.7;
                f[FR_LZ] = -1.4 + 0.8 * u[2];
                this.sparkClusterSize = SPARKS_V2.clusterMin + Math.floor(u[0] * (SPARKS_V2.clusterMax - SPARKS_V2.clusterMin + 1));
                this.sparkWide = 1;
                for (let c = 0; c < n; c++) {
                    this.#sparkV2();
                }
                this.sparkWide = 0;
            }
        }
        if (rate > 0 && !full && !(this.ownCar && fx.onboard)) {
            this.accum.spark += dt * rate * density;
            const kerb = out && typeof out.kerbSide === 'number' ? out.kerbSide : 0;
            while (this.accum.spark >= 1) {
                this.accum.spark -= 1;
                fillUnits(this.rng, this.units, 3);
                const u = this.units;
                if (onKerb && u[0] < 0.1) {
                    // The floor edge on the kerb.
                    f[FR_LX] = (kerb !== 0 ? kerb : u[1] < 0.5 ? -1 : 1) * 0.75;
                    f[FR_LZ] = -1.4 + 2.3 * u[2];
                } else {
                    f[FR_LX] = (u[1] - 0.5) * 0.7;
                    f[FR_LZ] = u[0] < 0.64 ? -1.4 + 0.8 * u[2] : -0.6 + 1.5 * u[2];
                }
                this.#sparkV2();
            }
        } else {
            this.accum.spark = 0;
        }

        const wall = out ? out.wallHit : null;
        if (wall !== null && wall !== undefined && speed > 4 && !full) {
            const nLocal = wall.nx * f[FR_LATX] + wall.nz * f[FR_LATZ];
            const impulse = 0.4 + wall.impulse / 6;
            this.accum.scrape += dt * 140 * (impulse < 1 ? impulse : 1) * density;
            while (this.accum.scrape >= 1) {
                this.accum.scrape -= 1;
                fillUnits(this.rng, this.units, 1);
                f[FR_LX] = nLocal > 0 ? -0.95 : 0.95;
                f[FR_LZ] = -1.5 + this.units[0] * 3;
                this.#sparkV2();
            }
        } else {
            this.accum.scrape = 0;
        }
    }

    /**
     * One titanium chip (ultra 1.1) at frame[FR_LX, FR_LZ]: world velocity
     * fwd·v·U(0.45, 0.80) + lat·N(0, 1.5) + up·U(0.3, 2.5) (a trickle
     * spurt's, sparkWide: lat·N(0, 5.5) + up·U(1, 5), so its chips cross the
     * chase view and streak), its air target fwd·v·0.45 + up·U(1.5, 4) (the
     * diffuser's upwash), heat 0.8–1.2.
     */
    #sparkV2() {
        const f = this.frame;
        const u = this.units;
        const pool = this.effects.sparks;
        const s = pool.scratch;
        fillUnits(this.rng, u, 8);
        const lx = f[FR_LX];
        const lz = f[FR_LZ];
        const speed = f[FR_SPEED];
        const y = f[FR_HEIGHT] + lz * f[FR_GRADIENT] + lx * f[FR_BANK];
        const along = speed * (0.45 + 0.35 * u[0]);
        // Three uniforms summed: mean 1.5, σ 0.5; × 3 → N(0, 1.5), a spurt's × 11 → N(0, 5.5).
        const wide = this.sparkWide;
        const side = (u[1] + u[2] + u[3] - 1.5) * (3 + 8 * wide);
        const heat = 0.8 + 0.4 * u[5];
        s[SPAWN_X] = f[FR_CX] + f[FR_FWDX] * lz + f[FR_LATX] * lx;
        s[SPAWN_Y] = y + 0.03;
        s[SPAWN_Z] = f[FR_CZ] + f[FR_FWDZ] * lz + f[FR_LATZ] * lx;
        s[SPAWN_VX] = f[FR_FWDX] * along + f[FR_LATX] * side;
        s[SPAWN_VY] = 0.3 + 0.7 * wide + (2.2 + 1.8 * wide) * u[4];
        s[SPAWN_VZ] = f[FR_FWDZ] * along + f[FR_LATZ] * side;
        s[SPAWN_AX] = f[FR_FWDX] * speed * 0.45;
        s[SPAWN_AY] = 1.5 + 2.5 * u[6];
        s[SPAWN_AZ] = f[FR_FWDZ] * speed * 0.45;
        s[SPAWN_SIZE_M] = 0.035 + 0.02 * u[7];
        s[SPAWN_ALPHA] = 1;
        s[SPAWN_R] = 3 * heat;
        s[SPAWN_G] = 1.8 * heat;
        s[SPAWN_B] = 0.6 * heat;
        s[SPAWN_ROT] = 0;
        s[SPAWN_GROUND] = y + 0.01;
        s[SPAWN_BURST] = 1;
        pool.spawnFrom(s, PRESET.sparkV2);
    }

    /**
     * Ultra wet droplets (6.1) into the streak spray pool: 180/s·(v/80)^1.3
     * blended in by the hero weight (the player's car counts as one in
     * chase), 90/s·min(1.5, v/80) otherwise; none for the player's car
     * onboard. Behind a tyre (75% the rears) at hub z − 0.9 r, 0.1–0.5 m up;
     * world velocity fwd·v·U(0.25, 0.55) + up·U(3, 7) + out·U(0.5, 2), air
     * target fwd·v·0.45 + up·U(1.5, 4).
     */
    #dropletsV2() {
        const fx = this.effects;
        const f = this.frame;
        const u = this.units;
        const hubs = this.hubs;
        const pool = fx.spray;
        const s = pool.scratch;
        const dt = f[FR_DT];
        const speed = f[FR_SPEED];
        if (this.ownCar && fx.onboard) {
            this.accum.spray = 0;
            return;
        }
        const weight = this.ownCar ? 1 : this.hero[0];
        const other = SPRAY_V2.other * (speed / 80 < 1.5 ? speed / 80 : 1.5);
        const hero = SPRAY_V2.hero * Math.pow(speed / 80, SPRAY_V2.heroExponent);
        this.accum.spray += dt * (other + (hero - other) * weight) * f[FR_DENSITY];
        while (this.accum.spray >= 1) {
            this.accum.spray -= 1;
            fillUnits(this.rng, u, 10);
            const w = (u[0] < 0.75 ? 2 : 0) + (u[1] > 0.5 ? 0 : 1);
            const at = w * HUB_STRIDE;
            const radius = hubs[at + 3];
            const lx = hubs[at];
            const lz = hubs[at + 2] - 0.9 * radius;
            const out = lx < 0 ? -1 : 1;
            const ground = f[FR_HEIGHT] + lz * f[FR_GRADIENT] + lx * f[FR_BANK];
            const along = speed * (0.25 + 0.3 * u[2]);
            const lateral = out * (0.5 + 1.5 * u[3]);
            s[SPAWN_X] = f[FR_CX] + f[FR_FWDX] * lz + f[FR_LATX] * lx + (u[4] - 0.5) * 0.2;
            s[SPAWN_Y] = ground + 0.1 + 0.4 * u[5];
            s[SPAWN_Z] = f[FR_CZ] + f[FR_FWDZ] * lz + f[FR_LATZ] * lx + (u[6] - 0.5) * 0.2;
            s[SPAWN_VX] = f[FR_FWDX] * along + f[FR_LATX] * lateral;
            s[SPAWN_VY] = 3 + 4 * u[7];
            s[SPAWN_VZ] = f[FR_FWDZ] * along + f[FR_LATZ] * lateral;
            s[SPAWN_AX] = f[FR_FWDX] * speed * 0.45;
            s[SPAWN_AY] = 1.5 + 2.5 * u[8];
            s[SPAWN_AZ] = f[FR_FWDZ] * speed * 0.45;
            s[SPAWN_SIZE_M] = 0.25;
            s[SPAWN_ALPHA] = WET_SPRAY.dropletAlpha;
            s[SPAWN_R] = 0.85;
            s[SPAWN_G] = 0.88;
            s[SPAWN_B] = 0.92;
            s[SPAWN_ROT] = 0;
            s[SPAWN_GROUND] = ground;
            s[SPAWN_BURST] = 0;
            pool.spawnFrom(s, PRESET.sprayStreak);
        }
    }
}

// ─── Фасада ──────────────────────────────────────────────────────────────────

/** Доля на слънчевия цвят/интензитет, която стига до пуфа (иначе прегаря). */
const SUN_TO_PARTICLE = 0.45;

/**
 * The spray pool's capacity: 768 × capacityScale with visualsV2 on desktop
 * (six cars' 0.55–0.85 s droplets at 92 m/s turn it over in ~0.74 s), else
 * today's 512 × capacityScale (phones: the player's droplets and every car's plume).
 *
 * @param {ParticleEffects} effects
 * @returns {number}
 */
function sprayCapacity(effects) {
    const base = effects.visualsV2 && !effects.lowPower ? POOL_CAPACITY.sprayV2 : POOL_CAPACITY.spray;
    return Math.round(base * effects.capacityScale);
}

/**
 * @param {ParticlePool} pool
 * @param {ReadonlyArray<number>|null} range  [collapse below, fade in up to], null = off
 */
function setNearCull(pool, range) {
    pool.uniforms.uNearCull.value.set(range ? range[0] : 0, range ? range[1] : 0);
}

export class ParticleEffects {
    /**
     * @param {THREE.Scene} scene
     * @param {{lowPower?: boolean, quality?: {particles?: number}, circuit?: object,
     *          sunDir?: THREE.Vector3, sunColor?: THREE.Color|number, sunIntensity?: number,
     *          visualsV2?: boolean, renderTier?: object|string|null}} [options]
     *   visualsV2 — the living cockpit's wet and wheel-dust paths (L4); raceWear
     *   also switches it on through setVisualsV2. With it, off the rescue
     *   tier, the ultra sparks, streaked droplets and the lit mist (setTier;
     *   until Game calls it the tier follows the live `quality` object).
     */
    constructor(scene, options = {}) {
        this.scene = scene;
        this.lowPower = options.lowPower === true;
        this.visualsV2 = options.visualsV2 === true;
        /** The quality object Game mutates in place, and the tier Game resolved (setTier; null: from `quality`). */
        this.quality = options.quality ?? null;
        this.renderTier = options.renderTier ?? null;
        /** The quality fields the tier depends on, as last seen (update() re-syncs the pools on a change). */
        this.tierKey = '';
        this.flickerSafe = false;
        /** The player's camera is onboard: its own plank sparks and droplets are skipped. */
        this.onboard = false;
        /** setCameraMotion: vx, vy, vz (m/s), the cut serial, the shutter (s). */
        this.cameraMotion = new Float64Array(5);
        this.lastCut = 0;
        /** Shared by the streak programs (ultra 1.2) and the V2 spark pool. */
        this.streakUniforms = {
            uCamVel: { value: new THREE.Vector3() },
            uExposure: new FloatValue(1 / 240),
            uMaxStreakPx: new FloatValue(216),
            uFrame: new FloatValue(0),
            uAlphaGain: new FloatValue(1),
        };
        /** The lit mist's (ultra 6.2), shared by reference. */
        this.mistUniforms = {
            uSunWorld: { value: null },
            uRearLights: { value: new Float32Array(16) },
            uRainRed: { value: new THREE.Vector3(...MIST_SCATTER_RED) },
            uMistSun: new FloatValue(MIST_SUN_GAIN),
        };
        /** The ultra spark pool (built the first time the tier allows it); sparksLegacy is today's. */
        this.sparksV2 = null;
        // Desktop wet mist (visualsV2): created with the spray pool in setWet(true).
        this.mist = null;
        /** The plumes' randomness (xorshift: no allocation), beside the emitters' own, whose streams stay as they were. */
        this.rng = createRng();
        /** The camera for the fill guard (VIEW_* slots), set by update(dt, camera). */
        this.view = new Float64Array(VIEW_SIZE);
        this.hasView = false;
        /** The mist's fill governor (GOV_* slots): its rate scale, that scale over a mist life, the measured layers. */
        this.mistGovernor = new Float64Array(GOV_SIZE);
        this.mistGovernor[GOV_SCALE] = 1;
        this.mistGovernor[GOV_SCALE_AVG] = 1;
        const particles = options.quality?.particles ?? (this.lowPower ? 0.5 : 1);
        this.setDensity(particles, 1);
        this.capacityScale = Math.max(0.5, Math.min(1, particles));

        const circuit = options.circuit ?? null;
        const look = circuit?.look ?? {};
        this.night = circuit?.atmosphere?.night === true;
        this.terrainKind = look.terrain?.kind ?? (circuit?.dust === 'sand' ? 'sand' : 'grass');
        this.wet = false;
        this.hasCamera = false;
        this.camPos = new THREE.Vector3();
        this.sunDir = new THREE.Vector3(0, 1, 0);
        this.mistUniforms.uSunWorld.value = this.sunDir;
        this.depthSource = null;

        this.sheet = buildSpriteSheet();
        const cap = (n) => Math.round(n * this.capacityScale);
        this.smoke = new ParticlePool(cap(POOL_CAPACITY.smoke), this.sheet, {
            blending: THREE.NormalBlending,
            unlit: false,
            additive: false,
            uploadsVelocity: false,
        });
        this.sparks = new ParticlePool(cap(POOL_CAPACITY.sparks), this.sheet, {
            blending: THREE.AdditiveBlending,
            unlit: true,
            additive: true,
            uploadsVelocity: true,
        });
        this.sparksLegacy = this.sparks;
        // Спреят се създава лениво при setWet(true): сух ден не плаща буфера.
        this.spray = null;
        this.pools = [this.smoke, this.sparks];

        for (const pool of this.pools) {
            pool.mesh.onBeforeRender = this.#beforeRender;
            scene.add(pool.mesh);
        }

        this.setSun(options.sunDir ?? this.sunDir, options.sunColor ?? 0xfff2dc, options.sunIntensity ?? 2);
        this.setNight(this.night);
        const wind = look.wind ?? null;
        if (wind) {
            this.setWind(wind.x * (wind.speed ?? 1), wind.z * (wind.speed ?? 1));
        }

        this.emitters = [];
        this._legacyEmitter = null;
        this._legacySurface = { height: 0, gradient: 0, bank: 0 };
        this.#syncPools();
    }

    /**
     * The render tier (Game setQuality, before its warm-up): R keeps today's
     * programs and pools; M/H/U write the sparks' rigid alpha; H/U split
     * sparks into micro-bursts.
     *
     * @param {object|string|null} tier  A renderTier.js result or its letter
     */
    setTier(tier) {
        this.renderTier = tier ?? null;
        this.#syncPools();
    }

    /**
     * The camera's motion for the streaks (ultra 1.2, §5.8): onboard the
     * chassis velocity, elsewhere Δpos/dt; clamped to CAMERA_MOTION_MAX. On
     * a new cut serial the previous velocity is held. The shutter is the
     * particle shutter (cameraModel particleShutter), clamped to 1/240–1/30.
     * Game may instead write `cameraMotion` (no boxed arguments) and call
     * commitCameraMotion().
     *
     * @param {number} vx @param {number} vy @param {number} vz
     * @param {number} cut
     * @param {number} shutter
     */
    setCameraMotion(vx, vy, vz, cut, shutter) {
        const m = this.cameraMotion;
        m[0] = vx;
        m[1] = vy;
        m[2] = vz;
        m[3] = cut;
        m[4] = shutter;
        this.commitCameraMotion();
    }

    /** Applies `cameraMotion` (see setCameraMotion). */
    commitCameraMotion() {
        const m = this.cameraMotion;
        const u = this.streakUniforms;
        const shutter = m[4];
        u.uExposure.value = shutter > 1 / 240 ? (shutter < 1 / 30 ? shutter : 1 / 30) : 1 / 240;
        if (m[3] !== this.lastCut) {
            // A cut: the camera jumped; hold last frame's velocity.
            this.lastCut = m[3];
            return;
        }
        const speed = Math.sqrt(m[0] * m[0] + m[1] * m[1] + m[2] * m[2]);
        const scale = speed > CAMERA_MOTION_MAX ? CAMERA_MOTION_MAX / speed : 1;
        const v = u.uCamVel.value;
        v.x = m[0] * scale;
        v.y = m[1] * scale;
        v.z = m[2] * scale;
    }

    /** @param {boolean} onboard  The player's camera is in the cockpit */
    setOnboard(onboard) {
        this.onboard = onboard === true;
    }

    /**
     * „Без мигащи ефекти" (D10): spark bursts and micro-bursts halved.
     *
     * @param {boolean} value
     */
    setFlickerSafe(value) {
        this.flickerSafe = value === true;
        this.#syncPools();
    }

    /**
     * The mist's in-scatter lights (raceLife): 4 × (x, y, z, mean intensity), w 0 = none.
     *
     * @param {Float32Array|ArrayLike<number>} lights
     */
    setRearLights(lights) {
        const target = this.mistUniforms.uRearLights.value;
        for (let i = 0; i < 16; i++) {
            target[i] = lights[i];
        }
    }

    /** @returns {string} The tier letter now (setTier, else resolved from the live quality). */
    #tierLetter() {
        const tier = this.renderTier;
        if (typeof tier === 'string') {
            return tier;
        }
        if (tier !== null && typeof tier === 'object' && typeof tier.tier === 'string') {
            return tier.tier;
        }
        return resolveRenderTier({ lowPower: this.lowPower, quality: this.quality }).tier;
    }

    /** The quality fields the tier letter depends on. */
    #qualityKey() {
        const q = this.quality;
        return q === null ? '' : `${q.shadows}|${q.postFx}|${q.ao}`;
    }

    /**
     * Brings the pools to what the tier and the flag want: the ultra spark
     * pool or today's (swapped in and out of the scene, never rebuilt), the
     * spray pool at its capacity and kind (streaked droplets on desktop off
     * R), the mist's program, the sparks' rigid alpha (composer tiers) and
     * the micro-burst chance (H, U). Never per frame unless the tier moved.
     */
    #syncPools() {
        const tier = this.#tierLetter();
        this.tierKey = this.#qualityKey();
        const v2 = this.visualsV2 && tier !== 'R';
        if (v2 && this.sparksV2 === null) {
            this.sparksV2 = new ParticlePool(this.lowPower ? SPARKS_V2.phoneCapacity : SPARKS_V2.capacity, this.sheet, {
                blending: THREE.CustomBlending,
                unlit: true,
                additive: true,
                uploadsVelocity: true,
                airTargets: true,
                titanium: true,
                vertexShader: VERTEX_STREAK,
                fragmentShader: FRAGMENT_SPARK,
                uniforms: this.streakUniforms,
            });
            const material = this.sparksV2.mesh.material;
            material.blendSrc = THREE.OneFactor;
            material.blendDst = THREE.OneFactor;
            material.blendDstAlpha = THREE.OneFactor;
            this.sparksV2.wind = this.smoke.wind;
        }
        const sparks = v2 ? this.sparksV2 : this.sparksLegacy;
        if (sparks !== this.sparks) {
            this.#swapPool(this.sparks, sparks);
            this.sparks = sparks;
        }
        if (this.sparksV2 !== null) {
            const composer = tier === 'M' || tier === 'H' || tier === 'U';
            this.sparksV2.mesh.material.blendSrcAlpha = composer ? THREE.OneFactor : THREE.ZeroFactor;
            this.streakUniforms.uAlphaGain.value = composer ? SPARKS_V2.alphaGain : 1;
            this.sparksV2.airVars[0] = tier === 'H' || tier === 'U' ? SPARKS_V2.microChance * (this.flickerSafe ? 0.5 : 1) : 0;
        }
        const streaks = v2 && !this.lowPower;
        if (this.spray !== null && (this.spray.capacity !== sprayCapacity(this) || (this.spray.airX !== null) !== streaks)) {
            const old = this.spray;
            this.spray = this.#createWetPool(sprayCapacity(this), true, false, streaks);
            this.#removePool(old);
        }
        if (this.mist !== null) {
            this.mist.setProgram(v2 ? VERTEX_MIST : VERTEX, v2 ? FRAGMENT_MIST : FRAGMENT);
        }
        this.#applyNearCull();
    }

    /**
     * Puts `next` where `previous` was in the scene and the pool list; the
     * previous pool stays built (a later tier change swaps it back).
     */
    #swapPool(previous, next) {
        const index = this.pools.indexOf(previous);
        if (index >= 0) {
            this.pools[index] = next;
        } else {
            this.pools.push(next);
        }
        this.scene.remove(previous.mesh);
        next.mesh.onBeforeRender = this.#beforeRender;
        this.scene.add(next.mesh);
    }

    /**
     * Веднъж на рендер на всеки pool: пиксели/метър от реалната проекция и
     * буфер (FOV анимацията и governor-ът се отчитат сами), слънцето във
     * view space, депт текстурата за меките частици.
     *
     * @type {(renderer: THREE.WebGLRenderer, scene: THREE.Scene, camera: THREE.Camera, geometry: THREE.BufferGeometry, material: THREE.ShaderMaterial) => void}
     */
    #beforeRender = (renderer, scene, camera, geometry, material) => {
        const target = renderer.getRenderTarget();
        let width;
        let height;
        if (target !== null) {
            width = target.width;
            height = target.height;
        } else {
            renderer.getDrawingBufferSize(_v2);
            width = _v2.x;
            height = _v2.y;
        }
        const u = material.uniforms;
        u.uPixelScale.value = camera.projectionMatrix.elements[5] * height * 0.5;
        u.uResolution.value.set(width, height);
        this.streakUniforms.uMaxStreakPx.value = 0.2 * height;
        u.uNear.value = camera.near;
        u.uFar.value = camera.far;
        u.uSunView.value.copy(_sunView.copy(this.sunDir).transformDirection(camera.matrixWorldInverse));

        // Депт текстурата на composer-а се пресъздава при setQuality — getter
        // вместо референция държи връзката жива без втори integration point.
        const source = this.depthSource;
        const depth = typeof source === 'function' ? (source() ?? null) : source;
        for (const pool of this.pools) {
            if (pool.mesh.material === material) {
                pool.setDepthTexture(this.lowPower ? null : depth);
            }
        }
    };

    /**
     * Емитер за една кола. rig.axles (car-model) дава осите; без rig —
     * DEFAULT_AXLES. The living paths read rig.descriptors.
     *
     * @param {{axles?: object, descriptors?: object}|null} [rig]
     * @param {{ownCar?: boolean}} [options]  ownCar: the player's car (its own front-tyre mist, visualsV2 only)
     * @returns {CarEmitter}
     */
    createEmitter(rig = null, options = {}) {
        const emitter = new CarEmitter(this, rig, options);
        this.emitters.push(emitter);
        return emitter;
    }

    /**
     * The emitter created for `rig`, or null (raceWear finds the player's).
     *
     * @param {object} rig
     * @returns {CarEmitter|null}
     */
    emitterFor(rig) {
        for (let i = 0; i < this.emitters.length; i++) {
            if (this.emitters[i].rig === rig) {
                return this.emitters[i];
            }
        }
        return null;
    }

    /**
     * Switches the living cockpit paths (lead decision L4: features.game_visuals_v2).
     * raceWear calls it once when it is created, before any setWet; an
     * existing spray pool is rebuilt at the flag's size.
     *
     * @param {boolean} enabled
     */
    setVisualsV2(enabled) {
        const on = enabled === true;
        if (on === this.visualsV2) {
            return;
        }
        this.visualsV2 = on;
        if (this.wet) {
            this.#ensureMist();
        }
        this.#syncPools();
    }

    /**
     * @param {CarEmitter} emitter
     */
    removeEmitter(emitter) {
        const i = this.emitters.indexOf(emitter);
        if (i >= 0) {
            this.emitters.splice(i, 1);
        }
    }

    /**
     * Остаряване на всички pool-ове + позиция на камерата за LOD/cull. Веднъж
     * на кадър, СЛЕД emit() на всички коли.
     *
     * LEGACY (до интеграцията): update(dt, render, groundY, state, sim) —
     * старият еднокаров вход; емитира за играча през вътрешен емитер.
     *
     * @param {number} dt
     * @param {THREE.Camera|object|null} [camera]
     */
    update(dt, camera = null, groundY, state, sim) {
        if (groundY !== undefined) {
            // `camera` тук е render-обектът на играча (носи и полетата на state).
            this._legacyEmitter ??= this.createEmitter(null);
            this._legacySurface.height = groundY;
            this._legacyEmitter.emit(dt, camera, this._legacySurface, sim, null, state.out);
            this.tick(dt);
            return;
        }

        if (camera !== null && camera.isCamera === true) {
            camera.getWorldPosition(this.camPos);
            this.hasCamera = true;
            if (camera.isPerspectiveCamera === true) {
                this.#readView(camera);
            }
        }
        // Until Game drives setTier, a quality change (rescue in or out) re-syncs the pools here.
        if (this.renderTier === null && this.quality !== null && this.visualsV2
            && (this.quality.shadows === 'off') !== (this.tierKey.startsWith('off|'))) {
            this.#syncPools();
        }
        // Step-once (D9): the twinkle's frame number advances on frame paths only.
        const frame = this.streakUniforms.uFrame;
        frame.value = frame.value < 1023 ? frame.value + 1 : 0;
        this.tick(dt);
        if (this.wet && this.visualsV2) {
            this.#governMist(dt);
        }
    }

    /**
     * The camera's position, basis and projection for the fill guard
     * (getWorldPosition has just brought matrixWorld up to date).
     *
     * @param {THREE.PerspectiveCamera} camera
     */
    #readView(camera) {
        const view = this.view;
        const world = camera.matrixWorld.elements;
        const projection = camera.projectionMatrix.elements;
        view[VIEW_X] = this.camPos.x;
        view[VIEW_X + 1] = this.camPos.y;
        view[VIEW_X + 2] = this.camPos.z;
        for (let k = 0; k < 3; k++) {
            view[VIEW_RIGHT + k] = world[k];
            view[VIEW_UP + k] = world[4 + k];
            view[VIEW_BACK + k] = world[8 + k];
        }
        view[VIEW_INV_TAN_H] = projection[0];
        view[VIEW_INV_TAN_V] = projection[5];
        this.hasView = true;
    }

    /**
     * The mist's fill governor (MIST_FILL): measures the live mist's
     * full-screen layers and eases the mist rate toward the one that would
     * give budget × density. The fill per unit of rate is the measured fill
     * over the scale the live mist was spawned at (its life-averaged scale),
     * so the loop settles instead of chasing its own lag.
     *
     * @param {number} dt
     */
    #governMist(dt) {
        const gov = this.mistGovernor;
        if (!this.hasView || !(dt > 0)) {
            return;
        }
        (this.mist ?? this.spray).measureFill(this.view, gov, GOV_FILL);
        const fill = gov[GOV_FILL];
        const scale = gov[GOV_SCALE];
        const average = gov[GOV_SCALE_AVG];
        let target = 1;
        if (fill > 1e-4) {
            target = (MIST_FILL.budget * this.density * average) / fill;
            target = target > 1 ? 1 : target < MIST_FILL.minScale ? MIST_FILL.minScale : target;
        }
        const next = scale + (target - scale) * (1 - Math.exp(-dt / MIST_FILL.tau));
        gov[GOV_SCALE] = next;
        gov[GOV_SCALE_AVG] = average + (next - average) * (1 - Math.exp(-dt / MIST_FILL.lifeTau));
    }

    /**
     * Само остаряване, без нови спаунове — за ТВ реплея, където димът от
     * последния жив кадър трябва да догори, не да замръзне.
     *
     * @param {number} dt
     */
    tick(dt) {
        for (const pool of this.pools) {
            pool.update(dt);
        }
    }

    /**
     * Депт текстура за меки частици: THREE.DepthTexture, null (твърди) или
     * функция, връщаща текущата (composerTarget.depthTexture се пресъздава при
     * setQuality). На lowPower винаги твърди.
     *
     * @param {THREE.Texture|(() => THREE.Texture|null)|null} source
     */
    setDepth(source) {
        this.depthSource = source;
    }

    /**
     * Hands every pool the soft-particle depth now; onBeforeRender otherwise
     * does it on a pool's first draw, which switches its material to the SOFT
     * program right then. Game calls it before a warm-up's renderer.compile,
     * so the programs linked behind the loading screen are the ones the pools
     * draw with: before, the first smoke puff and the first spark of a race
     * each linked a program mid-race (≈ 210–220 ms frames on the Iris Plus,
     * INT R4 fix).
     */
    syncDepthTexture() {
        const source = this.depthSource;
        const depth = typeof source === 'function' ? (source() ?? null) : source;
        for (const pool of this.pools) {
            pool.setDepthTexture(this.lowPower ? null : depth);
        }
    }

    /**
     * For a warm-up's real frames (Game.#warmup): every pool draws, empty or
     * not, unculled. KHR_parallel_shader_compile reports a program linked
     * while ANGLE still builds its GPU code at the first draw, so the race's
     * first smoke puff and first spark each stalled the main thread
     * 150–190 ms on the Iris Plus (INT R4 fix); now that happens behind the
     * loading screen. An empty pool's instances carry alpha 0 and size 0, so
     * nothing shows. setWarmDraw(false) restores each pool.
     *
     * @param {boolean} on
     */
    setWarmDraw(on) {
        for (const pool of this.pools) {
            const mesh = pool.mesh;
            if (on && !pool.warmSaved) {
                pool.warmSaved = true;
                pool.warmVisible = mesh.visible;
                pool.warmCulled = mesh.frustumCulled;
                mesh.visible = true;
                mesh.frustumCulled = false;
            } else if (!on && pool.warmSaved) {
                pool.warmSaved = false;
                mesh.visible = pool.warmVisible;
                mesh.frustumCulled = pool.warmCulled;
            }
        }
    }

    /**
     * @param {THREE.Vector3} dirWorld Единичен вектор КЪМ слънцето
     * @param {THREE.Color|number} color
     * @param {number} [intensity]
     */
    setSun(dirWorld, color, intensity = 1) {
        this.sunDir.copy(dirWorld).normalize();
        for (const pool of this.pools) {
            pool.uniforms.uSunColor.value.set(color).multiplyScalar(intensity * SUN_TO_PARTICLE);
        }
    }

    /**
     * @param {THREE.Color|number} color
     * @param {number} [intensity]
     */
    setAmbient(color, intensity = 1) {
        for (const pool of this.pools) {
            pool.uniforms.uAmbient.value.set(color).multiplyScalar(intensity);
        }
    }

    /** @param {boolean} night */
    setNight(night) {
        this.night = night === true;
        if (this.night) {
            this.setAmbient(0x3a4460, 0.35);
        } else {
            this.setAmbient(0xc0c8d8, 0.4);
        }
    }

    /**
     * Мокра писта: спрей зад колите, по-блед дим. Създава spray pool-а лениво.
     *
     * @param {boolean} wet
     */
    setWet(wet) {
        this.wet = wet === true;
        if (this.wet && this.spray === null) {
            this.spray = this.#createWetPool(sprayCapacity(this), true, false, this.visualsV2 && !this.lowPower && this.#tierLetter() !== 'R');
        }
        if (this.wet) {
            this.#ensureMist();
        }
        this.#syncPools();
    }

    /**
     * A lit, normal-blended pool like the smoke one (same program), in the
     * scene, with the smoke's sun, ambient and wind, and its near cull.
     *
     * @param {number} capacity
     * @param {boolean} uploadsVelocity
     * @param {boolean} [velocityUnused]  Billboards only (the mist): aVel never goes to the GPU
     * @param {boolean} [streaks]  Ultra 6.1 droplets: air targets and the streak program
     * @param {boolean} [mist]  The mist pool: the lit-mist uniforms (and program off R)
     * @returns {ParticlePool}
     */
    #createWetPool(capacity, uploadsVelocity, velocityUnused = false, streaks = false, mist = false) {
        const litMist = mist && this.visualsV2 && this.#tierLetter() !== 'R';
        const pool = new ParticlePool(capacity, this.sheet, {
            blending: THREE.NormalBlending,
            unlit: false,
            additive: false,
            uploadsVelocity,
            velocityUnused,
            airTargets: streaks,
            vertexShader: streaks ? VERTEX_STREAK : litMist ? VERTEX_MIST : VERTEX,
            fragmentShader: litMist ? FRAGMENT_MIST : FRAGMENT,
            uniforms: streaks ? this.streakUniforms : mist ? this.mistUniforms : undefined,
        });
        pool.uniforms.uSunColor.value.copy(this.smoke.uniforms.uSunColor.value);
        pool.uniforms.uAmbient.value.copy(this.smoke.uniforms.uAmbient.value);
        pool.wind = this.smoke.wind;
        pool.mesh.onBeforeRender = this.#beforeRender;
        this.pools.push(pool);
        this.scene.add(pool.mesh);
        return pool;
    }

    /** @param {ParticlePool} pool */
    #removePool(pool) {
        const index = this.pools.indexOf(pool);
        if (index >= 0) {
            this.pools.splice(index, 1);
        }
        this.scene.remove(pool.mesh);
        pool.dispose();
    }

    /**
     * The desktop wet mist pool (visualsV2 only), created once. Its presets
     * are billboards (kind 0), so its velocities never go to the GPU.
     */
    #ensureMist() {
        if (this.mist === null && this.visualsV2 && !this.lowPower) {
            this.mist = this.#createWetPool(Math.round(POOL_CAPACITY.mist * this.capacityScale), false, true, false, true);
        }
    }

    /**
     * uNearCull and uSizeCap per pool: NEAR_CULL and SIZE_CAP with
     * visualsV2, else (0, 0) and 0 (today's quads).
     */
    #applyNearCull() {
        const on = this.visualsV2;
        setNearCull(this.smoke, on ? NEAR_CULL.smoke : null);
        this.smoke.uniforms.uSizeCap.value = on ? SIZE_CAP.smoke : 0;
        setNearCull(this.sparks, null);
        this.sparks.uniforms.uSizeCap.value = 0;
        if (this.spray !== null) {
            setNearCull(this.spray, on ? NEAR_CULL.spray : null);
            this.spray.uniforms.uSizeCap.value = on ? SIZE_CAP.spray : 0;
        }
        if (this.mist !== null) {
            setNearCull(this.mist, on ? NEAR_CULL.mist : null);
            this.mist.uniforms.uSizeCap.value = on ? SIZE_CAP.mist : 0;
        }
    }

    /**
     * Вятър (m/s, световни оси) — димът и прахът дрейфват с него.
     *
     * @param {number} x
     * @param {number} z
     */
    setWind(x, z) {
        // Половината скорост: пълният вятър отвява пуфа, преди да е пораснал.
        this.smoke.wind.x = x * 0.5;
        this.smoke.wind.z = z * 0.5;
        this.sparks.wind = this.smoke.wind;
        if (this.spray !== null) {
            this.spray.wind = this.smoke.wind;
        }
        if (this.mist !== null) {
            this.mist.wind = this.smoke.wind;
        }
    }

    /**
     * Множител на темпото на спауновете (quality.particles). Капацитетът е
     * фиксиран при създаване.
     *
     * @param {number} density  quality.particles
     * @param {number} [scale]  The phone ladder's lever on top of it (step 7 W5.5: 1 or 0.5, so the
     *   product may go under quality's 0.25); left out, the lever stays as it is
     */
    setDensity(density, scale = this.densityScale) {
        this.densityScale = scale;
        this.density = Math.max(0.25, Math.min(1.5, density)) * scale;
    }

    /**
     * LEGACY (до интеграцията): размерът вече е в метри и идва от проекцията.
     */
    setScale() {}

    /**
     * Взрив при контакт между коли: искри + прах.
     *
     * @param {number} x @param {number} y @param {number} z
     * @param {number} strength 0..1
     */
    burst(x, y, z, strength) {
        const count = Math.round((6 + strength * 14) * this.density);
        for (let i = 0; i < count; i++) {
            const heat = 0.8 + Math.random() * 0.4;
            this.sparks.spawn(
                x + (Math.random() - 0.5) * 1.2,
                y + Math.random() * 0.5,
                z + (Math.random() - 0.5) * 1.2,
                (Math.random() - 0.5) * 10,
                1 + Math.random() * 4,
                (Math.random() - 0.5) * 10,
                PRESET.spark, 0.04, 1, 3.0 * heat, 1.8 * heat, 0.6 * heat, 0, y - 0.4
            );
        }
        const puffs = Math.round((2 + strength * 4) * this.density);
        for (let i = 0; i < puffs; i++) {
            const g = 0.45 + Math.random() * 0.1;
            this.smoke.spawn(
                x + (Math.random() - 0.5) * 0.8, y, z + (Math.random() - 0.5) * 0.8,
                (Math.random() - 0.5) * 2, 0.8 + Math.random(), (Math.random() - 0.5) * 2,
                PRESET.scrub, 0.4, 0.2, g, g, g, Math.random() * 6.28, y - 0.4
            );
        }
    }

    /**
     * Насочени искри при удар в стена/кола: нормалата (nx, nz) сочи ОТ
     * препятствието към колата; искрите излитат по нея и назад.
     *
     * @param {number} x @param {number} y @param {number} z
     * @param {number} nx @param {number} nz
     * @param {number} strength 0..1
     */
    impactSparks(x, y, z, nx, nz, strength) {
        const count = Math.round((8 + strength * 24) * this.density);
        const tx = -nz;
        const tz = nx;
        for (let i = 0; i < count; i++) {
            const along = (Math.random() - 0.5) * 12;
            const out = 1 + Math.random() * 4 * strength;
            const heat = 0.8 + Math.random() * 0.4;
            this.sparks.spawn(
                x + tx * (Math.random() - 0.5) * 0.8,
                y + Math.random() * 0.3,
                z + tz * (Math.random() - 0.5) * 0.8,
                nx * out + tx * along,
                0.5 + Math.random() * 3,
                nz * out + tz * along,
                PRESET.spark, 0.04, 1, 3.0 * heat, 1.8 * heat, 0.6 * heat, 0, y - 0.3
            );
        }
    }

    /**
     * Конфети: залп от (x, y, z) — финал, рекорд, подиум. Пърхат надолу ~5 s.
     *
     * @param {number} x @param {number} y @param {number} z
     * @param {number} [strength] 0..1 (≈ 60·strength парчета)
     * @param {number} [spread] Хоризонтален радиус на залпа, m
     */
    confetti(x, y, z, strength = 1, spread = 2) {
        const count = Math.round(60 * strength * this.density);
        for (let i = 0; i < count; i++) {
            const c = CONFETTI_COLORS[Math.floor(Math.random() * CONFETTI_COLORS.length)];
            const ang = Math.random() * 6.28;
            const r = Math.random() * spread;
            this.smoke.spawn(
                x + Math.cos(ang) * r, y + Math.random() * 0.5, z + Math.sin(ang) * r,
                (Math.random() - 0.5) * 5, 2 + Math.random() * 6, (Math.random() - 0.5) * 5,
                PRESET.confetti, 0.12 + Math.random() * 0.06, 1, c[0], c[1], c[2], Math.random() * 6.28, y - 20
            );
        }
    }

    dispose() {
        for (const pool of this.pools) {
            this.scene.remove(pool.mesh);
            pool.dispose();
        }
        // The spark pool not in use (today's, or the ultra one) is not in `pools`.
        for (const pool of [this.sparksLegacy, this.sparksV2]) {
            if (pool !== null && pool !== this.sparks) {
                pool.dispose();
            }
        }
        this.pools.length = 0;
        this.emitters.length = 0;
        this.sheet.dispose();
    }
}
