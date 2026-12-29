/**
 * Track dressing (step 7 W2.4, pulled into W1 for the Game chunk's byte
 * budget): the set pieces only a few circuits carry, `circuit.landmark`.
 * Monaco's harbour (three's Water, a planar reflection, on desktop),
 * Suzuka's ferris wheel and, since step 7 W2 (D7-8c), the neon of the Las
 * Vegas Strip.
 *
 * WHY a chunk of its own: three's Water and these builders weighed 3.5 KB
 * gzip in the Game chunk, which every phone downloads before its first
 * race, and 21 of 24 circuits never use them. Game.js imports this module
 * only when the circuit has a landmark, alongside the track textures, and
 * #warmup waits for it, so the pieces are in the scene before the CSM
 * refresh and the program compile, behind the loading screen, as they were
 * when decor.js built them. A failed chunk load leaves the circuit without
 * its landmark, never a failed game.
 *
 * The harbour and wheel builders are decor.js's: the same geometry,
 * materials and animation. Step 7 W6: the harbour runs along 1,500–2,560 m
 * of Monaco's lap, where every flash window is full. So its water is calm and
 * carries no sun glints, its mirror pass goes by the nearest water and its
 * yachts ride in the outer basin (the berths nearer the road are rows of the
 * track file, scenery.js). Suzuka's wheel shows the cars its face instead of
 * its edge. Nothing here feeds the sim, the TV sight index, the stand bounds
 * or the overhead occluders.
 *
 * Never import scenery.js here (trackside.js's chunk holds it): a module two
 * lazy chunks share becomes a third file, one more request before `ready`.
 */

import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { Water } from 'three/examples/jsm/objects/Water.js';
import { finishInstanced, hashNoise, pointAt, sampleHeight } from './decor.js';
import { applyPatch } from './materialPatch.js';
import { buildNightMark } from './nightMarks.js';

/** Colours (were decor.js DECOR.water / yacht / wheelSteel). */
const DRESSING = {
    water: 0x14507a,
    // scenery.js PAINT.water
    sheet: 0x2f5867,
    yacht: 0xf2f3f5,
    wheelSteel: 0xe8eaee,
};

const UP = new THREE.Vector3(0, 1, 0);

/**
 * The harbour's mirror is a second render of the scene: only within this many
 * metres of the nearest water. Past them the chase camera's picture holds
 * half a percent of water at most, and it reflects one plain colour.
 */
const MIRROR_REACH = 130;

/**
 * What the mirror draws, by group name, beside the houses (their sight tag)
 * and the yachts. The road with its fences, boards, posts and cars is 70 draws
 * more: on the near shore it cannot show in the water, on the far one it is
 * specks.
 */
const MIRRORED = ['atmosphere', 'backdrop', 'scenery', 'terrain-layer', 'vegetation'];

/**
 * No yacht nearer to the road's edge, metres: the track file's own rows moor
 * boats from 60 to 150 m out (all seven flash windows of Monaco are full), and
 * a row can be moved when a read fails.
 */
const YACHT_ROOM = 155;

/**
 * Suzuka's wheel, turned from facing its own point of the lap (radians): on
 * the run to the chicane, from 4,500 m on, the cars see 96 to 100 % of its
 * width; face to the road they would see 69 to 91 %.
 */
const WHEEL_TURN = -0.52;

/**
 * Builds the circuit's landmark into a built track group: the group joins
 * it, its animation joins the decor animations Game ticks
 * (userData.animations) and its GPU resources outside the scene traverse
 * join the track's disposables (userData.disposables, mesh.js). Every mesh
 * receives shadows and none casts one, as Game's constructor pass leaves
 * the decor these pieces were part of. Game.js's whole wiring.
 *
 * @param {THREE.Object3D} trackGroup buildTrackMeshes' group
 * @param {import('./track.js').Track} track
 * @param {import('./circuits.js').CircuitStyle} circuit
 * @param {boolean} lowPower Phones: a plain plane instead of Water's reflection, a half-size neon atlas
 * @returns {THREE.Group|null} null when the circuit has no landmark built here
 */
export function attachDressing(trackGroup, track, circuit, lowPower) {
    const type = circuit.landmark?.type;
    let built = null;
    if (type === 'ferris_wheel') {
        built = buildFerrisWheel(track, circuit, trackGroup.userData.sampler);
    } else if (type === 'harbor') {
        built = buildHarbor(track, circuit, { lowPower: lowPower === true });
    } else if (type === 'neon') {
        built = buildNeon(trackGroup, track, circuit, lowPower === true);
    } else if (type === 'towers' || type === 'hotel') {
        built = buildNightMark(track, circuit);
    }
    if (built === null) {
        return null;
    }
    built.group.traverse((object) => {
        if (object.isMesh) {
            object.receiveShadow = true;
            object.castShadow = false;
        }
    });
    trackGroup.add(built.group);
    // The neon has no animation: a static sign cannot strobe (the flash rule).
    if (built.animate) {
        trackGroup.userData.animations?.push(built.animate);
    }
    trackGroup.userData.disposables?.push(...(built.disposables ?? []));

    return built.group;
}

// ── Ориентири ────────────────────────────────────────────────────────────

/**
 * Локалната рамка на пристанището: център и ориентация по трасето. Същата
 * рамка ползва и terrain.js за снишаването на терена под водата.
 *
 * @param {import('./track.js').Track} track
 * @param {{along: number, side: number, dist: number, width: number, depth: number, waterY: number}} cfg
 */
function harborFrame(track, cfg) {
    const p = pointAt(track, cfg.along);

    return {
        cx: p.x + p.nx * cfg.side * cfg.dist,
        cz: p.z + p.nz * cfg.side * cfg.dist,
        yaw: Math.atan2(p.tx, p.tz),
    };
}

/**
 * Пристанището на Монако: вода с движещи се вълни и бели яхти. Десктоп —
 * Water (планарно отражение, 512² RT) с процедурна нормална карта, пропускано
 * когато камерата е далече (MIRROR_REACH), водата е извън кадъра или сцената
 * се рисува направо на canvas-а (tier R, Low); телефон — обикновена плоскост
 * със същата анимирана нормала, без втори pass.
 *
 * @param {import('./track.js').Track} track
 * @param {import('./circuits.js').CircuitStyle} circuit
 * @param {object} opts
 * @returns {{group: THREE.Group, animate: (dt: number) => void, disposables: Array<{dispose: () => void}>}}
 */
function buildHarbor(track, circuit, opts) {
    const cfg = circuit.landmark;
    const frame = harborFrame(track, cfg);
    const group = new THREE.Group();
    const disposables = [];

    // Ширината ляга по нормалата на трасето, дълбочината — по тангентата
    // (рамката на harborFrame, за да съвпадне с терена). Лежи чрез завъртане
    // на меша, не на геометрията: Water отразява спрямо своята +z ос.
    const waterGeometry = new THREE.PlaneGeometry(cfg.width, cfg.depth);

    const normals = makeWaterNormals();
    let water;
    let tick;

    if (!opts.lowPower) {
        water = new Water(waterGeometry, {
            textureWidth: 512,
            textureHeight: 512,
            waterNormals: normals,
            sunColor: 0x000000, // no glints
            waterColor: DRESSING.water,
            distortionScale: 2.5,
            // Мъглата на атмосферата е кръпка по материалите на three; чуждият
            // ShaderMaterial на Water стои извън нея.
            fog: false,
        });
        water.material.uniforms.size.value = 6;

        const inner = water.onBeforeRender;
        const { mirrorSampler } = water.material.uniforms;
        const mirror = mirrorSampler.value;
        const plain = plainMirror(circuit.atmosphere.fogColor);

        // Hides for the pass what the water does not show. Never a light, nor
        // what holds one (the player's car: its exhaust): the number of
        // lights is in every program's key.
        const hidden = [];
        const holders = new WeakMap();
        const thin = (parent) => {
            for (const child of parent.children) {
                if (!child.visible || child === group || child.userData.sight || MIRRORED.includes(child.name)) {
                    continue;
                }
                if (!holders.has(child)) {
                    holders.set(child, child === group.parent || child.getObjectByProperty('isLight', true) !== undefined);
                }
                if (holders.get(child)) {
                    thin(child);
                } else {
                    child.visible = false;
                    hidden.push(child);
                }
            }
        };

        // The camera and its view in the sheet's own axes, where the sheet's
        // box is exact: three culls it by a sphere 360 m round.
        waterGeometry.computeBoundingBox();
        const sheet = waterGeometry.boundingBox;
        const toSheet = new THREE.Matrix4();
        const eye = new THREE.Vector3();
        const clip = new THREE.Matrix4();
        const view = new THREE.Frustum();
        water.onBeforeRender = (renderer, scene, camera) => {
            eye.setFromMatrixPosition(camera.matrixWorld);
            // three writes it in its own onBeforeRender, which the ways past it below never call.
            water.material.uniforms.eye.value.copy(eye);
            eye.applyMatrix4(toSheet.copy(water.matrixWorld).invert());
            // Straight to the canvas (tier R, Low) every material's program
            // holds the tone curve; the mirror's target takes none, so a pass
            // there would link them all once more, in the middle of a lap.
            const mirrored = renderer.getRenderTarget() !== null && sheet.distanceToPoint(eye) < MIRROR_REACH;
            mirrorSampler.value = mirrored ? mirror : plain;
            clip.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse).multiply(water.matrixWorld);
            if (!mirrored || !view.setFromProjectionMatrix(clip).intersectsBox(sheet)) {
                return;
            }
            thin(scene);
            try {
                inner(renderer, scene, camera);
            } finally {
                for (const object of hidden) {
                    object.visible = true;
                }
                hidden.length = 0;
            }
        };

        disposables.push({
            dispose() {
                mirror.renderTarget?.dispose();
                plain.dispose();
                normals.dispose();
            },
        });
        tick = (dt) => {
            water.material.uniforms.time.value += dt * 0.6;
        };
    } else {
        normals.repeat.set(8, 10);
        water = new THREE.Mesh(
            waterGeometry,
            new THREE.MeshStandardMaterial({ color: DRESSING.water, metalness: 0.4, roughness: 0.15, normalMap: normals, normalScale: new THREE.Vector2(0.35, 0.35) })
        );
        tick = (dt) => {
            normals.offset.x = (normals.offset.x + dt * 0.02) % 1;
            normals.offset.y = (normals.offset.y + dt * 0.013) % 1;
        };
    }
    water.rotation.set(-Math.PI / 2, 0, frame.yaw);
    water.position.set(frame.cx, cfg.waterY, frame.cz);
    group.add(water);

    // Яхтите: корпус + кабина в една геометрия, инстанцирани из залива.
    const hull = new THREE.BoxGeometry(3.2, 1.4, 11);
    hull.translate(0, 0.7, 0);
    const cabin = new THREE.BoxGeometry(2.2, 1.3, 4.2);
    cabin.translate(0, 2.0, -0.8);
    const yachtGeometry = mergeGeometries([hull, cabin], false);
    hull.dispose();
    cabin.dispose();

    const capacity = 14;
    const yachts = new THREE.InstancedMesh(
        yachtGeometry,
        new THREE.MeshStandardMaterial({ color: DRESSING.yacht, metalness: 0.2, roughness: 0.4 }),
        capacity
    );

    const matrix = new THREE.Matrix4();
    const quaternion = new THREE.Quaternion();
    const position = new THREE.Vector3();
    const scale = new THREE.Vector3();
    const p = pointAt(track, cfg.along);
    const { xs, zs, halfWidths } = track;
    let placed = 0;

    for (let n = 0; n < 200 && placed < capacity; n++) {
        // u по нормалата (ширината на залива), v по тангентата (дълбочината).
        // 40 m clear of the sheet's sides: the land around reaches in by a cell of the terrain.
        const u = (hashNoise(n * 3.1) - 0.5) * (cfg.width - 80);
        const v = (hashNoise(n * 7.7) - 0.5) * (cfg.depth - 80);
        const s = 0.7 + hashNoise(n * 5.3) * 0.8;

        position.set(
            frame.cx + p.nx * u + p.tx * v,
            cfg.waterY,
            frame.cz + p.nz * u + p.tz * v
        );
        if (xs.some((x, i) => Math.hypot(x - position.x, zs[i] - position.z) < halfWidths[i] + YACHT_ROOM)) {
            continue;
        }
        quaternion.setFromAxisAngle(UP, hashNoise(n * 11.3) * Math.PI * 2);
        scale.set(s, s, s);
        yachts.setMatrixAt(placed++, matrix.compose(position, quaternion, scale));
    }

    finishInstanced(yachts, placed, false);
    group.add(yachts);

    return { group, animate: tick, disposables };
}

/**
 * What the water reflects without a mirror pass: half the colour of the flat
 * sheets on the other circuits (scenery.js: water with a sixth of the haze),
 * linear as the mirror's own target. On screen that is their level, about
 * 0.11 of the maximum luminance; half of the plain haze was a white sheet,
 * an empty mirror would leave a black lake.
 *
 * @param {number} haze circuit.atmosphere.fogColor
 * @returns {THREE.DataTexture}
 */
function plainMirror(haze) {
    const { r, g, b } = new THREE.Color(DRESSING.sheet).lerp(new THREE.Color(haze), 0.17);
    const texture = new THREE.DataTexture(Uint8Array.from([r, g, b, 2], (share) => Math.round(share * 127.5)), 1, 1);
    texture.needsUpdate = true;

    return texture;
}

/**
 * How steep the harbour's waves are. A low camera sees the water flat, where
 * its reflectance follows every tilt: at 6 one ripple took it from 0.19 to
 * 0.65 of the maximum luminance, and the car's speed made that a flicker. At
 * this slope (1 degree, 3 at most) no ripple reaches the flash meter's step
 * of 0.10.
 */
const WAVE_SLOPE = 0.2;

/**
 * Безшевна нормална карта на вода: шест сумирани синусоиди с цели периоди
 * по плочката (256²), без DOM.
 *
 * @returns {THREE.DataTexture}
 */
function makeWaterNormals() {
    const size = 256;
    const waves = [
        [3, 1, 0.9], [1, 4, 0.7], [5, 3, 0.5], [2, -5, 0.45], [7, 2, 0.3], [-4, 6, 0.25],
    ];
    const height = new Float32Array(size * size);
    for (let y = 0; y < size; y++) {
        for (let x = 0; x < size; x++) {
            let h = 0;
            for (const [kx, ky, amp] of waves) {
                h += Math.sin(((kx * x + ky * y) / size) * Math.PI * 2) * amp;
            }
            height[y * size + x] = h * 0.5 + 0.5;
        }
    }

    const data = new Uint8Array(size * size * 4);
    for (let y = 0; y < size; y++) {
        for (let x = 0; x < size; x++) {
            const l = height[y * size + ((x + size - 1) % size)];
            const r = height[y * size + ((x + 1) % size)];
            const d = height[((y + size - 1) % size) * size + x];
            const u = height[((y + 1) % size) * size + x];
            const nx = (l - r) * WAVE_SLOPE;
            const ny = (d - u) * WAVE_SLOPE;
            const len = Math.hypot(nx, ny, 1);
            const o = (y * size + x) * 4;
            data[o] = Math.round((nx / len * 0.5 + 0.5) * 255);
            data[o + 1] = Math.round((ny / len * 0.5 + 0.5) * 255);
            data[o + 2] = Math.round((1 / len * 0.5 + 0.5) * 255);
            data[o + 3] = 255;
        }
    }

    const texture = new THREE.DataTexture(data, size, size, THREE.RGBAFormat);
    texture.wrapS = THREE.RepeatWrapping;
    texture.wrapT = THREE.RepeatWrapping;
    texture.magFilter = THREE.LinearFilter;
    texture.minFilter = THREE.LinearMipmapLinearFilter;
    texture.generateMipmaps = true;
    texture.needsUpdate = true;

    return texture;
}

/**
 * Виенското колело на Мотопия зад стартовата права на Сузука — бяла стомана,
 * цветни кабинки, бавно въртене. Кабинките висят изправени, докато колелото
 * се върти (иначе на 26 m радиус наклонът им се чете).
 *
 * @param {import('./track.js').Track} track
 * @param {import('./circuits.js').CircuitStyle} circuit
 * @param {object} sampler
 * @returns {{group: THREE.Group, animate: (dt: number) => void}}
 */
function buildFerrisWheel(track, circuit, sampler) {
    const cfg = circuit.landmark;
    const p = pointAt(track, cfg.along);
    const cx = p.x + p.nx * cfg.side * cfg.dist;
    const cz = p.z + p.nz * cfg.side * cfg.dist;
    const baseY = sampleHeight(sampler, cx, cz);

    const radius = 26;
    const hubY = radius + 6;

    const group = new THREE.Group();
    group.position.set(cx, baseY, cz);
    // С лице към трасето, завъртяно към колите, които идват срещу него.
    group.rotation.y = Math.atan2(p.x - cx, p.z - cz) + WHEEL_TURN;

    const steel = new THREE.MeshStandardMaterial({ color: DRESSING.wheelSteel, metalness: 0.55, roughness: 0.4 });

    // Носеща конструкция: две А-рамки към главината.
    const legs = [];
    for (const s of [-1, 1]) {
        for (const lean of [-0.28, 0.28]) {
            const leg = new THREE.BoxGeometry(0.9, hubY * 1.06, 0.9);
            leg.rotateX(lean);
            leg.translate(s * 3.4, hubY / 2, lean * -6);
            legs.push(leg);
        }
    }
    const hub = new THREE.CylinderGeometry(1.4, 1.4, 8.4, 10);
    hub.rotateZ(Math.PI / 2);
    hub.translate(0, hubY, 0);
    legs.push(hub);

    const legGeometry = mergeGeometries(legs, false);
    for (const g of legs) {
        g.dispose();
    }
    group.add(new THREE.Mesh(legGeometry, steel));

    // Въртящата се част: обръч + спици.
    const spinning = new THREE.Group();
    spinning.position.y = hubY;
    group.add(spinning);

    const rim = new THREE.TorusGeometry(radius, 0.9, 8, 44);
    const parts = [rim];
    for (let s = 0; s < 8; s++) {
        const spoke = new THREE.BoxGeometry(0.5, radius * 2, 0.5);
        spoke.rotateZ((s * Math.PI) / 8);
        parts.push(spoke);
    }
    const wheelGeometry = mergeGeometries(parts, false);
    for (const g of parts) {
        g.dispose();
    }
    spinning.add(new THREE.Mesh(wheelGeometry, steel));

    // Кабинките: в родителя (не във въртящата се група), преизчисляват се на
    // кадър, за да останат изправени. Движат се → без сфера/culling.
    const gondolaCount = 14;
    const gondolas = new THREE.InstancedMesh(
        new THREE.BoxGeometry(2.4, 2.6, 1.8),
        new THREE.MeshStandardMaterial({ color: 0xffffff, metalness: 0.1, roughness: 0.6 }),
        gondolaCount
    );
    const palette = [0xd94f4f, 0x4f7fd9, 0xe0c24f, 0x5ad07a, 0xc94fd9, 0xe8834e, 0x58c8d4];
    const colour = new THREE.Color();
    for (let n = 0; n < gondolaCount; n++) {
        colour.set(palette[n % palette.length]);
        gondolas.setColorAt(n, colour);
    }
    if (gondolas.instanceColor) {
        gondolas.instanceColor.needsUpdate = true;
    }
    gondolas.frustumCulled = false;
    group.add(gondolas);

    let angle = 0;
    const matrix = new THREE.Matrix4();

    const placeGondolas = () => {
        for (let n = 0; n < gondolaCount; n++) {
            const a = angle + (n * Math.PI * 2) / gondolaCount;
            matrix.identity();
            matrix.setPosition(Math.cos(a) * radius, hubY + Math.sin(a) * radius - 1.6, 0);
            gondolas.setMatrixAt(n, matrix);
        }
        gondolas.instanceMatrix.needsUpdate = true;
    };
    placeGondolas();

    const animate = (dt) => {
        angle += dt * 0.06;
        spinning.rotation.z = angle;
        placeGondolas();
    };

    return { group, animate };
}

// ── Неонът на Стрип-а (Лас Вегас) ────────────────────────────────────────

/**
 * Strip neon colours (sRGB): generic, no brand. Red and orange stay out on
 * purpose: a passing saturated red is what the flash meter's red rule counts
 * (scripts/game/lib/flash-meter.mjs, R / (R + G + B) ≥ 0.8 in linear light).
 */
const NEON_COLOURS = ['#ff3fd8', '#2fe6ff', '#ffc23d', '#9a6bff', '#5dff8f', '#ff7ac8', '#58a6ff', '#c58bff'];

/**
 * The Strip's layout rules (metres; lap metres for the gaps) and its light.
 *
 * WHY so few lit forms and so little light (lead decision D-W2-FLASH): the
 * flash meter counts a transition wherever a pixel's luminance moves by a
 * tenth of the maximum, however bright the light, so it measures how many
 * separate lit forms cross one pixel in a second while a camera pans, tilts
 * or cuts. So every sign is one convex form in one flat colour (no outlines,
 * rays, stripes or vertical lines: each crosses a pixel twice or more), a
 * facade carries one tube at its podium and, if it is tall, one under its
 * roof, and the tubes, the blades, every glow and bezel and the pylon
 * columns stay under the meter's step: only the screens' forms cross it, no
 * brighter than the facades' own lit windows. Saturated colour carries the
 * neon, not light. The same on every tier, so nothing reaches the bloom
 * threshold (Game.js BLOOM, 1.08 linear) either. Every sign is static: no
 * chase lights, no colour cycling.
 */
const NEON = {
    reach: 170, // facades further from the road stay plain
    facing: 0.3, // cos of the angle between the facade's normal and the road
    offset: 0.15, // in front of the facade, plus polygonOffset
    podium: [6.5, 8, 9.5],
    band: 1.6, // a band quad's height: the tube and its glow on the wall
    crown: 30, // walls at least this tall carry a tube under the roof too
    screenGap: 100,
    screens: 16,
    bladeGap: 60, // per side of the road
    blades: 18,
    pylonGap: 230, // alternating sides
    pylonOffset: 15, // from the centreline, behind the wall and its fence
    treeRoom: 6, // a tree's crown, and Ultra's extra trees within 4.5 m of an OSM one
    intensity: 1.2,
    /**
     * „Без мигащи ефекти“ (LD-3 (b), decor.js setFlickerSafeStructures): the
     * emissive intensity under the toggle. At 0.35 the screens' forms (~0.3
     * on screen at 1.2) land under the meter's luminance step even against a
     * black wall, so no neon form can make a transition at all; the tubes
     * and blades were under it already. The same program, one uniform.
     */
    flickerSafeIntensity: 0.35,
    tube: 0.08, // a tube's and a blade's relative luminance in the atlas: under the meter's step at NEON.intensity
    sign: 0.2, // a screen's form, under the lit windows (~0.3 on screen at Vegas's exposure)
};

/**
 * The atlas, drawn in a 1024² space: 4 screens (512×256) on top; below, 5
 * blades (128×512), the dark board and the column's spill (64×512 each) and
 * 8 bands (256×64).
 */
const ATLAS = 1024;

/**
 * The Las Vegas Strip at night (D7-8c, lead decision D-W2-NEON): an LED
 * tube on the podium of every OSM facade that faces the road between
 * `landmark.from` and `landmark.to` (lap metres) and one under the roof of
 * the tall ones, LED screens on the long walls, blade signs standing out
 * from the walls and marquee pylons by the road whose screens face the
 * oncoming cars, all from one canvas atlas. Generic shapes and colours: no
 * names, no logos, no text. Night only.
 *
 * WHY drawn with the facade's own program: the material is the facade
 * material's type with the same maps and the same patch chain, copied from
 * the live facade material (CSM's patch and any later one follow it through
 * the scene), so no tier links a new program, the rescue tier and the phone
 * included. The glow is baked into the atlas on every tier. One merged mesh:
 * one draw call.
 *
 * @param {THREE.Object3D} trackGroup buildTrackMeshes' group (its OSM buildings)
 * @param {import('./track.js').Track} track
 * @param {import('./circuits.js').CircuitStyle} circuit
 * @param {boolean} lowPower A 512² atlas instead of 1024²
 * @returns {{group: THREE.Group}|null} null by day, or without lit facades to dress
 */
function buildNeon(trackGroup, track, circuit, lowPower) {
    let facades = null;
    trackGroup.traverse((object) => {
        // mesh.js buildFacades: the merged OSM buildings, lit windows (an emissive map) at night.
        if (facades === null && object.isMesh && object.userData.sight && object.material?.emissiveMap) {
            facades = object;
        }
    });
    if (circuit.atmosphere?.night !== true || facades === null) {
        return null;
    }
    const cfg = { from: 0, to: track.length, ...circuit.landmark };
    const rings = footprints(facades.userData.sight.rings ?? []);
    const builder = neonBuilder();
    neonFacades(builder, stripWalls(facades.geometry, rings, track, cfg));
    neonPylons(builder, track, cfg, rings, trackGroup.userData);
    const geometry = builder.finish();
    if (geometry === null) {
        return null;
    }

    const atlas = neonAtlas(lowPower ? 512 : ATLAS);
    atlas.anisotropy = facades.material.map?.anisotropy ?? 1;
    const material = new THREE.MeshStandardMaterial({
        map: atlas,
        emissiveMap: atlas,
        color: 0x1c1c1c,
        emissive: 0xffffff,
        emissiveIntensity: NEON.intensity,
        metalness: 0,
        roughness: 0.55,
        polygonOffset: true,
        polygonOffsetFactor: -1,
        polygonOffsetUnits: -2,
    });
    for (const patch of facades.material.userData.patches ?? []) {
        applyPatch(material, patch);
    }

    const mesh = new THREE.Mesh(geometry, material);
    mesh.name = 'strip-neon';
    // The toggle's level (decor.js setFlickerSafeStructures), and the state
    // the page set before this chunk landed.
    mesh.userData.flickerSafeIntensity = [NEON.intensity, NEON.flickerSafeIntensity];
    if (trackGroup.userData.structuresFlickerSafe === true) {
        material.emissiveIntensity = NEON.flickerSafeIntensity;
    }
    const group = new THREE.Group();
    group.name = 'strip-neon';
    group.add(mesh);

    return { group };
}

/**
 * Lap metres inside the dressed range (which may wrap past the line).
 *
 * @param {{from: number, to: number}} cfg
 * @param {number} s
 * @returns {boolean}
 */
function inRange(cfg, s) {
    return cfg.from <= cfg.to ? s >= cfg.from && s <= cfg.to : s >= cfg.from || s <= cfg.to;
}

/**
 * The facade walls on the Strip that face the road, read from mesh.js's
 * merged OSM buildings: ExtrudeGeometry's side quads, non-indexed, as a, b,
 * d, b, c, d (a and b at the base, d above a) with flat normals, each building
 * its two lids first. Reading the drawn geometry puts every sign on a real
 * wall under its real roof; mesh.js sinks the walls 0.6 m deeper than the
 * signs hang from.
 * A wall that looks into another footprint (OSM complexes overlap) is buried
 * in that building and stays plain. Walls whose middle lies outside the
 * Strip's box grown by NEON.reach are skipped before the nearest-station
 * search: none of them could be dressed (CPU: the whole circuit's OSM city
 * is in this geometry).
 *
 * @param {THREE.BufferGeometry} geometry
 * @param {ReturnType<typeof footprints>} rings The buildings' footprints (userData.sight)
 * @param {import('./track.js').Track} track
 * @param {{from: number, to: number}} cfg
 * @returns {Array<{x: number, z: number, nx: number, nz: number, rx: number, rz: number, length: number, y0: number, y1: number, s: number, side: number, key: number}>}
 *          sorted by s; (x, z) is the wall's left end seen from the road and r runs along it
 */
function stripWalls(geometry, rings, track, cfg) {
    const p = geometry.attributes.position?.array;
    const n = geometry.attributes.normal?.array;
    if (geometry.index !== null || !p || !n) {
        return [];
    }
    const { count, spacing, xs, zs } = track;
    let x0 = Infinity;
    let z0 = Infinity;
    let x1 = -Infinity;
    let z1 = -Infinity;
    for (let i = 0; i < count; i++) {
        if (inRange(cfg, i * spacing)) {
            x0 = Math.min(x0, xs[i] - NEON.reach);
            z0 = Math.min(z0, zs[i] - NEON.reach);
            x1 = Math.max(x1, xs[i] + NEON.reach);
            z1 = Math.max(z1, zs[i] + NEON.reach);
        }
    }
    const same = (a, b) => p[a * 3] === p[b * 3] && p[a * 3 + 1] === p[b * 3 + 1] && p[a * 3 + 2] === p[b * 3 + 2];
    const walls = [];
    const vertices = p.length / 3;
    // The walls of one building share its number: a lid after a wall begins the next one.
    let building = 0;
    let lid = true;
    for (let v = 0; v + 5 < vertices; ) {
        const o = v * 3;
        if (Math.abs(n[o + 1]) > 0.2 || !same(v + 3, v + 1) || !same(v + 5, v + 2)) {
            building += lid ? 0 : 1;
            lid = true;
            v += 3;
            continue;
        }
        lid = false;
        v += 6;
        const length = Math.hypot(p[o + 3] - p[o], p[o + 5] - p[o + 2]);
        const flat = Math.hypot(n[o], n[o + 2]);
        if (length < 4 || p[o + 7] - p[o + 1] < 8 || flat < 0.5) {
            continue;
        }
        const nx = n[o] / flat;
        const nz = n[o + 2] / flat;
        const mx = (p[o] + p[o + 3]) / 2;
        const mz = (p[o + 2] + p[o + 5]) / 2;
        if (mx < x0 || mx > x1 || mz < z0 || mz > z1) {
            continue;
        }
        const i = nearestStation(track, mx, mz);
        const dist = Math.hypot(xs[i] - mx, zs[i] - mz);
        if (!inRange(cfg, i * spacing) || dist > NEON.reach || ((xs[i] - mx) * nx + (zs[i] - mz) * nz) / dist < NEON.facing || rings.some((ring) => inside(ring, mx + nx * 1.5, mz + nz * 1.5))) {
            continue;
        }
        // Seen from the road, r = (n.z, −n.x) runs from left to right.
        const rx = nz;
        const rz = -nx;
        const forward = (p[o + 3] - p[o]) * rx + (p[o + 5] - p[o + 2]) * rz > 0;
        walls.push({
            x: forward ? p[o] : p[o + 3],
            z: forward ? p[o + 2] : p[o + 5],
            nx,
            nz,
            rx,
            rz,
            length,
            y0: p[o + 1] + 0.6,
            y1: p[o + 7],
            s: i * spacing,
            side: (mx - xs[i]) * track.nx[i] + (mz - zs[i]) * track.nz[i] < 0 ? -1 : 1,
            key: building,
        });
    }

    return walls.sort((a, b) => a.s - b.s);
}

/**
 * The centreline station nearest to a plan point (every second one: 8 m).
 *
 * @param {import('./track.js').Track} track
 * @param {number} x
 * @param {number} z
 * @returns {number}
 */
function nearestStation(track, x, z) {
    let best = Infinity;
    let index = 0;
    for (let i = 0; i < track.count; i += 2) {
        const d = (track.xs[i] - x) ** 2 + (track.zs[i] - z) ** 2;
        if (d < best) {
            best = d;
            index = i;
        }
    }

    return index;
}

/**
 * The buildings' footprints with their plan boxes, so a test far from a
 * footprint costs four comparisons instead of a walk round its outline.
 *
 * @param {Array<Array<[number, number]>>} rings
 * @returns {Array<{ring: Array<[number, number]>, x0: number, z0: number, x1: number, z1: number}>}
 */
function footprints(rings) {
    return rings.map((ring) => {
        let x0 = Infinity;
        let z0 = Infinity;
        let x1 = -Infinity;
        let z1 = -Infinity;
        for (const [x, z] of ring) {
            x0 = Math.min(x0, x);
            z0 = Math.min(z0, z);
            x1 = Math.max(x1, x);
            z1 = Math.max(z1, z);
        }
        return { ring, x0, z0, x1, z1 };
    });
}

/**
 * Whether a plan point lies within `room` metres of a footprint's box: the
 * cheap test before the exact ones.
 *
 * @param {ReturnType<typeof footprints>[number]} footprint
 * @param {number} x
 * @param {number} z
 * @param {number} room
 * @returns {boolean}
 */
function nearBox(footprint, x, z, room) {
    return x >= footprint.x0 - room && x <= footprint.x1 + room && z >= footprint.z0 - room && z <= footprint.z1 + room;
}

/**
 * Even-odd point in polygon, plan view.
 *
 * @param {ReturnType<typeof footprints>[number]} footprint
 * @param {number} x
 * @param {number} z
 * @returns {boolean}
 */
function inside(footprint, x, z) {
    if (!nearBox(footprint, x, z, 0)) {
        return false;
    }
    const { ring } = footprint;
    let hit = false;
    for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
        const [xi, zi] = ring[i];
        const [xj, zj] = ring[j];
        if (zi > z !== zj > z && x < ((xj - xi) * (z - zi)) / (zj - zi) + xi) {
            hit = !hit;
        }
    }

    return hit;
}

/**
 * The merged neon geometry under construction: position, normal and uv only,
 * the attributes of the facade program.
 */
function neonBuilder() {
    const positions = [];
    const normals = [];
    const uvs = [];
    const indices = [];
    const stats = { walls: 0, bands: 0, crowns: 0, screens: 0, blades: 0, pylons: 0 };
    // Four corners counter-clockwise seen from the front (normal n), their uvs in the same order.
    const face = (corners, nx, ny, nz, uv) => {
        const base = positions.length / 3;
        for (const corner of corners) {
            positions.push(...corner);
            normals.push(nx, ny, nz);
        }
        uvs.push(...uv);
        indices.push(base, base + 1, base + 2, base, base + 2, base + 3);
    };

    return {
        stats,
        face,
        /** A vertical quad facing (fx, fz), centred on (cx, cz), `width` wide; uv corners bottom-left, bottom-right, top-right, top-left. */
        quad(cx, cz, fx, fz, width, y0, y1, uv) {
            const hx = (fz * width) / 2;
            const hz = (-fx * width) / 2;
            face([[cx - hx, y0, cz - hz], [cx + hx, y0, cz + hz], [cx + hx, y1, cz + hz], [cx - hx, y1, cz - hz]], fx, 0, fz, uv);
        },
        /** @returns {THREE.BufferGeometry|null} */
        finish() {
            if (indices.length === 0) {
                return null;
            }
            const geometry = new THREE.BufferGeometry();
            geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
            geometry.setAttribute('normal', new THREE.Float32BufferAttribute(normals, 3));
            geometry.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
            geometry.setIndex(indices);
            geometry.computeBoundingSphere();
            geometry.userData.neon = stats;

            return geometry;
        },
    };
}

/**
 * The neon on the walls. Each building gets two colours: a tube along its
 * podium and, if it is tall, one under its roof. A screen needs a long wall
 * and keeps its distance from the last one, a blade from the last on its
 * side of the road.
 *
 * @param {ReturnType<typeof neonBuilder>} builder
 * @param {ReturnType<typeof stripWalls>} walls
 */
function neonFacades(builder, walls) {
    const { quad, stats } = builder;
    stats.walls = walls.length;
    let lastScreen = -Infinity;
    const lastBlade = { [-1]: -Infinity, [1]: -Infinity };
    const dark = darkUv();

    for (const wall of walls) {
        const { key, length, nx, nz, rx, rz, y0, y1 } = wall;
        const at = (t, off) => [wall.x + rx * t + nx * off, wall.z + rz * t + nz * off];
        const a = Math.floor(hashNoise(key * 0.37) * 8);
        const b = (a + 1 + Math.floor(hashNoise(key * 0.71) * 7)) % 8;
        // On a house of two storeys, as the map tells many (step 7 W6), the tube runs under the roof and no blade stands over it.
        const podium = Math.min(y1 - 1.6, y0 + NEON.podium[Math.floor(hashNoise(key * 1.13) * 3)]);
        const [cx, cz] = at(length / 2, NEON.offset);

        // The band's tube runs 0.35 m above the podium line, its glow 0.8 m either side.
        quad(cx, cz, nx, nz, length - 0.6, podium - 0.45, podium - 0.45 + NEON.band, bandUv(a));
        stats.bands++;
        if (y1 - y0 >= NEON.crown) {
            quad(cx, cz, nx, nz, length - 0.6, y1 - 0.6 - NEON.band, y1 - 0.6, bandUv(b));
            stats.crowns++;
        }

        const room = y1 - podium - 7;
        if (stats.screens < NEON.screens && length >= 14 && room >= 6 && wall.s - lastScreen >= NEON.screenGap) {
            lastScreen = wall.s;
            // The screens' cells are 2:1.
            const tall = Math.min(length * 0.4, 14, room);
            quad(cx, cz, nx, nz, tall * 2, podium + 2.2, podium + 2.2 + tall, screenUv(stats.screens + Math.floor(hashNoise(key * 2.83) * 4)));
            stats.screens++;
        }

        if (stats.blades < NEON.blades && length >= 9 && y1 - y0 >= 12 && wall.s - lastBlade[wall.side] >= NEON.bladeGap) {
            lastBlade[wall.side] = wall.s;
            const cell = atlasUv(Math.floor(hashNoise(key * 3.17) * 5) * 128, 512, 128, 512);
            const [ex, ez] = at(hashNoise(key * 3.71) < 0.5 ? 1.6 : length - 1.6, 0);
            const bottom = y0 + 4.5;
            // 3 m out from the wall, 12 m tall (the cells are 1:4): two faces looking up and down the road, a dark edge towards it.
            const fx = ex + nx * 1.8;
            const fz = ez + nz * 1.8;
            quad(fx + rx * 0.22, fz + rz * 0.22, rx, rz, 3, bottom, bottom + 12, cell);
            quad(fx - rx * 0.22, fz - rz * 0.22, -rx, -rz, 3, bottom, bottom + 12, cell);
            quad(ex + nx * 3.3, ez + nz * 3.3, nx, nz, 0.44, bottom, bottom + 12, dark);
            stats.blades++;
        }
    }
}

/**
 * Marquee pylons by the road, the Strip's roadside signs: a column lit only
 * by its box's spill and a 12 × 6 m LED box across the road's direction, so
 * its screens face the oncoming cars (and the mirrors). One every
 * NEON.pylonGap lap metres, alternating sides, where the column and the
 * whole box are clear of the buildings, the floodlight towers, the trees and
 * every part of the track.
 *
 * @param {ReturnType<typeof neonBuilder>} builder
 * @param {import('./track.js').Track} track
 * @param {{from: number, to: number}} cfg
 * @param {ReturnType<typeof footprints>} rings
 * @param {{sampler?: object, floodlights?: Array<{x: number, z: number}>}} decor trackGroup.userData
 */
function neonPylons(builder, track, cfg, rings, decor) {
    const { face, quad, stats } = builder;
    const towers = decor.floodlights ?? [];
    const trees = track.landmarks?.trees ?? [];
    const dark = darkUv();
    const column = columnUv();
    const span = (cfg.to - cfg.from + track.length) % track.length || track.length;
    const free = (x, z, room) => {
        const i = nearestStation(track, x, z);
        return Math.hypot(track.xs[i] - x, track.zs[i] - z) > 9
            && !rings.some((ring) => inside(ring, x, z) || nearRing(ring, x, z, room))
            && towers.every((tower) => Math.hypot(tower.x - x, tower.z - z) > room + 6)
            && trees.every(([tx, tz]) => Math.hypot(tx - x, tz - z) > room + NEON.treeRoom);
    };
    // The box spans pylonOffset − 5 … pylonOffset + 7 m from the centreline: tested every 2 m, the column on its own.
    const lateral = [0, -5, -3, -1, 1, 3, 5, 7];

    for (let along = 120; along < span - 60; along += NEON.pylonGap) {
        const side = stats.pylons % 2 === 0 ? 1 : -1;
        let p = null;
        for (const shift of [0, 18, -18, 36, -36]) {
            const q = pointAt(track, cfg.from + along + shift);
            const clear = (d) => free(q.x + q.nx * side * (NEON.pylonOffset + d), q.z + q.nz * side * (NEON.pylonOffset + d), d === 0 ? 2 : 1.5);
            if (lateral.every(clear)) {
                p = q;
                break;
            }
        }
        if (p === null) {
            continue;
        }
        const nx = p.nx * side;
        const nz = p.nz * side;
        const x = p.x + nx * NEON.pylonOffset;
        const z = p.z + nz * NEON.pylonOffset;
        const y = decor.sampler ? sampleHeight(decor.sampler, x, z) - 0.3 : p.y;
        // The column: 1.2 m square, lit by the box above it.
        quad(x - nx * 0.6, z - nz * 0.6, -nx, -nz, 1.2, y, y + 13.2, column);
        quad(x + nx * 0.6, z + nz * 0.6, nx, nz, 1.2, y, y + 13.2, column);
        quad(x + p.tx * 0.6, z + p.tz * 0.6, p.tx, p.tz, 1.2, y, y + 13.2, column);
        quad(x - p.tx * 0.6, z - p.tz * 0.6, -p.tx, -p.tz, 1.2, y, y + 13.2, column);
        // The box, 1 m further out: 12 m across the road's direction, 6 m tall, 0.8 m deep; a screen front and back.
        const cx = x + nx;
        const cz = z + nz;
        const screen = screenUv(stats.pylons + 1);
        quad(cx - p.tx * 0.4, cz - p.tz * 0.4, -p.tx, -p.tz, 12, y + 13, y + 19, screen);
        quad(cx + p.tx * 0.4, cz + p.tz * 0.4, p.tx, p.tz, 12, y + 13, y + 19, screen);
        quad(cx + nx * 6, cz + nz * 6, nx, nz, 0.8, y + 13, y + 19, dark);
        quad(cx - nx * 6, cz - nz * 6, -nx, -nz, 0.8, y + 13, y + 19, dark);
        // Underside and top (the top takes the facade patch's roof colour, as every roof does).
        // With n = (−t.z, t.x) these corners run counter-clockwise seen from below.
        const corner = (a, b, h) => [cx + p.tx * a * 0.4 + p.nx * b * 6, h, cz + p.tz * a * 0.4 + p.nz * b * 6];
        face([corner(-1, -1, y + 13), corner(1, -1, y + 13), corner(1, 1, y + 13), corner(-1, 1, y + 13)], 0, -1, 0, dark);
        face([corner(-1, 1, y + 19), corner(1, 1, y + 19), corner(1, -1, y + 19), corner(-1, -1, y + 19)], 0, 1, 0, dark);
        stats.pylons++;
    }
}

/**
 * Whether a plan point lies within `room` metres of a footprint's outline.
 *
 * @param {ReturnType<typeof footprints>[number]} footprint
 * @param {number} x
 * @param {number} z
 * @param {number} room
 * @returns {boolean}
 */
function nearRing(footprint, x, z, room) {
    if (!nearBox(footprint, x, z, room)) {
        return false;
    }
    const { ring } = footprint;
    for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
        const [ax, az] = ring[j];
        const dx = ring[i][0] - ax;
        const dz = ring[i][1] - az;
        const t = Math.min(1, Math.max(0, ((x - ax) * dx + (z - az) * dz) / (dx * dx + dz * dz || 1)));
        if (Math.hypot(ax + dx * t - x, az + dz * t - z) < room) {
            return true;
        }
    }

    return false;
}

/**
 * uv corners (bottom-left, bottom-right, top-right, top-left) of an atlas
 * rectangle given in canvas pixels of the 1024² space (y down; three flips
 * a canvas texture on upload).
 *
 * @param {number} x
 * @param {number} y
 * @param {number} w
 * @param {number} h
 * @returns {number[]}
 */
function atlasUv(x, y, w, h) {
    const u0 = x / ATLAS;
    const u1 = (x + w) / ATLAS;
    const v0 = 1 - (y + h) / ATLAS;
    const v1 = 1 - y / ATLAS;

    return [u0, v0, u1, v0, u1, v1, u0, v1];
}

/**
 * @param {number} index Any integer: one of the 4 screens
 * @returns {number[]}
 */
function screenUv(index) {
    const cell = ((index % 4) + 4) % 4;

    return atlasUv((cell % 2) * 512, Math.floor(cell / 2) * 256, 512, 256);
}

/** The dark board's middle: every corner on one texel. */
function darkUv() {
    const u = 672 / ATLAS;
    const v = 1 - 768 / ATLAS;

    return [u, v, u, v, u, v, u, v];
}

/** The column's spill, a dim gradient from its foot to the box (u fixed). */
function columnUv() {
    const u = 736 / ATLAS;
    const low = 1 - 1016 / ATLAS;
    const high = 1 - 520 / ATLAS;

    return [u, low, u, low, u, high, u, high];
}

/**
 * A band cell: the tube and its glow across the quad's height (u fixed),
 * 2 px in from the row's edges so a neighbour never bleeds in.
 *
 * @param {number} colour Index into NEON_COLOURS
 * @returns {number[]}
 */
function bandUv(colour) {
    const u = (768 + 128) / ATLAS;
    const low = 1 - (512 + colour * 64 + 62) / ATLAS;
    const high = 1 - (512 + colour * 64 + 2) / ATLAS;

    return [u, low, u, low, u, high, u, high];
}

/**
 * The neon atlas (colour and emission at once): black where nothing glows.
 * Every lit form is convex and flat, so a line through it crosses one lit
 * run; its glow, drawn first, stays under a tenth of the maximum luminance
 * (the flash meter's step) at NEON.intensity, and so do the tubes and the
 * blades (NEON.tube); the screens' forms are NEON.sign.
 *
 * @param {number} size 1024 on desktop, 512 on phones
 * @returns {THREE.CanvasTexture}
 */
function neonAtlas(size) {
    const canvas = document.createElement('canvas');
    canvas.width = size;
    canvas.height = size;
    const ctx = canvas.getContext('2d');
    ctx.scale(size / ATLAS, size / ATLAS);
    ctx.fillStyle = '#000000';
    ctx.fillRect(0, 0, ATLAS, ATLAS);
    ctx.lineJoin = 'round';
    const gradient = (x0, y0, x1, y1, stops) => {
        const g = ctx.createLinearGradient(x0, y0, x1, y1);
        stops.forEach(([at, colour]) => g.addColorStop(at, colour));
        return g;
    };
    // A form: its glow (two wide, faint strokes of its outline), then the form, flat.
    const form = (outline, colour, glow) => {
        for (const [width, alpha] of [[glow * 2, 0.12], [glow, 0.2]]) {
            ctx.globalAlpha = alpha;
            ctx.strokeStyle = colour;
            ctx.lineWidth = width;
            ctx.beginPath();
            outline();
            ctx.stroke();
        }
        ctx.globalAlpha = 1;
        ctx.fillStyle = colour;
        ctx.beginPath();
        outline();
        ctx.fill();
    };
    // A bezel: a faint line round a sign's edge, under the meter's step.
    const bezel = (x, y, w, h, colour) => {
        ctx.globalAlpha = 0.3;
        ctx.strokeStyle = colour;
        ctx.lineWidth = 6;
        ctx.strokeRect(x, y, w, h);
        ctx.globalAlpha = 1;
    };
    const capsule = (x, y, w, h) => () => {
        const r = Math.min(w, h) / 2;
        ctx.moveTo(x + r, y);
        ctx.arcTo(x + w, y, x + w, y + h, r);
        ctx.arcTo(x + w, y + h, x, y + h, r);
        ctx.arcTo(x, y + h, x, y, r);
        ctx.arcTo(x, y, x + w, y, r);
        ctx.closePath();
    };
    const polygon = (points) => () => {
        points.forEach(([px, py], k) => ctx[k ? 'lineTo' : 'moveTo'](px, py));
        ctx.closePath();
    };
    const ellipse = (cx, cy, rx, ry, from = 0, to = Math.PI * 2) => () => {
        ctx.ellipse(cx, cy, rx, ry, 0, from, to);
        ctx.closePath();
    };

    // Bands: one tube across each 64 px row, its glow fading to black above and below.
    NEON_COLOURS.forEach((hue, c) => {
        const y = 512 + c * 64;
        const colour = atLuminance(hue, NEON.tube);
        const dim = mixHex(colour, '#000000', 0.75);
        const edge = mixHex(colour, '#000000', 0.45);
        ctx.fillStyle = gradient(0, y, 0, y + 64, [
            [0, '#000000'], [0.22, dim], [0.38, edge], [0.44, colour], [0.56, colour], [0.62, edge], [0.78, dim], [1, '#000000'],
        ]);
        ctx.fillRect(768, y, 256, 64);
    });

    // The dark board (box sides, blade edges) and the column's spill: brightest under the box.
    ctx.fillStyle = '#0a0b10';
    ctx.fillRect(640, 512, 64, 512);
    ctx.fillStyle = gradient(0, 512, 0, 1024, [[0, '#3c4050'], [1, '#15161c']]);
    ctx.fillRect(704, 512, 64, 512);

    // Blades: a dark board, a faint bezel and one tall form.
    const blades = [
        capsule(40, 560, 48, 416),
        polygon([[64, 548], [98, 768], [64, 988], [30, 768]]),
        ellipse(64, 768, 32, 212),
        polygon([[64, 552], [96, 604], [96, 932], [64, 984], [32, 932], [32, 604]]),
        capsule(36, 600, 56, 336),
    ];
    blades.forEach((outline, d) => {
        const x = d * 128;
        ctx.fillStyle = '#0a0b10';
        ctx.fillRect(x + 6, 518, 116, 500);
        bezel(x + 14, 526, 100, 484, NEON_COLOURS[(d * 3) % 8]);
        ctx.save();
        ctx.translate(x, 0);
        form(outline, atLuminance(NEON_COLOURS[(d * 3 + 2) % 8], NEON.tube), 14);
        ctx.restore();
    });

    // Screens: one large convex form on a near-black ground, a faint bezel. A bright 100–300 m² face
    // sliding out of the frame is what the flash meter's area rule counts, so the form fills about a
    // quarter of the screen and the ground and the bezel stay dark.
    const screens = [
        { ground: '#0a0416', bezel: '#ffc23d', colour: '#ffc23d', outline: ellipse(256, 128, 92, 92) },
        { ground: '#020a14', bezel: '#2fe6ff', colour: '#2fe6ff', outline: polygon([[256, 40], [404, 128], [256, 216], [108, 128]]) },
        { ground: '#120410', bezel: '#ff7ac8', colour: '#ff3fd8', outline: ellipse(256, 224, 150, 150, Math.PI, Math.PI * 2) },
        { ground: '#07051a', bezel: '#ffc23d', colour: '#9a6bff', outline: capsule(100, 78, 312, 100) },
    ];
    screens.forEach(({ ground, bezel: frame, colour, outline }, k) => {
        const x = (k % 2) * 512;
        const y = Math.floor(k / 2) * 256;
        ctx.fillStyle = ground;
        ctx.fillRect(x + 8, y + 8, 496, 240);
        bezel(x + 14, y + 14, 484, 228, frame);
        ctx.save();
        ctx.translate(x, y);
        form(outline, atLuminance(colour, NEON.sign), 16);
        ctx.restore();
    });

    const texture = new THREE.CanvasTexture(canvas);
    texture.colorSpace = THREE.SRGBColorSpace;
    texture.name = 'strip-neon';

    return texture;
}

/**
 * '#rrggbb' mixed towards another by t (0..1), in sRGB bytes.
 *
 * @param {string} from
 * @param {string} to
 * @param {number} t
 * @returns {string}
 */
function mixHex(from, to, t) {
    const a = parseInt(from.slice(1), 16);
    const b = parseInt(to.slice(1), 16);
    let out = '#';
    for (const shift of [16, 8, 0]) {
        const ca = (a >> shift) & 255;
        out += Math.round(ca + (((b >> shift) & 255) - ca) * t).toString(16).padStart(2, '0');
    }

    return out;
}

/**
 * '#rrggbb' scaled in linear light to a relative luminance (never brighter):
 * the same hue and saturation, a lower light.
 *
 * @param {string} hex
 * @param {number} target
 * @returns {string}
 */
function atLuminance(hex, target) {
    const value = parseInt(hex.slice(1), 16);
    const linear = [16, 8, 0].map((shift) => {
        const c = ((value >> shift) & 255) / 255;
        return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
    });
    const k = Math.min(1, target / (0.2126 * linear[0] + 0.7152 * linear[1] + 0.0722 * linear[2]));
    let out = '#';
    for (const c of linear) {
        const v = c * k;
        const s = v <= 0.0031308 ? v * 12.92 : 1.055 * v ** (1 / 2.4) - 0.055;
        out += Math.round(s * 255).toString(16).padStart(2, '0');
    }

    return out;
}
