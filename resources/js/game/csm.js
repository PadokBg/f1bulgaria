import * as THREE from 'three';
import { CSM } from 'three/addons/csm/CSM.js';
import { CSMFrustum } from 'three/addons/csm/CSMFrustum.js';
import { CSMShader } from 'three/addons/csm/CSMShader.js';
import { applyPatch, removePatch } from './materialPatch.js';
import { createInertShadowController } from './roomStatic.js';

const MATERIAL_PATCH = 'cascaded-shadows';
const MATERIAL_REFRESH_FRAMES = 120;
const EMPTY_LIGHTS = Object.freeze([]);

/** Today's depth bias on every cascade, in normalised light depth (legacy mode). */
const LEGACY_SHADOW_BIAS = -0.0002;

/**
 * Racing cascade layout (ultra-plan S6): a tight cascade 0 for the cockpit,
 * the car's contact shadows and the near road. OFF by default and only for
 * measurement until its gate passes; `quality.csmRacing === true` opts in.
 * Without S7.1/S7.2 a crisp c0 shows the misplaced proxy boxes.
 */
export const RACING_CSM_DEFAULT = false;

/**
 * Metre splits per profile. The shader seams sit exactly on these depths; the
 * last one is clamped to the profile's (fog-limited) maxFar. Medium and Low
 * keep the practical layout.
 */
export const RACING_CSM_SPLITS = Object.freeze({
    auto: Object.freeze([18, 170, 850]),
    high: Object.freeze([18, 170, 850]),
    ultra: Object.freeze([16, 70, 280, 1100]),
});

/**
 * Linear floor of the cascade blend band, in normalised view depth. Stock CSM
 * blends over 0.25·e², which is 0.1 m at an 18 m seam: a hard, visible seam.
 * The JS mirror (csmSeamMargin) sizes RacingCSM's boxes from the same value.
 */
export const CSM_SEAM_LINEAR = 0.15;

/**
 * Texel-proportional bias ('texel' mode), capped in metres. A fixed −0.0002
 * is 0.41 m along the light on High (16 texels of a 2.5 cm c0): contact
 * shadows detach and the 0.19 m car floor stops shadowing above a 28° sun.
 *
 * Single-sided receivers (ground, road, cars, barriers) are shadowed by back
 * faces, so the caps apply to them: uncapped, the far cascade's 1.8 m lifted
 * the ground over every 0.95 m car and the 0.38 m of High c1 over the floor.
 * A double-sided sheet (DOUBLE_SIDED: decor concrete, flags, canopies) is its
 * own caster and needs the full 1.5 texels, so the racing shader returns the
 * capped-off part to it alone as a receiver slope-scaled depth bias:
 * normal deficit / cosθ of its screen-space face (what a normal offset buys),
 * plus the depth deficit. cosθ is floored at sheetMinCos.
 */
export const CASCADE_BIAS = Object.freeze({
    depthTexels: 1.5,
    normalTexels: 1.5,
    maxDepthMetres: 0.1,
    maxNormalMetres: 0.15,
    sheetMinCos: 0.1,
});

/**
 * Camera FOV drift (degrees, vertical) that does not rebuild the cascades:
 * the speed FOV and the TV zoom ease continuously, and a rebuild resizes the
 * boxes (new texel grid, a full re-render). RacingCSM sizes its slices for
 * fov + this, so a drifted frustum still samples inside its boxes.
 */
const PROJECTION_FOV_HYSTERESIS = 0.5;

/**
 * Light-space padding around each RacingCSM box, in texels: the PCF-soft
 * kernel reaches 2 texels past the lookup and the texel snap moves the box by
 * up to one more.
 */
const BOX_PAD_TEXELS = 3;

/** Stock lines of CSMShader the racing chunks patch; they refuse to guess if these change. */
const STOCK_SEAM_MARGIN = 'margin = 0.25 * pow( closestEdge, 2.0 );';
const STOCK_LINEAR_DEPTH = 'float linearDepth = (vViewPosition.z) / (shadowFar - cameraNear);';
const STOCK_SHADOW_READ = 'directionalLightShadow = directionalLightShadows[ i ];';
/** Fade loop, hard-seam loop and the non-CSM fallback (inert: it needs USE_CSM off). */
const STOCK_SHADOW_READS = 3;

// The map size is deliberately below 2K on every tier. Three 1536px depth maps
// cost about 27 MiB and leave a GTX 1650 enough bandwidth for the post stack.
const QUALITY_PROFILES = Object.freeze({
    low: Object.freeze({ enabled: false, cascades: 0, mapSize: 0, maxFar: 0 }),
    medium: Object.freeze({
        enabled: true,
        cascades: 2,
        mapSize: 1024,
        maxFar: 550,
        lightMargin: 90,
        normalBias: 0.06,
        fade: false,
    }),
    // Auto stage 1 (step 7, W1.9): Auto's shader keys (two cascades,
    // CSM_FADE) with Medium's sizes. Stepping Auto → balanced goes through
    // the in-place path of setQuality (samePrograms), so it relinks nothing
    // mid-run; Medium's fade: false would relink every lit program.
    balanced: Object.freeze({
        enabled: true,
        cascades: 2,
        mapSize: 1024,
        maxFar: 550,
        lightMargin: 90,
        normalBias: 0.06,
        fade: true,
    }),
    auto: Object.freeze({
        enabled: true,
        cascades: 2,
        mapSize: 1536,
        maxFar: 850,
        lightMargin: 120,
        normalBias: 0.045,
        fade: true,
    }),
    high: Object.freeze({
        enabled: true,
        cascades: 2,
        mapSize: 1536,
        maxFar: 850,
        lightMargin: 120,
        normalBias: 0.045,
        fade: true,
    }),
    ultra: Object.freeze({
        enabled: true,
        cascades: 3,
        mapSize: 1536,
        maxFar: 1100,
        lightMargin: 150,
        normalBias: 0.04,
        fade: true,
    }),
});

// CSM mutates the process-wide ShaderChunk table and does not undo that in
// dispose(). Keep the mutation alive while at least one controller needs it,
// then restore the exact chunks that preceded the first controller.
const chunkState = {
    references: 0,
    originalFragment: null,
    originalPars: null,
    installedFragment: null,
    installedPars: null,
};

// Scratch for the stagger coverage test; update() runs every frame.
const _staleCorner = new THREE.Vector3();
// Scratch for applyCascadeBias (runs on every projection refresh).
const _cascadeBias = { bias: 0, normalBias: 0, sheetNormal: 0, sheetDepth: 0 };

/**
 * Cascaded shadows for the racing scene.
 *
 * Stock CSM cannot make its shadows attenuate a different DirectionalLight:
 * each cascade light owns both its direct-light term and its shadow sample.
 * The controller therefore keeps the existing sun in the scene as a fallback,
 * copies its colour/intensity to the cascade lights, hides it while CSM is
 * active, and restores it verbatim on disable/dispose.
 *
 * `lightDirection` follows the Three CSM convention: the direction travelled
 * by the light rays (light -> track). If a primary DirectionalLight is already
 * in `scene`, the sign is corrected against that light automatically, so the
 * game's sunDir (track -> sun) is also safe to pass directly.
 *
 * Quality fields read besides the profile name (all optional). Every racing
 * field is ignored on Medium and Low, which have no RACING_CSM_SPLITS entry:
 * - `csmRacing` (default RACING_CSM_DEFAULT): High/Auto/Ultra use RacingCSM,
 *   the metre splits of RACING_CSM_SPLITS, the seam-widened blend and boxes,
 *   texel bias and the staggered last cascade.
 * - `csmBias` (racing only): 'texel' (CASCADE_BIAS per cascade, the default)
 *   or 'legacy' (today's −0.0002 in metres, for A/B). Without racing the bias
 *   is always legacy: Medium's "bias only" waits for the S7.2 proxy refit.
 * - `csmStagger` (racing only, default true): render the last cascade on
 *   alternate frames while its stale map still covers the view.
 * - `csmSplits` (racing only, measurement): metre splits replacing
 *   RACING_CSM_SPLITS, e.g. [18, 850].
 * - `csmMapSizes` (racing only, measurement): one map size per cascade,
 *   e.g. [1024, 1536, 1536]; `csmMapSize` still sets them all.
 *
 * @param {object} options
 * @param {THREE.Camera} options.camera
 * @param {THREE.Scene} options.scene
 * @param {THREE.WebGLRenderer} options.renderer
 * @param {THREE.Vector3|{x:number,y:number,z:number}|number[]} options.lightDirection
 * @param {boolean} [options.lowPower=false]
 * @param {string|object} [options.quality='auto']
 * @param {THREE.Object3D} [options.shadowProxy]
 * @returns {{
 *   readonly active: boolean,
 *   readonly cascades: number,
 *   readonly lights: THREE.DirectionalLight[],
 *   readonly primaryLight: THREE.DirectionalLight|null,
 *   readonly quality: string,
 *   update: (carPosition?: THREE.Vector3|{x:number,y:number,z:number}) => void,
 *   setQuality: (quality: string|object) => object,
 *   refreshMaterials: () => void,
 *   invalidate: () => void,
 *   describe: () => object,
 *   dispose: () => void,
 * }}
 */
export function createCascadedShadows({
    camera,
    scene,
    renderer,
    lightDirection,
    lowPower = false,
    quality = 'auto',
    shadowProxy = null,
} = {}) {
    // This branch intentionally precedes validation and scene inspection: on a
    // low-power device the factory allocates no lights, maps, patches or GPU work.
    if (lowPower) {
        return createInertShadowController(normalizeQualityName(quality));
    }

    if (!camera?.isCamera) {
        throw new TypeError('createCascadedShadows: camera must be a Three.js Camera');
    }
    if (!scene?.isScene) {
        throw new TypeError('createCascadedShadows: scene must be a Three.js Scene');
    }
    if (!renderer?.isWebGLRenderer) {
        throw new TypeError('createCascadedShadows: renderer must be a Three.js WebGLRenderer');
    }

    const requestedDirection = readDirection(lightDirection);
    const materials = new Set();
    const proxyStates = new Map();
    let primaryState = null;
    let instance = null;
    let profile = null;
    let uniforms = null;
    let projectionState = null;
    let refreshIn = 0;
    let disposed = false;
    let rendererShadowState = null;
    let failure = null;
    // Staggered last cascade (racing only): its light, the frame parity and a
    // pending full refresh (activation, projection or direction change, cut).
    let staggerLight = null;
    let staggerPhase = 0;
    let staggerForce = false;

    const controller = {
        get active() {
            return instance !== null;
        },
        get cascades() {
            return instance?.cascades ?? 0;
        },
        get lights() {
            return instance?.lights ?? EMPTY_LIGHTS;
        },
        get primaryLight() {
            return primaryState?.light ?? null;
        },
        get quality() {
            return profile?.name ?? normalizeQualityName(quality);
        },
        get error() {
            return failure;
        },
        /**
         * Whether the last setQuality re-patched the lit materials (a rebuild,
         * or CSM switched off). false: every program stayed linked (the same
         * profile, or new sizes in place), so Game needs no warm-up for it.
         */
        relinked: false,

        update(carPosition) {
            if (disposed || !instance) return;

            // Renderer.updateMatrixWorld happens after the game update. CSM uses
            // camera.matrixWorld immediately, so make the current camera pose explicit.
            camera.updateMatrixWorld();
            if (carPosition && shadowProxy?.updateWorldMatrix) {
                // The position is an API anchor for Game; the proxy remains parented to
                // the car, but its matrix must be current before the shadow pass.
                shadowProxy.updateWorldMatrix(true, true);
            }

            adoptPrimaryLight();
            syncPrimaryAppearance();

            if (projectionNeedsRefresh(camera, projectionState)) {
                projectionState = readProjectionState(camera, projectionState);
                instance.updateFrustums();
                updateUniformValues();
                // Box sizes, hence texels, follow the projection.
                applyCascadeBias();
                staggerForce = true;
            }

            if (refreshIn <= 0) {
                refreshMaterials();
                refreshIn = MATERIAL_REFRESH_FRAMES;
            } else {
                refreshIn -= 1;
            }

            instance.update();
            advanceStagger();
        },

        /**
         * Re-render every cascade on the next frame, the staggered one
         * included. Call on camera cuts and caster-set changes.
         */
        invalidate() {
            staggerForce = true;
        },

        /**
         * Snapshot of the live layout for QA and measurement. Allocates: do
         * not call per frame.
         *
         * `sheetBiasMetres[c]` is what a double-sided receiver adds under
         * racing: [normal deficit (÷ cosθ in the shader), depth deficit].
         *
         * @returns {{racing: boolean, bias: string, stagger: boolean, cascades: number,
         *   splits: number[], maxFar: number, mapSize: number, mapSizes: number[],
         *   boxes: number[], texels: number[], depthBias: number[], depthBiasMetres: number[],
         *   normalBias: number[], sheetBiasMetres: number[][]}}
         */
        describe() {
            const lights = instance?.lights ?? EMPTY_LIGHTS;
            const far = instance ? Math.min(camera.far, instance.maxFar) : 0;
            const boxes = lights.map((light) => light.shadow.camera.right - light.shadow.camera.left);
            const ranges = lights.map((light) => light.shadow.camera.far - light.shadow.camera.near);
            const sheets = uniforms?.CSM_sheetBias.value ?? [];
            return {
                racing: profile?.racing === true,
                bias: profile?.bias ?? 'legacy',
                stagger: staggerLight !== null,
                cascades: lights.length,
                splits: instance ? instance.breaks.map((b) => b * (far - camera.near)) : [],
                maxFar: far,
                mapSize: profile?.mapSize ?? 0,
                mapSizes: lights.map((light) => light.shadow.mapSize.x),
                boxes,
                texels: boxes.map((box, index) => box / lights[index].shadow.mapSize.x),
                depthBias: lights.map((light) => light.shadow.bias),
                depthBiasMetres: lights.map((light, index) => -light.shadow.bias * ranges[index]),
                normalBias: lights.map((light) => light.shadow.normalBias),
                sheetBiasMetres: lights.map((light, index) => (sheets[index]
                    ? [sheets[index].x * ranges[index], sheets[index].y * ranges[index]]
                    : [0, 0])),
            };
        },

        setQuality(nextQuality) {
            if (disposed) return controller;
            quality = nextQuality;
            const nextProfile = resolveProfile(nextQuality, camera, scene, renderer);

            const live = instance !== null && nextProfile.enabled;
            const same = live && sameProfile(profile, nextProfile);
            // Switching CSM off and the rebuild at the end re-patch the lit
            // materials; the same profile and a resize in place do not.
            controller.relinked = !same && !(live && samePrograms(profile, nextProfile));

            if (!nextProfile.enabled) {
                deactivate(true);
                profile = nextProfile;
                failure = null;
                return controller;
            }

            if (same) {
                profile = nextProfile;
                applyCascadeAppearance();
                configureStagger();
                return controller;
            }

            if (!controller.relinked) {
                profile = nextProfile;
                resizeInPlace();
                return controller;
            }

            deactivate(false);
            profile = nextProfile;
            failure = null;

            try {
                activate();
            } catch (error) {
                failure = error;
                deactivate(true);
                // A CSM failure must leave the original sun usable rather than abort
                // the game. The error is exposed on controller.error for diagnostics.
                console.warn('Cascaded shadows disabled; using the primary sun.', error);
            }

            return controller;
        },

        refreshMaterials,

        dispose() {
            if (disposed) return;
            deactivate(true);
            materials.clear();
            proxyStates.clear();
            disposed = true;
        },
    };

    function activate() {
        adoptPrimaryLight();
        const direction = orientedDirection(requestedDirection, primaryState?.light);

        rendererShadowState ??= { enabled: renderer.shadowMap.enabled };
        renderer.shadowMap.enabled = true;

        const splits = profile.splits;
        instance = createCsmInstance({
            camera,
            parent: scene,
            cascades: profile.cascades,
            maxFar: profile.maxFar,
            mode: splits ? 'custom' : 'practical',
            customSplitsCallback: splits
                ? (cascades, near, far, breaks) => metreBreaks(splits, near, far, breaks)
                : undefined,
            shadowMapSize: profile.mapSize,
            shadowBias: LEGACY_SHADOW_BIAS,
            lightDirection: direction,
            lightIntensity: primaryState?.intensity ?? profile.lightIntensity,
            lightNear: 1,
            // Low sun angles project the wide far plane deeply into light space.
            // 2.4x covers that span without inheriting the camera's 2200 m sky far.
            lightFar: Math.max(900, profile.maxFar * 2.4),
            lightMargin: profile.lightMargin,
        }, profile.racing);
        instance.fade = profile.fade;
        // Before the bounds: RacingCSM pads and snaps each box by its own map.
        applyCascadeMapSizes();
        instance.updateFrustums();

        // Enabled → enabled profile changes can alter CSM_CASCADES. Keep the
        // uniform objects stable so renderer-side cached uniform lists see the
        // same vec2[] grow from two to three entries before the new program is
        // uploaded. Replacing this object left a stale two-entry array attached
        // to some compiled materials and WebGLUniforms.flatten read array[2].
        // CSM_sheetBias (racing, double-sided receivers only) follows the same rule.
        uniforms ??= {
            CSM_cascades: { value: [] },
            CSM_sheetBias: { value: [] },
            cameraNear: { value: camera.near },
            shadowFar: { value: Math.min(camera.far, profile.maxFar) },
        };
        updateUniformValues();
        applyCascadeAppearance();
        disablePrimaryLight();
        setShadowProxyEnabled(true);
        for (const material of materials) {
            patchMaterial(material);
        }
        refreshMaterials();
        projectionState = readProjectionState(camera, projectionState);
        refreshIn = MATERIAL_REFRESH_FRAMES;
        camera.updateMatrixWorld();
        instance.update();

        configureStagger();
    }

    /**
     * Static casters stay world-exact in a map one frame old; only rivals
     * beyond the last seam lag a frame. A stale map that no longer covers the
     * view is re-rendered at once (advanceStagger).
     */
    function configureStagger() {
        if (!instance) return;
        const last = instance.lights[instance.cascades - 1];
        staggerLight = profile.stagger && instance.cascades > 1 ? last : null;
        last.shadow.autoUpdate = staggerLight === null;
        staggerPhase = 0;
        staggerForce = true;
        advanceStagger();
    }

    /**
     * A profile with the live one's shader keys (samePrograms): new map
     * sizes, range, light margin and bias on the existing cascades. No
     * material is re-patched or disposed, so every program stays linked; the
     * cascade uniforms are the same objects with new values. three r180
     * allocates a shadow map only while `shadow.map` is null, so the old maps
     * go here and the next shadow pass makes them at the new size.
     */
    function resizeInPlace() {
        instance.maxFar = profile.maxFar;
        instance.lightMargin = profile.lightMargin;
        instance.lightFar = Math.max(900, profile.maxFar * 2.4);
        instance.shadowMapSize = profile.mapSize;
        for (const light of instance.lights) {
            light.shadow.camera.far = instance.lightFar;
            light.shadow.map?.dispose();
            light.shadow.map = null;
        }
        // Before the bounds, as in activate(): RacingCSM pads each box by its map.
        applyCascadeMapSizes();
        instance.updateFrustums();
        updateUniformValues();
        applyCascadeAppearance();
        projectionState = readProjectionState(camera, projectionState);
        configureStagger();
    }

    function deactivate(removeMaterialPatches) {
        if (instance) {
            syncPrimaryAppearance();
        }
        if (instance) {
            instance.remove();
            for (const light of instance.lights) {
                light.shadow?.dispose?.();
            }
            instance.dispose();
            releaseShaderChunks();
            instance = null;
        }
        staggerLight = null;

        if (removeMaterialPatches) {
            for (const material of materials) {
                if (removePatch(material, MATERIAL_PATCH)) {
                    // Clear renderer-side uniforms/program bindings as well as
                    // the source patch. Material.dispose() keeps the material
                    // and its textures usable; the next render recompiles it.
                    material.dispose();
                }
            }
            materials.clear();
            // A disabled/disposed controller owns no live shader bindings. A
            // later re-enable receives a fresh uniform object during activate().
            uniforms = null;
        }
        restorePrimaryLight();
        setShadowProxyEnabled(false);

        if (rendererShadowState) {
            renderer.shadowMap.enabled = rendererShadowState.enabled;
            rendererShadowState = null;
        }
    }

    function adoptPrimaryLight() {
        if (primaryState) return;
        const light = findPrimaryDirectionalLight(scene);
        if (!light) return;

        primaryState = {
            light,
            visible: light.visible,
            castShadow: light.castShadow,
            intensity: light.intensity,
            color: light.color.clone(),
            shadowIntensity: light.shadow?.intensity ?? 1,
        };

        if (instance) {
            instance.lightDirection.copy(orientedDirection(requestedDirection, light));
            instance.updateFrustums();
            updateUniformValues();
            applyCascadeAppearance();
            disablePrimaryLight();
            staggerForce = true;
        }
    }

    function disablePrimaryLight() {
        if (!primaryState) return;
        primaryState.light.castShadow = false;
        primaryState.light.visible = false;
    }

    function syncPrimaryAppearance() {
        if (!primaryState) return;
        const { light } = primaryState;
        const shadowIntensity = light.shadow?.intensity ?? 1;
        if (light.intensity === primaryState.intensity && light.color.equals(primaryState.color)
            && shadowIntensity === primaryState.shadowIntensity) return;

        // Night lighting can scale the retained sun after CSM was created, and
        // the weather (D6) softens its shadows through shadow.intensity. The
        // module never changes these fields, so a difference is authoritative.
        primaryState.intensity = light.intensity;
        primaryState.color.copy(light.color);
        primaryState.shadowIntensity = shadowIntensity;
        applyCascadeAppearance();
    }

    function restorePrimaryLight() {
        if (!primaryState) return;
        const { light } = primaryState;
        light.visible = primaryState.visible;
        light.castShadow = primaryState.castShadow;
        light.intensity = primaryState.intensity;
        light.color.copy(primaryState.color);
    }

    function applyCascadeAppearance() {
        if (!instance) return;
        const color = profile.lightColor ?? primaryState?.color ?? new THREE.Color(0xffffff);
        const intensity = profile.lightIntensity ?? primaryState?.intensity ?? 1;
        // Uniform-only in r180 (LightShadow.intensity → shadowIntensity, which
        // CSMShader and the racing chunk pass to getShadow): no recompile.
        const shadowIntensity = primaryState?.shadowIntensity ?? 1;

        for (let index = 0; index < instance.lights.length; index += 1) {
            const light = instance.lights[index];
            light.name = `CSM cascade ${index + 1}/${instance.lights.length}`;
            light.userData.racingCsmCascade = true;
            light.color.copy(color);
            light.intensity = intensity;
            light.castShadow = true;
            light.shadow.radius = profile.fade ? 1.5 : 1;
            light.shadow.intensity = shadowIntensity;
        }
        applyCascadeMapSizes();
        applyCascadeBias();
    }

    /**
     * Before the first shadow render only: a size change either rebuilds the
     * instance or goes through resizeInPlace, which drops the old maps.
     */
    function applyCascadeMapSizes() {
        for (let index = 0; index < instance.lights.length; index += 1) {
            const size = profile.mapSizes?.[index] ?? profile.mapSize;
            instance.lights[index].shadow.mapSize.set(size, size);
        }
    }

    /**
     * Uniform-only (no recompile). 'texel' scales both biases with each
     * cascade's texel, so it must follow every box resize.
     */
    function applyCascadeBias() {
        if (!instance) return;
        // RacingCSM sizes each light's depth range to its box, so 'legacy'
        // keeps today's bias in metres there (the A/B the gate needs).
        const legacyMetres = -LEGACY_SHADOW_BIAS * (instance.lightFar - instance.lightNear);
        const sheets = uniforms?.CSM_sheetBias.value;
        while (sheets && sheets.length < instance.lights.length) {
            sheets.push(new THREE.Vector2());
        }
        for (let index = 0; index < instance.lights.length; index += 1) {
            const shadow = instance.lights[index].shadow;
            const camera = shadow.camera;
            if (profile.bias === 'texel') {
                cascadeBiasFor(
                    (camera.right - camera.left) / shadow.mapSize.x,
                    camera.far - camera.near,
                    CASCADE_BIAS,
                    _cascadeBias
                );
                shadow.bias = _cascadeBias.bias;
                shadow.normalBias = _cascadeBias.normalBias;
                sheets?.[index].set(_cascadeBias.sheetNormal, _cascadeBias.sheetDepth);
            } else {
                shadow.bias = profile.racing ? -legacyMetres / (camera.far - camera.near) : LEGACY_SHADOW_BIAS;
                shadow.normalBias = profile.normalBias;
                sheets?.[index].set(0, 0);
            }
        }
    }

    /**
     * Racing only: the last cascade renders on even frames, and on odd ones
     * too when a refresh is pending or its stale map stops covering the view
     * (fast yaw sweeps the far corners ~15 m per frame at 1 rad/s).
     */
    function advanceStagger() {
        if (!staggerLight) return;
        staggerPhase ^= 1;
        if (staggerForce || staggerPhase === 0 || !staleMapCovers(instance, instance.cascades - 1, camera)) {
            staggerLight.shadow.needsUpdate = true;
            staggerForce = false;
        }
    }

    // Reused by every refresh: it walks the whole scene every 120 frames, and
    // a fresh Set plus one wrapper array per mesh was steady GC churn.
    const reachable = new Set();
    const collectMaterial = (object) => {
        const material = object.material;
        if (Array.isArray(material)) {
            for (let index = 0; index < material.length; index += 1) {
                if (supportsCsm(material[index])) reachable.add(material[index]);
            }
        } else if (supportsCsm(material)) {
            reachable.add(material);
        }
    };

    function refreshMaterials() {
        if (disposed) return;

        reachable.clear();
        scene.traverse(collectMaterial);

        // Opponents and replacement ghosts own short-lived materials. Remove
        // their patches and strong references when their rigs leave the scene.
        for (const material of materials) {
            if (!reachable.has(material)) {
                if (removePatch(material, MATERIAL_PATCH)) {
                    material.dispose();
                }
                materials.delete(material);
            }
        }

        if (instance && uniforms) {
            for (const material of reachable) {
                if (materials.has(material)) continue;
                materials.add(material);
                patchMaterial(material);
            }
        }
        // Holds no materials between refreshes (a removed rig's included).
        reachable.clear();
    }

    function patchMaterial(material) {
        // CSM.setupMaterial() replaces onBeforeCompile. The game's wet surface,
        // cloud-shadow and material-detail patches share that hook, so reproduce
        // CSM's three defines/uniforms through the existing patch compositor.
        applyPatch(material, {
            name: MATERIAL_PATCH,
            uniforms,
            defines: {
                USE_CSM: 1,
                CSM_CASCADES: profile.cascades,
                ...(profile.fade ? { CSM_FADE: '' } : {}),
                // Also keys the program: a racing program never serves legacy.
                ...(profile.racing ? { CSM_SEAM_LINEAR: glslFloat(CSM_SEAM_LINEAR) } : {}),
            },
        });
        // A previously compiled two/three-cascade variant can otherwise be
        // reused from Three's per-material program cache without rerunning
        // onBeforeCompile, retaining the uniform object from an older profile.
        // dispose() only releases renderer properties/programs; the material,
        // maps and application-owned patch state remain valid.
        material.dispose();
    }

    function updateUniformValues() {
        if (!instance || !uniforms) return;
        const breaks = instance.breaks;
        const cascadeUniform = uniforms.CSM_cascades.value;

        while (cascadeUniform.length < breaks.length) {
            cascadeUniform.push(new THREE.Vector2());
        }
        // Do not shrink on 3 → 2 either. A cached three-cascade program can
        // still upload this binding until Three swaps programs; an extra valid
        // Vector2 is ignored by the new two-entry uniform, while a missing third
        // entry crashes WebGLUniforms.flatten(). Disable/dispose discards the
        // entire uniforms object, so retained tails do not outlive the controller.

        for (let index = 0; index < breaks.length; index += 1) {
            cascadeUniform[index].set(breaks[index - 1] ?? 0, breaks[index]);
        }
        uniforms.cameraNear.value = camera.near;
        uniforms.shadowFar.value = Math.min(camera.far, instance.maxFar);
    }

    function setShadowProxyEnabled(enabled) {
        if (!shadowProxy?.traverse) return;
        shadowProxy.traverse((object) => {
            if (!object.isMesh) return;
            if (!proxyStates.has(object)) proxyStates.set(object, object.castShadow);
            object.castShadow = enabled ? true : proxyStates.get(object);
        });
    }

    controller.setQuality(quality);
    return controller;
}

function resolveProfile(quality, camera, scene, renderer) {
    const name = normalizeQualityName(quality);
    const base = QUALITY_PROFILES[name] ?? QUALITY_PROFILES.auto;
    const settings = quality && typeof quality === 'object' ? quality : {};
    const disabled = quality === false || settings.csm === false || settings.cascadedShadows === false;

    if (disabled || !base.enabled) {
        return { ...QUALITY_PROFILES.low, name };
    }

    const maxTextureSize = Math.max(512, Math.min(2048, renderer.capabilities.maxTextureSize ?? 2048));
    const requestedCascades = finiteOr(settings.cascades ?? settings.csmCascades, base.cascades);
    const cascadeLimit = name === 'ultra' ? 3 : 2;
    const cascades = THREE.MathUtils.clamp(Math.round(requestedCascades), 1, cascadeLimit);
    const requestedMapSize = finiteOr(settings.shadowMapSize ?? settings.csmMapSize, base.mapSize);
    const mapSize = THREE.MathUtils.clamp(Math.round(requestedMapSize), 512, maxTextureSize);
    const fogFar = Number.isFinite(scene.fog?.far) ? scene.fog.far : camera.far;
    const requestedFar = finiteOr(settings.shadowFar ?? settings.csmFar, base.maxFar);
    const maxFar = Math.max(camera.near + 10, Math.min(requestedFar, fogFar, camera.far));
    const lightColor = settings.lightColor === undefined ? null : new THREE.Color(settings.lightColor);
    const lightIntensity = Number.isFinite(settings.lightIntensity) && settings.lightIntensity >= 0
        ? settings.lightIntensity
        : null;
    // The tier decides first: a profile without racing splits (Medium, Low)
    // ignores every racing field, csmSplits and csmBias included.
    const tierSplits = RACING_CSM_SPLITS[name];
    const racingSplits = tierSplits && (settings.csmRacing ?? RACING_CSM_DEFAULT) === true
        ? validSplits(settings.csmSplits) ?? tierSplits
        : null;
    const splits = racingSplits ? clampSplits(racingSplits, maxFar) : null;
    const racing = splits !== null;

    return {
        ...base,
        name,
        cascades: racing ? splits.length : cascades,
        mapSize,
        mapSizes: racing ? validMapSizes(settings.csmMapSizes, splits.length, maxTextureSize) : null,
        maxFar,
        fade: settings.csmFade ?? base.fade,
        lightColor,
        lightIntensity,
        racing,
        splits,
        bias: racing && settings.csmBias !== 'legacy' ? 'texel' : 'legacy',
        stagger: racing && settings.csmStagger !== false,
    };
}

/**
 * A measurement override of the per-cascade map sizes (`quality.csmMapSizes`,
 * racing only): one finite size per cascade, clamped like csmMapSize. A
 * length that does not match the cascades (after the fog clamp) is ignored.
 *
 * @param {unknown} sizes
 * @param {number} cascades
 * @param {number} maxTextureSize
 * @returns {number[]|null}
 */
function validMapSizes(sizes, cascades, maxTextureSize) {
    if (!Array.isArray(sizes) || sizes.length !== cascades || !sizes.every(Number.isFinite)) return null;
    return sizes.map((size) => THREE.MathUtils.clamp(Math.round(size), 512, maxTextureSize));
}

/**
 * A measurement override of the racing splits (`quality.csmSplits`, e.g.
 * [18, 850] to price the tight c0 without a third cascade): 1–4 ascending
 * positive metres, the last one being the far end. Anything else is ignored.
 *
 * @param {unknown} splits
 * @returns {readonly number[]|null}
 */
function validSplits(splits) {
    if (!Array.isArray(splits) || splits.length < 1 || splits.length > 4) return null;
    for (let index = 0; index < splits.length; index += 1) {
        const split = splits[index];
        if (!Number.isFinite(split) || split <= 0 || (index > 0 && split <= splits[index - 1])) return null;
    }
    return splits;
}

/**
 * Racing splits inside a fog-limited far: the last split becomes maxFar and
 * an inner split that would leave the last cascade under 15% of the range is
 * dropped.
 *
 * @param {readonly number[]} splits Metres, ascending, last = nominal far
 * @param {number} maxFar
 * @returns {number[]}
 */
function clampSplits(splits, maxFar) {
    const inner = splits.slice(0, -1).filter((split) => split < maxFar * 0.85);
    inner.push(maxFar);
    return inner;
}

/**
 * CSM custom-split callback for metre splits. The shader's linear depth is
 * z / (far − near), so this puts each blend seam exactly on its metre split.
 *
 * @param {readonly number[]} splits
 * @param {number} near
 * @param {number} far
 * @param {number[]} breaks Output, cleared by CSM
 */
function metreBreaks(splits, near, far, breaks) {
    const range = far - near;
    for (let index = 0; index < splits.length - 1; index += 1) {
        breaks.push(Math.min(splits[index], far * 0.85) / range);
    }
    breaks.push(1);
}

function normalizeQualityName(quality) {
    if (quality === false) return 'low';
    if (typeof quality === 'string') {
        const name = quality.toLowerCase();
        return QUALITY_PROFILES[name] ? name : 'auto';
    }
    if (!quality || typeof quality !== 'object') return 'auto';

    const candidate = quality.csmQuality
        ?? quality.preset
        ?? quality.level
        ?? quality.name
        ?? quality.shadows;
    if (typeof candidate !== 'string') return 'auto';
    const name = candidate.toLowerCase();
    return QUALITY_PROFILES[name] ? name : 'auto';
}

function sameProfile(left, right) {
    if (!left || !right) return false;
    return left.enabled === right.enabled
        && left.cascades === right.cascades
        && left.mapSize === right.mapSize
        && left.maxFar === right.maxFar
        && left.lightMargin === right.lightMargin
        && left.normalBias === right.normalBias
        && left.fade === right.fade
        && left.lightIntensity === right.lightIntensity
        && colorsEqual(left.lightColor, right.lightColor)
        && left.racing === right.racing
        && String(left.splits) === String(right.splits)
        && String(left.mapSizes) === String(right.mapSizes);
    // bias and stagger are applied in place: uniforms and update flags only.
}

/**
 * Whether two enabled stock-layout profiles compile the same material
 * programs: the patch's defines (USE_CSM, CSM_CASCADES, CSM_FADE). The rest
 * (map size, far, margin, bias, light colour) is uniforms or render targets,
 * which resizeInPlace changes on the live cascades. The racing layout
 * (measurement only, RACING_CSM_DEFAULT) keeps the rebuild: activate()
 * captures its splits in the instance's split callback.
 *
 * @param {object|null} left
 * @param {object|null} right
 * @returns {boolean}
 */
function samePrograms(left, right) {
    return Boolean(left?.enabled && right?.enabled && !left.racing && !right.racing)
        && left.cascades === right.cascades
        && left.fade === right.fade;
}

function colorsEqual(left, right) {
    if (left === right) return true;
    if (!left || !right) return false;
    return left.equals(right);
}

function supportsCsm(material) {
    return Boolean(material?.isMaterial && (
        material.isMeshStandardMaterial
        || material.isMeshPhysicalMaterial
        || material.isMeshLambertMaterial
        || material.isMeshPhongMaterial
        || material.isMeshToonMaterial
    ));
}

function findPrimaryDirectionalLight(scene) {
    let best = null;
    let bestScore = -Infinity;
    scene.traverse((object) => {
        if (!object.isDirectionalLight || object.userData?.racingCsmCascade) return;
        const score = (object.castShadow ? 4 : 0) + (object.visible ? 2 : 0) + (object.intensity > 0 ? 1 : 0);
        if (score > bestScore) {
            best = object;
            bestScore = score;
        }
    });
    return best;
}

function orientedDirection(requested, primaryLight) {
    const direction = requested.clone();
    if (!primaryLight) return direction;

    const lightPosition = new THREE.Vector3();
    const targetPosition = new THREE.Vector3();
    primaryLight.getWorldPosition(lightPosition);
    primaryLight.target.getWorldPosition(targetPosition);
    const primaryDirection = targetPosition.sub(lightPosition);
    if (primaryDirection.lengthSq() > 1e-8 && direction.dot(primaryDirection) < 0) {
        direction.negate();
    }
    return direction.normalize();
}

function readDirection(value) {
    const direction = new THREE.Vector3();
    if (value?.isVector3) {
        direction.copy(value);
    } else if (Array.isArray(value)) {
        direction.set(Number(value[0]), Number(value[1]), Number(value[2]));
    } else if (value && typeof value === 'object') {
        direction.set(Number(value.x), Number(value.y), Number(value.z));
    } else {
        direction.set(1, -1, 1);
    }

    if (![direction.x, direction.y, direction.z].every(Number.isFinite) || direction.lengthSq() < 1e-8) {
        throw new TypeError('createCascadedShadows: lightDirection must be a finite, non-zero vector');
    }
    return direction.normalize();
}

/**
 * @param {THREE.Camera} camera
 * @param {object|null} [previous] Reused when given: refreshes run mid-drive (FOV steps)
 * @returns {{near: number, far: number, fov: number, aspect: number, zoom: number}}
 */
function readProjectionState(camera, previous = null) {
    const state = previous ?? {};
    state.near = camera.near;
    state.far = camera.far;
    state.fov = camera.fov;
    state.aspect = camera.aspect;
    state.zoom = camera.zoom;
    return state;
}

function projectionNeedsRefresh(camera, previous) {
    if (!previous) return true;
    return Math.abs(camera.near - previous.near) > 1e-6
        || Math.abs(camera.far - previous.far) > 1e-6
        || Math.abs(camera.fov - previous.fov) > PROJECTION_FOV_HYSTERESIS
        || Math.abs(camera.aspect - previous.aspect) > 1e-4
        || Math.abs(camera.zoom - previous.zoom) > 1e-4;
}

function finiteOr(value, fallback) {
    const number = Number(value);
    return Number.isFinite(number) ? number : fallback;
}

function createCsmInstance(options, racing = false) {
    if (racing) {
        // Derive (and validate) the racing chunks before CSM adds any light:
        // a three upgrade must fail here, not leave cascade lights behind.
        racingCsmChunks();
    }

    const first = chunkState.references === 0;
    if (first) {
        chunkState.originalFragment = THREE.ShaderChunk.lights_fragment_begin;
        chunkState.originalPars = THREE.ShaderChunk.lights_pars_begin;
    }

    const parent = options.parent;
    const childrenBefore = parent.children.length;
    let csm;
    try {
        csm = racing ? new RacingCSM(options) : new SteadyCSM(options);
    } catch (error) {
        // CSM adds its lights and targets before it injects the chunks. Remove
        // whatever the constructor appended: the controller never saw them.
        for (const child of parent.children.slice(childrenBefore)) {
            child.shadow?.dispose?.();
            parent.remove(child);
        }
        if (first) {
            THREE.ShaderChunk.lights_fragment_begin = chunkState.originalFragment;
            THREE.ShaderChunk.lights_pars_begin = chunkState.originalPars;
            clearChunkState();
        }
        throw error;
    }

    if (first) {
        chunkState.installedFragment = THREE.ShaderChunk.lights_fragment_begin;
        chunkState.installedPars = THREE.ShaderChunk.lights_pars_begin;
    }
    chunkState.references += 1;
    return csm;
}

function releaseShaderChunks() {
    chunkState.references = Math.max(0, chunkState.references - 1);
    if (chunkState.references !== 0) return;

    // Do not overwrite a later third-party ShaderChunk patch. Stock and racing
    // instances may replace each other's chunk while both are alive.
    const fragment = THREE.ShaderChunk.lights_fragment_begin;
    if (fragment === chunkState.installedFragment
        || fragment === CSMShader.lights_fragment_begin
        || (racingChunks !== null && fragment === racingChunks.fragment)) {
        THREE.ShaderChunk.lights_fragment_begin = chunkState.originalFragment;
    }
    const pars = THREE.ShaderChunk.lights_pars_begin;
    if (pars === chunkState.installedPars
        || pars === CSMShader.lights_pars_begin
        || (racingChunks !== null && pars === racingChunks.pars)) {
        THREE.ShaderChunk.lights_pars_begin = chunkState.originalPars;
    }
    clearChunkState();
}

function clearChunkState() {
    chunkState.originalFragment = null;
    chunkState.originalPars = null;
    chunkState.installedFragment = null;
    chunkState.installedPars = null;
}

// ── Racing layout (S6) ───────────────────────────────────────────────────

/** @type {{fragment: string, pars: string}|null} Derived once, validated on first use. */
let racingChunks = null;

/**
 * Largest normal offset a racing profile's 'legacy' bias applies; the boxes
 * pad for it as well as for the capped texel offset.
 */
const RACING_LEGACY_NORMAL_BIAS = Math.max(...Object.keys(RACING_CSM_SPLITS)
    .map((name) => QUALITY_PROFILES[name].normalBias));

const _origin = new THREE.Vector3();
const _up = new THREE.Vector3(0, 1, 0);
const _center = new THREE.Vector3();
const _bbox = new THREE.Box3();
const _cameraToLight = new THREE.Matrix4();
const _lightOrientation = new THREE.Matrix4();
const _lightOrientationInverse = new THREE.Matrix4();
const _lightSpaceFrustum = new CSMFrustum({ webGL: true });

/**
 * The blend band CSMShader uses at a seam, in normalised view depth
 * (linearDepth = z / (shadowFar − cameraNear)). JS mirror of the patched GLSL.
 *
 * @param {number} edge Seam position, normalised
 * @param {number} [linear=CSM_SEAM_LINEAR] 0 gives the stock band
 * @returns {number}
 */
export function csmSeamMargin(edge, linear = CSM_SEAM_LINEAR) {
    return Math.max(0.25 * edge * edge, linear * edge);
}

/**
 * Texel-proportional bias of one cascade, capped for single-sided receivers;
 * the sheet terms are the capped-off part a double-sided receiver gets back.
 *
 * @param {number} texelMetres Width of one shadow-map texel
 * @param {number} depthRange Shadow camera far − near (normalises the depth terms)
 * @param {{depthTexels: number, normalTexels: number, maxDepthMetres?: number, maxNormalMetres?: number}} [constants]
 * @param {{bias: number, normalBias: number, sheetNormal: number, sheetDepth: number}} [out]
 *   bias: normalised, ≤ 0 (LightShadow.bias); normalBias: metres; sheetNormal
 *   and sheetDepth: normalised, ≥ 0 (the CSM_sheetBias uniform)
 * @returns {{bias: number, normalBias: number, sheetNormal: number, sheetDepth: number}}
 */
export function cascadeBiasFor(
    texelMetres,
    depthRange,
    constants = CASCADE_BIAS,
    out = { bias: 0, normalBias: 0, sheetNormal: 0, sheetDepth: 0 }
) {
    const depth = constants.depthTexels * texelMetres;
    const normal = constants.normalTexels * texelMetres;
    const cappedDepth = Math.min(depth, constants.maxDepthMetres ?? Infinity);
    const cappedNormal = Math.min(normal, constants.maxNormalMetres ?? Infinity);
    out.bias = -cappedDepth / depthRange;
    out.normalBias = cappedNormal;
    out.sheetNormal = (normal - cappedNormal) / depthRange;
    out.sheetDepth = (depth - cappedDepth) / depthRange;
    return out;
}

/**
 * CSMShader's lights_fragment_begin with two additions, each inert unless
 * the program defines CSM_SEAM_LINEAR (racing), so any other program is the
 * stock shader:
 * - the seam band floored at CSM_SEAM_LINEAR·edge (RacingCSM's boxes are
 *   derived from it);
 * - on double-sided receivers (CSM_SHEET_BIAS, from the racing pars), the
 *   sheet bias of CASCADE_BIAS, slope-scaled by the rasterised face.
 * Throws when three changes a patched line.
 *
 * @param {string} [source]
 * @returns {string}
 */
export function createRacingCsmFragment(source = CSMShader.lights_fragment_begin) {
    requireStock(source, STOCK_SEAM_MARGIN, 1, 'seam margin changed; re-derive RacingCSM seam coverage');
    requireStock(source, STOCK_LINEAR_DEPTH, 1, 'cascade depth line changed; re-derive the sheet bias');
    requireStock(source, STOCK_SHADOW_READ, STOCK_SHADOW_READS, 'directional shadow reads changed; re-derive the sheet bias');
    return source
        .replace(STOCK_SEAM_MARGIN, [
            '#ifdef CSM_SEAM_LINEAR',
            '\t\t\t\tmargin = max( 0.25 * pow( closestEdge, 2.0 ), CSM_SEAM_LINEAR * closestEdge );',
            '\t\t\t\t#else',
            `\t\t\t\t${STOCK_SEAM_MARGIN}`,
            '\t\t\t\t#endif',
        ].join('\n'))
        .replace(STOCK_LINEAR_DEPTH, [
            STOCK_LINEAR_DEPTH,
            '\t#ifdef CSM_SHEET_BIAS',
            // Derivatives here, in uniform control flow; ASCII only (GLSL ES).
            '\t\t// The rasterised face: canopies and billboards replace the shading normal.',
            '\t\tvec3 csmSheetFace = normalize( cross( dFdx( vViewPosition ), dFdy( vViewPosition ) ) );',
            '\t\tfloat csmSheetSecant = 1.0 / max( abs( dot( csmSheetFace, directionalLights[ 0 ].direction ) ), '
                + `${glslFloat(CASCADE_BIAS.sheetMinCos)} );`,
            '\t#endif',
        ].join('\n'))
        .replaceAll(STOCK_SHADOW_READ, [
            STOCK_SHADOW_READ,
            '\t\t\t\t#ifdef CSM_SHEET_BIAS',
            '\t\t\t\tdirectionalLightShadow.shadowBias -= CSM_sheetBias[ i ].x * csmSheetSecant + CSM_sheetBias[ i ].y;',
            '\t\t\t\t#endif',
        ].join('\n'));
}

/**
 * CSMShader's lights_pars_begin plus the sheet-bias uniform, declared (and
 * CSM_SHEET_BIAS defined) only for a racing, double-sided, shadowed program.
 *
 * @param {string} [source]
 * @returns {string}
 */
export function createRacingCsmPars(source = CSMShader.lights_pars_begin) {
    return [
        source,
        '#if defined( USE_CSM ) && defined( CSM_CASCADES ) && defined( CSM_SEAM_LINEAR ) && defined( DOUBLE_SIDED ) '
            + '&& defined( USE_SHADOWMAP ) && NUM_DIR_LIGHT_SHADOWS > 0',
        '\t#define CSM_SHEET_BIAS',
        '\tuniform vec2 CSM_sheetBias[ CSM_CASCADES ];',
        '#endif',
    ].join('\n');
}

/**
 * @param {string} source
 * @param {string} line
 * @param {number} expected Occurrences
 * @param {string} message
 */
function requireStock(source, line, expected, message) {
    if (source.split(line).length - 1 !== expected) {
        throw new Error(`csm.js: CSMShader ${message}`);
    }
}

function racingCsmChunks() {
    racingChunks ??= { fragment: createRacingCsmFragment(), pars: createRacingCsmPars() };
    return racingChunks;
}

/**
 * Stock CSM whose update() does not allocate (stock builds a Vector3 per call,
 * every frame). The arithmetic is stock's, operation for operation, so the
 * legacy layout's light placement is bit-identical. The texel snap reads each
 * light's own map (equal to shadowMapSize unless csmMapSizes says otherwise).
 */
class SteadyCSM extends CSM {
    update() {
        const frustums = this.frustums;
        _lightOrientation.lookAt(_origin, this.lightDirection, _up);
        _lightOrientationInverse.copy(_lightOrientation).invert();
        _cameraToLight.multiplyMatrices(_lightOrientationInverse, this.camera.matrixWorld);

        for (let index = 0; index < frustums.length; index += 1) {
            const light = this.lights[index];
            const shadowCamera = light.shadow.camera;
            const mapSize = light.shadow.mapSize.x;
            const texelWidth = (shadowCamera.right - shadowCamera.left) / mapSize;
            const texelHeight = (shadowCamera.top - shadowCamera.bottom) / mapSize;
            frustums[index].toSpace(_cameraToLight, _lightSpaceFrustum);

            const nearVerts = _lightSpaceFrustum.vertices.near;
            const farVerts = _lightSpaceFrustum.vertices.far;
            _bbox.makeEmpty();
            for (let corner = 0; corner < 4; corner += 1) {
                _bbox.expandByPoint(nearVerts[corner]);
                _bbox.expandByPoint(farVerts[corner]);
            }

            _bbox.getCenter(_center);
            _center.z = _bbox.max.z + this.lightMargin;
            _center.x = Math.floor(_center.x / texelWidth) * texelWidth;
            _center.y = Math.floor(_center.y / texelHeight) * texelHeight;
            _center.applyMatrix4(_lightOrientation);

            light.position.copy(_center);
            light.target.position.copy(_center);
            light.target.position.x += this.lightDirection.x;
            light.target.position.y += this.lightDirection.y;
            light.target.position.z += this.lightDirection.z;
        }
    }
}

/**
 * CSM whose cascade boxes cover everything the seam-widened shader samples.
 *
 * Stock CSM sizes a box from its frustum slice plus a fade margin measured
 * against max(camera.far, maxFar), which falls short of the shader's own
 * blend band: lookups past the box read as lit, a light band at every seam
 * (ultra-plan R10). Here each slice is first refitted to the depths the
 * shader reads it at and to the FOV hysteresis (fitRacingSlices), and the
 * stock bounding logic then runs on it, padded for the PCF kernel, the texel
 * snap and the normal offset. Breaks (the shader's seams) are untouched.
 */
export class RacingCSM extends SteadyCSM {
    _initCascades() {
        super._initCascades();
        fitRacingSlices(this, this.fovPadDegrees);
    }

    _updateShadowBounds() {
        for (let index = 0; index < this.frustums.length; index += 1) {
            const shadow = this.lights[index].shadow;
            const mapSize = shadow.mapSize.x;
            const pad = BOX_PAD_TEXELS / mapSize;
            const normal = CASCADE_BIAS.normalTexels / mapSize;
            const { near, far } = this.frustums[index].vertices;
            // Same diameter test as stock: the square of this side, centred on
            // the slice's light-space bbox, contains the slice at any rotation.
            const point1 = far[0];
            const point2 = point1.distanceTo(far[2]) > point1.distanceTo(near[2]) ? far[2] : near[2];
            const diameter = point1.distanceTo(point2);
            // side = diameter + 2·(pad·side + normal offset), where the offset
            // is 1.5 texels capped at maxNormalMetres, or the legacy metres.
            let side = diameter / (1 - 2 * (pad + normal));
            const offset = normal * side;
            if (offset > CASCADE_BIAS.maxNormalMetres || offset < RACING_LEGACY_NORMAL_BIAS) {
                const metres = Math.max(Math.min(offset, CASCADE_BIAS.maxNormalMetres), RACING_LEGACY_NORMAL_BIAS);
                side = (diameter + 2 * metres) / (1 - 2 * pad);
            }
            const shadowCamera = shadow.camera;
            shadowCamera.left = -side / 2;
            shadowCamera.right = side / 2;
            shadowCamera.top = side / 2;
            shadowCamera.bottom = -side / 2;
            // The light sits lightMargin in front of the slice, whose depth
            // along the light is at most its diameter. The shared 2.4·maxFar
            // clipped the far cascade at a wide FOV and a low sun (receivers
            // past it read as lit), and made c0 a 2 km caster column.
            shadowCamera.far = this.lightNear + this.lightMargin + side;
            shadowCamera.updateProjectionMatrix();
        }
    }

    _injectInclude() {
        const chunks = racingCsmChunks();
        THREE.ShaderChunk.lights_fragment_begin = chunks.fragment;
        THREE.ShaderChunk.lights_pars_begin = chunks.pars;
    }
}

/**
 * FOV margin (degrees, vertical) the slices are fitted for. A prototype
 * field, not a class field: CSM's constructor already splits the frustum.
 * Tests zero it to show the drift it covers.
 */
RacingCSM.prototype.fovPadDegrees = PROJECTION_FOV_HYSTERESIS;

/**
 * Refits every cascade slice to what the racing shader samples. Along the
 * view rays: with fade, the blend band on both sides of each seam, clamped to
 * the camera near and the last cascade's far. Across them: the frustum of
 * fov + fovPadDegrees, so a FOV that eases under the rebuild threshold
 * (speed FOV, TV zoom) still samples inside the boxes. Not per frame: only
 * on updateFrustums().
 *
 * @param {CSM} csm With breaks and frustums freshly split
 * @param {number} fovPadDegrees
 */
function fitRacingSlices(csm, fovPadDegrees) {
    const camera = csm.camera;
    if (!camera.isPerspectiveCamera) return;
    const near = camera.near;
    const far = Math.min(camera.far, csm.maxFar);
    const range = far - near;
    const rays = csm.mainFrustum.vertices.far;
    const last = csm.frustums.length - 1;
    const halfFov = THREE.MathUtils.degToRad(camera.fov) / 2;
    const paddedHalfFov = Math.min(halfFov + THREE.MathUtils.degToRad(fovPadDegrees) / 2, Math.PI / 2 - 1e-3);
    const widen = Math.tan(paddedHalfFov) / Math.tan(halfFov);
    const bandScale = csm.fade ? 0.5 : 0;

    for (let index = 0; index <= last; index += 1) {
        const from = csm.breaks[index - 1] ?? 0;
        const to = csm.breaks[index];
        const nearDepth = index === 0 ? near : Math.max(near, (from - bandScale * csmSeamMargin(from)) * range);
        const farDepth = index === last ? far : (to + bandScale * csmSeamMargin(to)) * range;
        const vertices = csm.frustums[index].vertices;
        for (let corner = 0; corner < 4; corner += 1) {
            const ray = rays[corner];
            const depth = -ray.z;
            vertices.near[corner].set(ray.x * widen, ray.y * widen, ray.z).multiplyScalar(nearDepth / depth);
            vertices.far[corner].set(ray.x * widen, ray.y * widen, ray.z).multiplyScalar(farDepth / depth);
        }
    }
}

/**
 * Whether a staggered cascade's map, rendered on an earlier frame (its
 * shadow.matrix is that frame's), still covers the cascade's slice as the
 * camera sees it now, kernel and normal offset included. Allocation-free.
 *
 * @param {CSM} csm
 * @param {number} index
 * @param {THREE.Camera} camera matrixWorld current
 * @returns {boolean}
 */
function staleMapCovers(csm, index, camera) {
    const shadow = csm.lights[index].shadow;
    const side = shadow.camera.right - shadow.camera.left;
    const pad = BOX_PAD_TEXELS / shadow.mapSize.x + shadow.normalBias / side;
    const { near, far } = csm.frustums[index].vertices;
    for (let corner = 0; corner < 8; corner += 1) {
        const vertex = corner < 4 ? near[corner] : far[corner - 4];
        _staleCorner.copy(vertex).applyMatrix4(camera.matrixWorld).applyMatrix4(shadow.matrix);
        if (_staleCorner.x < pad || _staleCorner.x > 1 - pad
            || _staleCorner.y < pad || _staleCorner.y > 1 - pad
            || _staleCorner.z > 1) {
            return false;
        }
    }
    return true;
}

/**
 * @param {number} value
 * @returns {string} A GLSL float literal
 */
function glslFloat(value) {
    return Number.isInteger(value) ? value.toFixed(1) : String(value);
}
