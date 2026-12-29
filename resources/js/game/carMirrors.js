import * as THREE from 'three';

/**
 * The player's mirrors (step 7 W7, item 7): a painted picture of a rear view,
 * NOT a live mirror. The owner does not want live mirrors, so nothing here
 * draws the scene a second time: no render target, no camera, and never the
 * sky map (a glass that flips to bright sky would flash).
 *
 * One small texture holds a car's outline from the front and the road behind,
 * painted once for the circuit's light (again only when the rain has come or
 * gone) from colours the game has already. Both glasses are fourteen quads of
 * one mesh. Per side: the road, which slides as the car turns; the rivals
 * behind, the nearest three, where they really are, dark and without lamps;
 * the car's own rear wing edge and tyre (the outline's outer half) on top,
 * which stand still as they do on a real car.
 *
 * The material has the contact shadow's settings (carEffects buildBlobShadow),
 * so it draws with a program every tier has linked already. It takes the place
 * of the glass's own on the mesh; rig.carMaterials.glass stays (Game writes its
 * strength every frame), and so does tier R's glass.
 *
 * Part of carFinish.js's chunk, which calls it for the player's P26 car only,
 * behind visualsV2 and never on tier R. No allocation per frame.
 */

/** Per layer of the mesh, how large its rival is (glass widths, half its width): last frame's, sorted, until it is written again. */
const nearest = new Float64Array(7);
const point = new THREE.Vector3();

const clamp = (value) => Math.max(0, Math.min(1, value));

/** @returns {boolean} false: nothing to warm up; stepMirrors puts the picture on, in the frame's own light */
export function attachMirrors() {
    return false;
}

/**
 * The texture, 128 × 32: 32 columns of outline, then the road, 64 to a glass
 * width, its vanishing point at column 80 and its horizon at 0.53 of the height.
 *
 * @param {Uint8ClampedArray} data
 * @param {object} game  Game (reads circuit, lightingSnap)
 */
function paint(data, { circuit, lightingSnap: snap }) {
    const light = snap.sunColor.clone().add(snap.hemiSky).add(snap.horizonColor);
    // carFinish ASPHALT_ALBEDO.
    const road = new THREE.Color(0x58595b);
    const verge = new THREE.Color(circuit?.terrain.base);
    for (let i = 4096; i--;) {
        const column = i % 128;
        const row = i >> 7;
        let x = Math.abs(column - 79.5);
        let y = row - 16.5;
        let alpha = 1;
        if (column < 32) {
            // From the middle out: the rear wing on its end plate, the body up to the airbox, a tyre. In the trees' shade.
            x = Math.abs(column / 15.5 - 1);
            alpha = x < 0.56 && row < 28 && (x > 0.48 || row > 24) ? 1 : Math.max(6, 31 - 260 * x ** 2, 21 - 4000 * (x - 0.8) ** 4) - row;
            x = -99;
            y = 1;
        }
        // The verge past the road's edge, from the horizon up a line of tree crowns, the sky.
        const sky = 0.6 * clamp(y - 1 - ((x * x * 0.28) % 2));
        const colour = road.clone().lerp(verge, clamp(x / 4.8 + y + 0.5)).multiplyScalar(1 - 0.6 * clamp(y + 0.5))
            .multiply(light).lerp(snap.horizonColor, sky).lerp(snap.zenithColor, (sky * y) / 20);
        // Dark glass, light / (light + 0.3): the sky outshines the road by little, and no light can make it flash.
        // Stretched over the bytes; the material's tint takes the stretch back.
        colour.multiplyScalar(140 / (colour.g + 0.3)).toArray(data, i * 4);
        data[i * 4 + 3] = 255 * alpha;
    }
}

/**
 * Every live, launch and replay frame, in every view, with this frame's poses.
 *
 * @param {object} game  Game (reads carRig, opponents, lightingSnap, circuit, cockpitTunnel, lowPower)
 */
export function stepMirrors(game) {
    const { carRig: rig, lightingSnap: snap } = game;
    const glass = rig.model?.getObjectByName('car-mirror-glass');
    if (!glass) {
        return;
    }
    // Kept on the mesh and worn every frame: a stay on tier R puts the glass's own back.
    const worn = glass.userData;
    if (!worn.material) {
        const map = new THREE.DataTexture(new Uint8ClampedArray(16384), 128, 32);
        map.magFilter = map.minFilter = THREE.LinearFilter;
        worn.material = new THREE.MeshBasicMaterial({ name: 'car-mirror', map, transparent: true });
        worn.geometry = new THREE.PlaneGeometry(1, 1, 14).toNonIndexed();
        worn.slide = 0;
    }
    glass.material = worn.material;
    glass.geometry = worn.geometry;
    const { map, color } = glass.material;
    // Not while the weather eases (atmosphere setWeather): the light settles with it.
    if (worn.wet !== snap.wet && !(map.version && snap.wet % 1)) {
        worn.wet = snap.wet;
        paint(map.image.data, game);
        map.needsUpdate = true;
    }
    // Game eases the tunnel over 0.3 s. The exposure then falls on a phone and opens on a desktop, on top of this.
    color.setScalar(0.37 - game.cockpitTunnel * (game.lowPower ? 0.04 : 0.18));
    // The road behind swings out with the front wheels, and at speed with the yaw (the body's roll): 12 % of the glass at most, under 5 % a frame.
    worn.slide += 0.2 * (0.06 * Math.tanh(4 * rig.frontWheels[0].rotation.y - 58 * rig.body.rotation.z) - worn.slide);
    // At 60 m, or at the fourth one's distance, a rival has shrunk to nothing: none pops in or out.
    const far = Math.max(0.027, nearest.sort()[3]);
    const { position, uv } = glass.geometry.attributes;
    // Layer 0 is the road, 1 to 5 the rivals, 6 the car's own parts.
    for (let layer = 7; layer--;) {
        const other = layer && game.opponents[layer - 1]?.rig?.root;
        // The convex glass (at x 0.486, z 0.28) shows 35°: a metre across, a metre behind it, covers 1.6 of its widths. A car is two metres wide.
        const near = other?.visible ? 1.6 / (0.28 - rig.root.worldToLocal(point.copy(other.position)).z) : 0;
        nearest[layer] = near;
        // Never 0: the uv below divides by it.
        const size = layer > 5 ? 0.21 : layer ? near * clamp((near - far) * 250) + 1e-9 : 1;
        for (let corner = 12; corner--;) {
            // Two triangles on the left mirror, two on the right, all facing the driver. The bits: at the top; at the outboard end.
            const side = corner < 6 ? 1 : -1;
            const top = (2860 >> corner) & 1;
            // Along the glass from its inboard end, 0 to 1. The road vanishes at 0.42, and a rival stands at its bearing from there.
            const middle = layer > 5 ? -0.08 : 0.42 + (side * point.x - 0.486) * near;
            const along = clamp(middle + ((3213 >> corner) & 1 ? size : -size));
            // The glass in the body frame, turned 26° inboard; each layer 0.3 mm before the last. It is four times as wide as
            // high, the road lies 0.63 m under it and a car's airbox 0.32 m over it: 2.52 and 1.28.
            position.setXYZ(
                layer * 12 + corner,
                side * (0.409 + 0.153 * along),
                0.611 + 0.043 * clamp(0.53 + (top ? 1.28 : -2.52) * size),
                0.312 - 0.075 * along - 0.0003 * layer
            );
            uv.setXY(
                layer * 12 + corner,
                layer ? 0.125 + (0.121 / size) * (along - middle) : 0.625 + worn.slide - 0.5 * side * (along - middle),
                top
            );
        }
    }
    position.needsUpdate = uv.needsUpdate = true;
}
