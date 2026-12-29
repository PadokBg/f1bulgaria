import assert from 'node:assert/strict';
import {
    STEER_DEAD_ZONE_PX, TOUCH_CONTROLS, createTouchControls, liveTouchControls, steerOnPad, touchControlOf,
} from '../../resources/js/game/touchControls.js';

// A DOM-ish node: `closest` finds the element carrying data-touch-control.
const control = (name) => ({ dataset: { touchControl: name }, closest: () => control(name) });
const iconIn = (name) => ({ dataset: {}, closest: (selector) => (selector === '[data-touch-control]' ? control(name) : null) });
const touchOn = (name) => ({ target: iconIn(name) });

// ── Lookup ───────────────────────────────────────────────────────────────
assert.deepEqual([...TOUCH_CONTROLS], ['steer', 'throttle', 'brake'], 'Steering is one zone, not two arrows');
assert.equal(touchControlOf(iconIn('steer')), 'steer', 'A finger on a chevron belongs to the steering zone');
assert.equal(touchControlOf(null), null);
assert.equal(touchControlOf({ closest: () => null }), null, 'A finger on the canvas holds nothing');
assert.equal(touchControlOf(control('horn')), null, 'Unknown controls are ignored');
assert.equal(touchControlOf(control('left')), null, 'The old arrow buttons are gone');
assert.deepEqual([...liveTouchControls({ length: 2, 0: touchOn('steer'), 1: { target: null } })], ['steer']);

// ── The steering zone: halves, centre band, ends ─────────────────────────
// A 200 px zone from x = 100: centre at 200.
assert.equal(STEER_DEAD_ZONE_PX, 8, 'The centre band is 2 × 8 px (roadmap: 8–10 px)');
assert.equal(steerOnPad(120, 100, 200), -1, 'Left half steers left');
assert.equal(steerOnPad(280, 100, 200), 1, 'Right half steers right');
assert.equal(steerOnPad(200, 100, 200), 0, 'The centre line steers straight');
assert.equal(steerOnPad(200 - STEER_DEAD_ZONE_PX, 100, 200), 0, 'The band edge still steers straight');
assert.equal(steerOnPad(200 + STEER_DEAD_ZONE_PX, 100, 200), 0);
assert.equal(steerOnPad(200 - STEER_DEAD_ZONE_PX - 0.5, 100, 200), -1, 'Just past the band steers');
assert.equal(steerOnPad(200 + STEER_DEAD_ZONE_PX + 0.5, 100, 200), 1);
assert.equal(steerOnPad(40, 100, 200), -1, 'A captured thumb past the left end keeps steering left');
assert.equal(steerOnPad(900, 100, 200), 1, 'Past the right end keeps steering right');
assert.equal(steerOnPad(Number.NaN, 100, 200), 0, 'A broken coordinate steers straight');
assert.equal(steerOnPad(205, 100, 200, 0), 1, 'The band is a parameter');
// The forced-landscape stage is turned 90° clockwise (Index.vue
// .forced-landscape): the zone's own x runs down the portrait viewport, so
// GameSteerPad passes clientY and the bounding rect's top and height.
{
    const width = 200;
    const origin = { x: 300, y: 500 }; // where the zone's local (0, 0) lands
    // rotate(90deg) maps local (x, y) to viewport (origin.x − y, origin.y + x),
    // so the axis-aligned box spans origin.y … origin.y + width vertically.
    const rect = { top: origin.y, height: width };
    for (let x = -20; x <= width + 20; x += 2) {
        assert.equal(steerOnPad(origin.y + x, rect.top, rect.height), steerOnPad(x, 0, width), `rotated x ${x}`);
    }
}

// ── The reported bug: a thumb rolled from the left half onto the right ───
let controls = createTouchControls();
controls.hold('steer', 1, 'touch', steerOnPad(150, 100, 200));
assert.equal(controls.value('steer'), -1);
assert.equal(controls.move('steer', 1, steerOnPad(200, 100, 200)), true, 'Rolling into the centre band changes the steer');
assert.equal(controls.value('steer'), 0, 'The centre band steers straight under a rolling thumb');
assert.equal(controls.move('steer', 1, steerOnPad(260, 100, 200)), true);
assert.equal(controls.value('steer'), 1, 'The same thumb on the right half steers right, no lift needed');
assert.equal(controls.move('steer', 1, 1), false, 'Moving within a half changes nothing');
controls.release('steer', 1);
assert.equal(controls.value('steer'), 0, 'Lifting the thumb steers straight');
assert.equal(controls.isHeld('steer'), false);

// Two fingers on the zone: the newest press steers; lifting it hands back.
controls = createTouchControls();
controls.hold('steer', 1, 'touch', -1);
controls.hold('steer', 2, 'touch', 1);
assert.equal(controls.value('steer'), 1, 'The newest finger steers');
controls.move('steer', 1, 0);
assert.equal(controls.value('steer'), 1, 'An older finger moving does not take over');
controls.hold('steer', 1, 'touch', -1);
assert.equal(controls.value('steer'), -1, 'A fresh press is the newest again');
controls.release('steer', 1);
assert.equal(controls.value('steer'), 1, 'Lifting the newest hands steering back to the finger still down');

// A thumb the safety net released steers again only after a fresh press.
controls = createTouchControls();
controls.hold('steer', 3, 'touch', -1);
controls.releaseAll();
assert.equal(controls.move('steer', 3, 1), false, 'A released thumb moving is ignored');
assert.equal(controls.value('steer'), 0);

// ── Pedals: press/release, multi-touch on one control ────────────────────
controls = createTouchControls();
controls.hold('throttle', 2, 'touch');
controls.hold('throttle', 3, 'touch');
controls.release('throttle', 2);
assert.equal(controls.isHeld('throttle'), true, 'Lifting one thumb must not release the other');
assert.equal(controls.value('throttle'), 1, 'A pedal press asks for full travel');
controls.hold('horn', 4, 'touch');
assert.equal(controls.isHeld('horn'), false, 'Unknown controls hold nothing');

// ── Lost pointerup, no finger on the screen ──────────────────────────────
controls = createTouchControls();
controls.hold('steer', 7, 'touch', 1);
assert.equal(controls.reconcile(liveTouchControls({ length: 0 })), true);
assert.equal(controls.value('steer'), 0, 'No fingers on the glass means no steering');

// A stale steer press next to a live brake press: the steer goes, the brake stays.
controls = createTouchControls();
controls.hold('steer', 7, 'touch', -1);
controls.hold('brake', 8, 'touch');
controls.reconcile(liveTouchControls({ length: 1, 0: touchOn('brake') }));
assert.equal(controls.isHeld('steer'), false, 'The stale steer press is dropped');
assert.equal(controls.isHeld('brake'), true, 'The live brake press survives');

// Gas held with the right thumb while steering with the left stays held.
controls = createTouchControls();
controls.hold('throttle', 1, 'touch');
controls.hold('steer', 2, 'touch', -1);
assert.equal(controls.reconcile(liveTouchControls({ length: 2, 0: touchOn('throttle'), 1: touchOn('steer') })), false);
assert.equal(controls.isHeld('throttle') && controls.value('steer') === -1, true, 'Live presses are never touched');

// Mouse (iPad trackpad) never appears in TouchEvent.touches.
controls = createTouchControls();
controls.hold('brake', 1, 'mouse');
controls.hold('steer', 2, 'mouse', 1);
controls.reconcile(new Set());
assert.equal(controls.isHeld('brake') && controls.value('steer') === 1, true, 'A held mouse button is not a stale touch');

// ── Capture lost: pointerup lands elsewhere ──────────────────────────────
controls = createTouchControls();
controls.hold('steer', 4, 'touch', 1);
assert.equal(controls.releasePointer(4), true);
assert.equal(controls.isHeld('steer'), false);
assert.equal(controls.releasePointer(4), false, 'Releasing twice reports no change');

controls.hold('steer', 5, 'touch', -1);
controls.hold('brake', 6, 'touch');
controls.releaseAll();
assert.equal(TOUCH_CONTROLS.some((name) => controls.isHeld(name)), false, 'releaseAll clears every control');

console.log('Touch controls: one steering zone (halves, centre band, rolled thumb, newest finger), pedals, lost pointerup, stale steering and mouse passed.');
