/**
 * The light nature: photographed trees, grounds and clouds for the phone (tier
 * P); trees and grounds for every desktop without the real world (circuits.js
 * realWorldFor): Low, Medium and „Авто“ before it knows the device.
 *
 * It replaces what stands at a place, never the place: vegetation.js picks the
 * trees and draws each as two crossed pictures out of one picture a pack
 * (light.webp, 1024 × 1024), on the material the far cards always had, so no
 * program is added. 4 triangles in place of 50 to 88, and a crown covers its
 * outline once or twice where the drawn one lies 24 leaf cards deep: the way a
 * phone pays for a wood is the layers of alpha-tested cards, not the pixels of
 * their picture.
 *
 * Fixed for the session's life: the picture is there when the wood is planted
 * (Game #plantWood), or the drawn one stays to the end. Rescue and visuals v2
 * off never ask. Deterministic (hashNoise); the simulation reads none of it.
 */

import * as THREE from 'three';
import { PRESETS } from './atmosphere.js';
import { hashNoise } from './decor.js';
import { applyPatch } from './materialPatch.js';
import { LIGHT_NATURE } from './lightNatureData.js';
import { frontOf, frontUrls, lightGroundUrl, lightSkyUrl, lightUrl } from './natureFiles.js';
import { motionOf, PASSING, passingUniforms } from './pictureMotion.js';
import { GRASS_MEAN, noise2 } from './terrain.js';

/** Metres from the centreline up to which a single tree is no paler than its row: one would beat against the next. */
const ROADSIDE = 45;

/** Kinds that no autumn turns, and whose crown is meant to be slim. */
const EVERGREEN = /spruce|sugi|pine|cypress|aleppo|juniper/;

/**
 * The first rows beside the road: `share` of the trees whose picture is slimmer than `slim` of its height wear one of the
 * pack's broad crowns instead. Slim ones stand as far apart as they are wide, and at 80 m/s sky and crown beat in the
 * upper corners of the picture (Monza, 1,000 to 5,000 m: 6 to 7 a second where the drawn wood had 3).
 */
const BROAD = Object.freeze({ within: 45, slim: 0.8, share: 0.5 });

/** Of the trees whose picture is `lean`, how many wear a full one of their kind: the sky stood between the stems. */
const FULL = 0.65;

/**
 * The land's pictures are laid so many times larger than they were taken, and their light and dark stand so much farther
 * apart: a pixel of a phone covers 5 to 30 cm of the land behind the rail, and at their own size it showed their mean alone.
 * A desktop's pixel is half as large, and leaves of 40 cm would show.
 */
export const LAND_SCALE = 3.2;
const LAND_SCALE_DESKTOP = 1.2;
const LAND_GRAIN = 1.5;

/** The same on the verge, which lies three times as near. */
export const VERGE_SCALE = 1.8;

/** What the shade of the crowns takes from the floor under them: most of the sun's own colour, else the floor went brown. */
const WOOD_SHADE = [0.52, 0.56, 0.56];

/** The trees' own floor: a crown's shade in m² of land, and from where to where beside the road it comes up, metres. */
const FLOOR = Object.freeze({ crown: 420, from: 5, to: 15 });

/**
 * @typedef {object} LightNature
 * @property {object} line       The circuit's line (lightNatureData.js)
 * @property {LightFiles|null|undefined} files  undefined while they load, null when they did not come
 * @property {Promise<LightFiles|null>} settled  Never rejects
 * @property {Map<string, Promise<HTMLImageElement|null>>} images  The grounds and the clouds by their address, under way
 * @property {() => void} giveUp   The files are too late: the drawn wood stays
 */

/**
 * @typedef {object} LightCard  A plant of light.json
 * @property {string} name
 * @property {string} kind
 * @property {number[]} rect    Left, foot, width and rise in UV, counted from the top
 * @property {number[]} size    Metres, width and height of the picture
 * @property {number} height    Metres from the foot to the top of what stands in it
 * @property {number[]} mean    Linear mean of the picture
 * @property {boolean} [low]    A plant of the verge
 * @property {boolean} [lean]   Its lowest third and more is a bare stem
 */

/** @typedef {{cards: Map<string, LightCard>, like: Record<string, string>, map: THREE.Texture}} LightFiles */

/**
 * The circuit's line, or null where the session draws today's nature.
 *
 * @param {string} slug
 * @param {{tier: string, composer?: boolean, visualsV2: boolean, real?: boolean}} session  tier, composer: renderTier.js; real: the
 *        session has the pack itself (circuits.js realNatureFor)
 * @returns {object|null}  `graded`: a composer's curve and grade lie behind the colours, so they stand as photographed
 */
export function lightNatureFor(slug, { tier, composer = false, visualsV2, real = false }) {
    const line = visualsV2 && !real && tier !== 'R' ? LIGHT_NATURE[slug] : undefined;

    return line ? { ...line, graded: composer, ...CALMER[slug] } : null;
}

/**
 * A phone and the Low desktop write their colours straight through three's
 * Khronos Neutral curve, without a grade behind it. Its toe takes a dark
 * colour's smallest channel from the other two (up to 0.04), so a wood of
 * albedo 0.06 comes out black and brown. What a photograph should look like
 * is therefore asked for here, and the curve and the light are taken back:
 * the albedo that, under `light`, shows `colour` × `level`.
 *
 * @param {number[]} colour  Linear, what the photograph's mean is
 * @param {number} level     How bright it is to stand in the picture, 1 = as photographed
 * @param {number[]} light   Light × exposure on it, a channel each
 * @returns {number[]}
 */
export function albedoFor(colour, level, light) {
    const seen = colour.map((v) => v * level);
    const least = Math.min(...seen);
    const toe = least < 0.04 ? Math.sqrt(least / 6.25) - least : 0.04;

    return seen.map((v, i) => (v + toe) / light[i]);
}

/**
 * Where single trees before a bright sky read one flash a second too many on a phone. short: from metre, to metre of the lap,
 * the share of their height that trees keep there.
 */
const CALMER = { suzuka: { short: [940, 1120, 0.6] }, spa: { short: [1280, 1520, 0.6] }, imola: { short: [1690, 1830, 0.6] } };

/** Light × exposure on the verge and the land, read back from the lab's pictures (day: Montreal, golden: Monza and Interlagos, overcast: Spa). */
const VERGE_LIGHT = { day: [1.02, 1.06, 1.32], golden: [0.56, 0.62, 0.8], overcast: [0.95, 0.93, 1.2] };
/** The same under the masts (Bahrain, Losail, Yas Marina; the strip before a street wall), and on the land 25 m out. */
const NIGHT_LIGHT = { verge: [0.64, 0.63, 0.8], strip: [0.95, 0.95, 0.95], land: [0.4, 0.39, 0.5] };
const LAND_LIGHT = { day: [0.82, 0.9, 1], golden: [0.68, 0.76, 0.8], overcast: [0.65, 0.66, 0.7] };
const groundLight = (lights, { look }) => lights[look.preset] ?? lights.golden;
/** How bright verge, land and trees stand in the picture against their photographs. */
const VERGE_LEVEL = 0.88;
const LAND_LEVEL = 0.82;
const TREE_LEVEL = 0.9;
/** Linear mean of the packs' photographed crowns: olive, not the drawn wood's green. */
const LEAF = [0.055, 0.07, 0.029];

/** A phone's road under a blue sky, where it stood slate blue and every photograph of it is grey (no grade takes the sky's light away). */
const ROAD = [1.15, 1, 0.86];

/**
 * What the asphalt's colour is multiplied with.
 *
 * @param {import('./circuits.js').CircuitStyle} circuit
 * @returns {number[]}
 */
export const roadTint = ({ atmosphere, look }) => (atmosphere.night === true || look.preset === 'overcast' ? [1, 1, 1] : ROAD);

const DESKTOP_LIGHT = 3.2;

/** Behind a composer: how bright the trees stand against their photographs. */
const GRADED_LEVEL = 0.88;

/**
 * Light × exposure on a card that stands in the ground's light (vegetation.js cardMaterial), fitted to the same pictures:
 * the sun on a normal that looks up and a little to the camera, and the sky.
 *
 * @param {import('./circuits.js').CircuitStyle} circuit
 * @param {boolean} phone  A desktop's cards are lit by the photographed sky as well (MeshStandardMaterial): about three times as bright
 * @returns {number[]}
 */
function cardLight({ atmosphere, look }, phone) {
    const sun = 0.6 * atmosphere.sunIntensity * Math.sin(THREE.MathUtils.degToRad(atmosphere.sunElevation));
    const exposure = atmosphere.exposure * PRESETS[look.preset].exposureScale * (phone ? 1 : DESKTOP_LIGHT);

    return new THREE.Color(atmosphere.sunColor).toArray().map((v, i) => exposure * (sun * v + [0.1, 0.11, 0.12][i]));
}

/** What rain takes from the light on a phone's cards, given back (atmosphere.js setPlants): read from the same places dry and wet. */
const RAIN = { day: [1.5, 1.35, 1.05], golden: [1.65, 1.45, 1.05], overcast: [1.2, 1.18, 1.08] };
export const rainTint = ({ look }) => RAIN[look.preset] ?? [1, 1, 1];

/** Linear, the concrete between a street circuit's road and its wall (cityGround.js patchGutter has it so in the real city). */
const PAVING = [1, 0.985, 0.95];
/** No strip is brighter than the real city's: behind the wire a pale one beat against its posts. */
const PAVING_MOST = 0.056;

/**
 * What tints the lawn's picture on a street circuit without the real city: grey paving, never brighter than the lawn's tint was.
 *
 * @param {import('./circuits.js').CircuitStyle} circuit
 * @returns {THREE.Color}
 */
export function pavedTint({ grassTint }) {
    const mean = new THREE.Color(GRASS_MEAN);
    const [r, g, b] = new THREE.Color(grassTint ?? 0xffffff).multiply(mean).toArray();
    const level = Math.min(PAVING_MOST, 0.2126 * r + 0.7152 * g + 0.0722 * b) / 0.986;

    return new THREE.Color(...PAVING.map((v, i) => (v * level) / mean.toArray()[i]));
}

/**
 * The circuit's style in the light nature's calm colours: verge, land, leaves, haze. A night names the colours that its
 * verge and its land show under the masts (`seen`): the foot of the tone curve made a mustard of every pale ground there.
 *
 * @param {import('./circuits.js').CircuitStyle} circuit
 * @param {object} line
 * @returns {import('./circuits.js').CircuitStyle}
 */
export function calmCircuit(circuit, { verge, land, graded, seen = null, fog: [density, height, sunScatter] }) {
    const night = circuit.atmosphere.night === true;
    const plain = night || graded === true;
    const mean = new THREE.Color(GRASS_MEAN).toArray();
    const tint = verge !== undefined ? verge : circuit.streetWalls === true ? pavedTint(circuit) : circuit.grassTint;
    const lawn = () => albedoFor(new THREE.Color(tint).toArray().map((v, i) => v * mean[i]), VERGE_LEVEL, groundLight(VERGE_LIGHT, circuit)).map((v, i) => v / mean[i]);
    // `seen` takes the phone's curve back: behind a composer the colours stand as photographed.
    const lit = (hex, light) => new THREE.Color(...albedoFor(new THREE.Color(hex).toArray(), 1, light));
    const strip = seen && !graded && lit(seen[0], circuit.streetWalls === true ? NIGHT_LIGHT.strip : NIGHT_LIGHT.verge).toArray();
    const ground = (hex) => {
        if (plain) {
            return strip && seen[1] ? lit(seen[1], NIGHT_LIGHT.land).lerp(new THREE.Color(hex), 0.15) : hex;
        }

        return new THREE.Color(...albedoFor(new THREE.Color(hex).toArray(), LAND_LEVEL, groundLight(LAND_LIGHT, circuit)));
    };

    return {
        ...circuit,
        // Hedges, scrub and far woods that the scenery paints (scenery.js, nearGround.js, backdrop.js); drawnFoliage: the
        // drawn wood's (vegetation.js), if the picture does not come. Its leaves are lit by themselves and went brown in it.
        drawnFoliage: circuit.foliage,
        foliage: graded ? new THREE.Color(...LEAF).getHex() : new THREE.Color(...albedoFor(LEAF, LAND_LEVEL, night ? NIGHT_LIGHT.verge : groundLight(LAND_LIGHT, circuit))).getHex(),
        grassTint: strip ? new THREE.Color(...strip.map((v, i) => v / mean[i])) : plain || verge === undefined ? tint : new THREE.Color(...lawn()),
        terrain: land ? { ...circuit.terrain, base: ground(land[0]), accent: ground(land[1]) } : circuit.terrain,
        look: { ...circuit.look, fog: { ...circuit.look.fog, density, height, sunScatter } },
    };
}

/**
 * The land's photographs (stage 2), 512 × 512: the open ground, which the verge wears too, and the floor under the trees.
 * They lie on the land's own colours: each is divided by its mean, so night, streets and the seam to the verge stay.
 *
 * The land's program carries them from its first link (white until they come), so nothing relinks when they do.
 *
 * @param {THREE.Material} material   terrain.js; its geometry has aWood where the line names grounds
 * @param {boolean} [phone]
 * @returns {(open: THREE.Texture, wood: THREE.Texture, ground: object[]) => void}  Lays the pictures
 */
export function patchLand(material, phone = true) {
    const white = new THREE.DataTexture(new Uint8Array([255, 255, 255, 255]), 1, 1);
    white.needsUpdate = true;
    material.addEventListener('dispose', () => white.dispose());
    const uniforms = {
        tLandOpen: { value: white },
        tLandWood: { value: white },
        uLandOpen: { value: new THREE.Vector4(1, 1, 1, 1) },
        uLandWood: { value: new THREE.Vector4(1, 1, 1, 1) },
    };
    applyPatch(material, {
        name: 'land-photo',
        uniforms,
        vertexHead: 'attribute float aWood;\nvarying float vWood;',
        vertexMain: 'vWood = aWood;',
        fragmentHead: 'uniform sampler2D tLandOpen;\nuniform sampler2D tLandWood;\nuniform vec4 uLandOpen;\nuniform vec4 uLandWood;\nvarying float vWood;',
        replace: [['color_fragment', [
            '#include <color_fragment>',
            // One fetch each, and the surfaces' slow noise (sNoiseL, already read) for the dry and the fresh patches.
            '\tvec3 landPhoto = mix( texture2D( tLandOpen, vSurfWorld.xz * uLandOpen.w ).rgb * uLandOpen.rgb, texture2D( tLandWood, vSurfWorld.xz * uLandWood.w ).rgb * uLandWood.rgb, vWood );',
            `\tdiffuseColor.rgb *= max( vec3( 0.2 ), 1.0 + ( landPhoto - 1.0 ) * ${LAND_GRAIN.toFixed(2)} ) * mix( vec3( 1.0 ), vec3( ${WOOD_SHADE.join(', ')} ), vWood );`,
            '\tdiffuseColor.rgb *= mix( vec3( 1.07, 1.01, 0.88 ), vec3( 0.93, 0.99, 1.02 ), smoothstep( 0.3, 0.7, sNoiseL.b ) );',
        ].join('\n')]],
    });

    return (open, wood, grounds) => {
        [['Open', open], ['Wood', wood]].forEach(([name, map], i) => {
            const [, metres, mean] = grounds[i];
            uniforms[`tLand${name}`].value = map;
            uniforms[`uLand${name}`].value.set(...mean.map((v) => 1 / v), 1 / (metres * (phone ? LAND_SCALE : LAND_SCALE_DESKTOP)));
        });
    };
}

/**
 * Lays the wood's floor (aWood) where trees stand: by the drawn pattern alone it lay beside them.
 *
 * @param {THREE.BufferGeometry} geometry  terrain.js: a grid, x first
 * @param {{edgeDistAt: (x: number, z: number) => number}} sampler
 * @param {{x: number, z: number}[]} trees
 */
export function shadeFloor(geometry, sampler, trees) {
    const wood = geometry.getAttribute('aWood');
    if (!wood) {
        return;
    }
    const at = geometry.getAttribute('position');
    let nX = 1;
    while (nX < at.count && at.getZ(nX) === at.getZ(0)) {
        nX++;
    }
    const xs = Array.from({ length: nX }, (_, i) => at.getX(i));
    const zs = Array.from({ length: at.count / nX }, (_, i) => at.getZ(i * nX));
    const cell = (line, v) => {
        let low = 0;
        let high = line.length - 1;
        while (high - low > 1) {
            const middle = (low + high) >> 1;
            [low, high] = line[middle] <= v ? [middle, high] : [low, middle];
        }

        return [low, Math.min(1, Math.max(0, (v - line[low]) / (line[high] - line[low])))];
    };
    const crowns = new Float32Array(at.count);
    for (const { x, z } of trees) {
        const [i, u] = cell(xs, x);
        const [j, v] = cell(zs, z);
        const share = FLOOR.crown / ((xs[i + 1] - xs[i]) * (zs[j + 1] - zs[j]));
        for (const [k, s] of [[0, (1 - u) * (1 - v)], [1, u * (1 - v)], [nX, (1 - u) * v], [nX + 1, u * v]]) {
            crowns[j * nX + i + k] += share * s;
        }
    }
    crowns.forEach((share, k) => {
        if (share > 0) {
            const edge = sampler.edgeDistAt(at.getX(k), at.getZ(k));
            const open = Math.min(1, Math.max(0, (edge - FLOOR.from) / (FLOOR.to - FLOOR.from)));
            wood.setX(k, Math.max(wood.getX(k), Math.min(1, share) * open));
        }
    });
    wood.needsUpdate = true;
}

/** The address of a ground of the line ([name, metres a repeat, linear mean]). */
export const groundUrl = ([name]) => lightGroundUrl(name);

/** The address of a circuit's baked clouds (atmosphere.js wearClouds); the line's `sky` is their cover before the sun. */
export const skyUrl = lightSkyUrl;

/**
 * The linear means of the fronts that the map's houses wear (natureFiles.js FRONTS). Eight bays by four floors of
 * 4 m, two houses side by side, cut from the cities' pictures (tools of W7N-LIGHT). Across a floor their light and dark stand
 * closer together than they were painted: windows 4 m apart pass the car 15 times a second (facades.js makeFacadeTile).
 */
const FRONT_MEAN = { monaco: [0.305, 0.291, 0.247], baku: [0.384, 0.327, 0.225], miami: [0.404, 0.348, 0.302], italy: [0.484, 0.347, 0.222], plain: [0.311, 0.299, 0.261], marina: [0.111, 0.114, 0.114], vegas: [0.107, 0.105, 0.097], gulf: [0.102, 0.111, 0.11] };

/** A front's plaster takes over between so many bays a second and so many degrees a bay, at most so much of it (cityMaterial.js does the same). */
const REST = Object.freeze({ bay: 4, most: 0.85 });

/**
 * @param {THREE.MeshStandardMaterial} material
 * @param {ReturnType<typeof motionOf>} motion
 * @param {number[]} mean  The front's, linear
 */
function restInFlight(material, motion, mean) {
    applyPatch(material, {
        name: 'front-rest',
        uniforms: { ...passingUniforms(motion), uFrontMean: { value: new THREE.Vector3(...mean) } },
        vertexHead: 'varying vec3 vFrontAt;\nvarying vec3 vFrontSide;',
        vertexMain: 'vFrontAt = ( modelMatrix * vec4( transformed, 1.0 ) ).xyz;\nvFrontSide = vec3( normal.z, 0.0, - normal.x );',
        fragmentHead: `varying vec3 vFrontAt;\nvarying vec3 vFrontSide;\nuniform vec3 uFrontMean;\n${PASSING}`,
        replace: [
            ['map_fragment', `#include <map_fragment>
	vec2 frontRush = passing( vFrontAt, vFrontSide / max( 0.0001, length( vFrontSide ) ) );
	float frontRest = smoothstep( 1.0, 3.0, frontRush.x / ${REST.bay.toFixed(1)} ) * smoothstep( 1.0, 3.0, frontRush.y * ${REST.bay.toFixed(1)} ) * ${REST.most.toFixed(2)};
	diffuseColor.rgb = mix( diffuseColor.rgb, diffuse * uFrontMean, frontRest );`],
            ['emissivemap_fragment', '#include <emissivemap_fragment>\n\ttotalEmissiveRadiance *= 1.0 - frontRest;'],
        ],
    });
}

/**
 * The sunlit street on a wall, a share of the sun on a wall that faces it: the map's houses; what scenery.js built
 * (as cityKits.js) and the stone under high pits (decor.js HIGH_PITS). It has half of the wall's own hue: so low on the
 * tone curve an ochre plaster went caramel.
 */
const STREET_LIGHT = Object.freeze({ houses: 0.42, scenery: 0.32, hue: 0.5 });

/**
 * The street's light on the shaded side of the houses. Without it a wall in the shade had the blue sky alone, dark enough
 * for the grade to turn it navy. The real city and the pits bring the same (cityMaterial.js, realPits.js),
 * phones a fill of their own.
 *
 * @param {THREE.Object3D} trackGroup
 * @param {boolean} scenery  What scenery.js built too (Miami's stadium), and the stone under high pits
 */
export function lightWalls(trackGroup, scenery) {
    const lit = new Map();
    trackGroup.traverse(({ material, parent, userData }) => {
        if (userData.sight?.tops && material.map) {
            lit.set(material, STREET_LIGHT.houses);
        } else if (scenery && (userData.plainPits?.keep !== undefined || (parent?.name === 'scenery' && material?.isMeshStandardMaterial))) {
            lit.set(material, STREET_LIGHT.scenery);
        }
    });
    lit.forEach((share, material) => applyPatch(material, {
        name: 'street-light',
        replace: [['lights_fragment_end', `#include <lights_fragment_end>
	// Ground and slopes keep their light: a pavement another by a hair crossed the flash limit behind Monaco's wire.
	float wallShare = 1.0 - smoothstep( 0.3, 0.8, dot( normal, viewMatrix[ 1 ].xyz ) );
	#if NUM_DIR_LIGHTS > 0
		reflectedLight.indirectDiffuse += mix( vec3( dot( diffuseColor.rgb, vec3( 0.2126, 0.7152, 0.0722 ) ) ), diffuseColor.rgb, ${STREET_LIGHT.hue.toFixed(2)} ) * directionalLights[ 0 ].color * ( ${share.toFixed(2)} * RECIPROCAL_PI * wallShare );
	#endif
	reflectedLight.indirectSpecular *= 1.0 - 0.5 * wallShare;`]],
    }));
}

/** Linear mean of the painted tile under a circuit's facade colour, and how much brighter the fronts stand by night. */
const TILE_MEAN = 0.5;
const FRONT_NIGHT = 1.6;
/** Darker houses where pale ones beat against the dark between them (Miami 5,000 m, Monaco's start). */
const FRONT_DAY = { miami: 0.72, monaco: 0.8 };
const FRONT_CALM = 0.35;

/**
 * Lays the fronts on the map's houses, in the slots of the program they have (facades.js buildingMaterial): not one more. By
 * day a front goes over to its plaster in flight (pictureMotion.js): a phone has no speed blur, and Baku's windows beat eight times a
 * second. Dark walls with a few lit rooms do not.
 *
 * @param {THREE.Object3D} trackGroup
 * @param {import('./circuits.js').CircuitStyle} circuit
 * @param {string} slug
 * @param {THREE.Texture} front
 * @param {THREE.Texture|null} lit
 */
export function wearFronts(trackGroup, circuit, slug, front, lit) {
    const mean = FRONT_MEAN[frontOf(slug)];
    const level = circuit.atmosphere.night === true ? FRONT_NIGHT : FRONT_DAY[slug] ?? 1;
    trackGroup.traverse(({ material, userData }) => {
        if (userData.sight?.tops && material.map) {
            material.map.dispose();
            material.map = front;
            if (circuit.atmosphere.night !== true) {
                restInFlight(material, motionOf(trackGroup), mean);
            }
            // The fronts have plasters of their own: a third of the circuit's hue goes, or Baku stood mustard.
            const own = material.color.toArray();
            const grey = own[0] * 0.3 + own[1] * 0.6 + own[2] * 0.1;
            material.color.setRGB(...own.map((v, i) => ((v + (grey - v) * FRONT_CALM) * TILE_MEAN * level) / mean[i]));
            if (lit && material.emissiveMap) {
                material.emissiveMap = lit;
            }
        }
    });
}

/**
 * Starts the pack's files, and the grounds and clouds that #loadTrackTextures lays: asked for there, behind the car, they
 * came last and half a second late (six connections a server over HTTP/1.1). Whatever fails leaves the drawn wood.
 *
 * @param {object} line
 * @param {{slug: string, phone: boolean, night?: boolean, maxAniso?: number}} options  phone: with the baked clouds
 * @returns {LightNature}
 */
export function loadLightNature(line, { slug, phone, night = false, maxAniso = 4 }) {
    const url = (file) => lightUrl(`${line.pack}/${file}`);
    const plants = async () => {
        const response = await fetch(url('light.json'));
        if (!response.ok) {
            throw new Error(`light.json answered ${response.status}`);
        }

        return response.json();
    };
    const early = [...(line.ground ?? []).map(groundUrl), ...(phone && line.sky !== undefined ? [skyUrl(slug)] : []), ...frontUrls(slug, night)];
    const turn = lanes(2);
    const wood = [turn(plants), turn(() => decoded(url('light.webp')))];
    const nature = {
        line,
        files: undefined,
        images: new Map(early.map((address) => [address, turn(() => decoded(address)).catch(() => null)])),
    };
    let settle;
    nature.settled = new Promise((resolve) => {
        settle = (files) => {
            if (nature.files === undefined) {
                nature.files = files;
                resolve(files);
            }
        };
    });
    nature.giveUp = () => settle(null);
    Promise.all(wood)
        .then(([list, image]) => {
            if (nature.files === undefined) {
                const files = lightFiles(list, image, maxAniso);
                assertPlays(line, files);
                settle(files);
            }
        })
        .catch((error) => {
            console.warn('The light nature did not load; continuing with the drawn wood.', error);
            settle(null);
        });

    return nature;
}

/**
 * So many requests under way at a time, each lane in its order. A server that speaks HTTP/1.1 gets six from a browser: four
 * pictures at once held the car's 600 KB back by 0.8 s on 4G.
 *
 * @param {number} width
 * @returns {<T>(start: () => Promise<T>) => Promise<T>}
 */
function lanes(width) {
    const last = Array.from({ length: width }, () => Promise.resolve());
    let count = 0;

    return (start) => {
        const lane = count++ % width;
        const answer = last[lane].then(start);
        last[lane] = answer.catch(() => {});

        return answer;
    };
}

/**
 * A picture, decoded before the first draw asks for it. A browser that cannot say so decodes at the upload.
 *
 * @param {string} address
 * @returns {Promise<HTMLImageElement>}
 */
async function decoded(address) {
    const image = await new THREE.ImageLoader().loadAsync(address);
    await image.decode?.().catch(() => {});

    return image;
}

/**
 * Throws where the pack's file does not hold what the line asks of it: a page left open over a deploy gets the new
 * light.json under its old address. Asked before anything is planted, so the drawn wood can still take the place.
 *
 * @param {object} line
 * @param {LightFiles} files
 */
export function assertPlays(line, files) {
    for (const [kind] of line.trees) {
        cardsOf(kind, files);
    }
    for (const [name] of [line.low.tuft, line.low.bush]) {
        if (!files.cards.has(name)) {
            throw new Error(`light nature: no picture plays ${name}`);
        }
    }
    const broken = [...files.cards.values()].find(({ rect, size, height, mean }) => !(rect?.length === 4 && size?.length === 2 && height > 0 && mean?.length === 3));
    if (broken) {
        throw new Error(`light nature: ${broken.name} is not whole`);
    }
}

/**
 * light.json and the picture, as the builder reads them.
 *
 * @param {{like: Record<string, string>, cards: Record<string, object>}} plants
 * @param {TexImageSource|null} image  null in Node
 * @param {number} [maxAniso]
 * @returns {LightFiles}
 */
export function lightFiles({ like, cards }, image, maxAniso = 4) {
    const map = new THREE.Texture(image);
    // The rectangles count from the top.
    map.flipY = false;
    map.colorSpace = THREE.SRGBColorSpace;
    map.anisotropy = Math.min(4, maxAniso);
    if (image) {
        map.needsUpdate = true;
    }

    return { cards: new Map(Object.entries(cards).map(([name, card]) => [name, { name, ...card }])), like, map };
}

/** albedoFor as a tint. Not its whole hue: bark and dead twigs have more blue than the leaves it is made for. */
function liftOf(mean, light) {
    const full = albedoFor(mean, TREE_LEVEL, light).map((v, i) => v / mean[i]);
    const plain = full[0] * 0.3 + full[1] * 0.6 + full[2] * 0.1;

    return full.map((v) => plain * (v / plain) ** 0.65);
}

/** The pack's pictures that play a kind or a named tree of the data; `like` names the understudies. */
function cardsOf(kind, { cards, like }) {
    const all = [...cards.values()].filter((card) => !card.low);
    const family = kind.replace(/-[a-z]$/, '');
    for (const name of [kind, like[kind], family, like[family]]) {
        const found = name === undefined ? [] : all.filter((card) => card.name === name || card.kind === name);
        if (found.length > 0) {
            return found;
        }
    }

    throw new Error(`light nature: no picture plays ${kind}`);
}

/**
 * The tint that shows a verge plant's picture in a colour the verge has too (an albedo, as grassTint makes it).
 *
 * @param {LightCard} card
 * @param {number[]} albedo
 * @param {import('./circuits.js').CircuitStyle} circuit
 * @param {boolean} phone
 * @param {boolean} [graded]  lightNatureFor
 * @returns {number[]}
 */
export function vergeTint(card, albedo, circuit, phone, graded = false) {
    const ground = groundLight(VERGE_LIGHT, circuit);
    const light = circuit.atmosphere.night === true || graded ? ground : cardLight(circuit, phone);

    return card.mean.map((mean, i) => (albedo[i] * ground[i]) / light[i] / mean);
}

/**
 * What stands at each place: the picture, the tree's height and its tint.
 *
 * @param {object} line
 * @param {LightFiles} files
 * @param {import('./circuits.js').CircuitStyle} circuit
 * @param {boolean} phone
 * @returns {(place: {x: number, z: number, seed: number, dist: number}, today: number) => {card: LightCard, height: number, tint: number[]}}
 *          `today`: metres the drawn tree would be high
 */
export function lightTrees(line, files, circuit, phone) {
    const light = circuit.atmosphere.night === true || line.graded ? null : cardLight(circuit, phone);
    const plain = line.graded && circuit.atmosphere.night !== true ? GRADED_LEVEL : 1;
    const { stood: [low, high] = [0, 0], keep = 88, turning = null } = line;
    const kinds = line.trees.map(([kind, share, min, max, from = 0, stand = 0, edge = 0, tint = 0]) => (
        { kind, share, min, max, from, stand, edge, tint: tint || [1, 1, 1], cards: cardsOf(kind, files) }
    ));
    const full = new Map(kinds.map(({ cards }) => [cards, cards.filter((card) => !card.lean)]));

    // The pack's broad crowns, for the first rows.
    const broad = line.pack === 'broad' ? [...files.cards.values()].filter(({ size, low, height }) => !low && height > 8 && size[0] > 0.8 * size[1]) : [];

    return ({ x, z, seed, dist }, today) => {
        // Each kind draws a number, the larger share the better one: the shares hold, and so do the stands,
        // whose trees draw one number together, a ragged square of the wood at a time.
        let best = kinds[0];
        let most = -1;
        kinds.forEach((each, k) => {
            if (dist < each.from) {
                return;
            }
            const cell = (v, n) => Math.floor((v + (hashNoise(seed * n) - 0.5) * each.stand * 0.6) / each.stand);
            const own = each.stand === 0 || hashNoise(seed * 4.7) < 0.25
                ? hashNoise(seed * 11.3 + k * 57.1)
                : hashNoise(cell(x, 5.9) * 157.31 + cell(z, 8.3) * 313.97 + k * 57.1);
            const drawn = own ** (1 / (each.share + (dist < 70 ? each.edge : 0)));
            if (drawn > most) {
                [best, most] = [each, drawn];
            }
        });
        const tall = high > low ? Math.min(1, Math.max(0, (today - low) / (high - low))) : hashNoise(seed * 6.1);
        let height = best.min + tall * (best.max - best.min);
        if (dist < keep && high > low) {
            height = Math.min(1.1 * today, Math.max(0.9 * today, height));
        }
        let card = best.cards[Math.floor(hashNoise(seed * 5.3) * best.cards.length)];
        const others = full.get(best.cards);
        if (card.lean && others.length > 0 && hashNoise(seed * 6.7) < FULL) {
            card = others[Math.floor(hashNoise(seed * 3.7) * others.length)];
        }
        if (dist < BROAD.within && broad.length > 0 && card.size[0] < BROAD.slim * card.size[1] && !EVERGREEN.test(best.kind) && hashNoise(seed * 8.9) < BROAD.share) {
            card = broad[Math.floor(hashNoise(seed * 2.9) * broad.length)];
        }
        // A tree differs from the next one in the picture, not in its albedo: this near the foot of the curve a tenth less
        // red there is half the red here, and crowns stood teal beside brown ones.
        const tint = treeTint(best, turning, x, z, seed, dist);
        const lift = light ? liftOf(card.mean.map((v, i) => v * tint[i]), light) : [plain, plain, plain];

        return { card, height, tint: tint.map((v, i) => v * lift[i]) };
    };
}

/** Linear: the kind, a slow drift over the wood, the single tree, autumn. */
function treeTint({ kind, tint }, turning, x, z, seed, dist) {
    const drift = noise2(x / 140 - 9, z / 140 + 4) - 0.5;
    const single = hashNoise(seed * 3.07) - 0.5;
    const light = (1 + (dist < ROADSIDE ? Math.min(0, single) * 0.3 : single * 0.5)) * (1 + drift * 0.4);
    const warm = (hashNoise(seed * 1.31) - 0.5 + drift) * 0.14;
    let autumn = [1, 1, 1];
    if (turning && dist >= ROADSIDE && (turning.kinds?.includes(kind) ?? !EVERGREEN.test(kind))) {
        const { share, strong, tints } = turning;
        const turned = hashNoise(seed * 9.7);
        const later = tints.length - 1;
        autumn = turned < strong && later > 0 ? tints[1 + Math.floor((turned / strong) * later)] : turned < share ? tints[0] : autumn;
    }

    return [1 + warm, 1 + warm * 0.15, 1 - warm].map((v, i) => light * v * tint[i] * autumn[i]);
}
