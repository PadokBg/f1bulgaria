/**
 * Sausage kerbs behind the apex of the chicanes: Monza's are yellow with
 * black chevrons, those of Silverstone, Suzuka's Casio Triangle, Imola and
 * Austin orange. Rounded humps on a line of their own behind the inside kerb,
 * one between every two rows with a 0.3 m joint. On a tight inside radius that
 * line is far shorter than the centreline (Monza T1: 0.4×), so a segment is
 * the chord between the two rows' points (about 1.5 m in T1, up to 3.7 m at
 * the straighter ends). Visual only: no collider.
 *
 * The chevrons are a second mesh, not a texture: both materials are a colour
 * alone, instanced, the program the fence and marker-board poles link on
 * every circuit.
 *
 * Imported by trackside.js alone, whose chunk every circuit fetches before
 * its first frame: they left the Game chunk in step 7 W6.
 */

import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { finishInstanced, pointAt, separateShadowDepthKinds } from './decor.js';
import { curvatureRanges } from './sim.js';

/**
 * The meshes of a kerb: [colour, how far its bands trail back, then the two
 * ends of every slice along the 2.4 m of a segment]. At Monza the chevrons are
 * three bands of 0.2 m, and the trail makes an arrow head of each.
 */
const PLAIN = [[0xe07b1a, 0, -1.2, -0.95, -0.95, 0.95, 0.95, 1.2]];
const MONZA = [
    [0xeab71c, 0.6, -1.2, -0.95, -0.95, -0.7, -0.5, -0.1, 0.1, 0.5, 0.7, 0.95, 0.95, 1.2],
    [0x1c1c1f, 0.6, -0.7, -0.5, -0.1, 0.1, 0.5, 0.7],
];

/**
 * Adds a circuit's sausage kerbs to `group`.
 *
 * @param {THREE.Object3D} group
 * @param {import('./track.js').Track} track
 * @param {boolean} castShadow
 * @returns {THREE.Material[]} Their depth material for the shadow pass, for dispose
 */
export function addSausageKerbs(group, track, castShadow) {
    const places = [];
    for (const { from, to, side } of curvatureRanges(track, 0.035, 2)) {
        // Only the very tight and short kinks (chicanes), not the long corners.
        for (let row = from, a = null; to - from <= 12 && row <= to + 1; row++) {
            const { x, y, z, nx, nz, i } = pointAt(track, row * track.spacing);
            const offset = side * (track.halfWidths[i] + 1.85); // behind the inside kerb
            // The hump's axis 6 cm under the track plane: 10 cm of it show, and
            // its flanks run down into the lowered verge (no gap under it).
            const b = new THREE.Vector3(x + nx * offset, y - 0.06 - offset * track.bankSlope[i], z + nz * offset);
            if (a) {
                // Local +z along the chord (slope included), in the direction of
                // travel; the 2.4 m geometry scaled to the chord less the joint.
                places.push(new THREE.Matrix4()
                    .lookAt(b, a, THREE.Object3D.DEFAULT_UP)
                    .scale(new THREE.Vector3(1, 1, (a.distanceTo(b) - 0.3) / 2.4))
                    .setPosition(a.lerp(b, 0.5)));
            }
            a = b;
        }
    }

    for (const [color, trail, ...ends] of track.slug === 'monza' ? MONZA : PLAIN) {
        const mesh = new THREE.InstancedMesh(humpGeometry(trail, ends), new THREE.MeshStandardMaterial({ color, metalness: 0.05, roughness: 0.55 }), places.length);
        places.forEach((matrix, n) => mesh.setMatrixAt(n, matrix));
        finishInstanced(mesh, places.length, castShadow);
        group.add(mesh);
    }

    // As mesh.js does for every instanced caster of the track: no change of program between two of them in the shadow pass.
    return separateShadowDepthKinds(group);
}

/**
 * Slices of a lathed hump along local +z (the direction of travel): radius
 * 0.25 m, flattened to 0.32 m, its last 0.25 m at either end tapered to a
 * point. Every vertex moves back by trail·|x|: along the axis and the same for
 * every slice, so two meshes that share the ends of their slices meet edge to
 * edge, with no overlap to z-fight.
 *
 * @param {number} trail
 * @param {number[]} ends Two a slice
 * @returns {THREE.BufferGeometry}
 */
function humpGeometry(trail, ends) {
    const slices = [];
    while (ends.length > 0) {
        const profile = ends.splice(0, 2).map((z) => new THREE.Vector2(Math.abs(z) > 1 ? 1e-4 : 0.25, z));
        const slice = new THREE.LatheGeometry(profile, 8).rotateX(Math.PI / 2).scale(1, 0.64, 1);
        const { array } = slice.attributes.position;
        for (let v = 0; v < array.length; v += 3) {
            array[v + 2] -= trail * Math.abs(array[v]);
        }
        slices.push(slice);
    }

    return mergeGeometries(slices);
}
