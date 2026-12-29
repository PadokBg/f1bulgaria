/**
 * Clouds with volume (desktop High and Ultra, circuits whose look names a
 * mood in look.clouds.volume). A chunk of its own, imported by
 * roomDesktop.js syncClouds; no other tier downloads it.
 *
 * How it stays still at 300 km/h: the layer is marched into a small map of
 * the whole sky (azimuth × height), not into a buffer of the screen. A map is
 * built strip by strip over `slices` frames, all of it from one point and one
 * moment, and the picture always shows two finished maps, one fading into the
 * next. Every pixel of sky looks its cloud up by where that cloud stands in
 * the world (its distance is in the map), so the camera's motion and the drift
 * between two maps are followed, not smeared. Nothing on the ground is in the
 * maps: trees, cars and cuts of the camera leave no trails, and the cost does
 * not grow with the window.
 *
 * A map texel holds four numbers: the light from the sun and from the sky that
 * the cloud sends to the eye, how much it hides, and how far it is. Colours,
 * haze and the clear air behind come in the last step, a screen triangle at
 * the far plane drawn after the solid world, so only visible sky is paid for.
 *
 * The seen place is carried by the camera's steps, not by its position: a cut
 * to a camera far away keeps the sky it had.
 */

import * as THREE from 'three';
import { FOG_UNIFORMS } from './atmosphere.js';
import { createCloudField } from './cloudField.js';
import { cloudNoiseTasks } from './cloudNoise.js';

export { CLOUD_MOODS } from './cloudMoods.js';

/** Map size, march steps and strips per tier. */
export const CLOUD_TIERS = Object.freeze({
    H: Object.freeze({ width: 2560, height: 544, steps: 96, slices: 32 }),
    U: Object.freeze({ width: 4096, height: 800, steps: 128, slices: 32 }),
});

/** A camera step longer than this (m) is a cut: the sky stays where it was. */
const CUT_METRES = 45;
/** Seconds of the fade when the tier or the weather takes the clouds away or brings them back. */
const FADE_SECONDS = 1.5;
/** How often the sun's way through the layer is looked at, and how fast the lens follows (s). */
const SUN_EVERY = 0.25;
const SUN_EASE = 0.6;
/**
 * Seconds in which the clouds pale by half when a television camera comes on, and come back after it. Its long lens pans: a cloud's
 * bright edge slides over every pixel of the upper picture, several times a second (36 of 84 windows of the lap beat). What is left
 * of it goes into the smear along the pan (tvShutter.js).
 */
const PALE_SECONDS = 0.5;

const QUAD_VERTEX = /* glsl */ `
varying vec2 vUv;
void main() {
	vUv = uv;
	gl_Position = vec4( position.xy, 0.0, 1.0 );
}
`;

/**
 * Azimuth × height: v² is the sine of the height, so the low sky, which the
 * cameras see, has most of the rows.
 */
const MAP_GLSL = /* glsl */ `
vec2 skyUv( vec3 d ) {
	return vec2( atan( d.x, d.z ) * 0.15915494309 + 0.5, sqrt( clamp( d.y, 0.0, 1.0 ) ) );
}
vec3 skyDir( vec2 uv ) {
	float a = ( uv.x - 0.5 ) * 6.28318530718;
	float y = uv.y * uv.y;
	float r = sqrt( max( 0.0, 1.0 - y * y ) );
	return vec3( sin( a ) * r, y, cos( a ) * r );
}
`;

/** Keep cloudDensity() in step with cloudField.js densityAt(). */
const MARCH_FRAGMENT = /* glsl */ `
varying vec2 vUv;
uniform sampler3D tShape;
uniform sampler3D tDetail;
uniform sampler2D tWeather;
uniform vec2 uEye;
uniform vec3 uSun;
uniform vec4 uLayer;   // base, thick, cover, soft
uniform vec4 uShape;   // lowest, tallest, foot, middle billows
uniform vec4 uTile;    // 1/metres: shape, detail, fine detail, weather
uniform vec4 uEat;     // detail, fine detail, density, fill
uniform vec4 uPhase;   // forward, backward, share of the backward, seed shift
uniform vec3 uLight;   // scatter light, scatter opacity, light under a base
uniform vec2 uFiner;  // the two details' level of blur over the shape's
uniform vec3 uPixel;   // radians of a map texel, march reach, height at a cloud's rim
${MAP_GLSL}
// lod is the shape texture's, unclamped: the finer details are repeated more often and start blurring sooner.
float cloudDensity( vec3 p, float lod, float fine ) {
	float h = ( p.y - uLayer.x ) / uLayer.y;
	if ( h <= 0.0 || h >= 1.0 ) return 0.0;
	vec2 w = textureLod( tWeather, p.xz * uTile.w + vec2( uPhase.w, 0.0 ), 0.0 ).rg;
	float c = clamp( ( w.r - 1.0 + uLayer.z ) / uLayer.w, 0.0, 1.0 );
	if ( c <= 0.0 ) return 0.0;
	// Low at its rim, high over its middle: a dome, not a wall.
	float tall = mix( uShape.x, uShape.y, w.g ) * ( uPixel.z + ( 1.0 - uPixel.z ) * c * ( 2.0 - c ) );
	float cp = c * smoothstep( 0.0, uShape.z, h ) * ( 1.0 - smoothstep( tall * 0.3, tall, h ) );
	if ( cp <= 0.0 ) return 0.0;
	vec2 s = textureLod( tShape, p * uTile.x, max( lod, 0.0 ) ).rg;
	float d = ( mix( s.r, s.g, uShape.w ) + uEat.w * cp - 1.0 + cp ) / max( cp, 1e-3 );
	if ( d <= 0.0 ) return 0.0;
	d = min( d, 1.0 ) * cp;
	if ( fine > 0.5 ) {
		float up = clamp( h * 5.0, 0.0, 1.0 );
		float e1 = textureLod( tDetail, p * uTile.y, max( lod + uFiner.x, 0.0 ) ).r;
		float e2 = textureLod( tDetail, p * uTile.z, max( lod + uFiner.y, 0.0 ) ).r;
		// Small and thin ones are torn the most.
		float eat = ( uEat.x * mix( e1, 1.0 - e1, up ) + uEat.y * mix( e2, 1.0 - e2, up ) ) * ( 1.5 - 0.6 * c );
		d = clamp( ( d - eat ) / ( 1.0 - eat ), 0.0, 1.0 );
	}
	return d * uEat.z;
}
float lobe( float mu, float g ) {
	float k = 1.0 + g * g - 2.0 * g * mu;
	return ( 1.0 - g * g ) / ( k * sqrt( k ) );
}
void main() {
	vec3 d = skyDir( vUv );
	float rise = max( d.y, 0.003 );
	float from = uLayer.x / rise;
	float to = min( ( uLayer.x + uLayer.y ) / rise, from + uPixel.y );
	gl_FragColor = vec4( 0.0 );
	if ( from > 60000.0 ) return;
	// Long strides through clear air, a step back and short ones from the first touch of a cloud.
	// Never shorter than a fraction of the free path in the thickest cloud, longer where it is thin.
	float ds = max( ( to - from ) / ( float( STEPS ) * 2.5 ), 0.4 / uEat.z );
	float stride = ds * 4.0;
	// Interleaved gradient noise (Jimenez 2014): neighbours average out, so the map's own filter hides the grain.
	float jitter = fract( 52.9829189 * fract( dot( floor( gl_FragCoord.xy ), vec2( 0.06711056, 0.00583715 ) ) ) );
	float mu = dot( d, uSun );
	vec3 phase = vec3(
		mix( lobe( mu, uPhase.x ), lobe( mu, uPhase.y ), uPhase.z ),
		mix( lobe( mu, uPhase.x * 0.5 ), lobe( mu, uPhase.y * 0.5 ), uPhase.z ),
		mix( lobe( mu, uPhase.x * 0.25 ), lobe( mu, uPhase.y * 0.25 ), uPhase.z )
	);
	float clear = 1.0;
	vec3 sum = vec3( 0.0 );
	float s = from + jitter * ds;
	float near = 0.0; // short steps left before striding out again
	for ( int i = 0; i < STEPS; i ++ ) {
		if ( s > to ) break;
		vec3 p = vec3( uEye.x, 0.0, uEye.y ) + d * s;
		float lod = min( log2( max( s * uPixel.x, ds * 0.5 ) * uTile.x * 64.0 ), 4.0 );
		if ( near < 0.5 ) {
			if ( cloudDensity( p, lod, 0.0 ) > 0.0 ) {
				near = 9.0;
				s = max( s - stride + ds, from + jitter * ds );
			} else {
				s += stride;
			}
			continue;
		}
		float e = cloudDensity( p, lod, 1.0 );
		near -= 1.0;
		float go = ds;
		if ( e > 0.0 ) {
			near = 6.0;
			go = clamp( 0.3 / e, ds, ds * 3.0 );
			float tau = 0.0;
			float walked = 0.0;
			float span = 45.0;
			for ( int j = 0; j < 5; j ++ ) {
				tau += cloudDensity( p + uSun * ( walked + span * 0.5 ), lod, 0.0 ) * span;
				walked += span;
				span *= 1.9;
			}
			float k2 = uLight.y * uLight.y;
			float lit = phase.x * exp( - tau ) + uLight.x * phase.y * exp( - tau * uLight.y ) + uLight.x * uLight.x * phase.z * exp( - tau * k2 );
			float h = ( p.y - uLayer.x ) / uLayer.y;
			// The sky's light: little under a base, less where the cloud is thick.
			float open = mix( uLight.z, 1.0, pow( h, 0.7 ) ) * ( 1.15 - 0.5 * e / uEat.z );
			float hide = clear * ( 1.0 - exp( - e * go ) );
			sum += hide * vec3( lit, open, s * 0.001 );
			clear -= hide;
			if ( clear < 0.01 ) break;
		}
		s += go;
	}
	gl_FragColor = vec4( sum.xy, 1.0 - clear, sum.z );
}
`;

const SKY_VERTEX = /* glsl */ `
uniform mat4 uUnproject;
varying vec3 vRay;
void main() {
	vec4 far = uUnproject * vec4( position.xy, 1.0, 1.0 );
	vRay = far.xyz / far.w;
	// The far plane, a hair before it, as the sun's sprite.
	gl_Position = vec4( position.xy, 1.0 - 1e-6, 1.0 );
}
`;

const SKY_FRAGMENT = /* glsl */ `
varying vec3 vRay;
uniform sampler2D tOld;
uniform sampler2D tNew;
uniform sampler2D tWeather;
uniform vec2 uMoveOld;
uniform vec2 uMoveNew;
uniform vec2 uEye;
uniform vec2 uSize;
uniform vec4 uMix;     // fade between the maps, opacity of the whole, layer middle, haze metres
uniform vec3 uSunLight;
uniform vec3 uSkyLight;
uniform vec3 uZenith;
uniform vec4 uAir;     // rise, clear, glow, disc
uniform vec4 uStreaks; // share, 1/metres, height, turn
uniform vec3 uDeck;    // share, 1/metres, height
uniform float uPale;   // how far the clouds have given way to the air behind them
uniform vec3 uFogHorizon;
uniform vec3 uFogSunDir;
uniform vec3 uFogSunColor;
uniform vec4 uFogParams;
${MAP_GLSL}
// B-spline over 4 x 4 texels in four reads: the map is coarser than the screen, a cloud has no pixels.
vec4 soft( sampler2D map, vec2 uv ) {
	vec2 p = uv * uSize - 0.5;
	vec2 i = floor( p );
	vec2 f = p - i;
	vec2 f2 = f * f;
	vec2 f3 = f2 * f;
	vec2 w0 = ( 1.0 - f ) * ( 1.0 - f ) * ( 1.0 - f ) / 6.0;
	vec2 w1 = ( 4.0 - 6.0 * f2 + 3.0 * f3 ) / 6.0;
	vec2 w3 = f3 / 6.0;
	vec2 g0 = w0 + w1;
	vec2 g1 = 1.0 - g0;
	vec2 a = ( i - 0.5 + w1 / g0 ) / uSize;
	vec2 b = ( i + 1.5 + w3 / g1 ) / uSize;
	return g0.y * ( g0.x * textureLod( map, a, 0.0 ) + g1.x * textureLod( map, vec2( b.x, a.y ), 0.0 ) )
		+ g1.y * ( g0.x * textureLod( map, vec2( a.x, b.y ), 0.0 ) + g1.x * textureLod( map, b, 0.0 ) );
}
// The cloud seen along d now, in a map made uMove metres of travel ago.
vec4 look( sampler2D map, vec3 d, vec2 move ) {
	float s = uMix.z / max( d.y, 0.02 );
	vec3 m = vec3( move.x, 0.0, move.y );
	vec4 c = textureLod( map, skyUv( normalize( d * s + m ) ), 0.0 );
	if ( c.b > 0.04 ) s = clamp( c.a / c.b * 1000.0, uMix.z * 0.5, 60000.0 );
	return soft( map, skyUv( normalize( d * s + m ) ) );
}
void main() {
	vec3 d = normalize( vRay );
	float up = max( d.y, 0.0 );
	float mu = max( dot( d, uFogSunDir ), 0.0 );
	// The horizon as the fog on the land draws it (atmosphere.js FOG_FRAGMENT), so the last hill has no edge.
	float near = mu * mu;
	near *= near;
	near *= near;
	vec3 horizon = mix( uFogHorizon, uFogSunColor, uFogParams.w * ( 0.7 * near + 0.3 * near * near * near * near ) );
	float k = 1.0 - exp( - up * uAir.x );
	float g = 1.5776 - 1.52 * mu;
	float halo = uAir.z * 0.4224 / ( g * sqrt( g ) );
	vec3 air = mix( horizon, uZenith, k ) + uSunLight * halo;
	vec3 bare = air;
	if ( uStreaks.x > 0.0 && d.y > 0.03 ) {
		vec2 q = ( uEye * 0.5 + d.xz / d.y * uStreaks.z ) * uStreaks.y;
		float cs = cos( uStreaks.w );
		float sn = sin( uStreaks.w );
		q = vec2( cs * q.x - sn * q.y, sn * q.x + cs * q.y );
		float wisp = textureLod( tWeather, q, 0.0 ).b * 0.8 + textureLod( tWeather, q * 2.7 + 0.37, 0.0 ).b * 0.2;
		wisp = smoothstep( 0.45, 1.05, wisp ) * uStreaks.x * smoothstep( 0.03, 0.22, d.y );
		air = mix( air, uSkyLight * 0.75 + uSunLight * ( 0.28 + halo * 1.5 ), wisp );
	}
	if ( uDeck.x > 0.0 ) {
		vec2 q = ( uEye * 0.7 + d.xz / max( d.y, 0.03 ) * uDeck.z ) * uDeck.y;
		float grey = textureLod( tWeather, q, 0.0 ).a * 0.6 + textureLod( tWeather, q * 3.1 + 0.19, 0.0 ).a * 0.4;
		air *= 1.0 - uDeck.x * grey * smoothstep( 0.03, 0.2, d.y );
	}
	air = mix( air, bare, uPale );
	// The sun: a disc in the glare a lens makes of it, no hard coin.
	air += uSunLight * uAir.w * ( smoothstep( 0.99988, 0.99999, mu ) + 0.4 * exp( ( mu - 1.0 ) * 1700.0 ) + 0.085 * exp( ( mu - 1.0 ) * 170.0 ) );
	vec4 c = mix( look( tOld, d, uMoveOld ), look( tNew, d, uMoveNew ), uMix.x );
	float far = c.b > 1e-3 ? c.a / c.b * 1000.0 : 0.0;
	float veil = 1.0 - exp( - far / uMix.w );
	vec3 cloud = ( uSunLight * c.r + uSkyLight * c.g ) * ( 1.0 - veil ) + horizon * c.b * veil;
	// As opaque as before: only what one sees on it goes, and no sun shines through.
	cloud = mix( cloud, bare * c.b, uPale );
	float open = 1.0 - c.b;
	float hide = ( 1.0 - open * ( 1.0 - uAir.y ) ) * uMix.y;
	// Scene alpha 1 + hide marks the sky for the chase picture's speed blur (STILL_SKY).
	gl_FragColor = vec4( ( cloud + air * uAir.y * open ) * uMix.y, hide );
}
`;

/**
 * The chase and TV picture's speed blur (postfx.js, stage 2) draws radial
 * streaks over everything, the sky too: a cloud kilometres away would smear
 * with the kerbs. With these clouds the taps of a sky pixel that land on sky
 * read the pixel itself, each of the three colours by its own tap; trees
 * still streak over the sky, and into it.
 */
const SPEED_BLUR = /col = vec3\(0\.0\);\s*(float combed = [^;]*;\s*)?for \(int i = 0; i < (8|16); i\+\+\) \{\s*vec2 o = uv - dir \* \(\(?float\(i\)( \+ combed\))? \/ (?:8|16)\.0\) \* 0\.045 \* mask;\s*col \+= vec3\(\s*texture2D\(tDiffuse, o - ca\)\.r,\s*texture2D\(tDiffuse, o\)\.g,\s*texture2D\(tDiffuse, o \+ ca\)\.b\s*\);\s*\}/;
const STILL_SKY = /* glsl */ `
col = vec3( 0.0 );
vec4 still = texture2D( tDiffuse, uv );
// Whole sky only (alpha 2): a pixel a twig shares keeps the plain streak, or the twig would stand sharp in it.
float isSky = clamp( still.a * 8.0 - 15.0, 0.0, 1.0 );
for ( int i = 0; i < 8; i ++ ) {
	vec2 o = uv - dir * ( float( i ) / 8.0 ) * 0.045 * mask;
	vec4 r = texture2D( tDiffuse, o - ca );
	vec4 g = texture2D( tDiffuse, o );
	vec4 b = texture2D( tDiffuse, o + ca );
	col += mix( vec3( r.r, g.g, b.b ), still.rgb, isSky * clamp( vec3( r.a, g.a, b.a ) * 8.0 - 15.0, 0.0, 1.0 ) );
}
`;

const STILL = 'still.rgb, isSky';
/** Eight even steps, or the real wood's sixteen (postfx.js fineSpeedBlur). */
const stillSky = (blur, combed) => (combed
    ? STILL_SKY.replace('for ( int i = 0; i < 8;', `${combed}\nfor ( int i = 0; i < 16;`).replace('( float( i ) / 8.0 )', '( ( float( i ) + combed ) / 16.0 )')
    : STILL_SKY);
/**
 * The still sky in one grade pass (a rebuilt composer brings a new one).
 *
 * @param {object|null|undefined} gradePass postfx.js createGradePass
 * @returns {boolean} Whether its chase program has it
 */
export function keepSkyStill(gradePass) {
    const material = gradePass?.chaseMaterial;
    if (!material) {
        return false;
    }
    if (SPEED_BLUR.test(material.fragmentShader)) {
        material.fragmentShader = material.fragmentShader.replace(SPEED_BLUR, stillSky);
        material.needsUpdate = true;
    }

    return material.fragmentShader.includes(STILL);
}

/**
 * How far the clouds have paled after `dt` more seconds: at an even pace, the whole way to 1 in twice PALE_SECONDS, so the
 * usual four fifths of it take 0.8 s.
 *
 * @param {number} pale    0..1, now
 * @param {number} target  0..1, the line's `sky.tv` while a television camera is on, else 0
 * @param {number} dt      Game time, s
 * @returns {number}
 */
export function paler(pale, target, dt) {
    const pace = dt / (2 * PALE_SECONDS);

    return target > pale ? Math.min(target, pale + pace) : Math.max(target, pale - pace);
}

/** @returns {THREE.Data3DTexture} */
function volumeTexture({ size, data }, format, name) {
    const texture = new THREE.Data3DTexture(data, size, size, size);
    texture.name = name;
    texture.format = format;
    texture.type = THREE.UnsignedByteType;
    texture.wrapS = texture.wrapT = texture.wrapR = THREE.RepeatWrapping;
    texture.magFilter = THREE.LinearFilter;
    texture.minFilter = THREE.LinearMipmapLinearFilter;
    texture.generateMipmaps = true;
    texture.unpackAlignment = 1;
    texture.needsUpdate = true;

    return texture;
}

/** @returns {THREE.DataTexture} */
function flatTexture({ size, data }, name) {
    const texture = new THREE.DataTexture(data, size, size, THREE.RGBAFormat, THREE.UnsignedByteType);
    texture.name = name;
    texture.wrapS = texture.wrapT = THREE.RepeatWrapping;
    texture.magFilter = THREE.LinearFilter;
    texture.minFilter = THREE.LinearMipmapLinearFilter;
    texture.generateMipmaps = true;
    texture.needsUpdate = true;

    return texture;
}

/**
 * The clouds' shade on the land, one repeat of the weather map: where a cloud
 * stands, blurred over some 300 m, so at racing speed the light takes several
 * seconds from sun to shade. In the alpha channel, rows upside down, as
 * surfaceShader.js reads its cloud map (u = x, v = −z).
 *
 * @param {{size: number, data: Uint8Array}} weather
 * @param {import('./cloudField.js').CloudMood} mood
 * @returns {{size: number, data: Uint8Array}}
 */
export function cloudShadeMap(weather, mood) {
    const n = weather.size;
    let field = new Float32Array(n * n);
    for (let i = 0; i < n * n; i++) {
        field[i] = Math.min(1, Math.max(0, (weather.data[i * 4] / 255 - 1 + mood.cover) / mood.soft));
    }
    const reach = Math.max(1, Math.round((300 / mood.tile[3]) * n / 2));
    for (let pass = 0; pass < 6; pass++) {
        const out = new Float32Array(n * n);
        const across = pass % 2 === 0;
        for (let a = 0; a < n; a++) {
            for (let b = 0; b < n; b++) {
                let sum = 0;
                for (let k = -reach; k <= reach; k++) {
                    const c = (b + k + n) % n;
                    sum += across ? field[a * n + c] : field[c * n + a];
                }
                out[across ? a * n + b : b * n + a] = sum / (2 * reach + 1);
            }
        }
        field = out;
    }
    const data = new Uint8Array(n * n * 4);
    for (let y = 0; y < n; y++) {
        for (let x = 0; x < n; x++) {
            data[((n - 1 - y) * n + x) * 4 + 3] = Math.round((0.35 + 0.4 * field[y * n + x] * mood.shade) * 255);
        }
    }

    return { size: n, data };
}

/**
 * Builds the clouds of one Game: noise, programs, both first maps. Runs in
 * small tasks (`pause` between them) behind the loading screen.
 *
 * @param {object} game  The Game: renderer, scene, camera, atmosphere, sunDir
 * @param {{mood: object, tier: 'H'|'U', pause: () => Promise<void>, alive: () => boolean}} options
 * @returns {Promise<object|null>} The controller, null when the device cannot do it or the Game is gone
 */
export async function createSkyClouds(game, { mood, tier, pause, alive }) {
    const { renderer, scene, atmosphere, sunDir } = game;
    const gl = renderer.getContext();
    if (!renderer.capabilities.isWebGL2 || gl.getExtension('EXT_color_buffer_float') === null) {
        return null;
    }
    const size = CLOUD_TIERS[tier];
    const tasks = cloudNoiseTasks();
    let step = tasks.next();
    while (!step.done) {
        await pause();
        if (!alive()) {
            return null;
        }
        step = tasks.next();
    }
    const noise = step.value;
    const field = createCloudField(noise, mood);
    const shape = volumeTexture(noise.shape, THREE.RGFormat, 'cloud-shape');
    const detail = volumeTexture(noise.detail, THREE.RedFormat, 'cloud-detail');
    const weather = flatTexture(noise.weather, 'cloud-weather');
    const shade = flatTexture(cloudShadeMap(noise.weather, mood), 'cloud-shade');

    const targets = [0, 1, 2].map((i) => {
        const target = new THREE.WebGLRenderTarget(size.width, size.height, {
            type: THREE.HalfFloatType,
            depthBuffer: false,
            minFilter: THREE.LinearFilter,
            magFilter: THREE.LinearFilter,
        });
        target.texture.name = `cloud-map-${i}`;
        target.texture.wrapS = THREE.RepeatWrapping;
        target.scissorTest = true;

        return target;
    });
    // One finished map is enough to begin with: it stands for both until the next is drawn.
    let [older, building, spare] = targets;
    let newer = older;
    const geometry = new THREE.PlaneGeometry(2, 2);
    const eye = new THREE.Vector2();
    const uEye = new THREE.Vector2();
    const marchMaterial = new THREE.ShaderMaterial({
        name: 'cloud-march',
        defines: { STEPS: size.steps },
        uniforms: {
            tShape: { value: shape },
            tDetail: { value: detail },
            tWeather: { value: weather },
            uEye: { value: uEye },
            uSun: { value: sunDir.clone().normalize() },
            uLayer: { value: new THREE.Vector4(mood.base, mood.thick, mood.cover, mood.soft) },
            uShape: { value: new THREE.Vector4(mood.tall[0], mood.tall[1], mood.foot, mood.mid) },
            uTile: { value: new THREE.Vector4(1 / mood.tile[0], 1 / mood.tile[1], 1 / mood.tile[2], 1 / mood.tile[3]) },
            uEat: { value: new THREE.Vector4(mood.erode[0], mood.erode[1], mood.density, mood.fill) },
            uPhase: { value: new THREE.Vector4(mood.phase[0], mood.phase[1], mood.phase[2], mood.seedShift) },
            uLight: { value: new THREE.Vector3(mood.scatter[0], mood.scatter[1], mood.under) },
            uFiner: { value: new THREE.Vector2(Math.log2(mood.tile[0] / mood.tile[1]) - 1, Math.log2(mood.tile[0] / mood.tile[2]) - 1) },
            uPixel: { value: new THREE.Vector3((2 * Math.PI) / size.width, 14000, mood.rim) },
        },
        vertexShader: QUAD_VERTEX,
        fragmentShader: MARCH_FRAGMENT,
        depthTest: false,
        depthWrite: false,
        blending: THREE.NoBlending,
        toneMapped: false,
    });
    const marchMesh = new THREE.Mesh(geometry, marchMaterial);
    marchMesh.frustumCulled = false;
    const marchCamera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);

    const mix = new THREE.Vector4(1, 0, mood.base + mood.thick * 0.3, mood.haze);
    const moveOld = new THREE.Vector2();
    const moveNew = new THREE.Vector2();
    const unproject = new THREE.Matrix4();
    const uniforms = {
        tOld: { value: older.texture },
        tNew: { value: newer.texture },
        tWeather: { value: weather },
        uMoveOld: { value: moveOld },
        uMoveNew: { value: moveNew },
        uEye: { value: eye },
        uSize: { value: new THREE.Vector2(size.width, size.height) },
        uMix: { value: mix },
        uSunLight: { value: new THREE.Vector3(...mood.sun) },
        uSkyLight: { value: new THREE.Vector3(...mood.ambient) },
        uZenith: { value: new THREE.Vector3(...mood.zenith) },
        uAir: { value: new THREE.Vector4(mood.rise, mood.clear, mood.glow, mood.disc) },
        uStreaks: { value: new THREE.Vector4(mood.streaks[0], 1 / mood.streaks[1], mood.streaks[2], mood.streaks[3]) },
        uDeck: { value: new THREE.Vector3(mood.deck[0], 1 / mood.deck[1], mood.deck[2]) },
        uPale: { value: 0 },
        uUnproject: { value: unproject },
        uFogHorizon: FOG_UNIFORMS.uFogHorizon,
        uFogSunDir: FOG_UNIFORMS.uFogSunDir,
        uFogSunColor: FOG_UNIFORMS.uFogSunColor,
        uFogParams: FOG_UNIFORMS.uFogParams,
    };
    const skyMaterial = new THREE.ShaderMaterial({
        name: 'cloud-sky',
        uniforms,
        vertexShader: SKY_VERTEX,
        fragmentShader: SKY_FRAGMENT,
        transparent: true,
        depthTest: true,
        depthWrite: false,
        fog: false,
        toneMapped: false,
        // Premultiplied over the photographed sky. The scene's alpha is the
        // cockpit's coverage mask (postfx.js: 1 = world); sky adds up to 1 to
        // it, which every reader takes as world and STILL_SKY as sky.
        blending: THREE.CustomBlending,
        blendSrc: THREE.OneFactor,
        blendDst: THREE.OneMinusSrcAlphaFactor,
        blendSrcAlpha: THREE.OneFactor,
        blendDstAlpha: THREE.OneFactor,
    });
    const sky = new THREE.Mesh(geometry, skyMaterial);
    sky.name = 'cloud-sky';
    sky.frustumCulled = false;
    sky.castShadow = false;
    sky.receiveShadow = false;
    // First of the transparent things: right over the sky, under smoke, glass and the sun's sprite.
    sky.renderOrder = -10;
    sky.onBeforeRender = (_renderer, _scene, camera) => {
        // The view without its place: a ray per corner, whatever camera draws (the screen, a mirror).
        unproject.copy(camera.matrixWorld).setPosition(0, 0, 0).multiply(camera.projectionMatrixInverse);
        skyMaterial.uniformsNeedUpdate = true;
    };

    const eyeOf = new Map(targets.map((target) => [target, new THREE.Vector2()]));
    const wind = atmosphere.wind;
    let slice = 0;
    let disposed = false;

    /** Draws strips [from, to) of `target`, seen from its own eye. */
    function march(target, from, to) {
        const x0 = Math.round((size.width * from) / size.slices);
        const x1 = Math.round((size.width * to) / size.slices);
        target.scissor.set(x0, 0, x1 - x0, size.height);
        uEye.copy(eyeOf.get(target));
        const before = renderer.getRenderTarget();
        const autoClear = renderer.autoClear;
        renderer.autoClear = false;
        renderer.setRenderTarget(target);
        renderer.render(marchMesh, marchCamera);
        renderer.setRenderTarget(before);
        renderer.autoClear = autoClear;
    }

    function dispose() {
        if (disposed) {
            return;
        }
        disposed = true;
        scene.remove(sky);
        for (const thing of [shape, detail, weather, shade, geometry, marchMaterial, skyMaterial, ...targets]) {
            thing.dispose();
        }
    }

    try {
        // Linked here, in parallel where the driver can, for the target it draws into. The sky's
        // own program links with the scene's (Game's warm-up), but for a session that already runs.
        const before = renderer.getRenderTarget();
        renderer.setRenderTarget(older);
        const marching = renderer.compileAsync(marchMesh, marchCamera);
        renderer.setRenderTarget(game.composerTarget ?? null);
        const composing = game.started ? renderer.compileAsync(sky, game.camera, scene) : null;
        renderer.setRenderTarget(before);
        await Promise.all([marching, composing]);
        for (let from = 0; from < size.slices; from += 4) {
            if (!alive()) {
                dispose();
                return null;
            }
            march(older, from, from + 4);
            await pause();
        }
    } catch (error) {
        dispose();
        throw error;
    }
    if (!alive()) {
        dispose();
        return null;
    }
    scene.add(sky);
    keepSkyStill(game.gradePass);

    const bands = { horizon: new THREE.Color(...mood.horizon), zenith: new THREE.Color(...mood.zenith) };
    const last = game.camera.position.clone();
    const shadeSource = {
        offset: new THREE.Vector2(),
        tileMetres: mood.tile[3],
        get strength() {
            return atmosphere.cloudShadow.strength;
        },
    };
    let controller = null; // the road's, while it has this shade
    let ownCloud = null;
    let sunClock = SUN_EVERY;
    let sunSeen = field.throughLayer(0, 0, sunDir);
    let sunEased = sunSeen;
    let wanted = 1;
    // Clock-free start: whole at once behind the loading screen, faded in mid-session.
    let shown = game.started ? 0 : 1 - atmosphere.weather();
    /** The horizon as this module left it: another sky sampled since (the photograph, the weather's) takes it away. */
    const ownHorizon = new THREE.Color(-1, -1, -1);

    function bindShade() {
        const road = game.surfaceController;
        if (controller !== null || !road?.setCloudSource || !road.uniforms?.tCloud) {
            return;
        }
        controller = road;
        ownCloud = road.uniforms.tCloud.value;
        road.uniforms.tCloud.value = shade;
        road.setCloudSource(shadeSource);
    }

    function releaseShade() {
        if (controller !== null) {
            controller.uniforms.tCloud.value = ownCloud;
            controller.setCloudSource(atmosphere.cloudShadow);
            controller = null;
        }
    }

    /**
     * One frame: the eye follows the camera and the drift, one strip is drawn.
     *
     * @param {number} dt Game time, s
     * @param {boolean} [tv] Whether a television camera draws it (a replay, the demo behind the menu)
     */
    function update(dt, tv = false) {
        if (disposed) {
            return;
        }
        const t = dt > 0 ? dt : 0;
        uniforms.uPale.value = paler(uniforms.uPale.value, tv ? mood.tv ?? 0.8 : 0, t);
        const camera = game.camera.position;
        const dx = camera.x - last.x;
        const dz = camera.z - last.z;
        last.copy(camera);
        // Hidden clouds wait where they were: the maps of then are still theirs when they come back.
        if (shown > 0) {
            if (dx * dx + dz * dz < CUT_METRES * CUT_METRES) {
                eye.x += dx;
                eye.y += dz;
            }
            eye.x -= wind.x * mood.drift * t;
            eye.y -= wind.z * mood.drift * t;
        }

        const target = wanted * (1 - atmosphere.weather());
        const pace = t / FADE_SECONDS;
        shown = target > shown ? Math.min(target, shown + pace) : Math.max(target, shown - pace);
        mix.y = shown;
        sky.visible = shown > 0;
        if (atmosphere.sunSprite) {
            // The sun is drawn with the air it stands in, behind the clouds.
            atmosphere.sunSprite.visible = shown < 0.5;
        }
        if (shown <= 0) {
            giveBack();
            return;
        }
        bindShade();
        if (atmosphere.weather() === 0 && !atmosphere.horizon.equals(ownHorizon)) {
            atmosphere.sampleSky({ bands, photographed: true });
            ownHorizon.copy(atmosphere.horizon);
        }
        // Shade falls where the sun's ray through the layer meets the land (v runs against z).
        const throwBy = (mood.base + mood.thick * 0.3) / Math.max(sunDir.y, 0.15);
        shadeSource.offset.set(
            (eye.x - camera.x + sunDir.x * throwBy) / mood.tile[3] + mood.seedShift,
            -(eye.y - camera.z + sunDir.z * throwBy) / mood.tile[3]
        );

        march(building, slice, slice + 1);
        slice += 1;
        if (slice >= size.slices) {
            slice = 0;
            const free = spare ?? older;
            spare = null;
            older = newer;
            newer = building;
            building = free;
            uniforms.tOld.value = older.texture;
            uniforms.tNew.value = newer.texture;
            eyeOf.get(building).copy(eye);
        }
        mix.x = slice / size.slices;
        moveOld.copy(eye).sub(eyeOf.get(older));
        moveNew.copy(eye).sub(eyeOf.get(newer));

        sunClock += t;
        if (sunClock >= SUN_EVERY) {
            sunClock = 0;
            sunSeen = field.throughLayer(eye.x, eye.y, sunDir);
        }
        sunEased += (sunSeen - sunEased) * (1 - Math.exp(-t / SUN_EASE));
    }

    /** The land's haze and shade as they are without these clouds. */
    function giveBack() {
        releaseShade();
        if (ownHorizon.r >= 0) {
            ownHorizon.setRGB(-1, -1, -1);
            if (game.hdrBackground && atmosphere.weather() === 0) {
                atmosphere.sampleSky({ hdr: game.hdrBackground });
            }
        }
    }

    return {
        tier,
        update,
        /** A new composer's grade pass (roomDesktop.js createDesktopComposer). */
        graded: keepSkyStill,
        /** The clouds come (true) or go (false), over FADE_SECONDS; `now` for a tier without the composer. */
        show(on, now = false) {
            wanted = on ? 1 : 0;
            if (now) {
                shown = wanted;
                sky.visible = on;
                mix.y = shown;
                if (atmosphere.sunSprite) {
                    atmosphere.sunSprite.visible = !on;
                }
                if (!on) {
                    giveBack();
                }
            }
        },
        gone: () => shown <= 0 && wanted === 0,
        /** Share of the sun's light the clouds let through to the lens, eased, 0..1. */
        sunThrough: () => 1 + (sunEased - 1) * shown,
        dispose() {
            releaseShade();
            if (atmosphere.sunSprite) {
                atmosphere.sunSprite.visible = true;
            }
            dispose();
        },
    };
}
