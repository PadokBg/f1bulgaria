/**
 * Step 7 W5.2: the desktop room, the lazy chunk only non-lowPower devices
 * import (roomStatic.js loadRoomDesktop). It holds the rendering code phones
 * never run: the composer and its passes (postfx.js and three's
 * EffectComposer, RenderPass, UnrealBloomPass and OutputPass) with their
 * per-frame feed, the CSM runtime (csm.js), the lightweight AA
 * (lightweightAa.js) and the photographed sky (HDRLoader with W5.7's
 * decoded-HDRI cache). Game reaches all of it through the module it receives
 * (Game.room), never through a static import.
 *
 * The code is moved, not changed: no shader text, program, pass order or
 * uniform value differs from the static build it came from (the room-split
 * selftest). A function that takes `game` reads and writes the Game's public
 * fields, as carFinish.js does.
 */

import * as THREE from 'three';
// HDRLoader = старият RGBELoader; RGBELoader в 0.180 е само shim, който
// предупреждава в конзолата при всяко създаване.
import { HDRLoader } from 'three/addons/loaders/HDRLoader.js';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';
import { PRESETS as ATMOSPHERE_PRESETS, weatherGrade } from './atmosphere.js';
import { CHASE_TUNING } from './camera.js';
import { haloVisibility } from './haloOccluders.js';
import { lensExposure } from './lensFlare.js';
import { jelloUniform, onboardPostView } from './onboardPostView.js';
import {
    bindGradeInputs,
    createGradePass,
    createLensGhostPass,
    createOnboardCarMask,
    gradeFor,
    ONBOARD_UNMASKED_SPEED,
    preserveSceneAlpha,
    setGrade,
    updateGradeView,
} from './postfx.js';
import { chassisVelocity, setGradeFlickerSafe } from './roomStatic.js';
import { CALM_RED, createTvShutter, LONG_TRAILS, stretchAt } from './tvShutter.js';

export { createCascadedShadows } from './csm.js';
export { createLightweightAa } from './lightweightAa.js';
export { compileGradePrograms } from './postfx.js';
// The Ultra chunk's padokComposer.js extends EffectComposer, which lives in this
// chunk (installUltraGtao). Rollup keeps a dynamic entry as its chunk's facade only
// while every binding other chunks take from the chunk is one of the entry's own
// exports (rollup Chunk.canModuleBeFacade); without this one the manifest would
// list the room as `_roomDesktop-<hash>.js` instead of under this module's path.
export { EffectComposer };

/**
 * The visor's milky veil (mist, fog, the inner glint's haze) is the sky's
 * light scattered in the film: the hemisphere sky colour at this share
 * (postfx.js view.veilColor, plan v2 §4.9).
 */
const VISOR_VEIL_SHARE = 0.25;

/** How long the loading screen waits for the photographed sky (ms). */
const HDRI_WAIT_MS = 6000;

// ── The composer ─────────────────────────────────────────────────────────

/**
 * #setupComposer's pass building, after its postFx gate: the scene and
 * ping-pong targets, the composer and its passes through OutputPass, sized
 * to the canvas and stored in the Game's fields (composer, composerTarget,
 * bloomPass, gradePass, onboardCarMask, lensGhostPass). Game keeps the two
 * gates, the coverage mask, the particles' depth and the exposure meter.
 *
 * @param {object} game The Game: canvas, renderer, scene, camera, circuit, atmosphere, carRig, flickerSafe,
 *        cockpitAllowed (no cockpit, no helmet view), onboardStyle, visualsV2 and gradeLift are read
 * @param {{strength: number, nightStrength: number, radius: number, threshold: number}} bloom Game.js BLOOM
 * @param {number} saturationScale The tone preset's saturation scale
 */
export function createDesktopComposer(game, bloom, saturationScale) {
    const { renderer, circuit, visualsV2 } = game;
    const w = game.canvas.clientWidth || 1;
    const h = game.canvas.clientHeight || 1;
    const dpr = renderer.getPixelRatio();
    const pw = Math.max(1, Math.round(w * dpr));
    const ph = Math.max(1, Math.round(h * dpr));

    // Сцената се рисува в MSAA HalfFloat target с depth ТЕКСТУРА: three
    // резолвва цвят + дълбочина (blitFramebuffer) в края на всеки
    // renderer.render в него, така че следващите ефекти (меки частици,
    // heat haze, AO) четат composerTarget.depthTexture. Хардуерният MSAA
    // замества трите SMAA прохода и не трепти по оградите/кербовете.
    const sceneTarget = new THREE.WebGLRenderTarget(pw, ph, {
        type: THREE.HalfFloatType,
        samples: Math.min(4, renderer.capabilities.maxSamples),
        depthTexture: new THREE.DepthTexture(pw, ph),
    });
    // Ping-pong партньорът е без MSAA/depth texture: в него пишат само
    // fullscreen проходи (грейдът) — MSAA там е чиста загуба на памет.
    const pingTarget = new THREE.WebGLRenderTarget(pw, ph, { type: THREE.HalfFloatType });

    const composer = new EffectComposer(renderer, pingTarget);
    // EffectComposer клонира подадения target за renderTarget2, а
    // RenderPass рисува в readBuffer = renderTarget2 (EffectComposer.js:97,
    // RenderPass.js:146). Заменяме клонинга със сцената target; Game #render
    // пази ролите след всеки кадър.
    composer.renderTarget2.dispose();
    composer.renderTarget2 = sceneTarget;
    composer.readBuffer = sceneTarget;

    composer.addPass(new RenderPass(game.scene, game.camera));

    const bloomPass = new UnrealBloomPass(
        new THREE.Vector2(w, h),
        circuit.atmosphere.night === true ? bloom.nightStrength : bloom.strength,
        bloom.radius,
        bloom.threshold
    );
    game.bloomPass = bloomPass;
    // Scene alpha carries the cockpit coverage mask to the grade pass;
    // bloom's additive composite would otherwise raise it back to 1.
    preserveSceneAlpha(bloomPass);
    composer.addPass(bloomPass);
    // The circuit's own strength and the view's scale on it (applyBloomScale).
    bloomPass.baseStrength = bloomPass.strength;
    bloomPass.viewScale = 1;

    // Broadcast грейд + скоростни ефекти — един fullscreen проход (postfx.js).
    // U-ATMOS: a rebuilt composer starts from the weather's grade.
    game.gradeWetStep = visualsV2 && game.atmosphere ? Math.round(game.atmosphere.weather() * 16) : 0;
    const gradePass = createGradePass({
        grade: game.gradeWetStep > 0 ? weatherGrade(gradeFor(circuit), game.gradeWetStep / 16) : gradeFor(circuit),
        saturationScale,
        aspect: w / h,
        // No cockpit, no helmet view: skip the visor dirt and the onboard program.
        onboard: game.cockpitAllowed,
        // The player's style links first.
        style: game.onboardStyle,
        // TV and chase veiling glare (ultra D3) only with visualsV2.
        lensVeil: visualsV2,
        // The car-ahead stages (D2 rigid boxes, plume slots, spray veil)
        // only with visualsV2, whose raceLife feeds them.
        carAhead: visualsV2,
    });
    game.gradePass = gradePass;
    // The halo's coverage for the pilot's near-field defocus (car wave 4,
    // W4-13): its own target, drawn right before the grade that reads it.
    const onboardCarMask = createOnboardCarMask();
    game.onboardCarMask = onboardCarMask;
    onboardCarMask.setMeshes(game.carRig.parts ?? null);
    composer.addPass(onboardCarMask.pass);
    // The inputs belong to this composer: every rebuild comes through here.
    bindGradeInputs(gradePass, { depthTexture: sceneTarget.depthTexture, bloomPass, carMask: onboardCarMask });
    composer.addPass(gradePass);
    // Photographed woods and clouds beat behind a panning camera; today's drawn ones stay as they are.
    if (game.natureLine) {
        createTvShutter(gradePass);
    }
    game.gradeLift.copy(gradePass.uniforms.uLift.value);
    setGradeFlickerSafe(gradePass, game.flickerSafe);
    // The TV camera's lens ghosts (ultra D3, visualsV2): after the grade,
    // before Output; its program links with the grade's (extraPrograms).
    game.lensGhostPass = visualsV2 ? createLensGhostPass(gradePass) : null;
    if (game.lensGhostPass) {
        composer.addPass(game.lensGhostPass);
    }

    // Финал: tone mapping (от renderer.toneMapping) + sRGB към екрана. При
    // composer рендерът е линеен до OutputPass, затова няма двойно tone mapping.
    composer.addPass(new OutputPass());

    // Подаденият target е във физически пиксели, а setSize приема логически
    // и сам умножава по pixel ratio-то на renderer-а — изравнява размерите
    // на passes-ите, които конструкторът е оразмерил от физическия target.
    composer.setSize(w, h);
    game.composer = composer;
    game.composerTarget = sceneTarget;
    game.skyClouds?.graded(gradePass);
}

/**
 * Ultra's GTAO (ultraPostfx.js, its own chunk) into the Game's current
 * composer: before bloom, with the three rotating targets. Imported from
 * here, not from Game.js: its padokComposer.js needs three's EffectComposer,
 * which Rollup then finds already loaded with the room and keeps in this
 * chunk instead of splitting it into one of its own. Game calls it only
 * inside its `quality.ao === true` gate. Never rejects: a chunk that fails
 * leaves Ultra without AO, and a composer replaced meanwhile takes nothing.
 *
 * @param {object} game The Game, its composer just built
 * @returns {Promise<void>}
 */
export function installUltraGtao(game) {
    const { composer, composerGeneration: generation, composerTarget: sceneTarget } = game;

    return import('./ultraPostfx.js')
        .then(({ createUltraGtaoPass, installPadokComposer }) => {
            if (
                game.disposed
                || generation !== game.composerGeneration
                || composer !== game.composer
                || game.quality.ao !== true
            ) {
                return;
            }
            const gtaoPass = createUltraGtaoPass({
                camera: game.camera,
                depthTexture: sceneTarget.depthTexture,
            });
            composer.insertPass(gtaoPass, 1);
            // Three rotating targets: the grade never writes the MSAA
            // scene target again (padokComposer.js).
            installPadokComposer(composer, sceneTarget);
            game.gtaoPass = gtaoPass;
        })
        .catch((error) => {
            if (!game.disposed && generation === game.composerGeneration) {
                console.warn('Ultra GTAO failed to load; continuing without AO.', error);
            }
        });
}

/**
 * The weather's grade on the live pass, at Game.gradeWetStep (sixteenths of
 * the wet look), and its shadow lift for the atmosphere's lit bore. setGrade
 * allocates: only when the step changes.
 *
 * @param {object} game
 * @param {number} saturationScale The tone preset's saturation scale
 */
export function setWeatherGrade(game, saturationScale) {
    setGrade(game.gradePass, weatherGrade(gradeFor(game.circuit), game.gradeWetStep / 16), saturationScale);
    game.gradeLift.copy(game.gradePass.uniforms.uLift.value);
}

// ── The grade's frame ────────────────────────────────────────────────────

/**
 * The grade pass's per-frame uniforms (postfx.js): the speed blur, eased
 * in by smootherstep of the speed and zero with motionBlur off; its centre
 * (the car on screen in chase); time and frame for the noise and dither.
 * The replay passes the replay car's speed; the start grid passes 0 (the
 * car is parked and there is nothing to streak).
 *
 * While the helmet camera draws the cockpit (live, or the replay's onboard
 * shot; never the chase or TV cameras) the grade runs its onboard variant
 * (K6) with the style's finish (onboardPostView.js, plan v2 row 35): the
 * pilot's depth-aware streaks and near-field defocus (P4, unchanged), or
 * the broadcast camera's shutter reprojection (T7, cameraModel's shutter),
 * rolling-shutter jello (T4), sun ghosts and veil (T6) and a brighter
 * bloom; the visor (film dirt, the peel, tint), the helmet brow and the
 * heat haze of the car ahead in both. The car and the cockpit are then
 * masked out of the blur, so it runs at full strength; unmasked it keeps
 * the old 70%.
 *
 * Called by Game #updatePostFx while a grade pass exists, after the visor's
 * step, so the grade here, the overlay and the hand (Game #render) all show
 * this frame's film. Allocation-free.
 *
 * @param {object} game The Game; `_gradeView.defocusPx` carries its gate for the pilot's defocus (renderTier.js
 *        tier H): 1 where the tier may run it, 0 where not
 * @param {number} dt
 * @param {number} speedRatio 0..1
 * @param {THREE.Vector3|null} focus Световна точка, която остава остра
 * @param {number} reducedShare The share of the blur prefers-reduced-motion keeps. Applied here, not by the caller:
 *        a double chosen per frame is boxed at a call V8 does not inline, a constant is not
 */
export function updatePostFx(game, dt, speedRatio, focus, reducedShare) {
    const pass = game.gradePass;
    const u = pass.uniforms;
    // 1000·1.6 (скоростта на heat-haze шума) е цяло число → увиването е
    // безшевно за RepeatWrapping; целочисленият хеш на дитъра не зависи от uTime.
    u.uTime.value = (u.uTime.value + dt) % 1000;
    u.uFrame.value = (u.uFrame.value + 1) % 4096;

    // Project through the CURRENT camera: its matrix is from the last
    // render and the camera has just moved. The grade reads its near/far
    // and matrices every frame too. Only the camera itself: its cockpit
    // subtree is refreshed by the render.
    const camera = game.camera;
    camera.updateWorldMatrix(false, false);
    const onboard = game.halo.visible === true;
    const view = game._gradeView;
    const defocusAllowed = view.defocusPx > 0;
    view.camera = camera;
    view.onboard = onboard;
    view.dt = dt;
    // Any cut restarts the shutter's history (X11): the chase camera's
    // (snap, mode, teleport, style/FOV/halo/Hor+) and the TV director's.
    view.cut = game.chaseCamera.cut + game.tvDirector.cutSerial;
    view.velocity = null;
    view.defocusPx = 0;
    view.dirt = 0;
    view.pitch = 0;
    view.variant = 'onboard';
    view.shutter = 0;
    view.flare.strength = 0;
    view.flare.veil = 0;
    view.sunVisible = false;
    view.visorOn = false;
    view.lensTaps = 4;
    view.haze = 1;
    view.brow = 0;
    view.tint = 0;
    let bloomScale = 1;
    let lensGain = 0;
    let lensDirt = 0;
    if (onboard) {
        const replay = game.replay && game.tvDirector?.active;
        const state = replay ? game.tvDirector.car : game.sim.state;
        // The chassis frame the cockpit hangs in (the shutter's rigid part):
        // the camera's matrix is fresh, the cockpit's local pose is camera.js's.
        game.halo.updateWorldMatrix(false, false);
        const post = onboardPostDecisions(game);
        // camera.js refreshed the rig's world matrix while placing the eye.
        view.velocity = chassisVelocity(game._eyeVelocity, game.carRig.root.matrixWorld, state.vForward, state.vLateral ?? 0);
        view.variant = post.variant;
        // P4: the pilot's 6 px on High/Ultra and Auto at its full stage
        // only (onboardPostView applies the same gate as Game's).
        view.defocusPx = defocusAllowed ? post.defocusPx : 0;
        view.dirt = post.dirt;
        view.pitch = CHASE_TUNING.onboardPitch;
        view.shutter = post.shutter;
        jelloUniform(view.jello, game.chaseCamera, post.jello);
        // T6 re-aimed (ultra D3): the style's flare row is the lens gain.
        lensGain = post.flare;
        lensDirt = post.dirt;
        view.lensTaps = post.lensTaps;
        view.haze = post.haze;
        view.brow = post.brow;
        const visor = game.visor;
        if (visor !== null) {
            view.visorOn = visor.output.enabled === true;
            view.tint = visor.output.tint;
        }
        // The visor's milky veil: the sky's light in the film.
        const hemisphere = game.hemisphere;
        const veil = game._veilColor;
        const share = hemisphere.intensity * VISOR_VEIL_SHARE;
        veil.r = hemisphere.color.r * share;
        veil.g = hemisphere.color.g * share;
        veil.b = hemisphere.color.b * share;
        bloomScale = post.bloomScale;
    }
    applyBloomScale(game.bloomPass, bloomScale);
    const tv = game.replay !== null && game.tvDirector?.active === true && game.replayView === 'tv';
    game.skyClouds?.update(dt, tv);
    updateLens(game, onboard, lensGain, lensDirt);
    // The lit spray's colour (car-ahead §6.3): the fog path's own horizon
    // colour from U-ATMOS's lighting snapshot (refreshed every frame with
    // visualsV2, which the spray needs anyway), so the grade's veil and
    // the fog veil match when the spray hands between them. Without
    // U-ATMOS's rows it is null: the grade falls back to the sky light.
    view.sprayColor = game.lightingSnap?.fogColor ?? null;
    // E31: the road plane and the car box decide what moves with the eye
    // (camera.js refreshed both world matrices while placing the eye; the
    // box counts onboard only), and the halo's mask is the near field
    // while the pilot's defocus runs.
    view.ground = game.carRig.root.matrixWorld;
    view.carBody = game.carRig.body.matrixWorld;
    view.carBounds = game.carRig.descriptors?.bounds ?? null;
    view.carMask = game.onboardCarMask?.update(camera, onboard && view.defocusPx > 0) === true;
    // Every frame, blur or not: the onboard near plane and FOV feed the depth maths.
    const masked = updateGradeView(pass, view);
    if (pass.television) {
        const metre = tv ? game.tvDirector.car.distance : -1;
        const { slug } = game.track;
        pass.television.update(tv, dt, view.cut, camera, game.carRig, stretchAt(LONG_TRAILS, slug, metre), stretchAt(CALM_RED, slug, metre));
    }
    // D5: the grade's lift and black point work before the exposure, which lifts a lit bore by
    // ΔD more than today's tunnel: the atmosphere scales them back (identity outside a lit tunnel).
    game.atmosphere?.scaleGradeForTunnel(u, game.gradeLift);
    // Car-ahead §6.3: exactly one spray-veil path a frame. While the grade
    // draws it (onboard, visualsV2, not a fallback frame) the fog veil
    // stands down; the frame it stops, raceWear's current value returns
    // (raceWear writes the fog only when its value moves).
    if (pass.sprayLive === true) {
        game.atmosphere?.setVeil(0);
        game.sprayVeilInGrade = true;
    } else if (game.sprayVeilInGrade) {
        game.sprayVeilInGrade = false;
        game.atmosphere?.setVeil(game.raceLife?.veil ?? 0);
    }

    // For motion-sensitive players the streaks are a stronger trigger than
    // the camera shake: the OS setting damps both.
    const blur = game.quality.motionBlur && speedRatio > 0
        ? THREE.MathUtils.smootherstep(speedRatio, 0, 1)
            * (onboard && !masked ? ONBOARD_UNMASKED_SPEED : 1)
            * (game.reducedMotion ? reducedShare : 1)
        : 0;
    u.uSpeed.value = blur;
    if (blur === 0 || !focus || masked) {
        return;
    }

    const p = game._screenPoint.copy(focus).project(camera);
    if (Math.abs(p.z) <= 1) {
        u.uCenter.value.set(
            THREE.MathUtils.clamp((p.x + 1) * 0.5, -0.5, 1.5),
            THREE.MathUtils.clamp((p.y + 1) * 0.5, -0.5, 1.5)
        );
    }
}

/**
 * The onboard style's post decisions for this frame (onboardPostView.js)
 * under the current quality, governor stage, motion, lighting and weather.
 *
 * @param {object} game
 * @returns {import('./onboardPostView.js').OnboardPostView}
 */
function onboardPostDecisions(game) {
    const settings = game._postSettings;
    settings.highShadows = game.quality.shadows === 'high';
    settings.autoStage = game.autoQualityStage;
    settings.reducedMotion = game.reducedMotion === true;
    settings.motionBlur = game.quality.motionBlur === true;
    settings.night = game.atmosphere?.night === true || game.circuit.atmosphere.night === true;
    settings.tunnel = game.cockpitTunnel > 0.5;
    settings.wet = game.weather === 'wet';
    settings.preset = (game.atmosphere?.look ?? game.circuit.look)?.preset ?? 'day';

    return onboardPostView(game.onboardStyle, settings, game._postView);
}

/**
 * The bloom's strength for the view (T6a): the broadcast camera blooms
 * more (onboardPostView bloomScale), every other view at the circuit's
 * base. Written only when the scale changes, so a steady view costs nothing.
 *
 * @param {UnrealBloomPass} bloom The composer's own (createDesktopComposer sets its base)
 * @param {number} scale
 */
function applyBloomScale(bloom, scale) {
    if (scale !== bloom.viewScale) {
        bloom.viewScale = scale;
        bloom.strength = bloom.baseStrength * scale;
    }
}

/**
 * The lens's exposure to the sun for the live camera (lensFlare.js, ultra
 * D3), into game._lens (the grade view's `lens`): the broadcast style
 * onboard with its flare row as gain (the pilot's row is 0: no lens); the
 * TV and chase cameras only with visualsV2 (their profile's veil, and TV
 * ghosts). Off (inactive) otherwise. Allocation-free.
 *
 * @param {object} game
 * @param {boolean} onboard
 * @param {number} gain onboardPostView out.flare (onboard)
 * @param {number} dirt onboardPostView out.dirt (onboard)
 */
function updateLens(game, onboard, gain, dirt) {
    const lens = game._lens;
    if (!game.lensFlareEnabled || (onboard ? !(gain > 0) : !game.visualsV2)) {
        lens.active = false;
        return;
    }
    const input = game._lensInput;
    const tv = !onboard && game.replay !== null && game.tvDirector?.active === true && game.replayView === 'tv';
    input.profile = onboard ? 'onboard' : tv ? 'tv' : 'chase';
    input.sunDirView.copy(game.sunDir).transformDirection(game.camera.matrixWorldInverse);
    input.frame.fovV = game.camera.fov;
    input.frame.aspect = game.camera.aspect;
    input.haloVis = onboard ? lensHaloVisibility(game) : 1;
    const atmosphere = game.atmosphere ?? null;
    if (atmosphere !== null && typeof atmosphere.cloudTransmittanceInto === 'function') {
        atmosphere.cloudTransmittanceInto(game.sunDir, game._lensCloud, 0);
        input.cloudT = game._lensCloud[0] * (game.skyClouds?.sunThrough() ?? 1);
    } else {
        input.cloudT = 1;
    }
    input.night = game.atmosphere?.night === true || game.circuit.atmosphere.night === true;
    input.sunColor = game.sun.color;
    const preset = (game.atmosphere?.look ?? game.circuit.look)?.preset ?? 'day';
    input.sunSprite = ATMOSPHERE_PRESETS[preset]?.sunSprite ?? 1;
    input.wet = game.weather === 'wet' ? 1 : 0;
    // A tunnel shades the onboard and chase lens (the followed car's
    // tunnel state, eased, refreshed on live and replay frames alike);
    // a TV camera stands trackside, outside it, unless it rides the car (tvDirector.onCar).
    input.gain = onboard ? gain * (1 - game.cockpitTunnel) : tv && !game.tvDirector.onCar ? 1 : 1 - game.cockpitTunnel;
    input.exposure = game.renderer.toneMappingExposure;
    input.dirt = onboard ? dirt : 0;
    input.flickerSafe = game.flickerSafe === true;
    lensExposure(lens, input);
    // U-ATMOS P1: with visualsV2 the sun sprite draws at the far plane
    // (never on R, which has no grade).
    const view = game._gradeView;
    view.lensFarSun = atmosphere !== null && atmosphere.weatherLit === true;
    // The world's shade at the lens: U-SHADOW's probe texel (its A, the
    // look-ahead guarded lit share), filtered with the halo in the
    // grade's visibility pass. Without it (U-SHADOW not wired, or its
    // lazy module still loading) nothing knows whether a tree or a bridge
    // shades the glass, so the off-frame veil stays off rather than
    // glaring in the shade; in frame the disc's depth taps still gate it.
    const shade = game.shadeProbe?.lens ?? null;
    view.lensShade = shade;
    if (shade === null) {
        lens.offFrameVis = 0;
    }
}

/**
 * The sun past the halo hoop and the helmet at the eye (haloOccluders,
 * the cockpit group's frame): 0..1. The camera and the cockpit group are
 * current (updatePostFx refreshed both).
 *
 * @param {object} game
 * @returns {number}
 */
function lensHaloVisibility(game) {
    const inverse = game._lensGroupInverse.copy(game.halo.matrixWorld).invert();
    const eye = game._lensScratch.setFromMatrixPosition(game.camera.matrixWorld).applyMatrix4(inverse);
    game._lensEye[0] = eye.x;
    game._lensEye[1] = eye.y;
    game._lensEye[2] = eye.z;
    const sun = game._lensScratch.copy(game.sunDir).transformDirection(inverse);
    game._lensSun[0] = sun.x;
    game._lensSun[1] = sun.y;
    game._lensSun[2] = sun.z;

    return haloVisibility(game._lensEye, game._lensSun, 1);
}

// ── The photographed sky ─────────────────────────────────────────────────

/**
 * W5.7: one decode per HDRI URL (the full URL with its `?v=`) per page,
 * shared by every Game on it: concurrent callers share the promise, and a
 * restart gets the same DataTexture without a request. A failed decode is
 * dropped, so the next start tries again. Nothing is evicted: dispose() on
 * the texture frees only a renderer's GPU copy (three r180 Texture.dispose
 * fires 'dispose' and nothing else; the next renderer uploads it again), and
 * Game builds the URLs from HDRI_V, which bounds the cache to its two 2k skies
 * (2048 × 1024 HalfFloat RGBA ≈ 16.8 MB each).
 *
 * @param {(url: string) => Promise<THREE.DataTexture>} decode
 * @returns {(url: string) => Promise<THREE.DataTexture>}
 */
export function createHdriCache(decode) {
    const decoded = new Map();

    return (url) => {
        let decoding = decoded.get(url);
        if (decoding === undefined) {
            try {
                decoding = Promise.resolve(decode(url));
            } catch (error) {
                decoding = Promise.reject(error);
            }
            decoded.set(url, decoding);
            decoding.catch(() => {
                if (decoded.get(url) === decoding) {
                    decoded.delete(url);
                }
            });
        }
        return decoding;
    };
}

/**
 * The decoded HDRI for `url`, as `new HDRLoader().load(url)` decoded it
 * before W5.7 (HalfFloatType), once per page. Rejects when the file cannot
 * be fetched or parsed.
 *
 * @type {(url: string) => Promise<THREE.DataTexture>}
 */
export const loadHdri = createHdriCache((url) => new HDRLoader().loadAsync(url));

/**
 * The photographed sky over the procedural one (#setupEnvironment's phase
 * 2): the background, its PMREM as the scene's IBL, both turned so the
 * photographed sun stands where the light is, and the fog sampled from it.
 * Resolves once it is in the scene, once it cannot be (no file: the
 * procedural sky stays), or after HDRI_WAIT_MS, so a slow link never holds
 * the loading screen. Never rejects.
 *
 * @param {object} game
 * @param {string} name The photograph (HDRI_V's key)
 * @param {string} url Its versioned URL, built by Game from HDRI_V
 * @param {boolean} wet The weather this sky is for
 * @param {() => void} pointCars Points the cars' own envMaps at scene.environment
 * @returns {Promise<void>}
 */
export function setupHdri(game, name, url, wet, pointCars) {
    // The volume clouds are built meanwhile; neither they nor the photograph hold the start for long.
    let clouds = syncClouds(game);
    if (game.skyCloudsLoad) {
        clouds = Promise.race([clouds, new Promise((resolve) => {
            setTimeout(resolve, HDRI_WAIT_MS);
        })]);
    }
    const photograph = new Promise((resolve) => {
        let settled = false;
        const done = () => {
            if (settled) {
                return;
            }
            settled = true;
            clearTimeout(timer);
            resolve();
        };
        const timer = setTimeout(done, HDRI_WAIT_MS);

        loadHdri(url).then((hdr) => {
            // Късно (след timeout/старт) или след освобождаване — не
            // подменяй фона (би било pop) и не пускай PMREM на мъртъв renderer.
            // U-ATMOS: or the weather changed before the start (its own sky is on the way).
            if (game.started || game.disposed || game.skyWet !== wet) {
                hdr.dispose?.();
                done();
                return;
            }
            const scene = game.scene;
            // The owner before the first upload: a throw below must not leave this
            // renderer listening on a texture the page keeps (teardown disposes it).
            game.hdrBackground = hdr;
            hdr.mapping = THREE.EquirectangularReflectionMapping;
            const pmrem = new THREE.PMREMGenerator(game.renderer);
            const envRT = pmrem.fromEquirectangular(hdr);
            pmrem.dispose();

            game.envRT?.dispose?.();       // старият env (от процедурното небе)
            game.envRT = envRT;
            scene.environment = envRT.texture;
            scene.environmentIntensity = 0.5;
            scene.background = hdr;    // видимото небе = HDRI → отраженията съвпадат с гледката
            // Без blur three конвертира equirect-а в 1024-px куб (=
            // image.height, WebGLCubeMaps) — по-остър от 512 PMREM-а,
            // през който би минал фонът при blur > 0.
            scene.backgroundBlurriness = 0;
            // Запеченото слънце на снимката застава на азимута на
            // аналитичното — иначе отражението по боята и сянката сочат
            // в различни посоки.
            const rotation = hdriRotation(game, name, hdr);
            scene.environmentRotation.y = rotation;
            scene.backgroundRotation.y = rotation;
            // The cars' explicit envMaps still name the PMREM disposed
            // above: re-point them now. envReady and carReady may both
            // have settled already (the 6 s timeout), and a P26
            // material left on a disposed target samples black.
            pointCars();
            game.atmosphere?.sampleSky({ hdr });
            done();
        }, done);   // няма HDRI → остава процедурното небе
    });

    return Promise.all([photograph, clouds]).then(() => undefined);
}

// ── Clouds with volume ───────────────────────────────────────────────────

/** A task of its own for what follows (Game.js's way of yielding). */
const nextTask = () => globalThis.scheduler?.yield?.() ?? new Promise((resolve) => {
    setTimeout(resolve);
});

/**
 * The volume clouds (skyClouds.js, a chunk of its own) for the quality in
 * force: High and Ultra with visualsV2, on a circuit whose look names a mood
 * (circuits.js look.clouds.volume), in the dry: the rain has its own sky.
 * Every other tier and circuit downloads and draws nothing. Called behind the
 * loading screen (setupHdri) and after a change of quality or weather
 * (Game.setQuality, #applyWeatherSky): clouds that must go fade out, or stop at
 * once where the composer that feeds them is gone. Never rejects: without them
 * the photographed sky stays as it is.
 *
 * @param {object} game
 * @returns {Promise<void>}
 */
export function syncClouds(game) {
    // A mood by name, or a circuit's own numbers laid over one: { mood, cover, base, … }.
    const asked = (game.atmosphere?.look ?? game.circuit.look)?.clouds?.volume ?? null;
    const tier = game.renderTier?.tier;
    const wanted = asked !== null && game.visualsV2 === true && (tier === 'H' || tier === 'U')
        && game.weather !== 'wet' && !game.disposed;
    game.skyCloudsWanted = wanted;
    if (game.skyClouds) {
        game.skyClouds.show(wanted, !wanted && game.quality.postFx === false);
        return Promise.resolve();
    }
    if (!wanted || game.skyCloudsLoad) {
        return game.skyCloudsLoad ?? Promise.resolve();
    }
    const alive = () => !game.disposed && game.skyCloudsWanted;
    game.skyCloudsLoad = import('./skyClouds.js')
        .then(({ createSkyClouds, CLOUD_MOODS }) => {
            const mood = CLOUD_MOODS[asked.mood ?? asked] && { ...CLOUD_MOODS[asked.mood ?? asked], ...asked };

            return mood && alive()
                ? createSkyClouds(game, { mood, tier, alive, pause: nextTask })
                : null;
        })
        .then((clouds) => {
            game.skyClouds = clouds;
            if (clouds && !alive()) {
                clouds.dispose();
                game.skyClouds = null;
            }
        })
        .catch((error) => console.warn('The volume clouds could not be built; the photographed sky stays.', error))
        .finally(() => {
            game.skyCloudsLoad = null;
        });

    return game.skyCloudsLoad;
}

/**
 * Завъртане (rad, ос Y), което подравнява запеченото слънце на HDRI-то с
 * аналитичното. Азимутът на снимката идва от atmosphere.hdriSunAzimuth
 * (градуси, конвенцията на sunAzimuth), а при липса се измерва веднъж по
 * най-ярката колона на equirect-а (слънцето е 100–1000× над всичко друго;
 * при облачно небе колоната е произволна и завъртането е безвредно).
 *
 * Конвенции на three: equirectUv дава u = atan(dir.z, dir.x)/2π + 0.5, а
 * environmentRotation/backgroundRotation се прилагат с ОБЪРНАТ знак върху
 * посоката на четене (WebGLMaterials/WebGLBackground „accommodate
 * left-handed frame"): при завъртане ρ светът в посока φ чете картата в
 * φ + ρ. Слънцето на картата (φ_hdri) да се види в посоката на
 * аналитичното (φ_sun): φ_sun + ρ = φ_hdri → ρ = φ_hdri − φ_sun.
 *
 * @param {object} game
 * @param {string} name Файлът (ключ на кеша)
 * @param {THREE.DataTexture} hdr
 * @returns {number}
 */
function hdriRotation(game, name, hdr) {
    const atmosphere = game.circuit.atmosphere;
    const sunAngle = Math.atan2(game.sunDir.z, game.sunDir.x);
    let hdriAngle;
    if (typeof atmosphere.hdriSunAzimuth === 'number' && name === (atmosphere.hdri ?? 'sky_2k')) {
        const theta = THREE.MathUtils.degToRad(atmosphere.hdriSunAzimuth);
        hdriAngle = Math.atan2(Math.cos(theta), Math.sin(theta)); // setFromSphericalCoords: x = sinθ, z = cosθ
    } else {
        hdriAngle = measureHdriSunAngle(name, hdr);
    }

    return hdriAngle - sunAngle;
}

/** Измереният азимут на слънцето по HDRI файл — една сканировка на файл за сесията. */
const hdriSunAngles = new Map();

/**
 * Азимутът (rad, в конвенцията на equirectUv: atan(z, x)) на най-ярката
 * колона на HDR equirect-а — слънцето. Стъпка 2 по двете оси: ~0.5 M
 * пиксела за 2K, около 10 ms, еднократно на файл. HDRLoader връща HalfFloat
 * (Uint16) по подразбиране; Float32 се приема също. flipY не влияе на
 * колоната.
 *
 * @param {string} name
 * @param {THREE.DataTexture} hdr
 * @returns {number}
 */
function measureHdriSunAngle(name, hdr) {
    const cached = hdriSunAngles.get(name);
    if (cached !== undefined) {
        return cached;
    }

    const { data, width, height } = hdr.image;
    const half = data instanceof Uint16Array;
    const read = half ? (v) => THREE.DataUtils.fromHalfFloat(v) : (v) => v;
    let best = -Infinity;
    let bestX = width / 2;
    for (let y = 0; y < height; y += 2) {
        let i = y * width * 4;
        for (let x = 0; x < width; x += 2, i += 8) {
            const luma = read(data[i]) * 0.2126 + read(data[i + 1]) * 0.7152 + read(data[i + 2]) * 0.0722;
            if (luma > best) {
                best = luma;
                bestX = x;
            }
        }
    }

    const angle = ((bestX + 0.5) / width - 0.5) * Math.PI * 2;
    hdriSunAngles.set(name, angle);

    return angle;
}
