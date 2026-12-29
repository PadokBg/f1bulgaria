/**
 * The one material of the real city (realCity.js): fronts of houses put
 * together in the shader from one bay of one floor at a time (a texture array,
 * a layer a bay), roofs, stone, metal and paint from the same array, glass
 * with the sky's colours, balconies that shade the wall below them, and lit
 * rooms by night.
 *
 * Flashing. A window every 3 to 4 m passes 15 to 25 times a second beside the
 * car. So a fragment asks two things about the front it lies on: how many of
 * its periods pass this place of the picture in a second, and how many degrees
 * one of them fills. Where both are high the front's light and dark along the
 * wall give way to their own mean along the wall (`tStrip`): floors, sills and
 * balcony lines stay, and so do the hues of windows, shutters and plaster at
 * one brightness; nothing beats. The same rule, with the width of a house
 * as the period, takes the difference in brightness out of neighbours.
 *
 * The first measure is the picture's speed, not the car's: the camera's move
 * and turn give the point of the wall that this pixel's ray will meet next. A
 * post that stands and pans slowly sees every window; the same post whipping
 * after a car does not, and neither would an eye.
 */

import * as THREE from 'three';
import { SHADE_HEAD } from './cityShade.js';
import { applyPatch } from './materialPatch.js';

/**
 * Layers of a kit: eight fronts of sixteen, then the surfaces. A front: +0..3
 * and +4..7 its typical floors for the left and the right bay of a pair, +8 +9
 * the top floor, +10..13 the ground floor (two of each bay), +14 the blank
 * wall, +15 the cornice.
 */
export const FAMILIES = 8;
export const PER_FAMILY = 16;
export const LAYERS = FAMILIES * PER_FAMILY + 8;
export const LAYER_SIZE = 256;

/** Rows of the mean strip, and the kinds of floor that have one: typical, top, ground, blank, cornice. */
const STRIP_ROWS = 64;
const STRIP_KINDS = 5;
/** The first column of the street's own strips, one a kind of floor. */
const STREET = FAMILIES * STRIP_KINDS * 2;
/** The lines of a shop's floor (sign 0.9, glass 0.6, the rest 0.12) keep the light that the plain floor had. */
const SHOP_MEAN = (1 / (0.18 * 0.9 + 0.62 * 0.6 + 0.2 * 0.12)).toFixed(2);
const KIND_OF = [0, 0, 0, 0, 0, 0, 0, 0, 1, 1, 2, 2, 2, 2, 3, 4];
const SHARE_OF = [0.125, 0.125, 0.125, 0.125, 0.125, 0.125, 0.125, 0.125, 0.5, 0.5, 0.25, 0.25, 0.25, 0.25, 1, 1];

/** Beats a second and degrees of a period between which a front goes from the photograph to its strip. */
export const CALM = Object.freeze({
    beats: [1, 2],
    degrees: { day: [0.7, 1.5], night: [0.8, 1.7] },
    /** Beside a slow corner a bay fills ten degrees and more: its parts pass that many times oftener. */
    parts: 4,
    /** „Без мигащи ефекти“: earlier, and for smaller things. */
    safe: { beats: [0.5, 1.3], degrees: { day: [0.2, 0.6], night: [0.2, 0.6] } },
    /** Whole houses that pass several times a second: how far their floors go over to the street's own, the same for every house. */
    quiet: 0.85,
    /**
     * What stays of the photograph's light and dark in the sun, in the shade and by night; its hues stay, for light alone beats.
     * A front in the shade opposite a sunny street is still a quarter of white, its panes nearly black.
     */
    keep: { day: 0.15, shade: 0.25, night: 0.08 },
    /** Where lit windows have given way to one light, how much of theirs it has: between two houses the street is black. */
    even: { shops: 0.45, rooms: 0.75 },
});

/** Heights in the mask: metres = value * span + from. */
const RELIEF = Object.freeze({ from: -0.3, span: 1.3 });

const linearOf = new Float32Array(256).map((_, i) => {
    const c = i / 255;

    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
});

/**
 * The kit's pictures as texture arrays, and the mean along the wall of every
 * kind of floor.
 *
 * @param {(name: 'c'|'m'|'l', row: number) => Uint8ClampedArray|null} read  RGBA of one row of layers, 4096 x 256 (`l`: 2048 x 128)
 * @param {number} aniso
 * @param {object} kit  cityKits.js: what the street has on the whole follows from the shares and the plasters of its families
 * @returns {Generator<void, {colour: THREE.DataArrayTexture, mask: THREE.DataArrayTexture, strip: THREE.DataTexture}>}
 */
export function* kitTextures(read, aniso, kit) {
    const size = LAYER_SIZE;
    const across = PER_FAMILY * size;
    const colours = new Uint8Array(LAYERS * size * size * 4);
    const masks = new Uint8Array(LAYERS * size * size * 4);
    const width = STREET + STRIP_KINDS;
    const strips = new Float32Array(width * STRIP_ROWS * 4);
    const rowsEach = size / STRIP_ROWS;
    for (let family = 0; family <= FAMILIES; family++) {
        const colour = read('c', family);
        yield;
        const mask = read('m', family);
        const light = family < FAMILIES ? read('l', family) : null;
        yield;
        for (let place = 0; place < (family < FAMILIES ? PER_FAMILY : 8); place++) {
            const layer = family * PER_FAMILY + place;
            const share = SHARE_OF[place] / (size * rowsEach);
            const own = family < FAMILIES ? (family * STRIP_KINDS + KIND_OF[place]) * 2 : -1;
            for (let y = 0; y < size; y++) {
                let from = (y * across + place * size) * 4;
                let to = (layer * size + y) * size * 4;
                const plain = (((y / rowsEach) | 0) * width + own) * 4;
                for (let x = 0; x < size; x++, from += 4, to += 4) {
                    const tint = mask[from + 2];
                    const lamp = light === null ? 0 : light[((y >> 1) * (across >> 1) + ((place * size + x) >> 1)) * 4];
                    colours[to] = colour[from];
                    colours[to + 1] = colour[from + 1];
                    colours[to + 2] = colour[from + 2];
                    colours[to + 3] = tint;
                    masks[to] = mask[from];
                    masks[to + 1] = mask[from + 1];
                    masks[to + 2] = lamp;
                    masks[to + 3] = 255;
                    if (own >= 0) {
                        const t = (tint / 255) * share;
                        const rest = share - t;
                        const r = linearOf[colour[from]];
                        const g = linearOf[colour[from + 1]];
                        const b = linearOf[colour[from + 2]];
                        strips[plain] += r * rest;
                        strips[plain + 1] += g * rest;
                        strips[plain + 2] += b * rest;
                        strips[plain + 3] += (mask[from + 1] / 255) * share;
                        strips[plain + 4] += r * t;
                        strips[plain + 5] += g * t;
                        strips[plain + 6] += b * t;
                        strips[plain + 7] += (lamp / 255) ** 2 * share;
                    }
                }
            }
            if (place % 4 === 3) {
                yield;
            }
        }
    }
    // The street's own floors: every family by its share, at one plaster. Light, glass, lamps.
    const all = kit.families.reduce((sum, { share }) => sum + share, 0);
    kit.families.forEach(({ share }, family) => {
        for (let kind = 0; kind < STRIP_KINDS; kind++) {
            for (let row = 0; row < STRIP_ROWS; row++) {
                const from = (row * width + (family * STRIP_KINDS + kind) * 2) * 4;
                const to = (row * width + STREET + kind) * 4;
                const light = (at) => strips[at] * 0.2126 + strips[at + 1] * 0.7152 + strips[at + 2] * 0.0722;
                strips[to] += ((light(from) + light(from + 4) * kit.light.mean) * share) / all;
                strips[to + 1] += (strips[from + 3] * share) / all;
                strips[to + 2] += (strips[from + 7] * share) / all;
            }
        }
    });
    const array = (data, colorSpace) => {
        const texture = new THREE.DataArrayTexture(data, size, size, LAYERS);
        texture.colorSpace = colorSpace;
        texture.wrapS = texture.wrapT = THREE.RepeatWrapping;
        texture.magFilter = THREE.LinearFilter;
        texture.minFilter = THREE.LinearMipmapLinearFilter;
        texture.generateMipmaps = true;
        texture.anisotropy = aniso;
        texture.needsUpdate = true;

        return texture;
    };
    const strip = new THREE.DataTexture(strips, width, STRIP_ROWS, THREE.RGBAFormat, THREE.FloatType);
    strip.needsUpdate = true;

    return { colour: array(colours, THREE.SRGBColorSpace), mask: array(masks, THREE.NoColorSpace), strip };
}

export { pictureMotion } from './pictureMotion.js';

/**
 * @param {{colour: THREE.DataArrayTexture, mask: THREE.DataArrayTexture, strip: THREE.DataTexture}} textures
 * @param {object} kit  realCity.js KITS
 * @param {{move: THREE.Vector3, turn: THREE.Vector3}} motion
 * @param {boolean} night
 * @param {object|null} shade  cityShade.js, or null: no house throws any
 * @returns {THREE.MeshStandardMaterial}
 */
export function cityMaterial(textures, kit, motion, night, shade = null) {
    const material = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.9, metalness: 0 });
    material.name = 'real-city';
    const light = kit.light;
    const uniforms = {
        tCity: { value: textures.colour },
        tCityMask: { value: textures.mask },
        tStrip: { value: textures.strip },
        /** Metres of a bay, least height of a ground floor, share of its windows that are lit, how far floors light up as one */
        uFamily: { value: kit.families.map((f) => new THREE.Vector4(f.bay, f.ground, f.lit, f.office ? 1 : 0)) },
        /** Where the cornice's picture begins: what it shows over that is the roof behind it */
        uCornice: { value: kit.families.map((f) => f.cornice[0]) },
        uCityMove: { value: motion.move },
        uCityTurn: { value: motion.turn },
        /** Shade at the foot of a wall, strength of the rooms' light, the street's light on the walls */
        uCityLight: { value: new THREE.Vector4(light.foot, night ? light.rooms : 0, night ? light.shops : 0, light.mean) },
        uCityGlow: { value: new THREE.Vector3(...(night ? light.glow : [0, 0, 0])) },
        uCityMirror: { value: light.mirror },
        uCityBounce: { value: light.bounce },
        /** How much larger than the chase camera's lens shows a thing: the television's long lenses */
        uCityLens: { value: motion.lens },
        /** The air over a town: its greatest share, where it begins, how fast it grows (metres) */
        uCityAir: { value: new THREE.Vector3(...light.air) },
        uCityCalm: { value: new THREE.Vector4() },
        ...shade?.uniforms,
    };

    /** The player's setting: uniforms only, nothing recompiles. */
    material.userData.setFlickerSafe = (safe) => {
        const { beats, degrees } = safe ? CALM.safe : CALM;
        uniforms.uCityCalm.value.set(...beats, ...degrees[night ? 'night' : 'day']);
    };
    material.userData.setFlickerSafe(false);

    return applyPatch(material, {
        name: 'real-city',
        uniforms,
        defines: { CITY_KEEP: CALM.keep[night ? 'night' : 'day'].toFixed(2), ...(night && { CITY_NIGHT: '' }), ...(shade && { CITY_SHADE: '' }) },
        vertexHead: VERTEX_HEAD,
        vertexMain: VERTEX_MAIN,
        fragmentHead: shade ? FRAGMENT_HEAD + SHADE_HEAD : FRAGMENT_HEAD,
        fragmentMain: AIR,
        replace: [
            ['map_fragment', MAP_FRAGMENT],
            ['roughnessmap_fragment', '#include <roughnessmap_fragment>\n\troughnessFactor = cityRough;'],
            ['normal_fragment_maps', NORMAL_FRAGMENT],
            ['emissivemap_fragment', '#include <emissivemap_fragment>\n\ttotalEmissiveRadiance += cityGlow;'],
            ['lights_fragment_end', LIGHTS_FRAGMENT],
        ],
    });
}

// ── GLSL ─────────────────────────────────────────────────────────────────

/**
 * aWall   a front: metres from its left edge, metres below its eaves; a surface: its place in the picture
 * aHouse  a front: width, eaves over the street, height of a floor, seed; a surface: shade, roughness, light of its own, seed
 * aPaint  the plaster's colour; the family (0-7), a blind wall of it (8-15) or a surface (32-39)
 * aTrim   free; metres from the eaves to the first floor, over 2.55
 */
const VERTEX_HEAD = `
attribute vec2 aWall;
attribute vec4 aHouse;
attribute vec4 aPaint;
attribute vec4 aTrim;
varying vec2 vWall;
varying vec3 vCity;
flat varying vec3 vCityNormal;
flat varying vec4 vHouse;
flat varying vec4 vPaint;
flat varying vec4 vTrim;`;

const VERTEX_MAIN = `
	vWall = aWall;
	vCity = ( modelMatrix * vec4( transformed, 1.0 ) ).xyz;
	vCityNormal = normalize( mat3( modelMatrix ) * normal );
	vHouse = aHouse;
	vPaint = vec4( pow( aPaint.rgb, vec3( 2.2 ) ), floor( aPaint.a * 255.0 + 0.5 ) );
	vPaint.rgb = mix( vec3( dot( vPaint.rgb, vec3( 0.2126, 0.7152, 0.0722 ) ) ), vPaint.rgb, 0.8 );
	vTrim = vec4( aTrim.rgb, aTrim.a * 2.55 );`;

const FRAGMENT_HEAD = `
uniform highp sampler2DArray tCity;
uniform highp sampler2DArray tCityMask;
uniform highp sampler2D tStrip;
uniform vec4 uFamily[ ${FAMILIES} ];
uniform float uCornice[ ${FAMILIES} ];
uniform vec3 uCityMove;
uniform vec3 uCityTurn;
uniform vec4 uCityLight;
uniform vec3 uCityGlow;
uniform float uCityMirror;
uniform vec4 uCityCalm;
uniform float uCityBounce;
uniform vec2 uCityLens;
uniform vec3 uCityAir;
varying vec2 vWall;
varying vec3 vCity;
flat varying vec3 vCityNormal;
flat varying vec4 vHouse;
flat varying vec4 vPaint;
flat varying vec4 vTrim;
float cityRough;
float citySun;
float cityShade;
float cityCalmLit;
float cityLit;
vec3 cityGlow;
vec3 cityBump;
vec3 citySide;
float cityHash( vec3 p ) {
	p = fract( p * 0.1031 );
	p += dot( p, p.zyx + 31.32 );
	return fract( ( p.x + p.y ) * p.z );
}
vec4 cityStrip( int column, float down ) {
	float row = clamp( down * ${STRIP_ROWS}.0 - 0.5, 0.0, ${STRIP_ROWS - 1}.0 );
	int first = int( row );
	return mix( texelFetch( tStrip, ivec2( column, first ), 0 ), texelFetch( tStrip, ivec2( column, min( first + 1, ${STRIP_ROWS - 1} ) ), 0 ), fract( row ) );
}
/** How far a thing that comes back every 'period' metres along the wall has to give way: 0 not at all, 1 to its mean. */
float cityCalm( float period, float speed, float degrees ) {
	// A bay that fills this much of the view beats with its parts: pane, reveal, pilaster, balcony.
	float parts = 1.0 + ${CALM.parts.toFixed(1)} * smoothstep( 4.0, 10.0, period * degrees );
	return smoothstep( uCityCalm.x, uCityCalm.y, parts * speed / period ) * smoothstep( uCityCalm.z, uCityCalm.w, period * degrees );
}`;

const MAP_FRAGMENT = `
	cityRough = 0.92;
	citySun = 1.0;
	cityShade = 1.0;
	cityCalmLit = 0.0;
	#ifdef CITY_SHADE
		cityLit = cityLitAt( vCity + vCityNormal * 2.2 );
	#else
		cityLit = 1.0;
	#endif
	cityGlow = vec3( 0.0 );
	cityBump = vec3( 0.0 );
	citySide = normalize( cross( vec3( 0.0, 1.0, 0.0 ), abs( vCityNormal.y ) > 0.9 ? vec3( 0.0, 0.0, 1.0 ) : vCityNormal ) );
	{
	vec2 wallDx = dFdx( vWall );
	vec2 wallDy = dFdy( vWall );
	vec3 cityRay = vCity - cameraPosition;
	float cityFar = length( cityRay );
	if ( vPaint.a > 31.5 ) {
		vec4 cPhoto = textureGrad( tCity, vec3( vWall, vPaint.a + ${FAMILIES * PER_FAMILY - 32}.0 ), wallDx, wallDy );
		diffuseColor.rgb = cPhoto.rgb * mix( vec3( 1.0 ), vPaint.rgb, cPhoto.a );
		cityShade = vHouse.x;
		cityRough = vHouse.y;
		cityGlow = vPaint.rgb * vHouse.z;
	} else {
		bool cBlind = vPaint.a > 7.5;
		int cFamily = int( vPaint.a ) - ( cBlind ? 8 : 0 );
		vec4 cKind = uFamily[ cFamily ];
		float cWidth = vHouse.x;
		float cFloor = vHouse.z;
		float cSeed = vHouse.w;
		float cCrown = vTrim.a;
		float cBay = cWidth / max( 1.0, floor( cWidth / cKind.x + 0.5 ) );
		float cFloors = max( 0.0, floor( ( vHouse.y - cCrown - cKind.y ) / cFloor + 0.001 ) );
		float cGround = vHouse.y - cCrown - cFloors * cFloor;
		float cDown = vWall.y - cCrown;
		float cRow = floor( cDown / cFloor );
		float cUp = vHouse.y - vWall.y;
		float cHigh = cFloor;
		float cIn = fract( cDown / cFloor );
		int cType = cRow < 0.5 && cFloors > 1.5 ? 1 : 0;
		if ( cRow >= cFloors ) {
			cType = 2;
			cRow = cFloors;
			cHigh = cGround;
			cIn = ( cDown - cFloors * cFloor ) / cGround;
		}
		if ( cDown < 0.0 ) {
			cType = 4;
			cRow = - 1.0;
			cHigh = cCrown / ( 1.0 - uCornice[ cFamily ] );
			cIn = uCornice[ cFamily ] + ( 1.0 - uCornice[ cFamily ] ) * vWall.y / cCrown;
		} else if ( cIn > 1.0 || cBlind ) {
			cType = 3;
			cIn = min( cIn, 0.98 );
		}
		float cColumn = floor( vWall.x / cBay );
		vec2 cAt = vec2( fract( vWall.x / cBay ), cIn );

		// How the wall runs through this pixel (metres a second along it), and the degrees one metre of it fills.
		vec3 cMove = uCityMove + cross( uCityTurn, cityRay );
		float cFacing = min( dot( vCityNormal, cityRay ), - 0.04 * cityFar );
		float cSpeed = abs( dot( citySide, cMove - cityRay * ( dot( vCityNormal, cMove ) / cFacing ) ) );
		float cDegrees = 57.3 * uCityLens.x * length( cross( citySide, cityRay ) ) / ( cityFar * cityFar );
		float cCalm = cIn > 0.979 && cType == 3 ? 1.0 : cityCalm( cType == 4 ? cBay * 0.25 : cBay, cSpeed, cDegrees );
		// The step from one house to the next has overtones: it gives way sooner.
		float cCalmHouse = cityCalm( max( cWidth, 9.0 ), cSpeed * 1.5, cDegrees );

		// Neighbours differ in hue, not in brightness, where they pass one after the other.
		vec3 cWall = vPaint.rgb * mix( 1.0, uCityLight.w / max( 0.05, dot( vPaint.rgb, vec3( 0.2126, 0.7152, 0.0722 ) ) ), cCalmHouse );
		int cStrip = ( cFamily * ${STRIP_KINDS} + cType ) * 2;
		vec4 cPlain = cityStrip( cStrip, cIn );
		vec4 cTinted = cityStrip( cStrip + 1, cIn );
		vec3 cColour = cPlain.rgb + cTinted.rgb * cWall;
		cityCalmLit = cCalmHouse;
		// Whole houses that pass several times a second: the floors that the street has on the whole, one line from house to house.
		vec4 cStreet = cityStrip( ${STREET} + cType, cIn );
		float cQuiet = cCalmHouse * ${CALM.quiet.toFixed(2)};
		float cEvenLight = mix( dot( cColour, vec3( 0.2126, 0.7152, 0.0722 ) ), cStreet.r, cQuiet );
		float cGlass = mix( cPlain.a, cStreet.g, cQuiet );
		citySun = 1.0 - 0.2 * min( 1.0, cGlass * 5.0 );
		float cPick = cityHash( vec3( cColumn, cRow, cSeed ) );
		vec3 cSunAt = vec3( 0.0 );
		#if NUM_DIR_LIGHTS > 0
			cSunAt = ( vec4( directionalLights[ 0 ].direction, 0.0 ) * viewMatrix ).xyz;
			cSunAt = vec3( dot( cSunAt, citySide ), cSunAt.y, dot( cSunAt, vCityNormal ) );
		#endif
		#ifdef CITY_NIGHT
			float cKeep = CITY_KEEP;
		#else
			float cKeep = mix( ${CALM.keep.shade.toFixed(2)}, CITY_KEEP, smoothstep( 0.0, 0.15, cSunAt.z ) * max( cityLit, cCalmHouse ) );
		#endif
		float cTilt = 0.0;
		vec3 cPlaster;
		float cLamps = 0.0;
		{
			// The two bays of a pair keep their places up the house: pipes and balconies stand in one line.
			float cHalf = mod( cColumn + floor( cSeed ), 2.0 );
			float cLayer = float( cFamily * ${PER_FAMILY} ) + ( cType == 0 ? cHalf * 4.0 + floor( cPick * 3.999 ) : cType == 1 ? 8.0 + cHalf : cType == 2 ? 10.0 + step( 0.62, cPick ) * 2.0 + cHalf : cType == 3 ? 14.0 : 15.0 );
			vec2 cScale = vec2( cBay, cHigh );
			vec2 cDx = wallDx / cScale;
			vec2 cDy = wallDy / cScale;
			vec4 cPhoto = textureGrad( tCity, vec3( cAt, cLayer ), cDx, cDy );
			vec4 cMask = textureGrad( tCityMask, vec3( cAt, cLayer ), cDx, cDy );
			vec3 cSeen = cPhoto.rgb * mix( vec3( 1.0 ), cWall, cPhoto.a );
			// What stands out of the wall towards the sun shades this place.
			float cRelief = cMask.r * ${RELIEF.span.toFixed(1)};
			// Far away a pixel covers half a metre of wall: no single edge and no single shadow is left to see.
			float cFine = 1.0 - smoothstep( 7.0, 14.0, ${LAYER_SIZE}.0 * min( length( cDx ), length( cDy ) ) );
			float cLit = 1.0;
			if ( cFine > 0.0 && cCalm < 0.99 && cSunAt.z > 0.03 ) {
				vec2 cSlant = vec2( cSunAt.x, - cSunAt.y ) / ( cSunAt.z * cScale );
				float cReach = min( 1.0, 0.9 / length( cSlant ) );
				for ( int n = 0; n < 4; n ++ ) {
					float cOut = cReach * ( n == 0 ? 0.1 : n == 1 ? 0.24 : n == 2 ? 0.5 : 0.9 );
					float cOther = textureGrad( tCityMask, vec3( cAt + cSlant * cOut, cLayer ), cDx * 2.5, cDy * 2.5 ).r * ${RELIEF.span.toFixed(1)};
					cLit = min( cLit, 1.0 - smoothstep( 0.0, 0.05 + cOut * 0.15, cOther - cRelief - cOut ) );
				}
			}
			citySun = mix( 1.0 - 0.2 * min( 1.0, cGlass * 5.0 ), cLit, cFine );
			// The edges of what stands out: its slope along the wall and up it.
			if ( cFine > 0.0 && cCalm < 0.99 ) {
				vec2 cStep = max( vec2( 0.03 ) / cScale, ( abs( cDx ) + abs( cDy ) ) * 0.7 );
				float cAlong = textureGrad( tCityMask, vec3( cAt + vec2( cStep.x, 0.0 ), cLayer ), cDx, cDy ).r - textureGrad( tCityMask, vec3( cAt - vec2( cStep.x, 0.0 ), cLayer ), cDx, cDy ).r;
				float cAbove = textureGrad( tCityMask, vec3( cAt - vec2( 0.0, cStep.y ), cLayer ), cDx, cDy ).r - textureGrad( tCityMask, vec3( cAt + vec2( 0.0, cStep.y ), cLayer ), cDx, cDy ).r;
				cityBump = - clamp( vec3( cAlong / ( cStep.x * cScale.x ), cAbove / ( cStep.y * cScale.y ), 0.0 ) * ${(RELIEF.span / 2).toFixed(2)}, - 0.9, 0.9 ) * ( 1.0 - cCalm ) * ( 1.0 - cMask.g ) * cFine;
			}
			// Beside the car: every hue of the photograph at the brightness that the wall has here on the whole.
			float cSeenLight = dot( cSeen, vec3( 0.2126, 0.7152, 0.0722 ) );
			vec3 cHue = min( ( cSeen + 0.004 ) / ( cSeenLight + 0.004 ), vec3( 2.4 ) );
			cHue.r = min( cHue.r, 1.45 * max( cHue.g, cHue.b ) );
			// A hue is no beat: beside the car the panes stay as cool places in the warm plaster, as light as it is.
			cPlaster = cWall / max( 0.02, dot( cWall, vec3( 0.2126, 0.7152, 0.0722 ) ) );
			cHue = mix( mix( cPlaster, cHue, 0.65 ), mix( cPlaster, vec3( 0.76, 1.02, 1.45 ), 0.7 ), cMask.g );
			// Darker than its plaster in the sun, a wall would look like mustard: paler with it.
			cHue = mix( vec3( 1.0 ), cHue, 0.95 );
			cHue /= dot( cHue, vec3( 0.2126, 0.7152, 0.0722 ) );
			cColour = mix( cSeen, cHue * mix( cEvenLight, cSeenLight, cKeep ), cCalm );
			cGlass = mix( cMask.g, cGlass, cCalm );
			citySun = mix( citySun, 1.0 - 0.2 * min( 1.0, cGlass * 5.0 ), cCalm );
			cLamps = cMask.b * cMask.b;
			cTilt = ( cPick - 0.5 ) * 0.09 * ( 1.0 - cCalm );
		}
		// Below the street the wall is its own foot; damp and dirt near it.
		cColour *= mix( 0.62, 1.0, smoothstep( - 0.6, 0.9, cUp ) );
		cityShade = mix( uCityLight.x, 1.0, smoothstep( 0.0, 7.0, cUp ) );

		// Glass gives the sky back, brighter at a flat angle; near the ground it gives back the other side of the street.
		vec3 cEye = cityRay / cityFar;
		float cCos = clamp( - dot( cEye, vCityNormal ), 0.0, 1.0 );
		vec3 cBack = reflect( cEye, normalize( vCityNormal + vec3( cTilt, cTilt * 0.7, - cTilt ) ) );
		float cMirror = uCityMirror + ( 1.0 - uCityMirror ) * pow( 1.0 - cCos, 5.0 );
		#ifdef USE_FOG
			vec3 cSky = mix( uFogHorizon, uFogZenith, clamp( cBack.y * 1.4, 0.0, 1.0 ) );
			cSky = mix( cSky * vec3( 0.34, 0.33, 0.31 ), cSky, smoothstep( 0.02, 0.32, cBack.y + cTilt * 2.0 ) );
			cityGlow += cGlass * cMirror * cSky;
		#endif
		cColour *= 1.0 - 0.6 * cGlass * cMirror;
		cityRough = mix( 0.92, 0.25, cGlass * ( 1.0 - cCalm ) );
		diffuseColor.rgb = cColour;

		#ifdef CITY_NIGHT
			// Rooms: whole floors of an office, single windows of a hotel; shops at the foot.
			bool cShop = cType == 2;
			float cOneFloor = cityHash( vec3( cRow, cSeed, 7.0 ) );
			float cShare = cShop ? 0.72 : cKind.z;
			float cChance = cShop ? cShare : mix( cShare, cOneFloor < cShare ? 0.94 : 0.05, cKind.w );
			float cOn = step( cityHash( vec3( cColumn, cRow, cSeed + 3.0 ) ), cChance );
			float cWarm = cityHash( vec3( cKind.w > 0.5 ? 1.0 : cColumn, cRow, cSeed + 5.0 ) );
			vec3 cLamp = mix( vec3( 1.0, 0.56, 0.24 ), vec3( 0.86, 0.92, 1.0 ), cWarm * cWarm );
			float cStrong = 0.35 + 1.1 * cityHash( vec3( cColumn + 9.0, cRow, cSeed ) );
			// The room behind the pane: ceiling, back wall and sides, met by the ray.
			vec3 cInto = vec3( dot( cEye, citySide ), cEye.y, max( 0.03, cCos ) );
			vec3 cRoom = vec3( cBay, cHigh, 4.6 );
			vec3 cPane = vec3( cAt.x * cBay, ( 1.0 - cIn ) * cHigh, 0.0 );
			vec3 cHit = ( mix( vec3( 0.0 ), cRoom, step( 0.0, cInto ) ) - cPane ) / ( cInto + vec3( 1e-4 ) );
			float cDeep = min( cHit.x, min( cHit.y, cHit.z ) );
			vec3 cSpot = ( cPane + cInto * cDeep ) / cRoom;
			float cFace = cDeep == cHit.y ? ( cInto.y > 0.0 ? 1.25 + 2.6 * step( abs( cSpot.z - 0.45 ), 0.1 ) * step( abs( cSpot.x - 0.5 ), 0.36 ) : 0.3 ) : cDeep == cHit.z ? 0.55 + 0.35 * cSpot.y : 0.4 + 0.3 * cSpot.y;
						vec3 cRoomLight = cLamp * cStrong * cLamps * mix( 1.0, cFace, 0.45 );
			vec3 cMean = vec3( 0.95, 0.72, 0.47 ) * 0.9 * cShare;
			vec3 cEven = mix( cLamp * 0.9 * ( cKind.w > 0.5 && ! cShop ? ( cOneFloor < cShare ? 0.94 : 0.05 ) : cShare ), cMean, cCalmHouse );
			cEven *= cTinted.a * ( cShop ? ${CALM.even.shops.toFixed(2)} : ${CALM.even.rooms.toFixed(2)} );
			if ( cShop ) {
				// Lines along the street stand still in the picture: a sign board in the house's tint, its shadow, the glass, a dark plinth.
				float cSoft = max( 0.012, ( abs( wallDx.y ) + abs( wallDy.y ) ) / cHigh );
				float cSign = 1.0 - smoothstep( 0.18 - cSoft, 0.18 + cSoft, cIn );
				float cPanes = smoothstep( 0.24 - cSoft, 0.24 + cSoft, cIn ) * ( 1.0 - smoothstep( 0.86 - cSoft, 0.86 + cSoft, cIn ) );
				float cLines = ( cSign * 0.9 + cPanes * 0.6 + ( 1.0 - cPanes ) * ( 1.0 - cSign ) * 0.12 ) * ${SHOP_MEAN};
				vec3 cBoard = dot( cEven, vec3( 0.2126, 0.7152, 0.0722 ) ) * cPlaster;
				cEven = mix( cEven, cBoard, cSign ) * cLines;
				// The wall itself has them too, or the street's light on it fills the shadow and the plinth again.
				cColour *= mix( 1.0, cLines, cCalm );
				diffuseColor.rgb = cColour;
			}
			cityGlow += mix( cRoomLight * cOn, mix( cEven, cRoomLight * cOn, cKeep ), cCalm ) * ( cShop ? uCityLight.z : uCityLight.y );
			// The street's own light climbs the wall.
			cityGlow += cColour * uCityGlow * ( 0.16 + 0.84 * exp( - max( cUp, 0.0 ) / 7.0 ) );
		#endif
	}
	}`;

/** Each row of houses a little paler than the one before it, in the fog's own colour (atmosphere.js). */
const AIR = `#ifdef USE_FOG
	gl_FragColor.rgb = mix( gl_FragColor.rgb, fogSky, ( 1.0 - fogFactor ) * uCityAir.x * ( 1.0 - exp( - max( fogDist - uCityAir.y, 0.0 ) / uCityAir.z ) ) );
#endif`;

const NORMAL_FRAGMENT = `#include <normal_fragment_maps>
	normal = normalize( normal + ( viewMatrix * vec4( citySide * cityBump.x + vec3( 0.0, cityBump.y, 0.0 ), 0.0 ) ).xyz );`;

const LIGHTS_FRAGMENT = `#include <lights_fragment_end>
	#ifdef CITY_SHADE
		// The shade of the houses towards the sun; beside the road its edges would pass one after the other.
		citySun *= mix( cityLit, 0.75, cityCalmLit );
	#endif
	reflectedLight.directDiffuse *= citySun;
	reflectedLight.directSpecular *= citySun;
	#if NUM_DIR_LIGHTS > 0
		// The sunlit street and the houses opposite light the shaded side, warm, from below.
		reflectedLight.indirectDiffuse += diffuseColor.rgb * directionalLights[ 0 ].color * vec3( 1.0, 0.93, 0.82 ) * ( uCityBounce * ( 1.0 - 0.5 * max( vCityNormal.y, 0.0 ) ) * RECIPROCAL_PI );
	#endif
	reflectedLight.indirectDiffuse *= cityShade;
	reflectedLight.indirectSpecular *= cityShade * 0.5;`;
