import { applyPatch, hasPatch } from './materialPatch.js';

/**
 * The desktop tyres' tread, side wall and shade (step 7 W7 item 1): one
 * material patch on every car's tyres, player and rivals, put on by
 * carFinish.js with the tyre colours (visualsV2, never on R; a phone keeps its
 * values only). The contract paints tread and side wall as one zone, `rubber`.
 *
 * Colour, before car wear's dirt and pickup, which lie on it: the side wall
 * takes half of the rubber's colour, and the tread gets lines that run round
 * the wheel, three soft ones from the scrubbing and, in the wet, three grooves
 * on top. They cannot flicker, for two reasons the selftest holds:
 *   - The pattern reads the rest pose's x (across the tyre) and normal.x (0 on
 *     the tread, 1 on the side wall) and nothing that changes round the wheel,
 *     so a turning wheel draws the same picture in every frame.
 *   - It is a sum of cosines, and each is gone before its period gets as short
 *     as two and a half pixels, so none can alias, however small the tyre.
 * Every cosine's mean is 0: a far tyre fades to the plain rubber, dry or wet,
 * and the LOD2 body's one wheel colour takes over from it without a step.
 *
 * Light: the desktop's sky gives a surface that the sun does not reach next to
 * nothing, and the tone curve and the grade turn what is left of dark rubber
 * into a navy-black hole. So the diffuse light on a wheel never falls under
 * uTyreShade (carFinish.js), on a colour of 4 % at most: the rubber (3.4 %) as
 * it is, the cover and the rings no more than a little lighter than the rubber
 * round them, the hole and the inner face dark. What faces the side gets half as
 * much again, because the side wall's colour is half as bright. Green stands for
 * the light, and what is missing is added grey. The two meet as the fourth root
 * of a sum of fourth powers: no seam where the sun begins, and nothing added
 * where it shines.
 *
 * In a tunnel the road loses the sun and the tyre would keep the whole open sky:
 * lighter than the road. Everything it sends out goes down with the paint's sky
 * (uEnvScale), its light in the shade with it.
 *
 * Both are gone before a car wears its LOD2 body (carLod.js: 80 m at the
 * reference view, 43 m of half the view's height), whose wheels are paint and
 * cannot follow.
 *
 * All cars share the finish's uniforms, so front, rear and rival tyres go on
 * sharing their programs: three keys change, none is added. x is taken from 1 m aside:
 * that gives every line a phase of its own, and the grooves (k = 24 pi and its
 * double and triple) one in the middle of the tyre and one 83 mm to each side.
 */
export const TREAD_PATCH = 'padok-tread';

/**
 * @param {import('three').Material} material  A createTyreMaterial result
 * @param {import('./carFinish.js').FinishUniforms} uniforms  Read here: uTyreShade (the least diffuse light on the
 *   rubber, radiance per unit of its colour) and uEnvScale (what a tunnel leaves of the sky)
 * @returns {boolean} Whether the program changed
 */
export function applyTread(material, uniforms) {
    if (hasPatch(material, TREAD_PATCH)) {
        return false;
    }
    applyPatch(material, {
        name: TREAD_PATCH,
        uniforms,
        vertexHead: 'varying vec3 vTread;',
        vertexMain: 'vTread = vec3( position.x + 1.0, normal.x, - mvPosition.z / projectionMatrix[ 1 ].y );',
        fragmentHead: /* glsl */ `varying vec3 vTread;
uniform float uTyreShade;
uniform float uEnvScale;
float treadLine( const in float k ) {
	return cos( vTread.x * k ) * ( 1.0 - smoothstep( 1.0, 2.5, fwidth( vTread.x ) * k ) );
}`,
        replace: [
            [
                'color_fragment',
                /* glsl */ `#include <color_fragment>
{
	float tread = 1.0 + 0.12 * treadLine( 71.0 ) + 0.06 * treadLine( 193.0 ) + 0.04 * treadLine( 547.0 )
		- uWet * ( 0.33 * treadLine( 75.4 ) + 0.24 * treadLine( 150.8 ) + 0.14 * treadLine( 226.2 ) );
	if ( vPadokZone < 0.06 ) {
		diffuseColor.rgb *= mix( tread, 0.5, smoothstep( 0.3, 0.9, abs( vTread.y ) ) );
	}
}`,
            ],
            [
                'lights_fragment_end',
                /* glsl */ `#include <lights_fragment_end>
{
	float lit = reflectedLight.directDiffuse.g + reflectedLight.indirectDiffuse.g;
	float own = min( diffuseColor.g * ( 1.0 + 0.5 * smoothstep( 0.3, 0.9, abs( vTread.y ) ) ), 0.04 );
	float shade = uTyreShade * own * ( 1.0 - smoothstep( 15.0, 40.0, vTread.z ) );
	reflectedLight.indirectDiffuse += sqrt( length( vec2( lit * lit, shade * shade ) ) ) - lit;
}`,
            ],
            ['opaque_fragment', 'outgoingLight *= mix( uEnvScale, 1.0, smoothstep( 15.0, 40.0, vTread.z ) );\n#include <opaque_fragment>'],
        ],
    });
    return true;
}
