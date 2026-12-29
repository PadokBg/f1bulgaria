/**
 * How fast what stands beside the road runs through the picture: the houses
 * (cityMaterial.js) and the people in the grandstands (realStands.js) give way
 * where they would beat.
 */

import * as THREE from 'three';

/** projectionMatrix[1][1] of the chase camera, about 60 degrees high. */
const CHASE_LENS = 1.75;

/** Faster than any car or pan: the camera changed. Metres and radians a second. */
const CUT = Object.freeze({ move: 150, turn: 9 });

/**
 * How the picture moves: metres a second of the lens and radians a second of
 * its turn, from two frames that follow one another. A cut says nothing about
 * speed: the last value holds for that frame, and the next one starts afresh.
 *
 * @returns {{move: THREE.Vector3, turn: THREE.Vector3, lens: THREE.Vector2, update: (dt: number, camera: THREE.Camera) => void}}
 */
export function pictureMotion() {
    const move = new THREE.Vector3();
    const turn = new THREE.Vector3();
    const lens = new THREE.Vector2(1, 0);
    const at = new THREE.Vector3();
    const facing = new THREE.Quaternion();
    const nextAt = new THREE.Vector3();
    const nextFacing = new THREE.Quaternion();
    const step = new THREE.Vector3();
    const spin = new THREE.Vector3();
    let known = false;
    let fresh = true;

    return {
        move,
        turn,
        lens,
        update(dt, camera) {
            lens.x = Math.max(0.8, camera.projectionMatrix.elements[5] / CHASE_LENS);
            if (!(dt > 0)) {
                return;
            }
            camera.getWorldPosition(nextAt);
            camera.getWorldQuaternion(nextFacing);
            if (known) {
                step.subVectors(nextAt, at).divideScalar(dt);
                facing.invert().premultiply(nextFacing);
                const sign = facing.w < 0 ? -2 : 2;
                spin.set(facing.x, facing.y, facing.z).multiplyScalar(sign / dt);
                if (step.lengthSq() > CUT.move ** 2 || spin.lengthSq() > CUT.turn ** 2) {
                    fresh = true;
                } else {
                    // Calm at once, busy again only after a while: hands that correct the wheel would switch the windows on and off.
                    const share = (now, held) => (fresh ? 1 : 1 - Math.exp(-dt / (now.lengthSq() < held.lengthSq() ? 0.8 : 0.12)));
                    move.lerp(step, share(step, move));
                    turn.lerp(spin, share(spin, turn));
                    fresh = false;
                }
            }
            at.copy(nextAt);
            facing.copy(nextFacing);
            known = true;
        },
    };
}

/** @type {WeakMap<THREE.Group, ReturnType<typeof pictureMotion>>} */
const followed = new WeakMap();

/**
 * The one motion of a track group, kept up by its update.
 *
 * @param {THREE.Group} trackGroup
 * @returns {ReturnType<typeof pictureMotion>}
 */
export function motionOf(trackGroup) {
    let motion = followed.get(trackGroup);
    if (!motion) {
        motion = pictureMotion();
        followed.set(trackGroup, motion);
        const { update } = trackGroup.userData;
        trackGroup.userData.update = (dt, camera, windTime) => {
            update?.(dt, camera, windTime);
            motion.update(dt, camera);
        };
    }

    return motion;
}

/** The uniforms that PASSING reads. */
export const passingUniforms = (motion) => ({ uPassMove: { value: motion.move }, uPassTurn: { value: motion.turn }, uPassLens: { value: motion.lens } });

/**
 * GLSL: how a wall runs through this pixel. `at`: the place on it, `side`: the level direction along it (both in the world); returns the
 * metres of it that pass in a second and the degrees of the picture that one metre fills.
 */
export const PASSING = `uniform vec3 uPassMove;
uniform vec3 uPassTurn;
uniform vec2 uPassLens;
vec2 passing( vec3 at, vec3 side ) {
	vec3 ray = at - cameraPosition;
	float away = max( 0.5, length( ray ) );
	vec3 face = vec3( - side.z, 0.0, side.x );
	vec3 move = uPassMove + cross( uPassTurn, ray );
	float into = dot( face, ray );
	into = ( into < 0.0 ? - 1.0 : 1.0 ) * max( abs( into ), 0.04 * away );
	return vec2( abs( dot( side, move - ray * ( dot( face, move ) / into ) ) ), 57.3 * uPassLens.x * length( cross( side, ray ) ) / ( away * away ) );
}`;
