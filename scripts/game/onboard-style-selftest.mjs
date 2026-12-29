/**
 * The onboard styles (camera-modes spec §0, living plan v2 §4.3): the preset
 * table as the spec writes it, the device default over its four inputs, the
 * helmet brow per style (X8), the effective-style resolve Index.vue and Game
 * share, frozen objects, and a module Index.vue can import (no imports of
 * its own). The camera's side (setOnboardStyle, the FOV mapping) is pinned in
 * cockpit-camera-selftest, the head gains in head-motion-selftest.
 *   node scripts/game/onboard-style-selftest.mjs
 */

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { CAMERA_PROFILES } from '../../resources/js/game/cameraModel.js';
import { CHASE_TUNING } from '../../resources/js/game/camera.js';
import { HEAD_PROFILE_KEYS } from '../../resources/js/game/headMotion.js';
import {
    NEUTRAL_HEAD_PROFILE,
    ONBOARD_STYLES,
    ONBOARD_STYLE_MODES,
    defaultOnboardStyle,
    effectiveOnboardStyle,
    isOnboardStyle,
} from '../../resources/js/game/onboardStyle.js';

let checks = 0;
const check = (name, test) => {
    test();
    checks++;
};

check('the modes: broadcast (the camera default) and pilot; not "tv", a replay camera', () => {
    assert.deepEqual([...ONBOARD_STYLE_MODES], ['broadcast', 'pilot']);
    assert.deepEqual(Object.keys(ONBOARD_STYLES), [...ONBOARD_STYLE_MODES]);
    assert.ok(!ONBOARD_STYLE_MODES.includes('tv'));
});

check('the preset table, verbatim from the camera-modes spec §0', () => {
    const broadcast = ONBOARD_STYLES.broadcast;
    assert.equal(broadcast.haloColumn, 'shown');
    assert.equal(broadcast.rigBlend, 0.18);
    assert.equal(broadcast.kick, 1.25);
    assert.deepEqual({ ...broadcast.head }, { gMove: 1, gTilt: 1, buzzMove: 1.3, buzzTilt: 1.3, windMove: 1.25, windTilt: 1.25, wallow: 1.1 });
    assert.deepEqual({ ...broadcast.post }, {
        variant: 'broadcast', defocus: false, dirt: 0.25, bloomDay: 1.35, bloomNight: 1.15,
        shutterDay: 1 / 400, shutterDark: 1 / 100, jello: true, flare: true,
    });
    assert.equal(broadcast.exposure, 'camera');
    assert.equal(broadcast.visor, 0.67);
    const pilot = ONBOARD_STYLES.pilot;
    assert.equal(pilot.haloColumn, 'ghost');
    assert.equal(pilot.rigBlend, 0.30);
    assert.equal(pilot.kick, 0.7);
    assert.deepEqual({ ...pilot.head }, { gMove: 1, gTilt: 0.5, buzzMove: 0.85, buzzTilt: 0.35, windMove: 0.8, windTilt: 0.4, wallow: 0.8 });
    assert.deepEqual({ ...pilot.post }, {
        variant: 'onboard', defocus: true, dirt: 0.15, bloomDay: 1, bloomNight: 1,
        shutterDay: 0, shutterDark: 0, jello: false, flare: false,
    });
    assert.equal(pilot.exposure, 'eye');
    assert.equal(pilot.visor, 0.45);
});

check('the helmet brow (X8/D12): broadcast 0.2, pilot 0', () => {
    assert.equal(ONBOARD_STYLES.broadcast.brow, 0.2);
    assert.equal(ONBOARD_STYLES.pilot.brow, 0);
});

check('each style names a cameraModel profile for its surface shutter (X26)', () => {
    assert.equal(ONBOARD_STYLES.broadcast.cameraProfile, 'onboard-broadcast');
    assert.equal(ONBOARD_STYLES.pilot.cameraProfile, 'onboard-pilot');
    for (const mode of ONBOARD_STYLE_MODES) {
        assert.ok(CAMERA_PROFILES[ONBOARD_STYLES[mode].cameraProfile], `${mode}: cameraModel has its profile`);
    }
});

check('the head gains are the ones headMotion.setProfile reads, and sane', () => {
    assert.deepEqual(Object.keys(NEUTRAL_HEAD_PROFILE), [...HEAD_PROFILE_KEYS]);
    assert.ok(Object.values(NEUTRAL_HEAD_PROFILE).every(gain => gain === 1), 'neutral is all ones');
    for (const mode of ONBOARD_STYLE_MODES) {
        const head = ONBOARD_STYLES[mode].head;
        assert.deepEqual(Object.keys(head), [...HEAD_PROFILE_KEYS], `${mode}: every gain, in order`);
        assert.ok(Object.values(head).every(gain => Number.isFinite(gain) && gain > 0 && gain <= 1.5), `${mode}: gains in (0, 1.5]`);
    }
    // P3: the pilot's eye cuts rotation hard and keeps the translation.
    const pilot = ONBOARD_STYLES.pilot.head;
    assert.ok(pilot.gTilt < pilot.gMove && pilot.buzzTilt < pilot.buzzMove && pilot.windTilt < pilot.windMove);
    // T3: broadcast shakes a little more than neutral, never less.
    assert.ok(Object.values(ONBOARD_STYLES.broadcast.head).every(gain => gain >= 1));
});

check('the levelling and kick gains order the styles', () => {
    assert.ok(ONBOARD_STYLES.pilot.rigBlend > ONBOARD_STYLES.broadcast.rigBlend, 'the pilot eye levels the horizon more');
    assert.ok(ONBOARD_STYLES.pilot.kick < 1 && ONBOARD_STYLES.broadcast.kick > 1);
    for (const mode of ONBOARD_STYLE_MODES) {
        const { rigBlend } = ONBOARD_STYLES[mode];
        assert.ok(rigBlend > 0 && rigBlend < 1, `${mode}: rigBlend is a blend`);
    }
});

check('the device default over its four inputs (owner D7)', () => {
    assert.equal(defaultOnboardStyle(false, false), 'broadcast', 'desktop');
    assert.equal(defaultOnboardStyle(true, false), 'pilot', 'phone');
    assert.equal(defaultOnboardStyle(false, true), 'pilot', 'reduced motion');
    assert.equal(defaultOnboardStyle(true, true), 'pilot', 'both');
    // Only a real true switches: undefined, 1 or 'true' from a stray prop are desktop.
    for (const loose of [undefined, null, 1, 'true']) {
        assert.equal(defaultOnboardStyle(loose, loose), 'broadcast');
    }
});

check('the effective style: the setting when it is a mode, else the device default', () => {
    assert.ok(isOnboardStyle('broadcast') && isOnboardStyle('pilot'));
    for (const bad of [null, undefined, '', 'tv', 'Pilot', 0, {}, ['pilot']]) {
        assert.equal(isOnboardStyle(bad), false, `${JSON.stringify(bad)} is not a style`);
    }
    for (const lowPower of [false, true]) {
        for (const reduced of [false, true]) {
            assert.equal(effectiveOnboardStyle('broadcast', lowPower, reduced), 'broadcast', 'a chosen style wins on any device');
            assert.equal(effectiveOnboardStyle('pilot', lowPower, reduced), 'pilot');
            assert.equal(effectiveOnboardStyle(null, lowPower, reduced), defaultOnboardStyle(lowPower, reduced), 'null follows the device');
            assert.equal(effectiveOnboardStyle('tv', lowPower, reduced), defaultOnboardStyle(lowPower, reduced), 'garbage too');
        }
    }
});

check('FOVs stay out of the table: camera.js maps a style to its CHASE_TUNING literal', () => {
    for (const mode of ONBOARD_STYLE_MODES) {
        const style = ONBOARD_STYLES[mode];
        assert.ok(!('fov' in style) && !('fovH' in style) && !('onboardFov' in style), `${mode}: no FOV field`);
    }
    assert.equal(CHASE_TUNING.onboardFovH, 75, 'broadcast');
    assert.equal(CHASE_TUNING.onboardFovPilot, 90, 'pilot');
    assert.ok(CHASE_TUNING.onboardFovMin <= CHASE_TUNING.onboardFovH && CHASE_TUNING.onboardFovPilot <= CHASE_TUNING.onboardFovMax);
});

check('everything is frozen, nested objects included', () => {
    const frozen = (value, path) => {
        if (value === null || typeof value !== 'object') return;
        assert.ok(Object.isFrozen(value), `${path} is frozen`);
        for (const [key, child] of Object.entries(value)) frozen(child, `${path}.${key}`);
    };
    frozen(ONBOARD_STYLE_MODES, 'ONBOARD_STYLE_MODES');
    frozen(NEUTRAL_HEAD_PROFILE, 'NEUTRAL_HEAD_PROFILE');
    frozen(ONBOARD_STYLES, 'ONBOARD_STYLES');
    assert.throws(() => {
        'use strict';
        ONBOARD_STYLES.pilot.head.gTilt = 1;
    }, TypeError);
});

check('a pure module Index.vue can import: no imports, no three.js, no side effects', () => {
    const source = readFileSync(new URL('../../resources/js/game/onboardStyle.js', import.meta.url), 'utf8');
    assert.ok(!/^\s*import\s/m.test(source), 'no imports');
    assert.ok(!/\bwindow\b|\bdocument\b|\blocalStorage\b/.test(source.replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, '')), 'no DOM');
});

console.log(`Onboard styles: ${checks} checks — the spec table, brow, device default ×4, effective style, frozen, pure — OK.`);
