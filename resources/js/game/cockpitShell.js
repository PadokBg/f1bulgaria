import * as THREE from 'three';
import { mergeGeometries, toCreasedNormals } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { CARBON_HUE, PALETTE, createCockpitMaterials, shade, tubShade } from './cockpitMaterials.js';
import { COCKPIT_FLOOR_Y, COCKPIT_OPENING, DESIGN_EYE_BODY } from './cockpitFraming.js';

/**
 * Early-Z pre-mask switch. The mask is one depth-only draw that lets the GPU
 * skip every world fragment under the tub (see createCockpitShell). Set it to
 * false, or pass `depthMask: false`, to drop the mask and keep the rest.
 */
export const COCKPIT_DEPTH_MASK = true;

/** renderOrder of the depth-only pre-mask: ahead of every opaque draw. */
export const DEPTH_MASK_ORDER = -1000;

/** Body frame → cockpit space (the design eye at the origin, looking down -Z). */
export const BODY_TO_COCKPIT = Object.freeze(new THREE.Matrix4().set(
    -1, 0, 0, DESIGN_EYE_BODY.x,
    0, 1, 0, -DESIGN_EYE_BODY.y,
    0, 0, -1, DESIGN_EYE_BODY.z,
    0, 0, 0, 1,
));

const TRIM = Object.freeze({ profile: 'trim' });
const UP = Object.freeze(new THREE.Vector3(0, 1, 0));

/**
 * The shell is laid out round the design eye: every station along the car
 * (pads, bead, mask) and the tub's interior point are eye-relative, so they
 * stay in register with the helmet, which hangs from the same eye.
 */
const EYE_Z = DESIGN_EYE_BODY.z;

/** Tub floor in the body frame: the P26 seat pan (extras.cockpit.floorY, 0.40 m, 0.26 m under the design eye). */
const FLOOR_Y = COCKPIT_FLOOR_Y;
/**
 * The walls lean in towards the floor (12% of the edge's half-width) and the
 * bulkhead's foot comes 3 cm towards the driver. The tub is then a convex
 * well under the edge: from any eye above the opening every point of it is
 * seen through the opening, never under the coaming, where this depth-less
 * overlay would paint over the bodywork.
 */
const WALL_TAPER = 0.12;
const BULKHEAD_LEAN = 0.03;
/** Bulge along the inward normal; it vanishes on every boundary. */
const BULKHEAD_BULGE = 0.025;
const SIDE_BULGE = -0.01;
const FLOOR_BULGE = -0.01;
/**
 * Twill tile repeats per metre along the surface: 16 tows per tile at 3K
 * 2x2 twill's ~2 mm, an ~8 mm pattern repeat.
 */
const WEAVE_SCALE = 31.25;
/** A point inside the tub (12 cm under the design eye, 10 cm ahead): normals face it, the driver's side. */
const TUB_INTERIOR = Object.freeze(new THREE.Vector3(0, DESIGN_EYE_BODY.y - 0.12, EYE_Z + 0.1));

/**
 * Where the pads' faces towards the driver sit, |x| in the body frame (car
 * spec §6.2): the P26 head pads leave the helmet (half-width 0.106) 3 cm each
 * side. The pillowed face's mean plane: its flat edges 1.5 mm outboard, its
 * crest 1.5 mm inboard.
 */
const PAD_FACE_X = 0.136;
/** Pillow of the pad's face (m): it bulges this much at mid-height. */
const PAD_PILLOW = 0.003;
/** Gap between the edge and the pad's wall side (m), as sidePad lays the roll out. */
const PAD_WALL_GAP = 0.0005;
/** The opening's half-width beside the helmet, where the pads hang. */
const PAD_EDGE_X = COCKPIT_OPENING.reduce((widest, point) => (point[2] <= EYE_Z + 0.09 ? Math.max(widest, point[0]) : widest), 0);

/**
 * Side head pads (body frame metres): a pillowed roll tucked `drop` under
 * each side edge, `width` into the opening (so its face sits at PAD_FACE_X)
 * and `height` deep, running beside the helmet from 5 cm behind the design
 * eye to 9 cm ahead of it (`toZ`), its front end rounding off over `nose`.
 * Along the P26 rim the edge climbs the headrest's ramp aft of the eye, and
 * the pads' tops follow it.
 *
 * `toZ` keeps them beside the helmet, as in Driver's Eye footage: under the
 * P26's low rim the resting eye never sees them (16:9, 16:10, 4:3 and
 * 2.17:1, up to the slider's 105°); only the head turned at the slider's wide
 * end brings one into its lower corner (~4% of it at 105°). The framing
 * selftest pins the corner shares.
 */
export const SIDE_PAD = Object.freeze({
    fromZ: EYE_Z - 0.05,
    toZ: EYE_Z + 0.09,
    width: PAD_EDGE_X - PAD_FACE_X - PAD_WALL_GAP - PAD_PILLOW / 2,
    height: 0.06,
    drop: 0.0015,
    radius: 0.008,
    pillow: PAD_PILLOW,
    nose: 0.04,
});
const WELT_RADIUS = 0.0022;
/**
 * The pad's two finishes: the top is the cover in the P26 trim's graphite
 * (padok_trim #24262B, the GLB's own bead and pads), satin like the rim
 * trim it is drawn with; the face towards the driver is a matte laminate in
 * the carbon hue, the darkest that still reads apart from the tub's twill
 * (0.18) and keeps the pads above the cockpit's lifted-darks floor
 * (cockpit-lighting-selftest: p10 ≥ 0.06 before tone mapping by day). A dark
 * seam of this width runs between them, drawn with the trim like the welt,
 * centred this far round the top inner corner from the face (0 = the face's
 * normal, 90° = straight up).
 */
const PAD_TOP_COLOUR = 0x24262b;
/**
 * Linear luminance of the pad face's albedo, before the contact shade sidePad
 * bakes into its colours. Exported for lighting checks that estimate the
 * pads' unshaded brightness (the face is no longer PALETTE.shell.rail).
 */
export const PAD_FACE_LUMINANCE = 0.12;
const PAD_SEAM_WIDTH = 0.0012;
const PAD_SEAM_ANGLE = THREE.MathUtils.degToRad(40);
/**
 * The coaming bead's crown, its two highest profile points (1.4 and 1.8 mm
 * above the edge; the next is 0.9), is lifted in albedo so the rolled lip
 * catches a thin sky streak.
 */
const BEAD_CROWN_RISE = 0.00115;
const BEAD_CROWN_LIFT = 1.35;

/**
 * Coaming bead, (inward, up) metres from the edge: a dark rolled lip that
 * wraps the edge and covers the livery's ragged border on the chamfer. It
 * rises 1.8 mm and reaches 6 mm onto the coaming, never further.
 */
const BEAD_PROFILE = Object.freeze([
    [0.0025, -0.0026], [0.0022, -0.0004], [0.0008, 0.0014],
    [-0.0016, 0.0018], [-0.0042, 0.0009], [-0.006, -0.0002],
]);
/**
 * The bead only runs along the coaming, ahead of this station: 6 cm ahead of
 * the design eye, where the edge has come down the headrest's ramp and where
 * the car's own bead (the onboard-hidden cockpit_bead, to FIA X 1470) ends
 * too. From the resting eye the edge first shows 8 cm ahead of the design
 * eye at the slider's widest 105° (15 cm at the broadcast 75°); only with the
 * head turned and lowered there does the car's own rim show over the last
 * 3 cm before the bead. A bead swept up the ramp would leave the edge by
 * more than its rise between stations. The R1 framing run's shell shim
 * started it 4 cm further aft (EYE_Z + 0.02, still on the ramp); the rays
 * that now pass the bead's end onto the car's own rim are the 'opening'
 * readout of cockpit-framing-selftest.
 */
const BEAD_FROM_Z = EYE_Z + 0.06;
const BEAD_STATIONS = 40;

/**
 * Early-Z lid: inset inside the edge and only ahead of the eye, from where
 * the edge has come down the headrest's ramp to the front bulkhead, over the
 * P26's 850 mm opening (cockpit-framing-selftest: it covers most of the tub
 * looking ahead and never reaches past it).
 */
const MASK_INSET = 0.012;
const MASK_DROP = 0.006;
const MASK_FROM_Z = EYE_Z + 0.06;
const MASK_POINTS = 28;
/** The mask slides to this multiple of the live near plane. */
const MASK_NEAR_FACTOR = 1.1;

/**
 * Per tier. `padCorner` segments round each of the pad's two driver-side
 * corners (the wall-side ones, pressed against the wall under the edge, take
 * one); the pads are 14 cm long now, so `padSteps` puts a step every 9 mm
 * (desktop) and the nose reads round when it does show.
 */
const TIERS = Object.freeze({
    desktop: Object.freeze({
        columns: 44, rows: 6, floorStride: 2, floorSubdivisions: 2,
        padSteps: 16, padCorner: 4, beadSteps: 40, weltSegments: 12, weltRadial: 5,
    }),
    lowPower: Object.freeze({
        columns: 22, rows: 3, floorStride: 1, floorSubdivisions: 1,
        padSteps: 10, padCorner: 2, beadSteps: 28, weltSegments: 6, weltRadial: 4,
    }),
});
/** Stations along each pad's edge, resampled so both tiers end exactly at SIDE_PAD.toZ. */
const PAD_STATIONS = 16;

/**
 * Camera-space tub lining for the lifted onboard eye. It hangs from the
 * inner edge of the P26 cockpit opening (COCKPIT_OPENING, from the car
 * contract) in the chassis frame, so with the chassis lock (camera.js) it
 * stays in register with the bodywork: the nose, both front tyres and the
 * coaming stay visible above it, and the car's liner well never shows below
 * it.
 *
 * Four draws, no scene lights:
 * - `cockpit-carbon-tub`, tub(): front bulkhead and side walls as one strip
 *   hung from the edge, plus the floor. Indexed and bulged, with weave UVs
 *   measured along the surface, normals facing the driver and occlusion baked
 *   into the colours.
 * - `cockpit-padded-rim`, get('trim'): the coaming bead round the edge (its
 *   crown lifted), the piping welts under the pads and, last, the pads'
 *   covered tops with the dark seam along their inner edge (satin, trim
 *   graphite; `geometry.userData.padTops` holds their vertex range, {start,
 *   count}).
 * - `cockpit-side-pads`, get('padding'): the rest of the pillowed rolls
 *   beside the helmet (SIDE_PAD), the matte laminate face towards the driver
 *   first, drawn after the welts so each welt shows as a sliver under its
 *   pad.
 * - `cockpit-depth-mask` (optional): a depth-only lid across the opening that
 *   draws first. Its vertices slide along their view rays to just past the
 *   near plane, so it covers the tub's pixels (it shares the tub's transform,
 *   head motion included) while being nearer than any world surface. The
 *   player's clearcoated bodywork and the road under the tub then fail
 *   early-Z instead of being shaded and painted over. The lid is inset 12 mm
 *   inside the edge, so rasterisation can never open a hole the tub does not
 *   paint.
 *
 * The geometry is in metres around the design eye: the group may be
 * chassis-locked, never scaled with the FOV. It is fitted to the P26
 * opening only: the procedural fallback body (no GLB) has a cockpit of
 * another shape, so the owner hides the group while telemetry.hasModel is
 * false.
 *
 * The tub always comes from a material set; an explicit `material` overrides
 * the rim's and the pads' (the same rule as the hands). Without `materials`
 * the shell owns a private set.
 *
 * `group` is a THREE.Group: keep its renderOrder 0. three.js sorts a Group's
 * whole subtree by the Group's renderOrder before each mesh's own.
 *
 * @param {{lowPower?: boolean, material?: THREE.Material, materials?: import('./cockpitMaterials.js').CockpitMaterials, depthMask?: boolean}} [options]
 * @returns {{group: THREE.Group, depthMask: THREE.Mesh|null, dispose: () => void}}
 */
export function createCockpitShell({ lowPower = false, material, materials, depthMask = COCKPIT_DEPTH_MASK } = {}) {
    const tier = lowPower ? TIERS.lowPower : TIERS.desktop;
    const group = new THREE.Group();
    group.name = 'cockpit-inner-shell';
    const privateMaterials = materials ? null : createCockpitMaterials({ lowPower });
    const surfaces = materials ?? privateMaterials;
    const colors = PALETTE.shell;
    const resources = [];
    let disposed = false;

    const edge = openingEdge(tier.columns);
    const walls = wallStrip(edge, tier.rows);
    // Inside one draw later triangles win: the walls cover the floor's rim.
    addMesh(mergeParts([floor(walls.bottom, tier), walls.geometry]), surfaces.tub(), 'cockpit-carbon-tub', 98.5);

    const trim = [coamingBead(edge, tier, colors)];
    const tops = [];
    const pads = [];
    for (const side of [-1, 1]) {
        const pad = sidePad(edge, side, tier, colors);
        pads.push(pad.face);
        tops.push(pad.top);
        trim.push(pad.welt);
    }
    // Triangles of one draw land in order: the pads' tops after the bead,
    // whose inner lip dips under them. userData.padTops is their vertex range.
    const vertexCount = parts => parts.reduce((sum, part) => sum + part.getAttribute('position').count, 0);
    const padTops = Object.freeze({ start: vertexCount(trim), count: vertexCount(tops) });
    const rim = mergeParts([...trim, ...tops]);
    rim.userData.padTops = padTops;
    addMesh(rim, material ?? surfaces.get('trim'), 'cockpit-padded-rim', 98.6);
    addMesh(mergeParts(pads), material ?? surfaces.get('padding'), 'cockpit-side-pads', 98.75);

    const mask = depthMask ? createDepthMask(edge) : null;
    if (mask) {
        resources.push(mask.geometry, mask.material);
        group.add(mask);
    }

    function addMesh(geometry, surfaceMaterial, name, renderOrder) {
        geometry.computeBoundingSphere();
        resources.push(geometry);
        const mesh = new THREE.Mesh(geometry, surfaceMaterial);
        mesh.name = name;
        mesh.renderOrder = renderOrder;
        mesh.frustumCulled = false;
        group.add(mesh);
    }

    function dispose() {
        if (disposed) return;
        disposed = true;
        group.removeFromParent();
        resources.forEach(resource => resource.dispose());
        privateMaterials?.dispose();
        group.clear();
    }

    return { group, depthMask: mask, dispose };
}

/**
 * The measured opening as one loop, open at the back (left rear → front →
 * right rear), resampled evenly by arc length. Per sample: `front` is 1 along
 * the front edge and 0 along the sides; `inward` is the horizontal direction
 * into the opening.
 *
 * @param {number} columns
 */
function openingEdge(columns) {
    const half = COCKPIT_OPENING.map(([x, y, z]) => new THREE.Vector3(x, y, z));
    const mirrored = half.slice(0, -1).reverse().map(point => new THREE.Vector3(-point.x, point.y, point.z));
    const curve = new THREE.CatmullRomCurve3([...half, ...mirrored], false, 'centripetal');
    const length = curve.getLength();
    const samples = [];
    for (let i = 0; i <= columns; i++) {
        samples.push(edgeSample(curve, length, i / columns));
    }
    return { curve, length, samples };
}

function edgeSample(curve, length, u) {
    const point = curve.getPointAt(u);
    const tangent = curve.getTangentAt(u);
    const inward = new THREE.Vector3(-tangent.z, 0, tangent.x).normalize();
    if (inward.dot(new THREE.Vector3().subVectors(TUB_INTERIOR, point).setY(0)) < 0) {
        inward.negate();
    }
    return { u, arc: u * length, point, inward, front: smoothstep(0.3, 0.8, Math.abs(tangent.x)) };
}

/**
 * Front bulkhead and both side walls as one strip hung from the edge: rows
 * run straight from the edge to the floor outline, but for a bulge that
 * vanishes on the edge, on the floor and at the strip's two rear ends.
 *
 * @param {ReturnType<typeof openingEdge>} edge
 * @param {number} rows
 */
function wallStrip(edge, rows) {
    const columns = edge.samples.length;
    const positions = new Float32Array(columns * (rows + 1) * 3);
    const uvs = new Float32Array(columns * (rows + 1) * 2);
    const colours = new Float32Array(columns * (rows + 1) * 3);
    const bottom = [];
    const point = new THREE.Vector3();
    const previous = new THREE.Vector3();
    edge.samples.forEach((sample, column) => {
        bottom.push(footOf(sample, new THREE.Vector3()));
        let down = 0;
        previous.copy(sample.point);
        for (let row = 0; row <= rows; row++) {
            wallPoint(sample, row / rows, point);
            down += point.distanceTo(previous);
            previous.copy(point);
            const k = column * (rows + 1) + row;
            point.toArray(positions, k * 3);
            uvs[k * 2] = sample.arc * WEAVE_SCALE;
            uvs[k * 2 + 1] = down * WEAVE_SCALE;
            colours.set(tubShade(point.y - DESIGN_EYE_BODY.y, wallOcclusion(sample, point)), k * 3);
        }
    });
    const index = [];
    for (let column = 0; column < columns - 1; column++) {
        for (let row = 0; row < rows; row++) {
            const a = column * (rows + 1) + row;
            const b = a + rows + 1;
            index.push(a, b, a + 1, b, b + 1, a + 1);
        }
    }
    return { geometry: tubGeometry(positions, uvs, colours, index), bottom };
}

/** Strip point `v` (0 = edge, 1 = floor) of an edge sample, bulge included. */
function wallPoint(sample, v, out) {
    const foot = footOf(sample, out);
    const x = THREE.MathUtils.lerp(sample.point.x, foot.x, v);
    const y = THREE.MathUtils.lerp(sample.point.y, foot.y, v);
    const z = THREE.MathUtils.lerp(sample.point.z, foot.z, v);
    const ends = smoothstep(0, 0.06, sample.u) * smoothstep(0, 0.06, 1 - sample.u);
    const bulge = THREE.MathUtils.lerp(SIDE_BULGE, BULKHEAD_BULGE, sample.front) * ends * Math.sin(Math.PI * v);
    return out.set(x, y, z).addScaledVector(sample.inward, bulge);
}

/** Where a strip column meets the floor: tapered in, the bulkhead leaning back. */
function footOf(sample, out) {
    return out.set(sample.point.x * (1 - WALL_TAPER), FLOOR_Y, sample.point.z - BULKHEAD_LEAN * sample.front);
}

/**
 * Ambient occlusion of the strip, never directional light: the footwell falls
 * off with depth, the pads shade the wall right under them, the coaming lip
 * shades the top of the bulkhead and the floor joint closes the corner.
 */
function wallOcclusion(sample, point) {
    const depth = Math.max(0, sample.point.y - point.y);
    const footwell = 1 - 0.55 * smoothstep(0, 0.22, depth);
    // Ahead of the pads' tip the side wall has only the coaming lip over it.
    const side = 1 - sample.front;
    const padCover = 1 - smoothstep(SIDE_PAD.toZ - SIDE_PAD.nose, SIDE_PAD.toZ + 0.02, sample.point.z);
    const underPad = 1 - 0.4 * side * padCover * (1 - smoothstep(SIDE_PAD.height, SIDE_PAD.height + 0.04, depth));
    const underLip = 1 - 0.3 * Math.max(sample.front, side * (1 - padCover)) * (1 - smoothstep(0, 0.03, depth));
    const floorJoint = 1 - 0.35 * (1 - smoothstep(0, 0.05, point.y - FLOOR_Y));
    return footwell * underPad * underLip * floorJoint;
}

/**
 * Floor: a fan over the strip's foot, subdivided barycentrically and dished
 * by a bulge that vanishes on the outline. It reaches 6 mm outboard of the
 * foot, so its chords tuck under the walls, which draw after it.
 *
 * @param {THREE.Vector3[]} bottom
 * @param {{floorStride: number, floorSubdivisions: number}} tier
 */
function floor(bottom, tier) {
    const ring = bottom.filter((_, i) => i % tier.floorStride === 0 || i === bottom.length - 1)
        .map(point => point.clone().add(new THREE.Vector3(point.x, 0, point.z - TUB_INTERIOR.z).setLength(0.006)));
    const centre = ring.reduce((sum, point) => sum.add(point), new THREE.Vector3()).divideScalar(ring.length);
    const n = tier.floorSubdivisions;
    const positions = [];
    const keys = new Map();
    const index = [];
    const vertex = (key, centreWeight, a, aWeight, b, bWeight) => {
        if (!keys.has(key)) {
            const point = new THREE.Vector3()
                .addScaledVector(centre, centreWeight)
                .addScaledVector(a, aWeight)
                .addScaledVector(b, bWeight);
            point.y += FLOOR_BULGE * Math.sin(Math.PI * 0.5 * centreWeight) ** 2;
            keys.set(key, positions.length / 3);
            positions.push(point.x, point.y, point.z);
        }
        return keys.get(key);
    };
    for (let i = 0; i < ring.length; i++) {
        const j = (i + 1) % ring.length;
        const grid = [];
        for (let s = 0; s <= n; s++) {
            grid.push([]);
            for (let t = 0; t <= n - s; t++) {
                // Barycentric (centre, ring[i], ring[j]) = (n - s - t, s, t) / n;
                // spoke vertices are keyed by ring index so fans share them.
                const key = s + t === 0 ? 'c' : t === 0 ? `${i}:${s}` : s === 0 ? `${j}:${t}` : `${i}-${s}-${t}`;
                grid[s].push(vertex(key, (n - s - t) / n, ring[i], s / n, ring[j], t / n));
            }
        }
        for (let s = 0; s < n; s++) {
            for (let t = 0; t < n - s; t++) {
                index.push(grid[s][t], grid[s + 1][t], grid[s][t + 1]);
                if (t < n - s - 1) index.push(grid[s + 1][t], grid[s + 1][t + 1], grid[s][t + 1]);
            }
        }
    }
    const count = positions.length / 3;
    const uvs = new Float32Array(count * 2);
    const colours = new Float32Array(count * 3);
    const point = new THREE.Vector3();
    for (let k = 0; k < count; k++) {
        point.fromArray(positions, k * 3);
        uvs[k * 2] = point.x * WEAVE_SCALE;
        uvs[k * 2 + 1] = point.z * WEAVE_SCALE;
        // Deep in the footwell, darkest where it meets the walls.
        const open = Math.max(0, 1 - point.distanceTo(centre) / 0.2);
        colours.set(tubShade(point.y - DESIGN_EYE_BODY.y, 0.42 + 0.08 * open), k * 3);
    }
    return tubGeometry(new Float32Array(positions), uvs, colours, index);
}

/**
 * Indexed tub part in cockpit space, smooth normals facing the driver (the
 * lighting pass shades the tub per fragment from them).
 */
function tubGeometry(positions, uvs, colours, index) {
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    geometry.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
    geometry.setAttribute('color', new THREE.BufferAttribute(colours, 3));
    geometry.setIndex(index);
    geometry.computeVertexNormals();
    const normal = geometry.getAttribute('normal');
    const towards = new THREE.Vector3();
    let facing = 0;
    for (let i = 0; i < normal.count; i++) {
        towards.fromArray(positions, i * 3).subVectors(TUB_INTERIOR, towards);
        facing += Math.sign(towards.x * normal.getX(i) + towards.y * normal.getY(i) + towards.z * normal.getZ(i));
    }
    if (facing < 0) {
        const triangles = geometry.index.array;
        for (let i = 0; i < triangles.length; i += 3) {
            [triangles[i + 1], triangles[i + 2]] = [triangles[i + 2], triangles[i + 1]];
        }
        geometry.computeVertexNormals();
    }
    return geometry.applyMatrix4(BODY_TO_COCKPIT);
}

/**
 * One side pad: a pillowed rounded-rectangle roll extruded along the side
 * edge from SIDE_PAD.fromZ to SIDE_PAD.toZ, its top SIDE_PAD.drop under the
 * edge, plus the piping welt along its lower inner corner (half inside the
 * roll: the roll draws after it). The roll comes back in two parts by face
 * normal round the profile: `top`, the painted cover and the seam along its
 * inner edge (for the trim draw), and `face`, the laminate towards the
 * driver, the underside, the wall side and both end caps.
 *
 * @param {ReturnType<typeof openingEdge>} edge
 * @param {-1|1} side body-frame sign of x (+1 = the driver's left)
 * @param {object} tier
 * @param {typeof PALETTE.shell} colors
 * @returns {{top: THREE.BufferGeometry, face: THREE.BufferGeometry, welt: THREE.BufferGeometry}}
 */
function sidePad(edge, side, tier, colors) {
    // Resampled rear to front, so both tiers end exactly at toZ.
    const rear = side > 0 ? 0 : 1;
    const from = edgeAtZ(edge, SIDE_PAD.fromZ, rear, 0.5);
    const to = edgeAtZ(edge, SIDE_PAD.toZ, rear, 0.5);
    const stations = [];
    for (let i = 0; i <= PAD_STATIONS; i++) {
        stations.push(edgeSample(edge.curve, edge.length, THREE.MathUtils.lerp(from, to, i / PAD_STATIONS)));
    }
    const along = (inset, drop) => stations.map(sample => ({
        point: sample.point.clone().addScaledVector(sample.inward, inset).add(new THREE.Vector3(0, -drop, 0)),
        inward: sample.inward,
    }));
    const profile = padProfile(tier.padCorner);
    const roll = sweep(along(SIDE_PAD.width / 2 + PAD_WALL_GAP, SIDE_PAD.height / 2 + SIDE_PAD.drop), profile.points, tier.padSteps, SIDE_PAD.nose);
    const classes = padClasses(roll, stations, profile);
    const faceHex = carbonHex(PAD_FACE_LUMINANCE);
    const bottom = -(SIDE_PAD.height + SIDE_PAD.drop);
    const shaded = shade(roll.applyMatrix4(BODY_TO_COCKPIT), i => [faceHex, colors.seam, PAD_TOP_COLOUR][classes[Math.floor(i / 3)]], {
        ...TRIM,
        // Contact shade on the underside and towards the wall below; the
        // seam is dark on its own.
        occlusion: (i, position, normal) => (classes[Math.floor(i / 3)] === PAD_SEAM ? 1 : (normal.y < -0.3 ? 0.55 : 1)
            * (0.78 + 0.22 * smoothstep(bottom, -0.012, position.y + DESIGN_EYE_BODY.y - edgeHeight(stations, position)))),
    });
    const [top, face] = splitTriangles(shaded, t => classes[t] !== PAD_FACE);
    // The welt stops where the pad starts to round off.
    const weltPath = new THREE.CatmullRomCurve3(along(
        SIDE_PAD.width + PAD_WALL_GAP - SIDE_PAD.radius * 0.45,
        SIDE_PAD.height + SIDE_PAD.drop - SIDE_PAD.radius * 0.3,
    ).filter(station => station.point.z <= SIDE_PAD.toZ - SIDE_PAD.nose * 0.8).map(station => station.point));
    const welt = shade(new THREE.TubeGeometry(weltPath, tier.weltSegments, WELT_RADIUS, tier.weltRadial, false)
        .applyMatrix4(BODY_TO_COCKPIT), colors.railPiping, { ...TRIM, occlusion: 0.8 });
    return { top, face, welt };
}

/** Pad triangle classes (padClasses), also the index into sidePad's colours. */
const PAD_FACE = 0;
const PAD_SEAM = 1;
const PAD_TOP = 2;

/**
 * Classes each triangle of a swept pad (body frame, non-indexed) by its face
 * normal's angle round the profile: from the face's inward normal (0) up
 * (90°) to the wall (180°). The sweep only shrinks the profile towards the
 * nose, which tilts normals along the path but keeps that angle; the end caps
 * face along the path and stay laminate.
 *
 * @param {THREE.BufferGeometry} geometry
 * @param {ReturnType<typeof edgeSample>[]} stations
 * @param {ReturnType<typeof padProfile>} profile
 * @returns {Uint8Array} PAD_FACE, PAD_SEAM or PAD_TOP per triangle
 */
function padClasses(geometry, stations, profile) {
    const position = geometry.getAttribute('position');
    const normal = geometry.getAttribute('normal');
    const classes = new Uint8Array(position.count / 3);
    const [a, b, c, faceNormal, smooth, other] = Array.from({ length: 6 }, () => new THREE.Vector3());
    for (let t = 0; t < classes.length; t++) {
        a.fromBufferAttribute(position, t * 3);
        b.fromBufferAttribute(position, t * 3 + 1);
        c.fromBufferAttribute(position, t * 3 + 2);
        faceNormal.subVectors(b, a).cross(other.subVectors(c, a)).normalize();
        // Winding-proof: face the same way as the swept normals.
        smooth.fromBufferAttribute(normal, t * 3)
            .add(other.fromBufferAttribute(normal, t * 3 + 1))
            .add(other.fromBufferAttribute(normal, t * 3 + 2));
        if (faceNormal.dot(smooth) < 0) faceNormal.negate();
        const { inward } = nearestStation(stations, other.addVectors(a, b).add(c).divideScalar(3));
        const along = Math.abs(faceNormal.x * inward.z - faceNormal.z * inward.x);
        const angle = Math.atan2(faceNormal.y, faceNormal.x * inward.x + faceNormal.z * inward.z);
        if (along > 0.9) classes[t] = PAD_FACE;
        else if (angle >= profile.topFrom && angle < 0.8 * Math.PI) classes[t] = PAD_TOP;
        else if (angle > profile.seamFrom && angle < profile.topFrom) classes[t] = PAD_SEAM;
        else classes[t] = PAD_FACE;
    }
    return classes;
}

/** Edge station nearest in plan to a body-frame point. */
function nearestStation(stations, point) {
    let best = stations[0];
    let bestDistance = Infinity;
    for (const sample of stations) {
        const distance = Math.hypot(sample.point.x - point.x, sample.point.z - point.z);
        if (distance < bestDistance) {
            bestDistance = distance;
            best = sample;
        }
    }
    return best;
}

/**
 * Edge height (body frame) under a cockpit-space vertex: interpolated along
 * the nearest in plan of the chords between consecutive stations (the edge
 * falls ~0.5 mm per cm along the sides, too much for the nearest station).
 */
function edgeHeight(stations, cockpitPosition) {
    const point = cockpitToBody(cockpitPosition);
    let height = stations[0].point.y;
    let bestDistance = Infinity;
    for (let i = 0; i < stations.length - 1; i++) {
        const a = stations[i].point;
        const b = stations[i + 1].point;
        const dx = b.x - a.x;
        const dz = b.z - a.z;
        const t = THREE.MathUtils.clamp(((point.x - a.x) * dx + (point.z - a.z) * dz) / Math.max(dx * dx + dz * dz, 1e-12), 0, 1);
        const distance = Math.hypot(a.x + dx * t - point.x, a.z + dz * t - point.z);
        if (distance < bestDistance) {
            bestDistance = distance;
            height = a.y + (b.y - a.y) * t;
        }
    }
    return height;
}

const scratchBody = new THREE.Vector3();
/**
 * Cockpit space → body frame (BODY_TO_COCKPIT inverted: x and z flip about
 * the design eye). Returns one shared scratch vector: read it, do not keep it.
 */
function cockpitToBody(position) {
    return scratchBody.set(DESIGN_EYE_BODY.x - position.x, position.y + DESIGN_EYE_BODY.y, DESIGN_EYE_BODY.z - position.z);
}

/**
 * Splits a non-indexed geometry's triangles into two new geometries (every
 * attribute copied) and disposes the source.
 *
 * @param {THREE.BufferGeometry} geometry
 * @param {(triangle: number) => boolean} predicate
 * @returns {[THREE.BufferGeometry, THREE.BufferGeometry]} [matching, rest]
 */
function splitTriangles(geometry, predicate) {
    const count = geometry.getAttribute('position').count / 3;
    const picked = [];
    const rest = [];
    for (let t = 0; t < count; t++) (predicate(t) ? picked : rest).push(t);
    const build = triangles => {
        const part = new THREE.BufferGeometry();
        for (const [name, attribute] of Object.entries(geometry.attributes)) {
            const size = attribute.itemSize;
            const array = new attribute.array.constructor(triangles.length * 3 * size);
            triangles.forEach((t, k) => array.set(attribute.array.subarray(t * 3 * size, (t + 1) * 3 * size), k * 3 * size));
            part.setAttribute(name, new THREE.BufferAttribute(array, size, attribute.normalized));
        }
        return part;
    };
    const parts = [build(picked), build(rest)];
    geometry.dispose();
    return parts;
}

/**
 * Pad cross-section in (inward, up) metres around the pad centre: flat where
 * it meets the wall, rounded corners, the face towards the driver pillowed.
 * The two driver-side corners take `cornerSegments`, the two against the wall
 * one. The seam replaces the top inner corner's points near PAD_SEAM_ANGLE
 * with two points PAD_SEAM_WIDTH apart; `seamFrom`/`topFrom` (radians round
 * the profile, see padClasses) sit halfway between the seam strip's normal
 * and its neighbours' on this profile.
 *
 * @param {number} cornerSegments
 * @returns {{points: Array<[number, number]>, seamFrom: number, topFrom: number}}
 */
function padProfile(cornerSegments) {
    const w = SIDE_PAD.width / 2;
    const h = SIDE_PAD.height / 2;
    const r = SIDE_PAD.radius;
    const points = [];
    const quarter = segments => Array.from({ length: segments + 1 }, (_, k) => (Math.PI / 2) * (k / segments));
    const corner = (cx, cy, from, angles) => {
        for (const angle of angles) points.push([cx + r * Math.cos(from + angle), cy + r * Math.sin(from + angle)]);
    };
    const seamHalf = PAD_SEAM_WIDTH / r / 2;
    const seam = [PAD_SEAM_ANGLE - seamHalf, PAD_SEAM_ANGLE + seamHalf];
    const topInner = [...quarter(cornerSegments).filter(angle => Math.abs(angle - PAD_SEAM_ANGLE) > 3 * seamHalf), ...seam]
        .sort((x, y) => x - y);
    corner(-w + r, -h + r, Math.PI, quarter(1));
    corner(w - r, -h + r, -Math.PI / 2, quarter(cornerSegments));
    points.push([w + SIDE_PAD.pillow, 0]);
    corner(w - r, h - r, 0, topInner);
    corner(-w + r, h - r, Math.PI / 2, quarter(1));
    // Segment normals point at their mid-angle round the corner.
    const below = topInner[topInner.indexOf(seam[0]) - 1];
    const above = topInner[topInner.indexOf(seam[1]) + 1];
    return {
        points,
        seamFrom: (PAD_SEAM_ANGLE + (below + seam[0]) / 2) / 2,
        topFrom: (PAD_SEAM_ANGLE + (seam[1] + above) / 2) / 2,
    };
}

/**
 * sRGB hex of a carbon-hued albedo (CARBON_HUE) at a linear luminance,
 * as cockpitMaterials' palette builds its carbons.
 *
 * @param {number} luminance
 * @returns {number}
 */
function carbonHex(luminance) {
    const [r, g, b] = CARBON_HUE;
    const scale = luminance / (0.2126 * r + 0.7152 * g + 0.0722 * b);
    return new THREE.Color().setRGB(r * scale, g * scale, b * scale).getHex();
}

/**
 * Dark rolled lip round the visible part of the edge. It sits on the coaming,
 * so it is the one shell part allowed above the edge line: 1.8 mm up and
 * 6 mm outboard at most.
 *
 * @param {ReturnType<typeof openingEdge>} edge
 * @param {object} tier
 * @param {typeof PALETTE.shell} colors
 */
function coamingBead(edge, tier, colors) {
    const from = edgeAtZ(edge, BEAD_FROM_Z, 0, 0.5);
    const to = edgeAtZ(edge, BEAD_FROM_Z, 1, 0.5);
    // Dense stations keep the path on the measured edge; only the extrusion
    // steps cost triangles.
    const stations = [];
    for (let i = 0; i <= BEAD_STATIONS; i++) {
        const sample = edgeSample(edge.curve, edge.length, THREE.MathUtils.lerp(from, to, i / BEAD_STATIONS));
        stations.push({ point: sample.point, inward: sample.inward });
    }
    const bead = sweep(stations, BEAD_PROFILE, tier.beadSteps).applyMatrix4(BODY_TO_COCKPIT);
    return shade(bead, colors.rail, {
        ...TRIM,
        // The crown's lighter lacquer: the rolled lip catches a thin sky streak.
        occlusion: (i, position, normal) => (normal.y < 0 ? 0.6 : 1)
            * (position.y + DESIGN_EYE_BODY.y - edgeHeight(stations, position) >= BEAD_CROWN_RISE ? BEAD_CROWN_LIFT : 1),
    });
}

/**
 * Sweeps a closed (inward, up) profile along stations with every section
 * upright: at each step the profile lies in the vertical plane through the
 * path point, spanned by the horizontal inward direction (square to the
 * path in plan) and world up. The P26 edge climbs the headrest's ramp aft
 * of the eye; a section square to the path there (Frenet frames) would lean
 * back with the ramp and lift the pads' tops over the edge, while an upright
 * one keeps every profile point exactly its `up` above or below the path.
 * Both ends are capped.
 *
 * A `nose` length rounds the far end: the profile shrinks along a quarter
 * ellipse towards the path, so the end reads as a moulded pad, not a cut.
 *
 * @param {Array<{point: THREE.Vector3, inward: THREE.Vector3}>} stations
 * @param {ReadonlyArray<readonly [number, number]>} profile Counter-clockwise in (inward, up)
 * @param {number} steps
 * @param {number} [nose]
 * @returns {THREE.BufferGeometry} body frame, non-indexed, creased normals, uv (along, around)
 */
function sweep(stations, profile, steps, nose = 0) {
    const path = new THREE.CatmullRomCurve3(stations.map(station => station.point));
    const end = path.getPointAt(1);
    const endTangent = path.getTangentAt(1);
    const tangent = new THREE.Vector3();
    const noseCentre = new THREE.Vector3();
    const rings = [];
    const ringCentres = [];
    for (let i = 0; i <= steps; i++) {
        const u = i / steps;
        const centre = path.getPointAt(u);
        path.getTangentAt(u, tangent);
        // Square to the path in plan, facing the opening like the nearest station.
        const inward = new THREE.Vector3(-tangent.z, 0, tangent.x).normalize();
        if (inward.dot(stations[Math.round(u * (stations.length - 1))].inward) < 0) inward.negate();
        const ring = profile.map(([across, up]) => centre.clone().addScaledVector(inward, across).addScaledVector(UP, up));
        if (nose > 0) {
            // The last few centimetres of every path here are straight enough
            // to measure along the end tangent.
            for (const vertex of ring) {
                const before = end.clone().sub(vertex).dot(endTangent);
                if (before >= nose) continue;
                const t = 1 - Math.max(0, before) / nose;
                noseCentre.copy(end).addScaledVector(endTangent, -Math.max(0, before));
                vertex.sub(noseCentre).multiplyScalar(Math.max(0.4, Math.sqrt(1 - t * t))).add(noseCentre);
            }
        }
        rings.push(ring);
        ringCentres.push(ring.reduce((sum, vertex) => sum.add(vertex), new THREE.Vector3()).divideScalar(ring.length));
    }

    const positions = [];
    const uvs = [];
    const n = profile.length;
    const triangle = (a, b, c, uvA, uvB, uvC) => {
        positions.push(a.x, a.y, a.z, b.x, b.y, b.z, c.x, c.y, c.z);
        uvs.push(...uvA, ...uvB, ...uvC);
    };
    // Sides: two triangles per profile segment and step, wound outwards (the
    // handedness of (inward, up, along) differs between the two sides).
    const across = new THREE.Vector3();
    const along = new THREE.Vector3();
    const outward = new THREE.Vector3().subVectors(rings[0][0], ringCentres[0]);
    across.subVectors(rings[0][1], rings[0][0]);
    along.subVectors(rings[1][0], rings[0][0]);
    const flip = across.cross(along).dot(outward) < 0;
    for (let i = 0; i < steps; i++) {
        for (let k = 0; k < n; k++) {
            const next = (k + 1) % n;
            const a = rings[i][k];
            const b = rings[i][next];
            const c = rings[i + 1][next];
            const d = rings[i + 1][k];
            const [ua, ub, uc, ud] = [[i / steps, k / n], [i / steps, (k + 1) / n], [(i + 1) / steps, (k + 1) / n], [(i + 1) / steps, k / n]];
            if (flip) {
                triangle(a, d, b, ua, ud, ub);
                triangle(b, d, c, ub, ud, uc);
            } else {
                triangle(a, b, d, ua, ub, ud);
                triangle(b, c, d, ub, uc, ud);
            }
        }
    }
    // Caps, facing back along the path at the start and forward at the end.
    const lid = THREE.ShapeUtils.triangulateShape(profile.map(([x, y]) => new THREE.Vector2(x, y)), []);
    for (const [ring, facing] of [[rings[0], -1], [rings[steps], 1]]) {
        path.getTangentAt(facing < 0 ? 0 : 1, tangent);
        for (const [i0, i1, i2] of lid) {
            let [a, b, c] = [ring[i0], ring[i1], ring[i2]];
            across.subVectors(b, a).cross(along.subVectors(c, a));
            if (across.dot(tangent) * facing < 0) [b, c] = [c, b];
            triangle(a, b, c, [0, 0], [0, 0], [0, 0]);
        }
    }

    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
    geometry.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
    // toCreasedNormals hashes positions into 1 cm cells: crease at mm scale.
    geometry.scale(1000, 1000, 1000);
    const creased = toCreasedNormals(geometry, THREE.MathUtils.degToRad(50));
    if (creased !== geometry) geometry.dispose();
    return creased.scale(1e-3, 1e-3, 1e-3);
}

/**
 * Depth-only lid across the opening, resampled on its own from exactly
 * MASK_FROM_Z on one side to the other, so it reaches the bottom of the frame
 * on every tier.
 *
 * @param {ReturnType<typeof openingEdge>} edge
 * @returns {THREE.Mesh}
 */
function createDepthMask(edge) {
    const from = edgeAtZ(edge, MASK_FROM_Z, 0, 0.5);
    const to = edgeAtZ(edge, MASK_FROM_Z, 1, 0.5);
    const lid = [];
    for (let i = 0; i <= MASK_POINTS; i++) {
        const sample = edgeSample(edge.curve, edge.length, THREE.MathUtils.lerp(from, to, i / MASK_POINTS));
        lid.push(sample.point.clone().addScaledVector(sample.inward, MASK_INSET).add(new THREE.Vector3(0, -MASK_DROP, 0)));
    }
    const faces = THREE.ShapeUtils.triangulateShape(lid.map(point => new THREE.Vector2(point.x, point.z)), []);
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.Float32BufferAttribute(lid.flatMap(point => point.toArray()), 3));
    geometry.setIndex(faces.flat());
    geometry.applyMatrix4(BODY_TO_COCKPIT);
    geometry.computeBoundingSphere();

    const uniforms = { uMaskDepth: { value: 0.05 } };
    const material = new THREE.ShaderMaterial({
        name: 'cockpit-depth-mask',
        uniforms,
        vertexShader: /* glsl */ `
            uniform float uMaskDepth;
            void main() {
                vec4 viewPosition = modelViewMatrix * vec4(position, 1.0);
                // Along the view ray: the tub's pixels, the nearest depth.
                viewPosition.xyz *= uMaskDepth / max(-viewPosition.z, 1e-4);
                gl_Position = projectionMatrix * viewPosition;
            }`,
        fragmentShader: /* glsl */ `
            void main() {
                gl_FragColor = vec4(0.0);
            }`,
        side: THREE.DoubleSide,
        colorWrite: false,
        depthWrite: true,
        depthTest: true,
        fog: false,
        toneMapped: false,
    });
    const mesh = new THREE.Mesh(geometry, material);
    mesh.name = 'cockpit-depth-mask';
    mesh.renderOrder = DEPTH_MASK_ORDER;
    mesh.frustumCulled = false;
    // Follows the live near plane (0.045 onboard): never clipped by it.
    mesh.onBeforeRender = (renderer, scene, camera) => {
        uniforms.uMaskDepth.value = camera.near * MASK_NEAR_FACTOR;
    };
    return mesh;
}

/**
 * Strip coordinate where the edge crosses a body-frame z, bisected between
 * a rear end and the front: z grows monotonically along each side.
 */
function edgeAtZ(edge, z, rear, front) {
    for (let i = 0; i < 40; i++) {
        const middle = (rear + front) / 2;
        if (edge.curve.getPointAt(middle).z < z) rear = middle;
        else front = middle;
    }
    return (rear + front) / 2;
}

function mergeParts(parts) {
    const geometry = mergeGeometries(parts, false);
    parts.forEach(part => part.dispose());
    return geometry;
}

function smoothstep(edge0, edge1, x) {
    const t = THREE.MathUtils.clamp((x - edge0) / (edge1 - edge0), 0, 1);
    return t * t * (3 - 2 * t);
}
