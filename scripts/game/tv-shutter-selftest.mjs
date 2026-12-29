/**
 * The shutter of the television cameras (tvShutter.js) on the CPU, no browser:
 * the player's programs keep their text, only a session with the real world
 * has the finish, a pan smears by the way the picture goes while the shutter is
 * open, and a cut, a hold, a still camera and the followed car stay sharp.
 *
 *   node scripts/game/tv-shutter-selftest.mjs
 */

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as THREE from 'three';

import { stripSegment } from './glsl-comment-strip.mjs';
import { createGradePass, GRADE_SHADER } from '../../resources/js/game/postfx.js';
import { keepSkyStill } from '../../resources/js/game/skyClouds.js';
import { CIRCUITS } from '../../resources/js/game/circuits.js';
import { CALM_RED, createTvShutter, LONG_TRAILS, stretchAt, televisionText, TV_SHUTTER } from '../../resources/js/game/tvShutter.js';

const GAME = join(resolve(dirname(fileURLToPath(import.meta.url)), '..', '..'), 'resources', 'js', 'game');
const read = (file) => readFileSync(join(GAME, file), 'utf8').replaceAll('\r\n', '\n');
const grade = (options = {}) => createGradePass({ onboard: false, lensVeil: true, grade: { fineBlur: true }, ...options });
let checks = 0;
function check(name, test) {
    test();
    checks++;
    console.log(`✓ ${name}`);
}

/** A camera, a car it follows and their shutter. */
function scene() {
    const pass = grade();
    const shutter = createTvShutter(pass);
    const camera = new THREE.PerspectiveCamera(12, 16 / 9, 0.3, 6000);
    camera.position.set(0, 6, 0);
    const body = new THREE.Object3D();
    const rig = { body, descriptors: { bounds: { min: [-1, 0, -2.8], max: [1, 1, 2.8] } } };
    const { uniforms } = shutter.material;
    const frame = (yaw, { dt = 1 / 60, cut = 0, tv = true, trail = 0, red = 0 } = {}) => {
        camera.rotation.set(0, yaw, 0);
        camera.updateMatrixWorld();
        shutter.update(tv, dt, cut, camera, rig, trail, red);

        return uniforms.uTvShutter.value.x;
    };
    const seen = (point) => point.clone().project(camera);
    /** Shares of the picture's width that a place of the world is smeared over. */
    const smear = (point) => {
        const here = seen(point);
        const was = new THREE.Vector4(here.x, here.y, here.z, 1).applyMatrix4(uniforms.uTvWas.value);

        return Math.abs(here.x - was.x / was.w) / 2 * uniforms.uTvShutter.value.x * uniforms.uTvShutter.value.y;
    };
    /** The shader's place in the car's box, metres outside of it. */
    const outside = (point) => {
        const here = seen(point);
        const at = new THREE.Vector4(here.x, here.y, here.z, 1).applyMatrix4(uniforms.uTvCar.value);
        const box = uniforms.uTvBox.value;

        return Math.max(Math.abs(at.x / at.w) - box.x, Math.abs(at.y / at.w) - box.y, Math.abs(at.z / at.w) - box.z);
    };

    return { pass, shutter, camera, rig, frame, smear, outside };
}

check('the player\'s program keeps its text, and the television\'s has the shutter in the place of the streaks', () => {
    for (const still of [false, true]) {
        const pass = grade();
        if (still) {
            assert.ok(keepSkyStill(pass));
        }
        const before = pass.chaseMaterial.fragmentShader;
        const { material } = createTvShutter(pass);
        assert.equal(pass.chaseMaterial.fragmentShader, before);
        assert.equal(material.fragmentShader.split('col = tvPicture(uv);').length, 2);
        assert.ok(!material.fragmentShader.includes('uv - uCenter'), 'no streaks from the middle as well');
        assert.ok(material.fragmentShader.includes('col += lensVeil(veilGain, 0.0);'), 'the lens keeps its veil');
        assert.equal(material.uniforms.tDepth, pass.uniforms.tDepth, 'the inputs are the pass\'s own');
        assert.ok(pass.extraPrograms.includes(material), 'linked and warmed behind the loading screen');
    }
    assert.equal(televisionText('void main() { gl_FragColor = vec4(1.0); }'), null);
    // The build strips the shaders' comments and indents (vite.config.js glslCommentStrip).
    assert.ok(televisionText(stripSegment(GRADE_SHADER.fragmentShader, false)));
});

check('only a session with the real world has it, and only its television cameras draw with it', () => {
    const room = read('roomDesktop.js');
    assert.match(room, /if \(game\.natureLine\) \{\n\s*createTvShutter\(gradePass\);\n\s*\}/);
    assert.match(room, /const tv = game\.replay !== null && game\.tvDirector\?\.active === true && game\.replayView === 'tv';/);
    assert.match(room, /pass\.television\.update\(tv, dt, view\.cut, camera, game\.carRig, /);
    assert.match(read('postfx.js'), /const television = !onboard && this\.television\?\.on === true/);
    const { shutter, frame } = scene();
    assert.equal(shutter.on, false);
    frame(0);
    assert.equal(shutter.on, true);
    frame(0.01, { tv: false });
    assert.equal(shutter.on, false);
    assert.equal(frame(0.02), 0, 'the first picture after the player\'s camera has no frame before it');
});

check('a pan smears the far world by the way it goes while the shutter is open, at any frame rate', () => {
    for (const fps of [30, 60, 144]) {
        const { frame, smear, camera } = scene();
        const rate = 0.35;
        frame(0, { dt: 1 / fps });
        frame(rate / fps, { dt: 1 / fps });
        const far = new THREE.Vector3(0, 6, -1).applyQuaternion(camera.quaternion).multiplyScalar(900);
        const way = rate * TV_SHUTTER.tau / (2 * Math.tan(THREE.MathUtils.degToRad(camera.fov / 2)) * camera.aspect);
        assert.ok(Math.abs(smear(far) / way - 1) < 0.02, `${fps} pictures a second: ${smear(far)} against ${way}`);
    }
});

check('a cut, a hold and a camera that stands still are sharp', () => {
    const { frame, smear } = scene();
    frame(0);
    assert.equal(frame(1, { cut: 1 }), 0, 'a cut');
    assert.ok(frame(1.01, { cut: 1 }) > 0);
    assert.equal(frame(1.01, { cut: 1, dt: 0 }), 0, 'a hold');
    frame(0, { cut: 2 });
    frame(0, { cut: 2 });
    assert.ok(smear(new THREE.Vector3(3, 5, -200)) < 1e-9);
});

check('what lies in the car\'s box counts as the car, wherever it drives', () => {
    const { frame, outside, rig } = scene();
    rig.body.position.set(14, 0.4, -160);
    rig.body.rotation.set(0.02, 1.1, 0.01);
    frame(-0.05);
    frame(-0.06);
    const at = (x, y, z) => rig.body.localToWorld(new THREE.Vector3(x, y, z));
    for (const inside of [[0, 0.5, 0], [0.95, 0.05, 2.7], [-0.95, 0.9, -2.7]]) {
        assert.ok(outside(at(...inside)) <= 0, `${inside} is the car`);
    }
    assert.ok(Math.abs(outside(at(3, 0.5, 0)) - (2 - TV_SHUTTER.grow)) < 0.01, 'metres beside it');
});

check('the ground at the car keeps its shade under a lens beside the road, and runs by under one that rides', () => {
    const { frame, shutter, rig } = scene();
    const { value } = shutter.material.uniforms.uTvBeside;
    rig.body.position.set(0, 0.4, -80);
    frame(0);
    frame(0.01);
    assert.deepEqual([value.x, value.y], TV_SHUTTER.beside);
    rig.body.position.set(0, 5, 0.5);
    frame(0.02);
    assert.ok(value.y <= 0.1);
});

check('the longer trails and the calmer red lie on real stretches, and come and go over half a second within a shot', () => {
    for (const [slug, stretches, table] of [LONG_TRAILS, CALM_RED].flatMap((one) => Object.entries(one).map((entry) => [...entry, one]))) {
        assert.ok(CIRCUITS[slug], slug);
        for (const [from, to, much] of stretches) {
            assert.ok(from >= 0 && to > from && much > 0 && much <= 1, `${slug} ${from}`);
            assert.equal(stretchAt(table, slug, from), much);
        }
    }
    assert.deepEqual([2499, 2500, 2999, 3000].map((metre) => stretchAt(CALM_RED, 'imola', metre)), [0, 1, 1, 0]);
    assert.equal(stretchAt(LONG_TRAILS, 'nowhere', 100), 0);
    const { frame, shutter } = scene();
    const { value } = shutter.material.uniforms.uTvShutter;
    frame(0);
    frame(0.01, { trail: 1, red: 1 });
    const red = shutter.material.uniforms.uTvRed;
    assert.ok(red.value > 0 && red.value < 0.05);
    const first = value.w;
    assert.ok(first > TV_SHUTTER.share && first < TV_SHUTTER.share + 0.05);
    for (let i = 2; i < 40; i++) {
        frame(i / 100, { trail: 1 });
    }
    assert.ok(value.w > 0.94 && value.z > 0.4);
    frame(1, { trail: 0, cut: 1 });
    frame(1.01, { trail: 0, cut: 1 });
    assert.equal(red.value, 0);
    assert.equal(value.w, TV_SHUTTER.share, 'a cut brings the next shot its own');
});

console.log(`tv-shutter: ${checks} checks`);
