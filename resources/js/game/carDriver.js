import * as THREE from 'three';

/**
 * The driver beside the helmet (step 7 W7, item 12): shoulders with belts,
 * arms, gloves and the steering wheel they hold, for every camera outside the
 * player's car. Its own lazy chunk: carFinish.js loads it on a desktop, behind
 * visualsV2 and never on the rescue tier, and attaches it once per Game, behind
 * the loading screen. The rivals keep the helmet alone: arms would cost each of
 * them a draw call and all these triangles.
 *
 * It brings its own wheel, in the place of the car file's `car-controls`, which
 * is then hidden: that mesh is one piece with its column, so turning it would
 * swing the column too. The car keeps its number of draw calls.
 */

/**
 * What he wears (sRGB): the overalls, the gloves and their cuffs in the
 * cockpit's colours (cockpitMaterials PALETTE.sleeve.suit, cockpitHands
 * GLOVE_COLOURWAY). Repeated here, and held equal by the selftest, because
 * importing them would fetch the cockpit's chunk. Last the rubber of the
 * wheel, the grips and the belts.
 */
const COLOURS = [0x6d6d6e, 0x8b8e93, 0x86888d, 0x3b3a38];

/**
 * The wheel's centre (body frame, m) and the lean of its plane (rad about x):
 * the car file's, 14 mm higher, because the file's cockpit has a false floor
 * 12 mm under its wheel and the lower hand goes down in a corner.
 */
const WHEEL_Y = 0.5496;
const WHEEL_Z = 0.2209;
const LEAN = -0.384;

/**
 * The wheel turns 5.5 times as far as the front wheels, like the one in the
 * driver's view (camera.js wheelRatio), and eases into a stop at 22° (rad):
 * past it the lower hand would go through that floor.
 */
const RATIO = 5.5;
const LOCK = 0.38;

/**
 * His left half (+x), mirrored for the right: tubes as [the axis they run
 * along (0 x, 1 up, 2 forward), whether they lean and turn with the wheel,
 * sides, ...rings]. A ring is, in mm from the wheel's centre, [x, up, forward,
 * two radii, colour (COLOURS' index) + how much of it the cockpit shades]. The
 * arms pass over the bulkhead that the file has across the cockpit, and begin
 * inside the headrest's pads, as a real driver's shoulders do.
 */
const TUBES = [
    // The chest, with a belt over each shoulder.
    [0, 0, 8,
        [0, -22, -205, 47, 78, 0.35], [34, -20, -205, 47, 78, 0.3], [38, -20, -205, 48, 79, 3.2],
        [70, -18, -205, 48, 79, 3.2], [74, -18, -205, 47, 78, 0.3], [135, -8, -215, 42, 60, 0.4]],
    // The arm, the cuff and the back of the hand.
    [2, 0, 9,
        [122, -14, -262, 28, 28, 0.5], [138, 27, -220, 30, 28, 0.3], [138, 30, -172, 30, 28, 0.2],
        [130, 34, -125, 28, 28, 0.1], [123, 36, -88, 25, 25, 0.1], [122, 37, -84, 28, 28, 2.1],
        [119, 34, -60, 25, 25, 2.1], [117, 22, -36, 22, 29, 1.1], [112, 0, 0, 20, 26, 1.2]],
    // The fingers round the grip, and the end of the grip over them.
    [1, 1, 8,
        [109, -33, -3, 17, 17, 1.5], [109, -24, -3, 29, 28, 1.2], [109, -16, -3, 27, 26, 1.5],
        [109, -8, -3, 29, 28, 1.2], [109, 0, -3, 27, 26, 1.5], [109, 8, -3, 29, 28, 1.2],
        [109, 16, -3, 27, 26, 1.5], [109, 24, -3, 29, 28, 1.1], [109, 32, -3, 20, 20, 1.1],
        [108, 33, -3, 16, 16, 3.1], [108, 48, -3, 16, 16, 3.1], [108, 53, -3, 0, 0, 3.1]],
    // The thumb on the wheel's face.
    [0, 1, 5, [66, 17, -20, 0, 0, 1.1], [74, 18, -20, 9, 9, 1.1], [100, 14, -26, 12, 9, 1.1]],
    // The wheel, and its column down to the cockpit's front wall.
    [0, 1, 8, [0, 0, 0, 48, 12, 3.1], [95, 0, 0, 45, 12, 3.1]],
    [2, 0, 5, [0, 0, 5, 13, 13, 3.3], [0, -40, 175, 13, 13, 3.8]],
];

/**
 * Both halves in the wheel's frame: x, up its face, forward along its axis.
 *
 * @returns {{geometry: THREE.BufferGeometry, shares: number[]}}  shares: how much of the wheel's turn each vertex takes
 */
function buildDriver() {
    const points = [];
    const colours = [];
    const shares = [];
    const index = [];
    const tint = new THREE.Color();
    for (const side of [1, -1]) {
        for (const [axis, turns, sides, ...rings] of TUBES) {
            const [cos, sin] = turns ? [1, 0] : [Math.cos(LEAN), Math.sin(LEAN)];
            rings.forEach((ring, r) => {
                for (let i = 0; i < sides; i++) {
                    const angle = ((i + 0.5) * 2 * Math.PI) / sides;
                    const point = ring.slice(0, 3);
                    point[(axis + 1) % 3] += ring[3] * Math.cos(angle);
                    point[(axis + 2) % 3] += ring[4] * Math.sin(angle);
                    const [x, up, forward] = point;
                    const vertex = shares.length;
                    points.push((side * x) / 1000, (up * cos + forward * sin) / 1000, (forward * cos - up * sin) / 1000);
                    tint.set(COLOURS[ring[5] | 0]).multiplyScalar(1 - (ring[5] % 1)).toArray(colours, vertex * 3);
                    // The hand bends at the wrist: all of the turn at the grip, next to none from the cuff back.
                    shares.push(turns || Math.max(0, 1 - Math.abs(ring[2]) / 100) ** 2);
                    if (r) {
                        const next = vertex - i + ((i + 1) % sides);
                        // Mirrored, a face would look inwards: its corners go the other way round.
                        const quad = [vertex - sides, next - sides, next, vertex - sides, next, vertex];
                        index.push(...(side > 0 ? quad : quad.reverse()));
                    }
                }
            });
        }
    }
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.Float32BufferAttribute(points, 3));
    geometry.setAttribute('color', new THREE.Float32BufferAttribute(colours, 3));
    geometry.setIndex(index);
    geometry.computeVertexNormals();
    return { geometry, shares };
}

/**
 * Adds the driver to the player's car, hidden whenever the helmet is
 * (camera.js hides rig.helmet onboard, the level of detail hides its holder).
 *
 * @param {object} game  Game (its carRig, cascadedShadows)
 */
export function attachDriver({ carRig, cascadedShadows }) {
    const { frontWheels, helmet, model, rescueSwap } = carRig;
    const { geometry, shares } = buildDriver();
    // The helmet's material in cloth. Only uniforms differ, so three draws both with one program; that takes the
    // shadow cascades' patch as well, which refreshMaterials puts on before the first draw.
    const driver = new THREE.Mesh(geometry, Object.assign(helmet.material.clone(), {
        roughness: 1, metalness: 0, clearcoat: 0.001, specularIntensity: 0,
    }));
    const fileWheel = model.getObjectByName('car-controls');
    const parts = [geometry.attributes.position, geometry.attributes.normal];
    const rest = parts.map(({ array }) => array.slice());
    // In an array: a number that a closure keeps would be boxed at every store.
    const turned = new Float64Array(1);

    driver.name = 'car-driver';
    // Throws for a car file without that wheel, before anything is added: carFinish.js then keeps the car as it is.
    driver.receiveShadow = fileWheel.receiveShadow;
    // In the picture whenever the helmet is; and the hands leave the sphere that three would measure now.
    driver.frustumCulled = false;
    driver.position.set(0, WHEEL_Y, WHEEL_Z);
    driver.rotation.x = LEAN;
    driver.updateMatrix();

    // The renderer's walk over the scene, before it culls and uploads: updateCarRig has steered the front wheels
    // for this frame, so the hands never lag behind them.
    driver.updateMatrixWorld = () => {
        // The rescue tier shows the car as it always was.
        driver.visible = !rescueSwap.on;
        fileWheel.visible = helmet.visible && rescueSwap.on;
        const turn = LOCK * Math.tanh((RATIO / LOCK) * frontWheels[0].rotation.y);
        // Under 1e-3 rad the grip moves by 0.1 mm: not worth an upload.
        if (helmet.visible && Math.abs(turn - turned[0]) > 1e-3) {
            turned[0] = turn;
            const cos = Math.cos(turn) - 1;
            const sin = Math.sin(turn);
            for (let part = 0; part < 2; part++) {
                const { array } = parts[part];
                for (let i = 0; i < array.length; i += 3) {
                    const x = rest[part][i];
                    const up = rest[part][i + 1];
                    array[i] = x + shares[i / 3] * (x * cos + up * sin);
                    array[i + 1] = up + shares[i / 3] * (up * cos - x * sin);
                }
                parts[part].needsUpdate = true;
            }
        }
        // On the car, not on the helmet, which leans in corners.
        driver.matrixWorld.multiplyMatrices(model.matrixWorld, driver.matrix);
    };
    helmet.add(driver);
    cascadedShadows?.refreshMaterials();
}
