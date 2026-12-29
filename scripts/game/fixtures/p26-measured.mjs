/**
 * What carModel measures on the shipped „Падок P26"
 * (public/game-models/padok-car.glb), rounded to 0.1 mm, for the suites
 * that put the P26 descriptors on a rig without loading the GLB:
 *
 * - P26_LAMP_CENTROIDS: the LOD0 `lights` mesh's vertex centroid per light
 *   id (1 rain, 2 / 3 endplate L / R, 4 / 5 amber mirror L / R), body
 *   frame. The rain light's centroid sits 0.0116 mm off x 0 (quantization);
 *   it stays unsnapped here so the descriptors' centreline tolerance is
 *   exercised.
 * - P26_LAMP_HALF_SIZES: the lit area per light id as carModel measures it
 *   ([half width, half height] seen along the lens axis).
 * - P26_BOUNDS: the LOD0 AABB, wheels included.
 *
 * car-descriptors-selftest holds every number here to a fresh measurement
 * of the GLB (≤ 0.1 mm), so a regenerated or repacked car fails there
 * instead of leaving the importing suites on stale numbers. Deep-frozen:
 * a suite that needs to edit one copies it first.
 */

const deepFreeze = (value) => {
    if (value && typeof value === 'object') {
        Object.values(value).forEach(deepFreeze);
        Object.freeze(value);
    }
    return value;
};

export const P26_LAMP_CENTROIDS = deepFreeze({
    1: [-0.0000116, 0.3494, -2.2979],
    2: [0.4712, 0.763, -2.2657],
    3: [-0.4712, 0.763, -2.2657],
    4: [0.5765, 0.6325, 0.268],
    5: [-0.5765, 0.6325, 0.268],
});

export const P26_LAMP_HALF_SIZES = deepFreeze({
    1: [0.0409, 0.0187],
    2: [0.005, 0.0618],
    3: [0.005, 0.0618],
    4: [0.0256, 0.005],
    5: [0.0256, 0.005],
});

export const P26_BOUNDS = deepFreeze({
    min: [-0.8051, 0, -2.3003],
    max: [0.8051, 0.9819, 2.3003],
});
