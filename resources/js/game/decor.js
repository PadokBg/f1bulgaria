/**
 * Декорът, който превръща „трасе с правилната форма" в разпознаваема писта:
 * питлейн комплекс с гаражи, стартова решетка, гантри със светлини, спирачни
 * табели, чакълени зони, гумени/TecPro бариери с предпазни огради, реклами,
 * мантинели (градски писти), маршалски постове и специалните ориентири
 * (виенското колело на Сузука, пристанището на Монако).
 *
 * Всичко е процедурно от осевата линия + CircuitStyle (circuits.js). Никакви
 * външни модели; геометрията се слива/инстанцира/батчва. Теренът живее в
 * terrain.js — тук всеки реквизит само СТЪПВА на него през общия семплер
 * (groundY): банкетът следва правилото на тревата, отвъд него говори теренът.
 *
 * Culling: всеки InstancedMesh има сфера и frustumCulled=true, дългите ленти
 * (стени, огради, реклами) са BatchedMesh на парчета по ~120 реда с
 * per-object culling — сенчестият pass (WebGLShadowMap прескача frustum теста
 * при frustumCulled=false) вече не рисува цялата обиколка всеки кадър.
 */

import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { RoundedBoxGeometry } from 'three/examples/jsm/geometries/RoundedBoxGeometry.js';
import { curvatureRanges } from './sim.js';
import { applyPatch } from './materialPatch.js';
import { buildHoardings, circuitNameBg } from './hoardings.js';
import { nightFlood } from './nightFlood.js';
import { makeDetailMaps, makeNoiseNormalMap, standHeight } from './facades.js';
import { GRID_BOX, applyTunnelOpenness, gridLayoutFor, surfaceTierFor } from './surfaceShader.js';
import { TUNNEL_LIGHT } from './tunnelLight.js';

// Семплерът на терена е собственост на terrain.js; re-export за mesh.js,
// който го взима оттук от първия ден.
export { createTerrainSampler } from './terrain.js';

// Синхронизирани с mesh.js — банкетът и реквизитът трябва да се снаждат.
const RUNOFF_DROP = 0.035;
const RUNOFF_WIDTH = 8;
/** mesh.js SKIRT_SLOPE: past the verge's 8 m its skirt falls 0.15 m/m. */
const SKIRT_SLOPE = 0.15;

/** trackside.js ARMCO: the upper rail's top over the ground at the wall line (rails[1] + 0.31). */
const ARMCO_TOP = 1.03;

/** Височината на тревата спрямо асфалта (Y.grass в mesh.js). */
const Y_GRASS = -0.12;

/** Метри на една плочка текстура по метричните UV (общият договор на вълната). */
const TILE = 4;

/** Редове на един chunk в BatchedMesh (~120 реда ≈ 480 m при spacing 4). */
const CHUNK_ROWS = 120;

const DECOR = {
    asphaltRunoff: 0x46464c,
    pitLane: 0x3d3d44,
    pitApron: 0x55555c,
    // Weathered concrete (albedo about 0.35), not the old near-white that
    // read as snow banks on the street circuits (QA V13).
    pitWallTop: 0x9b9d9a,
    pitWallBottom: 0x7c7f80,
    wallJoint: 0x3f4143,
    garageBody: 0xb6b9bf,
    garageRoof: 0x585d66,
    gantry: 0x33373d,
    tyre: 0x1c1c1f,
    tyreAccent: [0xd0d0d4, 0xc23a32],
    belt: 0x1a1a1d,
    tecpro: [0xd42a26, 0xf0f0f0],
    concrete: 0xb3ada0,
    concreteLow: 0x8f8a7e,
};

/** Jersey-barrier segment length: a dark joint every this many metres of concrete wall. */
const WALL_SEGMENT = 3;

/** A quad's two triangles over its corners 0..3 (counter-clockwise). */
const QUAD_INDEX = [0, 1, 2, 0, 2, 3];

/** Височинно наслояване (виж Y в mesh.js): 4 cm over the lowered verge, whose grass came through at 2. */
const Y_GRAVEL = -0.08;

/**
 * Asphalt run-off sits flush with the track edge: 4 mm under the asphalt so
 * the two never z-fight, and 11.6 cm over the lowered verge (mesh.js grassLow).
 */
const Y_RUNOFF_ASPHALT = -0.004;

/** One white texel: on tier P the map of a material that has none, to link the program of one that has (exactly × 1). */
const WHITE_TEXEL = new THREE.DataTexture(new Uint8Array([255, 255, 255, 255]), 1, 1);
WHITE_TEXEL.needsUpdate = true;

/**
 * Pits high over another part of the lap (step 7 W6 F4): Monaco's harbour road
 * runs ten metres under the garage building, which hung in the sky for whoever
 * drives there. `back`: where the building ends, metres beyond the lane: 3.5 m
 * short of that road, clear of its wall and its boards (elsewhere 13).
 * `masonry` carries it, so many metres down from the lane, past the lowest
 * land (0: no wall, the building hangs beside the road): the one tall body W6
 * adds beside a full window there. It never sees the sun, and its light falls
 * from its top to its foot without a line across, because the street fence's
 * wire runs before it. On the screen it stays under the paved land in the sun
 * beside its two ends, and nearer to it than the black it was.
 * `lane`: its asphalt without the blue of DECOR.pitLane, which stood violet in the open sun of the quay.
 * `tone`: [top, foot]. What the sky gives a face in the shade is blue and a
 * tenth of the sun, but half of it in a phone's light: there the same stone
 * has a paint of its own (`phone`).
 */
const HIGH_PITS = {
    monaco: { lane: 0x3e3e40, back: 4.5, masonry: 24, tone: [0xc2a684, 0xa0896c], phone: [0x6a665b, 0x605c53] },
    interlagos: { masonry: 19, tone: [0x5e5a51, 0x5e5a51] },
};

/** Lift of the rescue grid mesh over the asphalt (the pre-U1 grid's Y_GRID). */
const Y_RESCUE_GRID = 0.013;

/**
 * Общото време на плата (знамена): едно uniform-обектче, споделено от всички
 * знаменни материали, тиктакано от animations. Експортирано, за да може
 * mesh.js (карираният флаг) да ползва същия ритъм.
 */
export const FLAG_UNIFORMS = { uTime: { value: 0 } };

/**
 * Сглобява целия декор за пистата.
 *
 * @param {import('./track.js').Track} track
 * @param {import('./circuits.js').CircuitStyle} circuit
 * @param {object} sampler Общият терен (terrain.js createTerrainSampler): heightAt(x, z)
 * @param {{lowPower?: boolean, quality?: object, night?: boolean, maxAniso?: number, look?: object, phone?: boolean, getCarPosition?: (() => THREE.Vector3)|null}} [options]
 *        phone: tier P (buildTrackMeshes): the materials that can link one program do (W5.1)
 * @returns {DecorResult}
 */
export function buildCircuitDecor(track, circuit, sampler, options) {
    const phases = circuitDecorPhases(track, circuit, sampler, options);
    let phase;
    do {
        phase = phases.next();
    } while (!phase.done);

    return phase.value;
}

/**
 * buildCircuitDecor in two phases (step 7 W5.3, mesh.js trackMeshPhases): the
 * pit complex, then everything else. Same calls, same order.
 *
 * @param {import('./track.js').Track} track
 * @param {import('./circuits.js').CircuitStyle} circuit
 * @param {object} sampler
 * @param {object} [options]
 * @returns {Generator<string, ReturnType<typeof buildCircuitDecor>>}
 */
export function* circuitDecorPhases(track, circuit, sampler, options = {}) {
    const look = options.look ?? circuit.look ?? {};
    // Rescue (shadows 'off') is frozen: no new shader code (ultra-plan M20).
    const rescue = surfaceTierFor({ lowPower: options.lowPower === true, quality: options.quality ?? null }) === 'R';
    const opts = {
        lowPower: options.lowPower === true,
        quality: options.quality ?? null,
        night: options.night ?? (circuit.atmosphere?.night === true || look.preset === 'night'),
        maxAniso: Math.max(1, options.maxAniso ?? 1),
        look,
        sampler,
        propSampler: sampler,
        getCarPosition: typeof options.getCarPosition === 'function' ? options.getCarPosition : null,
        // Телефонът не хвърля сенки от декора (Game чисти и без това) и не
        // носи детайлни карти — един fetch по-малко на фрагмент бетон.
        castShadow: options.lowPower !== true,
        detail: options.lowPower === true ? null : makeDetailMaps(),
        // P0 openness on the gallery, street walls, fences and poles; null =
        // no tunnel, or rescue.
        tunnelLight: circuit.tunnel && !rescue ? circuit.tunnel : null,
        // A build on tier R: the street fences start on their rail-only
        // texture (STRUCTURE_GUARD; setRescueStructures switches it later).
        rescue,
        guarded: STRUCTURE_GUARD.streetGuardCircuits.includes(track.slug),
        pitFenceLevel: streetFenceBuildLevel(STRUCTURE_GUARD, track.slug, 0, options.lowPower === true),
        pitFenceTone: options.lowPower !== true && !rescue && options.quality?.postFx === false ? (STRUCTURE_GUARD.pitFenceOnLow[track.slug] ?? 1) : 1,
        phone: options.phone === true,
        // FEATURE_GAME_VISUALS_V2: the O4 neutral LED tunnel strip.
        visualsV2: options.visualsV2 === true,
        // The roadside rows of the track file (scenery.js): track.js hands on only the lists it knows.
        scenery: options.landmarks?.scenery ?? [],
        // W4.4: where the TV structures stand (SightRecords), for sightTags.js.
        sightRecords: {},
        // Night: the floodlight on the road's walls and the pit lane.
        flood: nightFlood(circuit, options.visualsV2 === true && !rescue),
    };
    opts.walls = wallMaterials(opts);

    const group = new THREE.Group();
    const animations = [];
    const disposables = [];

    const straight = findStartStraight(track);
    const pit = buildPitComplex(track, circuit, straight, opts);
    group.add(pit.group);
    if (pit.animate) {
        animations.push(pit.animate);
    }

    yield 'decor';
    // Props behind a street circuit's walls (boards, marshals, flags) stand on
    // its short verge (groundY), except on the pit side of the pit rows, where
    // mesh.js keeps the full verge (loweredVergeRows; no run-off rows here).
    if (circuit.streetWalls) {
        opts.propSampler = Object.create(sampler, {
            streetVerge: { value: (i, offset) => offset * pit.sign < 0 || (i - pit.from + track.count) % track.count > pit.to - pit.from },
        });
    }

    // Материалът на чакъла се подменя от Game.#loadTrackTextures с истинска
    // PBR текстура (public/game-textures/gravel), ако се зареди навреме.
    let gravelMaterial = null;
    // Asphalt run-off goes to surfaceShader as the 'runoff' kind (mesh.js surfaces).
    let runoffMaterial = null;

    // The grid boxes are painted by surfaceShader at race.js gridSlot():
    // lit, wet and shadowed like the road, and where the cars really stand.
    // Rescue compiles no grid, so it gets the pre-U1 unlit mesh at the same
    // boxes (the surface controller toggles it with the tier). Tier P builds
    // none: R there is a new Game, and compile() links a hidden mesh too.
    const rescueGrid = opts.phone ? null : buildRescueGrid(track);
    if (rescueGrid) {
        rescueGrid.visible = rescue;
        group.add(rescueGrid);
    }

    const gantry = buildStartGantry(track, opts);
    group.add(gantry.group);

    // Мостове: пасарелка над най-дългата права (без градските писти) и
    // автоматично детектираните грейд-сепарации (осмицата на Сузука).
    let banners = [];
    if (!circuit.streetWalls) {
        const footbridge = buildFootbridge(track, pit, opts);
        if (footbridge) {
            group.add(footbridge.mesh);
            banners = footbridge.banners;
        }
    }
    const crossover = buildCrossoverBridges(track, opts);
    for (const bridge of crossover.meshes) {
        group.add(bridge);
    }

    if (circuit.runoff !== 'none') {
        const gravel = buildRunoffZones(track, circuit, opts);
        if (gravel) {
            group.add(gravel);
            if (circuit.runoff !== 'asphalt') {
                gravelMaterial = gravel.material;
            } else {
                runoffMaterial = gravel.material;
            }
        }

        const barriers = circuit.runoff === 'asphalt'
            ? buildTecproBarriers(track, opts)
            : buildTyreStacks(track, opts);
        for (const mesh of barriers) {
            group.add(mesh);
        }
    }

    for (const mesh of buildMarkerBoards(track, opts)) {
        group.add(mesh);
    }

    if (circuit.streetWalls) {
        for (const mesh of buildStreetWalls(track, circuit, pit, opts)) {
            group.add(mesh);
        }
    }

    // Тунелът на Монако — галерия над сегмента от конфига (from/to в метри).
    let tunnel = null;
    if (circuit.tunnel) {
        tunnel = buildTunnel(track, circuit.tunnel, opts);
        group.add(tunnel.group);
    }

    // Информационните пана са само отвън на завоите и зад зоната за
    // сигурност; правите остават чисти и четими при висока скорост.
    const hoardings = buildHoardings(track, pit, {
        segments: hoardingSegments(track),
        ground: (meters, offset) => groundYAt(track, sampler, meters, offset),
        barrierTop: barrierTops(track, circuit, sampler),
        batch: (geometries, material, flags) => batchChunks(geometries, material, flags),
        grandstand: circuit.startGrandstands ? { sign: -pit.sign, fromMeters: -20, toMeters: 150 } : null,
        tunnel: tunnel ? { rowFrom: tunnel.rowFrom, rowTo: tunnel.rowTo } : null,
        streetWalls: circuit.streetWalls === true,
        slug: track.slug,
        look,
        maxAniso: opts.maxAniso,
        castShadow: opts.castShadow,
        banners,
    });
    if (hoardings) {
        // FIX-HRD-MCF (LD-A3 step 3): a build on tier R starts with the near-band boards hidden; setRescueStructures
        // switches them with the tier later.
        showBoards(hoardings.mesh, !opts.rescue, 'near');
        showBoards(hoardings.mesh, false, 'twin');
        // Their colours are white already: where there are tyre walls (gravel), tier P reads them, for one program with the belts.
        hoardings.material.vertexColors = opts.phone && circuit.runoff === 'gravel';
        group.add(hoardings.mesh);
    }

    // Marbles are the asphalt shader's density field: at real density (40-90k
    // pieces per corner) instances are unaffordable, and 56 pebbles per corner
    // read as litter, not marbles.

    // circuit.landmark (Monaco's harbour, Suzuka's ferris wheel) is the lazy
    // trackDressing.js chunk: Game attaches it before its warm-up.

    // Развети знамена край стартовата зона — животът в кадъра, който продава
    // сцената. Български трикольори между пъстрите: публиката ни е нашата.
    if (circuit.startGrandstands || circuit.streetWalls) {
        const flags = buildStartFlags(track, pit, opts.propSampler, opts.phone);
        group.add(flags.group);
        animations.push(flags.animate);
    }

    // Общото време на плата — един тик за всички знамена (и карирания в mesh.js).
    animations.push((dt) => {
        FLAG_UNIFORMS.uTime.value = (FLAG_UNIFORMS.uTime.value + dt) % 1000;
    });

    // Маршалски постове на тежките завои — Game развява жълтия флаг на
    // най-близкия пост, докато тече връщането на пистата.
    const marshals = buildMarshalPosts(track, opts.propSampler, opts.phone);
    group.add(marshals.group);
    const marshalPosts = marshals.posts;

    // Нощно състезание: прожекторните кули СА светлината (директната в Game
    // е сборният им ефект) — тук са само визуалните пилони с греещи глави;
    // ореолите/конусите ги прави nightLights по списъка floodlights.
    const grandstandBounds = computeGrandstandBounds(track, circuit, pit, sampler);
    let floodlights = [];
    if (opts.night) {
        const towers = buildFloodlightTowers(track, pit, circuit.startGrandstands === true, grandstandBounds, opts);
        group.add(towers.group);
        floodlights = towers.towers;
    }

    // ТВ хеликоптерът кръжи над всяка писта — broadcast усещане на хоризонта.
    const helicopter = buildHelicopter(track, sampler, opts);
    group.add(helicopter.group);
    animations.push(helicopter.animate);

    const result = {
        group,
        startLights: gantry.lights,
        gantryEmitters: gantry.emitters,
        animations,
        gravelMaterial,
        runoffMaterial,
        marshalPosts,
        // Диапазонът на пит комплекса (редове спрямо ред 0 + страна) — mesh.js
        // го ползва, за да не слага стълбчета/трибуни върху питлейна.
        pitRange: { from: pit.from, to: pit.to, sign: pit.sign },
        floodlights,
        crossings: crossover.crossings,
        grandstandBounds,
        helicopter: helicopter.group,
        tunnel: tunnel ? { from: circuit.tunnel.from, to: circuit.tunnel.to, rowFrom: tunnel.rowFrom, rowTo: tunnel.rowTo } : null,
        disposables,
        setGantryText: gantry.setText,
        overheadOccluders: overheadFootprints(group),
        rescueGrid,
        wallMaterials: opts.walls,
        sightRecords: opts.sightRecords,
    };

    // Същите полета и върху userData на групата: Game може да ги чете без
    // mesh.js да пренася всяко поотделно.
    Object.assign(group.userData, result, { group: undefined });

    return result;
}

/**
 * @typedef {object} DecorResult
 * @property {THREE.Group} group
 * @property {THREE.MeshStandardMaterial[]} startLights Петте колони светлини (Game.#launchFrame)
 * @property {(out: Float32Array, first?: number) => number} gantryEmitters The five start-light columns (lit or dark) as wet-streak sources (8 floats each, kind 2)
 * @property {Array<(dt: number) => void>} animations
 * @property {THREE.MeshStandardMaterial|null} gravelMaterial
 * @property {THREE.MeshStandardMaterial|null} runoffMaterial  Asphalt run-off (surfaceShader kind 'runoff'); null on gravel/none circuits
 * @property {Array<{index: number, pivot: THREE.Group, panel: THREE.MeshStandardMaterial}>} marshalPosts
 * @property {{from: number, to: number, sign: number}} pitRange
 * @property {Array<NightLamp>} floodlights
 * @property {Array<{index: number, lower: number, x: number, z: number, deck: CrossoverDeck|null}>} crossings
 * @property {Array<{cx: number, cz: number, radius: number, top: number, index: number, ring?: number[][]}>} grandstandBounds
 * @property {THREE.Group} helicopter
 * @property {{from: number, to: number, rowFrom: number, rowTo: number}|null} tunnel
 * @property {Array<{dispose: () => void}>} disposables Ресурси извън обхвата на Game.dispose traverse (trackDressing.js adds the Water RT through mesh.js userData.disposables)
 * @property {(text: string) => void} setGantryText LED таблото на гантрито
 * @property {OverheadFootprint[]} overheadOccluders Structures a car drives under (gantry, footbridge, crossover girders)
 * @property {THREE.Mesh|null} rescueGrid Unlit grid boxes for the rescue tier only (visible while the surface tier is R); null on tier P
 * @property {WallMaterials} wallMaterials The pit wall's materials, for trackside.js (wallMaterialsOf)
 * @property {SightRecords} sightRecords Where the TV structures stand: sightTags.js builds their sight tags from it
 */

/**
 * The builders' own placement values for the TV director's structure tags
 * (W4.4): sightTags.js addSightTags, a lazy chunk, builds the tags and
 * barrierTopY from them (with the crossings) when the director asks, so none
 * of that code is in the Game chunk.
 *
 * @typedef {object} SightRecords
 * @property {[number, number, number, Function]} [pitWall] buildPitWallGantry's wallFrom, wallTo, offset and laneY
 * @property {[number, number, number, number, number, Function]} [pitBuilding] buildPitComplex's garFrom, garTo, frontOffset, backOffset, height and laneY
 * @property {[ReturnType<typeof pointAt>, number]} [startGantry] buildStartGantry's point and half width
 * @property {number} [footbridge] buildFootbridge's row
 */

/**
 * @typedef {object} CrossoverDeck A crossover deck in plan (centred on the
 *   upper road's row, `dir` along it) and the upper road's level there.
 * @property {number} x
 * @property {number} z
 * @property {number} dirX
 * @property {number} dirZ
 * @property {number} halfAlong
 * @property {number} halfAcross
 * @property {number} road
 */

/**
 * @typedef {object} WallMaterials
 * @property {THREE.MeshStandardMaterial} concrete The pit wall's concrete (vertex colours, detail maps on desktop, DoubleSide)
 * @property {THREE.MeshStandardMaterial} fence    The pit wall's catch fence (fenceMaterial)
 * @property {THREE.MeshStandardMaterial} steel    Armco: the concrete's flags (so its program) with a galvanised finish
 */

/**
 * The plain-mesh wall materials of one decor build. The pit wall (a plain
 * Mesh on every circuit with a pit complex) links their programs on every
 * tier, so plain merged meshes on these instances, or on `steel`, which has
 * the same defines, add no program. Untouched by the tunnel patch. Where the
 * street fences are guarded (STRUCTURE_GUARD, Monaco) the pit wall's fence
 * takes their near level and goes to the rail with them on tier R.
 *
 * @param {object} opts
 * @returns {WallMaterials}
 */
function wallMaterials(opts) {
    // Galvanised steel, not chrome: at metalness 0.6 the shaded armco mirrored
    // the blue sky (ENV-A, W1 review). A partial step: the shade itself reads
    // navy on desktop, the concrete beside it too (W1 lens), and that is the
    // shade light's fix (env-art-shade-navy: SHADE-2, step 7 W3).
    const steel = concreteMaterial(opts, { roughness: 0.5 });
    steel.metalness = 0.3;
    const concrete = concreteMaterial(opts, { roughness: 0.7 });
    steel.color.multiplyScalar(opts.flood.wall);
    concrete.color.multiplyScalar(opts.flood.wall);
    const fence = opts.guarded ? streetFenceMaterial(opts, opts.pitFenceLevel) : fenceMaterial(opts);
    fence.color.multiplyScalar(opts.pitFenceTone);

    return {
        // In this order: opaque meshes draw by the age of their material.
        concrete,
        fence,
        steel,
    };
}

/**
 * The wall materials of the decor built under `root` (the track group from
 * buildTrackMeshes, or the decor group itself), for the lazy trackside.js.
 *
 * @param {THREE.Object3D} root
 * @returns {WallMaterials|null}
 */
export function wallMaterialsOf(root) {
    let found = null;
    root.traverse((object) => {
        found ??= object.userData.wallMaterials ?? null;
    });

    return found;
}

/**
 * The plan-view footprint of a structure over the track, for CPU tests of the
 * car against it (cockpit sky/fill, phone shadow casters). Tagged meshes carry
 * `userData.overheadOccluder = true` and share one footprint object.
 *
 * @typedef {object} OverheadFootprint
 * @property {number} x          Centre, world
 * @property {number} z
 * @property {number} dirX       Unit axis of `halfAlong` (the structure's local z)
 * @property {number} dirZ
 * @property {number} halfAlong  Half extent along (dirX, dirZ), metres
 * @property {number} halfAcross Half extent across, metres
 * @property {number} bottom     World y of the underside
 * @property {number} top        World y of the top
 */

/**
 * Marks meshes as overhead occluders with one shared footprint.
 *
 * @param {THREE.Object3D[]} meshes
 * @param {OverheadFootprint} footprint
 */
function markOverhead(meshes, footprint) {
    for (const mesh of meshes) {
        mesh.userData.overheadOccluder = true;
        mesh.userData.overheadFootprint = footprint;
    }
}

/**
 * Unique footprints of every tagged mesh under `root`.
 *
 * @param {THREE.Object3D} root
 * @returns {OverheadFootprint[]}
 */
export function overheadFootprints(root) {
    const found = new Set();
    root.traverse((object) => {
        if (object.userData?.overheadOccluder === true && object.userData.overheadFootprint) {
            found.add(object.userData.overheadFootprint);
        }
    });

    return [...found];
}

/**
 * Is world (x, z) under the footprint (plan view)?
 *
 * @param {OverheadFootprint} footprint
 * @param {number} x
 * @param {number} z
 * @returns {boolean}
 */
export function underOverhead(footprint, x, z) {
    const dx = x - footprint.x;
    const dz = z - footprint.z;
    const along = dx * footprint.dirX + dz * footprint.dirZ;
    const across = dx * footprint.dirZ - dz * footprint.dirX;

    return Math.abs(along) <= footprint.halfAlong && Math.abs(across) <= footprint.halfAcross;
}

// ── Земя и рамка ─────────────────────────────────────────────────────────

/**
 * Височината на семплера — terrain.js я дава като heightAt (наследено от
 * стария семплер тук); height се приема като синоним, за да не зависи
 * декорът от името.
 *
 * @param {object} sampler
 * @param {number} x
 * @param {number} z
 * @returns {number}
 */
export function sampleHeight(sampler, x, z) {
    return typeof sampler.heightAt === 'function' ? sampler.heightAt(x, z) : sampler.height(x, z);
}

/**
 * Земята под реквизит на ред i при странично отместване: в банкета —
 * правилото на тревата (mesh.js: ys − 0.12, спад 0.035 m/m ОТ РЪБА на
 * асфалта, банкинг), отвъд него — теренът. Единственият източник на истина
 * за „стои на земята"; mesh.js го ползва за стълбчетата.
 *
 * A street circuit has a short verge (mesh.js STREET_VERGE) wherever
 * `sampler.streetVerge(i, offset)` says so (buildCircuitDecor's propSampler):
 * flat for 2.05 m, then a skirt falling 0.465 m/m under the terrain. Props
 * behind its walls stand on whichever of the two is higher, instead of
 * floating over the old 8 m verge plane.
 *
 * @param {import('./track.js').Track} track
 * @param {object} sampler
 * @param {number} i Индекс на ред (0..count-1)
 * @param {number} offset Метри по нормалата (знаково)
 * @returns {number}
 */
export function groundY(track, sampler, i, offset) {
    const half = track.halfWidths[i];
    const abs = Math.abs(offset);
    const terrain = () => sampleHeight(sampler, track.xs[i] + track.nx[i] * offset, track.zs[i] + track.nz[i] * offset);

    if (abs > half + RUNOFF_WIDTH) {
        // mesh.js vergeHeight: the skirt hides a land that falls away under it.
        const skirt = sampler.overSkirt === true ? track.ys[i] + Y_GRASS - (abs - half) * RUNOFF_DROP - (abs - half - RUNOFF_WIDTH) * SKIRT_SLOPE - offset * track.bankSlope[i] : -Infinity;

        return Math.max(terrain(), skirt - BARRIER_SUNK);
    }
    const verge = track.ys[i] + Y_GRASS - Math.max(0, abs - half) * RUNOFF_DROP - offset * track.bankSlope[i];

    return abs > half + 2.05 && sampler.streetVerge?.(i, offset) ? Math.max(verge - 0.465 * (abs - half - 2.05), terrain()) : verge;
}

/**
 * groundY на произволни метри по обиколката (линейно между редовете).
 *
 * @param {import('./track.js').Track} track
 * @param {object} sampler
 * @param {number} meters Може да е отрицателно
 * @param {number} offset
 * @returns {number}
 */
export function groundYAt(track, sampler, meters, offset) {
    const steps = meters / track.spacing;
    const base = Math.floor(steps);
    const frac = steps - base;
    const i = ((base % track.count) + track.count) % track.count;
    const j = (i + 1) % track.count;
    const a = groundY(track, sampler, i, offset);
    const b = groundY(track, sampler, j, offset);

    return a + (b - a) * frac;
}

/**
 * Точка на `meters` метра по обиколката (интерполирана между осевите точки),
 * с локалната рамка тангента/нормала.
 *
 * @param {import('./track.js').Track} track
 * @param {number} meters Може да е отрицателно (преди старта)
 * @returns {{x: number, y: number, z: number, tx: number, tz: number, nx: number, nz: number, i: number}}
 */
export function pointAt(track, meters) {
    const { xs, ys, zs, tx, tz, nx, nz, spacing, count } = track;
    const steps = meters / spacing;
    const base = Math.floor(steps);
    const frac = steps - base;
    const i = ((base % count) + count) % count;
    const j = (i + 1) % count;

    return {
        x: xs[i] + (xs[j] - xs[i]) * frac,
        y: ys[i] + (ys[j] - ys[i]) * frac,
        z: zs[i] + (zs[j] - zs[i]) * frac,
        tx: tx[i],
        tz: tz[i],
        nx: nx[i],
        nz: nz[i],
        i,
    };
}

// ── Геометрични помощници ────────────────────────────────────────────────

/**
 * Общите атрибути на всяка лента/стена/панел: метрични UV и аLateral/aAlong/
 * aHalfWidth (договорът с повърхностния шейдър), еднакви навсякъде, за да са
 * геометриите съвместими при mergeGeometries и в BatchedMesh.
 *
 * @param {THREE.BufferGeometry} geometry
 * @param {Float32Array} positions
 * @param {Float32Array} uvs
 * @param {Float32Array} colors
 * @param {Float32Array} lateral
 * @param {Float32Array} along
 * @param {Float32Array} halfW
 * @param {Uint32Array|Uint16Array} indices
 * @returns {THREE.BufferGeometry}
 */
function assembleGeometry(geometry, positions, uvs, colors, lateral, along, halfW, indices) {
    geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    geometry.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
    geometry.setAttribute('color', new THREE.BufferAttribute(colors, 3));
    geometry.setAttribute('aLateral', new THREE.BufferAttribute(lateral, 1));
    geometry.setAttribute('aAlong', new THREE.BufferAttribute(along, 1));
    geometry.setAttribute('aHalfWidth', new THREE.BufferAttribute(halfW, 1));
    geometry.setIndex(new THREE.BufferAttribute(indices, 1));
    geometry.computeVertexNormals();
    geometry.computeBoundingSphere();

    return geometry;
}

/**
 * Лента между две странични отмествания за диапазон от редове (виж ribbonMesh
 * в mesh.js — това е обобщението ѝ: частичен диапазон и отмествания-функции).
 * Спадът `drop` се мери ОТ РЪБА на асфалта (правилото на банкета), UV са
 * метрични (u = offset/4, v = метри/4).
 *
 * @param {import('./track.js').Track} track
 * @param {number} rowFrom Включително; може да е отрицателен (wrap по модул)
 * @param {number} rowTo Включително
 * @param {number|((row: number, i: number) => number)} offsetA
 * @param {number|((row: number, i: number) => number)} offsetB
 * @param {number} y
 * @param {{color: number, variation?: number, drop?: number}} options
 * @returns {THREE.BufferGeometry}
 */
export function stripGeometry(track, rowFrom, rowTo, offsetA, offsetB, y, options) {
    const { xs, ys, zs, nx, nz, count, spacing, curvature, bankSlope, halfWidths } = track;

    const rows = rowTo - rowFrom + 1;
    const positions = new Float32Array(rows * 2 * 3);
    const colors = new Float32Array(rows * 2 * 3);
    const uvs = new Float32Array(rows * 2 * 2);
    const lateral = new Float32Array(rows * 2);
    const along = new Float32Array(rows * 2);
    const halfW = new Float32Array(rows * 2);
    const indices = new Uint32Array((rows - 1) * 6);

    const base = new THREE.Color(options.color);
    const variation = options.variation ?? 0;
    const drop = options.drop ?? 0;

    // Навивката зависи от посоката на отместванията: при offsetB < offsetA
    // (лента от отрицателната страна на нормалата — чакъл на десен завой,
    // питлейн отляво) фиксираният ред триъгълници би гледал НАДОЛУ и лентата
    // изчезва при backface culling. Меря в средата на диапазона — в краищата
    // клиновете (пит вход/изход) дават нула.
    const midRow = Math.floor((rowFrom + rowTo) / 2);
    const midI = ((midRow % count) + count) % count;
    const evalOffset = (fn, row, i) => (typeof fn === 'function' ? fn(row, i) : fn);
    const flipWinding = evalOffset(offsetB, midRow, midI) < evalOffset(offsetA, midRow, midI);

    for (let r = 0; r < rows; r++) {
        const row = rowFrom + r;
        const i = ((row % count) + count) % count;

        // Клампа по радиуса на кривината — както в ribbonMesh: лента, по-широка
        // от 80 % на радиуса, се сгъва навътре отвъд центъра на завоя.
        const k = curvature[i];
        const innerLimit = k !== 0 ? 0.8 / k : 0;

        for (let side = 0; side < 2; side++) {
            const fn = side === 0 ? offsetA : offsetB;
            let offset = evalOffset(fn, row, i);
            if (k > 0) {
                offset = Math.min(offset, innerLimit);
            } else if (k < 0) {
                offset = Math.max(offset, innerLimit);
            }

            const vertex = r * 2 + side;
            const vi = vertex * 3;
            positions[vi] = xs[i] + nx[i] * offset;
            // Банкингът накланя лентата напречно, като платното.
            positions[vi + 1] =
                ys[i] + y - Math.max(0, Math.abs(offset) - halfWidths[i]) * drop - offset * bankSlope[i];
            positions[vi + 2] = zs[i] + nz[i] * offset;

            uvs[vertex * 2] = offset / TILE;
            uvs[vertex * 2 + 1] = (row * spacing) / TILE;
            lateral[vertex] = offset;
            along[vertex] = row * spacing;
            halfW[vertex] = halfWidths[i];

            const noise = variation > 0 ? (hashNoise(i * 2 + side) - 0.5) * variation : 0;
            colors[vi] = clamp01(base.r + noise);
            colors[vi + 1] = clamp01(base.g + noise);
            colors[vi + 2] = clamp01(base.b + noise);
        }
    }

    for (let r = 0; r < rows - 1; r++) {
        const a = r * 2;
        const t = r * 6;
        if (flipWinding) {
            indices[t] = a;
            indices[t + 1] = a + 2;
            indices[t + 2] = a + 1;
            indices[t + 3] = a + 1;
            indices[t + 4] = a + 2;
            indices[t + 5] = a + 3;
        } else {
            indices[t] = a;
            indices[t + 1] = a + 1;
            indices[t + 2] = a + 2;
            indices[t + 3] = a + 1;
            indices[t + 4] = a + 3;
            indices[t + 5] = a + 2;
        }
    }

    return assembleGeometry(new THREE.BufferGeometry(), positions, uvs, colors, lateral, along, halfW, indices);
}

/**
 * Вертикална стена по трасето: лента от долен до горен ръб.
 *
 * @param {import('./track.js').Track} track
 * @param {number} rowFrom
 * @param {number} rowTo
 * @param {number|((row: number, i: number) => number)} offsetFn
 * @param {number} height Горен ръб, метри над основата
 * @param {number} colorTop
 * @param {number} colorBottom
 * @param {number} bottom Долен ръб спрямо основата (по подразбиране леко вкопан)
 * @param {{uvTile?: number|null, v0?: number, v1?: number, faceInward?: boolean, groundFn?: ((row: number, i: number, offset: number) => number)|null}} [options]
 *        uvTile: метри на едно повторение по u (null → 0..1 по цялата лента);
 *        faceInward: лицето към трасето (иначе към +нормалата);
 *        groundFn: основата (по подразбиране платното + банкинг).
 * @returns {THREE.BufferGeometry}
 */
export function wallGeometry(track, rowFrom, rowTo, offsetFn, height, colorTop, colorBottom, bottom = -0.35, options = {}) {
    const { xs, ys, zs, nx, nz, count, spacing, bankSlope, halfWidths } = track;

    const rows = rowTo - rowFrom + 1;
    const positions = new Float32Array(rows * 2 * 3);
    const colors = new Float32Array(rows * 2 * 3);
    const uvs = new Float32Array(rows * 2 * 2);
    const lateral = new Float32Array(rows * 2);
    const along = new Float32Array(rows * 2);
    const halfW = new Float32Array(rows * 2);
    const indices = new Uint32Array((rows - 1) * 6);

    const top = new THREE.Color(colorTop);
    const low = new THREE.Color(colorBottom);
    const uvTile = options.uvTile ?? null;
    const v0 = options.v0 ?? 0;
    const v1 = options.v1 ?? 1;
    const groundFn = options.groundFn ?? null;
    const evalOffset = (row, i) => (typeof offsetFn === 'function' ? offsetFn(row, i) : offsetFn);

    for (let r = 0; r < rows; r++) {
        const row = rowFrom + r;
        const i = ((row % count) + count) % count;
        const offset = evalOffset(row, i);

        const bx = xs[i] + nx[i] * offset;
        const bz = zs[i] + nz[i] * offset;
        const baseY = groundFn ? groundFn(row, i, offset) : ys[i] - offset * bankSlope[i];

        const vi = r * 6;
        positions[vi] = bx;
        positions[vi + 1] = baseY + bottom;
        positions[vi + 2] = bz;
        positions[vi + 3] = bx;
        positions[vi + 4] = baseY + height;
        positions[vi + 5] = bz;

        colors[vi] = low.r;
        colors[vi + 1] = low.g;
        colors[vi + 2] = low.b;
        colors[vi + 3] = top.r;
        colors[vi + 4] = top.g;
        colors[vi + 5] = top.b;

        const u = uvTile === null ? r / Math.max(1, rows - 1) : (r * spacing) / uvTile;
        const uvi = r * 4;
        uvs[uvi] = u;
        uvs[uvi + 1] = v0;
        uvs[uvi + 2] = u;
        uvs[uvi + 3] = v1;

        lateral[r * 2] = offset;
        lateral[r * 2 + 1] = offset;
        along[r * 2] = row * spacing;
        along[r * 2 + 1] = row * spacing;
        halfW[r * 2] = halfWidths[i];
        halfW[r * 2 + 1] = halfWidths[i];
    }

    // Навивка (a, a+2, a+1): нормала t×up = +n. Лице към трасето означава
    // −sign(offset)·n → обръщаме реда, когато стената е от +страната.
    const midRow = Math.floor((rowFrom + rowTo) / 2);
    const flip = options.faceInward === true && evalOffset(midRow, ((midRow % count) + count) % count) > 0;

    for (let r = 0; r < rows - 1; r++) {
        const a = r * 2;
        const t = r * 6;
        if (flip) {
            indices[t] = a;
            indices[t + 1] = a + 1;
            indices[t + 2] = a + 2;
            indices[t + 3] = a + 1;
            indices[t + 4] = a + 3;
            indices[t + 5] = a + 2;
        } else {
            indices[t] = a;
            indices[t + 1] = a + 2;
            indices[t + 2] = a + 1;
            indices[t + 3] = a + 1;
            indices[t + 4] = a + 2;
            indices[t + 5] = a + 3;
        }
    }

    return assembleGeometry(new THREE.BufferGeometry(), positions, uvs, colors, lateral, along, halfW, indices);
}

/**
 * Четириъгълник от четири световни точки (обхождани по контура), със същите
 * атрибути като лентите — за крайни стени и капаци, които се сливат с тях.
 *
 * Any multiple of four corners makes that many quads in one geometry.
 *
 * @param {Array<[number, number, number]>} corners
 * @param {number} color
 * @returns {THREE.BufferGeometry}
 */
function quadGeometry(corners, color) {
    const n = corners.length;
    const c = new THREE.Color(color).toArray();

    return assembleGeometry(
        new THREE.BufferGeometry(),
        new Float32Array(corners.flat()),
        new Float32Array(n * 2).map((v, k) => [0, 0, 1, 0, 1, 1, 0, 1][k % 8]),
        new Float32Array(n * 3).map((v, k) => c[k % 3]),
        new Float32Array(n),
        new Float32Array(n),
        new Float32Array(n),
        new Uint32Array(n * 1.5).map((v, k) => [0, 1, 2, 0, 2, 3][k % 6] + 4 * Math.floor(k / 6))
    );
}

/**
 * Диапазон редове → парчета по CHUNK_ROWS (съседните споделят граничния ред,
 * за да няма процеп).
 *
 * @param {number} rowFrom
 * @param {number} rowTo
 * @returns {Array<[number, number]>}
 */
function chunkRows(rowFrom, rowTo) {
    const out = [];
    for (let a = rowFrom; a < rowTo; a += CHUNK_ROWS) {
        out.push([a, Math.min(rowTo, a + CHUNK_ROWS)]);
    }

    return out;
}

/**
 * three r180 WebGLRenderer.setProgram tests `object.colorTexture` against
 * null, but BatchedMesh keeps it in `_colorsTexture`: undefined !== null
 * re-ran the program selection on every draw of every BatchedMesh (U-QA
 * program churn: 6 re-evaluations a frame, ≈28 KB of garbage). The getter
 * gives the renderer the field it reads. Idempotent.
 *
 * @template {THREE.BatchedMesh} T
 * @param {T} mesh
 * @returns {T}
 */
export function fixBatchColorTexture(mesh) {
    if (!Object.prototype.hasOwnProperty.call(mesh, 'colorTexture')) {
        Object.defineProperty(mesh, 'colorTexture', { configurable: true, get() { return this._colorsTexture; } });
    }
    return mesh;
}

/**
 * three r180 WebGLShadowMap draws every caster without a customDepthMaterial
 * with ONE shared MeshDepthMaterial, whose program depends on the caster's
 * kind (plain, InstancedMesh, instance colours/morphs, BatchedMesh, batch
 * colours). WebGLRenderer.setProgram re-runs the program selection
 * (getParameters + getProgramCacheKey + a fresh uniform list, ≈4 KB of
 * garbage) whenever two consecutive casters differ in kind: 7 times per CSM
 * cascade at Monza, 14 a frame on desktop. One depth material per kind keeps
 * every selection cached; the shared one is left to the plain meshes.
 *
 * A caster whose material needs three's own per-material depth variant
 * (alpha cut-out, displacement, clip planes, alpha to coverage) is skipped:
 * a customDepthMaterial would replace that variant. Same settings as three's
 * default (RGBADepthPacking), so the shadow maps do not change.
 *
 * @param {THREE.Object3D} root Built once per circuit (buildTrackMeshes)
 * @returns {THREE.MeshDepthMaterial[]} The materials handed out, for dispose
 */
export function separateShadowDepthKinds(root) {
    const byKind = new Map();
    root.traverse((object) => {
        if (!(object.isInstancedMesh || object.isBatchedMesh) || object.customDepthMaterial !== undefined) {
            return;
        }
        const materials = Array.isArray(object.material) ? object.material : [object.material];
        if (materials.some(needsOwnDepthVariant)) {
            return;
        }
        const kind = object.isBatchedMesh
            ? `batched${object._colorsTexture ? '-colour' : ''}`
            : `instanced${object.instanceColor ? '-colour' : ''}${object.morphTexture ? '-morph' : ''}`;
        let depth = byKind.get(kind);
        if (!depth) {
            depth = new THREE.MeshDepthMaterial({ depthPacking: THREE.RGBADepthPacking });
            depth.name = `shadow-depth-${kind}`;
            byKind.set(kind, depth);
        }
        object.customDepthMaterial = depth;
    });

    return [...byKind.values()];
}

/**
 * WebGLShadowMap.getDepthMaterial's test for a per-material depth variant.
 *
 * @param {THREE.Material|undefined} material
 * @returns {boolean}
 */
function needsOwnDepthVariant(material) {
    if (!material) {
        return false;
    }
    return (
        (material.clipShadows === true && Array.isArray(material.clippingPlanes) && material.clippingPlanes.length !== 0) ||
        Boolean(material.displacementMap && material.displacementScale !== 0) ||
        Boolean(material.alphaMap && material.alphaTest > 0) ||
        Boolean(material.map && material.alphaTest > 0) ||
        material.alphaToCoverage === true
    );
}

/**
 * Няколко световни геометрии → ЕДИН BatchedMesh с per-object frustum culling
 * (един draw call; сенчестият pass и камерата виждат само парчетата в кадър).
 * Капацитетите се смятат от подадените парчета; те се dispose-ват след
 * копирането. Всички парчета трябва да имат еднакви атрибути.
 *
 * @param {THREE.BufferGeometry[]} geometries
 * @param {THREE.Material} material
 * @param {{castShadow?: boolean}} [flags]
 * @returns {THREE.BatchedMesh}
 */
export function batchChunks(geometries, material, flags = {}) {
    let vertices = 0;
    let indices = 0;
    for (const geometry of geometries) {
        vertices += geometry.attributes.position.count;
        indices += geometry.index ? geometry.index.count : 0;
    }

    const mesh = fixBatchColorTexture(new THREE.BatchedMesh(geometries.length, Math.max(3, vertices), Math.max(3, indices), material));
    // Без сортиране: парчетата са непрозрачни и статични — сортирането е
    // само CPU време по кадър.
    mesh.sortObjects = false;
    for (const geometry of geometries) {
        const id = mesh.addGeometry(geometry);
        mesh.addInstance(id);
        geometry.dispose();
    }
    mesh.computeBoundingSphere();
    mesh.castShadow = flags.castShadow === true;
    mesh.receiveShadow = true;

    return mesh;
}

// ── Огради, фигури, знамена (общи с mesh.js) ─────────────────────────────

/**
 * RB-FLASH structures guard (step 7 W3a, STR): what the street circuits'
 * barriers may put in front of the camera.
 *
 * WHY: the flash meter (scripts/game/lib/flash-meter.mjs) counts a window
 * when a quarter of its pixels change luminance in the same direction
 * within three frames. A dark post close to the camera fills that quarter
 * as it sweeps across, so every post the camera passes is one flash, and a
 * row of them flashes at the camera's speed over their spacing. On the
 * strong PC (W3a BASE, fixed meter) the street walls' 12 cm square posts at
 * every 4 m row read 10-14 transitions a second at Monaco 950-1150 (down
 * gaps 4.0-4.6 m at 22 m/s) and up to 32 on Baku's straights, against a
 * limit of 6; the painted 23 cm post in the fence texture every 6 m is the
 * same kind of source. A 6 cm round tube stays under the quarter down to
 * about a metre from the chase camera, and every other row halves the rate
 * of what is left. The diamond mesh 1-3 m from the camera flashes the same
 * way, so the street fences carry their own mip chain whose base level (the
 * one the GPU samples near the camera) draws the mesh faint or not at all.
 * Build-time data only: every tier inherits it and no program changes (a
 * cylinder on the posts' material is the same program as the box, and a
 * texture is a uniform). The lab measured the pieces against W2's walls one
 * street circuit at a time (STR-2), so they go only where they read better.
 */
export const STRUCTURE_GUARD = Object.freeze({
    /**
     * The street circuits whose walls take the pieces below. Every other
     * street circuit keeps W2's walls as they were: a 12 cm square post on
     * every row, the painted-post fence texture all fences share, nothing
     * for tier R to switch. On Jeddah and Las Vegas neither near level
     * passed A1 against W2's fence in the lab; on Marina Bay every level read
     * the same as W2's, so the fence is no measured source there and the
     * guard does not act (LD-A23 X6). Baku came in step 7 W6, together with
     * the band of glass on its houses (facades.js): its posts and its punched
     * windows flashed, not its wire. From 3 m beside the wall a 12 cm box every
     * 4 m covers 13 % of the fence ten metres ahead, a tube every 8 m 3 %.
     * Marina Bay with them (tubes, whole mesh) read 6 on television at 4,500 m
     * instead of 4 (24.12.2026): it keeps its boxes.
     */
    streetGuardCircuits: Object.freeze(['monaco', 'baku']),
    /** Street catch-fence posts: round tubes this wide (m), was a 12 cm square. */
    streetPoleWidth: 0.06,
    /** A street post on every this many rows (4 m rows: one per 8 m), was every row. */
    streetPoleEvery: 2,
    /** The street fences' texture paints no post (the tubes are the posts); pit and corner fences keep theirs. */
    streetFencePosts: false,
    /**
     * The Low preset has no speed blur: there the pit fence's pale painted posts passed the dark lane one by one, seven
     * times a second at 290 km/h (Silverstone's line: 10 changes at one start of three). The share of light they keep.
     */
    pitFenceOnLow: Object.freeze({ silverstone: 0.5 }),
    /**
     * The street fences' near level (streetFenceLevel): 'empty' paints only
     * the top rail on the texture's base level, so the mesh fades out where
     * it is close enough to flash; 'faint' paints the strands there at
     * streetFenceFaintAlpha, which keeps the fence in a zoomed TV shot (where
     * the screen, not the distance, picks the level). `circuits` (slug →
     * level) and `segments` (slug → [{from, to, level}], lap metres) take the
     * other level where the lab reads it better against today's fence; both
     * name streetGuardCircuits only. 'mesh' keeps the strands whole on every
     * level: today's fence without the painted post.
     */
    streetFenceNear: Object.freeze({ level: 'empty', circuits: Object.freeze({ baku: 'mesh' }), segments: Object.freeze({}) }),
    /** The strands' alpha on the 'faint' base level: under the meter's luminance step, over alphaTest (0.2), so they never pop. */
    streetFenceFaintAlpha: 0.3,
    /**
     * FIX-STR-MCF (INT-a S4, LD-A53 item 2): lap-metre segments (from <= m < to, a quad by its first row) where a
     * guarded circuit's street fences draw another level than the near level, by build (streetFenceBuildLevel).
     * `phone` is lever (i): a phone build draws tier R's own chain ('rail', the rail on every mip level) over
     * Monaco 950-1150 (mcf). There the fence's mesh on its mip levels >= 1, at mid-distance as the view turns, read 7
     * on 30 fps phones (F1's cell, w41/w42 at g 1,061-1,083 m), and the rail-only fence read 0-1 (STR-2's level B).
     * Rail-only unmasks the hoardings behind it, so it is read only with FIX-HRD-MCF (hoardings.js NEAR_BAND_BOARDS).
     * `desktop` is lever (ii): every other build draws 'sparse' over the same segment, the base level rail only (as
     * 'empty') and the mesh on its mip levels >= 1 at streetFenceSparsePitch times the strands' pitch, so the moving
     * mesh covers half as much of a window (an alpha grade is no lever: alpha-to-coverage draws it at full darkness).
     * The kit reads desktops at 60 fps, where F1's cell reads 0; a desktop below 60 fps reaches its 3-frame window.
     * Along the harbour Monaco's desktops draw 'faint' (step 7 W7): the empty near level let the wire end in loose
     * threads in the middle of a field. Before 950 m and past 2,400 m it read over (chase 500: 7, television 2,500: 6).
     * Baku's whole strands (streetFenceNear) pass a metre from the helmet into the corner at 1,360 m: 8 changes a second there.
     */
    streetFenceSegments: Object.freeze({
        phone: Object.freeze({
            monaco: Object.freeze([
                // The mouths of the pit lane, closed since W7N: from the cockpit their wire read a flash more.
                Object.freeze({ from: 84, to: 136, level: 'rail' }),
                Object.freeze({ from: 950, to: 1150, level: 'rail' }),
            ]),
        }),
        desktop: Object.freeze({
            baku: Object.freeze([Object.freeze({ from: 1364, to: 1412, level: 'faint' })]),
            monaco: Object.freeze([
                Object.freeze({ from: 950, to: 1150, level: 'sparse' }),
                Object.freeze({ from: 1150, to: 2400, level: 'faint' }),
            ]),
        }),
    }),
    /** The 'sparse' level's strand pitch on mip levels >= 1, against the mesh's 32 px (on the 256 px level): every second strand. */
    streetFenceSparsePitch: 2,
    /**
     * FIX-STR-MCF lever (iii): under „Без мигащи ефекти“ the street fences of these lap-metre segments (from <= m < to,
     * a quad by its first row) draw tier R's own chain on every build (setFlickerSafeStructures; STR-2's level B, inside
     * mcf only). With the toggle F1's cell still read 6-7 against R4 <= 4. Level B lost in STR-2 only to the hoardings
     * it unmasked, which FIX-HRD-MCF calms, so it is read after FIX-HRD-MCF.
     */
    streetFenceUnderToggle: Object.freeze({ monaco: Object.freeze([Object.freeze({ from: 950, to: 1150 })]) }),
});

/**
 * The street fences' near level at lap metres `metres` of circuit `slug`: a
 * segment (from <= metres < to) wins over its circuit, a circuit over the
 * table's `level`.
 *
 * @param {{level: string, circuits: Object<string, string>, segments: Object<string, Array<{from: number, to: number, level: string}>>}} table
 * @param {string} slug
 * @param {number} metres
 * @returns {string} 'empty' | 'faint'
 */
export function streetFenceLevel(table, slug, metres) {
    const segment = table.segments[slug]?.find((s) => metres >= s.from && metres < s.to);

    return segment?.level ?? table.circuits[slug] ?? table.level;
}

/**
 * A guarded street fence quad's level on one build (FIX-STR-MCF): a segment of
 * guard.streetFenceSegments for the build's device (`phone` on a phone build,
 * `desktop` on any other) wins over the near level (streetFenceLevel).
 *
 * @param {object} guard STRUCTURE_GUARD, or a table of its shape
 * @param {string} slug
 * @param {number} metres
 * @param {boolean} phone opts.lowPower
 * @returns {string} 'empty' | 'faint' | 'rail' | …
 */
export function streetFenceBuildLevel(guard, slug, metres, phone) {
    const segment = guard.streetFenceSegments[phone ? 'phone' : 'desktop']?.[slug]?.find((s) => metres >= s.from && metres < s.to);

    return segment?.level ?? streetFenceLevel(guard.streetFenceNear, slug, metres);
}

/**
 * The batch key of a guarded street fence quad on one build: its level
 * (streetFenceBuildLevel), with '~toggle' where guard.streetFenceUnderToggle
 * draws tier R's chain under „Без мигащи ефекти“ (FIX-STR-MCF lever (iii)),
 * so those quads get their own material for setFlickerSafeStructures.
 *
 * @param {object} guard STRUCTURE_GUARD, or a table of its shape
 * @param {string} slug
 * @param {number} metres
 * @param {boolean} phone opts.lowPower
 * @returns {string} e.g. 'empty', 'rail~toggle', 'sparse~toggle'
 */
export function streetFenceKey(guard, slug, metres, phone) {
    const level = streetFenceBuildLevel(guard, slug, metres, phone);
    const toggle = guard.streetFenceUnderToggle?.[slug]?.some((s) => metres >= s.from && metres < s.to) === true;

    return toggle ? `${level}~toggle` : level;
}

/**
 * Rows rowFrom..rowTo of a strip (its quads rowFrom..rowTo-1) cut into runs
 * of one level, in order; a quad takes the level at its first row.
 *
 * @param {(row: number) => string} levelAt
 * @param {number} rowFrom
 * @param {number} rowTo
 * @returns {Array<{level: string, from: number, to: number}>} Rows from..to of each run (ends shared)
 */
export function streetFenceRuns(levelAt, rowFrom, rowTo) {
    const runs = [];
    for (let row = rowFrom; row < rowTo; row++) {
        const level = levelAt(row);
        const last = runs[runs.length - 1];
        if (last?.level === level) {
            last.to = row + 1;
        } else {
            runs.push({ level, from: row, to: row + 1 });
        }
    }

    return runs;
}

/**
 * „Без мигащи ефекти“ for the structures (the guard's toggle level, LD-3 (b)):
 * every lit sign that carries userData.flickerSafeIntensity = [default, safe]
 * (the Strip neon, trackDressing.js) drops to its safe emissive intensity,
 * the street fences of STRUCTURE_GUARD.streetFenceUnderToggle take tier
 * R's rail-only texture (FIX-STR-MCF lever (iii)), and the hoardings of
 * hoardings.js TOGGLE_PANEL_BOARDS show the plain panel. A uniform value or
 * an instance's visibility each: nothing recompiles, every tier the same.
 * The state stays on the root (userData.structuresFlickerSafe), so a sign
 * attached later (the dressing chunk) starts in it. Works with and without
 * visualsV2, on any root holding the decor (Game's trackGroup).
 *
 * WHY not the street fences' posts: hidden under the toggle they unmasked
 * Monaco's kerb at 1000-1040 m, so the toggle read higher than the default
 * there (step 7 W3a STR review, LD-A16: the toggle never raises a reading).
 * The rail-only mesh under the toggle (STR-2's level B) read higher on
 * Monaco's phones only through the hoardings it unmasked; with FIX-HRD-MCF's
 * near-band boards it returns inside mcf only, by its segment table.
 *
 * @param {THREE.Object3D} root
 * @param {boolean} flickerSafe
 * @returns {number} How many signs, street fences and board runs were switched
 */
export function setFlickerSafeStructures(root, flickerSafe) {
    const on = flickerSafe === true;
    root.userData.structuresFlickerSafe = on;
    let count = 0;
    root.traverse((object) => {
        const intensity = object.userData.flickerSafeIntensity;
        if (intensity && object.material) {
            object.material.emissiveIntensity = intensity[on ? 1 : 0];
            count++;
        }
        const fence = streetFences.get(object.material);
        if (fence?.underToggle) {
            fence.flickerSafe = on;
            count += syncStreetFence(object.material, fence);
        }
        count += showBoards(object, !on, 'toggle') + showBoards(object, on, 'twin');
    });
    return count;
}

/**
 * Tier R for the structures (LD-A3 step 3, the R-only fallback): the street
 * fences of STRUCTURE_GUARD.streetGuardCircuits draw only their top rail, on
 * every mip level, so their mesh never reaches the camera; the posts, the
 * rail and the wall stay; the hoardings' near-band boards (hoardings.js
 * NEAR_BAND_BOARDS, FIX-HRD-MCF) are not drawn. A build on R starts so
 * (buildCircuitDecor); Game.setQuality calls this with the resolved tier, so
 * a drop to R mid-session gets it too and leaving R brings each fence's own
 * level back (a 'rail' segment stays rail) and the boards. A texture swap and
 * an instance's visibility only: R's programs and shader text stay. W2's
 * walls have nothing to switch.
 *
 * @param {THREE.Object3D} root
 * @param {boolean} rescue
 * @returns {number} How many street fences changed texture and near-band board runs changed visibility
 */
export function setRescueStructures(root, rescue) {
    const on = rescue === true;
    let count = 0;
    root.traverse((object) => {
        const fence = streetFences.get(object.material);
        if (fence) {
            fence.rescue = on;
            count += syncStreetFence(object.material, fence);
        }
        count += showBoards(object, !on, 'near');
    });
    return count;
}

/**
 * Shows or hides runs of boards: the near-band ones on tier R (FIX-HRD-MCF,
 * LD-A3 step 3), and under the toggle the runs of TOGGLE_PANEL_BOARDS against
 * their plain twins. Instance visibility only.
 *
 * @param {THREE.Object3D} object The hoardings BatchedMesh (any other object has nothing to switch)
 * @param {boolean} visible
 * @param {'near'|'toggle'|'twin'} which A list of its userData.boards (hoardings.js)
 * @returns {number} How many runs changed visibility
 */
function showBoards(object, visible, which) {
    let count = 0;
    for (const id of object.userData.boards?.[which] ?? []) {
        if (object.getVisibleAt(id) !== visible) {
            object.setVisibleAt(id, visible);
            count++;
        }
    }
    return count;
}

/**
 * The texture a street fence's state asks for: the rail only on tier R, and
 * under the toggle on a fence STRUCTURE_GUARD.streetFenceUnderToggle names;
 * its near level otherwise. Each is built on first use, so a session that
 * never reaches tier R or the toggle never draws the rail-only canvases unless
 * a fence's own level is 'rail' (STRUCTURE_GUARD.streetFenceSegments), and
 * one built on R never draws the near level's.
 *
 * @param {{level: string, near: THREE.Texture|null, rail: THREE.Texture|null, maxAniso: number, rescue: boolean, underToggle: boolean, flickerSafe: boolean}} fence
 * @returns {THREE.CanvasTexture}
 */
function streetFenceMap(fence) {
    const kind = fence.rescue || (fence.underToggle && fence.flickerSafe) ? 'rail' : 'near';
    if (!fence[kind]) {
        fence[kind] = streetFenceTexture(kind === 'rail' ? 'rail' : fence.level);
        fence[kind].anisotropy = Math.max(fence[kind].anisotropy, fence.maxAniso);
    }

    return fence[kind];
}

/**
 * Puts a street fence on the texture its state asks for (streetFenceMap).
 *
 * @param {THREE.MeshStandardMaterial} material
 * @param {object} fence streetFences' entry
 * @returns {number} 1 when the texture changed, else 0
 */
function syncStreetFence(material, fence) {
    const map = streetFenceMap(fence);
    if (material.map === map) {
        return 0;
    }
    material.map = map;
    return 1;
}

/** Кеширана текстура на мрежата (една за сесията; three я качва наново след dispose). */
let fenceTexture = null;

/** The street fences' textures (streetFenceTexture), each a singleton built on first use. */
const streetFenceTextures = { empty: null, faint: null, mesh: null, rail: null, sparse: null };

/** Every guarded street fence material's two textures and its tier R and toggle state (setRescueStructures, setFlickerSafeStructures). */
const streetFences = new WeakMap();

/**
 * Защитна ограда (catch fence): полупрозрачна мрежа върху лента от стена.
 * Ползва се пред трибуните (mesh.js), върху пит стената, по градските
 * мантинели и зад гумените стени.
 *
 * @param {import('./track.js').Track} track
 * @param {number} rowFrom
 * @param {number} rowTo
 * @param {number|((row: number, i: number) => number)} offsetFn
 * @param {number} bottom Долен ръб над основата
 * @param {number} top Горен ръб над основата
 * @param {{maxAniso?: number, groundFn?: ((row: number, i: number, offset: number) => number)|null, material?: THREE.Material}} [options]
 *        material: an existing fence material to share (the pit wall's, WallMaterials.fence)
 * @returns {THREE.Mesh}
 */
export function fenceMesh(track, rowFrom, rowTo, offsetFn, bottom, top, options = {}) {
    const mesh = new THREE.Mesh(fenceGeometry(track, rowFrom, rowTo, offsetFn, bottom, top, options.groundFn ?? null), options.material ?? fenceMaterial(options));
    mesh.receiveShadow = true;

    return mesh;
}

/**
 * Геометрия на ограда: стена с метрични UV (u = метри/6, едно повторение =
 * един панел между два стълба).
 */
function fenceGeometry(track, rowFrom, rowTo, offsetFn, bottom, top, groundFn) {
    return wallGeometry(track, rowFrom, rowTo, offsetFn, top, 0xffffff, 0xffffff, bottom, { uvTile: 6, groundFn });
}

/**
 * Материалът на оградата: alphaTest реже фона (и в сенчестия pass), а
 * alphaToCoverage омекотява ръба под MSAA (и телефонът, и composer-ът
 * рендерират с MSAA от вълна 0). Не хвърля сянка — жиците са под texel.
 *
 * @param {{maxAniso?: number}} [options]
 * @param {THREE.Texture} [texture] A street fence's own (streetFenceMaterial); every other fence shares makeFenceTexture's
 * @returns {THREE.MeshStandardMaterial}
 */
function fenceMaterial(options = {}, texture = makeFenceTexture()) {
    texture.anisotropy = Math.max(texture.anisotropy, options.maxAniso ?? 1);

    return new THREE.MeshStandardMaterial({
        map: texture,
        color: new THREE.Color().setScalar(options.flood?.fence ?? 1),
        alphaTest: 0.2,
        alphaToCoverage: true,
        side: THREE.DoubleSide,
        metalness: 0.4,
        roughness: 0.6,
    });
}

/**
 * A guarded street fence's material (STRUCTURE_GUARD): its level's texture,
 * or the rail-only one in a build for tier R. Its state goes into
 * streetFences, for the tier R switch and the toggle.
 *
 * @param {object} opts buildCircuitDecor's
 * @param {string} key streetFenceKey's: 'empty' | 'faint' | 'rail' | 'sparse', with '~toggle' under streetFenceUnderToggle
 * @returns {THREE.MeshStandardMaterial}
 */
function streetFenceMaterial(opts, key) {
    const [level, mark] = key.split('~');
    const fence = { level, near: null, rail: null, maxAniso: opts.maxAniso ?? 1, rescue: opts.rescue === true, underToggle: mark === 'toggle', flickerSafe: false };
    const material = fenceMaterial(opts, streetFenceMap(fence));
    streetFences.set(material, fence);

    return material;
}

/**
 * Текстура на телена мрежа: диагонални нишки по 3 px + горна греда + стълб на
 * ръба на всяко повторение, върху прозрачен фон. Singleton — четири
 * консуматора деляха четири еднакви канваса.
 *
 * @returns {THREE.CanvasTexture}
 */
function makeFenceTexture() {
    if (fenceTexture) {
        return fenceTexture;
    }

    fenceTexture = new THREE.CanvasTexture(fenceCanvas(256, true, true));
    fenceTexture.wrapS = THREE.RepeatWrapping;
    fenceTexture.wrapT = THREE.ClampToEdgeWrapping;

    return fenceTexture;
}

/**
 * The guarded street fences' textures: the painted post only with
 * STRUCTURE_GUARD.streetFencePosts (false: the tubes are the posts) and
 * their own mip chain, so the mesh near the camera changes with no shader.
 * The GPU samples level 0 where a texel covers a pixel or more, i.e. near
 * the chase camera; from level 1 on (a texel under half a pixel: past ~17 m
 * at the edge of a 1440 px, 88° chase view, ~9 m at its centre) the mesh is
 * the one every fence shows, drawn at that level's scale, and trilinear
 * filtering blends the two (the same strands, so nothing moves). 'empty'
 * paints only the rail on level 0, 'faint' the strands at
 * STRUCTURE_GUARD.streetFenceFaintAlpha, 'rail' (tier R, and a 'rail'
 * segment of STRUCTURE_GUARD.streetFenceSegments) only the rail on every
 * level, 'sparse' only the rail on level 0 and from level 1 on the mesh at
 * STRUCTURE_GUARD.streetFenceSparsePitch times its pitch, 'mesh' the whole
 * mesh on every level. Texture data only: the same program on every tier.
 *
 * @param {string} kind 'empty' | 'faint' | 'mesh' | 'rail' | 'sparse'
 * @returns {THREE.CanvasTexture}
 */
function streetFenceTexture(kind) {
    if (streetFenceTextures[kind]) {
        return streetFenceTextures[kind];
    }

    const posts = STRUCTURE_GUARD.streetFencePosts;
    const levels = [];
    for (let size = 256; size >= 1; size >>= 1) {
        const near = size === 256;
        levels.push(kind === 'rail' || (near && (kind === 'empty' || kind === 'sparse'))
            ? fenceCanvas(size, posts, false)
            : fenceCanvas(size, posts, true, near && kind === 'faint' ? STRUCTURE_GUARD.streetFenceFaintAlpha : 0.95, kind === 'sparse' ? STRUCTURE_GUARD.streetFenceSparsePitch : 1));
    }
    const texture = new THREE.CanvasTexture(levels[0]);
    texture.wrapS = THREE.RepeatWrapping;
    texture.wrapT = THREE.ClampToEdgeWrapping;
    texture.mipmaps = levels;
    streetFenceTextures[kind] = texture;

    return texture;
}

/**
 * One level of a fence texture: the mesh's two sets of diagonals (3 px at a
 * 32 px pitch on the 256 px level, scaled with the level), the post at the
 * repeat's edge and the top rail.
 *
 * @param {number} size
 * @param {boolean} posts
 * @param {boolean} mesh
 * @param {number} [alpha] The strands' alpha
 * @param {number} [spread] The strands' pitch against 32 px (2: every second strand; 256 / 64 still tiles)
 * @returns {HTMLCanvasElement}
 */
function fenceCanvas(size, posts, mesh, alpha = 0.95, spread = 1) {
    const scale = size / 256;
    const canvas = document.createElement('canvas');
    canvas.width = size;
    canvas.height = size;
    const ctx = canvas.getContext('2d');

    ctx.clearRect(0, 0, size, size);
    if (mesh) {
        ctx.strokeStyle = `rgba(70, 74, 80, ${alpha})`;
        ctx.lineWidth = 3 * scale;

        // Ромбовидна мрежа: два комплекта диагонали.
        const pitch = 32 * scale * spread;
        for (let d = -size; d < size * 2; d += pitch) {
            ctx.beginPath();
            ctx.moveTo(d, 0);
            ctx.lineTo(d + size, size);
            ctx.stroke();
            ctx.beginPath();
            ctx.moveTo(d + size, 0);
            ctx.lineTo(d, size);
            ctx.stroke();
        }
    }

    // Стълб и горна греда.
    ctx.fillStyle = 'rgba(52, 56, 62, 1)';
    if (posts) {
        ctx.fillRect(0, 0, 10 * scale, size);
    }
    // Fractional below 1 px: the canvas covers it partly, as a box-filtered mip would.
    ctx.fillRect(0, 0, size, 9 * scale);

    return canvas;
}

/**
 * Човешка фигура (крака + туловище + глава) в един не-индексиран меш с
 * vertex цветове — маршали, пит екипи, карираният маршал (mesh.js).
 *
 * @param {number} suitColor
 * @param {number} [headColor]
 * @param {number} [legColor]
 * @returns {THREE.BufferGeometry}
 */
export function makeFigureGeometry(suitColor, headColor = 0xe0a884, legColor = 0x24272c) {
    const legs = new THREE.BoxGeometry(0.32, 0.75, 0.24);
    legs.translate(0, 0.38, 0);
    paintGeometryFlat(legs, legColor);
    const torso = new THREE.BoxGeometry(0.42, 0.58, 0.28);
    torso.translate(0, 1.03, 0);
    paintGeometryFlat(torso, suitColor);
    const head = new THREE.IcosahedronGeometry(0.12, 0);
    head.translate(0, 1.48, 0);
    paintGeometryFlat(head, headColor);

    const legsFlat = legs.toNonIndexed();
    legs.dispose();
    const torsoFlat = torso.toNonIndexed();
    torso.dispose();

    const figure = mergeGeometries([legsFlat, torsoFlat, head], false);
    legsFlat.dispose();
    torsoFlat.dispose();
    head.dispose();

    return figure;
}

/**
 * Материал на плат: кръпка по върховете — вълна по дължината на знамето,
 * тежест 0 при пръта и 1 на свободния ръб, фаза от световната позиция (един
 * материал за много знамена не вее в синхрон). uTime е споделеният
 * FLAG_UNIFORMS.uTime. Приема текстура или цвят; vertexColors при нужда.
 *
 * @param {THREE.Texture|number|null} mapOrColor
 * @param {{width?: number, vertexColors?: boolean, side?: number, phase?: number, phone?: boolean}} [options]
 *        phone: tier P draws every cloth with one program, which has a map and vertex
 *        colours, so the cloth's geometry needs a color attribute
 * @returns {THREE.MeshStandardMaterial}
 */
export function makeFlagMaterial(mapOrColor, options = {}) {
    const isTexture = mapOrColor !== null && typeof mapOrColor === 'object' && mapOrColor.isTexture === true;
    const material = new THREE.MeshStandardMaterial({
        map: isTexture ? mapOrColor : options.phone ? WHITE_TEXEL : null,
        color: isTexture || mapOrColor === null ? 0xffffff : mapOrColor,
        vertexColors: options.vertexColors === true || options.phone === true,
        side: options.side ?? THREE.DoubleSide,
        roughness: 0.9,
        metalness: 0,
    });

    applyPatch(material, {
        name: 'clothRipple',
        uniforms: {
            uTime: FLAG_UNIFORMS.uTime,
            uPhase: { value: options.phase ?? 0 },
            uFlagWidth: { value: options.width ?? 1.3 },
        },
        vertexHead: 'uniform float uTime;\nuniform float uPhase;\nuniform float uFlagWidth;',
        replace: [
            [
                'begin_vertex',
                '#include <begin_vertex>\n' +
                    '\t{\n' +
                    '\t\tfloat w = clamp(position.x / uFlagWidth, 0.0, 1.0);\n' +
                    '\t\tfloat ph = uPhase + (modelMatrix[3].x + modelMatrix[3].z) * 0.7;\n' +
                    '\t\ttransformed.z += sin(position.x * 5.0 - uTime * 7.0 + ph) * 0.10 * w;\n' +
                    '\t\ttransformed.y += sin(position.x * 3.0 - uTime * 5.0 + ph * 1.3) * 0.03 * w;\n' +
                    '\t}',
            ],
        ],
    });

    return material;
}

/**
 * Плат на знаме с достатъчно сегменти за вълната; виси от пръта надясно
 * (x от 0 до width).
 *
 * @param {number} width
 * @param {number} height
 * @returns {THREE.PlaneGeometry}
 */
function clothGeometry(width, height) {
    const cloth = new THREE.PlaneGeometry(width, height, 10, 4);
    cloth.translate(width / 2, 0, 0);

    return cloth;
}

/**
 * Плътен vertex color върху цяла геометрия (за merge с обща палитра).
 *
 * @param {THREE.BufferGeometry} geometry
 * @param {number} color
 */
export function paintGeometryFlat(geometry, color) {
    const c = new THREE.Color(color);
    const n = geometry.attributes.position.count;
    const colors = new Float32Array(n * 3);

    for (let i = 0; i < n; i++) {
        colors[i * 3] = c.r;
        colors[i * 3 + 1] = c.g;
        colors[i * 3 + 2] = c.b;
    }

    geometry.setAttribute('color', new THREE.BufferAttribute(colors, 3));
}

/**
 * Копие на геометрия, поставено в света (за сливане на еднакви фигури в един
 * меш).
 *
 * @param {THREE.BufferGeometry} geometry
 * @param {number} x
 * @param {number} y
 * @param {number} z
 * @param {number} yaw
 * @returns {THREE.BufferGeometry}
 */
function placedCopy(geometry, x, y, z, yaw) {
    const copy = geometry.clone();
    copy.rotateY(yaw);
    copy.translate(x, y, z);

    return copy;
}

/**
 * Сфера + culling за напълнен InstancedMesh (three иска изрична сфера, иначе
 * frustumCulled=false е единствената безопасна стойност).
 *
 * @param {THREE.InstancedMesh} mesh
 * @param {number} count
 * @param {boolean} castShadow
 */
export function finishInstanced(mesh, count, castShadow) {
    mesh.count = count;
    mesh.instanceMatrix.needsUpdate = true;
    if (mesh.instanceColor) {
        mesh.instanceColor.needsUpdate = true;
    }
    mesh.computeBoundingSphere();
    mesh.frustumCulled = true;
    mesh.castShadow = castShadow;
    mesh.receiveShadow = true;
}

/**
 * Бетонен материал: matte (metalness 0), с детайлните карти на десктоп.
 *
 * @param {object} opts
 * @param {{roughness?: number, side?: number}} [extra]
 * @returns {THREE.MeshStandardMaterial}
 */
function concreteMaterial(opts, extra = {}) {
    const material = new THREE.MeshStandardMaterial({
        vertexColors: true,
        metalness: 0,
        roughness: extra.roughness ?? 0.85,
        side: extra.side ?? THREE.DoubleSide,
    });
    if (opts.detail) {
        material.normalMap = opts.detail.normalMap;
        // Faint pores only: at 0.35 the noise read as lumpy snow on the walls.
        material.normalScale.set(0.12, 0.12);
        material.roughnessMap = opts.detail.roughnessMap;
    }

    return material;
}

/**
 * A concrete barrier: the wall ribbon in the concrete tones plus a dark joint
 * every WALL_SEGMENT metres on its track side (Jersey-barrier segments). The
 * joints are 6 cm quads 3 cm in front of the face, in the same geometry: no
 * texture, so the phone and rescue tiers show them with no new program. 3 cm
 * resolves in the depth buffer from the onboard near plane out to ~150 m,
 * where a joint is sub-pixel anyway. Joints at lap metres in
 * [rowFrom, rowTo)·spacing, so chunks sharing a boundary row never double one;
 * each carries its lap metres (aAlong) for the tunnel's openness patch.
 *
 * The joints are written straight into the wall's grown arrays, normals
 * included (a joint is flat: along × up), with no per-joint object: a street
 * circuit has about 4,000 of them, and building each as a geometry and
 * merging made the street decor build 15-60× slower than the plain walls.
 *
 * @param {import('./track.js').Track} track
 * @param {number} rowFrom
 * @param {number} rowTo
 * @param {number|((row: number, i: number) => number)} offsetFn Signed; the track is at offset 0
 * @param {number} height
 * @param {((row: number, i: number, offset: number) => number)|null} [groundFn]
 * @returns {THREE.BufferGeometry}
 */
export function concreteWallGeometry(track, rowFrom, rowTo, offsetFn, height, groundFn = null) {
    const { xs, zs, count, spacing } = track;
    const wall = wallGeometry(track, rowFrom, rowTo, offsetFn, height, DECOR.pitWallTop, DECOR.pitWallBottom, -0.35, { uvTile: 2, groundFn });
    const first = Math.ceil((rowFrom * spacing) / WALL_SEGMENT);
    const n = Math.max(0, Math.ceil((rowTo * spacing) / WALL_SEGMENT) - first);

    // Every wall attribute grown by four vertices a joint.
    const geometry = new THREE.BufferGeometry();
    const grown = {};
    for (const name in wall.attributes) {
        const { array, itemSize } = wall.attributes[name];
        geometry.setAttribute(name, new THREE.BufferAttribute((grown[name] = new Float32Array(array.length + 4 * n * itemSize)), itemSize));
        grown[name].set(array);
    }
    const { position: p, normal, uv, color, aAlong } = grown;
    const index = new Uint32Array(wall.index.count + 6 * n);
    index.set(wall.index.array);
    const shade = new THREE.Color(DECOR.wallJoint).toArray();

    for (let k = 0, v = wall.attributes.position.count, t = wall.index.count; k < n; k++, v += 4, t += 6) {
        const m = (first + k) * WALL_SEGMENT;
        const r = Math.floor(m / spacing) - rowFrom;
        const f = m / spacing - rowFrom - r;
        const i = (((r + rowFrom) % count) + count) % count;
        // wallGeometry's vertices: row r's bottom (buried) and top edge, then row r + 1's.
        const o = r * 6;
        const dx = p[o + 6] - p[o];
        const dz = p[o + 8] - p[o + 2];
        const x = p[o] + dx * f;
        const z = p[o + 2] + dz * f;
        const bottom = p[o + 1] + (p[o + 7] - p[o + 1]) * f;
        const top = p[o + 4] + (p[o + 10] - p[o + 4]) * f;
        // 3 cm towards the centreline, ±3 cm along the wall. (Math.sqrt:
        // Math.hypot costs about as much as the rest of the loop.)
        const toward = 0.03 / Math.sqrt((xs[i] - x) * (xs[i] - x) + (zs[i] - z) * (zs[i] - z));
        const cx = x + (xs[i] - x) * toward;
        const cz = z + (zs[i] - z) * toward;
        const unit = 1 / Math.sqrt(dx * dx + dz * dz);
        const ax = dx * unit * 0.03;
        const az = dz * unit * 0.03;
        for (let q = 0; q < 6; q++) {
            index[t + q] = v + QUAD_INDEX[q];
        }
        // Corners: −along bottom, +along bottom, +along top, −along top; the
        // normal is flat (along × up), the uv the quad's own 0..1.
        for (let c = 0; c < 4; c++) {
            const s = c === 1 || c === 2 ? 1 : -1;
            const w = (v + c) * 3;
            p[w] = cx + ax * s;
            p[w + 1] = c < 2 ? bottom : top;
            p[w + 2] = cz + az * s;
            normal[w] = -dz * unit;
            normal[w + 2] = dx * unit;
            color[w] = shade[0];
            color[w + 1] = shade[1];
            color[w + 2] = shade[2];
            uv[(v + c) * 2] = (s + 1) / 2;
            uv[(v + c) * 2 + 1] = c < 2 ? 0 : 1;
            aAlong[v + c] = m;
        }
    }
    geometry.setIndex(new THREE.BufferAttribute(index, 1));

    return geometry;
}

// curvatureRanges живее в sim.js — суровина и за декора, и за run-off
// физиката, без three.js по веригата на сървърното повторение.

/**
 * Правите участъци (|кривина| < maxCurv, поне minRows реда), сортирани по
 * дължина. Сканът върви две обиколки, за да хване права през стартовата
 * линия като едно цяло; съдържащите се дублирания се махат.
 *
 * @param {import('./track.js').Track} track
 * @param {number} maxCurv
 * @param {number} minRows
 * @returns {Array<{from: number, len: number}>}
 */
export function straightRuns(track, maxCurv, minRows) {
    const { curvature, count } = track;
    const runs = [];
    let runStart = null;

    for (let i = 0; i < count * 2; i++) {
        const k = Math.abs(curvature[i % count]);
        if (k < maxCurv) {
            if (runStart === null) {
                runStart = i;
            }
        } else if (runStart !== null) {
            if (i - runStart > minRows && runStart < count) {
                runs.push({ from: runStart, len: i - runStart });
            }
            runStart = null;
        }
    }

    runs.sort((a, b) => b.len - a.len);

    const kept = [];
    for (const run of runs) {
        const from = run.from % count;
        const contained = kept.some((k) => {
            const rel = (((from - (k.from % count)) % count) + count) % count;
            return rel + run.len <= k.len;
        });
        if (!contained) {
            kept.push(run);
        }
    }

    return kept;
}

/**
 * Диапазоните за информационни пана: външната страна на всеки завой
 * (от−6..до+6 реда). Без пана по правите — по-малко визуален шум и ясна
 * аварийна зона при висока скорост.
 *
 * @param {import('./track.js').Track} track
 * @returns {Array<{from: number, to: number, side: number}>}
 */
function hoardingSegments(track) {
    const segments = [];
    for (const range of curvatureRanges(track, 0.014, 4)) {
        segments.push({ from: range.from - 6, to: range.to + 6, side: -range.side });
    }

    return segments;
}

/**
 * Спирачните събития: диапазоните на тежките завои, слети през шикан (два
 * съседни диапазона под 12 реда са една спирачна зона). Табели, маршалски
 * постове и мраморчета ги делят.
 *
 * @param {import('./track.js').Track} track
 * @returns {Array<{from: number, to: number, side: number}>}
 */
function brakingEvents(track) {
    const events = [];
    for (const range of curvatureRanges(track, 0.02, 3)) {
        const last = events[events.length - 1];
        if (last && range.from - last.to < 12) {
            last.to = range.to;
        } else {
            events.push({ from: range.from, to: range.to, side: range.side });
        }
    }

    return events;
}

// ── Стартова права: питлейн, решетка, гантри ─────────────────────────────

/**
 * Правият участък около стартовата линия, в редове спрямо ред 0.
 *
 * @param {import('./track.js').Track} track
 * @returns {{back: number, forward: number}} back/forward: брой прави редове
 */
function findStartStraight(track) {
    const { curvature, count } = track;
    const limit = Math.min(180, Math.floor(count / 3));

    let back = 0;
    while (back < limit && Math.abs(curvature[((-back - 1) % count + count) % count]) < 0.006) {
        back++;
    }

    let forward = 0;
    while (forward < limit && Math.abs(curvature[(forward + 1) % count]) < 0.006) {
        forward++;
    }

    return { back, forward };
}

/**
 * Питлейн + пит стена с гантри + гаражна сграда с ВДЛЪБНАТИ боксове покрай
 * стартовата права, от страната на реалните питове (CircuitStyle.pitSide).
 *
 * Целият комплекс стъпва на нивото на питлейна (правило на лентата, не на
 * терена): реалният пит е равен с трасето, а теренът отвъд банкета пада — ако
 * гаражът стъпваше на терена, лентата щеше да виси над прага му.
 *
 * @param {import('./track.js').Track} track
 * @param {import('./circuits.js').CircuitStyle} circuit
 * @param {{back: number, forward: number}} straight
 * @param {object} opts
 * @returns {{group: THREE.Group, sign: number, from: number, to: number, outerOffset: (row: number) => number, animate: ((dt: number) => void)|null}}
 */
function buildPitComplex(track, circuit, straight, opts) {
    const group = new THREE.Group();
    // One for each painted mesh: they draw in the order their materials are
    // made. On tier P the backdrop's fogged rings link this program (mesh.js).
    const paintMaterial = () => new THREE.MeshBasicMaterial({ vertexColors: true });
    const sign = circuit.pitSide === 'right' ? 1 : -1;
    const { xs, ys, zs, nx, nz, count, spacing, bankSlope, halfWidths } = track;

    const from = -straight.back + 3;
    const to = straight.forward - 3;
    const span = to - from;

    // Комплексът е прав: ползва най-широката точка в диапазона си (фунията
    // на Монца Т1 попада в края на стартовата права).
    let half = halfWidths[0];
    for (let r = from; r <= to; r++) {
        half = Math.max(half, halfWidths[((r % count) + count) % count]);
    }

    // Няма права — няма питлейн (не би трябвало да се случва на реална писта).
    if (span < 30) {
        const fallback = () => sign * (half + 1.35);
        return { group, sign, from: 0, to: 0, outerOffset: fallback, animate: null };
    }

    const taper = Math.min(14, Math.floor(span * 0.2));
    const laneInner = half + 4.2;
    const laneOuter = half + 10.6;
    const laneDrop = 0.012;

    // Нивото на питлейна: почти равно с трасето, лек спад навън от ръба.
    const laneY = (row, i, offset) =>
        ys[i] - 0.02 - Math.max(0, Math.abs(offset) - halfWidths[i]) * laneDrop - offset * bankSlope[i];

    // Външният ръб на лентата: клин в двата края (вход/изход), пълна ширина
    // по средата. Използва се и от градските стени, за да обиколят питовете.
    const outerOffset = (row) => {
        if (row <= from || row >= to) {
            return sign * laneInner;
        }
        const tIn = (row - from) / taper;
        const tOut = (to - row) / taper;
        const open = Math.min(1, tIn, tOut);
        return sign * (laneInner + (laneOuter - laneInner) * smooth01(open));
    };

    // Асфалтът на питлейна.
    const lane = new THREE.Mesh(
        stripGeometry(track, from, to, () => sign * laneInner, (row) => outerOffset(row), -0.02, {
            color: HIGH_PITS[track.slug]?.lane ?? DECOR.pitLane,
            variation: 0.05,
            drop: laneDrop,
        }),
        new THREE.MeshStandardMaterial({ color: new THREE.Color(...opts.flood.road), vertexColors: true, metalness: 0, roughness: 0.92 })
    );
    lane.receiveShadow = true;
    group.add(lane);

    // Пит стената между трасето и лентата — плътна бетонна, с телена ограда
    // отгоре. Стената хвърля сянка (сенчестата камера следва колата).
    const wallFrom = from + taper + 2;
    const wallTo = to - taper - 2;
    const wallOffset = sign * (half + 2.1);
    const wall = new THREE.Mesh(concreteWallGeometry(track, wallFrom, wallTo, wallOffset, 1.05), opts.walls.concrete);
    wall.castShadow = opts.castShadow;
    wall.receiveShadow = true;
    group.add(wall);

    group.add(fenceMesh(track, wallFrom, wallTo, wallOffset, 1.05, 2.6, { material: opts.walls.fence }));

    // Гантрито на пит стената: стойки на 6 m откъм лентата с монитори към
    // питлейна, които светят само нощем (bloom).
    for (const mesh of buildPitWallGantry(track, wallFrom, wallTo, wallOffset + sign * 0.55, sign, laneY, opts)) {
        mesh.userData.plainPits = {};
        group.add(mesh);
    }

    // Бели гранични линии на питлейна: до стената и покрай гаражите.
    const lineOptions = { color: 0xd8d8d8, drop: laneDrop };
    const innerLine = stripGeometry(track, from + taper, to - taper, () => sign * (laneInner + 0.1), () => sign * (laneInner + 0.28), -0.008, lineOptions);
    const outerLine = stripGeometry(track, from + taper, to - taper, () => sign * (laneOuter - 0.28), () => sign * (laneOuter - 0.1), -0.008, lineOptions);
    const lines = mergeGeometries([innerLine, outerLine], false);
    innerLine.dispose();
    outerLine.dispose();
    if (lines) {
        group.add(new THREE.Mesh(lines, paintMaterial()));
    }

    // Линия на ограничението на скоростта (бяла, напречна) на входа.
    group.add(new THREE.Mesh(transverseLineGeometry(track, (from + taper) * spacing, sign * laneInner, sign * laneOuter, 0.3, 0xf2f2f2, laneY), paintMaterial()));

    // Гаражната сграда: фасада с отворени боксове + плътно тяло с покрив.
    const garFrom = Math.max(from + taper + 3, Math.floor((from + to) / 2) - 32);
    const garTo = Math.min(to - taper - 3, Math.floor((from + to) / 2) + 32);

    if (garTo - garFrom > 10) {
        const { back = 13, masonry = 0, tone, phone = tone } = HIGH_PITS[track.slug] ?? {};
        const bayDepth = Math.min(5.5, back - 1.9);
        const frontOffset = sign * (laneOuter + 1.6);
        const backOffset = sign * (laneOuter + back);
        const height = 8;
        const spanMeters = (garTo - garFrom) * spacing;
        const bays = Math.floor(spanMeters / 6);
        opts.sightRecords.pitBuilding = [garFrom, garTo, frontOffset, backOffset, height, laneY];

        // Бетонен апрон между лентата и дъното на боксовете (теренът отвъд
        // банкета е по-ниско — без апрона се вижда процеп под гаражите).
        const apron = new THREE.Mesh(
            stripGeometry(track, from + taper, to - taper, () => sign * (laneOuter - 0.05), () => frontOffset + sign * (bayDepth + 0.1), -0.03, {
                color: DECOR.pitApron,
                variation: 0.04,
                drop: laneDrop,
            }),
            new THREE.MeshStandardMaterial({ vertexColors: true, metalness: 0, roughness: 0.9 })
        );
        apron.receiveShadow = true;
        group.add(apron);

        // Фасадата: една неповтаряща се текстура с номерирани боксове; вратите
        // са ДУПКИ (alphaTest), зад които стоят инстанцираните черупки. On the
        // right (sign > 0) u runs to the viewer's left: the doors keep their
        // place, the number plates are drawn mirrored so they read right.
        const facadeMaps = makeGarageTexture(spanMeters, bays, opts, sign > 0);
        const facadeMaterial = new THREE.MeshStandardMaterial({
            map: facadeMaps.map,
            emissiveMap: facadeMaps.emissiveMap,
            emissive: new THREE.Color(0xffffff),
            emissiveIntensity: opts.night ? 1.8 : 0,
            alphaTest: 0.5,
            metalness: 0.05,
            roughness: 0.7,
            side: THREE.FrontSide,
        });
        const facade = new THREE.Mesh(
            wallGeometry(track, garFrom, garTo, frontOffset, height, 0xffffff, 0xffffff, -0.3, { faceInward: true, groundFn: laneY }),
            facadeMaterial
        );
        facade.castShadow = opts.castShadow;
        facade.receiveShadow = true;
        // What realPits.js builds anew.
        facade.userData.plainPits = {};
        group.add(facade);

        // Стъклената лента на горния етаж — леко пред фасадата, отразява небето.
        const glass = new THREE.Mesh(
            wallGeometry(track, garFrom, garTo, frontOffset - sign * 0.06, 7.8, 0xffffff, 0xffffff, 5.2, { faceInward: true, groundFn: laneY }),
            new THREE.MeshStandardMaterial({ color: 0x9fb7cc, metalness: 0.9, roughness: 0.12, envMapIntensity: 1.0, side: THREE.FrontSide })
        );
        glass.userData.plainPits = {};
        group.add(glass);

        // Тяло: покрив + задна стена + двата края, слети в една геометрия.
        const roof = stripGeometry(track, garFrom, garTo, () => frontOffset, () => backOffset, height - 0.02, {
            color: DECOR.garageRoof,
            variation: 0.04,
            drop: laneDrop,
        });
        // Its walls go 4 m down: behind the pits the land may fall away (2.7 m at Zandvoort).
        const parts = [roof, wallGeometry(track, garFrom, garTo, backOffset, height, DECOR.garageBody, DECOR.garageBody, -4, { groundFn: laneY })];
        for (const row of [garFrom, garTo]) {
            const i = ((row % count) + count) % count;
            const corner = (offset, dy) => [xs[i] + nx[i] * offset, laneY(row, i, offset) + dy, zs[i] + nz[i] * offset];
            parts.push(quadGeometry([corner(frontOffset, -4), corner(backOffset, -4), corner(backOffset, height), corner(frontOffset, height)], DECOR.garageBody));
        }
        if (masonry > 0) {
            // Behind the building, a hand's width proud of it, and at both ends in to its front.
            const masonryAt = (row) => (row < garFrom || row > garTo ? frontOffset : backOffset + sign * 0.05);
            parts.push(wallGeometry(track, garFrom - 1, garTo + 1, masonryAt, 0, ...(opts.phone ? phone : tone), -masonry, { groundFn: laneY }));
        }
        const corners = (geometry) => geometry.index?.count ?? geometry.attributes.position.count;
        // Where the masonry begins: realPits.js leaves it standing.
        const masonryFrom = masonry > 0 ? parts.slice(0, -1).reduce((sum, part) => sum + corners(part), 0) : undefined;
        const body = mergeGeometries(parts, false);
        for (const part of parts) {
            part.dispose();
        }
        if (body) {
            const mesh = new THREE.Mesh(body, new THREE.MeshStandardMaterial({ vertexColors: true, metalness: 0.05, roughness: 0.75, side: THREE.DoubleSide }));
            mesh.castShadow = opts.castShadow;
            mesh.receiveShadow = true;
            mesh.userData.plainPits = { keep: masonryFrom };
            group.add(mesh);
        }

        // Боксовете: черупки, стълбове, тавански лампи, стелажи гуми, екипи.
        for (const mesh of buildGarageBays(track, garFrom, bays, frontOffset, sign, laneY, bayDepth, opts)) {
            mesh.userData.plainPits = {};
            group.add(mesh);
        }

        // Жълти очертания на пит боксовете: работна линия по дължината и
        // напречни черти между боксовете.
        const outlines = [
            stripGeometry(track, garFrom, garTo, () => frontOffset - sign * 4.3, () => frontOffset - sign * 4.15, -0.006, { color: 0xf5d020, drop: laneDrop }),
        ];
        for (let b = 0; b <= bays; b++) {
            const meters = garFrom * spacing + b * 6;
            outlines.push(transverseLineGeometry(track, meters, frontOffset - sign * 4.3, frontOffset - sign * 0.2, 0.15, 0xf5d020, laneY));
        }
        const outlineGeometry = mergeGeometries(outlines, false);
        for (const g of outlines) {
            g.dispose();
        }
        if (outlineGeometry) {
            group.add(new THREE.Mesh(outlineGeometry, paintMaterial()));
        }
    }

    return { group, sign, from, to, garages: [garFrom, garTo], outerOffset, animate: null };
}

/**
 * Напречна боядисана линия на дадени метри между две отмествания.
 *
 * @returns {THREE.BufferGeometry}
 */
function transverseLineGeometry(track, meters, offsetA, offsetB, width, color, groundFn) {
    const p = pointAt(track, meters);
    const row = Math.round(meters / track.spacing);
    const y = (offset) => groundFn(row, p.i, offset) + 0.012;
    const half = width / 2;
    const corner = (offset, along) => [p.x + p.nx * offset + p.tx * along, y(offset), p.z + p.nz * offset + p.tz * along];
    const lo = Math.min(offsetA, offsetB);
    const hi = Math.max(offsetA, offsetB);

    return quadGeometry([corner(lo, -half), corner(hi, -half), corner(hi, half), corner(lo, half)], color);
}

/**
 * Отворените боксове зад фасадата: инстанцирани черупки (под/таван/три
 * стени), стълбове между тях, светеща тавaнна лента, стелаж гуми във всеки
 * бокс и пит екип (една слята геометрия, един материал) в 30 % от тях.
 * D: дълбочината им, метри (на Монако сградата е по-тясна, HIGH_PITS).
 *
 * @returns {THREE.Object3D[]}
 */
function buildGarageBays(track, garFrom, bays, frontOffset, sign, laneY, D, opts) {
    const { spacing, nx, nz } = track;
    const out = [];
    const W = 5.4; // светла ширина между стълбовете
    const H = 4.4; // височина на вратата

    // Локална рамка на бокса: +x по тангентата (огледално вляво — симетрично),
    // +z навътре в сградата, y нагоре.
    const shells = new THREE.InstancedMesh(
        bayShellGeometry(W, D, H),
        new THREE.MeshStandardMaterial({ vertexColors: true, metalness: 0, roughness: 0.85, side: THREE.DoubleSide }),
        bays
    );

    const pillar = new THREE.BoxGeometry(0.6, H, 0.6);
    pillar.translate(0, H / 2, 0);
    const pillars = new THREE.InstancedMesh(pillar, new THREE.MeshStandardMaterial({ color: 0x9a9ea6, metalness: 0, roughness: 0.8 }), bays + 1);

    const lamp = new THREE.BoxGeometry(W - 0.8, 0.08, 0.3);
    lamp.translate(0, H - 0.06, D / 2);
    const lamps = new THREE.InstancedMesh(
        lamp,
        new THREE.MeshStandardMaterial({ color: 0xfffaf0, emissive: 0xfff1dc, emissiveIntensity: opts.night ? 2.2 : 0.9, roughness: 0.4 }),
        bays
    );

    const rackTyre = new THREE.CylinderGeometry(0.33, 0.33, 0.25, 10);
    const rackParts = [];
    for (let k = 0; k < 4; k++) {
        const tyre = rackTyre.clone();
        tyre.translate(-1.9, 0.13 + k * 0.26, D - 1.2);
        rackParts.push(tyre);
    }
    rackTyre.dispose();
    const rack = mergeGeometries(rackParts, false);
    for (const g of rackParts) {
        g.dispose();
    }
    const racks = new THREE.InstancedMesh(rack, new THREE.MeshStandardMaterial({ color: 0x1c1c1f, metalness: 0, roughness: 0.9 }), bays);

    const matrix = new THREE.Matrix4();
    const position = new THREE.Vector3();
    const quaternion = new THREE.Quaternion();
    const one = new THREE.Vector3(1, 1, 1);
    const suits = [0x2563eb, 0xff7a00, 0x00a36c, 0xd7d7de, 0xe6007e, 0xf5c400, 0xd42a26, 0x8b5cf6];
    const crewParts = [];
    const figure = makeFigureGeometry(0xffffff, 0xe8e8ec, 0x1c1e24);

    const placeAt = (meters) => {
        const p = pointAt(track, meters);
        const row = Math.round(meters / spacing);
        position.set(p.x + p.nx * frontOffset, laneY(row, p.i, frontOffset), p.z + p.nz * frontOffset);
        // Локално +z → sign·n (навътре в сградата).
        quaternion.setFromAxisAngle(UP, Math.atan2(nx[p.i] * sign, nz[p.i] * sign));
    };

    for (let b = 0; b < bays; b++) {
        const centre = garFrom * spacing + (b + 0.5) * 6;
        placeAt(centre);
        matrix.compose(position, quaternion, one);
        shells.setMatrixAt(b, matrix);
        lamps.setMatrixAt(b, matrix);
        racks.setMatrixAt(b, matrix);

        if (hashNoise(b * 3.7 + 11) < 0.3) {
            // Двама механици пред бокса, с лице към лентата.
            for (const dx of [-0.7, 0.7]) {
                const along = centre + dx;
                const q = pointAt(track, along);
                const offset = frontOffset - sign * 1.6;
                const faceYaw = Math.atan2(-q.nx * sign, -q.nz * sign);
                const copy = placedCopy(figure, q.x + q.nx * offset, laneY(Math.round(along / spacing), q.i, offset), q.z + q.nz * offset, faceYaw);
                paintTorso(copy, suits[(b + (dx > 0 ? 1 : 0)) % suits.length]);
                crewParts.push(copy);
            }
        }
    }
    for (let b = 0; b <= bays; b++) {
        placeAt(garFrom * spacing + b * 6);
        matrix.compose(position, quaternion, one);
        pillars.setMatrixAt(b, matrix);
    }
    figure.dispose();

    finishInstanced(shells, bays, false);
    finishInstanced(pillars, bays + 1, opts.castShadow);
    finishInstanced(lamps, bays, false);
    finishInstanced(racks, bays, false);
    out.push(shells, pillars, lamps, racks);

    if (crewParts.length > 0) {
        const crew = mergeGeometries(crewParts, false);
        for (const g of crewParts) {
            g.dispose();
        }
        if (crew) {
            const mesh = new THREE.Mesh(crew, new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.8 }));
            mesh.castShadow = opts.castShadow;
            out.push(mesh);
        }
    }

    return out;
}

/**
 * Пребоядисва туловището на поставена в света фигура (върховете между 0.74
 * и 1.33 m над най-ниската ѝ точка) — различни гащеризони от една геометрия.
 *
 * @param {THREE.BufferGeometry} geometry
 * @param {number} color
 */
function paintTorso(geometry, color) {
    const c = new THREE.Color(color);
    const pos = geometry.attributes.position;
    const col = geometry.attributes.color;
    let minY = Infinity;
    for (let v = 0; v < pos.count; v++) {
        minY = Math.min(minY, pos.getY(v));
    }
    for (let v = 0; v < pos.count; v++) {
        const h = pos.getY(v) - minY;
        if (h > 0.74 && h < 1.33) {
            col.setXYZ(v, c.r, c.g, c.b);
        }
    }
}

/**
 * Черупка на бокс: под, таван, задна и две странични стени с vertex цветове,
 * локално x∈[−W/2, W/2], y∈[0, H], z∈[0, D].
 *
 * @returns {THREE.BufferGeometry}
 */
function bayShellGeometry(W, D, H) {
    const parts = [];
    const add = (geometry, color) => {
        paintGeometryFlat(geometry, color);
        parts.push(geometry);
    };

    const floor = new THREE.PlaneGeometry(W, D);
    floor.rotateX(-Math.PI / 2);
    floor.translate(0, 0.01, D / 2);
    add(floor, 0x3b3d42);

    const ceiling = new THREE.PlaneGeometry(W, D);
    ceiling.rotateX(Math.PI / 2);
    ceiling.translate(0, H, D / 2);
    add(ceiling, 0xd8dade);

    const backWall = new THREE.PlaneGeometry(W, H);
    backWall.rotateY(Math.PI);
    backWall.translate(0, H / 2, D);
    add(backWall, 0x6c7078);

    for (const s of [-1, 1]) {
        const side = new THREE.PlaneGeometry(D, H);
        side.rotateY((s * -Math.PI) / 2);
        side.translate((s * W) / 2, H / 2, D / 2);
        add(side, 0x7a7e86);
    }

    const merged = mergeGeometries(parts, false);
    for (const g of parts) {
        g.dispose();
    }

    return merged;
}

/**
 * Гантрито на пит стената: стойки на 6 m с монитори, обърнати към питлейна
 * (към инженерите), както на истинската стена. Стойката и кутията на монитора
 * са един тъмен меш; светещият е само екранът (тънка плоскост на лицето на
 * кутията), и то само нощем — от трасето се вижда гърбът.
 *
 * @returns {THREE.Object3D[]}
 */
function buildPitWallGantry(track, wallFrom, wallTo, offset, sign, laneY, opts) {
    const { spacing, nx, nz } = track;
    const meters = (wallTo - wallFrom) * spacing;
    const count = Math.max(1, Math.floor(meters / 6));

    const stand = new THREE.BoxGeometry(0.15, 2.4, 0.15);
    stand.translate(0, 1.2, 0);
    const casing = new THREE.BoxGeometry(1.2, 0.5, 0.08);
    casing.translate(0, 2.05, 0);
    const standAndCasing = mergeGeometries([stand, casing], false);
    stand.dispose();
    casing.dispose();
    const stands = new THREE.InstancedMesh(standAndCasing, new THREE.MeshStandardMaterial({ color: 0x2c2f34, metalness: 0.3, roughness: 0.6 }), count);

    const screen = new THREE.PlaneGeometry(1.1, 0.42);
    screen.translate(0, 2.05, 0.041);
    const monitors = new THREE.InstancedMesh(
        screen,
        new THREE.MeshStandardMaterial({ color: 0x0c0e12, emissive: 0x9fb4ff, emissiveIntensity: opts.night ? 2.5 : 0, roughness: 0.3 }),
        count
    );

    const matrix = new THREE.Matrix4();
    const position = new THREE.Vector3();
    const quaternion = new THREE.Quaternion();
    const one = new THREE.Vector3(1, 1, 1);

    for (let k = 0; k < count; k++) {
        const m = wallFrom * spacing + (k + 0.5) * 6;
        const p = pointAt(track, m);
        position.set(p.x + p.nx * offset, laneY(Math.round(m / spacing), p.i, offset), p.z + p.nz * offset);
        // Екраните гледат към питлейна (local +z → sign·n).
        quaternion.setFromAxisAngle(UP, Math.atan2(nx[p.i] * sign, nz[p.i] * sign));
        matrix.compose(position, quaternion, one);
        stands.setMatrixAt(k, matrix);
        monitors.setMatrixAt(k, matrix);
    }
    finishInstanced(stands, count, false);
    finishInstanced(monitors, count, false);
    opts.sightRecords.pitWall = [wallFrom, wallTo, offset, laneY];

    return [stands, monitors];
}

/**
 * Grid boxes for the rescue tier, which compiles no shader grid: the pre-U1
 * unlit material (same program as before, M20), but at surfaceShader's boxes
 * (gridLayoutFor = race.js gridSlot()), following the ribbon's surface and
 * bank. The side bars stop at the front bar, so no corner blends twice.
 *
 * @param {import('./track.js').Track} track
 * @returns {THREE.Mesh}
 */
function buildRescueGrid(track) {
    const { count, spacing, xs, ys, zs, nx, nz, bankSlope } = track;
    const layout = gridLayoutFor(track);
    const { front, depth, halfWidth, line } = GRID_BOX;
    // [lateral from, lateral to, along from, along to] per bar, from the slot's reference point.
    const bars = [
        [-halfWidth, halfWidth, front - line, front],
        [-halfWidth, -halfWidth + line, front - depth, front - line],
        [halfWidth - line, halfWidth, front - depth, front - line],
    ];
    const positions = new Float32Array(layout.count * bars.length * 4 * 3);
    const indices = new Uint16Array(layout.count * bars.length * 6);
    const wrap = (row) => ((row % count) + count) % count;
    let v = 0;
    let n = 0;
    const put = (row, lateral, along) => {
        // The ribbon between rows is linear: interpolate like mesh.js lerpRow.
        const rowF = row + along / spacing;
        const base = Math.floor(rowF);
        const t = rowF - base;
        const i0 = wrap(base);
        const i1 = wrap(base + 1);
        const lerp = (values) => values[i0] + (values[i1] - values[i0]) * t;
        positions[v * 3] = lerp(xs) + lerp(nx) * lateral;
        positions[v * 3 + 1] = lerp(ys) - lateral * lerp(bankSlope) + Y_RESCUE_GRID;
        positions[v * 3 + 2] = lerp(zs) + lerp(nz) * lateral;
        v++;
    };
    for (let slot = 0; slot < layout.count; slot++) {
        const row = layout.rows[slot];
        const lateral = layout.lateral[slot];
        for (const [l0, l1, a0, a1] of bars) {
            const first = v;
            put(row, lateral + l0, a0);
            put(row, lateral + l1, a0);
            put(row, lateral + l0, a1);
            put(row, lateral + l1, a1);
            indices.set([first, first + 1, first + 2, first + 1, first + 3, first + 2], n);
            n += 6;
        }
    }
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    geometry.setIndex(new THREE.BufferAttribute(indices, 1));
    geometry.computeBoundingSphere();
    const mesh = new THREE.Mesh(
        geometry,
        // Front side up (n × t = +y): the same program as the pre-U1 grid mesh.
        new THREE.MeshBasicMaterial({ color: 0xe8e8ea, transparent: true, opacity: 0.85 })
    );
    mesh.name = 'rescue-grid';

    return mesh;
}

/**
 * Гантри над стартовата линия: две колони, решетъчна греда (truss), LED табло
 * и 5×2 лещи — по един емисивен материал НА КОЛОНА, за да може стартовата
 * процедура да ги пали една по една (Game.#launchFrame чете `lights[i]`).
 *
 * @param {import('./track.js').Track} track
 * @param {object} opts
 * @returns {{group: THREE.Group, lights: THREE.MeshStandardMaterial[], setText: (text: string) => void}}
 */
function buildStartGantry(track, opts) {
    const group = new THREE.Group();
    const half = track.halfWidths[Math.round(6 / track.spacing) % track.count];
    const p = pointAt(track, 6);
    const yaw = Math.atan2(p.tx, p.tz);

    const frame = new THREE.MeshStandardMaterial({ color: DECOR.gantry, metalness: 0.5, roughness: 0.5 });

    const beamY = 7.2;
    const beamLength = half * 2 + 5;
    const section = 1.0; // квадратно сечение на гредата

    const parts = [];
    for (const s of [-1, 1]) {
        const pillar = new THREE.BoxGeometry(0.7, beamY + 1.0, 0.7);
        pillar.translate(s * (half + 2.0), (beamY + 1.0) / 2 - 0.4, 0);
        parts.push(pillar);
    }
    // Четирите пояса на решетката.
    for (const sy of [-1, 1]) {
        for (const sz of [-1, 1]) {
            const chord = new THREE.BoxGeometry(beamLength, 0.12, 0.12);
            chord.translate(0, beamY + (sy * section) / 2, (sz * section) / 2);
            parts.push(chord);
        }
    }
    const merged = mergeGeometries(parts, false);
    for (const g of parts) {
        g.dispose();
    }
    const structure = new THREE.Mesh(merged, frame);
    structure.castShadow = opts.castShadow;
    group.add(structure);

    // Диагоналите на четирите стени на гредата — инстанцирани.
    const bays = Math.max(2, Math.floor(beamLength / section));
    const strut = new THREE.BoxGeometry(0.06, Math.hypot(section, section), 0.06);
    // Own copy: one material on a plain and an instanced mesh makes three
    // re-select its program on every switch between them (twice per pass
    // with the gantry in view).
    const struts = new THREE.InstancedMesh(strut, frame.clone(), bays * 4);
    const matrix = new THREE.Matrix4();
    const position = new THREE.Vector3();
    const quaternion = new THREE.Quaternion();
    const euler = new THREE.Euler();
    const one = new THREE.Vector3(1, 1, 1);
    let n = 0;
    for (let b = 0; b < bays; b++) {
        const x = -beamLength / 2 + (b + 0.5) * section;
        const dir = b % 2 === 0 ? 1 : -1;
        // Вертикални стени (предна/задна): въртене около z; хоризонтални
        // (горна/долна): лежаща диагонала около y.
        for (const sz of [-1, 1]) {
            position.set(x, beamY, (sz * section) / 2);
            quaternion.setFromEuler(euler.set(0, 0, (dir * Math.PI) / 4));
            struts.setMatrixAt(n++, matrix.compose(position, quaternion, one));
        }
        for (const sy of [-1, 1]) {
            position.set(x, beamY + (sy * section) / 2, 0);
            quaternion.setFromEuler(euler.set(0, (dir * Math.PI) / 4, Math.PI / 2));
            struts.setMatrixAt(n++, matrix.compose(position, quaternion, one));
        }
    }
    finishInstanced(struts, n, false);
    group.add(struts);

    // LED табло с логото на Падок (с червената точка) и мястото на кирилица
    // (circuitNameBg: never the official name, which carries sponsors). Леко
    // пред гредата (към прииждащите коли).
    const board = makeBoardCanvas();
    const boardMaterial = new THREE.MeshStandardMaterial({
        color: 0x000000,
        emissiveMap: board.texture,
        emissive: new THREE.Color(0xffffff),
        emissiveIntensity: 1.4,
        roughness: 0.6,
    });
    const banner = new THREE.Mesh(new THREE.PlaneGeometry(beamLength * 0.7, 0.85), boardMaterial);
    banner.position.set(0, beamY + 1.15, -0.65);
    // Лицето на плоскостта е по +z (надолу по трасето) — обръщаме го към
    // прииждащите коли, иначе четат текста огледално.
    banner.rotation.y = Math.PI;
    group.add(banner);
    board.draw(circuitNameBg(track.slug), true);

    // Кутията с лещите под гредата: тъмен корпус + 5 колони × 2 лещи.
    const housing = new THREE.Mesh(new THREE.BoxGeometry(5.6, 1.5, 0.5), new THREE.MeshStandardMaterial({ color: 0x15171b, roughness: 0.6 }));
    housing.position.set(0, beamY - 1.3, -0.35);
    group.add(housing);

    const lights = [];
    const lensProto = new THREE.CylinderGeometry(0.22, 0.22, 0.1, 12);
    lensProto.rotateX(Math.PI / 2);
    for (let i = 0; i < 5; i++) {
        const material = new THREE.MeshStandardMaterial({
            color: 0x17090b,
            emissive: 0xff1f1f,
            emissiveIntensity: 0,
            roughness: 0.55,
        });
        const upper = lensProto.clone();
        upper.translate(0, 0.32, 0);
        const lower = lensProto.clone();
        lower.translate(0, -0.32, 0);
        const column = mergeGeometries([upper, lower], false);
        upper.dispose();
        lower.dispose();
        const pod = new THREE.Mesh(column, material);
        pod.position.set((i - 2) * 1.05, beamY - 1.3, -0.64);
        group.add(pod);
        lights.push(material);
    }
    lensProto.dispose();

    group.position.set(p.x, p.y, p.z);
    group.rotation.y = yaw;
    // Wet-streak sources (U-RIG wetStreaks.js, WET_STREAK_FLOATS = 8 each,
    // kind 2 GANTRY): every column, lit or dark, so the streak's running
    // mean also sees the dark ones (U-RIG contract); at the lens pair's
    // centre in world space (y = the lamp's own height, as wetStreaks
    // expects of standing sources), 3.2 (lit) ≈ 640 cd [E]. Allocation-free.
    const cos = Math.cos(yaw);
    const sin = Math.sin(yaw);
    const lensWorld = new Float32Array(15);
    for (let i = 0; i < 5; i++) {
        const lx = (i - 2) * 1.05;
        lensWorld[i * 3] = p.x + lx * cos - 0.64 * sin;
        lensWorld[i * 3 + 1] = p.y + beamY - 1.3;
        lensWorld[i * 3 + 2] = p.z - lx * sin - 0.64 * cos;
    }
    const emitters = (out, first = 0) => {
        let n = 0;
        for (let i = 0; i < 5 && (first + n + 1) * 8 <= out.length; i++) {
            const o = (first + n) * 8;
            out[o] = lensWorld[i * 3];
            out[o + 1] = lensWorld[i * 3 + 1];
            out[o + 2] = lensWorld[i * 3 + 2];
            out[o + 3] = 1;
            out[o + 4] = 0.014;
            out[o + 5] = 0.014;
            out[o + 6] = lights[i].emissiveIntensity * 200;
            out[o + 7] = 2;
            n++;
        }
        return n;
    };
    // Beam, lens housing and banner: local z -0.9 ... 0.5 around the pillars' line.
    markOverhead([structure, housing, banner], {
        x: p.x,
        z: p.z,
        dirX: p.tx,
        dirZ: p.tz,
        halfAlong: 0.9,
        halfAcross: beamLength / 2,
        bottom: p.y + beamY - 2.05,
        top: p.y + beamY + 1.6,
    });
    opts.sightRecords.startGantry = [p, half];

    return { group, lights, emitters, setText: board.draw };
}

/**
 * Canvas на LED таблото 1024×128 с функция за пренаписване (needsUpdate само
 * при setGantryText — Game го вика при нов рекорд, не по кадър). With `brand`
 * the text follows the Падок logo: the word and its red dot.
 *
 * @returns {{texture: THREE.CanvasTexture, draw: (text: string, brand?: boolean) => void}}
 */
function makeBoardCanvas() {
    const w = 1024;
    const h = 128;
    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext('2d');
    const texture = new THREE.CanvasTexture(canvas);
    texture.colorSpace = THREE.SRGBColorSpace;

    const draw = (text, brand = false) => {
        ctx.fillStyle = '#0a0a0c';
        ctx.fillRect(0, 0, w, h);
        // LED растер: тъмна решетка върху фона.
        ctx.fillStyle = '#141518';
        for (let x = 0; x < w; x += 8) {
            ctx.fillRect(x, 0, 1, h);
        }
        ctx.fillStyle = '#f2f2f2';
        ctx.textAlign = 'left';
        ctx.textBaseline = 'middle';
        let size = 64;
        ctx.font = `bold ${size}px sans-serif`;
        // The spaces after the logo word leave room for its dot.
        const label = `${brand ? 'Падок   ' : ''}${text ?? ''}`;
        let width = ctx.measureText(label).width || 1;
        if (width > w * 0.9) {
            size = Math.max(24, Math.floor((size * w * 0.9) / width));
            ctx.font = `bold ${size}px sans-serif`;
            width = ctx.measureText(label).width || 1;
        }
        const x = (w - width) / 2;
        ctx.fillText(label, x, h / 2 + 2);
        if (brand) {
            ctx.fillStyle = '#d42a26';
            ctx.beginPath();
            ctx.arc(x + ctx.measureText('Падок').width + size * 0.2, h / 2 + 2 + size * 0.26, size * 0.13, 0, Math.PI * 2);
            ctx.fill();
        }
        texture.needsUpdate = true;
    };

    return { texture, draw };
}

// ── Завоите: чакъл, бариери, табели, мраморчета ──────────────────────────

/**
 * Run-off зони от външната страна на по-бързите завои: чакъл (класика) или
 * асфалтов апрон (модерните писти), според характера на пистата. Пустинните
 * писти (look.terrain.kind 'sand') получават пясъчен тон.
 *
 * @param {import('./track.js').Track} track
 * @param {import('./circuits.js').CircuitStyle} circuit
 * @param {object} opts
 * @returns {THREE.Mesh|null}
 */
function buildRunoffZones(track, circuit, opts) {
    const halfAt = (i) => track.halfWidths[i];
    const ranges = curvatureRanges(track, 0.014, 4);

    if (ranges.length === 0) {
        return null;
    }

    // Vertex colours stay near white on both: they multiply the map (gravel
    // texture, or the shared asphalt maps once Game assigns them). The asphalt
    // tone is material.color. The old asphalt strip baked 0x46464c +- 0.025
    // into the vertices: a +-40 % per-row banding, and a map on top of that
    // would have gone near black.
    const gravelly = circuit.runoff !== 'asphalt';
    const variation = gravelly ? 0.08 : 0.02;
    // The asphalt apron starts AT the track edge, flush (the sim already
    // treats half ... half + 8 as apron); a gravel trap keeps its grass strip.
    const inner = gravelly ? 1.15 : 0;
    const y = gravelly ? Y_GRAVEL : Y_RUNOFF_ASPHALT;
    const geometries = [];

    for (const range of ranges) {
        const out = -range.side;
        // From left to right, as mesh.js cuts the verge. Where the banking
        // changes, the two triangles of a quad leave its plane; cut along the
        // other diagonal, strips on the left dipped up to 10 cm into the grass.
        const edges = [inner, RUNOFF_WIDTH - 0.2].map((reach) => (row, i) => out * Math.min(halfAt(i) + reach, ownGround(track, i, out)));
        const [left, right] = out > 0 ? edges : edges.reverse();
        geometries.push(stripGeometry(track, range.from - 14, range.to + 6, left, right, y, { color: 0xffffff, variation, drop: RUNOFF_DROP }));
    }

    const merged = mergeGeometries(geometries, false);
    for (const g of geometries) {
        g.dispose();
    }

    if (!merged) {
        return null;
    }

    const sandy = opts.look.terrain?.kind === 'sand';
    const mesh = new THREE.Mesh(
        merged,
        gravelly
            ? new THREE.MeshStandardMaterial({ map: makeGravelTexture(sandy), vertexColors: true, metalness: 0, roughness: 1 })
            : new THREE.MeshStandardMaterial({ color: DECOR.asphaltRunoff, vertexColors: true, metalness: 0, roughness: 1 })
    );
    mesh.receiveShadow = true;

    return mesh;
}

/**
 * How far out the ground beside a row is its own: farther on another row of
 * the same chicane is nearer. The sim asks the nearest row for the surface; a
 * strip that went on lay on the other bend's grass.
 *
 * @param {import('./track.js').Track} track
 * @param {number} i
 * @param {number} side
 * @returns {number} Metres from the centreline
 */
function ownGround(track, i, side) {
    let reach = Infinity;
    for (let n = -6; n < 7; n++) {
        const { x, z } = pointAt(track, (i + n) * track.spacing);
        const dx = x - track.xs[i];
        const dz = z - track.zs[i];
        const across = (dx * track.nx[i] + dz * track.nz[i]) * side;
        if (across > 0) {
            reach = Math.min(reach, (dx * dx + dz * dz) / across / 2);
        }
    }

    return reach;
}

/**
 * Диапазоните на бариерите (гуми/TecPro) зад run-off зоните на тежките завои.
 *
 * @param {import('./track.js').Track} track
 * @returns {Array<{from: number, to: number, side: number}>}
 */
function barrierRanges(track) {
    return curvatureRanges(track, 0.022, 4);
}

/** Tyre walls and Tecpro stand at most this deep in the skirt: where the land fell away under it they were gone, up to 15 m down. */
const BARRIER_SUNK = 0.5;
const overSkirt = (sampler) => Object.create(sampler, { overSkirt: { value: true } });

/**
 * Where the hoardings stand at row i's sim wall (track.js wallLeft/wallRight),
 * as trackside.js barrierKinds lays the barriers out: on the top of the tyre
 * wall's belt or the Tecpro blocks where decor draws them (barrierRanges ± 6
 * rows), of trackside's 1 m concrete on the pit straight's other side, and
 * elsewhere of its armco, whose upper rail tops out ARMCO_TOP over the
 * visible ground at the wall line (mesh.js vergeHeight with its skirt, or
 * the terrain where that is higher). Where track.js ramps a tyre wall's or
 * Tecpro's wall down to the grass in front of the barrier, nothing is drawn
 * on the wall line and the board stands on that ground.
 *
 * @param {import('./track.js').Track} track
 * @param {import('./circuits.js').CircuitStyle} circuit
 * @param {object} sampler
 * @returns {(i: number, side: number) => number} The world y of a board's bottom edge
 */
function barrierTops(track, circuit, sampler) {
    const { xs, ys, zs, nx, nz, count, halfWidths, bankSlope, pitLane } = track;
    // [row · 2 + (side > 0)]: 1 decor's Tecpro or tyre wall, 2 trackside's pit-straight concrete.
    const kinds = new Uint8Array(count * 2);
    const mark = (from, to, side, kind) => {
        for (let r = from; r <= to; r++) {
            kinds[(((r % count) + count) % count) * 2 + (side > 0)] = kind;
        }
    };
    if (pitLane) {
        mark(pitLane.from, pitLane.to, -pitLane.sign, 2);
    }
    for (const range of circuit.runoff === 'none' ? [] : barrierRanges(track)) {
        mark(range.from - 6, range.to + 6, -range.side, 1);
    }
    // buildTecproBarriers: 1 m blocks on the ground − 0.05 at half + 8.9, their face at 8.4;
    // buildTyreStacks: the belt at half + 8.25, 1.1 m over the ground.
    const [face, at, top] = circuit.runoff === 'asphalt' ? [8.4, 8.9, 0.95] : [8.25, 8.25, 1.1];

    return (i, side) => {
        const wall = (side > 0 ? track.wallRight : track.wallLeft)[i];
        const lateral = side * wall;
        const outside = wall - halfWidths[i];
        const kind = kinds[i * 2 + (side > 0)];
        if (kind === 1 && outside > face - 0.01) {
            return groundY(track, overSkirt(sampler), i, side * (halfWidths[i] + at)) + top;
        }
        if (kind === 2) {
            return ys[i] - lateral * bankSlope[i] + 1;
        }
        const ground = Math.max(
            ys[i] + Y_GRASS - outside * RUNOFF_DROP - Math.max(0, outside - RUNOFF_WIDTH) * SKIRT_SLOPE - lateral * bankSlope[i],
            sampleHeight(sampler, xs[i] + nx[i] * lateral, zs[i] + nz[i] * lateral)
        );

        return kind === 1 ? ground - 0.1 : ground + ARMCO_TOP;
    };
}

// sightTags.js (W4.4, a lazy chunk) builds the TV structures' tags and barrierTopY with these.
export { CROSSOVER_DECK, barrierRanges, barrierTops };

/**
 * Купчини гуми зад run-off зоните: LatheGeometry с четири бандажа (чете се
 * като стек, не като цилиндър), instanceColor, гумена нормала на десктоп;
 * пред тях — лента конвейер, зад тях — защитна ограда.
 *
 * @param {import('./track.js').Track} track
 * @param {object} opts
 * @returns {THREE.Object3D[]}
 */
function buildTyreStacks(track, opts) {
    const { xs, zs, nx, nz, count, halfWidths } = track;
    const ranges = barrierRanges(track);
    const ground = overSkirt(opts.sampler);
    const out = [];

    if (ranges.length === 0) {
        return out;
    }

    let capacity = 0;
    for (const range of ranges) {
        capacity += Math.ceil((range.to - range.from + 13) / 3);
    }

    const geometry = tyreStackGeometry();
    const material = new THREE.MeshStandardMaterial({ color: 0xffffff, metalness: 0, roughness: 0.92 });
    if (!opts.lowPower) {
        const rubber = makeNoiseNormalMap({ size: 128, cells: 12, octaves: 2, strength: 0.6, seed: 5 });
        rubber.repeat.set(6, 2);
        material.normalMap = rubber;
        material.normalScale.set(0.5, 0.5);
    }
    const mesh = new THREE.InstancedMesh(geometry, material, capacity);

    const matrix = new THREE.Matrix4();
    const colour = new THREE.Color();
    const base = new THREE.Color(DECOR.tyre);
    let n = 0;
    const belts = [];
    const fences = [];

    for (const range of ranges) {
        const side = -range.side;

        for (let r = range.from - 6; r <= range.to + 6 && n < capacity; r += 3) {
            const i = ((r % count) + count) % count;
            const offset = side * (halfWidths[i] + 8.9);

            matrix.makeRotationY(hashNoise(i) * Math.PI);
            matrix.setPosition(
                xs[i] + nx[i] * offset,
                groundY(track, ground, i, offset) - 0.05,
                zs[i] + nz[i] * offset
            );
            mesh.setMatrixAt(n, matrix);

            // Предимно черни, с редки бели/червени „маркирани" купчини.
            const roll = hashNoise(i * 3.7);
            colour.set(roll > 0.82 ? DECOR.tyreAccent[roll > 0.92 ? 1 : 0] : base);
            mesh.setColorAt(n, colour);
            n++;
        }

        // Лентата (конвейерът) пред гумите и оградата зад тях — всяка на
        // земята чрез groundFn.
        const groundFn = (row, i, offset) => groundY(track, ground, i, offset);
        const beltFn = (row, i) => side * (halfWidths[i] + 8.25);
        const fenceFn = (row, i) => side * (halfWidths[i] + 9.7);
        for (const [a, b] of chunkRows(range.from - 6, range.to + 6)) {
            belts.push(wallGeometry(track, a, b, beltFn, 1.1, DECOR.belt, DECOR.belt, -0.15, { uvTile: 2, faceInward: true, groundFn }));
            fences.push(fenceGeometry(track, a, b, fenceFn, -0.3, 3.4, groundFn));
        }
    }

    finishInstanced(mesh, n, opts.castShadow);
    out.push(mesh);

    if (belts.length > 0) {
        out.push(batchChunks(belts, new THREE.MeshStandardMaterial({ map: opts.phone ? WHITE_TEXEL : null, vertexColors: true, metalness: 0, roughness: 0.7, side: THREE.FrontSide }), { castShadow: opts.castShadow }));
    }
    if (fences.length > 0) {
        out.push(batchChunks(fences, fenceMaterial(opts), { castShadow: false }));
        out.push(buildFencePoles(track, ranges.map((r) => ({ from: r.from - 6, to: r.to + 6, offsetFn: (i) => -r.side * (halfWidths[i] + 9.7) })), { ...opts, sampler: ground }));
    }

    return out;
}

/**
 * Профил на стек от четири гуми (издутина на бандаж, стеснение на ръба),
 * потънал 0.12 m под основата.
 *
 * @returns {THREE.LatheGeometry}
 */
function tyreStackGeometry() {
    const points = [new THREE.Vector2(0.0001, -0.12), new THREE.Vector2(0.52, -0.12)];
    for (let k = 0; k < 4; k++) {
        const y0 = k * 0.29;
        points.push(new THREE.Vector2(0.52, y0), new THREE.Vector2(0.6, y0 + 0.07), new THREE.Vector2(0.6, y0 + 0.22), new THREE.Vector2(0.52, y0 + 0.29));
    }
    points.push(new THREE.Vector2(0.0001, 1.16));

    return new THREE.LatheGeometry(points, 12);
}

/**
 * TecPro бариери (модерните асфалтови run-off зони): червено/бели блокове
 * по 2.8 m, плътно един до друг, с ограда зад тях.
 *
 * @param {import('./track.js').Track} track
 * @param {object} opts
 * @returns {THREE.Object3D[]}
 */
function buildTecproBarriers(track, opts) {
    const { spacing, halfWidths } = track;
    const ranges = barrierRanges(track);
    const ground = overSkirt(opts.sampler);
    const out = [];

    if (ranges.length === 0) {
        return out;
    }

    const blockLength = 2.8;
    let capacity = 0;
    for (const range of ranges) {
        capacity += Math.ceil(((range.to - range.from + 12) * spacing) / blockLength) + 1;
    }

    // Заоблените ръбове са 108 триъгълника на блок (неиндексирана геометрия)
    // — ~35 k за писта на десктоп; телефонът получава обикновена кутия.
    const geometry = opts.lowPower
        ? new THREE.BoxGeometry(1.0, 1.0, blockLength)
        : new RoundedBoxGeometry(1.0, 1.0, blockLength, 1, 0.08);
    geometry.translate(0, 0.5, 0);
    const mesh = new THREE.InstancedMesh(geometry, new THREE.MeshStandardMaterial({ color: 0xffffff, metalness: 0, roughness: 0.6 }), capacity);

    const matrix = new THREE.Matrix4();
    const position = new THREE.Vector3();
    const quaternion = new THREE.Quaternion();
    const one = new THREE.Vector3(1, 1, 1);
    const colour = new THREE.Color();
    let n = 0;
    const fences = [];

    for (const range of ranges) {
        const side = -range.side;
        const fromM = (range.from - 6) * spacing;
        const toM = (range.to + 6) * spacing;
        for (let m = fromM; m + blockLength <= toM && n < capacity; m += blockLength) {
            const centre = m + blockLength / 2;
            const p = pointAt(track, centre);
            const offset = side * (halfWidths[p.i] + 8.9);
            position.set(p.x + p.nx * offset, groundYAt(track, ground, centre, offset) - 0.05, p.z + p.nz * offset);
            quaternion.setFromAxisAngle(UP, Math.atan2(p.tx, p.tz));
            mesh.setMatrixAt(n, matrix.compose(position, quaternion, one));
            colour.set(DECOR.tecpro[n % 2]);
            mesh.setColorAt(n, colour);
            n++;
        }

        const groundFn = (row, i, offset) => groundY(track, ground, i, offset);
        const fenceFn = (row, i) => side * (halfWidths[i] + 9.7);
        for (const [a, b] of chunkRows(range.from - 6, range.to + 6)) {
            fences.push(fenceGeometry(track, a, b, fenceFn, -0.3, 3.4, groundFn));
        }
    }

    finishInstanced(mesh, n, opts.castShadow);
    out.push(mesh);
    if (fences.length > 0) {
        out.push(batchChunks(fences, fenceMaterial(opts), { castShadow: false }));
        out.push(buildFencePoles(track, ranges.map((r) => ({ from: r.from - 6, to: r.to + 6, offsetFn: (i) => -r.side * (halfWidths[i] + 9.7) })), { ...opts, sampler: ground }));
    }

    return out;
}

/**
 * Стълбовете на оградите: един на ред (4 m) по всеки диапазон, вкопани 0.4 m.
 * With `tunnel` (street walls run through the gallery) each pole carries its
 * lap metres as an instanced aAlong, so the openness patch darkens the poles
 * inside with the walls. `street` (the street walls of a circuit in
 * STRUCTURE_GUARD.streetGuardCircuits): round tubes on every
 * `streetPoleEvery`th row instead of a square post on every row, on the same
 * material.
 *
 * @param {import('./track.js').Track} track
 * @param {Array<{from: number, to: number, offsetFn: (i: number) => number}>} ranges
 * @param {object} opts
 * @param {{from: number, to: number}|null} [tunnel]
 * @param {boolean} [street]
 * @returns {THREE.InstancedMesh}
 */
function buildFencePoles(track, ranges, opts, tunnel = null, street = false) {
    const { xs, zs, nx, nz, count, spacing } = track;
    const every = street ? STRUCTURE_GUARD.streetPoleEvery : 1;
    let capacity = 0;
    for (const range of ranges) {
        capacity += Math.floor((range.to - range.from) / every) + 1;
    }

    const width = STRUCTURE_GUARD.streetPoleWidth;
    const pole = street ? new THREE.CylinderGeometry(width / 2, width / 2, 4.0, 6) : new THREE.BoxGeometry(0.12, 4.0, 0.12);
    pole.translate(0, 1.6, 0);
    const material = new THREE.MeshStandardMaterial({ color: new THREE.Color(0x3a3e46).multiplyScalar(opts.flood.post), metalness: 0.4, roughness: 0.6 });
    const mesh = new THREE.InstancedMesh(pole, material, Math.max(1, capacity));
    const along = tunnel ? new Float32Array(Math.max(1, capacity)) : null;
    const matrix = new THREE.Matrix4();
    let n = 0;

    for (const range of ranges) {
        for (let r = range.from; r <= range.to && n < capacity; r += every) {
            const i = ((r % count) + count) % count;
            const offset = range.offsetFn(i);
            matrix.identity();
            matrix.setPosition(xs[i] + nx[i] * offset, groundY(track, opts.sampler, i, offset), zs[i] + nz[i] * offset);
            if (along) {
                // Same lap metres as the walls' aAlong (row · spacing).
                along[n] = i * spacing;
            }
            mesh.setMatrixAt(n++, matrix);
        }
    }

    if (along) {
        pole.setAttribute('aAlong', new THREE.InstancedBufferAttribute(along, 1));
        applyTunnelOpenness(material, track, tunnel, { space: 'along' });
    }
    finishInstanced(mesh, n, false);

    return mesh;
}

/**
 * Спирачни табели (150/100/50) преди тежките завои. Лице с надпис, гладък
 * гръб (без огледален текст в ТВ
 * кадрите), колчета вкопани в земята.
 *
 * @param {import('./track.js').Track} track
 * @param {object} opts
 * @returns {THREE.Object3D[]}
 */
function buildMarkerBoards(track, opts) {
    const { curvature, count, spacing, halfWidths } = track;

    const placements = { 150: [], 100: [], 50: [] };
    const poles = [];

    for (const event of brakingEvents(track)) {
        const out = -event.side;
        for (const dist of [150, 100, 50]) {
            const row = event.from - Math.round(dist / spacing);
            const i = ((row % count) + count) % count;

            // Табелата стои само на прав участък — вътре в предишния завой не.
            if (Math.abs(curvature[i]) > 0.01) {
                continue;
            }

            placements[dist].push({ i, offset: out * (halfWidths[i] + 2.7) });
            poles.push({ i, offset: out * (halfWidths[i] + 2.7) });
        }
    }

    const meshes = [];
    const boardGeometry = boardQuadGeometry(1.0, 0.78);

    const buildSet = (list, label) => {
        if (list.length === 0) {
            return;
        }
        const texture = makeBoardTexture(label);
        texture.anisotropy = opts.maxAniso;
        const material = new THREE.MeshStandardMaterial({ map: texture, roughness: 0.6, side: THREE.FrontSide });
        const mesh = new THREE.InstancedMesh(boardGeometry, material, list.length);
        const matrix = new THREE.Matrix4();
        const quaternion = new THREE.Quaternion();
        const position = new THREE.Vector3();
        const scale = new THREE.Vector3(1, 1, 1);

        list.forEach((place, n) => {
            const { i, offset } = place;
            // С лице срещу движението — пилотът (и играчът) я четат отдалеч.
            quaternion.setFromAxisAngle(UP, Math.atan2(-track.tx[i], -track.tz[i]));
            position.set(
                track.xs[i] + track.nx[i] * offset,
                groundY(track, opts.propSampler, i, offset) + 1.45,
                track.zs[i] + track.nz[i] * offset
            );
            mesh.setMatrixAt(n, matrix.compose(position, quaternion, scale));
        });

        finishInstanced(mesh, list.length, opts.castShadow);
        meshes.push(mesh);
    };

    buildSet(placements[150], '150');
    buildSet(placements[100], '100');
    buildSet(placements[50], '50');

    // Общи колчета под всички табели, вкопани 0.4 m.
    if (poles.length > 0) {
        const poleGeometry = new THREE.BoxGeometry(0.1, 1.5, 0.1);
        poleGeometry.translate(0, 0.35, 0);
        const poleMesh = new THREE.InstancedMesh(
            poleGeometry,
            new THREE.MeshStandardMaterial({ color: 0x2c2f34, roughness: 0.8 }),
            poles.length
        );
        const matrix = new THREE.Matrix4();
        poles.forEach((place, n) => {
            const { i, offset } = place;
            matrix.identity();
            matrix.setPosition(
                track.xs[i] + track.nx[i] * offset,
                groundY(track, opts.propSampler, i, offset),
                track.zs[i] + track.nz[i] * offset
            );
            poleMesh.setMatrixAt(n, matrix);
        });
        finishInstanced(poleMesh, poles.length, opts.castShadow);
        meshes.push(poleMesh);
    }

    return meshes;
}

/**
 * Табела: лицев квад (горната половина на текстурата — надписът) + гръб с
 * обърната навивка (долната половина — плътно синьо). Един материал, без
 * огледален текст.
 *
 * @param {number} width
 * @param {number} height
 * @returns {THREE.BufferGeometry}
 */
function boardQuadGeometry(width, height) {
    const front = new THREE.PlaneGeometry(width, height);
    const back = new THREE.PlaneGeometry(width, height);
    back.rotateY(Math.PI);
    back.translate(0, 0, -0.02);
    const remap = (geometry, v0, v1) => {
        const uv = geometry.attributes.uv;
        for (let k = 0; k < uv.count; k++) {
            uv.setY(k, v0 + uv.getY(k) * (v1 - v0));
        }
    };
    remap(front, 0.5, 1);
    remap(back, 0, 0.5);
    const merged = mergeGeometries([front, back], false);
    front.dispose();
    back.dispose();

    return merged;
}

// ── Градски стени ────────────────────────────────────────────────────────

/**
 * Мантинели плътно по двете страни на цялото трасе (градска писта), с
 * предпазна ограда 0.95→3.6 m отгоре и стълбове. Бетон (metalness 0), на
 * парчета по 120 реда в BatchedMesh — един draw за стените, един за
 * оградите, сенчестият pass вижда само парчетата около колата. От страната
 * на питовете стената обикаля питлейна.
 *
 * @param {import('./track.js').Track} track
 * @param {import('./circuits.js').CircuitStyle} circuit
 * @param {{sign: number, from: number, to: number, garages: [number, number], outerOffset: (row: number) => number}} pit
 * @param {object} opts
 * @returns {THREE.Object3D[]}
 */
function buildStreetWalls(track, circuit, pit, opts) {
    const baseAt = (i) => track.halfWidths[i] + 1.45;
    const groundFn = (row, i, offset) => groundY(track, opts.sampler, i, offset);

    const high = HIGH_PITS[track.slug] !== undefined && track.pitLane !== null;
    const nonPitFn = (row, i) => -pit.sign * baseAt(i);
    // Откъм питовете: следва външния ръб на питлейна в неговия диапазон.
    const pitFn = (row, i) => {
        const wrapped = row > track.count / 2 ? row - track.count : row;
        if (wrapped > pit.from && wrapped < pit.to) {
            // High pits: where the car is held (track.js buildWallOffsets), a hand's width behind the pit wall whose two ends it meets.
            return high ? pit.sign * ((pit.sign > 0 ? track.wallRight : track.wallLeft)[i] + 0.12) : pit.outerOffset(wrapped) + pit.sign * 0.9;
        }
        return pit.sign * baseAt(i);
    };
    // Pits high over the road below: along the lane's edge the walls ran down
    // the slope to it, so they close the lane off beside the road instead.
    const walled = [
        [nonPitFn, 0, track.count],
        // An even row first: the tubes stand on every second one.
        high ? [pitFn, track.pitLane.wallTo - (track.pitLane.wallTo % 2), track.count + track.pitLane.wallFrom] : [pitFn, 0, track.count],
    ];

    // On STRUCTURE_GUARD.streetGuardCircuits the fence's level per 4 m quad on this build (streetFenceKey: the near
    // level or a streetFenceSegments level, marked where the toggle draws the rail), one batch per key, and the tubes;
    // every other street circuit keeps W2's walls: one fence batch on the shared painted-post texture (no entry for
    // setRescueStructures) and a square post on every row.
    const { guarded } = opts;
    // Tier R draws the rail alone on every level: its build gives 'faint' and a phone's 'rail' no batch of their own.
    // Nor has 'rail' one where visuals v2 are off: that look stays as it was.
    const levelAt = (row) => {
        const key = guarded ? streetFenceKey(STRUCTURE_GUARD, track.slug, row * track.spacing, opts.lowPower) : 'w2';

        return (opts.rescue && key === 'faint') || ((opts.rescue || !opts.visualsV2) && key === 'rail') ? 'empty' : key;
    };
    const walls = [];
    const fences = { empty: [], faint: [], w2: [] };
    for (const [offsetFn, first, end] of walled) {
        for (const [a, b] of chunkRows(first, end)) {
            walls.push(concreteWallGeometry(track, a, b, offsetFn, 0.95, groundFn));
            const fence = fenceGeometry(track, a, b, offsetFn, 0.95, 3.6, groundFn);
            const runs = streetFenceRuns(levelAt, a, b);
            if (runs.length === 1) {
                (fences[runs[0].level] ??= []).push(fence);
                continue;
            }
            for (const run of runs) {
                (fences[run.level] ??= []).push(stripRows(fence, run.from - a, run.to - a));
            }
            fence.dispose();
        }
    }

    if (high) {
        // The quay's edge: a parapet round the two mouths of the lane, from the garages in to the wall beside the road.
        const { from, to } = pit;
        const edge = (row, i) => (row <= from || row >= to ? pitFn(row, i) + pit.sign * 0.15 : pit.outerOffset(row) + pit.sign * 0.35);
        const ground = (row, i, offset) => track.ys[i] - offset * track.bankSlope[i] - 0.4;
        for (const [a, b] of [[from, pit.garages[0]], [pit.garages[1], to]]) {
            walls.push(concreteWallGeometry(track, a, b, edge, 1.35, ground));
        }
    }

    const wallMaterial = concreteMaterial(opts, { roughness: 0.8 });
    wallMaterial.color.multiplyScalar(opts.flood.wall);
    const levels = Object.keys(fences).filter((level) => fences[level].length > 0);
    const fenceMats = levels.map((level) => (level === 'w2' ? fenceMaterial(opts) : streetFenceMaterial(opts, level)));
    // Inside the tunnel the barriers darken with the gallery (by aAlong).
    if (opts.tunnelLight) {
        applyTunnelOpenness(wallMaterial, track, opts.tunnelLight, { space: 'along' });
        for (const fenceMat of fenceMats) {
            applyTunnelOpenness(fenceMat, track, opts.tunnelLight, { space: 'along' });
        }
    }
    const wallMesh = batchChunks(walls, wallMaterial, { castShadow: opts.castShadow });
    const fenceBatches = levels.map((level, k) => batchChunks(fences[level], fenceMats[k], { castShadow: false }));
    const poles = buildFencePoles(
        track,
        walled.map(([offsetFn, first, end]) => ({ from: first, to: end - 1, offsetFn: (i) => offsetFn(i, i) })),
        opts,
        opts.tunnelLight,
        guarded
    );

    return [wallMesh, ...fenceBatches, poles];
}

/**
 * Rows r0..r1 (counted from the strip's first row) of a wallGeometry strip,
 * vertex for vertex as in the whole strip, normals included, so a cut
 * between two levels changes nothing on either side of it.
 *
 * @param {THREE.BufferGeometry} strip
 * @param {number} r0
 * @param {number} r1
 * @returns {THREE.BufferGeometry}
 */
function stripRows(strip, r0, r1) {
    const part = new THREE.BufferGeometry();
    for (const [name, attribute] of Object.entries(strip.attributes)) {
        const size = attribute.itemSize;
        part.setAttribute(name, new THREE.BufferAttribute(attribute.array.slice(r0 * 2 * size, (r1 + 1) * 2 * size), size, attribute.normalized));
    }
    part.setIndex(new THREE.BufferAttribute(strip.index.array.slice(r0 * 6, r1 * 6).map((v) => v - r0 * 2), 1));
    part.computeBoundingSphere();

    return part;
}

// ── Тунел, маршали, прожектори, хеликоптер ───────────────────────────────

/**
 * Тунелът (Монако): бетонни стени, таван със светеща лента и портални рамки.
 * Таванът хвърля сянка → интериорът реално потъмнява, а лентата е емисивна
 * над прага на bloom-а (1.0) — прочутото оранжево сияние вместо плоска
 * оранжева плоскост.
 *
 * @param {import('./track.js').Track} track
 * @param {{from: number, to: number}} cfg Метри по обиколката
 * @param {object} opts
 * @returns {{group: THREE.Group, rowFrom: number, rowTo: number}}
 */
function buildTunnel(track, cfg, opts) {
    const group = new THREE.Group();
    const rowFrom = Math.round(cfg.from / track.spacing);
    const rowTo = Math.round(cfg.to / track.spacing);

    // Стените стоят на най-широкото място в диапазона — галерията е права.
    let half = 0;
    for (let r = rowFrom; r <= rowTo; r++) {
        half = Math.max(half, track.halfWidths[((r % track.count) + track.count) % track.count]);
    }
    const wallOffset = half + 1.6;
    const height = 4.6;

    // Own material: the openness patch tests two portal planes (a wedge), so it
    // must never be shared with concrete outside the gallery. No patch in
    // rescue (opts.tunnelLight null). The portal headers stay unpatched: their
    // inner face is ≤ 0.5 m inside, where the openness is still ≥ 0.997.
    const concrete = concreteMaterial(opts, { roughness: 0.85 });
    if (opts.tunnelLight) {
        applyTunnelOpenness(concrete, track, cfg);
    }

    for (const s of [-1, 1]) {
        const wall = new THREE.Mesh(
            wallGeometry(track, rowFrom, rowTo, s * wallOffset, height, DECOR.concrete, DECOR.concreteLow, -0.35, { uvTile: 2 }),
            concrete
        );
        wall.castShadow = opts.castShadow;
        wall.receiveShadow = true;
        group.add(wall);
    }

    const ceiling = new THREE.Mesh(
        stripGeometry(track, rowFrom, rowTo, -(wallOffset + 0.2), wallOffset + 0.2, height, {
            color: 0x9b968a,
            variation: 0.06,
        }),
        concrete
    );
    ceiling.castShadow = opts.castShadow;
    ceiling.receiveShadow = true;
    group.add(ceiling);

    // Светещата лента по тавана — емисивна ×2.5 → bloom на десктоп, видима
    // и в мъглата на телефон. With FEATURE_GAME_VISUALS_V2 a neutral LED (O4):
    // TUNNEL_LIGHT's colour at the luminance the old orange halogen strip had
    // (0.55), so bloom is unchanged; without it the halogen strip as before.
    const led = TUNNEL_LIGHT.color;
    const glow = new THREE.Mesh(
        stripGeometry(track, rowFrom + 1, rowTo - 1, -0.4, 0.4, height - 0.08, { color: 0xffffff }),
        opts.visualsV2
            ? new THREE.MeshStandardMaterial({ color: 0x121212, emissive: new THREE.Color().setRGB(led[0] * 0.55, led[1] * 0.55, led[2] * 0.55), emissiveIntensity: 2.5, roughness: 0.5, side: THREE.DoubleSide })
            : new THREE.MeshStandardMaterial({ color: 0x1a1208, emissive: 0xffb45e, emissiveIntensity: 2.5, roughness: 0.5, side: THREE.DoubleSide })
    );
    // Its colours are white already: tier P reads them, for the pit wall's program.
    glow.material.vertexColors = opts.phone;
    group.add(glow);

    // Портални рамки на двата края.
    const headerMaterial = new THREE.MeshStandardMaterial({ color: 0x7d786d, roughness: 0.8 });
    for (const row of [rowFrom, rowTo]) {
        const i = ((row % track.count) + track.count) % track.count;
        const header = new THREE.Mesh(new THREE.BoxGeometry(wallOffset * 2 + 1.6, 1.4, 1.0), headerMaterial);
        header.position.set(track.xs[i], track.ys[i] + height + 0.5, track.zs[i]);
        header.rotation.y = Math.atan2(track.tx[i], track.tz[i]);
        header.castShadow = opts.castShadow;
        group.add(header);
    }

    return { group, rowFrom, rowTo };
}

/**
 * Маршалски постове на входа на тежките завои: фигура в оранжев елек (всички
 * фигури в ЕДИН меш), прибран жълт флаг на прът (един меш на пост, за да се
 * върти pivot-ът) и LED панел, чийто материал Game пали (intensity 3) при
 * връщане на пистата.
 *
 * @param {import('./track.js').Track} track
 * @param {object} sampler
 * @param {boolean} phone Tier P (makeFlagMaterial)
 * @returns {{group: THREE.Group, posts: Array<{index: number, pivot: THREE.Group, panel: THREE.MeshStandardMaterial}>}}
 */
function buildMarshalPosts(track, sampler, phone) {
    const group = new THREE.Group();
    const posts = [];

    const figure = makeFigureGeometry(0xff7a1a);
    const figures = [];

    // Прът + плат в една геометрия с vertex цветове; вълната тежи 0 при
    // пръта (x≈0), така че прътът стои неподвижен.
    const pole = new THREE.CylinderGeometry(0.018, 0.018, 0.8, 5);
    pole.translate(0, 0.3, 0);
    paintGeometryFlat(pole, 0x2c2f34);
    const cloth = clothGeometry(0.6, 0.4);
    cloth.translate(0, 0.55, 0);
    paintGeometryFlat(cloth, 0xf5d020);
    const poleFlat = pole.toNonIndexed();
    pole.dispose();
    const clothFlat = cloth.toNonIndexed();
    cloth.dispose();
    const flagGeometry = mergeGeometries([poleFlat, clothFlat], false);
    poleFlat.dispose();
    clothFlat.dispose();
    const flagMaterial = makeFlagMaterial(null, { vertexColors: true, width: 0.6, phone });

    const panelGeometry = new THREE.PlaneGeometry(0.5, 0.35);

    for (const event of brakingEvents(track)) {
        const row = event.from - Math.round(18 / track.spacing);
        const i = ((row % track.count) + track.count) % track.count;
        const offset = -event.side * (track.halfWidths[i] + 2.4);
        const yaw = Math.atan2(-track.nx[i] * Math.sign(offset), -track.nz[i] * Math.sign(offset));

        const post = new THREE.Group();
        post.position.set(
            track.xs[i] + track.nx[i] * offset,
            groundY(track, sampler, i, offset),
            track.zs[i] + track.nz[i] * offset
        );
        post.rotation.y = yaw;

        figures.push(placedCopy(figure, post.position.x, post.position.y, post.position.z, yaw));

        // Флагът виси на пръта; pivot-ът при дланта се върти при „веене".
        const pivot = new THREE.Group();
        pivot.position.set(0.3, 1.35, 0);
        pivot.add(new THREE.Mesh(flagGeometry, flagMaterial));
        // В покой флагът е спуснат (прибран до тялото).
        pivot.rotation.z = 1.25;
        post.add(pivot);

        // LED панелът на поста — тъмен, докато Game не го запали.
        const panel = new THREE.MeshStandardMaterial({ color: 0x15171b, emissive: 0xf5d020, emissiveIntensity: 0, roughness: 0.5 });
        const panelMesh = new THREE.Mesh(panelGeometry, panel);
        panelMesh.position.set(-0.55, 1.7, 0);
        post.add(panelMesh);

        group.add(post);
        posts.push({ index: i, pivot, panel });
    }

    figure.dispose();
    if (figures.length > 0) {
        const merged = mergeGeometries(figures, false);
        for (const g of figures) {
            g.dispose();
        }
        if (merged) {
            group.add(new THREE.Mesh(merged, new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.8 })));
        }
    }

    return { group, posts };
}

/** The desert circuits whose lamps stand every 60 m instead of 120 (step 7 W6 N1). */
const CLOSE_LAMPS = ['bahrain', 'losail'];

/**
 * Where a mast may stand for the real light of its row: [side against the
 * light's, metres beyond the road's edge, rows further on]. It takes the first
 * place that is free of houses, stands and water and has no other part of the
 * lap nearer than its own (24 m are enough). A lens of the TV director stands
 * beside the road up to 16 m out (tvDirector.js PLACE): from 24 m no mast comes
 * within 8 m of one, whichever post it chooses (a lens on a roof may stand
 * farther out: decor-signage-selftest measures every lens of the lap it
 * ships); at the lights' own 11 m one stood 5 m before 38 of them. By the pits 24.5 m is just behind the garages' back wall. The
 * last place, before a row of houses, lies between the rows of two posts.
 */
const MAST_PLACES = [[1, 24.5, 0], [-1, 24.5, 0], [1, 27.5, 0], [-1, 27.5, 0], [1, 14, 3]];

/**
 * @typedef {object} NightLamp A lamp one sees, for nightLights.js and the Strip's signs
 * @property {number} x
 * @property {number} y The lamp's own height
 * @property {number} z
 * @property {number} index The row it lights
 * @property {{x: number, y: number, z: number}} [light] Where the real light hangs, one pole's length lower: its pools on the road were tuned from there
 * @property {boolean} [glowOnly] No real light: only its glow and its cone
 */

/**
 * Whether a plan point lies in an outline (even-odd).
 *
 * @param {number[][]} ring
 * @param {number} x
 * @param {number} z
 * @returns {boolean}
 */
function insideOutline(ring, x, z) {
    return ring.reduce((inside, [ax, az], i) => {
        const [bx, bz] = ring[(i || ring.length) - 1];

        return inside !== (az > z !== bz > z && x < ((bx - ax) * (z - az)) / (bz - az) + ax);
    }, false);
}

/**
 * Прожекторните кули на нощните писти: пилони с греещи глави.
 * Самата светлина е сборният directional в Game — кулите са визията ѝ;
 * на десктоп bloom-ът (threshold 1.0) подпалва главите. Позициите на главите
 * се връщат за ореолите/конусите (nightLights).
 *
 * @param {import('./track.js').Track} track
 * @param {{from: number, to: number, sign: number}} pit Диапазонът на пит комплекса
 * @param {boolean} hasGrandstands Стартови трибуни (mesh.js) на -pit.sign страната
 * @param {Array<{ring: number[][]}>} stands computeGrandstandBounds'
 * @param {object} opts
 * @returns {{group: THREE.Group, towers: NightLamp[]}}
 */
function buildFloodlightTowers(track, pit, hasGrandstands, stands, opts) {
    const group = new THREE.Group();
    const close = CLOSE_LAMPS.includes(track.slug);
    const every = Math.max(1, Math.round((close ? 60 : 120) / track.spacing));
    const count = Math.ceil(track.count / every);
    const towers = [];

    // Пилонът продължава 0.4 m под основата — теренът не е равен.
    const pole = new THREE.CylinderGeometry(0.22, 0.3, 14.4, 6);
    pole.translate(0, 6.8, 0);
    const poles = new THREE.InstancedMesh(
        pole,
        new THREE.MeshStandardMaterial({ color: new THREE.Color(0x3a3e46).multiplyScalar(opts.flood.post), metalness: 0.4, roughness: 0.6 }),
        count
    );

    const head = new THREE.BoxGeometry(1.9, 0.55, 0.3);
    head.translate(0, 14.1, 0);
    const heads = new THREE.InstancedMesh(
        head,
        new THREE.MeshStandardMaterial({
            color: 0x1a1c20,
            emissive: 0xf2f6ff,
            emissiveIntensity: 3.2,
            roughness: 0.4,
        }),
        count
    );

    const matrix = new THREE.Matrix4();
    const position = new THREE.Vector3();
    const quaternion = new THREE.Quaternion();
    const scale = new THREE.Vector3(1, 1, 1);

    // Пит зоната в увити редове (редове спрямо ред 0, може да е отрицателно) —
    // кула на half+11 би стояла точно между питлейна и фасадата на гаражите.
    const inPit = (i) => {
        const wrapped = i > track.count / 2 ? i - track.count : i;
        return wrapped > pit.from && wrapped < pit.to;
    };

    // Стартовите трибуни заемат -pit.sign страната ~20 m преди до ~150 m
    // след линията (mesh.js buildStartGrandstands) — пилон там пронизва
    // седалките и публиката.
    const inGrandstand = (i) => {
        const wrapped = i > track.count / 2 ? i - track.count : i;
        const meters = wrapped * track.spacing;
        return meters > -20 && meters < 150;
    };

    const blocked = (i, side) =>
        (inPit(i) && side === pit.sign) ||
        (hasGrandstands && side === -pit.sign && inGrandstand(i));

    // A shore lies in the track file's own axes, z mirrored.
    const built = [
        ...stands.map(({ ring }) => ring),
        ...(track.landmarks?.buildings ?? []),
        ...opts.scenery.filter(([kind]) => kind === 'water').map((row) => (row[9] ?? []).map(([x, z]) => [x, -z])),
    ];
    /** The ground `reach` metres beyond the road's edge. */
    const footAt = (i, side, reach) => {
        const offset = side * (track.halfWidths[i] + reach);
        return new THREE.Vector3(track.xs[i] + track.nx[i] * offset, groundY(track, opts.sampler, i, offset), track.zs[i] + track.nz[i] * offset);
    };
    /** The foot of a mast on one of MAST_PLACES for a light of row i, or null where it cannot stand. */
    const mastAt = (i, side, [turn, reach, on]) => {
        const foot = footAt((i + on) % track.count, turn * side, reach);
        const taken = built.some((ring) => insideOutline(ring, foot.x, foot.z))
            || track.xs.some((x, r) => Math.hypot(x - foot.x, track.zs[r] - foot.z) - track.halfWidths[r] < Math.min(24, reach - 0.5));
        return taken ? null : foot;
    };

    let placed = 0;
    for (let slot = 0; slot < count; slot++) {
        const i = slot * every;
        // A lamp between two of the old rhythm, on the side across from the one before it.
        const glowOnly = close && slot % 2 === 1;
        // Редуваме страните по слота (не по placed — пропуснат ред да не
        // разбърква редуването); заета страна → отсрещната, двете заети
        // (стартовата права: пит + трибуна) → без кула на този ред.
        let side = (close ? (slot + 1) >> 1 : slot) % 2 === 0 ? 1 : -1;
        if (blocked(i, side)) {
            side = -side;
            if (blocked(i, side)) {
                continue;
            }
        }
        const light = footAt(i, side, 11);
        // The last place is for the lights' own masts: a new one there would stand 48 m from the next.
        const foot = MAST_PLACES.slice(0, glowOnly ? -1 : undefined).reduce((found, place) => found ?? mastAt(i, side, place), null);
        if (glowOnly && !foot) {
            continue;
        }
        position.copy(foot ?? light);
        // Главата гледа към трасето.
        quaternion.setFromAxisAngle(UP, Math.atan2(track.xs[i] - position.x, track.zs[i] - position.z));
        matrix.compose(position, quaternion, scale);
        poles.setMatrixAt(placed, matrix);
        heads.setMatrixAt(placed, matrix);
        light.y += 14.1;
        towers.push({ x: position.x, y: position.y + 14.1, z: position.z, index: i, ...(glowOnly ? { glowOnly } : { light }) });
        placed++;
    }

    finishInstanced(poles, placed, false);
    finishInstanced(heads, placed, false);
    group.add(poles);
    group.add(heads);

    return { group, towers };
}

/**
 * ТВ хеликоптерът: low-poly силует, кръжащ бавно над трасето с размазан
 * ротор, мигаща навигационна светлина и нощем прожектор към колата
 * (getCarPosition от Game). Орбитата е над най-високата точка на терена.
 *
 * @param {import('./track.js').Track} track
 * @param {object} sampler
 * @param {object} opts
 * @returns {{group: THREE.Group, animate: (dt: number) => void}}
 */
function buildHelicopter(track, sampler, opts) {
    // Центроид на трасето — орбитата е около него.
    let cx = 0;
    let cz = 0;
    let top = -Infinity;
    let minX = Infinity;
    let maxX = -Infinity;
    let minZ = Infinity;
    let maxZ = -Infinity;
    for (let i = 0; i < track.count; i++) {
        cx += track.xs[i];
        cz += track.zs[i];
        top = Math.max(top, track.ys[i]);
        minX = Math.min(minX, track.xs[i]);
        maxX = Math.max(maxX, track.xs[i]);
        minZ = Math.min(minZ, track.zs[i]);
        maxZ = Math.max(maxZ, track.zs[i]);
    }
    cx /= track.count;
    cz /= track.count;

    // Най-високият терен в кутията на трасето + 300 m (хълмовете на Спа).
    for (let iz = 0; iz <= 12; iz++) {
        for (let ix = 0; ix <= 12; ix++) {
            const x = minX - 300 + ((maxX - minX + 600) * ix) / 12;
            const z = minZ - 300 + ((maxZ - minZ + 600) * iz) / 12;
            top = Math.max(top, sampleHeight(sampler, x, z));
        }
    }

    const group = new THREE.Group();
    const body = new THREE.Group();

    const dark = new THREE.MeshStandardMaterial({ color: 0x23262e, metalness: 0.3, roughness: 0.55 });
    const accent = new THREE.MeshStandardMaterial({ color: 0xd7d9de, metalness: 0.2, roughness: 0.5 });

    const hull = new THREE.Mesh(new THREE.SphereGeometry(1.6, 8, 6), dark);
    hull.scale.set(1, 0.72, 1.5);
    body.add(hull);

    const tail = new THREE.Mesh(new THREE.CylinderGeometry(0.16, 0.34, 5.2, 6), accent);
    tail.rotation.x = Math.PI / 2;
    tail.position.set(0, 0.25, -3.8);
    body.add(tail);

    // Роторът: перка + полупрозрачен диск (размазването на 40 rad/s).
    const rotor = new THREE.Mesh(new THREE.BoxGeometry(9, 0.06, 0.35), dark);
    rotor.position.y = 1.35;
    body.add(rotor);
    const disc = new THREE.Mesh(
        new THREE.CircleGeometry(4.5, 24),
        new THREE.MeshBasicMaterial({ color: 0x23262e, transparent: true, opacity: 0.3, depthWrite: false, side: THREE.DoubleSide, forceSinglePass: true })
    );
    disc.rotation.x = -Math.PI / 2;
    disc.position.y = 1.34;
    body.add(disc);

    // Мигаща червена навигационна светлина на опашката.
    const navMaterial = new THREE.MeshStandardMaterial({ color: 0x220000, emissive: 0xff2020, emissiveIntensity: 0, roughness: 0.4 });
    const nav = new THREE.Mesh(new THREE.SphereGeometry(0.16, 6, 5), navMaterial);
    nav.position.set(0, 0.9, -6.2);
    body.add(nav);

    group.add(body);

    // Нощем: прожектор — конус от корема към колата (адитивен, без дълбочина).
    let cone = null;
    if (opts.night && opts.getCarPosition) {
        const coneGeometry = new THREE.ConeGeometry(14, 1, 16, 1, true);
        coneGeometry.translate(0, -0.5, 0);
        coneGeometry.rotateX(-Math.PI / 2); // върхът към −z → lookAt насочва оста
        cone = new THREE.Mesh(
            coneGeometry,
            new THREE.MeshBasicMaterial({ color: 0xffe9c8, transparent: true, opacity: 0.06, depthWrite: false, blending: THREE.AdditiveBlending, side: THREE.DoubleSide, forceSinglePass: true, fog: false })
        );
        cone.frustumCulled = false;
        group.add(cone);
    }

    // Орбита: радиус до най-далечната точка + отстъп, височина ~90 m над
    // най-високото.
    let radius = 0;
    for (let i = 0; i < track.count; i += 8) {
        radius = Math.max(radius, Math.hypot(track.xs[i] - cx, track.zs[i] - cz));
    }
    radius = radius * 0.55;
    const height = top + 90;

    let angle = 0;
    let blink = 0;
    const target = new THREE.Vector3();
    const animate = (dt) => {
        angle += dt * 0.03; // ~3.5 минути на обиколка на орбитата
        const x = cx + Math.cos(angle) * radius;
        const z = cz + Math.sin(angle) * radius;
        group.position.set(x, height, z);
        // Носът по посоката на движение + лек крен навътре. Орбитата
        // (cos a, sin a) има курс -a в three.js yaw — без допълнителни 90°,
        // иначе носът сочи радиално към центъра и машината лети странично.
        group.rotation.y = -angle;
        group.rotation.z = 0.12;
        rotor.rotation.y += dt * 40;

        blink += dt;
        if (blink > 1) {
            blink -= 1;
        }
        navMaterial.emissiveIntensity = blink < 0.12 ? 4 : 0;

        if (cone) {
            const car = opts.getCarPosition();
            if (car) {
                target.copy(car);
                // Конусът е дете на групата: lookAt на Object3D работи в
                // световни координати, а мащабът по z е разстоянието.
                cone.lookAt(target);
                cone.scale.z = Math.max(1, group.position.distanceTo(target));
            }
        }
    };
    animate(0);

    return { group, animate };
}

// ── Мостове ──────────────────────────────────────────────────────────────

/**
 * Пешеходен мост над най-дългата права — пасарелките с реклами са част от
 * силуета на всяка постоянна писта. Прескача правите, чиято среда попада в
 * пит зоната (на Монца и Зандвоорт най-дългата права Е стартовата — кулата
 * на моста иначе стъпва в питлейна).
 *
 * The deck's two long faces carry a band of brand boards (`banners`, built
 * into the hoardings batch): one for the cars arriving, one for the mirrors
 * and the TV cameras behind.
 *
 * @param {import('./track.js').Track} track
 * @param {{from: number, to: number}} pit Диапазонът на пит комплекса в редове
 * @param {object} opts
 * @returns {{mesh: THREE.Mesh, banners: import('./hoardings.js').Banner[]}|null}
 */
function buildFootbridge(track, pit, opts) {
    const { count } = track;

    let i = null;
    for (const run of straightRuns(track, 0.004, 90)) {
        const row = (run.from + Math.round(run.len * 0.55)) % count;
        const wrapped = row > count / 2 ? row - count : row;
        if (wrapped <= pit.from - 8 || wrapped >= pit.to + 8) {
            i = row;
            break;
        }
    }

    if (i === null) {
        return null;
    }

    const half = track.halfWidths[i];
    const span = 2 * (half + 6);
    const deckY = 6.2;
    const parts = [];

    for (const s of [-1, 1]) {
        // Кулите стъпват на земята (groundY) и продължават 1.2 m под нея.
        const offset = s * (half + 5);
        const base = groundY(track, opts.sampler, i, offset) - track.ys[i];
        const tower = new THREE.BoxGeometry(1.4, deckY + 1.2 - base, 1.4);
        tower.translate(offset, (deckY + base) / 2 - 0.6, 0);
        paintGeometryFlat(tower, 0x7d838c);
        parts.push(tower);
    }

    const deck = new THREE.BoxGeometry(span, 0.9, 2.6);
    deck.translate(0, deckY, 0);
    paintGeometryFlat(deck, 0x656b74);
    parts.push(deck);

    for (const s of [-1, 1]) {
        const rail = new THREE.BoxGeometry(span, 1.0, 0.14);
        rail.translate(0, deckY + 0.9, s * 1.2);
        paintGeometryFlat(rail, 0x8b9199);
        parts.push(rail);
    }

    const geometry = mergeGeometries(parts, false);
    for (const part of parts) {
        part.dispose();
    }

    if (!geometry) {
        return null;
    }

    const mesh = new THREE.Mesh(
        geometry,
        new THREE.MeshStandardMaterial({ vertexColors: true, metalness: 0, roughness: 0.7 })
    );
    mesh.position.set(track.xs[i], track.ys[i], track.zs[i]);
    mesh.rotation.y = Math.atan2(track.tx[i], track.tz[i]);
    mesh.castShadow = opts.castShadow;
    mesh.receiveShadow = true;
    markOverhead([mesh], {
        x: track.xs[i],
        z: track.zs[i],
        dirX: track.tx[i],
        dirZ: track.tz[i],
        halfAlong: 1.3,
        halfAcross: span / 2,
        bottom: track.ys[i] + deckY - 0.45,
        top: track.ys[i] + deckY + 1.4,
    });
    opts.sightRecords.footbridge = i;

    // Deck faces at ±1.3 m along t; the boards stand 4 cm proud of them. Seen
    // from face side f (−1: the arriving cars), the viewer's right is −f·n.
    const end = (f, s) => [
        track.xs[i] + track.tx[i] * f * 1.34 + track.nx[i] * s,
        track.ys[i] + deckY - 0.45,
        track.zs[i] + track.tz[i] * f * 1.34 + track.nz[i] * s,
    ];
    const banners = [-1, 1].map((f) => [end(f, (f * span) / 2), end(f, (-f * span) / 2)]);

    return { mesh, banners };
}

/**
 * The crossover's deck and parapets (m, under / over the upper road's
 * centreline height) and colours (RB-FLASH structures guard, step 7 W3a STR).
 *
 * WHY so thin: Suzuka's grade separation is 3.97 m (track data, frozen),
 * and the chase camera rides 3.35-3.5 m over the lower road
 * (camera.js CHASE_TUNING, owner-approved). The old 1.3 m girder hung
 * 1.4 m under the upper road, so the camera flew through it: its faces
 * popped in and out at the near plane and the top of the frame read 10-11
 * transitions a second (szb, W3a BASE). A 10 cm slab right under the
 * surface keeps its underside 3.85 m over the lower road, above the camera;
 * the fascias start at the slab and stand as parapets over the upper road.
 * One flat tone for slab and fascias: the lower road sees one edge in and
 * one out, not light-dark-light bands.
 *
 * WHY so wide and long: the upper road's armco stood on its sim walls,
 * 6 m past the old girder, at the camera's height over the lower road (its
 * rails 0.2-1.2 m above the camera there), so the camera still swept under
 * two barriers on every pass (4 transitions with no bridge at all, lab
 * str-dbridge). The deck now spans the upper road wall to wall and the
 * whole width of the lower road's corridor along it; its parapets stand on
 * the upper road's walls, so they are the barrier there (trackside.js leaves
 * those rows to them) and the barrier the player sees is still the one the
 * car hits. maxHalf caps the length on a near-parallel crossing.
 */
const CROSSOVER_DECK = Object.freeze({ deck: 0.1, deckColor: 0x666b72, parapet: 0.95, fasciaColor: 0x737981, maxHalf: 40 });

/**
 * Грейд-сепарации, детектирани от самопресичането на трасето в план — на
 * практика мостът на осмицата на Сузука. Строи плоча под горното платно и
 * два пилона край долното; връща и редовете (аудио slapback под моста).
 *
 * @param {import('./track.js').Track} track
 * @param {object} opts
 * @returns {{meshes: THREE.Object3D[], crossings: Array<{index: number, lower: number, x: number, z: number, deck: CrossoverDeck|null}>}}
 */
function buildCrossoverBridges(track, opts) {
    const { xs, ys, zs, count, halfWidths } = track;
    const meshes = [];
    const found = [];

    // Пресичане на отсечки в план, с изискване за реална денивелация. Двете
    // обиколки на j гарантират и двойките през стартовата линия.
    for (let i = 0; i < count; i++) {
        const ax = xs[i];
        const az = zs[i];
        const bx = xs[(i + 1) % count];
        const bz = zs[(i + 1) % count];

        for (let j = i + 40; j < count; j++) {
            // Съседни сегменти (по индекс, с wrap) не са пресичане.
            if (count - (j - i) < 40) {
                continue;
            }

            const cx = xs[j];
            const cz = zs[j];

            // Бърз reject по разстояние — истинско пресичане иска близост.
            if ((ax - cx) * (ax - cx) + (az - cz) * (az - cz) > 400) {
                continue;
            }

            const dx = xs[(j + 1) % count];
            const dz = zs[(j + 1) % count];

            const d1 = cross2(bx - ax, bz - az, cx - ax, cz - az);
            const d2 = cross2(bx - ax, bz - az, dx - ax, dz - az);
            const d3 = cross2(dx - cx, dz - cz, ax - cx, az - cz);
            const d4 = cross2(dx - cx, dz - cz, bx - cx, bz - cz);

            if (d1 * d2 < 0 && d3 * d4 < 0 && Math.abs(ys[i] - ys[j]) > 3) {
                // Дедупликация: съседните двойки сегменти намират същия възел.
                const near = found.some((f) => (f.x - ax) * (f.x - ax) + (f.z - az) * (f.z - az) < 900);
                if (!near) {
                    found.push({ x: ax, z: az, lower: ys[i] < ys[j] ? i : j, upper: ys[i] < ys[j] ? j : i });
                }
            }
        }
    }

    const material = new THREE.MeshStandardMaterial({ vertexColors: true, metalness: 0, roughness: 0.75 });
    const { deck, deckColor, parapet, fasciaColor } = CROSSOVER_DECK;

    for (const crossing of found) {
        const up = crossing.upper;
        const low = crossing.lower;
        const upHalf = halfWidths[up];
        const gap = ys[up] - ys[low];
        const parts = [];
        // Wall to wall across the upper road; along it, the whole width of the
        // lower road's corridor (two strips at angle θ overlap over
        // wUp·|cot θ| + wLow / sin θ along the first), and a row of margin.
        const wallUp = Math.max(track.wallLeft[up], track.wallRight[up]);
        const wallLow = Math.max(track.wallLeft[low], track.wallRight[low]);
        const sin = Math.max(0.2, Math.abs(cross2(track.tx[up], track.tz[up], track.tx[low], track.tz[low])));
        const cos = Math.abs(track.tx[up] * track.tx[low] + track.tz[up] * track.tz[low]);
        const halfAlong = Math.min(CROSSOVER_DECK.maxHalf, (wallUp * cos) / sin + wallLow / sin + track.spacing);
        const halfAcross = wallUp + 0.3;

        // The deck under the upper road, along it: a thin slab right under
        // the surface (CROSSOVER_DECK: the chase camera passes under it).
        const girder = new THREE.BoxGeometry(halfAcross * 2, deck, halfAlong * 2);
        girder.translate(0, -0.02 - deck / 2, 0);
        paintGeometryFlat(girder, deckColor);
        parts.push(girder);

        // Странични фасции — четат се като мост от долния път; their
        // bottom is the deck's, their top a parapet over the upper road,
        // their inner face on its sim wall.
        for (const s of [-1, 1]) {
            const fascia = new THREE.BoxGeometry(0.3, parapet + 0.02 + deck, halfAlong * 2);
            fascia.translate(s * (wallUp + 0.15), (parapet - 0.02 - deck) / 2, 0);
            paintGeometryFlat(fascia, fasciaColor);
            parts.push(fascia);
        }
        crossing.deck = { x: xs[up], z: zs[up], dirX: track.tx[up], dirZ: track.tz[up], halfAlong, halfAcross, road: ys[up] };

        const geometry = mergeGeometries(parts, false);
        for (const part of parts) {
            part.dispose();
        }

        if (!geometry) {
            continue;
        }

        const bridge = new THREE.Mesh(geometry, material);
        bridge.position.set(xs[up], ys[up], zs[up]);
        bridge.rotation.y = Math.atan2(track.tx[up], track.tz[up]);
        bridge.castShadow = opts.castShadow;
        bridge.receiveShadow = true;
        // The deck (not the pillars beside the lower road) is what the lower
        // road drives under. The footprint stays the old girder's 26 m along
        // the UPPER road: cockpitShadeProbe reads it in plan, so a larger one
        // would also shade a car driving on top for longer.
        markOverhead([bridge], {
            x: xs[up],
            z: zs[up],
            dirX: track.tx[up],
            dirZ: track.tz[up],
            halfAlong: 13,
            halfAcross: upHalf + 2.05,
            bottom: ys[up] - 0.02 - deck,
            top: ys[up] + parapet,
        });
        meshes.push(bridge);

        // Пилони край долното платно, behind its walls (the barrier there).
        const pillarGeo = [];
        for (const s of [-1, 1]) {
            const pillar = new THREE.BoxGeometry(1.3, gap - 0.02 - deck, 1.3);
            pillar.translate(s * (wallLow + 0.8), (gap - 0.02 - deck) / 2, 0);
            paintGeometryFlat(pillar, 0x6e747c);
            pillarGeo.push(pillar);
        }
        const pillars = mergeGeometries(pillarGeo, false);
        for (const part of pillarGeo) {
            part.dispose();
        }
        if (pillars) {
            const mesh = new THREE.Mesh(pillars, material);
            mesh.position.set(xs[low], ys[low], zs[low]);
            mesh.rotation.y = Math.atan2(track.tx[low], track.tz[low]);
            mesh.receiveShadow = true;
            meshes.push(mesh);
        }
    }

    return {
        meshes,
        // deck: its plan rectangle and the upper road's level, for trackside.js (no armco under the parapets).
        crossings: found.map((f) => ({ index: f.upper, lower: f.lower, x: f.x, z: f.z, deck: f.deck ?? null })),
    };
}

/** z-компонент на 2D векторно произведение. */
function cross2(ax, az, bx, bz) {
    return ax * bz - az * bx;
}

/**
 * Ред развети знамена срещу питовете, около старт/финала: пилоните в един
 * меш, всяко платно със свой материал (вълна по върховете + лек люлеж на
 * пилона). Български трикольори между пъстрите.
 *
 * @param {import('./track.js').Track} track
 * @param {{sign: number}} pit
 * @param {object} sampler
 * @param {boolean} phone Tier P (makeFlagMaterial)
 * @returns {{group: THREE.Group, animate: (dt: number) => void}}
 */
function buildStartFlags(track, pit, sampler, phone) {
    const group = new THREE.Group();
    const side = -pit.sign;
    const offset = side * (track.halfWidths[0] + 3.4);

    const poleProto = new THREE.CylinderGeometry(0.05, 0.05, 5.6, 6);
    poleProto.translate(0, 2.6, 0);
    const poles = [];

    const bg = makeTricolourTexture();
    const palette = [0xd42a26, 0xe6e6e6, 0x2470b8, 0xe0a83a];
    const flags = [];

    for (let f = 0; f < 7; f++) {
        const m = -36 + f * 14;
        const p = pointAt(track, m);
        const x = p.x + p.nx * offset;
        const z = p.z + p.nz * offset;
        const y = groundYAt(track, sampler, m, offset);
        const yaw = Math.atan2(p.tx, p.tz);

        poles.push(placedCopy(poleProto, x, y, z, yaw));

        const material = makeFlagMaterial(f % 3 === 0 ? bg : palette[f % palette.length], { phase: f * 1.7, phone });
        const cloth = clothGeometry(1.3, 0.8);
        if (phone) {
            paintGeometryFlat(cloth, 0xffffff);
        }
        const flag = new THREE.Mesh(cloth, material);
        flag.position.set(x, y + 4.6, z);
        flag.rotation.y = yaw;
        group.add(flag);
        flags.push({ mesh: flag, yaw });
    }
    poleProto.dispose();

    const poleGeometry = mergeGeometries(poles, false);
    for (const g of poles) {
        g.dispose();
    }
    if (poleGeometry) {
        group.add(new THREE.Mesh(poleGeometry, new THREE.MeshStandardMaterial({ color: 0x9aa0a8, metalness: 0.6, roughness: 0.4 })));
    }

    let t = 0;
    const animate = (dt) => {
        t += dt;
        for (let k = 0; k < flags.length; k++) {
            flags[k].mesh.rotation.y = flags[k].yaw + Math.sin(t * 1.3 + k * 1.7) * 0.25;
        }
    };

    return { group, animate };
}

/**
 * Български трикольор — canvas, 2:1.
 *
 * @returns {THREE.CanvasTexture}
 */
function makeTricolourTexture() {
    const canvas = document.createElement('canvas');
    canvas.width = 96;
    canvas.height = 64;
    const ctx = canvas.getContext('2d');

    ctx.fillStyle = '#f4f4f4';
    ctx.fillRect(0, 0, 96, 22);
    ctx.fillStyle = '#00966e';
    ctx.fillRect(0, 22, 96, 21);
    ctx.fillStyle = '#d62612';
    ctx.fillRect(0, 43, 96, 21);

    const texture = new THREE.CanvasTexture(canvas);
    texture.colorSpace = THREE.SRGBColorSpace;

    return texture;
}

/**
 * Границите на трибуните — стартовите (същите константи като mesh.js
 * buildStartGrandstands) и OSM контурите — за ТВ постовете и светкавиците
 * на публиката. Радиус вместо hx/hz: секциите са завъртени по трасето.
 *
 * @param {import('./track.js').Track} track
 * @param {import('./circuits.js').CircuitStyle} circuit
 * @param {{sign: number}} pit
 * @param {object} sampler
 * @returns {Array<{cx: number, cz: number, radius: number, top: number, index: number, ring?: number[][]}>}
 */
function computeGrandstandBounds(track, circuit, pit, sampler) {
    const bounds = [];
    const { xs, ys, zs, nx, nz, count, spacing } = track;

    if (circuit.startGrandstands) {
        const GAP = 7;
        const DEPTH = 18;
        const HEIGHT = 12;
        const SECTION = 26;
        const SPAN = 165;
        const sections = Math.max(3, Math.round(SPAN / SECTION));
        const step = Math.max(1, Math.round(SECTION / spacing));
        const startBack = Math.round(20 / spacing);
        const sign = -pit.sign;
        const off = sign * (track.halfWidths[0] + GAP + DEPTH / 2);
        for (let s = 0; s < sections; s++) {
            const i = (((s * step - startBack) % count) + count) % count;
            const cx = xs[i] + nx[i] * off;
            const cz = zs[i] + nz[i] * off;
            bounds.push({
                cx,
                cz,
                radius: Math.hypot(DEPTH, SECTION) / 2,
                top: ys[i] + HEIGHT + 0.4,
                index: i,
                // The section's footprint (SECTION along the track, DEPTH across) for the TV director.
                ring: [[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([a, b]) => [
                    cx - nz[i] * a * (SECTION / 2) + nx[i] * b * (DEPTH / 2),
                    cz + nx[i] * a * (SECTION / 2) + nz[i] * b * (DEPTH / 2),
                ]),
            });
        }
    }

    for (const [r, ring] of (track.landmarks?.grandstands ?? []).entries()) {
        if (ring.length < 3) {
            continue;
        }
        let cx = 0;
        let cz = 0;
        for (const [x, z] of ring) {
            cx += x;
            cz += z;
        }
        cx /= ring.length;
        cz /= ring.length;
        let radius = 0;
        for (const [x, z] of ring) {
            radius = Math.max(radius, Math.hypot(x - cx, z - cz));
        }
        // The ring: the TV director tests a post against it, not the circle (an OSM ring's centroid
        // and farthest vertex made a 231 m circle over the Red Bull Ring's straight).
        bounds.push({ cx, cz, radius, top: sampleHeight(sampler, cx, cz) + standHeight(ring, r), index: nearestRow(track, cx, cz), ring });
    }

    return bounds;
}

/**
 * Най-близкият ред на трасето до точка (стъпка 4 — достатъчно за индекс).
 */
function nearestRow(track, x, z) {
    let best = 0;
    let bestDist = Infinity;
    for (let i = 0; i < track.count; i += 4) {
        const d = (track.xs[i] - x) ** 2 + (track.zs[i] - z) ** 2;
        if (d < bestDist) {
            bestDist = d;
            best = i;
        }
    }

    return best;
}

// ── Текстури (canvas, детерминирани) ─────────────────────────────────────

/**
 * Фасада на пит гаражите: ЕДНА неповтаряща се текстура за целия span —
 * номерирани боксове по 6 m, цветна лента на „отбора", стъклен горен етаж.
 * Вратите са прозрачни (alphaTest в материала) — зад тях стоят 3D черупките.
 * Емисивната карта: номерата (60 % топли) и прозорците (40 % студени).
 *
 * `mirror`: the facade's u runs to the viewer's left (pits on the right). The
 * UVs stay, because the door holes must stay over the instanced shells; each
 * number plate moves to the mirrored spot in its bay and its glyphs are drawn
 * flipped, so on the facade they read the right way round.
 *
 * @param {number} spanMeters
 * @param {number} bays
 * @param {object} opts
 * @param {boolean} [mirror]
 * @returns {{map: THREE.CanvasTexture, emissiveMap: THREE.CanvasTexture}}
 */
function makeGarageTexture(spanMeters, bays, opts, mirror = false) {
    const w = Math.max(1024, Math.min(4096, Math.round(spanMeters * 24)));
    const h = 512;
    const ppm = w / spanMeters; // пиксели на метър по дължина
    const ppmY = h / 8; //        по височина (фасадата е 8 m)
    const yOf = (metres) => h - metres * ppmY; // v=0 е долу (flipY)

    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext('2d');
    const glow = document.createElement('canvas');
    glow.width = w;
    glow.height = h;
    const gctx = glow.getContext('2d');

    // Тяло: бетон с леки хоризонтални фуги.
    ctx.fillStyle = '#b0b3ba';
    ctx.fillRect(0, 0, w, h);
    ctx.fillStyle = 'rgba(0,0,0,0.08)';
    for (const m of [4.4, 5.2, 7.8]) {
        ctx.fillRect(0, yOf(m) - 2, w, 3);
    }
    // Парапет на покрива.
    ctx.fillStyle = '#8f9299';
    ctx.fillRect(0, 0, w, yOf(7.8));

    gctx.fillStyle = '#000000';
    gctx.fillRect(0, 0, w, h);

    // Стъклен етаж 5.2–7.8 m с вертикални профили на 1.5 m.
    const gradient = ctx.createLinearGradient(0, yOf(7.8), 0, yOf(5.2));
    gradient.addColorStop(0, '#a9bccc');
    gradient.addColorStop(1, '#6f8599');
    ctx.fillStyle = gradient;
    ctx.fillRect(0, yOf(7.8), w, yOf(5.2) - yOf(7.8));
    ctx.fillStyle = '#4a515c';
    const cells = Math.floor(spanMeters / 1.5);
    for (let c = 0; c <= cells; c++) {
        ctx.fillRect(c * 1.5 * ppm - 1, yOf(7.8), 3, yOf(5.2) - yOf(7.8));
        if (c < cells && hashNoise(c * 4.1 + 2) < 0.4) {
            gctx.fillStyle = '#a8c4ff';
            gctx.globalAlpha = 0.5 + hashNoise(c * 6.3) * 0.5;
            gctx.fillRect(c * 1.5 * ppm + 3, yOf(7.7), 1.5 * ppm - 6, yOf(5.3) - yOf(7.7));
            gctx.globalAlpha = 1;
        }
    }

    const teams = ['#c0392b', '#2980b9', '#16a085', '#e67e22', '#8e44ad', '#2c3e50', '#f1c40f', '#27ae60', '#d35400', '#7f8c8d', '#e84393', '#0984e3'];
    for (let b = 0; b < bays; b++) {
        const x0 = b * 6 * ppm;
        // Стълбовете (0.3 m от всяка страна на бокса) остават бетон; вратата
        // 0.3..5.7 × 0..4.4 m е дупка.
        ctx.clearRect(x0 + 0.3 * ppm, yOf(4.4), 5.4 * ppm, h - yOf(4.4));
        // Горен ръб на вратата (сянка на лintel-а).
        ctx.fillStyle = 'rgba(0,0,0,0.25)';
        ctx.fillRect(x0 + 0.3 * ppm, yOf(4.4) - 4, 5.4 * ppm, 4);
        // Лента на отбора 4.5–5.1 m.
        ctx.fillStyle = teams[Math.floor(hashNoise(b * 13.7 + 5) * teams.length)];
        ctx.fillRect(x0 + 0.3 * ppm, yOf(5.1), 5.4 * ppm, yOf(4.5) - yOf(5.1));
        // Номер на бокса: тъмна плочка с бяла цифра над вратата вляво (както
        // я вижда зрителят: 0.45 m от левия стълб).
        const plateW = 0.9 * ppm;
        const plateH = yOf(4.45) - yOf(5.15);
        const plateX = x0 + (mirror ? 4.65 : 0.45) * ppm;
        ctx.fillStyle = '#1b1d22';
        ctx.fillRect(plateX, yOf(5.15), plateW, plateH);
        ctx.fillStyle = '#ffffff';
        ctx.font = `bold ${Math.floor(plateH * 0.7)}px sans-serif`;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.save();
        ctx.translate(plateX + plateW / 2, yOf(5.15) + plateH / 2 + 1);
        ctx.scale(mirror ? -1 : 1, 1);
        ctx.fillText(String(b + 1), 0, 0);
        ctx.restore();
        if (hashNoise(b * 2.9 + 1) < 0.6) {
            gctx.fillStyle = '#ffe9c8';
            gctx.fillRect(plateX, yOf(5.15), plateW, plateH);
        }
    }

    const map = new THREE.CanvasTexture(canvas);
    map.colorSpace = THREE.SRGBColorSpace;
    map.wrapS = THREE.ClampToEdgeWrapping;
    map.wrapT = THREE.ClampToEdgeWrapping;
    map.anisotropy = opts.maxAniso;

    const emissiveMap = new THREE.CanvasTexture(glow);
    emissiveMap.colorSpace = THREE.SRGBColorSpace;
    emissiveMap.wrapS = THREE.ClampToEdgeWrapping;
    emissiveMap.wrapT = THREE.ClampToEdgeWrapping;

    return { map, emissiveMap };
}

/**
 * Текстура на чакъл: пясъчна основа с хиляди зрънца и по-едри камъчета;
 * пустинният вариант е по-светъл и жълт.
 *
 * @param {boolean} sandy
 * @returns {THREE.CanvasTexture}
 */
function makeGravelTexture(sandy) {
    const size = 256;
    const canvas = document.createElement('canvas');
    canvas.width = size;
    canvas.height = size;
    const ctx = canvas.getContext('2d');

    ctx.fillStyle = sandy ? '#e6d6b2' : '#b9a878';
    ctx.fillRect(0, 0, size, size);

    for (let i = 0; i < 3200; i++) {
        const shade = hashNoise(i * 1.91);
        ctx.fillStyle = shade > 0.5
            ? `rgba(255, 246, 224, ${0.25 + shade * 0.3})`
            : `rgba(74, 64, 46, ${0.2 + shade * 0.4})`;
        ctx.fillRect(hashNoise(i * 2.71) * size, hashNoise(i * 3.37) * size, 2, 2);
    }

    for (let i = 0; i < 240; i++) {
        ctx.fillStyle = hashNoise(i * 5.3) > 0.5 ? (sandy ? '#c9b78e' : '#a08e64') : (sandy ? '#f3e7c8' : '#cdbd92');
        ctx.beginPath();
        ctx.arc(hashNoise(i * 7.7) * size, hashNoise(i * 9.1) * size, 1.5 + hashNoise(i * 11.3) * 1.6, 0, Math.PI * 2);
        ctx.fill();
    }

    const texture = new THREE.CanvasTexture(canvas);
    texture.wrapS = THREE.RepeatWrapping;
    texture.wrapT = THREE.RepeatWrapping;
    texture.colorSpace = THREE.SRGBColorSpace;
    // UV са метрични (4 m): една плочка чакъл на 2 m.
    texture.repeat.set(2, 2);

    return texture;
}

/**
 * Табела с число (150/100/50): горната половина — бяло върху синьо
 * с бяла рамка (лицето), долната — плътно синьо (гърбът).
 *
 * @param {string} label
 * @returns {THREE.CanvasTexture}
 */
function makeBoardTexture(label) {
    const w = 256;
    const h = 400;
    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext('2d');

    ctx.fillStyle = '#1c2f6e';
    ctx.fillRect(0, 0, w, h);
    ctx.strokeStyle = '#f2f2f2';
    ctx.lineWidth = 10;
    ctx.strokeRect(8, 8, w - 16, h / 2 - 16);

    ctx.fillStyle = '#ffffff';
    ctx.font = 'bold 96px sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(label, w / 2, h / 4 + 4);

    const texture = new THREE.CanvasTexture(canvas);
    texture.colorSpace = THREE.SRGBColorSpace;

    return texture;
}

// ── Дребни числови помощници ─────────────────────────────────────────────

const UP = new THREE.Vector3(0, 1, 0);

/**
 * Детерминиран шум в [0,1) от число (същият като в mesh.js).
 *
 * @param {number} n
 * @returns {number}
 */
export function hashNoise(n) {
    const x = Math.sin(n * 12.9898) * 43758.5453;

    return x - Math.floor(x);
}

/** Плавна S-крива върху [0,1]. */
function smooth01(v) {
    const t = clamp01(v);

    return t * t * (3 - 2 * t);
}

/**
 * @param {number} v
 * @returns {number}
 */
function clamp01(v) {
    return v < 0 ? 0 : v > 1 ? 1 : v;
}
