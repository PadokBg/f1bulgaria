/**
 * The horizon: ridges, woods, a skyline or dunes on a ring round the camera,
 * and at night a low glow behind them. It gives a place its character (Spa is
 * a valley between hills, Baku a city) and covers the edge of the land and the
 * straight line where flat ground meets the sky.
 *
 * - The ring follows the camera, with a little parallax (DRIFT). Built round
 *   the lap, its far side stood 2.3–3.9 km away, behind the camera's 2,200 m
 *   far plane: up to 44 % of it was cut out, exactly straight ahead.
 * - No layer takes the scene's fog. At these distances that fog is complete
 *   and painted the ridges as one pale wall. A layer carries its own share of
 *   haze in the vertex colours, and the material's colour is the fog's horizon
 *   as it is drawn now (atmosphere.js FOG_UNIFORMS), so the ring follows the
 *   phone's dimmer sky and the rain.
 * - Where the lap's own far trees and houses stand before the ring in full fog
 *   (circuits.js look.backdrop.mist), its foot lies in the same fog: before
 *   dark hills and roofs they stood as white shapes.
 * - Nothing on the ring is brighter than the sky just above it, on any tier
 *   and in any weather (backdrop-selftest): paler than the sky, a ridge reads
 *   as cut paper. LIGHT and MIST_LIGHT carry that rule.
 *
 * Unlit, no shadows: one program, which every circuit and tier links anyway.
 */

import * as THREE from 'three';
import { FOG_UNIFORMS } from './atmosphere.js';
import { lookFor } from './circuits.js';
import { nightSkyAt } from './nightFlood.js';
import { hashString, mulberry32 } from './random.js';
import { soloSpawnIndex } from './sim.js';
import { surfaceTierFor } from './surfaceShader.js';
import { groundLevel, v2Road } from './terrain.js';

/**
 * The layers' radii round the camera, metres. With DRIFT no part of the ring
 * goes farther than 2,150 m, just inside the far plane, or comes nearer than
 * 900: what stands across the lap comes out from behind the ring as the camera
 * nears it (how pale the fog has made it by then: `mist`).
 */
const RADII = Object.freeze({ front: 1250, near: 1480, middle: 1690, far: 1900, glow: 1960 });

/** How far the ring stays behind the camera at the lap's farthest point from its middle, metres. */
const DRIFT = 90;

/** Cameras stand off the road too: the broadcast helicopter up to 250 m from the car. */
const CAMERA_MARGIN = 250;

/** Metres under the ground level where the layers start: the land's own steps never open a gap. */
const FOOT = 5;

/**
 * The share of the horizon's colour in a layer: the air between it and the
 * camera. The steps between the rows keep three rows of hills three; pale enough
 * to hide what the fog has whitened, they were one sheet (`mist` hides it).
 */
const HAZE = Object.freeze({ front: 0.4, near: 0.5, middle: 0.65, far: 0.82 });

/** What the air adds: a little bluer than the horizon behind it, or far hills read as grey card. */
const AIR = new THREE.Color(0.92, 0.99, 1.12);

/**
 * The foot of the woods and the near hills, the same all round: the horizon's
 * own colour, which the scene's fog gives the ground before them, so far under
 * the land that about half of it is left at the ground line. With none the
 * ground showed as a pale line under dark woods; with all of it the woods
 * dissolved.
 */
const MIST = new THREE.Color(1, 1, 1);
const MIST_FOOT = 25;
const FULL = () => 1;

/**
 * The ring's brightness as a share of the fog's horizon: opposite the sun, and
 * towards it. The fog has one mean for all directions; the sky just over the
 * ridges has not: opposite the sun it falls to 0.39 of that mean in the
 * desktop's photograph, 0.58 in the phone's clear sky and 0.73 under clouds.
 * The rescue tier's overcast sky keeps a bright sun, so R stays `clear`.
 */
const LIGHT = Object.freeze({ clear: [0.38, 0.97], phone: [0.58, 0.97], clouds: [0.66, 0.85] });

/**
 * The same for the sky right over the land, on phones much paler than over a
 * hilltop: the upper line of a circuit's `mist`, so that a roof or a hill which
 * ends below it melts into the sky instead of standing before it as a white
 * wall. `clear` holds under the photograph's darkest sky, 110° from the sun.
 * `dome`: the phone's overcast sky, equally bright all round.
 */
const MIST_LIGHT = Object.freeze({ clear: [0.42, 0.84], phone: [0.78, 0.88], dome: [0.88, 0.88], clouds: [0.64, 0.72] });

/** Metres over the mist until a top has all of its own colour: a dark edge just over the line drew dashes along the towns. */
const MIST_RISE = 20;

/**
 * The night sky where the glow ends, linear, 11.3° up (tangent 0.2): the same
 * in every direction and on all night circuits (nightFlood.js NIGHT_SKY; without
 * visuals v2 and on the rescue tier the Preetham sky of atmosphere.js
 * PRESETS.night). The strip is opaque, because a transparent one is a program of
 * its own: its last row is this colour, so its edge does not show against the sky.
 */
const NIGHT_SKY = new THREE.Color(...nightSkyAt(Math.sin(Math.atan(0.2))));
const NIGHT_SKY_PREETHAM = new THREE.Color(0.0792, 0.0647, 0.0558);

/** How bright the haze over a lit town is, of that sky: its roofs stay a dark line before it. */
const TOWN_NIGHT = 0.75;

/** The same before the blue black sky: the town's own warm light, for a blue haze made its houses violet. */
const TOWN_HAZE = new THREE.Color(0.0305, 0.0272, 0.0232);

/** Rows of the glow strip: the tangent of the elevation, the share of the glow. */
const GLOW_ROWS = Object.freeze([[-0.08, 1], [0.02, 0.85], [0.07, 0.4], [0.13, 0.1], [0.2, 0]]);

/** The night windows' map: metres of one repeat and cells across. */
const WINDOW_REPEAT = 64;
const WINDOW_CELLS = 16;

const BLACK = new THREE.Color(0, 0, 0);

const LAYERS = Object.freeze({ mountains, treeline, skyline, dunes, woods, sea });

/**
 * @typedef {object} Backdrop
 * @property {THREE.Group} group
 * @property {(camera?: THREE.Camera) => void} update  Every frame: moves the ring with the camera
 * @property {() => void} dispose
 * @property {{type: string, layers: number}} stats
 */

/**
 * What the layers are built with.
 *
 * @typedef {object} Ring
 * @property {number} ground  World height of the ground level
 * @property {number} lift  Metres that keep hills and towns over the eye from the lap's highest places too
 * @property {number} mist  Metres over the ground up to which the layers lie in the fog, 0 for none
 * @property {THREE.Color} base  Added to every vertex colour
 * @property {(turn: number) => number} light  Brightness by azimuth (radians)
 * @property {(turn: number) => number} mistLight  The same for the mist's upper line
 * @property {number} seed
 * @property {number} foliage  The circuit's own green
 * @property {number[]} [gap]  Where the first layer leaves the sea free, and the sea's arc
 * @property {boolean} lit  Night windows on the skyline: its strips carry their map's coordinates
 * @property {boolean} soft  The phone's window map
 * @property {THREE.Color} sky  The night sky over the glow
 * @property {THREE.Material} material
 * @property {(name: string, mesh: THREE.Mesh) => THREE.Mesh} add  The ring frees what the mesh is made of
 */

/**
 * @param {import('./track.js').Track} track
 * @param {import('./circuits.js').CircuitStyle} circuit
 * @param {{lowPower?: boolean, quality?: object|null, look?: object|null, visualsV2?: boolean}} [options] The track meshes' shared options
 * @returns {Backdrop}
 */
export function buildBackdrop(track, circuit, options = {}) {
    const look = options.look ?? lookFor(circuit);
    const { type, also = [], glow, mist, gap } = look.backdrop;
    const night = circuit.atmosphere?.night === true;
    const group = new THREE.Group();
    group.name = 'backdrop';

    const unlit = () => new THREE.MeshBasicMaterial({ vertexColors: true, side: THREE.DoubleSide, fog: false });
    const shared = unlit();
    const disposables = new Set();
    const lift = track.elevationRange * 0.8;
    /** @type {Ring} */
    const ring = {
        ground: groundLevel(track, circuit),
        lift,
        mist: mist ? mist + lift : 0,
        base: BLACK,
        ...(night ? { light: FULL, mistLight: FULL } : dayLight(circuit, look, options)),
        seed: hashString(`backdrop:${track.slug}`),
        foliage: circuit.foliage,
        gap,
        lit: night && type === 'skyline',
        soft: options.lowPower === true,
        sky: v2Road(options) ? NIGHT_SKY : NIGHT_SKY_PREETHAM,
        material: shared,
        add(name, mesh) {
            mesh.name = `backdrop-${name}`;
            group.add(mesh);
            disposables.add(mesh.geometry).add(mesh.material).add(mesh.material.map);

            return mesh;
        },
    };

    for (const layer of type === 'none' ? [] : [look.backdrop, ...also]) {
        LAYERS[layer.type](ring, layer);
    }
    const sky = glow ? nightGlow(ring, glow, unlit()) : null;

    const middle = lapMiddle(track);
    const drift = DRIFT / (middle.reach + CAMERA_MARGIN);

    // three calls this before every draw of the ring (Material.js): the warm-up's frames come without an update(),
    // and the photograph has changed the fog's horizon since the build.
    const dye = () => {
        // Before the tone curve, which these rings still go through.
        const horizon = FOG_UNIFORMS.uFogHorizon.value.light ?? FOG_UNIFORMS.uFogHorizon.value;
        const tint = shared.color;
        if (ring.lit) {
            // A town stands in its own glow: in the fog's night blue it was violet before a brown sky.
            tint.copy(ring.sky === NIGHT_SKY ? TOWN_HAZE : NIGHT_SKY_PREETHAM).multiplyScalar(ring.sky === NIGHT_SKY ? 1 : TOWN_NIGHT);
            return;
        }
        tint.r = horizon.x;
        tint.g = horizon.y;
        tint.b = horizon.z;
    };
    shared.onBeforeRender = dye;

    /** @param {{x: number, z: number}} eye */
    const follow = (eye) => {
        group.position.x = eye.x + (middle.x - eye.x) * drift;
        group.position.z = eye.z + (middle.z - eye.z) * drift;
    };

    /** @param {THREE.Camera} [camera] */
    const update = (camera) => {
        dye();
        if (camera) {
            follow(camera.position);
            if (sky !== null) {
                // The glow is sky: its rows stand at fixed angles over the camera.
                sky.position.y = camera.position.y;
            }
        }
    };

    // The still frame behind „Карай“ is drawn before the first update: until then the ring stands round the car.
    const start = soloSpawnIndex(track);
    follow({ x: track.xs[start], z: track.zs[start] });
    if (sky !== null) {
        sky.position.y = track.ys[start];
    }
    update();

    return {
        group,
        stats: { type, layers: group.children.length },
        update,
        dispose() {
            for (const resource of disposables) {
                resource?.dispose();
            }
            disposables.clear();
            group.clear();
        },
    };
}

/**
 * The ring's brightness by azimuth on a day circuit (LIGHT, MIST_LIGHT). A
 * session that starts in the rain takes the clouds' light: atmosphere.js has
 * set the rain's weaker sun in the fog before the track is built.
 *
 * @param {import('./circuits.js').CircuitStyle} circuit
 * @param {import('./circuits.js').CircuitLook} look
 * @param {{lowPower?: boolean, quality?: object|null, visualsV2?: boolean}} options
 * @returns {{light: (turn: number) => number, mistLight: (turn: number) => number}}
 */
function dayLight(circuit, look, options) {
    const lowPower = options.lowPower === true;
    const rescue = surfaceTierFor({ lowPower, quality: options.quality ?? null }) === 'R';
    const overcast = look.preset === 'overcast';
    const clouds = overcast || FOG_UNIFORMS.uFogParams.value.w < look.fog.sunScatter * 0.5;
    const sun = THREE.MathUtils.degToRad(circuit.atmosphere.sunAzimuth);
    const by = ([away, towards]) => (turn) => away + (towards - away) * (0.5 + 0.5 * Math.cos(turn - sun)) ** 3;
    const sky = rescue ? 'clear' : clouds ? 'clouds' : lowPower ? 'phone' : 'clear';
    const low = rescue || !lowPower ? sky : overcast && options.visualsV2 ? 'dome' : 'phone';

    return { light: by(LIGHT[sky]), mistLight: by(MIST_LIGHT[low]) };
}

/**
 * The middle of the lap's bounding box, and how far the lap reaches from it.
 *
 * @param {import('./track.js').Track} track
 * @returns {{x: number, z: number, reach: number}}
 */
function lapMiddle({ xs, zs }) {
    const middle = (values) => (Math.min(...values) + Math.max(...values)) / 2;
    const x = middle(xs);
    const z = middle(zs);

    return { x, z, reach: Math.max(...xs.map((value, i) => Math.hypot(value - x, zs[i] - z))) };
}

// ── Layers ───────────────────────────────────────────────────────────────

/**
 * Three rows of ridges, taller with the distance: two octaves of ridged noise
 * under a slow one that leaves valleys. The near hills are green to the top,
 * the higher ones behind run from green to rock.
 *
 * @param {Ring} ring
 * @param {{colour: number, crest?: number, height: number, distance: number}} layer
 */
function mountains(ring, layer) {
    ['near', 'middle', 'far'].forEach((at, k) => {
        const seed = ring.seed + k * 1000;
        const cells = Math.round(RADII[at] / 140);
        const scale = metresUp(layer, at) * [0.55, 0.8, 1.2][k];
        const columns = around(RADII[at], 40, (t) => {
            const ridge = 1 - Math.abs(2 * wave(t, cells, seed) - 1);
            const detail = 1 - Math.abs(2 * wave(t, cells * 3, seed + 100) - 1);
            const valley = 0.55 + 0.45 * wave(t, 6, seed + 200);

            // The constant share keeps one chain of hills all round: without it lone peaks stood on the plain.
            return (scale * (0.3 + ridge * 0.5 + detail * 0.2) * valley + ring.lift) * land(layer, t * 2 * Math.PI);
        });
        const green = tone(layer.colour, HAZE[at]);
        ring.add(`ridge-${k}`, strip(ring, RADII[at], columns, [
            ...foot(ring, k === 0 ? [[0, MIST, -MIST_FOOT, FULL], [0.25, green]] : [[0, green, -FOOT], [0.5, green]]),
            [1, k === 0 ? green : tone(layer.crest ?? layer.colour, HAZE[at])],
        ]));
    });
}

/**
 * Woods to the horizon: a line of crowns, and soft hills with crowns behind.
 *
 * @param {Ring} ring
 * @param {{colour: number, height: number, distance: number}} layer
 */
function treeline(ring, layer) {
    woods(ring, { colour: layer.colour, height: 16 });
    const seed = ring.seed + 1000;
    const scale = metresUp(layer, 'far');
    ring.add('treeline', upright(ring, 'far', layer.colour, around(RADII.far, 14, (t, i) =>
        scale * (wave(t, 16, seed) * 0.7 + wave(t, 37, seed + 100) * 0.3) + ring.lift + crown(i, seed + 200) * 14)));
}

/**
 * One line of crowns in front, over flat land: it covers the pale line where
 * the ground ends in the fog. A mist does that by itself and would swallow it.
 *
 * @param {Ring} ring
 * @param {{height: number, colour?: number}} layer
 */
function woods(ring, { height, colour = ring.foliage }) {
    if (ring.mist > 0) {
        return;
    }
    ring.add('woods', upright(ring, 'front', colour, around(RADII.front, 9, (t, i) => ring.lift + height * crown(i, ring.seed))));
}

/**
 * A city: lots of 18–40 m with flat roofs, high and low quarters by a slow
 * noise, and towers where the quarters are high (equal chances all round read
 * as a comb of needles). Two layers, a low one in front; one alone for a town
 * in an arc. It ends where the sea shows (`gap`). At night the lit windows are
 * additive layers on the same geometries.
 *
 * @param {Ring} ring
 * @param {{colour: number, height: number, distance: number, arc?: number[], gap?: number[]}} layer
 */
function skyline(ring, layer) {
    const facades = (layer.arc ? [['far', 1]] : [['near', 0.45], ['far', 1]]).map(([at, low]) => {
        const seed = ring.seed + low * 5000;
        const columns = [];
        for (let turn = 0, lot = 0; turn < 2 * Math.PI; lot++) {
            const [size, roll] = [hash(seed + lot), hash(seed + lot + 2000)];
            const quarter = wave(turn / (2 * Math.PI), 14, seed + 4000);
            const tower = hash(seed + lot + 3000) < quarter * quarter * 0.14;
            const end = turn + (tower ? 24 + size * 8 : 18 + size * 22) / RADII[at];
            const own = (tower ? 1.1 + roll * 0.65 : (0.25 + roll * roll * 0.55) * (0.5 + quarter)) * metresUp(layer, at) * low;
            // Towards the sea by the middle of the lot: its roof stays flat.
            const height = (own + ring.lift) * land(layer, (turn + end) / 2);
            // The last lot takes what is left of the turn, so no needle stands there.
            const last = end > 2 * Math.PI - 18 / RADII[at];
            columns.push({ turn, height }, { turn: (last ? 2 * Math.PI : end) - 1e-5, height });
            turn = last ? 2 * Math.PI : end;
        }

        return ring.add(`skyline-${at}`, upright(ring, at, layer.colour, columns, layer.arc));
    });
    if (!ring.lit) {
        return;
    }
    const windows = makeWindowTexture(ring.seed, ring.soft);
    for (const facade of windows === null ? [] : facades) {
        const material = new THREE.MeshBasicMaterial({
            map: windows,
            transparent: true,
            blending: THREE.AdditiveBlending,
            depthWrite: false,
            side: THREE.DoubleSide,
            // Additive: one pass gives the same sum as three's
            // back-then-front split, which bumped material.version
            // twice a draw (a program re-selection per pass).
            forceSinglePass: true,
            fog: false,
            // > 1: the desktop's bloom picks the windows up.
            color: new THREE.Color(1.5, 1.1, 0.6),
        });
        const lit = new THREE.Mesh(facade.geometry, material);
        ring.add('windows', lit);
    }
}

/**
 * Two rows of low, smooth dunes, lower where the sea shows (`gap`).
 *
 * @param {Ring} ring
 * @param {{colour: number, height: number, distance: number, gap?: number[]}} layer
 */
function dunes(ring, layer) {
    ['near', 'far'].forEach((at, k) => {
        const seed = ring.seed + k * 1000;
        const cells = Math.round(RADII[at] / 64);
        const scale = metresUp(layer, at) * [0.7, 1][k];
        ring.add(`dunes-${k}`, upright(ring, at, layer.colour, around(RADII[at], 30, (t) => {
            const soft = wave(t, cells, seed) * 0.65 + wave(t, cells * 2, seed + 100) * 0.35;

            return (scale * soft * soft + ring.lift) * land(layer, t * 2 * Math.PI) + 4;
        })));
    });
}

/**
 * A thin level line of sea where the land leaves it free.
 *
 * @param {Ring} ring
 * @param {{colour: number, height: number}} layer
 */
function sea(ring, { colour, height }) {
    ring.add('sea', upright(ring, 'middle', colour, around(RADII.middle, 60, () => height), ring.gap));
}

/**
 * The glow of a floodlit night low over the land, in front of the sky and
 * behind the ring.
 *
 * @param {Ring} ring
 * @param {{colour: number, arc?: number[]}} glow
 * @param {THREE.Material} material  Its own: the glow does not take the horizon's tint
 * @returns {THREE.Mesh}
 */
function nightGlow(ring, { colour, arc }, material) {
    const sky = { ground: 0, base: ring.sky, light: (turn) => (arc ? 0.35 + 0.65 * within(arc, turn) : 1), lit: false, material };
    // Authored for the blue black sky; the Preetham one is as bright as half of it already.
    const level = ring.sky === NIGHT_SKY ? 1 : 0.4;
    const rows = GLOW_ROWS.map(([slope, share]) => [slope, new THREE.Color(colour).multiplyScalar(share * level)]);

    return ring.add('glow', strip(sky, RADII.glow, around(RADII.glow, 200, () => RADII.glow), rows));
}

// ── Geometry ─────────────────────────────────────────────────────────────

/**
 * A layer's height in metres on its radius: circuits.js gives it as metres at
 * a distance, seen from the edge of the old ring round the lap, which stood
 * about 600 m farther from the car.
 *
 * @param {{height: number, distance: number}} layer
 * @param {'near'|'middle'|'far'} at
 * @returns {number}
 */
function metresUp({ height, distance }, at) {
    return (height * RADII[at]) / (distance + 600);
}

/**
 * @typedef {{turn: number, height: number}} Column  Azimuth (radians, 0 = +z, as sunAzimuth) and metres over the ground
 */

/**
 * @param {number} radius
 * @param {number} step  Metres between two columns
 * @param {(t: number, i: number) => number} heightAt  t: the share of the turn, 0..1
 * @returns {Column[]}
 */
function around(radius, step, heightAt) {
    const count = Math.round((2 * Math.PI * radius) / step);

    return Array.from({ length: count }, (_, i) => ({ turn: (i / count) * 2 * Math.PI, height: heightAt(i / count, i) }));
}

/**
 * A layer in one colour, darker at the top, where the haze is thinner.
 *
 * @param {Ring} ring
 * @param {'front'|'near'|'middle'|'far'} at
 * @param {number} colour
 * @param {Column[]} columns
 * @param {number[]} [arc]  Only here; elsewhere it stays under the ground
 * @returns {THREE.Mesh}
 */
function upright(ring, at, colour, columns, arc) {
    const shown = arc ? columns.map(({ turn, height }) => ({ turn, height: height * within(arc, turn) })) : columns;
    const own = tone(colour, HAZE[at]);

    return strip(ring, RADII[at], shown, [
        ...foot(ring, [at === 'front' ? [0, MIST, -MIST_FOOT, FULL] : [0, own, -FOOT]]),
        [1, own.clone().multiplyScalar(0.92)],
    ]);
}

/**
 * The rows under a layer's top. In a mist they are the fog's own colour at the
 * ground and the low sky's brightness at its upper line: what the fog has taken
 * before the ring is that pale, up to the tops of its trees. Under a hill that
 * goes on above, no sky borders the line, and it may be half way to the fog.
 *
 * @param {Ring} ring
 * @param {Row[]} rows  Without a mist
 * @returns {Row[]}
 */
function foot({ mist, mistLight }, rows) {
    const line = (turn, rise) => THREE.MathUtils.lerp(mistLight(turn), 1, rise / 2);

    return mist > 0 ? [[0, MIST, -FOOT, FULL], [0, MIST, mist, line]] : rows;
}

/**
 * @typedef {[number, THREE.Color, number?, ((turn: number, rise: number) => number)?]} Row  Share of the column's height;
 *          colour; metres added, never over the column's top; its own brightness by azimuth and by how far the column
 *          rises out of the mist (0..1), the ring's `light` if none is given
 */

/**
 * A closed strip of upright quads round the ring, its faces looking inwards.
 *
 * @param {Pick<Ring, 'ground'|'base'|'light'|'lit'|'material'> & Partial<Pick<Ring, 'mist'|'mistLight'>>} ring
 * @param {number} radius
 * @param {Column[]} columns
 * @param {Row[]} rows  From the foot up
 * @returns {THREE.Mesh}
 */
function strip({ ground, base, light, mist = 0, mistLight, lit, material }, radius, columns, rows) {
    const position = [];
    const color = [];
    const uv = [];
    const index = [];
    columns.forEach(({ turn, height }, c) => {
        const next = ((c + 1) % columns.length) * rows.length;
        const rise = mist > 0 ? THREE.MathUtils.smoothstep(height, mist, mist + MIST_RISE) : 1;
        rows.forEach(([share, tint, lift = 0, shine], r) => {
            const k = shine ? shine(turn, rise) : light(turn) * rise;
            const pale = !shine && rise < 1 ? mistLight(turn) * (1 - rise) : 0;
            const y = Math.min(height, height * share + lift);
            position.push(Math.sin(turn) * radius, ground + y, Math.cos(turn) * radius);
            color.push(base.r + pale + tint.r * k, base.g + pale + tint.g * k, base.b + pale + tint.b * k);
            uv.push((turn * radius) / WINDOW_REPEAT, y / WINDOW_REPEAT);
            if (r > 0) {
                const v = c * rows.length + r;
                index.push(v - 1, v, next + r - 1, next + r - 1, v, next + r);
            }
        });
    });

    const geometry = new THREE.BufferGeometry()
        .setAttribute('position', new THREE.Float32BufferAttribute(position, 3))
        .setAttribute('color', new THREE.Float32BufferAttribute(color, 3))
        .setIndex(index);
    if (lit) {
        geometry.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
    }

    return new THREE.Mesh(geometry, material);
}

/**
 * @param {number} colour  sRGB, as a share of the horizon's brightness (white: as bright as the horizon)
 * @param {number} haze
 * @returns {THREE.Color}
 */
function tone(colour, haze) {
    return new THREE.Color(colour).lerp(AIR, haze);
}

/**
 * 1 inside an arc, falling to 0 over its outer part.
 *
 * @param {number[]} arc  [azimuth, half width] in degrees, 0 south, 90 east, 180 north
 * @param {number} turn  Radians
 * @returns {number}
 */
function within([azimuth, half], turn) {
    const off = Math.abs(((THREE.MathUtils.radToDeg(turn) - azimuth + 540) % 360) - 180);

    return 1 - THREE.MathUtils.smoothstep(off, half * 0.5, half);
}

/**
 * The share of a layer's height that stands beside open water: none in the middle of its `gap`.
 *
 * @param {{gap?: number[]}} layer
 * @param {number} turn  Radians
 * @returns {number}
 */
function land({ gap }, turn) {
    return gap ? 1 - within(gap, turn) : 1;
}

// ── Noise ────────────────────────────────────────────────────────────────

/**
 * @param {number} seed
 * @returns {number} [0, 1), the same in every browser
 */
function hash(seed) {
    return mulberry32(seed)();
}

/**
 * Smooth noise round the ring: `cells` values, the last next to the first, so it closes without a seam.
 *
 * @param {number} t  0..1
 * @param {number} cells
 * @param {number} seed
 * @returns {number} [0, 1]
 */
function wave(t, cells, seed) {
    const u = t * cells;
    const cell = Math.floor(u);
    const f = u - cell;
    const from = hash(seed + (cell % cells));

    return from + (hash(seed + ((cell + 1) % cells)) - from) * f * f * (3 - 2 * f);
}

/**
 * A crown's height, about 1, every second one a little taller.
 *
 * @param {number} i
 * @param {number} seed
 * @returns {number}
 */
function crown(i, seed) {
    return (0.85 + hash(seed + i) * 0.3) * (1 + (i % 2) * 0.08);
}

/**
 * Lit windows: 16 × 16 cells of 4 m, about 22 % of them lit. The coverage
 * matters: a kilometre away the mip levels average the map, and at 5 % the
 * whole city glowed pale. On a phone a cell is a soft blob of the same light
 * in a 64 px map: 2 px dots shimmer there. Null without a document (Node).
 *
 * @param {number} seed
 * @param {boolean} soft
 * @returns {THREE.CanvasTexture|null}
 */
function makeWindowTexture(seed, soft) {
    if (typeof document === 'undefined') {
        return null;
    }
    const size = soft ? 64 : 128;
    const cell = size / WINDOW_CELLS;
    const canvas = document.createElement('canvas');
    canvas.width = size;
    canvas.height = size;
    const ctx = canvas.getContext('2d');
    ctx.fillRect(0, 0, size, size);
    for (let i = 0; i < WINDOW_CELLS ** 2; i++) {
        if (hash(seed + i) > 0.13) {
            continue;
        }
        const x = (i % WINDOW_CELLS) * cell;
        const y = Math.floor(i / WINDOW_CELLS) * cell;
        ctx.fillStyle = hash(seed + i + 1000) > 0.7 ? 'rgb(255, 214, 150)' : 'rgb(220, 232, 255)';
        if (soft) {
            ctx.globalAlpha = 0.2;
            ctx.fillRect(x, y, 4, 4);
            ctx.globalAlpha = 0.35;
        }
        ctx.fillRect(x + (soft ? 1 : 3), y + (soft ? 1 : 3), 2, 2);
        ctx.globalAlpha = 1;
    }
    const texture = new THREE.CanvasTexture(canvas);
    texture.colorSpace = THREE.SRGBColorSpace;
    texture.wrapS = THREE.RepeatWrapping;
    texture.wrapT = THREE.RepeatWrapping;
    texture.magFilter = soft ? THREE.LinearFilter : THREE.NearestFilter;

    return texture;
}
