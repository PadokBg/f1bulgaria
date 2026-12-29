import * as THREE from 'three';

/**
 * The P26 suspension links (car spec T3, car wave 4 plan §3.2): the LOD0
 * body carries no wishbones, push / pull rods, track / toe rods or drive
 * shafts. They are data in `extras.padok.suspension.links` (car.js turns
 * them into `rig.links`) and drawn here, for every car at LOD0, as ONE
 * instanced draw: each instance is a unit elliptic prism aimed every frame
 * from its inboard pickup on the sprung body to its outboard pickup on the
 * wheel's upright, so the links follow the body's heave, roll and dive and
 * the steering. LOD1 bakes them into its body.
 *
 * The outboard end follows the upright the car draws: on the steered one
 * (the steer · camber pivot) while `rig.uprightsSteer` (LOD0 with the
 * corner patch); on the static one (the body frame) on the rescue tier,
 * whose stock material has no corner patch, so link and upright stay joined.
 *
 * Each section is oriented as the generator sweeps it (scripts/game/car
 * parts/suspension.py, which LOD1 bakes): the chord along body-forward
 * normal to the link, pitched about the link by the axle's design incidence
 * (`suspension.incidenceDeg`, positive = leading edge up), so a car keeps its
 * links' look across the LOD0 / LOD1 switch.
 *
 * Presentation only: it reads the rigs' groups (their local transforms, set
 * by updateCarRig this frame) and writes nothing but its own instances.
 *
 * Per frame, after every rig moved and before the render:
 *   links.update(playerRig, opponents);
 */

/** Links per car the buffer reserves by default (P26 contract 1: suspension.linkCount; car-rig-selftest pins it). */
export const LINKS_PER_CAR = 26;

/**
 * Cars the desktop buffer holds at LOD0 at once by default: the player and
 * every race rival, race.js RACE_OPPONENTS + 1 copied rather than imported
 * (no living module imports race.js: presentation-purity); car-rig-selftest
 * pins the copy.
 */
export const LINK_CARS = 6;

/** Segments round the prism's elliptic section. */
export const LINK_SEGMENTS = 8;

/** The links' finish: the P26 carbon (regions.palettes.*.carbon #2B2E33), satin. */
const LINK_COLOUR = 0x2b2e33;
const LINK_ROUGHNESS = 0.52;

/** Below this projected length a body-forward axis is too close to the link to keep: use body-up. */
const AXIS_ALIGNED = 1e-4;

/** Cars the current update could not fit (a contract or grid bigger than the buffer); read by update. */
let carsSkipped = 0;

/**
 * @typedef {object} RigLinks car.js `rig.links`, shared by every rig of one template (read-only)
 * @property {number} count  Links per car
 * @property {Float64Array} inboard  count × 3: the inboard pickup, body frame (m)
 * @property {Float64Array} outboard  count × 3: the outboard pickup in its wheel's camber frame (m)
 * @property {Float64Array} outRest  count × 3: the outboard pickup on the static upright, body frame
 *   (its rest hub + outboard), for a car whose uprights do not steer
 * @property {Float64Array} twist  count × 2: cos and σ·sin of the link's design incidence, σ = +1 on the
 *   generator's own (right, −X) corners and −1 on its mirrored (left) ones
 * @property {Uint8Array} corner  count: index of the link's wheel in rig.wheels (fl, fr, rl, rr)
 * @property {Uint8Array} section  count: index into `sections`
 * @property {Float64Array} sections  2 per section: [chord, thickness] (m)
 */

/**
 * @typedef {object} CarLinks
 * @property {THREE.InstancedMesh} mesh  'car-links'; add it to the scene once
 * @property {number} capacity  Instances the buffer holds
 * @property {number} skipped  Cars the last update had no room for (0 unless the buffer is too small)
 * @property {(playerRig: object|null, opponents: ReadonlyArray<{rig: object|null}>|null) => number} update
 *   Writes the links of every visible rig at LOD0 that carries `rig.links`; returns the instance count
 * @property {() => void} dispose
 */

/**
 * The global link rig.
 *
 * @param {{lowPower?: boolean, cars?: number, linksPerCar?: number}} [options]
 *   lowPower: phones (only the player is ever LOD0 there: the buffer holds one car by default);
 *   cars / linksPerCar: the buffer's size (default LINK_CARS, 1 on phones, × LINKS_PER_CAR)
 * @returns {CarLinks}
 */
export function createCarLinks({ lowPower = false, cars = lowPower ? 1 : LINK_CARS, linksPerCar = LINKS_PER_CAR } = {}) {
    const capacity = Math.max(1, Math.floor(cars)) * Math.max(1, Math.floor(linksPerCar));
    const geometry = createLinkGeometry(LINK_SEGMENTS);
    const material = new THREE.MeshStandardMaterial({
        color: LINK_COLOUR,
        roughness: LINK_ROUGHNESS,
        metalness: 0,
    });
    material.name = 'car-links';
    const mesh = new THREE.InstancedMesh(geometry, material, capacity);
    mesh.name = 'car-links';
    mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    mesh.count = 0;
    mesh.visible = false;
    mesh.castShadow = false;
    mesh.receiveShadow = true;
    // The instances span every car on track: one world-space draw, culled per car instead.
    mesh.frustumCulled = false;
    const target = mesh.instanceMatrix.array;
    let disposed = false;

    const links = {
        mesh,
        capacity,
        skipped: 0,

        update(playerRig, opponents) {
            if (disposed) {
                return 0;
            }
            carsSkipped = 0;
            let written = 0;
            if (playerRig !== null && playerRig !== undefined) {
                written = writeRigLinks(playerRig, target, written, capacity);
            }
            if (opponents !== null && opponents !== undefined) {
                for (let i = 0; i < opponents.length; i++) {
                    const rig = opponents[i].rig;
                    if (rig !== null && rig !== undefined) {
                        written = writeRigLinks(rig, target, written, capacity);
                    }
                }
            }
            if (written > 0) {
                mesh.instanceMatrix.needsUpdate = true;
            }
            mesh.count = written;
            mesh.visible = written > 0;
            links.skipped = carsSkipped;
            return written;
        },

        dispose() {
            if (disposed) {
                return;
            }
            disposed = true;
            mesh.count = 0;
            mesh.visible = false;
            mesh.dispose();
            geometry.dispose();
            material.dispose();
        },
    };
    return links;
}

/**
 * Writes one rig's links as instance matrices from `start` on, when the rig
 * is in the scene, visible, at LOD0 (no `rig.lod`, or level 0) and has room
 * left. Every rig of a template has the same link count, so a full buffer
 * skips the whole car, never half of it (and counts it in `skipped`).
 *
 * Fresh world matrices: updateCarRig moved the groups this frame and the
 * renderer has not composed them yet, so the body (and, for steered
 * uprights, the unsprung group and each wheel's steer and camber pivots) are
 * composed here (the renderer composes them again, to the same values).
 *
 * @param {object} rig  car.js CarRig
 * @param {Float32Array} target  The instance matrices
 * @param {number} start  Instances written so far
 * @param {number} capacity
 * @returns {number} Instances written after this rig
 */
function writeRigLinks(rig, target, start, capacity) {
    const links = rig.links;
    if (links === null || links === undefined) {
        return start;
    }
    const root = rig.root;
    if (!root.visible || root.parent === null) {
        return start;
    }
    const lod = rig.lod;
    if (lod !== null && lod !== undefined && lod.level !== 0) {
        return start;
    }
    const count = links.count;
    if (start + count > capacity) {
        carsSkipped++;
        return start;
    }

    const body = rig.body;
    body.updateWorldMatrix(true, false);
    const steered = rig.uprightsSteer === true;
    const wheels = rig.wheels;
    if (steered) {
        rig.unsprung.updateWorldMatrix(false, false);
        for (let k = 0; k < wheels.length; k++) {
            wheels[k].steer.updateWorldMatrix(false, false);
            wheels[k].camber.updateWorldMatrix(false, false);
        }
    }
    const b = body.matrixWorld.elements;
    // The body's up and forward in the world: the sections' reference axes.
    let length = Math.sqrt(b[4] * b[4] + b[5] * b[5] + b[6] * b[6]);
    const upX = b[4] / length;
    const upY = b[5] / length;
    const upZ = b[6] / length;
    length = Math.sqrt(b[8] * b[8] + b[9] * b[9] + b[10] * b[10]);
    const fwX = b[8] / length;
    const fwY = b[9] / length;
    const fwZ = b[10] / length;

    const inboard = links.inboard;
    const outboard = steered ? links.outboard : links.outRest;
    const twist = links.twist;
    const corner = links.corner;
    const section = links.section;
    const sections = links.sections;
    let written = start;
    for (let i = 0; i < count; i++) {
        const o = i * 3;
        const ix = inboard[o];
        const iy = inboard[o + 1];
        const iz = inboard[o + 2];
        const px = b[0] * ix + b[4] * iy + b[8] * iz + b[12];
        const py = b[1] * ix + b[5] * iy + b[9] * iz + b[13];
        const pz = b[2] * ix + b[6] * iy + b[10] * iz + b[14];
        // The steered upright through its wheel's camber pivot, the static one through the body.
        const c = steered ? wheels[corner[i]].camber.matrixWorld.elements : b;
        const ox = outboard[o];
        const oy = outboard[o + 1];
        const oz = outboard[o + 2];
        let dx = c[0] * ox + c[4] * oy + c[8] * oz + c[12] - px;
        let dy = c[1] * ox + c[5] * oy + c[9] * oz + c[13] - py;
        let dz = c[2] * ox + c[6] * oy + c[10] * oz + c[14] - pz;
        const span = Math.sqrt(dx * dx + dy * dy + dz * dz);
        const e = written * 16;
        written++;
        if (!(span > 1e-6)) {
            // A collapsed link draws nothing (zero scale) and keeps its slot.
            for (let k = 0; k < 16; k++) {
                target[e + k] = 0;
            }
            continue;
        }
        dx /= span;
        dy /= span;
        dz /= span;
        // R: body-forward with its share along the link removed (the generator's chord hint).
        let dot = fwX * dx + fwY * dy + fwZ * dz;
        let rx = fwX - dot * dx;
        let ry = fwY - dot * dy;
        let rz = fwZ - dot * dz;
        let r = Math.sqrt(rx * rx + ry * ry + rz * rz);
        if (r < AXIS_ALIGNED) {
            dot = upX * dx + upY * dy + upZ * dz;
            rx = upX - dot * dx;
            ry = upY - dot * dy;
            rz = upZ - dot * dz;
            r = Math.sqrt(rx * rx + ry * ry + rz * rz);
        }
        rx /= r;
        ry /= r;
        rz /= r;
        // S = d × R; the chord C = cos·R + σ·sin·S (the incidence about the link), unit.
        const sx = dy * rz - dz * ry;
        const sy = dz * rx - dx * rz;
        const sz = dx * ry - dy * rx;
        const cosine = twist[i * 2];
        const sine = twist[i * 2 + 1];
        const cx = cosine * rx + sine * sx;
        const cy = cosine * ry + sine * sy;
        const cz = cosine * rz + sine * sz;
        // Thickness axis T = d × C; columns (d, T, −C) are right-handed (d × T = −C).
        const tx = dy * cz - dz * cy;
        const ty = dz * cx - dx * cz;
        const tz = dx * cy - dy * cx;
        const s = section[i] * 2;
        const chord = sections[s];
        const thickness = sections[s + 1];
        target[e] = dx * span;
        target[e + 1] = dy * span;
        target[e + 2] = dz * span;
        target[e + 3] = 0;
        target[e + 4] = tx * thickness;
        target[e + 5] = ty * thickness;
        target[e + 6] = tz * thickness;
        target[e + 7] = 0;
        target[e + 8] = -cx * chord;
        target[e + 9] = -cy * chord;
        target[e + 10] = -cz * chord;
        target[e + 11] = 0;
        target[e + 12] = px;
        target[e + 13] = py;
        target[e + 14] = pz;
        target[e + 15] = 1;
    }
    return written;
}

/**
 * The unit link: a closed prism from x 0 to x 1 whose section is a circle of
 * diameter 1 in the YZ plane (scaled per instance to [thickness, chord]),
 * `segments` smooth sides and two flat caps.
 *
 * @param {number} segments
 * @returns {THREE.BufferGeometry}
 */
export function createLinkGeometry(segments) {
    // three's cylinder stands along +Y from −0.5 to 0.5: lay it along +X from 0 to 1.
    const geometry = new THREE.CylinderGeometry(0.5, 0.5, 1, segments, 1, false);
    geometry.rotateZ(-Math.PI / 2);
    geometry.translate(0.5, 0, 0);
    geometry.deleteAttribute('uv');
    geometry.name = 'car-link';
    return geometry;
}
