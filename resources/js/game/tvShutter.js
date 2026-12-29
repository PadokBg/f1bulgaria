/**
 * The shutter of the replay's television cameras. Their long lenses follow
 * the car, so the world behind it runs through the picture, and a wood cut out
 * leaf by leaf against photographed clouds then beats like a flash: a quarter
 * of a window turns over again and again. A real camera's picture is never that
 * sharp there. Its shutter stays open for a moment and smears what passes along
 * the pan, while the car it follows stays crisp. So does this one: every pixel
 * gathers the picture along the way that its place in the world went through the
 * frame meanwhile, found from the depth and the frame before.
 *
 * A finish of the grade pass of its own (postfx.js GradePass.television), taken
 * only while a television camera draws, the one on the car too: the player's
 * cameras keep their programs and their text. The older streaks from the middle
 * of the picture (postfx.js, speed blur) are not in it: they smeared what stood
 * still. A camera that does not move, or a replay on hold, is sharp.
 */

import * as THREE from 'three';

/**
 * tau       seconds the shutter is open: the whole of one of a broadcast's 25 pictures a second
 * glow      seconds that a paler trail of the picture reaches over, and its `share`: trees that pass a bright sky five times a
 *           second are too slow for the shutter alone
 * most      longest smear, share of the picture's height
 * least     a frame's least time, seconds
 * grow      metres round the car's box that move with it
 * beside    metres from the car over which the ground beside it, where its shade lies, takes up the smear …
 * rides     … and how far from the car the lens stands where that is all of it: one that rides on the car sees the road go by at its wheels
 */
export const TV_SHUTTER = Object.freeze({ tau: 1 / 25, glow: 1 / 6, share: 0.4, most: 0.3, least: 1 / 240, grow: 0.12, beside: [1.5, 5], rides: [4, 12] });

/** The longest trail there is, and the seconds in which it comes and goes. */
const LONG = Object.freeze({ glow: 0.45, share: 0.95, most: 1.6, seconds: 0.5 });

/**
 * Where something large passes close behind one another (crowns before a lake, a stand and dark houses, white tents, the sun between
 * trees) the trail is longer: metres of the lap from and to, and how much of the way from TV_SHUTTER to LONG.
 */
export const LONG_TRAILS = Object.freeze({
    albert_park: [[500, 1000, 0.8]],
    baku: [[2500, 3000, 0.6]],
    imola: [[3000, 3500, 0.6]],
    interlagos: [[1000, 1500, 1]],
    miami: [[1500, 2000, 0.6], [2000, 2500, 1]],
    monza: [[3000, 3500, 0.8]],
    red_bull_ring: [[1000, 1500, 0.6]],
    silverstone: [[4500, 5000, 0.6]],
    spa: [[3500, 4000, 0.6]],
});

/**
 * Where the camera on the car sees the red nose go in and out of the trees' shade several times a second: there the car's red is a
 * little less deep, so that it is no saturated red to the eye that such a beat harms (WCAG 2.3.1). Metres and share as above.
 */
export const CALM_RED = Object.freeze({
    imola: [[2500, 3000, 1]],
});

/**
 * @param {Record<string, number[][]>} stretches  LONG_TRAILS or CALM_RED
 * @param {string} slug                           The circuit's
 * @param {number} metre                          Where on the lap the filmed car is
 * @returns {number} 0..1
 */
export function stretchAt(stretches, slug, metre) {
    for (const stretch of stretches[slug] ?? []) {
        if (metre >= stretch[0] && metre < stretch[1]) {
            return stretch[2];
        }
    }

    return 0;
}

/** Part of the way from `now` to `target`, all of it in LONG.seconds; at a cut at once. */
const eased = (now, target, step) => (target > now ? Math.min(target, now + step) : Math.max(target, now - step));

/** What the chase program does before the lens's veil: the streaks of the speed, by the older text or the sky's (skyClouds.js). */
const STREAKS = /vec2 dir = uv - uCenter;[\s\S]*?(?=#ifdef PADOK_LENS_VEIL\s+if \(uLensGain\.x > 0\.0\))/;

const HEAD = /* glsl */ `
        uniform vec4 uTvShutter;
        uniform float uTvMost;
        uniform mat4 uTvWas;
        uniform mat4 uTvCar;
        uniform vec3 uTvBox;
        uniform vec2 uTvBeside;
        uniform float uTvRed;
        // 0 on what moves with the car, 1 on the world.
        float tvWorld(vec2 uv, float depth) {
            vec4 at = uTvCar * vec4(vec3(uv, depth) * 2.0 - 1.0, 1.0);
            vec3 place = at.xyz / at.w;
            vec3 off = max(abs(place) - uTvBox, 0.0);
            if (max(off.x, max(off.y, off.z)) <= 0.0) return 0.0;
            // The ground beside it holds its shade.
            return place.y > 0.3 - uTvBox.y ? 1.0 : smoothstep(uTvBeside.x, uTvBeside.y, length(off.xz));
        }
        // The mean of the picture along a way through this pixel.
        vec3 tvSmear(vec2 uv, vec2 streak, vec3 own, float shift) {
            float len = length(streak * vec2(uAspect, 1.0));
            streak *= min(1.0, uTvMost / max(len, 1e-6));
            float px = min(len, uTvMost) * float(textureSize(tDiffuse, 0).y);
            if (px < 0.75) return own;
            int taps = int(clamp(ceil(px / 3.0), 3.0, 48.0));
            vec3 sum = vec3(0.0);
            float weight = 0.0;
            for (int i = 0; i < 48; i++) {
                if (i >= taps) break;
                vec2 q = uv - streak * ((float(i) + shift) / float(taps) - 0.5);
                if (q.x < 0.0 || q.x > 1.0 || q.y < 0.0 || q.y > 1.0) continue;
                // The car's own colours stay on the car.
                float w = tvWorld(q, textureLod(tDepth, q, 0.0).r) > 0.0 ? 1.0 : 0.0;
                sum += textureLod(tDiffuse, q, 0.0).rgb * w;
                weight += w;
            }

            return weight > 0.0 ? sum / weight : own;
        }
        vec3 tvPicture(vec2 uv) {
            vec3 own = texture2D(tDiffuse, uv).rgb;
            if (uTvShutter.x <= 0.0) return own;
            float depth = textureLod(tDepth, uv, 0.0).r;
            float world = tvWorld(uv, depth);
            if (world <= 0.0) {
                own.gb += 0.5 * uTvRed * max(0.0, 0.34 * own.r - own.g - own.b);

                return own;
            }
            vec2 here = uv * 2.0 - 1.0;
            vec4 was = uTvWas * vec4(here, depth * 2.0 - 1.0, 1.0);
            if (was.w <= 1e-6) return own;
            // The way this place goes in a second, shares of the picture.
            vec2 way = (here - was.xy / was.w) * (0.5 * uTvShutter.x * world);
            float shift = fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715))));
            vec3 sharp = tvSmear(uv, way * uTvShutter.y, own, shift);

            return uTvShutter.w > 0.0 ? mix(sharp, tvSmear(uv, way * uTvShutter.z, own, fract(shift + 0.618)), uTvShutter.w) : sharp;
        }

        void main() {`;

/**
 * The chase program's text with the shutter in the place of its streaks.
 *
 * @param {string} chase
 * @returns {string|null} Null where that text is another one: then television draws as before
 */
export function televisionText(chase) {
    if (!STREAKS.test(chase) || chase.split('void main() {').length !== 2) {
        return null;
    }

    return chase.replace(STREAKS, 'col = tvPicture(uv);\n                ').replace('void main() {', HEAD);
}

const _world = new THREE.Matrix4();
const _middle = new THREE.Matrix4();
const _place = new THREE.Vector3();

/**
 * Gives a grade pass its television finish. The pass links, warms and draws it (GradePass.extraPrograms, television).
 *
 * @param {object} pass  postfx.js createGradePass
 * @returns {{material: THREE.ShaderMaterial, on: boolean, update: (tv: boolean, dt: number, cut: number, camera: THREE.PerspectiveCamera, rig: object, trail?: number, red?: number) => void}|null}
 */
export function createTvShutter(pass) {
    const text = televisionText(pass.chaseMaterial.fragmentShader);
    if (text === null) {
        console.warn('The television shutter found another grade; television draws without it.');

        return null;
    }
    const own = {
        /** Frames a second (0: sharp), seconds open, seconds and share of the trail */
        uTvShutter: { value: new THREE.Vector4(0, TV_SHUTTER.tau, TV_SHUTTER.glow, TV_SHUTTER.share) },
        uTvMost: { value: TV_SHUTTER.most },
        /** A place in this picture (clip space) to where it was in the one before */
        uTvWas: { value: new THREE.Matrix4() },
        /** … and to metres from the middle of the car's box */
        uTvCar: { value: new THREE.Matrix4() },
        uTvBox: { value: new THREE.Vector3() },
        uTvBeside: { value: new THREE.Vector2(...TV_SHUTTER.beside) },
        /** How much of its deepest red the car gives up */
        uTvRed: { value: 0 },
    };
    const material = new THREE.ShaderMaterial({
        name: 'PadokGradeTelevision',
        defines: { ...pass.chaseMaterial.defines },
        uniforms: { ...pass.uniforms, ...own },
        vertexShader: pass.chaseMaterial.vertexShader,
        fragmentShader: text,
        depthTest: false,
        depthWrite: false,
    });
    const before = new THREE.Matrix4();
    let known = false;
    let lastCut = 0;
    let trailed = 0;
    const shutter = {
        material,
        /** Whether the grade draws with it in this frame */
        on: false,
        /**
         * Once a frame, after the camera has moved.
         *
         * @param {boolean} tv   A television camera draws
         * @param {number} dt    Seconds since the frame before; 0 on hold
         * @param {number} cut   A serial that grows with every cut
         * @param {THREE.PerspectiveCamera} camera
         * @param {{body: THREE.Object3D, descriptors?: {bounds?: {min: number[], max: number[]}}}} rig  The car it follows
         * @param {number} [trail]  stretchAt(LONG_TRAILS) of that car
         * @param {number} [red]    stretchAt(CALM_RED) of it
         */
        update(tv, dt, cut, camera, rig, trail = 0, red = 0) {
            shutter.on = tv;
            own.uTvShutter.value.x = 0;
            if (!tv) {
                known = false;

                return;
            }
            const same = known && cut === lastCut;
            const step = same ? dt / LONG.seconds : 1;
            trailed = eased(trailed, trail, step);
            own.uTvRed.value = eased(own.uTvRed.value, red, step);
            if (same && dt > 1e-3) {
                const shown = own.uTvShutter.value;
                shown.x = 1 / Math.max(dt, TV_SHUTTER.least);
                shown.z = THREE.MathUtils.lerp(TV_SHUTTER.glow, LONG.glow, trailed);
                shown.w = THREE.MathUtils.lerp(TV_SHUTTER.share, LONG.share, trailed);
                own.uTvMost.value = THREE.MathUtils.lerp(TV_SHUTTER.most, LONG.most, trailed);
                _world.multiplyMatrices(camera.matrixWorld, camera.projectionMatrixInverse);
                own.uTvWas.value.multiplyMatrices(before, _world);
                const bounds = rig.descriptors?.bounds;
                if (bounds) {
                    const { min, max } = bounds;
                    const { grow } = TV_SHUTTER;
                    own.uTvBox.value.set((max[0] - min[0]) / 2 + grow, (max[1] - min[1]) / 2 + grow, (max[2] - min[2]) / 2 + grow);
                    rig.body.updateWorldMatrix(true, false);
                    const { beside, rides } = TV_SHUTTER;
                    const away = _place.setFromMatrixPosition(rig.body.matrixWorld).distanceTo(camera.position);
                    const share = THREE.MathUtils.clamp((away - rides[0]) / (rides[1] - rides[0]), 0.02, 1);
                    own.uTvBeside.value.set(beside[0] * share, beside[1] * share);
                    own.uTvCar.value.copy(rig.body.matrixWorld).invert().multiply(_world)
                        .premultiply(_middle.makeTranslation(-(max[0] + min[0]) / 2, -(max[1] + min[1]) / 2, -(max[2] + min[2]) / 2));
                }
            }
            before.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
            lastCut = cut;
            known = true;
        },
    };
    pass.television = shutter;
    pass.extraPrograms.push(material);

    return shutter;
}
