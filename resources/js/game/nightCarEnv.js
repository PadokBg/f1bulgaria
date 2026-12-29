import * as THREE from 'three';
import { FullScreenQuad } from 'three/addons/postprocessing/Pass.js';

/**
 * What the cars reflect at a night track (step 7 W7, item 11): the scene's own
 * night sky with six light bars in it, so a floodlit car shows lamps on its
 * paint. The sky alone is dark all round, and the red read painted flat.
 *
 * Its own lazy chunk: carFinish.js loads it on a desktop at a night track,
 * behind visualsV2 and never on the rescue tier, builds it once per Game behind
 * the loading screen and hands it to every car.
 *
 * One draw at load, nothing per frame. The scene's map is a PMREM: the sky
 * blurred for each roughness, all levels packed into one texture. The picture is
 * that texture with the bars added on every level as wide as the level's own
 * blur, so nothing is filtered again. Its size has to stay the scene's: three
 * writes it into every program that samples the map (envMapCubeUVHeight,
 * CUBEUV_*), so another one would relink the cars.
 *
 * The bars lie 27° over the horizon, where the car's panels look from the chase
 * camera (higher up no panel looks), one every 60°. Narrow and dark between: as
 * a band all but closed they turned a third of the red paint pale from behind
 * (now at most a twelfth: green at 40 of 255 or more). A warm white: on the
 * red paint it takes a third less than white would from R − G − B, which is what
 * a red flash is counted by.
 *
 * Photosensitivity: the bars stand still in the world and belong to no lamp the
 * car passes; their light has a ceiling, and edges so wide that a turning car
 * takes several frames to cross one. Rubber and other rough surfaces see none of
 * it: the key and the fill are the same floodlights' light on them already.
 */

/** The ceiling of the bars' light; 0 leaves the cars the sky alone. */
const LIGHT = 1.7;

/**
 * The share of it that a smooth coat mirrors: this at a roughness under 0.15,
 * all of it from 0.22, four fifths on the engine cover (0.2). The halo is such
 * a coat an arm's length from the driver's eye, seen at a grazing angle, and it
 * shakes with the head: at full light its thin bright lines flicker.
 */
const SMOOTH = 0.1;

const FRAGMENT = /* glsl */ `
uniform sampler2D tSky;

void main() {
	vec2 at = gl_FragCoord.xy;
	gl_FragColor = texelFetch( tSky, ivec2( at ), 0 );
	// The level and the face of this texel (three's PMREMGenerator _createPlanes): the levels stand
	// on each other, their faces halving down to 16 px; six rougher ones follow beside the last.
	float size = float( textureSize( tSky, 0 ).y / 4 );
	for ( ; size > 16.0 && at.y > 2.0 * size; size *= 0.5 ) at.y -= 2.0 * size;
	vec2 tile = floor( at / size );
	float rougher = floor( ( tile.x + 0.5 ) / 3.0 );
	float blur = rougher > 0.0 ? 0.1 * rougher + 0.03 : 1.0 / size;
	// The way it looks (its getDirection, inside a border of one texel).
	vec3 d = vec3( ( at - tile * size - 1.0 ) / ( 0.5 * size - 1.0 ) - 1.0, 1.0 - 2.0 * tile.y );
	tile.x -= 3.0 * rougher;
	d = normalize( tile.x < 1.0 ? vec3( d.z, d.y, d.z * d.x ) : tile.x < 2.0 ? vec3( - d.x, d.z, - d.z * d.y ) : vec3( - d.z * d.x, d.yz ) );
	// 27 degrees up (its sine and cosine) with an edge of 2.5 (squared radians), widened by the blur;
	// round the horizon six of them, with nothing between.
	float light = exp( ( 0.4540 * d.y + 0.8910 * length( d.xz ) - 1.0 ) / ( 0.0019 + blur * blur ) )
		* max( 1.2 + 1.9 * cos( 6.0 * atan( d.x, d.z ) ), 0.0 ) * max( 1.0 - 4.0 * blur, 0.0 );
	gl_FragColor.rgb += min( light, float( ${LIGHT} ) ) * ( size > 16.0 ? float( ${SMOOTH} ) : 1.0 ) * vec3( 1.0, 0.9, 0.74 );
}`;

/**
 * @typedef {object} NightCarEnv
 * @property {THREE.Texture} texture  A PMREM the size of the scene's (another size changes the cars' programs)
 * @property {THREE.Euler} rotation   Its envMapRotation: the scene's, whose sky it holds
 * @property {() => void} dispose
 */

/**
 * @param {object} game  Game (its renderer, envRT, scene, renderTier)
 * @returns {NightCarEnv|null} null: the cars keep the scene's map (desktop Low, no map, a lost context)
 * @throws {Error} When the driver does not link the shader; the cars keep the scene's map then too
 */
export function buildNightCarEnv({ renderer, envRT, scene, renderTier }) {
    if (renderTier.tier === 'L' || !envRT || renderer.getContext().isContextLost()) {
        return null;
    }
    const target = envRT.clone();
    const material = new THREE.ShaderMaterial({
        vertexShader: 'void main() { gl_Position = vec4( position, 1.0 ); }',
        fragmentShader: FRAGMENT,
        uniforms: { tSky: { value: envRT.texture } },
    });
    // Game ends the session on a shader that does not link; without this one only the lamps are missing.
    const { debug } = renderer;
    const { onShaderError } = debug;
    const previous = renderer.getRenderTarget();
    let failed = false;
    debug.onShaderError = () => {
        failed = true;
    };
    try {
        renderer.setRenderTarget(target);
        new FullScreenQuad(material).render(renderer);
    } finally {
        renderer.setRenderTarget(previous);
        debug.onShaderError = onShaderError;
        material.dispose();
    }
    if (failed) {
        target.dispose();
        throw new Error('nightCarEnv: no program');
    }
    return { texture: target.texture, rotation: scene.environmentRotation, dispose: () => target.dispose() };
}
