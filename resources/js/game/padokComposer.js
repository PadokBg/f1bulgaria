/**
 * PadokComposer (camera-and-lens spec §1.3, ultra plan v2 U-POST step 6):
 * EffectComposer with three rotating targets for the Ultra chain.
 *
 * Why. Game's composer has two targets: the 4× MSAA HalfFloat scene target
 * (with the DepthTexture everything samples) and one plain HalfFloat ping
 * target. With Ultra's GTAO pass between RenderPass and bloom, the swaps
 * leave the grade writing INTO the MSAA scene target: a full-screen
 * read-modify-write of four samples plus a colour and depth resolve every
 * frame, and, wherever three renders multisampled targets through
 * WEBGL_multisampled_render_to_texture, a depth feedback loop that forces the
 * grade onto its chase program (postfx.js drawsIntoSampledDepth: no defocus,
 * haze, veil or rigidity onboard). Here the scene target is only ever read
 * after RenderPass draws it; every later pass rotates between A and B:
 *
 *   RenderPass  —      → scene        GTAO   scene → A (swap: read A, write B)
 *   Bloom       adds into A           Grade  A → B     (swap: read B, write A)
 *   (ghosts)    add into B            Output B → screen
 *
 * Each frame starts with read = scene, write = A and ends with the same roles
 * (so Game's post-render swap-back check is a no-op; INT removes it).
 *
 * Lazy: only Ultra (quality.ao) uses it; ultraPostfx.js re-exports
 * installPadokComposer, so the one Ultra import() brings it. B costs +16.6 MB
 * at 1080p (RGBA16F), the same as the ping target.
 */

import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';

/**
 * @param {EffectComposer} composer
 * @param {object} next
 * @returns {object}
 */
function nextTarget(composer, next) {
    return next === composer.targetA ? composer.targetB : composer.targetA;
}

export class PadokComposer extends EffectComposer {
    /**
     * @param {import('three').WebGLRenderer} renderer
     * @param {import('three').WebGLRenderTarget} pingTarget A (plain HalfFloat, no depth)
     * @param {import('three').WebGLRenderTarget} sceneTarget The MSAA scene target with its DepthTexture
     */
    constructor(renderer, pingTarget, sceneTarget) {
        super(renderer, pingTarget);
        initRotation(this, sceneTarget);
    }

    render(deltaTime) {
        this.readBuffer = this.sceneTarget;
        this.writeBuffer = this.targetA;
        super.render(deltaTime);
        this.readBuffer = this.sceneTarget;
        this.writeBuffer = this.targetA;
    }

    /** After a swapping pass: out of the scene target into A/B, then A ↔ B. */
    swapBuffers() {
        if (this.readBuffer === this.sceneTarget) {
            this.readBuffer = this.writeBuffer;
            this.writeBuffer = nextTarget(this, this.writeBuffer);
            return;
        }
        const read = this.readBuffer;
        this.readBuffer = this.writeBuffer;
        this.writeBuffer = read;
    }

    /**
     * Logical size (EffectComposer's contract): A, B, every pass and the
     * scene target, which is no longer one of the composer's two own.
     *
     * @param {number} width
     * @param {number} height
     */
    setSize(width, height) {
        super.setSize(width, height);
        this.sceneTarget.setSize(this._width * this._pixelRatio, this._height * this._pixelRatio);
    }

    /** A, B and the scene target (its DepthTexture stays the owner's, as before). */
    dispose() {
        super.dispose();
        this.sceneTarget.dispose();
    }
}

/**
 * Turns Game's existing EffectComposer (renderTarget1 = the ping target,
 * renderTarget2 = readBuffer = the scene target) into a PadokComposer in
 * place, once GTAO is inserted: allocates B, keeps every pass and size. The
 * one Game.js line on Ultra (U-POST hand-off). Idempotent.
 *
 * @param {EffectComposer} composer
 * @param {import('three').WebGLRenderTarget} sceneTarget
 * @returns {PadokComposer} the same object
 */
export function installPadokComposer(composer, sceneTarget) {
    if (composer instanceof PadokComposer) {
        return composer;
    }
    const ping = composer.renderTarget1;
    const b = ping.clone();
    b.texture.name = 'PadokComposer.B';
    Object.setPrototypeOf(composer, PadokComposer.prototype);
    composer.renderTarget2 = b;
    initRotation(composer, sceneTarget);

    return composer;
}

/**
 * @param {EffectComposer} composer
 * @param {import('three').WebGLRenderTarget} sceneTarget
 */
function initRotation(composer, sceneTarget) {
    composer.sceneTarget = sceneTarget;
    composer.targetA = composer.renderTarget1;
    composer.targetB = composer.renderTarget2;
    composer.targetB.texture.name ||= 'PadokComposer.B';
    composer.readBuffer = sceneTarget;
    composer.writeBuffer = composer.targetA;
}
