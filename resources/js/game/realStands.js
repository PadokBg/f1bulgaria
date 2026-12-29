/**
 * Real grandstands (the city trial, round 3): rows of seats on steps, people
 * whose heads stand out against the row behind, a roof on steel, boards along
 * the front, scaffold and tarpaulin behind, in place of mesh.js's painted
 * slabs. A lazy chunk of the desktop's High and Ultra, on every circuit.
 *
 * The stands keep their places and their heights: the outlines of the map
 * (`landmarks.grandstands`) and the sections of the start straight and the
 * corners (grandstandPlacements); what the television sees over or past stays
 * so: nothing of theirs is higher or nearer to the road than the plain ones. What mesh.js built stays in the scene,
 * unseen; its fences and boards stay in sight. The street circuits have none:
 * theirs are the temporary ones of cityPlaces.js, open, on scaffold.
 *
 * A row of people is one quad with 32 m of seated figures on it. Seats and
 * heads pass far faster than 30 times a second beside the car, but their
 * shirts come in groups, white beside dark, and those beat: where a stand
 * runs through the picture that fast, every shirt keeps its hue and gives up
 * its own brightness for the crowd's (CALM). What comes back every few metres
 * (posts, scaffold bays) stands behind the people or over them, in one dark
 * tone.
 *
 * Deterministic (hashNoise); visual only.
 */

import * as THREE from 'three';
import { hashNoise } from './decor.js';
import { applyPatch } from './materialPatch.js';
import { outlineSpan, standHeight } from './facades.js';
import { SECTION as STREET, standSections } from './cityPlaces.js';
import { GRANDSTAND, grandstandPlacements, roadAhead } from './mesh.js';
import { motionOf } from './pictureMotion.js';

const ROOT = '/game-textures/city';

/** Metres: depth of a row, the climb from one to the next, a board's height, the gap under a roof, how much the roof rises towards the road, people's cards. */
const ROW = Object.freeze({ deep: 0.8, climb: [0.28, 0.52], board: 1.05, roof: 2.4, lift: 0.7, card: 1.5 });

/** What stands over the last row: the roof with its edge, or the rail behind it. The front stands so far behind the plain one's, for its board. */
const OVER = Object.freeze({ roofed: ROW.roof + ROW.lift + 0.32, open: 1.4, front: 0.2 });

/** Metres of the lap in one draw. */
const STRETCH = 900;

/** Share of the sun's light that comes back from the ground. */
const BOUNCE = 0.3;

/**
 * Where the crowd's brightness goes over to its mean: a group of shirts is about so many metres wide; from and to so many of them a
 * second and so many degrees of the picture each; `mean`, `seat`: the pictures' own, linear; `least` always, from `still` metres a second on.
 */
const CALM = Object.freeze({ group: 4, beats: [1, 3], degrees: [1, 3], mean: 0.175, seat: 0.392, least: 0.6, still: [0.4, 2], most: 0.95 });

/** Metres by which the front of a section reaches over the next one. */
const SEAM = 0.9;

/** Tones, linear multipliers of the pictures. */
const TONE = Object.freeze({
    // As light as the people on them: from the helicopter a stand is a field of small spots, and white ones beat.
    seat: [[0.25, 0.31, 0.46], [0.4, 0.39, 0.365], [0.46, 0.185, 0.165]],
    step: [0.42, 0.42, 0.435],
    board: [0.15, 0.19, 0.29],
    // Not white: under a television camera that pans it beats with the dark between two sections.
    cloth: [0.42, 0.43, 0.44],
    steel: [0.34, 0.35, 0.37],
    roof: [0.42, 0.44, 0.47],
    under: [0.12, 0.125, 0.135],
});

/**
 * @param {'full'|'small'} [size]  small: half as wide and high, without what no stand wears
 * @returns {Promise<{index: object, street: ImageBitmap, crowd: ImageBitmap}>}
 */
export async function loadStands(size = 'full') {
    const read = async (file) => {
        const response = await fetch(`${ROOT}/${file}`);
        if (!response.ok) {
            throw new Error(`realStands: ${file} answered ${response.status}`);
        }

        return response;
    };
    const picture = async (file) => createImageBitmap(await (await read(file)).blob(), { premultiplyAlpha: 'none', colorSpaceConversion: 'none' });
    const [index, street, crowd] = await Promise.all([read('street.json').then((r) => r.json()), ...['street', 'crowd'].map((name) => picture(`${name}${size === 'small' ? '-s' : ''}.webp`))]);

    return { index, street, crowd };
}

/** Quads of one picture: position, normal, uv, colour. */
class Sheet {
    constructor() {
        this.count = 0;
        this.position = [];
        this.normal = [];
        this.uv = [];
        this.colour = [];
        this.index = [];
    }

    /** Corners a, b (the foot, left to right for who looks at it), c, d (the top, right to left). */
    quad([a, b, c, d], n, [u0, u1, v0, v1], low, high = low) {
        const at = this.count;
        for (const [p, u, v, tone] of [[a, u0, v0, low], [b, u1, v0, low], [c, u1, v1, high], [d, u0, v1, high]]) {
            this.position.push(p[0], p[1], p[2]);
            this.normal.push(n[0], n[1], n[2]);
            this.uv.push(u, v);
            this.colour.push(tone[0], tone[1], tone[2]);
        }
        // Both sides are drawn, and the front is the side the normal points to.
        const [ux, uy, uz] = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
        const [vx, vy, vz] = [c[0] - a[0], c[1] - a[1], c[2] - a[2]];
        if ((uy * vz - uz * vy) * n[0] + (uz * vx - ux * vz) * n[1] + (ux * vy - uy * vx) * n[2] > 0) {
            this.index.push(at, at + 1, at + 2, at, at + 2, at + 3);
        } else {
            this.index.push(at, at + 2, at + 1, at, at + 3, at + 2);
        }
        this.count += 4;
    }

    build() {
        const geometry = new THREE.BufferGeometry();
        geometry.setAttribute('position', new THREE.BufferAttribute(new Float32Array(this.position), 3));
        geometry.setAttribute('normal', new THREE.BufferAttribute(new Float32Array(this.normal), 3));
        geometry.setAttribute('uv', new THREE.BufferAttribute(new Float32Array(this.uv), 2));
        geometry.setAttribute('color', new THREE.BufferAttribute(new Float32Array(this.colour), 3));
        geometry.setIndex(new THREE.BufferAttribute(this.count > 65535 ? new Uint32Array(this.index) : new Uint16Array(this.index), 1));
        geometry.computeBoundingSphere();

        return geometry;
    }
}

const times = (tone, k) => [tone[0] * k, tone[1] * k, tone[2] * k];

/**
 * @param {object} options
 * @param {THREE.Group} options.trackGroup
 * @param {import('./track.js').Track} options.track
 * @param {import('./circuits.js').CircuitStyle} options.circuit
 * @param {Awaited<ReturnType<typeof loadStands>>} options.files
 * @param {number} [options.maxAniso]
 * @param {number} [options.bare]  The exposure of a desktop's picture that nothing blurs (Low, „Авто“ after two steps down), 0 for every other
 * @returns {Generator<void, THREE.Group>}
 */
export function* standTasks({ trackGroup, track, circuit, files, maxAniso = 4, bare = 0 }) {
    const { sampler, pitRange } = trackGroup.userData;
    const parts = Math.max(1, Math.round((track.count * track.spacing) / STRETCH));
    const sheets = new Map();
    const at = (x, z) => {
        let best = Infinity;
        let row = 0;
        for (let i = 0; i < track.count; i += 4) {
            const d = (track.xs[i] - x) ** 2 + (track.zs[i] - z) ** 2;
            if (d < best) {
                best = d;
                row = i;
            }
        }
        const id = Math.min(parts - 1, Math.floor((row / track.count) * parts));
        if (!sheets.has(id)) {
            sheets.set(id, { frame: new Sheet(), crowd: new Sheet() });
        }

        return sheets.get(id);
    };
    const kit = { strips: files.index.strips, seats: circuit.standSeats };
    const old = [];
    trackGroup.traverse((child) => {
        if (child.userData.plainStands) {
            old.push(child);
        }
    });
    let stands = 0;
    if (old.some((child) => child.userData.plainStands === 'map')) {
        const rings = track.landmarks?.grandstands ?? [];
        const kept = new Set(old.find((child) => child.userData.plainStands === 'map').userData.stood);
        for (const [r, ring] of rings.entries()) {
            if (!kept.has(r)) {
                continue;
            }
            const [, depth, area] = outlineSpan(ring);
            const height = standHeight(ring, r);
            const centre = [ring.reduce((s, p) => s + p[0], 0) / ring.length, ring.reduce((s, p) => s + p[1], 0) / ring.length];
            const base = sampler.heightAt(...centre) - 0.4;
            const sheet = at(...centre);
            const outward = Math.sign(area);
            ring.forEach(([ax, az], j) => {
                const [bx, bz] = ring[(j + 1) % ring.length];
                const len = Math.hypot(bx - ax, bz - az);
                const n = [(outward * (bz - az)) / len, (outward * (ax - bx)) / len];
                if (len < 6 || roadAhead(track, (ax + bx) / 2, (az + bz) / 2, n[0], n[1]) === Infinity) {
                    return;
                }
                const full = Math.max(3.2, depth * 0.94);
                const roofed = height > 9;
                const foot = Math.min(sampler.drawnHeightAt(ax, az), sampler.drawnHeightAt(bx, bz), base) - 0.6;
                const pieces = roomBehind(ring, [ax, az], [bx, bz], n, len, full);
                pieces.forEach(([u0, u1, deep], k) => {
                    const at = (u) => [ax + ((bx - ax) * u) / len, az + ((bz - az) * u) / len];
                    const limit = height + (roofed ? 0.4 : 0);
                    const low = height * 0.26;
                    const over = roofed ? OVER.roofed : OVER.open;
                    // Rows climb everywhere alike: where the outline leaves less room the stand ends lower.
                    const beside = (other) => other !== undefined && Math.abs(other[2] - deep) < 0.5;
                    raiseStand(sampler, sheet, kit, {
                        a: at(u0), b: at(u1), n, base, low, limit, top: low + ((limit - over - low) * deep) / full, deep, roofed: roofed && deep > 6, seed: r * 13 + j + k * 0.31, foot,
                        inner: [beside(pieces[k - 1]), beside(pieces[k + 1])],
                    });
                });
                stands++;
            });
            yield;
        }
    }
    if (old.some((child) => child.userData.plainStands === 'start')) {
        const { depth: DEPTH, height: HEIGHT, section: SECTION, drop: DROP } = GRANDSTAND;
        const { xs, ys, zs, nx, nz, count, spacing } = track;
        const step = Math.max(1, Math.round(SECTION / spacing));
        // On the pits' side of their straight, up to the garages' back.
        const inPits = (x, z) => {
            for (let row = pitRange.from; row < pitRange.to; row++) {
                const i = ((row % count) + count) % count;
                const out = ((x - xs[i]) * nx[i] + (z - zs[i]) * nz[i]) * pitRange.sign;
                if (Math.hypot(x - xs[i], z - zs[i]) < 34 && out > 6) {
                    return true;
                }
            }

            return false;
        };
        for (const placement of grandstandPlacements(track, circuit, pitRange)) {
            const { sign, gap } = placement;
            for (let s = 0; s < placement.sections; s++) {
                const row = placement.startRow + s * step;
                const i = ((row % count) + count) % count;
                const off = sign * (track.halfWidths[i] + gap);
                const mid = [xs[i] + nx[i] * off, zs[i] + nz[i] * off];
                const n = [-sign * nx[i], -sign * nz[i]];
                // Zandvoort's last corner puts one across the pit lane.
                if (inPits(mid[0] - n[0] * (DEPTH / 2), mid[1] - n[1] * (DEPTH / 2))) {
                    continue;
                }
                const half = (step * spacing) / 2;
                // Right of who looks at it: up x n.
                const t = [n[1], -n[0]];
                const ground = Math.min(ys[i], sampler.heightAt(mid[0] - n[0] * (DEPTH / 2), mid[1] - n[1] * (DEPTH / 2))) - 0.3;
                raiseStand(sampler, at(...mid), kit, {
                    a: [mid[0] - t[0] * half, mid[1] - t[1] * half], b: [mid[0] + t[0] * half, mid[1] + t[1] * half], n,
                    base: ground, low: HEIGHT * (1 - DROP), limit: HEIGHT + 0.6, deep: DEPTH * 0.92, roofed: true, seed: 500 + placement.startRow + s,
                    foot: ground - 1, inner: [s > 0, s < placement.sections - 1],
                });
                stands++;
            }
            yield;
        }
    }

    for (const { a, b, n, row, rows, deep, inner, seed, ring, road, back } of standSections(track)) {
        const middle = [(ring[0][0] + ring[2][0]) / 2, (ring[0][1] + ring[2][1]) / 2];
        const top = STREET.low + rows * STREET.climb;
        raiseStand(sampler, at(...middle), kit, {
            a, b, n, base: road, low: STREET.low, top, deep, roofed: false, seed, inner, plainBack: back,
            foot: Math.min(...ring.map(([x, z]) => sampler.drawnHeightAt(x, z))) - 0.4,
        });
        // For the TV director's posts and the crowd's sound: a stand like the others.
        const [cx, cz] = middle;
        trackGroup.userData.grandstandBounds?.push({ cx, cz, radius: Math.hypot(ring[0][0] - cx, ring[0][1] - cz), top: road + top + 1, index: row, ring });
        stands++;
        yield;
    }

    const motion = motionOf(trackGroup);
    const material = (image, people, extra) => {
        const map = new THREE.Texture(image);
        map.flipY = false;
        map.colorSpace = THREE.SRGBColorSpace;
        map.wrapS = THREE.RepeatWrapping;
        map.anisotropy = Math.min(8, maxAniso);
        map.needsUpdate = true;

        const dim = people && bare > 0;
        const look = new THREE.MeshStandardMaterial({ map, vertexColors: true, roughness: 0.85, metalness: 0, alphaTest: 0.5, side: THREE.DoubleSide, ...extra });

        // The shaded side has the light that the sunny ground throws back, as the houses have (cityMaterial.js).
        return applyPatch(look, {
            name: people ? 'real-stands-people' : 'real-stands',
            ...calmCrowd(motion, dim),
            replace: [['map_fragment', calmMap(people ? CALM_PEOPLE + (dim ? BARE_FLIGHT : '') : wholeStrips(files.index.strips) + calmSeats(files.index.strips.seats))], ['lights_fragment_end', `#include <lights_fragment_end>
	#if NUM_DIR_LIGHTS > 0
		reflectedLight.indirectDiffuse += diffuseColor.rgb * directionalLights[ 0 ].color * ( ${(circuit.atmosphere?.night ? 0.3 : BOUNCE).toFixed(2)} * RECIPROCAL_PI );
	#endif${dim ? bareLight((0.12 / bare).toFixed(4)) : ''}`]],
        });
    };
    const frame = material(files.street, false);
    const people = material(files.crowd, true, { roughness: 1 });
    const group = new THREE.Group();
    group.name = 'real-stands';
    for (const { frame: f, crowd } of sheets.values()) {
        for (const [sheet, look] of [[f, frame], [crowd, people]]) {
            if (sheet.count > 0) {
                const mesh = new THREE.Mesh(sheet.build(), look);
                mesh.name = 'real-stands';
                mesh.receiveShadow = true;
                group.add(mesh);
            }
        }
        yield;
    }
    group.userData.stats = { stands, triangles: group.children.reduce((sum, mesh) => sum + mesh.geometry.index.count / 3, 0) };
    trackGroup.add(group);
    for (const child of old) {
        child.visible = false;
    }
    const { dispose } = trackGroup.userData;
    trackGroup.userData.dispose = () => {
        for (const mesh of group.children) {
            mesh.geometry.dispose();
        }
        for (const look of [frame, people]) {
            look.map.dispose();
            look.dispose();
        }
        files.street.close?.();
        files.crowd.close?.();
        group.removeFromParent();
        dispose?.();
    };

    return group;
}

/** What the crowd's shader needs to know of the picture's motion. */
function calmCrowd(motion, dim) {
    return {
        uniforms: { uStandMove: { value: motion.move }, uStandTurn: { value: motion.turn }, uStandLens: { value: motion.lens } },
        vertexHead: 'varying vec3 vStandAt;\nvarying vec3 vStandSide;',
        vertexMain: 'vStandAt = ( modelMatrix * vec4( transformed, 1.0 ) ).xyz;\nvStandSide = vec3( normal.z, 0.0, - normal.x );',
        fragmentHead: 'uniform vec3 uStandMove;\nuniform vec3 uStandTurn;\nuniform vec2 uStandLens;\nvarying vec3 vStandAt;\nvarying vec3 vStandSide;' + (dim ? '\nfloat standFlight;' : ''),
    };
}

/** As cityMaterial.js has it for houses: metres a second along the rows through this pixel, and the degrees one metre of them fills. */
const calmMap = (then) => `#include <map_fragment>
	{
		vec3 standRay = vStandAt - cameraPosition;
		float standFar = max( 0.5, length( standRay ) );
		// Level faces (steps, roofs) have no side: they stay as they are.
		vec3 standSide = vStandSide / max( 0.0001, length( vStandSide ) );
		vec3 standFace = vec3( - standSide.z, 0.0, standSide.x );
		vec3 standMove = uStandMove + cross( uStandTurn, standRay );
		float standInto = dot( standFace, standRay );
		standInto = ( standInto < 0.0 ? - 1.0 : 1.0 ) * max( abs( standInto ), 0.04 * standFar );
		float standSpeed = abs( dot( standSide, standMove - standRay * ( dot( standFace, standMove ) / standInto ) ) );
		float standDegrees = 57.3 * uStandLens.x * length( cross( standSide, standRay ) ) / ( standFar * standFar );
		float standCalm = smoothstep( ${CALM.beats[0].toFixed(1)}, ${CALM.beats[1].toFixed(1)}, standSpeed / ${CALM.group.toFixed(1)} ) * smoothstep( ${CALM.degrees[0].toFixed(1)}, ${CALM.degrees[1].toFixed(1)}, standDegrees * ${CALM.group.toFixed(1)} ) * ${CALM.most.toFixed(2)};
${then}
	}`;

/**
 * Every shirt keeps its hue; `least`: a part of it always, or a slow pan along a stand beats too. In flight the shade within one person
 * goes as well: through a long lens each is as large as a house beside the road.
 */
const CALM_PEOPLE = `		// The lying cards are for who looks from above; from the road they would be a line across every chest.
		if ( length( vStandSide ) < 0.3 && cameraPosition.y - vStandAt.y < 0.25 * standFar ) discard;
		// On the grid and in a still picture everybody has their own light.
		standCalm = max( ${CALM.least.toFixed(2)} * smoothstep( ${CALM.still[0].toFixed(1)}, ${CALM.still[1].toFixed(1)}, standSpeed ), standCalm );
		vec3 standSeen = mix( textureLod( map, vMapUv, 5.0 ).rgb, sampledDiffuseColor.rgb, 0.4 + 0.55 * standCalm );
		diffuseColor.rgb *= pow( ${CALM.mean.toFixed(3)} / max( 0.02, dot( standSeen, vec3( 0.2126, 0.7152, 0.0722 ) ) ), standCalm );
		// A dark red shirt at everybody's brightness is a salmon one, and a stand of them an orange wall: what gains light gives up colour.
		float standLight = dot( diffuseColor.rgb, vec3( 0.2126, 0.7152, 0.0722 ) );
		vec3 standHue = mix( vec3( standLight ), diffuseColor.rgb, mix( 0.95, 0.7, standCalm ) );
		standHue.r = min( standHue.r, 1.5 * max( standHue.g, standHue.b ) );
		diffuseColor.rgb = standHue * standLight / max( 0.02, dot( standHue, vec3( 0.2126, 0.7152, 0.0722 ) ) );`;

/**
 * Where nothing blurs the picture a crowd in the sun beats against the dark between the people and the wire before them. In flight it gives up
 * most of its light over 0.12 (as the screen gets it): whole at 40 m/s beside a stand some 30 m away, nothing on the grid and at its far end.
 */
const BARE_FLIGHT = `
		standFlight = 0.95 * smoothstep( 10.0, 40.0, standSpeed ) * smoothstep( 0.05, 0.75, standDegrees );`;
const bareLight = (over) => `
	vec3 standLit = reflectedLight.directDiffuse + reflectedLight.indirectDiffuse;
	reflectedLight.indirectDiffuse -= standLit * standFlight * 0.65 * ( 1.0 - ${over} / max( ${over}, dot( standLit, vec3( 0.2126, 0.7152, 0.0722 ) ) ) );`;

/** Strips without a hole: far away their small mips take in the empty rows beside them, and alphaTest cut holes into far stands. */
const wholeStrips = (strips) => `		if ( ${['step', 'seats', 'tarpaulin'].map((name) => `( vMapUv.y > ${strips[name][0].toFixed(5)} && vMapUv.y < ${strips[name][1].toFixed(5)} )`).join(' || ')} ) diffuseColor.a = 1.0;
`;

/** The seats, white shells over a dark step, go over to their strip's mean: from the helicopter whole rows of them pass. */
const calmSeats = ([top, foot]) => `		float standSeat = step( ${top.toFixed(5)}, vMapUv.y ) * step( vMapUv.y, ${foot.toFixed(5)} ) * standCalm;
		diffuseColor.rgb *= mix( 1.0, ${CALM.seat.toFixed(3)} / max( 0.02, dot( sampledDiffuseColor.rgb, vec3( 0.2126, 0.7152, 0.0722 ) ) ), standSeat );`;

/**
 * How deep a stand may be behind the side a to b of its outline: one piece
 * where the outline is about a rectangle, else pieces of some 16 m, each as
 * deep as there is room behind it. A piece without room for three rows falls
 * away.
 *
 * @returns {number[][]} [from, to, depth] along the side, metres
 */
function roomBehind(ring, a, b, n, len, full) {
    const inside = (x, z) => ring.reduce((odd, [ax, az], j) => {
        const [bx, bz] = ring[(j + 1) % ring.length];

        return az > z !== bz > z && x < ((bx - ax) * (z - az)) / (bz - az) + ax ? !odd : odd;
    }, false);
    const room = (u) => {
        const [x, z] = [a[0] + ((b[0] - a[0]) * u) / len, a[1] + ((b[1] - a[1]) * u) / len];
        let deep = 0.4;
        while (deep < full && inside(x - n[0] * deep, z - n[1] * deep)) {
            deep += 0.4;
        }

        return Math.min(full, deep);
    };
    const count = Math.max(1, Math.round(len / 16));
    const rooms = Array.from({ length: count }, (_, k) => Math.min(...[0.04, 0.5, 0.96].map((share) => room(((k + share) * len) / count))));
    if (Math.min(...rooms) > full * 0.8) {
        return [[0, len, full]];
    }

    return rooms.map((deep, k) => [(k * len) / count, ((k + 1) * len) / count, deep]).filter(([, , deep]) => deep >= 2.4);
}

/** How many rows a stand has, how far one stands over the one before it, and how high the last one may end. */
function rowsOf({ base, low, roofed, limit, top = limit - (roofed ? OVER.roofed : OVER.open), deep: whole }) {
    const deep = whole - OVER.front;
    const rise = top - low;
    const rows = Math.max(2, Math.min(Math.floor(deep / ROW.deep), Math.ceil(rise / ROW.climb[0])));

    return { rows, climb: Math.min(ROW.climb[1], rise / rows), cap: base + (limit === undefined ? top : limit - (roofed ? OVER.roofed : OVER.open)) };
}

/**
 * The height of every row: as they climb, but never under the land behind the
 * front, which may be a hill. A row that would stand over the plain stand's
 * top falls away with all behind it.
 *
 * @returns {{ ys: number[], raised: boolean }}
 */
function rowHeights(spec, sampler) {
    const { a, b, n, base, low } = spec;
    const { rows, climb, cap } = rowsOf(spec);
    const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
    const steps = Math.max(1, Math.ceil(len / 6));
    const ys = [];
    let raised = false;
    for (let k = 0; k < rows; k++) {
        const level = base + low + k * climb;
        let land = -Infinity;
        for (const back of [k * ROW.deep - 0.6, k * ROW.deep]) {
            const out = back + OVER.front;
            for (let s = 0; s <= steps; s++) {
                land = Math.max(land, sampler.drawnHeightAt(a[0] + ((b[0] - a[0]) * s) / steps - n[0] * out, a[1] + ((b[1] - a[1]) * s) / steps - n[1] * out));
            }
        }
        const y = Math.max(level, land + 0.1, ys[k - 1] ?? -Infinity);
        if (y > level + 1e-6) {
            raised = true;
            if (y + climb > cap + 1e-6) {
                break;
            }
        }
        ys.push(y);
    }

    return { ys, raised };
}

/** One straight stand on the land it stands on: where that comes through its rows, in pieces of some 16 m, each as high as its own ground asks for. */
function raiseStand(sampler, sheet, kit, spec) {
    const whole = rowHeights(spec, sampler);
    if (!whole.raised) {
        buildStand(sheet, kit, spec, whole.ys);

        return;
    }
    const { a, b, seed, inner = [false, false] } = spec;
    const count = Math.max(1, Math.round(Math.hypot(b[0] - a[0], b[1] - a[1]) / 16));
    const at = (k) => [a[0] + ((b[0] - a[0]) * k) / count, a[1] + ((b[1] - a[1]) * k) / count];
    const pieces = Array.from({ length: count }, (_, k) => {
        const piece = { ...spec, a: at(k), b: at(k + 1), seed: seed + k * 0.17 };

        return { piece, ys: rowHeights(piece, sampler).ys };
    });
    const alike = (ys, other) => other !== undefined && other.length === ys.length && ys.every((y, k) => Math.abs(y - other[k]) < 0.45);
    pieces.forEach(({ piece, ys }, k) => {
        if (ys.length >= 2) {
            buildStand(sheet, kit, { ...piece, inner: [k === 0 ? inner[0] : alike(ys, pieces[k - 1].ys), k === count - 1 ? inner[1] : alike(ys, pieces[k + 1].ys)] }, ys);
        }
    });
}

/**
 * One straight stand: its front between a and b (x, z), n towards the road;
 * its rows climb away from there, each at its height in `ys`. `limit`:
 * nothing of it stands higher over its base.
 */
function buildStand({ frame, crowd }, { strips, seats }, spec, ys) {
    const { a, b, n, roofed, deep: whole, seed, foot, inner = [false, false], plainBack = false } = spec;
    const { climb } = rowsOf(spec);
    const deep = whole - OVER.front;
    const rows = ys.length;
    const high = ys[rows - 1] + climb;
    /** Where the rows' slope changes: [row, height]. */
    const knots = [[0, ys[0]]];
    for (let k = 1; k <= rows; k++) {
        const [from, y] = knots[knots.length - 1];
        const next = ys[k + 1] ?? (k + 1 === rows ? high : undefined);
        const here = ys[k] ?? high;
        if (k === rows || Math.abs((here - y) / (k - from) - (next - here)) > 1e-4) {
            knots.push([k, here]);
        }
    }
    const slopes = knots.slice(1).map(([k, y], j) => [knots[j][0] * ROW.deep, knots[j][1], k * ROW.deep, y]);
    const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
    // l to r for someone on the road who looks at it.
    const flip = (b[0] - a[0]) * n[1] - (b[1] - a[1]) * n[0] < 0;
    const [l, r] = flip ? [b, a] : [a, b];
    const t = [(r[0] - l[0]) / len, (r[1] - l[1]) / len];
    const spot = (u, back, y) => [l[0] + t[0] * u - n[0] * (back + OVER.front), y, l[1] + t[1] * u - n[1] * (back + OVER.front)];
    const face = [n[0], 0, n[1]];
    const slant = [n[0] * 0.55, 0.83, n[1] * 0.55];
    // Nearly level, with a little of its side left: the crowd's calm asks along which way the row runs.
    const above = [n[0] * 0.1, 0.995, n[1] * 0.1];
    const strip = (name) => strips[name];
    const u0 = Math.floor(hashNoise(seed) * 32) / 32;
    const span = (metres) => [u0, u0 + metres / 16];
    const tone = TONE.seat[seats ?? Math.floor(hashNoise(Math.floor(seed / 7) + 3) * TONE.seat.length)];
    const [seatTop, seatFoot] = strip('seats');
    const [stepTop, stepFoot] = strip('step');
    const [poleTop, poleFoot] = strip('scaffold');
    const [clothTop, clothFoot] = strip('tarpaulin');
    const seatShare = (seatFoot - seatTop) / 0.9;
    const roofFrom = roofed ? Math.min(deep * 0.45, 5) : Infinity;
    const ceiling = high + ROW.roof;
    // How far the sky and the sun reach a row under the roof.
    const open = (back) => (back > roofFrom ? Math.max(0.42, 1 - (back - roofFrom) * 0.085) : 1);
    // Between the blocks of seats an aisle, 1.2 m wide, every 16 m.
    const blocks = [];
    let begin = 0;
    for (let u = 7 + hashNoise(seed + 5) * 2; u < len - 2; u += 16) {
        blocks.push([begin, u]);
        begin = u + 1.2;
    }
    blocks.push([begin, len]);
    for (let k = 0; k < rows; k++) {
        const back = k * ROW.deep;
        const y = ys[k];
        const light = open(back);
        // The step with its seats, then the floor behind them.
        frame.quad([spot(0, back, y), spot(len, back, y), spot(len, back + 0.12, y + 0.9), spot(0, back + 0.12, y + 0.9)], [n[0] * 0.8, 0.6, n[1] * 0.8], [...span(len), seatFoot, seatFoot - 0.9 * seatShare], times(tone, light * 0.95), times(tone, light));
        frame.quad([spot(0, back - ROW.deep + 0.12, y), spot(len, back - ROW.deep + 0.12, y), spot(len, back, y), spot(0, back, y)], [0, 1, 0], [...span(len), stepFoot, stepTop], times(TONE.step, light * 0.7));
        const below = (ys[k - 1] ?? y) + 0.9;
        if (y > below) {
            frame.quad([spot(0, back - ROW.deep + 0.12, below), spot(len, back - ROW.deep + 0.12, below), spot(len, back - ROW.deep + 0.12, y), spot(0, back - ROW.deep + 0.12, y)], face, [...span(len), stepFoot, stepTop], times(TONE.step, light * 0.7));
        }
        // People in the seats: heads against the row behind.
        const line = Math.floor(hashNoise(seed * 3.1 + k * 1.7) * 4);
        const shift = hashNoise(seed * 1.3 + k * 2.9);
        const gain = 1.3 * light;
        for (const [p, q] of blocks) {
            crowd.quad([spot(p, back - 0.05, y + 0.28), spot(q, back - 0.05, y + 0.28), spot(q, back + 0.12, y + 0.28 + ROW.card), spot(p, back + 0.12, y + 0.28 + ROW.card)], slant, [shift + p / 32, shift + q / 32, (line + 1) / 4 - 0.002, line / 4 + 0.004], [gain * 0.72, gain * 0.72, gain * 0.74], [gain, gain, gain]);
            // The same people from above: heads and shoulders on a card that lies in their laps.
            crowd.quad([spot(p, back - 0.42, y + 0.98), spot(q, back - 0.42, y + 0.98), spot(q, back + 0.1, y + 1.12), spot(p, back + 0.1, y + 1.12)], above, [shift + p / 32, shift + q / 32, (line + 0.35) / 4, line / 4 + 0.004], times([1, 1, 1], gain * 0.9), times([1, 1, 1], gain * 0.9));
        }
    }
    const back = rows * ROW.deep;
    // The front: a wall in cloth, a board along its upper edge.
    // Round a bend a slit would open between two sections: cloth and board reach over it.
    const [p0, p1] = [inner[0] ? -SEAM : 0, inner[1] ? len + SEAM : len];
    frame.quad([spot(p0, -0.1, foot), spot(p1, -0.1, foot), spot(p1, -0.1, ys[0] + 0.05), spot(p0, -0.1, ys[0] + 0.05)], face, [...span(len), clothFoot, clothTop], times(TONE.cloth, 0.55), TONE.cloth);
    frame.quad([spot(p0, -0.16, ys[0] - 0.1), spot(p1, -0.16, ys[0] - 0.1), spot(p1, -0.16, ys[0] - 0.1 + ROW.board), spot(p0, -0.16, ys[0] - 0.1 + ROW.board)], face, [...span(len), clothFoot - 0.004, clothTop + 0.004], TONE.board);
    // The sides: cloth up to the steps. The back: scaffold before cloth.
    const wall = [-n[0], 0, -n[1]];
    [0, len].forEach((u, side) => {
        if (inner[flip ? 1 - side : side]) {
            return;
        }
        const out = side === 0 ? [-t[0], 0, -t[1]] : [t[0], 0, t[1]];
        for (const [from, y0, to, y1] of slopes) {
            frame.quad([spot(u, from, foot), spot(u, to, foot), spot(u, to, y1 + 0.9), spot(u, from, y0 + 0.9)], out, [from / 16, to / 16, clothFoot, clothTop], times(TONE.cloth, 0.6), times(TONE.cloth, 0.95));
        }
        // Its scaffold, bay by bay as high as the rows over it.
        for (let from = 0.4; from + 2 <= back; from += 2) {
            const p = [l[0] + t[0] * u + out[0] * 0.5, l[1] + t[1] * u + out[2] * 0.5];
            const place = (d, y) => [p[0] - n[0] * (d + OVER.front), y, p[1] - n[1] * (d + OVER.front)];
            for (let y = foot; y + 1.4 < ys[0] + (from / back) * (high - ys[0]); y += 2) {
                frame.quad([place(from, y), place(from + 2, y), place(from + 2, y + 2), place(from, y + 2)], out, [from / 16, (from + 2) / 16, poleFoot, poleTop], [0.8, 0.8, 0.8]);
            }
        }
    });
    frame.quad([spot(len, back, foot), spot(0, back, foot), spot(0, back, high + 1), spot(len, back, high + 1)], wall, [...span(len), clothFoot, clothTop], times(TONE.cloth, 0.6), times(TONE.cloth, 0.95));
    // Where cars pass behind the stand its poles would come by one after the other: cloth alone.
    for (let y = foot; y < high && !plainBack; y += 2) {
        const up = Math.min(2, high + 1 - y);
        frame.quad([spot(len, back + 0.9, y), spot(0, back + 0.9, y), spot(0, back + 0.9, y + up), spot(len, back + 0.9, y + up)], wall, [...span(len), poleFoot, poleFoot + ((poleTop - poleFoot) * up) / 2], [0.8, 0.8, 0.8]);
    }
    // Aisles: steps from the front to the last row, laid over the seats.
    for (const [, u] of blocks.slice(0, -1)) {
        for (const [from, y0, to, y1] of slopes) {
            frame.quad([spot(u, from - 0.02, y0 + 0.35), spot(u + 1.2, from - 0.02, y0 + 0.35), spot(u + 1.2, to, y1 + 0.35), spot(u, to, y1 + 0.35)], slant, [u0, u0 + 1.2 / 16, stepFoot, stepTop], TONE.step);
        }
    }
    if (!roofed) {
        return;
    }
    // The roof: a slab that climbs towards the road, a girder along its edge, a tie at every ten metres.
    const [beamTop, beamFoot] = strip('truss');
    const { lift } = ROW;
    const plate = [clothFoot - 0.03, clothTop + 0.03];
    const edge = roofFrom - 0.6;
    frame.quad([spot(0, edge, ceiling + lift + 0.25), spot(len, edge, ceiling + lift + 0.25), spot(len, back + 0.6, ceiling + 0.25), spot(0, back + 0.6, ceiling + 0.25)], [0, 1, 0], [...span(len), ...plate], TONE.roof);
    frame.quad([spot(0, edge, ceiling + lift), spot(len, edge, ceiling + lift), spot(len, back + 0.6, ceiling), spot(0, back + 0.6, ceiling)], [0, -1, 0], [...span(len), ...plate], TONE.under);
    frame.quad([spot(0, edge, ceiling + lift - 0.05), spot(len, edge, ceiling + lift - 0.05), spot(len, edge, ceiling + lift + 0.32), spot(0, edge, ceiling + lift + 0.32)], face, [...span(len), clothFoot - 0.01, clothTop + 0.01], TONE.roof);
    frame.quad([spot(0, edge + 0.5, ceiling + lift - 0.95), spot(len, edge + 0.5, ceiling + lift - 0.95), spot(len, edge + 0.5, ceiling + lift), spot(0, edge + 0.5, ceiling + lift)], face, [...span(len), beamFoot, beamTop], TONE.steel);
    const posts = Math.max(1, Math.round(len / 9.5));
    const white = [(clothTop + clothFoot) / 2, (clothTop + clothFoot) / 2 - 0.002];
    for (let p = 0; p <= posts; p++) {
        const u = Math.min(len - 0.2, Math.max(0.2, (len * p) / posts));
        frame.quad([spot(u - 0.13, back - 0.2, high), spot(u + 0.13, back - 0.2, high), spot(u + 0.13, back - 0.2, ceiling + 0.1), spot(u - 0.13, back - 0.2, ceiling + 0.1)], face, [0.02, 0.03, ...white], times(TONE.steel, 0.6));
        // Seen from the side: the arm that holds the roof.
        frame.quad([spot(u, back - 0.2, high + 1.2), spot(u, back - 0.2, high + 0.9), spot(u, edge + 1, ceiling + lift - 0.55), spot(u, edge + 1, ceiling + lift - 0.25)], [t[0], 0, t[1]], [0.02, 0.03, ...white], times(TONE.steel, 0.6));
    }
}
