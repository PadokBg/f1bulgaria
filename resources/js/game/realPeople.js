/**
 * People from pictures (the nature trial, step 7): the crowds, the groups and
 * the marshals of nearGround.js as cards baked from Microsoft Rocketbox
 * avatars (MIT licence, public/game-textures/real/people/LICENSE.txt), and the
 * same people as the picture of the crowd in the stands.
 *
 * Desktop High and Ultra, only on circuits whose style has `realPeople`; Game
 * imports this chunk there alone. nearGround.js hands over its places
 * (`look.people`) instead of drawing its figures; when a picture does not
 * arrive nothing is handed over and today's figures stand.
 *
 * Everybody has four cards that stand still, a quarter turn from one another:
 * towards the cars that come, towards the cars that leave, and the backs of
 * the two. The vertex shader shows the one that looks at the camera best, so
 * nothing turns with it: who is ahead of the car keeps his card until he is
 * out of the picture, and a television camera on its post sees one card for
 * the whole shot. The light is the light of
 * the ground (the normals look up) with a little of the figure's own shape
 * from the normal picture, so nobody goes black before a low sun. Two draws
 * for every 400 m of lap that have people: the cards and the shade at the feet.
 */

import * as THREE from 'three';
import { sunDirectionFor } from './atmosphere.js';
import { hashNoise } from './decor.js';
import { applyPatch } from './materialPatch.js';
import { peopleUrl } from './natureFiles.js';
import CARDS from './realPeopleCards.js';

/** A picture that takes longer is not waited for: today's figures stand. */
const PATIENCE = 8000;

/** Metres of lap in one mesh. */
const CHUNK = 400;

/** Radians a card is turned from the road towards the cars that come, and how far that wanders. */
const TURN = 0.85;
const TURN_SPREAD = 0.36;

/** nearGround.js paints its marshals with this; everybody else is a guest. */
const MARSHAL = new THREE.Color(0x6d4332).r;

/** The behind-the-fence line: metres from the first row of a crowd to a place at the rail, and to a place on the grass before the first row. */
const TO_RAIL = -1.02;
const TO_GRASS = -0.62;

/** Mean light of a figure against the lawn's under the same sky, and the most its clothes may have (linear). */
const TONE = 0.8;
const CAP = 0.08;

/** Skin and leather add up to a brown crowd from afar: a breath of blue against it (linear). */
const COOL = [0.93, 1, 1.13];

const CARD = { who: 0, pose: 1, yaw: 2, front: 3, back: 9, lum: 15 };
const POSES = CARDS.poses;
const byPose = (wanted) => CARDS.beside.map((card, k) => k).filter((k) => CARDS.beside[k][CARD.who] < CARDS.marshals && wanted(POSES[CARDS.beside[k][CARD.pose]]));
const RAIL = byPose((pose) => pose === 'lean');
const GRASS = byPose((pose) => pose === 'grass');
/** How often a pose is taken: a cheer or a flag now and then. */
const OFTEN = { cheer: 1, flag: 1, point: 1, camera: 2, talk: 2 };
const STANDING = byPose((pose) => pose !== 'lean' && pose !== 'grass').flatMap((k) => Array(OFTEN[POSES[CARDS.beside[k][CARD.pose]]] ?? 3).fill(k));
const MARSHALS = CARDS.beside.map((card, k) => k).filter((k) => CARDS.beside[k][CARD.who] >= CARDS.marshals);

/**
 * Fetches the pictures.
 *
 * @param {{beside?: boolean, stands?: boolean}} what The circuit's `realPeople`
 * @param {number} maxAniso
 * @returns {Promise<{landmarks: (data: object) => object, attach: (trackGroup: THREE.Object3D, circuit: object) => void}|null>}
 */
export async function loadPeople(what, maxAniso = 1) {
    const loader = new THREE.TextureLoader();
    const fetched = Promise.all(['people', 'people-n'].map((name) => loader.loadAsync(peopleUrl(name))));
    const textures = await Promise.race([fetched, new Promise((resolve) => setTimeout(resolve, PATIENCE, null))]).catch(() => null);
    if (!textures) {
        fetched.then((late) => late.forEach((texture) => texture.dispose()), () => {});

        return null;
    }
    const [map, normals] = textures;
    map.colorSpace = THREE.SRGBColorSpace;
    for (const texture of textures) {
        texture.anisotropy = Math.min(8, maxAniso);
    }
    const places = [];

    return {
        /** The track file's landmarks with the list nearGround.js writes its places to. */
        landmarks: (data) => (what.beside && data?.near ? { ...data, near: { ...data.near, people: places } } : data),
        attach(trackGroup, circuit) {
            if (what.stands) {
                seatPeople(trackGroup, map);
            }
            if (places.length > 0) {
                trackGroup.add(standPeople(places, circuit, map, normals));
            }
            trackGroup.userData.disposables?.push(map, normals);
        },
    };
}

/**
 * Who stands where: the places of nearGround.js, drawn together into groups,
 * with a card each. Pure and the same in every run.
 *
 * @param {Array<Array>} places [side, lap row, edge, u, up, shirt, frame]
 * @returns {Array<{card: number, mirrored: boolean, x: number, y: number, z: number, turn: number, tall: number, frame: object, metre: number}>}
 */
export function castPeople(places) {
    const people = [];
    // Who stands in the last places of a line, and who stood there in the line before it.
    let line = null;
    let before = new Map();
    let mine = new Map();
    let last = [];
    let lastMetre = Infinity;

    for (const [side, row, , u, up, shirt, frame] of places) {
        const metre = row * 4 + u;
        const roll = (n) => hashNoise(metre * 3.17 + up * 91.3 + side * 11.1 + n * 7.7);
        const marshal = Math.abs(shirt[0] - MARSHAL) < 1e-3 && up === 0;
        if (up !== line || metre < lastMetre - 4) {
            before = up > (line ?? Infinity) ? mine : new Map();
            mine = new Map();
            last = [];
            line = up;
        }
        lastMetre = metre;

        // Friends stand together: groups of 2.4 to 4.4 m, drawn a fifth towards their middle, some without their last man.
        const wave = metre + 0.9 * Math.sin(metre * 0.71 + up * 9) + up * 5.3;
        const group = Math.floor(wave / 3.4);
        const mood = hashNoise(group * 5.3 + side * 3.1 + Math.round(up * 9) * 1.7);
        const across = wave / 3.4 - group - 0.5;
        const front = up > 0 && up < 0.07;
        if (!marshal && up > 0 && Math.abs(across) > 0.4 && roll(1) < 0.55) {
            continue;
        }
        const atRail = front && mood < 0.5 && roll(2) < 0.75;
        const onGrass = front && mood > 0.86 && Math.abs(across) < 0.36;
        const pool = marshal ? MARSHALS : atRail ? RAIL : onGrass ? GRASS : STANDING;

        const cell = Math.round(metre / 1.1);
        const start = Math.floor(roll(3) * pool.length);
        // Nobody beside or before his double; when that leaves nobody, beside is what counts.
        const fits = (strict) => pool.map((_, k) => pool[(start + k * (pool.length % 7 ? 7 : 5)) % pool.length]).find((k) => {
            const who = CARDS.beside[k][CARD.who];

            return !last.slice(strict ? 0 : -1).includes(who) && !(strict && [-1, 0, 1].some((d) => before.get(cell + d) === who));
        });
        const card = fits(true) ?? fits(false) ?? pool[start];
        const who = CARDS.beside[card][CARD.who];
        last = [...last, who].slice(marshal ? -1 : -4);
        mine.set(cell, who);

        // A mirrored picture on the left of the road, where the cars come from the other side; now and then one more way round.
        const yaw = CARDS.beside[card][CARD.yaw];
        const about = !atRail && Math.abs(yaw) < 22 && roll(13) < 0.4;
        const along = marshal ? 0 : -across * 0.7 + 0.16 * (roll(14) - 0.5);
        const away = marshal ? 0 : atRail ? TO_RAIL + 0.08 * roll(15) : onGrass ? TO_GRASS + 0.3 * roll(15) : up > 0 ? 0.5 * (roll(15) - 0.5) : 0.35 * (roll(15) - 0.5);
        people.push({
            card,
            mirrored: side < 0 !== about,
            hand: -side,
            x: frame.x + frame.ux * along + frame.wx * away,
            y: frame.y + up * (front && away < -0.3 ? 0.4 : 1) - 0.02,
            z: frame.z + frame.uz * along + frame.wz * away,
            turn: atRail ? TURN : TURN + TURN_SPREAD * (roll(16) - 0.5),
            tall: 0.95 + 0.09 * roll(17),
            slope: up > 0 ? 0.067 : 0,
            frame,
            metre,
        });
    }

    return people;
}

/** The cards and the shade at their feet, a group of two meshes for each stretch of the lap. */
export function standPeople(places, circuit, map, normals) {
    const group = new THREE.Group();
    group.name = 'real-people';
    const lawn = new THREE.Color(0x606c3c).multiply(new THREE.Color(circuit.grassTint ?? 0xffffff));
    const ground = 0.2126 * lawn.r + 0.7152 * lawn.g + 0.0722 * lawn.b;
    const chunks = new Map();
    for (const person of castPeople(places)) {
        const key = Math.floor(person.metre / CHUNK);
        if (!chunks.has(key)) {
            chunks.set(key, []);
        }
        chunks.get(key).push(person);
    }
    const material = cardMaterial(circuit, map, normals);
    const shade = shadeMaterial();
    for (const people of chunks.values()) {
        const cards = new THREE.Mesh(cardGeometry(people, ground), material);
        const feet = new THREE.Mesh(shadeGeometry(people), shade);
        cards.name = 'real-people-cards';
        feet.name = 'real-people-shade';
        cards.receiveShadow = true;
        group.add(feet, cards);
    }
    group.userData.people = places.length;

    return group;
}

/** The edge at the right hand (r = up × n) of the card that is turned towards the cars that come. */
function facing({ frame, turn }) {
    const c = -Math.cos(turn);
    const s = -Math.sin(turn);

    return { rx: frame.wz * c + frame.uz * s, rz: -(frame.wx * c + frame.ux * s) };
}

function cardGeometry(people, ground) {
    const count = people.length * 16;
    // The foot; from there the corner in millimetres (along the card, up).
    const position = new Float32Array(count * 3);
    const corner = new Int16Array(count * 2);
    const uv = new Uint16Array(count * 2);
    // The right-hand edge in plan, whether the picture is mirrored, how light the figure is.
    const card = new Int8Array(count * 4);
    const normal = new Int8Array(count * 4);
    const index = new Uint32Array(people.length * 24);
    let v = 0;
    let i = 0;
    for (const person of people) {
        const data = CARDS.beside[person.card];
        const { rx, rz } = facing(person);
        const light = Math.min(1.9, Math.min((TONE * ground) / data[CARD.lum], CAP / data[CARD.lum]) ** 0.75);
        // Seen from ahead the road lies on the picture's other side: a mirrored picture, and he still looks at the road.
        for (const [from, x0, z0, mirrored, ppm] of [
            [CARD.front, rx, rz, person.mirrored, CARDS.ppm],
            [CARD.back, -rx, -rz, person.mirrored, CARDS.ppm / 2],
            [CARD.front, rz * person.hand, -rx * person.hand, !person.mirrored, CARDS.ppm],
            [CARD.back, -rz * person.hand, rx * person.hand, !person.mirrored, CARDS.ppm / 2],
        ]) {
            const [x, y, w, h, footX, footY] = data.slice(from, from + 6);
            const millimetre = (person.tall / ppm) * 1000;
            const left = (mirrored ? footX - w : -footX) * millimetre;
            for (const [a, b] of [[0, 0], [1, 0], [1, 1], [0, 1]]) {
                position[v * 3] = person.x;
                position[v * 3 + 1] = person.y;
                position[v * 3 + 2] = person.z;
                corner[v * 2] = left + a * w * millimetre;
                corner[v * 2 + 1] = (b ? footY : footY - h) * millimetre;
                uv[v * 2] = ((x + (mirrored ? 1 - a : a) * w) / CARDS.size) * 65535;
                uv[v * 2 + 1] = (1 - (y + (1 - b) * h) / CARDS.size) * 65535;
                card[v * 4] = x0 * 127;
                card[v * 4 + 1] = z0 * 127;
                card[v * 4 + 2] = mirrored ? -127 : 127;
                card[v * 4 + 3] = (light / 2) * 127;
                normal[v * 4 + 1] = 127;
                v++;
            }
            index.set([v - 4, v - 3, v - 2, v - 4, v - 2, v - 1], i);
            i += 6;
        }
    }
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.BufferAttribute(position, 3));
    geometry.setAttribute('normal', new THREE.BufferAttribute(normal, 4, true));
    geometry.setAttribute('uv', new THREE.BufferAttribute(uv, 2, true));
    geometry.setAttribute('aCorner', new THREE.BufferAttribute(corner, 2));
    geometry.setAttribute('aCard', new THREE.BufferAttribute(card, 4, true));
    geometry.setIndex(new THREE.BufferAttribute(index, 1));
    geometry.computeBoundingSphere();
    // The feet alone are in `position`.
    geometry.boundingSphere.radius += 2.6;

    return geometry;
}

/** A soft dark patch under everybody, along the fall of the ground they stand on. */
function shadeGeometry(people) {
    const position = new Float32Array(people.length * 12);
    const uv = new Float32Array(people.length * 8);
    const index = new Uint32Array(people.length * 6);
    people.forEach(({ x, y, z, frame, slope, card, tall }, k) => {
        const seated = POSES[CARDS.beside[card][CARD.pose]] === 'grass';
        const [long, deep] = seated ? [0.62, 0.62] : [0.5 * tall, 0.38 * tall];
        [[-1, -1], [1, -1], [1, 1], [-1, 1]].forEach(([a, b], n) => {
            position.set([x + frame.ux * a * long + frame.wx * b * deep, y + 0.045 + slope * b * deep, z + frame.uz * a * long + frame.wz * b * deep], k * 12 + n * 3);
            uv.set([(a + 1) / 2, (b + 1) / 2], k * 8 + n * 2);
        });
        // The plan's hand differs from side to side: both windings would cost more than looking.
        const up = frame.uz * frame.wx - frame.ux * frame.wz > 0;
        const [a, b, c, d] = [0, 1, 2, 3].map((n) => k * 4 + n);
        index.set(up ? [a, b, c, a, c, d] : [a, c, b, a, d, c], k * 6);
    });
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.BufferAttribute(position, 3));
    geometry.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
    geometry.setIndex(new THREE.BufferAttribute(index, 1));
    geometry.computeBoundingSphere();

    return geometry;
}

function shadeMaterial() {
    const size = 32;
    const data = new Uint8Array(size * size * 4);
    for (let k = 0; k < size * size; k++) {
        const r = Math.hypot((k % size) - 15.5, Math.floor(k / size) - 15.5) / 15.5;
        data[k * 4 + 3] = 150 * Math.max(0, 1 - r) ** 1.4;
    }
    const map = new THREE.DataTexture(data, size, size);
    map.magFilter = THREE.LinearFilter;
    map.minFilter = THREE.LinearFilter;
    map.needsUpdate = true;

    return new THREE.MeshBasicMaterial({ name: 'real-people-shade', color: 0x000000, map, transparent: true, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 });
}

function cardMaterial(circuit, map, normals) {
    const material = new THREE.MeshStandardMaterial({ name: 'real-people', map, roughness: 1, metalness: 0, alphaTest: 0.32, alphaToCoverage: true });
    material.color.setRGB(...COOL);
    applyPatch(material, {
        name: 'real-people',
        uniforms: { uPeopleNormals: { value: normals }, uPeopleSun: { value: sunDirectionFor(circuit) } },
        vertexHead: 'attribute vec4 aCard;\nattribute vec2 aCorner;\nvarying vec4 vCard;',
        vertexMain: 'vCard = aCard;',
        fragmentHead: 'varying vec4 vCard;\nuniform sampler2D uPeopleNormals;\nuniform vec3 uPeopleSun;',
        replace: [['begin_vertex', `vec3 transformed = position;
            {
                // Of the four cards the one within an eighth of a turn of the eye; the other three shrink to the foot.
                vec2 edge = normalize(aCard.xy);
                vec2 eye = normalize(cameraPosition.xz - position.xz + vec2(1e-4, 0.0));
                if (dot(eye, vec2(-edge.y, edge.x)) > 0.70710678) {
                    transformed += vec3(edge.x * aCorner.x, aCorner.y, edge.y * aCorner.x) * 0.001;
                }
            }`], ['map_fragment', `#include <map_fragment>
            {
                // The figure's own shape, in the world's axes: a tenth and a half more light on the side of the sun, as much less behind.
                vec3 own = texture2D(uPeopleNormals, vMapUv).xyz * 2.0 - 1.0;
                vec3 side = normalize(vec3(vCard.x, 0.0, vCard.y));
                vec3 shape = side * own.x * sign(vCard.z) + vec3(0.0, own.y, 0.0) + vec3(-side.z, 0.0, side.x) * own.z;
                diffuseColor.rgb *= vCard.w * 2.0 * (0.94 + 0.2 * dot(normalize(shape), uPeopleSun) + 0.1 * own.y);
            }`]],
    });

    return material;
}

/** The stands' tile: 20 seats and 20 rows, as facades.js paints and lays it. */
const SEATS = 20;
/** How long a metre of a sitting man is on the slope the tile lies on, against a metre of seats. */
const RAKE = 1.15;

/**
 * Paints the crowd of the stands anew with the same people, sitting, clapping
 * and standing, and gives it to every material that has facades.js's tile.
 */
function seatPeople(trackGroup, map) {
    const materials = new Set();
    trackGroup.traverse((object) => {
        for (const material of [object.material].flat()) {
            if (material?.map?.name === 'crowd-atlas') {
                materials.add(material);
            }
        }
    });
    if (materials.size === 0) {
        return;
    }
    const [{ map: old }] = materials;
    const texture = new THREE.CanvasTexture(paintStands(map.image));
    texture.wrapS = THREE.RepeatWrapping;
    texture.wrapT = THREE.RepeatWrapping;
    texture.colorSpace = THREE.SRGBColorSpace;
    texture.anisotropy = old.anisotropy;
    texture.name = 'crowd-atlas';
    for (const material of materials) {
        material.map = texture;
        // The figures are kept dark for the roadside: here they show as light as the painted crowd did.
        material.color.setRGB(...COOL).multiplyScalar(CARDS.standsGain);
    }
    old.dispose();
}

/** @returns {HTMLCanvasElement} 1024² */
function paintStands(image) {
    const size = 1024;
    const cell = size / SEATS;
    const canvas = document.createElement('canvas');
    canvas.width = size;
    canvas.height = size;
    const ctx = canvas.getContext('2d');
    const wide = size / (SEATS * 0.55) / CARDS.ppm;
    const last = [];
    for (let r = 0; r < SEATS + 3; r++) {
        // The heads of the first rows reach over the tile's lower edge: they are painted there once more.
        const y = r * cell;
        const row = r % SEATS;
        ctx.fillStyle = row % 2 ? '#30343b' : '#2d3138';
        ctx.fillRect(0, y, size, cell);
        ctx.fillStyle = '#50545b';
        ctx.fillRect(0, y + cell * 0.86, size, cell * 0.14);
        for (let s = 0; s < SEATS; s++) {
            const seed = row * 131 + s * 17;
            const x = (s + 0.5 + 0.22 * (hashNoise(seed * 3.3) - 0.5)) * cell;
            ctx.fillStyle = '#373c44';
            ctx.fillRect((s + 0.14) * cell, y + cell * 0.2, cell * 0.72, cell * 0.5);
            if (hashNoise(seed * 1.31) > 0.88) {
                last[s] = -1;
                continue;
            }
            let pick = 0;
            for (let k = 0; k < 6; k++) {
                pick = Math.floor(hashNoise(seed * 1.37 + k * 5.1) * CARDS.seats.length);
                // An arm in the air or a phone in one of eight; nobody beside or before his double.
                if ((pick < CARDS.calm || hashNoise(seed * 2.9) < 0.3) && ![last[s - 1], last[s], last[s + 1], last[s - 2]].includes(pick)) {
                    break;
                }
            }
            last[s] = pick;
            const [cx, cy, w, h, foot] = CARDS.seats[pick];
            const tall = (0.96 + 0.1 * hashNoise(seed * 4.7)) * wide;
            const mirrored = hashNoise(seed * 6.1) < 0.5;
            for (const wrap of x < 2 * cell ? [0, size] : x > size - 2 * cell ? [0, -size] : [0]) {
                ctx.save();
                ctx.translate(x + wrap, y + cell * 0.9);
                ctx.scale(mirrored ? -tall : tall, tall * RAKE);
                ctx.drawImage(image, cx, cy, w, h, -foot, -h, w, h);
                ctx.restore();
            }
        }
    }

    return canvas;
}
