// Composite POV harness. Renders a car GLB from the game's onboard eye with the game's own
// camera-space wheel, hands and tub, using the REAL game modules (camera.js createChaseCamera for the eye,
// Hor+ FOV, 4.5 deg pitch, chassis lock and head yaw; cockpit.js createCockpit for the wheel framing, hands and
// shell). Nothing here re-implements the eye or the framing. Measurements come from float ID passes
// (R = object id, GBA = world position), see measure().
//
// URL: /harness/index.html?profile=legacy|padok
//   legacy = today's game modules byte for byte; padok = the same modules behind the P26 CarProfile shim
//   (server.mjs: DESIGN_EYE_BODY / DESIGN_EYE_OFFSET / COCKPIT_OPENING / shell constants), i.e. the wave-4 fitted tub.
// The FIA -> game frame (fixed scale, x_mid, rake) and the eye come from the build report via /profile.json.
// API (window.harness): load(spec) -> info, shot(config) -> {metrics, images}, register(...) -> calibration.
import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { MeshoptDecoder } from 'three/addons/libs/meshopt_decoder.module.js';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js';

const query = new URLSearchParams(location.search);
const PROFILE = query.get('profile') === 'padok' ? 'padok' : 'legacy';
// &game=/game-study/<key> (study.mjs): one framing-study variant of the padok module set (server.mjs, variants.mjs)
const STUDY_ROOT = /^\/game-study\/[A-Za-z0-9_.-]+$/.test(query.get('game') ?? '') ? query.get('game') : null;
const ROOT = PROFILE === 'padok' ? (STUDY_ROOT ?? '/game-padok') : '/game';
const [CAM, CKP, WHEEL, FRAMING, TRACK, CARJS, LIGHTING] = await Promise.all([
    import(`${ROOT}/camera.js`), import(`${ROOT}/cockpit.js`), import(`${ROOT}/cockpitWheel.js`),
    import(`${ROOT}/cockpitFraming.js`), import(`${ROOT}/track.js`), import(`${ROOT}/car.js`), import(`${ROOT}/cockpitLighting.js`),
]);

export const ID = Object.freeze({
    GROUND: 1, BODY: 2, HALO: 3, PILLAR: 4, BEAD: 5, HEADREST: 6, GLASS: 7, LIGHTS: 8,
    TYRE_FL: 9, TYRE_FR: 10, TYRE_RL: 11, TYRE_RR: 12, CAR_OTHER: 13,
    CK_WHEEL: 20, CK_HANDS: 21, CK_SHELL: 22, CK_OTHER: 23,
});
const CAR_IDS = new Set([2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13]);
const TYRE_IDS = new Set([9, 10, 11, 12]);
const COCKPIT_IDS = new Set([20, 21, 22, 23]);

// Livery directions: read-only copy of scripts/game/car/p26/registry.py PALETTES (region slots 0-8; 8 = halo since
// step 5, errata E40) for the preview.
// D5-REVISED: C „Падок червено“ is the default (red upper canvas, navy lower band; the split-crease band is red).
// Gate fix r3: the navy lifts to #203F8F, the flaps (blade) are red, the rim flange dark gunmetal. W2 livery: C frozen
// (rim #2C2E33, W4) and the five rivals as full 8-slot + tyre-zone mappings (W8). tests/test_design.py and
// tests/test_livery.py keep this copy equal to the registry (and to design/common.py livery.palettes).
const PALETTES = {
    C: ['#2B2E33', '#203F8F', '#E10600', '#E10600', '#16181D', '#E10600', '#E10600', '#203F8F', '#203F8F'],
    A: ['#2B2E33', '#1E1F23', '#EDE8DE', '#EDE8DE', '#16181D', '#1E1F23', '#EDE8DE', '#1E1F23', '#1E1F23'],
    slanchogled: ['#2B2E33', '#8A5A2E', '#F8B400', '#F4E3B0', '#16181D', '#F4E3B0', '#F8B400', '#8A5A2E', '#8A5A2E'],
    lazur: ['#2B2E33', '#00BCF8', '#00BCF8', '#EEF1F1', '#16181D', '#EEF1F1', '#00BCF8', '#00BCF8', '#00BCF8'],
    lavandula: ['#2B2E33', '#D9C6EC', '#A86CA8', '#4A2A5A', '#16181D', '#4A2A5A', '#A86CA8', '#D9C6EC', '#D9C6EC'],
    pirin: ['#2B2E33', '#5A6472', '#F2E8D2', '#A9B4C2', '#16181D', '#A9B4C2', '#F2E8D2', '#5A6472', '#5A6472'],
    dunav: ['#2B2E33', '#005CF0', '#005CF0', '#36D399', '#16181D', '#36D399', '#005CF0', '#005CF0', '#005CF0'],
};
const TYRE_ZONES = { C: ['#1A1B1D', '#34373C', '#383B40', '#16181D', '#16181D', '#0C0D0E', '#E10600', '#141516'],
    A: ['#1A1B1D', '#E10600', '#9A9EA3', '#1E1F23', '#EDE8DE', '#0C0D0E', '#E10600', '#141516'],
    slanchogled: ['#1A1B1D', '#34373C', '#383B40', '#16181D', '#16181D', '#0C0D0E', '#F8B400', '#141516'],
    lazur: ['#1A1B1D', '#34373C', '#383B40', '#16181D', '#16181D', '#0C0D0E', '#00BCF8', '#141516'],
    lavandula: ['#1A1B1D', '#34373C', '#383B40', '#16181D', '#16181D', '#0C0D0E', '#A86CA8', '#141516'],
    pirin: ['#1A1B1D', '#34373C', '#383B40', '#16181D', '#16181D', '#0C0D0E', '#F2E8D2', '#141516'],
    dunav: ['#1A1B1D', '#34373C', '#383B40', '#16181D', '#16181D', '#0C0D0E', '#005CF0', '#141516'] };

// FIA mm -> game m: p26/frame.py with the build report's fixed values (report.frame via /profile.json). The GLB's
// wheel hubs are only a cross-check (info.hubFit): W0-D fixes the scale at the design value (lead decision).
const PROFILE_DATA = await (await fetch('/profile.json')).json();
const P26 = PROFILE_DATA.profile;
const frameFit = P26 ? { S: P26.frame.S, XMID: P26.frame.XMID, TH: P26.frame.TH, G0: P26.frame.G0, source: 'build report (report.frame)' }
    : { S: 0.000849136, XMID: 1440.474, TH: Math.atan(52.5 / 3400), G0: -47.5, source: 'fallback constants (no --report: legacy baseline car.glb runs only)' };
function fiaToGame([X, Y, Z]) {
    const dz = Z - frameFit.G0;
    const xr = X * Math.cos(frameFit.TH) - dz * Math.sin(frameFit.TH);
    const zr = X * Math.sin(frameFit.TH) + dz * Math.cos(frameFit.TH);
    return new THREE.Vector3(-Y * frameFit.S, zr * frameFit.S, (frameFit.XMID - xr) * frameFit.S);
}
const HUBS_FIA = { fl: [0, -770, 305], fr: [0, 770, 305], rl: [3400, -735, 255], rr: [3400, 735, 255] };

// ------------------------------------------------------------------ renderer and world
const canvas = document.getElementById('view');
const renderer = new THREE.WebGLRenderer({ canvas, alpha: false, antialias: true, preserveDrawingBuffer: true, powerPreference: 'high-performance' });
renderer.outputColorSpace = THREE.SRGBColorSpace;
renderer.toneMapping = THREE.NeutralToneMapping;
renderer.toneMappingExposure = 1.0;
const scene = new THREE.Scene();
// The game's desktop path: linear HDR into a HalfFloat target, then OutputPass tone-maps (Neutral) and encodes
// sRGB. The camera-space cockpit's shaders rely on it (they output linear radiance).
const composer = new EffectComposer(renderer, new THREE.WebGLRenderTarget(16, 16, { type: THREE.HalfFloatType }));
const renderPass = new RenderPass(scene, null);
composer.addPass(renderPass);
composer.addPass(new OutputPass());
const SKY = new THREE.Color(0x9fc4de);
scene.background = SKY;
const pmrem = new THREE.PMREMGenerator(renderer);
const envTex = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
scene.environment = envTex;
scene.environmentIntensity = 0.6;
const sunDir = new THREE.Vector3(-0.35, 0.8, 0.45).normalize();
const sun = new THREE.DirectionalLight(0xffffff, 2.4);
sun.position.copy(sunDir).multiplyScalar(50);
scene.add(sun, new THREE.HemisphereLight(0xcfe0ff, 0x4a4a46, 1.1));

const world = new THREE.Group();
world.name = 'harness-world';
scene.add(world);
const ground = new THREE.Mesh(new THREE.PlaneGeometry(4000, 4000).rotateX(-Math.PI / 2),
    new THREE.MeshStandardMaterial({ color: 0x55575b, roughness: 0.9 }));
ground.userData.hid = ID.GROUND;
world.add(ground);
for (const x of [-6, 6]) {
    const line = new THREE.Mesh(new THREE.PlaneGeometry(0.15, 3000).rotateX(-Math.PI / 2), new THREE.MeshBasicMaterial({ color: 0xf2f2f2 }));
    line.position.set(x, 0.002, 1000);
    line.userData.hid = ID.GROUND;
    world.add(line);
}
for (let z = 4; z < 400; z += 12) {
    const dash = new THREE.Mesh(new THREE.PlaneGeometry(0.12, 4).rotateX(-Math.PI / 2), new THREE.MeshBasicMaterial({ color: 0xdadada }));
    dash.position.set(0, 0.002, z);
    dash.userData.hid = ID.GROUND;
    world.add(dash);
}

// A flat circular track (R 3 km) through the origin, tangent +Z: the camera needs one for head motion and apex yaw.
function circleTrack() {
    const R = 3000;
    const spacing = 4;
    const count = Math.round((2 * Math.PI * R) / spacing);
    const points = [];
    for (let i = 0; i < count; i++) {
        const t = (i / count) * 2 * Math.PI;
        points.push([R - R * Math.cos(t), 0, -(R * Math.sin(t))]);
    }
    return TRACK.prepareTrack({ points, spacing, slug: 'harness' });
}
const track = circleTrack();

// ------------------------------------------------------------------ the cockpit (the game's)
const cockpit = CKP.createCockpit({ lowPower: false, panelTier: 'wide' });
// Game.js: the coverage mask (cockpit layers zero the alpha for the composer's rigidity pass) is switched off on
// every path that ends in a canvas snapshot; otherwise the PNG shows the cockpit transparent.
LIGHTING.setCoverageMask(cockpit.group, false);
cockpit.setLightRig({
    sunDirection: sunDir.clone(), sunColor: new THREE.Color(2.4, 2.35, 2.2), hemisphereSky: new THREE.Color(0.55, 0.62, 0.75),
    hemisphereGround: new THREE.Color(0.22, 0.21, 0.2), fillDirection: null, fillColor: null, spotLights: [], environmentIntensity: 0.6,
    exposure: 1, tunnel: 0, wet: 0, night: 0, skyZenith: null, skyHorizon: null,
});

// ------------------------------------------------------------------ models
let rig = null;
let modelInfo = null;
let vertexSets = null;
let glassMeshes = [];

function cleanName(name) {
    return (name || '').toLowerCase().replace(/\.\d{3}$/, '');
}

function classifyP26(object) {
    const n = cleanName(object.name);
    const parent = cleanName(object.parent?.name);
    if (/__lod\d|shadow_proxy/.test(n)) return -1;
    const table = { body: ID.BODY, halo: ID.HALO, halo_pillar: ID.PILLAR, cockpit_bead: ID.BEAD, headrest: ID.HEADREST,
        controls: ID.BEAD, mirror_glass: ID.GLASS, lights: ID.LIGHTS };
    if (n in table) return table[n];
    const w = (n.match(/wheel_(fl|fr|rl|rr)/) || parent.match(/wheel_(fl|fr|rl|rr)/) || [])[1];
    if (w) return { fl: ID.TYRE_FL, fr: ID.TYRE_FR, rl: ID.TYRE_RL, rr: ID.TYRE_RR }[w];
    return ID.CAR_OTHER;
}

function previewMaterial(mesh, id, direction) {
    const g = mesh.geometry;
    const col = g.getAttribute('color');
    const hex = { [ID.GLASS]: '#3A4450', [ID.LIGHTS]: '#FF1A1A', [ID.BEAD]: '#24262B', [ID.HEADREST]: '#24262B' }[id];
    if (hex) return new THREE.MeshStandardMaterial({ color: hex, roughness: id === ID.GLASS ? 0.05 : 0.7, metalness: id === ID.GLASS ? 1 : 0 });
    if (!col || col.itemSize < 4) {
        const flat = TYRE_IDS.has(id) ? '#1A1B1D' : PALETTES[direction][1];
        return new THREE.MeshStandardMaterial({ color: flat, roughness: 0.5 });
    }
    const table = (TYRE_IDS.has(id) ? TYRE_ZONES : PALETTES)[direction].map((h) => new THREE.Color(h));
    const out = new Float32Array(col.count * 3);
    for (let i = 0; i < col.count; i++) {
        const region = Math.min(table.length - 1, Math.max(0, Math.round(col.getW(i) * 8)));
        const c = table[region];
        out.set([c.r, c.g, c.b], i * 3);
    }
    g.setAttribute('previewColor', new THREE.BufferAttribute(out, 3));
    // Preview only (the engine builds its own paint): satin, with the studio environment dimmed so grazing
    // reflections of RoomEnvironment's white walls do not wash the graphite prow out to silver.
    const m = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.55, metalness: 0, envMapIntensity: 0.3 });
    // Use the preview colours instead of COLOR_0 (whose A is the region id, not an alpha).
    m.onBeforeCompile = (shader) => {
        shader.vertexShader = shader.vertexShader.replace('#include <color_pars_vertex>', 'attribute vec3 previewColor;\nvarying vec3 vColor;')
            .replace('#include <color_vertex>', 'vColor = previewColor;');
        shader.fragmentShader = shader.fragmentShader.replace('#include <color_pars_fragment>', 'varying vec3 vColor;')
            .replace('#include <color_fragment>', 'diffuseColor.rgb *= vColor;');
    };
    return m;
}

function fitFrameFromHubs(root) {
    root.updateMatrixWorld(true);
    const got = {};
    root.traverse((o) => {
        const n = cleanName(o.name);
        const m = n.match(/^wheel_(fl|fr|rl|rr)$/);
        if (m) got[m[1]] = new THREE.Vector3().setFromMatrixPosition(o.matrixWorld);
    });
    if (Object.keys(got).length < 4) {
        root.traverse((o) => {
            const m = cleanName(o.name).match(/^wheel_(fl|fr|rl|rr)_tyre$/);
            if (m && o.isMesh && !got[m[1]]) got[m[1]] = new THREE.Box3().setFromObject(o).getCenter(new THREE.Vector3());
        });
    }
    if (Object.keys(got).length < 4) return { source: 'no wheel hubs in the GLB' };
    let s = 0;
    let xm = 0;
    for (const [w, [X, , Z]] of Object.entries(HUBS_FIA)) {
        const dz = Z - frameFit.G0;
        const xr = X * Math.cos(frameFit.TH) - dz * Math.sin(frameFit.TH);
        const zr = X * Math.sin(frameFit.TH) + dz * Math.cos(frameFit.TH);
        const S = got[w].y / zr;
        s += S / 4;
        xm += (got[w].z / S + xr) / 4;
    }
    return { S: s, XMID: xm, source: 'fitted to the GLB wheel hubs (cross-check only)', dScalePct: +((s / frameFit.S - 1) * 100).toFixed(4),
        dXmidMm: +(xm - frameFit.XMID).toFixed(2), hubs: Object.fromEntries(Object.entries(got).map(([k, v]) => [k, v.toArray().map((x) => +x.toFixed(4))])) };
}

async function loadP26(url, direction) {
    const loader = new GLTFLoader();
    loader.setMeshoptDecoder(MeshoptDecoder);
    const gltf = await loader.loadAsync(url);
    const root = gltf.scene;
    const hubFit = fitFrameFromHubs(root);
    const extras = root.userData?.padok ?? root.getObjectByName('padok_car')?.userData?.padok ?? null;
    const nodes = {};
    root.traverse((o) => {
        if (!o.isMesh) return;
        const id = classifyP26(o);
        if (id < 0) {
            o.visible = false;
            return;
        }
        o.userData.hid = id;
        const tris = o.geometry.index ? o.geometry.index.count / 3 : o.geometry.getAttribute('position').count / 3;
        nodes[cleanName(o.name)] = (nodes[cleanName(o.name)] ?? 0) + tris;
        o.material = previewMaterial(o, id, direction);
        o.frustumCulled = false;
    });
    const r = { root: new THREE.Group(), body: new THREE.Group(), helmet: new THREE.Object3D(), glbBody: null, onboard: false, halo: 'shown' };
    r.root.add(r.body);
    r.body.add(root);
    // camera.js designEye() = helmet anchor + FRAMING.DESIGN_EYE_OFFSET. The anchor is placed so the design eye lands
    // on the build's eye (report.extras_draft.eye.design) under whichever module set is loaded: under 'padok' the
    // shim's offset is design - helmetAnchor, so the anchor IS the report's helmetAnchor (anchorVsReportMm checks it).
    const eyeDesign = P26 ? new THREE.Vector3(...P26.eye) : fiaToGame([1550, 0, 705]);
    const off = FRAMING.DESIGN_EYE_OFFSET;
    const anchor = eyeDesign.clone().sub(new THREE.Vector3(off.x, off.y, off.z));
    const anchorVsReportMm = P26 ? +(anchor.distanceTo(new THREE.Vector3(...P26.helmetAnchor)) / frameFit.S).toFixed(2) : null;
    r.helmet.position.copy(anchor);
    r.body.add(r.helmet);
    r.setOnboardView = (onboard, haloMode = 'shown') => {
        r.onboard = onboard;
        r.halo = haloMode;
        root.traverse((o) => {
            const n = cleanName(o.name);
            // spec §3.2: hidden in the driver's-eye view ('controls' = the GLB steering wheel + dash, W2 gate fix r2)
            if (n === 'cockpit_bead' || n === 'headrest' || n === 'controls') o.visible = !onboard;
            if (n === 'halo_pillar') o.visible = !(onboard && haloMode === 'hidden');
        });
    };
    world.add(r.root);
    root.updateMatrixWorld(true);
    // World vertices for the vertex-level mirror report: the glass node per side, and body vertices in the mirror
    // zone (housings + stays live in `body`: FIA X 990-1360, |Y| 350-720, Z 610-740).
    const zone = [fiaToGame([990, 350, 610]), fiaToGame([1360, 720, 740])];
    const zlo = new THREE.Vector3(Math.min(Math.abs(zone[0].x), Math.abs(zone[1].x)), Math.min(zone[0].y, zone[1].y), Math.min(zone[0].z, zone[1].z));
    const zhi = new THREE.Vector3(Math.max(Math.abs(zone[0].x), Math.abs(zone[1].x)), Math.max(zone[0].y, zone[1].y), Math.max(zone[0].z, zone[1].z));
    vertexSets = { glassL: [], glassR: [], mirrorL: [], mirrorR: [] };
    glassMeshes = [];
    root.traverse((o) => {
        if (o.isMesh && o.userData.hid === ID.GLASS) glassMeshes.push(o);
    });
    root.traverse((o) => {
        if (!o.isMesh || !(o.userData.hid === ID.GLASS || o.userData.hid === ID.BODY)) return;
        const pos = o.geometry.getAttribute('position');
        const v = new THREE.Vector3();
        for (let i = 0; i < pos.count; i++) {
            v.fromBufferAttribute(pos, i).applyMatrix4(o.matrixWorld);
            const side = v.x > 0 ? 'L' : 'R';
            if (o.userData.hid === ID.GLASS) vertexSets[`glass${side}`].push(v.clone());
            else if (Math.abs(v.x) >= zlo.x && Math.abs(v.x) <= zhi.x && v.y >= zlo.y && v.y <= zhi.y && v.z >= zlo.z && v.z <= zhi.z) {
                vertexSets[`mirror${side}`].push(v.clone());
            }
        }
    });
    const box = new THREE.Box3().setFromObject(root);
    return { rig: r, info: { kind: 'p26', url, direction, frame: { ...frameFit }, hubFit, eye: eyeDesign.toArray(), helmetAnchor: anchor.toArray(),
        eyeOffset: [off.x, off.y, off.z], anchorVsReportMm, extras: Boolean(extras), nodes,
        bounds: [box.min.toArray(), box.max.toArray()], mirrorZoneVertices: { L: vertexSets.mirrorL.length, R: vertexSets.mirrorR.length } } };
}

async function loadCarGlb() {
    const r = CARJS.buildCar();
    await CARJS.attachCarModel(r, () => false, () => {}, { environment: envTex, lowPower: false });
    if (!r.model) throw new Error('legacy baseline car.glb did not load');
    // Classify: the GLB body mesh, the onboard halo loft / ghost, the four wheels, everything else.
    const wheelIds = new Map();
    for (const w of r.wheels) {
        const p = new THREE.Vector3();
        w.steer.getWorldPosition(p);
        const id = p.z > 0 ? (p.x > 0 ? ID.TYRE_FL : ID.TYRE_FR) : (p.x > 0 ? ID.TYRE_RL : ID.TYRE_RR);
        w.steer.traverse((o) => { if (o.isMesh) wheelIds.set(o, id); });
    }
    const haloMeshes = new Set();
    for (const h of [r.onboardViews?.onboardHalo, r.haloGhost]) h?.traverse((o) => { if (o.isMesh) haloMeshes.add(o); });
    r.root.traverse((o) => {
        if (!o.isMesh) return;
        if (o === r.glbBody) o.userData.hid = ID.BODY;
        else if (haloMeshes.has(o)) o.userData.hid = ID.PILLAR;
        else if (wheelIds.has(o)) o.userData.hid = wheelIds.get(o);
        else o.userData.hid = ID.CAR_OTHER;
    });
    world.add(r.root);
    const box = new THREE.Box3().setFromObject(r.model);
    // the legacy baseline (wave-4 deletion list, run.mjs)
    return { rig: r, info: { kind: 'car.glb', helmet: r.helmet.position.toArray(), bounds: [box.min.toArray(), box.max.toArray()] } }; // legacy baseline
}

async function load(spec) {
    if (rig) {
        world.remove(rig.root);
        rig = null;
    }
    const got = spec.kind === 'carglb' ? await loadCarGlb() : await loadP26(spec.url, spec.direction ?? 'C');
    rig = got.rig;
    modelInfo = { ...got.info, profile: PROFILE };
    return modelInfo;
}

// ------------------------------------------------------------------ passes
const ID_VERT = /* glsl */ `
    varying vec3 vW;
    void main() {
        vec4 w = modelMatrix * vec4(position, 1.0);
        vW = w.xyz;
        gl_Position = projectionMatrix * viewMatrix * w;
    }`;
const ID_FRAG = /* glsl */ `
    uniform float uId;
    varying vec3 vW;
    void main() { gl_FragColor = vec4(uId, vW); }`;
const idCache = new Map();
const HIDDEN = new THREE.MeshBasicMaterial({ visible: false });

function idMaterialFor(id, src) {
    if (!src || src.visible === false) return HIDDEN;
    if (src.colorWrite === false) return src;  // e.g. the cockpit depth mask: keep its depth-only behaviour
    const key = `${id}|${src.side}|${src.depthTest}|${src.depthWrite}|${src.transparent}`;
    let m = idCache.get(key);
    if (!m) {
        m = new THREE.ShaderMaterial({
            uniforms: { uId: { value: id } }, vertexShader: ID_VERT, fragmentShader: ID_FRAG, side: src.side ?? THREE.FrontSide,
            depthTest: src.depthTest ?? true, depthWrite: src.depthWrite ?? true, transparent: src.transparent ?? false,
            blending: THREE.NoBlending, toneMapped: false, fog: false,
        });
        idCache.set(key, m);
    }
    return m;
}

function cockpitId(object) {
    for (let o = object; o; o = o.parent) {
        const n = o.name || '';
        if (/hand|glove|forearm|wrist|sleeve|arm/i.test(n)) return ID.CK_HANDS;
        if (o === cockpit.steeringWheel) return ID.CK_WHEEL;
        if (/inner-shell|tub|pad|bead|welt|depth-mask/i.test(n)) return ID.CK_SHELL;
        if (o === cockpit.group) return ID.CK_OTHER;
    }
    return ID.CK_OTHER;
}

function withIdMaterials(fn) {
    const saved = [];
    scene.traverse((o) => {
        if (!o.isMesh && !o.isLine && !o.isPoints) return;
        const id = o.userData.hid ?? (isUnder(o, cockpit.group) ? cockpitId(o) : ID.CAR_OTHER);
        saved.push([o, o.material]);
        o.material = Array.isArray(o.material) ? o.material.map((m) => idMaterialFor(id, m)) : idMaterialFor(id, o.material);
    });
    try {
        return fn();
    } finally {
        for (const [o, m] of saved) o.material = m;
    }
}

function isUnder(o, parent) {
    for (let p = o; p; p = p.parent) if (p === parent) return true;
    return false;
}

let rt = null;
function readPass(camera, W, H, visible) {
    if (!rt || rt.width !== W || rt.height !== H) {
        rt?.dispose();
        rt = new THREE.WebGLRenderTarget(W, H, { type: THREE.FloatType, format: THREE.RGBAFormat, minFilter: THREE.NearestFilter,
            magFilter: THREE.NearestFilter, depthBuffer: true, samples: 0 });
    }
    const prev = { bg: scene.background, env: scene.environment, ground: world.visible, car: rig.root.visible, ck: cockpit.group.visible };
    ground.parent.visible = true;
    world.children.forEach((c) => { if (c.userData.hid === ID.GROUND) c.visible = visible.ground; });
    rig.root.visible = visible.car;
    cockpit.group.visible = visible.cockpit;
    const onlySet = visible.onlySet ?? (visible.only ? new Set([visible.only]) : null);
    const hiddenForOnly = [];
    if (onlySet) {
        rig.root.traverse((o) => {
            if (o.isMesh && o.visible && !onlySet.has(o.userData.hid)) {
                o.visible = false;
                hiddenForOnly.push(o);
            }
        });
    }
    scene.background = null;
    const buf = new Float32Array(W * H * 4);
    withIdMaterials(() => {
        renderer.setRenderTarget(rt);
        renderer.setClearColor(0x000000, 0);
        renderer.clear(true, true, true);
        renderer.render(scene, camera);
        renderer.setRenderTarget(null);
        renderer.readRenderTargetPixels(rt, 0, 0, W, H, buf);
    });
    for (const o of hiddenForOnly) o.visible = true;
    scene.background = prev.bg;
    world.children.forEach((c) => { if (c.userData.hid === ID.GROUND) c.visible = true; });
    rig.root.visible = prev.car;
    cockpit.group.visible = prev.ck;
    return buf;
}

// ------------------------------------------------------------------ one configuration
const WHEEL_TOP_HALF = 0.138;  // cockpit-framing-selftest: the flat top edge's half-width in wheel units
const deg = THREE.MathUtils.radToDeg;

function setupView(cfg) {
    const camera = new THREE.PerspectiveCamera(60, cfg.width / cfg.height, 0.045, 5000);
    scene.add(camera);
    camera.add(cockpit.group);
    const yawRad = THREE.MathUtils.degToRad(Math.abs(cfg.yawDeg ?? 0));
    const chase = CAM.createChaseCamera(camera, track, {
        rig, halo: cockpit.group, steeringWheel: cockpit.steeringWheel, lowPower: false,
        tuning: yawRad > 0 ? { onboardMaxYaw: yawRad, onboardMaxYawFast: yawRad } : {},
    });
    chase.setMode('onboard');
    chase.setOnboardFov(cfg.fov);
    chase.setOnboardHorPlus(cfg.framing === 'full');
    chase.setHaloColumn(cfg.haloColumn ?? 'shown');
    const state = { x: 0, z: 0, heading: 0, vForward: 0, vLateral: 0, yawRate: Math.sign(cfg.yawDeg ?? 0) * 1e4, steer: 0, slip: 0,
        trackIndexHint: 0, out: { steerAngle: 0 } };
    chase.snap(state, { height: 0, gradient: 0, bank: 0 });
    const telemetry = { speedKph: 0, gear: 1, rpm: 4000, upshiftRpm: 11900, manual: false, limiter: false, aspect: camera.aspect, fov: camera.fov,
        hasModel: true, gLong: 0, gLat: 0, launch: false, night: 0, bloom: false, hdr: false, overtake: null, lapLabel: null, delta: null,
        framing: cfg.framing, ers: null, camera };
    // Wheel top-edge columns for BOTH framings (the selftest's column set), then the requested framing.
    const ends = {};
    for (const framing of ['full', 'close']) {
        cockpit.update({ ...telemetry, framing }, 1 / 60);
        scene.updateMatrixWorld(true);
        const sw = cockpit.steeringWheel;
        ends[framing] = [-1, 1].map((s) => new THREE.Vector3(s * WHEEL_TOP_HALF, WHEEL.WHEEL_BODY.top, WHEEL.WHEEL_BODY.topZ).applyMatrix4(sw.matrixWorld));
    }
    cockpit.update(telemetry, 1 / 60);
    scene.updateMatrixWorld(true);
    camera.updateMatrixWorld(true);
    return { camera, chase, ends, telemetry };
}

function teardown(view) {
    view.chase.dispose();
    view.camera.remove(cockpit.group);
    scene.remove(view.camera);
}

function project(camera, p, W, H) {
    const v = p.clone().project(camera);
    return { x: (v.x * 0.5 + 0.5) * 100, y: (0.5 - v.y * 0.5) * 100, inFront: v.z < 1 && v.z > -1, px: (v.x * 0.5 + 0.5) * W, py: (0.5 - v.y * 0.5) * H };
}

const at = (buf, W, H, x, y) => ((H - 1 - y) * W + x) * 4;  // y from the top

async function shot(cfg) {
    const W = cfg.width;
    const H = cfg.height;
    renderer.setSize(W, H, false);
    const view = setupView(cfg);
    const { camera } = view;
    const eye = new THREE.Vector3().setFromMatrixPosition(camera.matrixWorld);
    const images = {};
    if (cfg.beauty !== false) {
        renderer.setRenderTarget(null);
        composer.setPixelRatio(1);
        composer.setSize(W, H);
        renderPass.camera = camera;
        composer.render();
        images.beauty = scaledPng(canvas, cfg.imageScale ?? 1);
    }
    const comp = readPass(camera, W, H, { ground: true, car: true, cockpit: true });
    const glb = readPass(camera, W, H, { ground: false, car: true, cockpit: false });
    const whl = readPass(camera, W, H, { ground: false, car: false, cockpit: true });
    const nose = readPass(camera, W, H, { ground: false, car: true, cockpit: false, onlySet: new Set([ID.BODY, ID.CAR_OTHER, ID.BEAD, ID.HEADREST]) });
    let glassOnly = null;
    if (modelInfo.kind === 'p26') glassOnly = readPass(camera, W, H, { ground: false, car: true, cockpit: false, only: ID.GLASS });
    if (cfg.idImage) images.id = idImage(comp, W, H);
    const metrics = measure({ cfg, W, H, camera, eye, comp, glb, whl, nose, glassOnly, ends: view.ends });
    metrics.camera = { eye: eye.toArray().map((v) => +v.toFixed(4)), fovV: +camera.fov.toFixed(3), aspect: +camera.aspect.toFixed(4),
        fovH: +deg(2 * Math.atan(Math.tan(THREE.MathUtils.degToRad(camera.fov) / 2) * camera.aspect)).toFixed(3),
        wheelScale: +cockpit.steeringWheel.scale.x.toFixed(4), wheelY: +cockpit.steeringWheel.position.y.toFixed(4),
        headYawDeg: cfg.yawDeg ?? 0 };
    teardown(view);
    return { metrics, images };
}

function scaledPng(source, scale) {
    if (scale >= 1) return source.toDataURL('image/png');
    const c = document.createElement('canvas');
    c.width = Math.round(source.width * scale);
    c.height = Math.round(source.height * scale);
    c.getContext('2d').drawImage(source, 0, 0, c.width, c.height);
    return c.toDataURL('image/png');
}

function idImage(buf, W, H) {
    const c = document.createElement('canvas');
    c.width = W;
    c.height = H;
    const ctx = c.getContext('2d');
    const img = ctx.createImageData(W, H);
    const pal = { 0: [120, 170, 220], 1: [85, 87, 91], 2: [230, 60, 40], 3: [250, 200, 0], 4: [255, 120, 0], 5: [120, 120, 120], 6: [90, 90, 90],
        7: [80, 220, 255], 8: [255, 0, 0], 9: [20, 20, 20], 10: [40, 40, 40], 11: [20, 20, 20], 12: [40, 40, 40], 13: [160, 60, 200],
        20: [60, 200, 90], 21: [240, 240, 240], 22: [30, 90, 60], 23: [60, 60, 160] };
    for (let y = 0; y < H; y++) {
        for (let x = 0; x < W; x++) {
            const i = at(buf, W, H, x, y);
            const c3 = pal[Math.round(buf[i])] ?? [255, 0, 255];
            img.data.set([...c3, 255], (y * W + x) * 4);
        }
    }
    ctx.putImageData(img, 0, 0);
    return c.toDataURL('image/png');
}

// ------------------------------------------------------------------ measurements
function measure({ cfg, W, H, camera, eye, comp, glb, whl, nose, glassOnly, ends }) {
    const M = {};
    const legacy = modelInfo.kind === 'car.glb';
    const idOf = (buf, x, y) => Math.round(buf[at(buf, W, H, x, y)]);
    const posOf = (buf, x, y) => {
        const i = at(buf, W, H, x, y);
        return [buf[i + 1], buf[i + 2], buf[i + 3]];
    };
    const slopeDeg = (p) => -deg(Math.atan((p[1] - eye.y) / Math.max(1e-6, p[2] - eye.z)));
    // Slope of the view ray through a continuous pixel position (x, y from the top-left corner): the silhouette sits
    // on the boundary between the last background row and the first body row (y = that row's top edge), which halves
    // the quantisation of taking the body pixel's centre ray.
    const ray = new THREE.Vector3();
    const rayDeg = (xPx, yPx) => {
        ray.set((xPx / W) * 2 - 1, 1 - (yPx / H) * 2, 0.5).unproject(camera).sub(eye);
        return -deg(Math.atan(ray.y / Math.max(1e-6, ray.z)));
    };
    const isBodyish = (id) => id === ID.BODY || id === ID.CAR_OTHER || id === ID.BEAD || id === ID.HEADREST;
    // A body pixel that belongs to the nose/chassis silhouette (cockpit-framing-selftest: y > 0.45, ahead of the
    // eye by > 0.15 m, |x| < 0.6). the legacy baseline car.glb's hoop is part of its body mesh: above 0.70 m it counts as halo.
    const isNose = (id, p) => isBodyish(id) && p[1] > 0.45 && p[1] < 0.70 && p[2] > eye.z + 0.15 && Math.abs(p[0]) < 0.6;
    const isHalo = (id, p) => id === ID.HALO || id === ID.PILLAR || (legacy && isBodyish(id) && p[1] >= 0.70);

    // 1. Silhouette over the wheel top-edge columns (both framings), in the selftest's slope convention.
    const colPx = [];
    for (const f of ['full', 'close']) for (const p of ends[f]) colPx.push(project(camera, p, W, H).px);
    const c0 = Math.max(0, Math.floor(Math.min(...colPx)));
    const c1 = Math.min(W - 1, Math.ceil(Math.max(...colPx)));
    const silRow = new Int32Array(W).fill(-1);
    const silDegCol = new Float64Array(W).fill(NaN);
    for (let x = 0; x < W; x++) {
        for (let y = 0; y < H; y++) {
            const id = idOf(nose, x, y);
            if (id === 0) continue;
            const p = posOf(nose, x, y);
            if (isNose(id, p)) {
                silRow[x] = y;
                silDegCol[x] = y > 0 ? rayDeg(x + 0.5, y) : slopeDeg(p);
                break;
            }
        }
    }
    let worst = -Infinity;
    let worstX = -1;
    let bestAhead = NaN;
    for (let x = c0; x <= c1; x++) {
        if (!Number.isFinite(silDegCol[x])) continue;
        if (silDegCol[x] > worst) {
            worst = silDegCol[x];
            worstX = x;
        }
    }
    const cx = Math.round(W / 2);
    bestAhead = silDegCol[cx];
    const rimDeg = -deg(Math.atan(CKP.WHEEL_TOP_RIM_SLOPE));
    const silProfile = {};
    for (let k = 0; k <= 6; k++) {
        const x = Math.round(c0 + (k / 6) * (c1 - c0));
        silProfile[r2((x / W) * 100)] = r3(silDegCol[x]);
    }
    M.silhouette = { aheadDeg: r3(bestAhead), worstDeg: r3(worst), worstXPct: r2((worstX / W) * 100), columnsPct: [r2((c0 / W) * 100), r2((c1 / W) * 100)],
        profileDeg: silProfile,
        rimLineDeg: r3(rimDeg), rimClearanceDeg: r3(rimDeg - worst), aheadRowPct: r2((silRow[cx] / H) * 100) };

    // 2. Wheel top edge (actual) per column and its clearance to the silhouette.
    const wheelTop = new Int32Array(W).fill(-1);
    for (let x = 0; x < W; x++) {
        for (let y = 0; y < H; y++) {
            const id = idOf(whl, x, y);
            if (id === ID.CK_WHEEL) {
                wheelTop[x] = y;
                break;
            }
        }
    }
    let minGap = Infinity;
    for (let x = c0; x <= c1; x++) if (wheelTop[x] >= 0 && silRow[x] >= 0) minGap = Math.min(minGap, wheelTop[x] - silRow[x]);
    const wt = wheelTop[cx];
    M.wheel = { topRowPctCentre: r2((wt / H) * 100), minRowsBelowSilhouette: minGap === Infinity ? null : minGap,
        topDegCentre: wt >= 0 ? r3(slopeDeg(posOf(whl, cx, wt))) : null };
    M.deckBandPct = wt >= 0 && silRow[cx] >= 0 ? r2(((wt - silRow[cx]) / H) * 100) : null;

    // 2b. Nose above the wheel (lead decision D2, framing study): per column, the sight line of the nose/chassis
    // silhouette against the top of the wheel assembly (wheel + hands, cockpit-only pass), both at the top edge of
    // their first pixel row. clearDeg > 0: that many degrees of nose show above the wheel. A column without a wheel
    // pixel is unobstructed (+Inf); a column without nose is -Inf (no car presence).
    const assemblyTop = new Int32Array(W).fill(-1);
    for (let x = 0; x < W; x++) {
        for (let y = 0; y < H; y++) {
            const id = idOf(whl, x, y);
            if (id === ID.CK_WHEEL || id === ID.CK_HANDS) {
                assemblyTop[x] = y;
                break;
            }
        }
    }
    const clearCol = new Float64Array(W);
    for (let x = 0; x < W; x++) {
        if (!Number.isFinite(silDegCol[x])) clearCol[x] = -Infinity;
        else if (assemblyTop[x] < 0) clearCol[x] = Infinity;
        else clearCol[x] = rayDeg(x + 0.5, assemblyTop[x]) - silDegCol[x];
    }
    const bandMin = (a, b) => {
        let v = Infinity;
        let at = -1;
        for (let x = Math.round(W * a); x < Math.round(W * b); x++) {
            if (clearCol[x] < v) {
                v = clearCol[x];
                at = x;
            }
        }
        return { minDeg: Number.isFinite(v) ? r3(v) : v === Infinity ? 'unobstructed' : 'no nose', atXPct: at >= 0 ? r2((at / W) * 100) : null };
    };
    // contiguous columns with clearDeg >= limit around `from`: [from %, to %, width %]
    const runIdx = (from, limit) => {
        let a = from;
        let b = from;
        while (a > 0 && clearCol[a - 1] >= limit) a--;
        while (b < W - 1 && clearCol[b + 1] >= limit) b++;
        return [a, b];
    };
    const runPct = ([a, b]) => [r2((a / W) * 100), r2(((b + 1) / W) * 100), r2(((b + 1 - a) / W) * 100)];
    const run = (from, limit) => (clearCol[from] >= limit ? runPct(runIdx(from, limit)) : null);
    let widest = null;
    for (let x = 0; x < W; x++) {
        if (!(clearCol[x] >= 0.5)) continue;
        const [a, b] = runIdx(x, 0.5);
        if (!widest || b - a > widest[1] - widest[0]) widest = [a, b];
        x = b;
    }
    widest = widest ? runPct(widest) : null;
    const clearProfile = {};
    for (let k = 30; k <= 70; k += 2.5) {
        const x = Math.min(W - 1, Math.round((k / 100) * W));
        clearProfile[k] = Number.isFinite(clearCol[x]) ? r3(clearCol[x]) : String(clearCol[x]);
        clearProfile[`sil${k}`] = r3(silDegCol[x]);
    }
    // the silhouette's world point per 1 % column over x 30-70 % (G1 form targets): [x, y, z, silDeg, assembly top deg]
    const silhouettePoints = {};
    for (let k = 30; k <= 70; k++) {
        const x = Math.min(W - 1, Math.round((k / 100) * W));
        if (silRow[x] < 0) continue;
        silhouettePoints[k] = [...posOf(nose, x, silRow[x]).map((v) => +v.toFixed(5)), r3(silDegCol[x]),
            assemblyTop[x] >= 0 ? r3(rayDeg(x + 0.5, assemblyTop[x])) : null];
    }
    M.noseOverWheel = { central20: bandMin(0.4, 0.6), central10: bandMin(0.45, 0.55), wheelColumns: bandMin(c0 / W, (c1 + 1) / W),
        runAtCentre05: run(cx, 0.5), widestRun05: widest, profileDeg: clearProfile,
        assemblyTopDegCentre: assemblyTop[cx] >= 0 ? r3(rayDeg(cx + 0.5, assemblyTop[cx])) : null, silhouettePoints };

    // 2c. The steering wheel's extent (lead decision D7: the whole wheel on screen in 'full'): its visible meshes'
    // vertices projected (exact, may run off the frame), and the wheel's own pixels in the cockpit-only pass (the
    // gloves cover part of it there). Pixels from the top-left corner; margins < 0 = cut by that frame edge.
    const vb = [Infinity, Infinity, -Infinity, -Infinity];
    const pv = new THREE.Vector3();
    cockpit.steeringWheel.traverseVisible((o) => {
        if (!o.isMesh || cockpitId(o) !== ID.CK_WHEEL) return;
        const pos = o.geometry.getAttribute('position');
        for (let i = 0; i < pos.count; i++) {
            pv.fromBufferAttribute(pos, i).applyMatrix4(o.matrixWorld).project(camera);
            const px = (pv.x * 0.5 + 0.5) * W;
            const py = (0.5 - pv.y * 0.5) * H;
            vb[0] = Math.min(vb[0], px);
            vb[1] = Math.min(vb[1], py);
            vb[2] = Math.max(vb[2], px);
            vb[3] = Math.max(vb[3], py);
        }
    });
    const pb = [Infinity, Infinity, -Infinity, -Infinity];
    for (let y = 0; y < H; y++) {
        for (let x = 0; x < W; x++) {
            if (idOf(whl, x, y) !== ID.CK_WHEEL) continue;
            pb[0] = Math.min(pb[0], x);
            pb[1] = Math.min(pb[1], y);
            pb[2] = Math.max(pb[2], x + 1);
            pb[3] = Math.max(pb[3], y + 1);
        }
    }
    const margins = (b) => ({ left: r2(b[0]), top: r2(b[1]), right: r2(W - b[2]), bottom: r2(H - b[3]) });
    M.wheelBox = { size: [W, H], vertexBoxPx: vb.map(r2), vertexMarginsPx: margins(vb),
        pixelBoxPx: pb[0] === Infinity ? null : pb, pixelMarginsPx: pb[0] === Infinity ? null : margins(pb),
        widthPct: r2(((vb[2] - vb[0]) / W) * 100), heightPct: r2(((vb[3] - vb[1]) / H) * 100),
        whole: vb[0] >= 0 && vb[1] >= 0 && vb[2] <= W && vb[3] <= H };

    // 3. Horizon and the coaming front.
    M.horizonPct = r2(project(camera, eye.clone().add(new THREE.Vector3(0, 0, 1000)), W, H).y);
    // the opening's front edge on the centreline: the legacy baseline car.glb's measured edge, or the P26 design edge (server.mjs profile shim)
    const coaming = new THREE.Vector3(...FRAMING.COCKPIT_OPENING[FRAMING.COCKPIT_OPENING.length - 1]);
    const cp = project(camera, coaming, W, H);
    M.coamingFront = { x: r2(cp.x), y: r2(cp.y), point: coaming.toArray().map((v) => +v.toFixed(4)) };

    // 4. Visible tyres (composite pass).
    const tyres = {};
    for (const [name, id] of [['fl', ID.TYRE_FL], ['fr', ID.TYRE_FR]]) {
        let n = 0;
        let x0 = Infinity;
        let x1 = -Infinity;
        let top = Infinity;
        for (let y = 0; y < H; y++) {
            for (let x = 0; x < W; x++) {
                if (idOf(comp, x, y) !== id) continue;
                n++;
                x0 = Math.min(x0, x);
                x1 = Math.max(x1, x);
                top = Math.min(top, y);
            }
        }
        // The tyre's visible top: its pixels within 0.6% of the frame height under the topmost one, i.e. the tread
        // crown line (spec §1.4 "tyre top x" = the tread's inner / outer edge at the top, Y 630 / 910).
        let b0 = Infinity;
        let b1 = -Infinity;
        if (n) {
            const band = top + Math.max(1, Math.round(0.006 * H));
            for (let y = top; y <= band; y++) {
                for (let x = 0; x < W; x++) {
                    if (idOf(comp, x, y) !== id) continue;
                    b0 = Math.min(b0, x);
                    b1 = Math.max(b1, x);
                }
            }
        }
        tyres[name] = n ? { pixels: n, xPct: [r2((x0 / W) * 100), r2((x1 / W) * 100)], topPct: r2((top / H) * 100),
            topBandXPct: [r2((b0 / W) * 100), r2((b1 / W) * 100)] } : { pixels: 0 };
    }
    M.tyres = tyres;

    // 5. FW endplate knees (P26: design points; legacy baseline car.glb: the topmost outboard FW pixel per side).
    M.knees = {};
    for (const side of [-1, 1]) {
        const name = side < 0 ? 'L' : 'R';  // L = FIA -Y = game +X
        if (!legacy) {
            const kf = P26 ? P26.kneeFia : [-750, 655, 368];
            const k = fiaToGame([kf[0], side * kf[1], kf[2]]);
            const kp = project(camera, k, W, H);
            const kx = Math.round(kp.px);
            const ky = Math.round(kp.py);
            let visible = false;
            if (kx >= 0 && kx < W && ky >= 0 && ky < H) {
                for (let dy = -2; dy <= 2 && !visible; dy++) {
                    for (let dx = -2; dx <= 2 && !visible; dx++) {
                        const xx = Math.min(W - 1, Math.max(0, kx + dx));
                        const yy = Math.min(H - 1, Math.max(0, ky + dy));
                        const id = idOf(comp, xx, yy);
                        const p = posOf(comp, xx, yy);
                        if (CAR_IDS.has(id) && Math.hypot(p[0] - k.x, p[1] - k.y, p[2] - k.z) < 0.03) visible = true;
                    }
                }
            }
            const shoulder = kx >= 0 && kx < W ? silRow[kx] : -1;
            M.knees[name] = { x: r2(kp.x), y: r2(kp.y), visible, shoulderPct: shoulder >= 0 ? r2((shoulder / H) * 100) : null,
                clearPct: shoulder >= 0 ? r2(((shoulder - kp.py) / H) * 100) : null };
        } else {
            let best = null;
            for (let y = 0; y < H && !best; y++) {
                for (let x = 0; x < W; x++) {
                    const id = idOf(comp, x, y);
                    if (!isBodyish(id)) continue;
                    const p = posOf(comp, x, y);
                    if (p[1] < 0.45 && p[2] > 1.4 && Math.sign(p[0]) === -side && Math.abs(p[0]) > 0.35) {
                        best = { x: r2((x / W) * 100), y: r2((y / H) * 100), point: p.map((v) => +v.toFixed(3)), visible: true };
                        break;
                    }
                }
            }
            M.knees[name] = best ?? { visible: false };
        }
    }

    // 6. Halo hoop band (central 60% of the width) and the pillar width at 45% height.
    // Hoop band over the front span (x 35-65%: the columns the wheel and the view ahead use) and a profile of
    // its lowest row at 10% steps across the frame.
    const hoopRows = (xa, xb) => {
        let t = Infinity;
        let l = -Infinity;
        for (let y = 0; y < H; y++) {
            for (let x = Math.round(W * xa); x < Math.round(W * xb); x++) {
                const id = idOf(glb, x, y);
                if (!id || id === ID.PILLAR) continue;
                if (isHalo(id, posOf(glb, x, y))) {
                    t = Math.min(t, y);
                    l = Math.max(l, y);
                }
            }
        }
        return [t, l];
    };
    const [hoopTop, hoopLow] = hoopRows(0.35, 0.65);
    const hoopProfile = {};
    for (let k = 0; k <= 10; k++) {
        const x = Math.min(W - 1, Math.round((k / 10) * W));
        let low = -1;
        for (let y = 0; y < H; y++) {
            const id = idOf(glb, x, y);
            if (id && id !== ID.PILLAR && isHalo(id, posOf(glb, x, y))) low = y;
        }
        hoopProfile[k * 10] = low >= 0 ? r2((low / H) * 100) : null;
    }
    const row45 = Math.round(H * 0.45);
    let pillarN = 0;
    let px0 = Infinity;
    let px1 = -Infinity;
    for (let x = 0; x < W; x++) {
        const id = idOf(comp, x, row45);
        if (id === ID.PILLAR || (!legacy && id === ID.HALO && Math.abs(x - W / 2) < W * 0.1)) {
            pillarN++;
            px0 = Math.min(px0, x);
            px1 = Math.max(px1, x);
        }
    }
    let pillarTop = Infinity;
    let pillarLow = -Infinity;
    for (let y = 0; y < H; y++) {
        for (let x = Math.round(W * 0.35); x < Math.round(W * 0.65); x++) {
            if (idOf(comp, x, y) === ID.PILLAR) {
                pillarTop = Math.min(pillarTop, y);
                pillarLow = Math.max(pillarLow, y);
            }
        }
    }
    M.halo = { hoopBandPct: hoopTop === Infinity ? null : [r2((hoopTop / H) * 100), r2((hoopLow / H) * 100)], hoopLowestByColumnPct: hoopProfile,
        pillarWidthPctAt45: r2((pillarN / W) * 100), pillarXPct: pillarN ? [r2((px0 / W) * 100), r2((px1 / W) * 100)] : null,
        pillarYPct: pillarTop === Infinity ? null : [r2((pillarTop / H) * 100), r2((pillarLow / H) * 100)] };

    // 7. Depth: farthest visible car pixel, nearest visible road (composite).
    let far = 0;
    let farP = null;
    let near = Infinity;
    let nearP = null;
    let nearCentre = Infinity;
    // framing study: nearest road per 10%-wide strip and the road pixels nearer than 3.0 m (the §5.5 limit)
    const strips = Array.from({ length: 10 }, () => ({ near: Infinity, under3: 0 }));
    for (let y = 0; y < H; y++) {
        for (let x = 0; x < W; x++) {
            const i = at(comp, W, H, x, y);
            const id = Math.round(comp[i]);
            if (id === 0 || COCKPIT_IDS.has(id)) continue;
            const d = Math.hypot(comp[i + 1] - eye.x, comp[i + 2] - eye.y, comp[i + 3] - eye.z);
            if (CAR_IDS.has(id)) {
                if (d > far) {
                    far = d;
                    farP = [r2((x / W) * 100), r2((y / H) * 100), id];
                }
            } else if (id === ID.GROUND) {
                if (d < near) {
                    near = d;
                    nearP = [r2((x / W) * 100), r2((y / H) * 100)];
                }
                if (Math.abs(x - cx) <= 1) nearCentre = Math.min(nearCentre, d);
                const st = strips[Math.min(9, Math.floor((x / W) * 10))];
                st.near = Math.min(st.near, d);
                if (d < 3.0) st.under3++;
            }
        }
    }
    M.depth = { farthestCar: r3(far), farthestAt: farP, nearestRoad: r3(near), nearestRoadAt: nearP,
        nearestRoadCentre: nearCentre === Infinity ? null : r3(nearCentre),
        nearestRoadByStrip: strips.map((st) => (st.near === Infinity ? null : r3(st.near))), roadPixelsUnder3m: strips.map((st) => st.under3) };

    // 8. Mirrors (P26: body pixels inside the mirror zone; FIA X 990-1360, |Y| >= 360, Z >= 590) and the glass.
    if (!legacy) {
        const lo = new THREE.Vector3(Infinity, Infinity, Infinity);
        const hi = new THREE.Vector3(-Infinity, -Infinity, -Infinity);
        for (const X of [990, 1360]) for (const Y of [250, 720]) for (const Z of [610, 740]) {
            const g = fiaToGame([X, Y, Z]);
            lo.min(new THREE.Vector3(-Math.abs(g.x), g.y, g.z));
            hi.max(new THREE.Vector3(Math.abs(g.x), g.y, g.z));
        }
        // Mirror housings and stays: body pixels outboard of the cockpit rim (|Y| > 350) in X 990-1360, above the
        // inlet cowl skin (Z 610+). The GLB carries no mirror node for them (they are in `body`).
        const inZone = (p) => Math.abs(p[0]) >= 350 * frameFit.S && Math.abs(p[0]) <= hi.x && p[1] >= lo.y && p[1] <= hi.y && p[2] >= lo.z && p[2] <= hi.z;
        const tyreCols = [];
        for (const t of Object.values(tyres)) if (t.pixels) tyreCols.push([t.xPct[0], t.xPct[1]]);
        let n = 0;
        let topInTyreCols = Infinity;
        let bx0 = Infinity;
        let bx1 = -Infinity;
        let by0 = Infinity;
        for (let y = 0; y < H; y++) {
            for (let x = 0; x < W; x++) {
                const id = idOf(comp, x, y);
                if (!(id === ID.BODY || id === ID.GLASS || id === ID.LIGHTS)) continue;
                const p = posOf(comp, x, y);
                if (id === ID.BODY && !inZone(p)) continue;
                n++;
                bx0 = Math.min(bx0, x);
                bx1 = Math.max(bx1, x);
                by0 = Math.min(by0, y);
                const xp = (x / W) * 100;
                if (tyreCols.some(([a, b]) => xp >= a && xp <= b)) topInTyreCols = Math.min(topInTyreCols, (y / H) * 100);
            }
        }
        let glassVis = 0;
        let glassAll = 0;
        if (glassOnly) {
            for (let y = 0; y < H; y++) {
                for (let x = 0; x < W; x++) {
                    if (Math.round(glassOnly[at(glassOnly, W, H, x, y)]) === ID.GLASS) glassAll++;
                    if (idOf(comp, x, y) === ID.GLASS) glassVis++;
                }
            }
        }
        // Vertex level: every housing / stay vertex (mirror zone) and every glass vertex, projected.
        const proj = (list) => {
            let inFrame = 0;
            let x0 = Infinity;
            let x1 = -Infinity;
            let y0 = Infinity;
            let y1 = -Infinity;
            let aboveMidInTyreCols = 0;
            for (const v of list) {
                const q = project(camera, v, W, H);
                if (!q.inFront) continue;
                if (q.x < 0 || q.x > 100 || q.y < 0 || q.y > 100) continue;
                inFrame++;
                x0 = Math.min(x0, q.x);
                x1 = Math.max(x1, q.x);
                y0 = Math.min(y0, q.y);
                y1 = Math.max(y1, q.y);
                if (q.y < 50 && tyreCols.some(([a, b]) => q.x >= a && q.x <= b)) aboveMidInTyreCols++;
            }
            return { vertices: list.length, inFrame, boxPct: inFrame ? [r2(x0), r2(y0), r2(x1), r2(y1)] : null, aboveMidInTyreCols };
        };
        const vs = vertexSets ?? { glassL: [], glassR: [], mirrorL: [], mirrorR: [] };
        const verts = { mirrorL: proj(vs.mirrorL), mirrorR: proj(vs.mirrorR), glassL: proj(vs.glassL), glassR: proj(vs.glassR) };
        M.mirrors = { pixels: n, boxPct: n ? [r2((bx0 / W) * 100), r2((by0 / H) * 100), r2((bx1 / W) * 100)] : null, vertices: verts,
            highestInTyreColumnsPct: topInTyreCols === Infinity ? null : r2(topInTyreCols),
            glass: { visiblePixels: glassVis, unoccludedPixels: glassAll, visibleFraction: glassAll ? r3(glassVis / glassAll) : null } };
        if (glassOnly) M.mirrors.glassBySide = glassBySide({ W, H, camera, comp, glassOnly, idOf, posOf });
    }
    return M;
}

// Mirror glass per side (lead decision D3, framing study). visibleOfWhole = composite glass pixels over the glass's
// WHOLE projected area, frame crop included: the front-facing glass triangles projected and summed (area), and clipped
// to the frame (inFrame; cross-check: the glass-only pass's pixel count). Occluders: what the composite shows where
// the glass-only pass has glass.
function glassBySide({ W, H, camera, comp, glassOnly, idOf, posOf }) {
    const out = {};
    for (const s of ['L', 'R']) out[s] = { glassOnlyPx: 0, visiblePx: 0, occludedBy: {}, areaPx: 0, inFramePx: 0, behindEye: 0 };
    const name = (id) => ({ [ID.HALO]: 'halo', [ID.PILLAR]: 'halo', [ID.TYRE_FL]: 'tyre', [ID.TYRE_FR]: 'tyre', [ID.CK_WHEEL]: 'wheel',
        [ID.CK_HANDS]: 'hands', [ID.CK_SHELL]: 'shell', [ID.CK_OTHER]: 'cockpit' }[id] ?? (id === 0 || id === ID.GROUND ? 'none' : 'body'));
    for (let y = 0; y < H; y++) {
        for (let x = 0; x < W; x++) {
            if (Math.round(glassOnly[at(glassOnly, W, H, x, y)]) !== ID.GLASS) continue;
            const side = glassOnly[at(glassOnly, W, H, x, y) + 1] > 0 ? 'L' : 'R';
            const o = out[side];
            o.glassOnlyPx++;
            const id = idOf(comp, x, y);
            if (id === ID.GLASS && (posOf(comp, x, y)[0] > 0 ? 'L' : 'R') === side) o.visiblePx++;
            else {
                o.occludedBy[name(id)] = (o.occludedBy[name(id)] ?? 0) + 1;
                if (name(id) === 'body') {
                    // world box of the covering body pixels (the analysis converts it to FIA mm)
                    const q = posOf(comp, x, y);
                    const b = o.bodyBox ?? (o.bodyBox = [Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity]);
                    for (let k = 0; k < 3; k++) {
                        b[k] = Math.min(b[k], q[k]);
                        b[k + 3] = Math.max(b[k + 3], q[k]);
                    }
                }
            }
        }
    }
    const view = camera.matrixWorldInverse;
    const a = new THREE.Vector3();
    const tri = [new THREE.Vector3(), new THREE.Vector3(), new THREE.Vector3()];
    const polyArea = (p) => {
        let s = 0;
        for (let i = 0; i < p.length; i++) {
            const [x0, y0] = p[i];
            const [x1, y1] = p[(i + 1) % p.length];
            s += x0 * y1 - x1 * y0;
        }
        return Math.abs(s) / 2;
    };
    const clip = (poly) => {
        let p = poly;
        for (const [inside, cut] of [
            [(q) => q[0] >= 0, (q, r) => { const t = (0 - q[0]) / (r[0] - q[0]); return [0, q[1] + t * (r[1] - q[1])]; }],
            [(q) => q[0] <= W, (q, r) => { const t = (W - q[0]) / (r[0] - q[0]); return [W, q[1] + t * (r[1] - q[1])]; }],
            [(q) => q[1] >= 0, (q, r) => { const t = (0 - q[1]) / (r[1] - q[1]); return [q[0] + t * (r[0] - q[0]), 0]; }],
            [(q) => q[1] <= H, (q, r) => { const t = (H - q[1]) / (r[1] - q[1]); return [q[0] + t * (r[0] - q[0]), H]; }],
        ]) {
            const next = [];
            for (let i = 0; i < p.length; i++) {
                const cur = p[i];
                const prev = p[(i + p.length - 1) % p.length];
                if (inside(cur)) {
                    if (!inside(prev)) next.push(cut(prev, cur));
                    next.push(cur);
                } else if (inside(prev)) next.push(cut(prev, cur));
            }
            p = next;
            if (!p.length) break;
        }
        return p;
    };
    for (const mesh of glassMeshes) {
        const pos = mesh.geometry.getAttribute('position');
        const index = mesh.geometry.index;
        const count = index ? index.count : pos.count;
        for (let t = 0; t < count; t += 3) {
            let behind = false;
            let cxw = 0;
            const px = [];
            for (let k = 0; k < 3; k++) {
                const vi = index ? index.getX(t + k) : t + k;
                tri[k].fromBufferAttribute(pos, vi).applyMatrix4(mesh.matrixWorld);
                cxw += tri[k].x / 3;
                a.copy(tri[k]).applyMatrix4(view);
                if (a.z > -camera.near) behind = true;
                const q = tri[k].clone().project(camera);
                px.push([(q.x * 0.5 + 0.5) * W, (0.5 - q.y * 0.5) * H]);
            }
            const o = out[cxw > 0 ? 'L' : 'R'];
            if (behind) {
                o.behindEye++;
                continue;
            }
            // front-facing (FrontSide: counter-clockwise in NDC, i.e. clockwise with y down)
            const signed = (px[1][0] - px[0][0]) * (px[2][1] - px[0][1]) - (px[2][0] - px[0][0]) * (px[1][1] - px[0][1]);
            if (signed >= 0) continue;
            o.areaPx += polyArea(px);
            o.inFramePx += polyArea(clip(px));
        }
    }
    for (const o of Object.values(out)) {
        o.inFrameFraction = o.areaPx ? r3(o.inFramePx / o.areaPx) : null;
        o.visibleOfWhole = o.areaPx ? r3(o.visiblePx / o.areaPx) : null;
        o.visibleOfInFrame = o.glassOnlyPx ? r3(o.visiblePx / o.glassOnlyPx) : null;
        if (o.bodyBox) o.bodyBox = o.bodyBox.map((v) => +v.toFixed(4));
        o.areaPx = Math.round(o.areaPx);
        o.inFramePx = Math.round(o.inFramePx);
    }
    return out;
}

function r2(v) { return Number.isFinite(v) ? Math.round(v * 100) / 100 : null; }
function r3(v) { return Number.isFinite(v) ? Math.round(v * 1000) / 1000 : null; }

// ------------------------------------------------------------------ calibration against an in-game screenshot
async function imagePixels(src, box, w, h) {
    const img = new Image();
    img.src = src;
    await img.decode();
    const [bx0, by0, bx1, by1] = box ?? [0, 0, img.width, img.height];
    const c = document.createElement('canvas');
    c.width = w;
    c.height = h;
    const ctx = c.getContext('2d', { willReadFrequently: true });
    ctx.drawImage(img, bx0, by0, bx1 - bx0, by1 - by0, 0, 0, w, h);
    return ctx.getImageData(0, 0, w, h).data;
}

function edges(rgba, w, h) {
    const g = new Float32Array(w * h);
    for (let i = 0; i < w * h; i++) g[i] = 0.2126 * rgba[i * 4] + 0.7152 * rgba[i * 4 + 1] + 0.0722 * rgba[i * 4 + 2];
    const e = new Float32Array(w * h);
    for (let y = 1; y < h - 1; y++) {
        for (let x = 1; x < w - 1; x++) {
            const i = y * w + x;
            const gx = g[i - w + 1] + 2 * g[i + 1] + g[i + w + 1] - g[i - w - 1] - 2 * g[i - 1] - g[i + w - 1];
            const gy = g[i + w - 1] + 2 * g[i + w] + g[i + w + 1] - g[i - w - 1] - 2 * g[i - w] - g[i - w + 1];
            e[i] = Math.hypot(gx, gy);
        }
    }
    return e;
}

// Shift (dx, dy) of the harness render that best matches the reference screenshot's edges (normalised
// cross-correlation over a mask), searched at half resolution then refined at full resolution.
function bestShift(ref, har, mask, w, h, range) {
    const score = (dx, dy, step) => {
        let sab = 0;
        let saa = 0;
        let sbb = 0;
        for (let y = range; y < h - range; y += step) {
            for (let x = range; x < w - range; x += step) {
                const i = y * w + x;
                if (!mask[i]) continue;
                const a = har[i];
                const b = ref[(y + dy) * w + (x + dx)];
                sab += a * b;
                saa += a * a;
                sbb += b * b;
            }
        }
        return saa && sbb ? sab / Math.sqrt(saa * sbb) : 0;
    };
    let best = [0, 0, score(0, 0, 2)];
    for (let dy = -range; dy <= range; dy += 2) {
        for (let dx = -range; dx <= range; dx += 2) {
            const v = score(dx, dy, 2);
            if (v > best[2]) best = [dx, dy, v];
        }
    }
    let fine = [best[0], best[1], score(best[0], best[1], 1)];
    for (let dy = best[1] - 2; dy <= best[1] + 2; dy++) {
        for (let dx = best[0] - 2; dx <= best[0] + 2; dx++) {
            const v = score(dx, dy, 1);
            if (v > fine[2]) fine = [dx, dy, v];
        }
    }
    return { dx: fine[0], dy: fine[1], ncc: r3(fine[2]), ncc_at_zero: r3(score(0, 0, 1)) };
}

async function register(refSrc, refBox, beautySrc, idSrc, range = 24) {
    const [w, h] = [refBox[2] - refBox[0], refBox[3] - refBox[1]];
    const ref = edges(await imagePixels(refSrc, refBox, w, h), w, h);
    const har = edges(await imagePixels(beautySrc, null, w, h), w, h);
    const ids = await imagePixels(idSrc, null, w, h);
    // idImage() palette: cockpit layers are green / white / dark green / blue; the halo (hoop yellow, pillar and the
    // onboard halo loft orange) is registered on its own (review W0-C m8: camera.js draws the onboard halo as its own
    // loft, so its fit says nothing about the GLB's); the rest that is not sky or road is car.
    const cls = (i) => {
        const [r, g, b] = [ids[i * 4], ids[i * 4 + 1], ids[i * 4 + 2]];
        if ((r === 120 && g === 170 && b === 220) || (r === 85 && g === 87 && b === 91)) return 0;
        if ((r === 60 && g === 200 && b === 90) || (r === 240 && g === 240 && b === 240) || (r === 30 && g === 90 && b === 60) || (r === 60 && g === 60 && b === 160)) return 2;
        if ((r === 250 && g === 200 && b === 0) || (r === 255 && g === 120 && b === 0)) return 3;
        return 1;
    };
    const car = new Uint8Array(w * h);
    const ckp = new Uint8Array(w * h);
    const halo = new Uint8Array(w * h);
    for (let i = 0; i < w * h; i++) {
        const c = cls(i);
        if (c === 1) car[i] = 1;
        if (c === 2) ckp[i] = 1;
        if (c === 3) halo[i] = 1;
    }
    const count = (m) => m.reduce((a, b) => a + b, 0);
    return { size: [w, h], car: bestShift(ref, har, car, w, h, range), cockpit: bestShift(ref, har, ckp, w, h, range),
        halo: count(halo) ? bestShift(ref, har, halo, w, h, range) : null,
        carPixels: count(car), cockpitPixels: count(ckp), haloPixels: count(halo) };
}

async function contactSheet(items, cols, cellW) {
    // items: [{url, label}] -> one PNG grid (review aid).
    const imgs = await Promise.all(items.map(async (it) => {
        const im = new Image();
        im.src = it.url;
        await im.decode();
        return im;
    }));
    const rows = Math.ceil(items.length / cols);
    const rowH = [];
    for (let r = 0; r < rows; r++) {
        rowH.push(Math.round(cellW * Math.max(...imgs.slice(r * cols, r * cols + cols).map((im) => im.height / im.width))));
    }
    const c = document.createElement('canvas');
    c.width = cols * cellW;
    c.height = rowH.reduce((a, h) => a + h + 18, 0);
    const ctx = c.getContext('2d');
    ctx.fillStyle = '#111';
    ctx.fillRect(0, 0, c.width, c.height);
    ctx.font = '12px sans-serif';
    imgs.forEach((im, k) => {
        const r = Math.floor(k / cols);
        const x = (k % cols) * cellW;
        const y = rowH.slice(0, r).reduce((a, h) => a + h + 18, 0);
        const h = Math.round(cellW * (im.height / im.width));
        ctx.drawImage(im, x, y + 18 + (rowH[r] - h) / 2, cellW, h);
        ctx.fillStyle = '#ddd';
        ctx.fillText(items[k].label, x + 4, y + 13);
    });
    return c.toDataURL('image/png');
}

window.harness = { load, shot, register, contactSheet, profile: PROFILE, ids: ID, frameFit, p26Profile: P26, shimLog: PROFILE_DATA.shimLog,
    internals: { THREE, scene, cockpit, renderer, composer, setupView, teardown, readPass, at, get rig() { return rig; } } };
window.harnessReady = true;
