/**
 * Track flags (flagZones.js; wheel spec J, living plan v2 X22, §6 row 17):
 *
 * - bot yellow: ahead, behind and across the line; the 350 m edge; the
 *   0.4 s grass/gravel debounce at 30, 60 and 144 Hz (asphalt never);
 *   the 20 m / 1.5 s linger; the post at or before the incident within 400 m,
 *   deduplicated, at most three;
 * - player yellow: the recovery post is exactly Game's old nearest-post rule
 *   (every track index, synthetic ties, the real Monza posts, a real
 *   recovery in memory); the 100 m / 6 s linger; a post behind the respawn
 *   clears at once;
 * - blue: lapping detection (across the line too), the on/off distances,
 *   the car-length pass margin and the minimum on-time (a lapper alongside
 *   never blinks the lens; onsets stay under 3 Hz whatever the wobble),
 *   finished, recovering and flagged exclusions, the ghost rival never read;
 * - attackBehind, the onset seq, the post serial and the Game-side post
 *   wiring INT gets (lit/stowed/waving, reset included);
 * - an in-memory race with every bot mistake forced big (the first track of
 *   FORCED_RACE_TRACKS whose forced mistakes leave the asphalt ahead),
 *   checked frame by frame against an independent oracle, on write-trapping
 *   proxies of sim and race;
 * - about a microsecond a frame and no allocation (TurboFan, child process).
 *
 *   node scripts/game/flag-zones-selftest.mjs
 */

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { driveAutopilot, resetAutopilotDriver } from '../../resources/js/game/autopilot.js';
import { FLAG_TUNING, createFlagZones, nearestPost } from '../../resources/js/game/flagZones.js';
import { FIXED_DT } from '../../resources/js/game/physics.js';
import { createRace, stepRace } from '../../resources/js/game/race.js';
import { createSimFromData, curvatureRanges } from '../../resources/js/game/sim.js';
import { ALLOCATION_PROBE_FLAG, probeAllocations, reportAllocations } from './lib/allocation-probe.mjs';

const RATES = [30, 60, 144];
const TRACK = { count: 1000, length: 4000 }; // 4 m per index
const POSTS = [{ index: 100 }, { index: 300 }, { index: 520 }, { index: 950 }];

let checks = 0;
const check = (name, test) => {
    try {
        test();
    } catch (error) {
        console.error(`FAIL: ${name}`);
        throw error;
    }
    checks++;
};

function progressAt(meters) {
    return (((meters / TRACK.length) % 1) + 1) % 1;
}

// The allocation checks re-run this file in a child process (see the end).
if (process.argv[2] === ALLOCATION_PROBE_FLAG) {
    reportAllocations(probeZones(process.argv[3] === 'leak'));
    process.exit(0);
}

function stubSim(meters, extra = {}) {
    return {
        recovering: false,
        trackIndexHint: null,
        lastProgress: progressAt(meters),
        offSurface: null,
        safeState: { index: 0 },
        state: { vForward: 0 },
        ...extra,
    };
}

function stubRace(playerSim, bots, extra = {}) {
    const player = { sim: playerSim, laps: 1, lastProgress: playerSim.lastProgress, finishTick: null };
    const entries = [player, ...bots.map((sim) => ({ sim, laps: 1, lastProgress: sim.lastProgress, finishTick: null }))];
    return { entries, playerLaps: player, result: null, clock: 1, ...extra };
}

/** Steps `seconds` at `hz`; `each(t)` may move things; returns the frames' yellow/blue. */
function run(zones, ctx, seconds, hz, each = null, start = 0) {
    const dt = 1 / hz;
    const frames = [];
    for (let frame = 0; frame < Math.round(seconds * hz); frame++) {
        const t = start + frame * dt;
        each?.(t, dt);
        zones.step(dt, ctx);
        frames.push({ t: t + dt, yellow: zones.yellow, blue: zones.blue });
    }
    return frames;
}

/**
 * Game.js's recovery post before the living cockpit, verbatim (the block
 * the INT edit list row 17 replaces): the post nearest safeState.index.
 */
function legacyPost(marshalPosts, track, target) {
    const count = track.count;
    let best = null;
    let bestDistance = Infinity;
    for (const post of marshalPosts) {
        const forward = (((post.index - target) % count) + count) % count;
        const distance = Math.min(forward, count - forward);
        if (distance < bestDistance) {
            bestDistance = distance;
            best = post;
        }
    }
    return best;
}

/** decor.js buildMarshalPosts' indices (its brakingEvents, 18 m before each braking zone). */
function marshalPostsFor(track) {
    const events = [];
    for (const range of curvatureRanges(track, 0.02, 3)) {
        const last = events[events.length - 1];
        if (last && range.from - last.to < 12) {
            last.to = range.to;
        } else {
            events.push({ from: range.from, to: range.to });
        }
    }
    return events.map((event) => {
        const row = event.from - Math.round(18 / track.spacing);
        return { index: ((row % track.count) + track.count) % track.count };
    });
}

/** A deep write-trapping view (identities kept by one cache per run). */
function readOnly(target, cache) {
    if (target === null || typeof target !== 'object') {
        return target;
    }
    const known = cache.get(target);
    if (known) {
        return known;
    }
    const refuse = (key) => {
        throw new Error(`presentation code wrote ${String(key)}`);
    };
    const proxy = new Proxy(target, {
        get(object, key) {
            const value = Reflect.get(object, key, object);
            return typeof value === 'function' ? value : readOnly(value, cache);
        },
        set: (object, key) => refuse(key),
        defineProperty: (object, key) => refuse(key),
        deleteProperty: (object, key) => refuse(key),
    });
    cache.set(target, proxy);
    return proxy;
}

// ── Bot yellow ───────────────────────────────────────────────────────────

check('bot yellow: ahead yes, behind no, across the line both ways; the post at or before it', () => {
    const cases = [
        { name: 'ahead 100 m', player: 400, bot: 500, yellow: 1, posts: [0] },
        { name: 'behind 50 m', player: 400, bot: 350, yellow: 0, posts: [] },
        { name: 'ahead across the line', player: 3920, bot: 80, yellow: 1, posts: [3] }, // post 950 = 3800 m, 280 m before
        { name: 'behind across the line', player: 80, bot: 3920, yellow: 0, posts: [] },
        { name: 'ahead, no post within 400 m before it', player: 1500, bot: 1700, yellow: 1, posts: [] }, // post 300 = 1200 m, 500 m before
    ];
    for (const item of cases) {
        const player = stubSim(item.player);
        const bot = stubSim(item.bot, { offSurface: 'grass' });
        const zones = createFlagZones(TRACK, POSTS);
        const ctx = { sim: player, race: stubRace(player, [bot]), attackGap: null };
        run(zones, ctx, 0.5, 60);
        assert.equal(zones.yellow, item.yellow, item.name);
        assert.deepEqual([...zones.posts.subarray(0, zones.postCount)], item.posts, `${item.name}: posts`);
    }
});

check('bot yellow: the 350 m edge', () => {
    for (const [ahead, yellow] of [[0, 1], [349.9, 1], [350.1, 0], [600, 0]]) {
        const player = stubSim(1000);
        const bot = stubSim(1000 + ahead, { offSurface: 'gravel' });
        const zones = createFlagZones(TRACK, POSTS);
        run(zones, { sim: player, race: stubRace(player, [bot]), attackGap: null }, 0.6, 60);
        assert.equal(zones.yellow, yellow, `${ahead} m ahead`);
    }
});

check('bot yellow: grass and gravel after 0.4 s at 30/60/144 Hz, a shorter trip never, asphalt never; a recovered bot at once', () => {
    for (const hz of RATES) {
        const dt = 1 / hz;
        for (const surface of ['grass', 'gravel']) {
            const player = stubSim(400);
            const bot = stubSim(600, { offSurface: surface });
            const zones = createFlagZones(TRACK, POSTS);
            const frames = run(zones, { sim: player, race: stubRace(player, [bot]), attackGap: null }, 1, hz);
            const on = frames.find((frame) => frame.yellow === 1);
            assert.ok(on, `${surface} at ${hz} Hz`);
            assert.ok(on.t >= FLAG_TUNING.BOT_OFF_DEBOUNCE_S - 1e-9 && on.t <= FLAG_TUNING.BOT_OFF_DEBOUNCE_S + dt + 1e-9,
                `${surface} at ${hz} Hz: on at ${on.t}`);
        }
        // Two short trips with a frame on the track between them: never 0.4 s in a row.
        const player = stubSim(400);
        const bot = stubSim(600);
        const zones = createFlagZones(TRACK, POSTS);
        const short = run(zones, { sim: player, race: stubRace(player, [bot]), attackGap: null }, 2, hz, (t) => {
            bot.offSurface = (t % 0.5) < 0.35 ? 'grass' : null;
        });
        assert.ok(short.every((frame) => frame.yellow === 0), `debounce at ${hz} Hz`);
        bot.offSurface = 'asphalt';
        assert.ok(run(zones, { sim: player, race: stubRace(player, [bot]), attackGap: null }, 2, hz).every((frame) => frame.yellow === 0),
            `asphalt run-off at ${hz} Hz`);
    }
    const player = stubSim(400);
    // Recovered: it sits at the respawn index (sim.js #placeCarAt), where it went off is stale.
    const bot = stubSim(3000, { recovering: true, trackIndexHint: 150 });
    const zones = createFlagZones(TRACK, POSTS);
    zones.step(1 / 60, { sim: player, race: stubRace(player, [bot]), attackGap: null });
    assert.equal(zones.yellow, 1, 'a car being recovered is an incident at once');
    assert.deepEqual([...zones.posts.subarray(0, zones.postCount)], [0], 'at the respawn point (index 150), post 100 before it');
});

check('bot yellow lingers 1.5 s after the incident at 30/60/144 Hz, or until the player is 20 m past; a far incident drops', () => {
    for (const hz of RATES) {
        const dt = 1 / hz;
        const player = stubSim(400);
        const bot = stubSim(600, { offSurface: 'grass' });
        const zones = createFlagZones(TRACK, POSTS);
        const ctx = { sim: player, race: stubRace(player, [bot]), attackGap: null };
        run(zones, ctx, 1, hz);
        assert.equal(zones.yellow, 1);
        bot.offSurface = null;
        const after = run(zones, ctx, 3, hz, null, 1);
        const off = after.find((frame) => frame.yellow === 0);
        assert.ok(off.t >= 1 + FLAG_TUNING.ZONE_LINGER_S - 1e-9 && off.t <= 1 + FLAG_TUNING.ZONE_LINGER_S + 2 * dt + 1e-9,
            `off 1.5 s after the incident at ${hz} Hz (${off.t})`);

        // Driving past a live incident at 40 m/s: off once 20 m past it.
        const passer = stubSim(400);
        const stuck = stubSim(600, { offSurface: 'gravel' });
        const pass = createFlagZones(TRACK, POSTS);
        const frames = run(pass, { sim: passer, race: stubRace(passer, [stuck]), attackGap: null }, 10, hz, (t) => {
            passer.lastProgress = progressAt(400 + 40 * t);
        });
        const cleared = frames.find((frame, i) => i > 0 && frames[i - 1].yellow === 1 && frame.yellow === 0);
        const passedBy = 400 + 40 * (cleared.t - dt) - 600;
        assert.ok(passedBy >= FLAG_TUNING.ZONE_PASSED_M - 1e-6 && passedBy <= FLAG_TUNING.ZONE_PASSED_M + 40 * dt + 1e-6,
            `cleared ${passedBy.toFixed(2)} m past at ${hz} Hz`);
    }
    const player = stubSim(400);
    const bot = stubSim(700, { offSurface: 'grass' });
    const zones = createFlagZones(TRACK, POSTS);
    const ctx = { sim: player, race: stubRace(player, [bot]), attackGap: null };
    run(zones, ctx, 1, 60);
    assert.equal(zones.yellow, 1);
    bot.lastProgress = progressAt(400 + FLAG_TUNING.YELLOW_RELEASE_M + 10); // it drove on, still off
    run(zones, ctx, 0.1, 60);
    assert.equal(zones.yellow, 0, 'beyond the release distance the zone drops');
});

check('posts: two incidents at one post name it once; the serial moves only on a change; reset empties the set', () => {
    const player = stubSim(250);
    const bots = [500, 520].map((meters) => stubSim(meters, { offSurface: 'grass' }));
    const zones = createFlagZones(TRACK, POSTS);
    const ctx = { sim: player, race: stubRace(player, bots), attackGap: null };
    run(zones, ctx, 0.5, 60);
    assert.equal(zones.yellow, 1);
    assert.deepEqual([...zones.posts.subarray(0, zones.postCount)], [0], 'both are after post 100 (400 m)');
    assert.ok(zones.hasPost(0) && !zones.hasPost(1));
    const serial = zones.postSerial;
    run(zones, ctx, 0.5, 60);
    assert.equal(zones.postSerial, serial, 'no change, no new serial');
    zones.reset();
    assert.equal(zones.postCount, 0);
    assert.equal(zones.postSerial, serial + 1, 'an emptied set is a change');
    assert.equal(zones.yellow, 0);
    const again = zones.postSerial;
    zones.reset();
    assert.equal(zones.postSerial, again, 'an empty set stays the same set');
});

check("posts: at most three, the player's own first", () => {
    // Posts at 1000, 1100, 1200 and 1280 m; four recovered bots just after
    // each, all within 350 m ahead of the player, who is being recovered too.
    const posts = [{ index: 250 }, { index: 275 }, { index: 300 }, { index: 320 }];
    const player = stubSim(948, { recovering: true, trackIndexHint: 237, safeState: { index: 330 } });
    const bots = [1005, 1105, 1205, 1290].map((meters) => stubSim(meters, { offSurface: 'gravel' }));
    const zones = createFlagZones(TRACK, posts);
    run(zones, { sim: player, race: stubRace(player, bots), attackGap: null }, 0.5, 60);
    assert.equal(zones.playerPost, 3, 'nearest safeState.index 330: the post at 320');
    assert.deepEqual([...zones.posts.subarray(0, zones.postCount)], [3, 0, 1], "the player's post, then the bots' in race order, three at most");
});

// ── Player yellow ────────────────────────────────────────────────────────

check('player recovery post = Game\'s old nearest-post rule at every track index (synthetic ties, real Monza posts)', () => {
    const monza = createSimFromData(JSON.parse(readFileSync(new URL('../../public/game-tracks/monza.json', import.meta.url), 'utf8')));
    const sets = [
        { track: TRACK, posts: POSTS },
        { track: TRACK, posts: [{ index: 100 }, { index: 300 }, { index: 700 }, { index: 900 }] }, // index 200 and 800: ties
        { track: TRACK, posts: [{ index: 5 }] },
        { track: monza.track, posts: marshalPostsFor(monza.track) },
    ];
    assert.ok(sets[3].posts.length >= 3, `Monza has marshal posts (${sets[3].posts.length})`);
    for (const { track, posts } of sets) {
        const indices = Int32Array.from(posts, (post) => post.index);
        for (let target = 0; target < track.count; target++) {
            const legacy = posts.indexOf(legacyPost(posts, track, target));
            assert.equal(nearestPost(indices, track.count, target), legacy, `target ${target}`);
        }
        // Through step(): the post picked on the first recovering frame.
        const zones = createFlagZones(track, posts);
        for (let target = 0; target < track.count; target += 7) {
            const sim = { recovering: true, trackIndexHint: target, lastProgress: target / track.count, safeState: { index: target }, state: { vForward: 0 } };
            zones.step(1 / 60, { sim, race: null, attackGap: null });
            assert.equal(zones.playerPost, posts.indexOf(legacyPost(posts, track, target)), `step at ${target}`);
            assert.equal(zones.yellow, 1);
            zones.reset();
        }
    }
    const empty = createFlagZones(TRACK, []);
    empty.step(1 / 60, { sim: stubSim(0, { recovering: true, trackIndexHint: 0 }), race: null, attackGap: null });
    assert.equal(empty.yellow, 1, 'no posts: the wheel still shows yellow');
    assert.equal(empty.postCount, 0);
});

check('player yellow lingers until 100 m past its post or 6 s; a post behind the respawn clears at once (30/60/144 Hz)', () => {
    for (const hz of RATES) {
        const dt = 1 / hz;
        const scenario = (postIndex, respawnIndex, speed) => {
            const posts = [{ index: postIndex }, { index: 900 }];
            const sim = {
                recovering: true, trackIndexHint: respawnIndex, lastProgress: 0.9,
                safeState: { index: respawnIndex + 6 }, state: { vForward: 0 },
            };
            const zones = createFlagZones(TRACK, posts);
            const ctx = { sim, race: null, attackGap: null };
            run(zones, ctx, 1, hz);
            assert.equal(zones.playerPost, 0);
            assert.equal(zones.yellow, 1);
            // Released at the respawn point (sim.js #completeRecovery).
            sim.recovering = false;
            const frames = run(zones, ctx, 8, hz, (t) => {
                sim.lastProgress = (respawnIndex * 4 + speed * (t - 1)) / TRACK.length;
            }, 1);
            const off = frames.find((frame) => frame.yellow === 0);
            return { off: off ? off.t - 1 : Infinity, zones };
        };
        // Post 48 m after the respawn (index 212 vs 200, 4 m each): 100 m past it at 60 m/s after 148 / 60 s.
        const within = (value, expected) => value >= expected - 1e-6 && value <= expected + 2 * dt + 1e-6;
        const fast = scenario(212, 200, 60);
        const fastExpected = ((212 - 200) * 4 + FLAG_TUNING.POST_LINGER_M) / 60;
        assert.ok(within(fast.off, fastExpected), `100 m past at ${hz} Hz (${fast.off} vs ${fastExpected})`);
        assert.equal(fast.zones.postCount, 0, 'the post is stowed with the flag');
        // At 20 m/s that would take 7.4 s: the 6 s cap wins.
        const slow = scenario(212, 200, 20);
        assert.ok(within(slow.off, FLAG_TUNING.PLAYER_LINGER_S), `6 s cap at ${hz} Hz (${slow.off})`);
        // The post 20 m behind the respawn point: the car is already past it.
        const behind = scenario(195, 200, 20);
        assert.ok(behind.off <= dt + 1e-9, `a post behind the respawn clears at the release at ${hz} Hz (${behind.off})`);
    }
});

check('a real recovery in memory (Monza, forced off at full lock): Game\'s post, on while recovering, the linger rule after', () => {
    const data = JSON.parse(readFileSync(new URL('../../public/game-tracks/monza.json', import.meta.url), 'utf8'));
    const sim = createSimFromData(data);
    const posts = marshalPostsFor(sim.track);
    const zones = createFlagZones(sim.track, posts);
    const cache = new WeakMap();
    const ctx = { sim: readOnly(sim, cache), race: null, attackGap: null };
    const input = { steer: 0, throttle: 0, brake: 0 };
    resetAutopilotDriver(sim);
    let forcing = false;
    let accumulator = 0;
    let tick = 0;
    let recoveries = 0;
    let wasRecovering = false;
    let release = null;
    const dt = 1 / 60;
    for (let frame = 0; frame < 60 * 60; frame++) {
        accumulator += dt;
        while (accumulator >= FIXED_DT) {
            if (tick === 3000) forcing = true;
            if (forcing && sim.recovering) forcing = false;
            if (forcing) {
                input.steer = 1;
                input.throttle = 1;
                input.brake = 0;
            } else {
                driveAutopilot(sim, input);
            }
            sim.tick(input);
            tick++;
            accumulator -= FIXED_DT;
        }
        zones.step(dt, ctx);
        if (sim.recovering && !wasRecovering) {
            recoveries++;
            assert.equal(zones.playerPost, posts.indexOf(legacyPost(posts, sim.track, sim.safeState.index)), 'Game\'s old rule');
            release = { post: zones.playerPost, respawn: sim.trackIndexHint };
        }
        if (sim.recovering) {
            assert.equal(zones.yellow, 1);
            assert.equal(zones.posts[0], zones.playerPost);
        }
        if (!sim.recovering && wasRecovering) {
            const postMeters = posts[release.post].index * (sim.track.length / sim.track.count);
            let past = sim.lastProgress * sim.track.length - postMeters;
            if (past > sim.track.length / 2) past -= sim.track.length;
            if (past < -sim.track.length / 2) past += sim.track.length;
            release.past = past;
            release.frame = frame;
            assert.equal(zones.yellow, past > 0 ? 0 : 1, `released ${past.toFixed(1)} m from the post`);
        }
        if (release?.frame !== undefined && release.cleared === undefined && zones.yellow === 0 && !sim.recovering) {
            release.cleared = (frame - release.frame) * dt;
        }
        wasRecovering = sim.recovering;
    }
    assert.ok(recoveries >= 1, 'the car was recovered');
    assert.ok(release.cleared !== undefined && release.cleared <= FLAG_TUNING.PLAYER_LINGER_S + dt, `cleared ${release.cleared} s after the release`);
});

// ── Blue, attack, onset ──────────────────────────────────────────────────

check('blue: a lapping car close behind (across the line too), with hysteresis; never when not lapping, finished, recovering or after the flag', () => {
    // A car a lap up in race distance, `lapperMeters` round the lap.
    const setup = (playerMeters, lapperMeters, speed) => {
        const player = stubSim(playerMeters);
        const lapper = stubSim(lapperMeters, { state: { vForward: speed } });
        const race = stubRace(player, [lapper]);
        race.entries[1].laps = race.playerLaps.laps + 1;
        return { zones: createFlagZones(TRACK, POSTS), ctx: { sim: player, race, attackGap: null }, player, lapper, entry: race.entries[1] };
    };
    const hold = FLAG_TUNING.BLUE_MIN_ON_S;
    let s = setup(1000, 955, 50);
    run(s.zones, s.ctx, 0.1, 60);
    assert.equal(s.zones.blue, 1, '45 m behind at 50 m/s: within max(40, 50)');
    run(s.zones, s.ctx, hold + 0.1, 60); // past the minimum on-time
    s.lapper.lastProgress = progressAt(930); // 70 m behind: past the on distance, within the off one (max(60, 75))
    run(s.zones, s.ctx, 0.1, 60);
    assert.equal(s.zones.blue, 1, 'hysteresis');
    s.lapper.lastProgress = progressAt(920); // 80 m
    run(s.zones, s.ctx, 0.1, 60);
    assert.equal(s.zones.blue, 0, 'beyond 1.5 s');
    s.lapper.lastProgress = progressAt(952); // 48 m: back on
    run(s.zones, s.ctx, 0.1, 60);
    assert.equal(s.zones.blue, 1);
    s.lapper.lastProgress = progressAt(920); // dropped back at once
    run(s.zones, s.ctx, hold - 0.3, 60);
    assert.equal(s.zones.blue, 1, 'held for the minimum on-time after its onset');
    run(s.zones, s.ctx, 0.3, 60);
    assert.equal(s.zones.blue, 0, 'then the off distance applies');
    s.lapper.lastProgress = progressAt(955);
    run(s.zones, s.ctx, hold + 0.1, 60);
    assert.equal(s.zones.blue, 1);
    s.lapper.lastProgress = progressAt(1000 + FLAG_TUNING.BLUE_PASSED_M - 1); // alongside, nose just ahead
    run(s.zones, s.ctx, 0.1, 60);
    assert.equal(s.zones.blue, 1, 'alongside or under a car length past: still blue');
    s.lapper.lastProgress = progressAt(1000 + FLAG_TUNING.BLUE_PASSED_M + 4);
    run(s.zones, s.ctx, 0.1, 60);
    assert.equal(s.zones.blue, 0, 'passed');
    run(s.zones, s.ctx, 0.5, 60);
    assert.equal(s.zones.blue, 0, 'a car ahead never turns blue on');
    s.lapper.lastProgress = progressAt(1000 + FLAG_TUNING.BLUE_PASSED_M - 3); // the player draws alongside again
    run(s.zones, s.ctx, 0.5, 60);
    assert.equal(s.zones.blue, 0, 'alongside with its nose ahead: blue needs the car physically behind to come on');

    s = setup(1000, 945, 50);
    run(s.zones, s.ctx, 0.1, 60);
    assert.equal(s.zones.blue, 0, '55 m behind at 50 m/s: not yet');

    // Across the line: the player just past it, the lapper 60 m behind on its previous lap count.
    const player = stubSim(20);
    const lapper = stubSim(3960, { state: { vForward: 70 } });
    const race = stubRace(player, [lapper]);
    race.playerLaps.laps = 2;
    race.entries[1].laps = 2; // covered 2.99 vs 2.005: lapping
    const zones = createFlagZones(TRACK, POSTS);
    zones.step(1 / 60, { sim: player, race, attackGap: null });
    assert.equal(zones.blue, 1, 'lapping across the line');
    race.entries[1].laps = 1; // same lap: racing, not lapping
    zones.reset();
    zones.step(1 / 60, { sim: player, race, attackGap: null });
    assert.equal(zones.blue, FLAG_TUNING.BLUE_FOR_ANY_CLOSING ? 1 : 0, 'a car on the same lap is racing');

    for (const exclusion of ['finished', 'recovering', 'flagged']) {
        const e = setup(1000, 960, 50);
        if (exclusion === 'finished') e.entry.finishTick = 1000;
        if (exclusion === 'recovering') Object.assign(e.lapper, { recovering: true, trackIndexHint: 240 });
        if (exclusion === 'flagged') e.ctx.race.result = { position: 1 };
        run(e.zones, e.ctx, 0.2, 60);
        assert.equal(e.zones.blue, 0, exclusion);
    }
});

check('blue never flickers: a lapper alongside wobbling ±0.6 m is one onset; any wobble keeps onsets ≥ BLUE_MIN_ON_S apart (30/60/144 Hz)', () => {
    const hold = FLAG_TUNING.BLUE_MIN_ON_S;
    const wobble = (hz, amplitude, frequency, seconds) => {
        const player = stubSim(1000);
        const lapper = stubSim(1000, { state: { vForward: 62 } });
        const race = stubRace(player, [lapper]);
        race.entries[1].laps = race.playerLaps.laps + 1;
        const zones = createFlagZones(TRACK, POSTS);
        const ctx = { sim: player, race, attackGap: null };
        const onsets = [];
        let toggles = 0;
        let prev = 0;
        let onset = zones.onset;
        const dt = 1 / hz;
        for (let frame = 0; frame < Math.round(seconds * hz); frame++) {
            const t = frame * dt;
            // Side by side through a corner: the reference points swap order
            // with every nudge and line change (the review's blue-jitter case).
            lapper.lastProgress = progressAt(1000 - amplitude * Math.sin(2 * Math.PI * frequency * t) + 1e-3);
            zones.step(dt, ctx);
            if (zones.blue !== prev) toggles++;
            prev = zones.blue;
            if (zones.onset !== onset) {
                onset = zones.onset;
                onsets.push(t + dt);
            }
        }
        return { onsets, toggles };
    };
    for (const hz of RATES) {
        const small = wobble(hz, 0.6, 6, 3);
        assert.equal(small.onsets.length, 1, `±0.6 m at 6 Hz, ${hz} Hz frames: ${small.onsets.length} onsets`);
        assert.equal(small.toggles, 1, `on once and steady (${small.toggles} toggles)`);
        const big = wobble(hz, 9, 4, 6); // swings past the car-length margin both ways
        assert.ok(big.onsets.length >= 2, `the big wobble re-arms (${big.onsets.length})`);
        for (let i = 1; i < big.onsets.length; i++) {
            const gap = big.onsets[i] - big.onsets[i - 1];
            assert.ok(gap >= hold - 1e-9, `onsets ${gap.toFixed(3)} s apart at ${hz} Hz: under 3 Hz needs ≥ ${hold}`);
        }
    }
});

check('blue: the ghost race rival is never read (it is not a race entry)', () => {
    const player = stubSim(1000);
    const race = stubRace(player, [stubSim(2000)]);
    const trap = new Proxy({}, { get: () => { throw new Error('the ghost rival was read'); } });
    const zones = createFlagZones(TRACK, POSTS);
    run(zones, { sim: player, race, attackGap: null, rival: trap, raceRival: trap }, 0.5, 60);
    assert.equal(zones.blue, 0);
});

check('attackBehind: Game\'s gap ≤ 0.6 s in a race, nothing solo or after the flag', () => {
    const player = stubSim(1000);
    const race = stubRace(player, []);
    const zones = createFlagZones(TRACK, POSTS);
    const at = (gap, r = race) => {
        zones.step(1 / 60, { sim: player, race: r, attackGap: gap });
        return zones.attackBehind;
    };
    assert.equal(at(0.5), 1);
    assert.equal(at(FLAG_TUNING.ATTACK_GAP_S), 1);
    assert.equal(at(0.61), 0);
    assert.equal(at(null), 0);
    assert.equal(at(Number.NaN), 0);
    assert.equal(at(0.3, null), 0, 'solo');
    assert.equal(at(0.3, { ...race, result: { position: 2 } }), 0, 'after the flag');
});

check('onset: one per rising yellow or blue, never while steady, never back after reset', () => {
    const player = stubSim(1000);
    const bot = stubSim(1100);
    const lapper = stubSim(960, { state: { vForward: 50 } });
    const race = stubRace(player, [bot, lapper]);
    race.entries[2].laps = 2;
    const zones = createFlagZones(TRACK, POSTS);
    const ctx = { sim: player, race, attackGap: null };
    lapper.lastProgress = progressAt(1500); // far: no blue yet (it is ahead)
    run(zones, ctx, 0.5, 60);
    assert.equal(zones.onset, 0);
    bot.offSurface = 'grass';
    run(zones, ctx, 1, 60);
    assert.equal(zones.onset, 1, 'yellow on');
    lapper.lastProgress = progressAt(960);
    run(zones, ctx, 1, 60);
    assert.equal(zones.onset, 2, 'blue on while yellow');
    assert.equal(zones.yellow + zones.blue, 2);
    zones.reset();
    assert.equal(zones.onset, 2);
    run(zones, ctx, 1, 60);
    // Blue comes back in the first frame, yellow after its debounce: two onsets.
    assert.equal(zones.onset, 4, 'on again after the reset');
});

// ── The Game-side post wiring INT gets (plan §6 row 17) ─────────────────

/**
 * The snippet handed to INT, run on stand-ins of decor.js's posts: posts
 * named by flagZones wave; their panels light at 3 once per change; posts
 * no longer named are stowed (1.25) and dark. Game keeps the set it lit.
 */
function makeGameSide(marshalPosts) {
    const game = { effectTime: 0, flagPostSerial: -1, litPosts: new Int32Array(3), litPostCount: 0, marshalPosts };
    game.syncPosts = (zones) => {
        if (zones.postSerial !== game.flagPostSerial) {
            game.flagPostSerial = zones.postSerial;
            for (let q = 0; q < game.litPostCount; q++) {
                const index = game.litPosts[q];
                if (!zones.hasPost(index)) {
                    const post = game.marshalPosts[index];
                    post.pivot.rotation.z = 1.25; // прибран
                    post.panel.emissiveIntensity = 0;
                }
            }
            for (let q = 0; q < zones.postCount; q++) {
                game.marshalPosts[zones.posts[q]].panel.emissiveIntensity = 3;
            }
            game.litPosts.set(zones.posts);
            game.litPostCount = zones.postCount;
        }
        const wave = 0.15 + Math.sin(game.effectTime * 7) * 0.45;
        for (let q = 0; q < zones.postCount; q++) {
            game.marshalPosts[zones.posts[q]].pivot.rotation.z = wave;
        }
    };
    return game;
}

check('the Game-side post wiring: named posts wave and glow, dropped ones stow and go dark, a reset stows everything', () => {
    const posts = POSTS.map((post) => ({ index: post.index, pivot: { rotation: { z: 1.25 } }, panel: { emissiveIntensity: 0 } }));
    const zones = createFlagZones(TRACK, posts);
    const game = makeGameSide(posts);
    const player = stubSim(300);
    const bot = stubSim(500);
    const ctx = { sim: player, race: stubRace(player, [bot]), attackGap: null };
    const frame = (seconds) => {
        for (let i = 0; i < Math.round(seconds * 60); i++) {
            game.effectTime += 1 / 60;
            zones.step(1 / 60, ctx);
            game.syncPosts(zones);
        }
    };
    const state = () => posts.map((post) => [post.panel.emissiveIntensity, post.pivot.rotation.z === 1.25 ? 'stowed' : 'waving']);
    frame(0.5);
    assert.deepEqual(state(), [[0, 'stowed'], [0, 'stowed'], [0, 'stowed'], [0, 'stowed']]);
    bot.offSurface = 'grass';
    frame(1);
    assert.deepEqual(state(), [[3, 'waving'], [0, 'stowed'], [0, 'stowed'], [0, 'stowed']]);
    // The player is recovered too (respawned at 280 m, its safe point next to post 950).
    Object.assign(player, { recovering: true, trackIndexHint: 70, safeState: { index: 940 } });
    frame(0.5);
    assert.deepEqual(state(), [[3, 'waving'], [0, 'stowed'], [0, 'stowed'], [3, 'waving']]);
    bot.offSurface = null;
    frame(2);
    assert.deepEqual(state()[0], [0, 'stowed'], 'the bot zone ended 1.5 s ago');
    zones.reset();
    frame(0.1);
    // The player is still being recovered: the next step names its post again.
    assert.deepEqual(state(), [[0, 'stowed'], [0, 'stowed'], [0, 'stowed'], [3, 'waving']]);
    player.recovering = false;
    player.lastProgress = progressAt(3900); // well past post 950: released past it
    frame(0.1);
    assert.deepEqual(state(), [[0, 'stowed'], [0, 'stowed'], [0, 'stowed'], [0, 'stowed']]);
});

// ── A race in memory with every bot mistake forced big ───────────────────

/**
 * The forced race's track (LB-A25, W3b RACE, 13.11.2026): the first in this
 * fixed order (Red Bull Ring, then index.json's) whose forced big mistakes
 * put a bot off the asphalt ahead of the player. On the W3b line many forced
 * mistakes stay on the asphalt (Red Bull Ring: 0 onsets), so the race is
 * searched, not assumed; every track tried runs the oracle's frame-by-frame
 * checks, and the chosen one is printed.
 */
const FORCED_RACE_TRACKS = [
    'red_bull_ring',
    ...JSON.parse(readFileSync(new URL('../../public/game-tracks/index.json', import.meta.url), 'utf8'))
        .map((track) => track.slug)
        .filter((slug) => slug !== 'red_bull_ring'),
];

check('race in memory (every bot mistake forced big, the first track whose forced mistakes leave the asphalt ahead of the player): the zones agree with an oracle frame by frame', () => {
    let chosen = null;
    const tried = [];
    for (const slug of FORCED_RACE_TRACKS) {
        const run = forcedMistakeRace(slug);
        tried.push(`${slug} ${run.botOnsets}`);
        if (run.botOnsets >= 1 && run.yellowFrames > 60) {
            chosen = { slug, ...run };
            break;
        }
    }
    assert.ok(chosen, `precondition lost: no track's forced mistakes put a bot off ahead of the player (onsets: ${tried.join(', ')})`);
    console.log(`  race (${chosen.slug}; tried ${tried.join(', ')}): ${chosen.botOnsets} bot yellow onsets, ${chosen.yellowFrames} yellow frames, ${chosen.shortTrips} off-track trips under 0.4 s debounced`);
});

/** One in-memory race on `slug` with every bot mistake forced big, checked frame by frame against the oracle. */
function forcedMistakeRace(slug) {
    const data = JSON.parse(readFileSync(new URL(`../../public/game-tracks/${slug}.json`, import.meta.url), 'utf8'));
    const sim = createSimFromData(data);
    const race = createRace(sim);
    // The forced MISTAKE_BIG: every braking-zone roll (race.js updateMistake)
    // says "mistake" and then "big". Test-side setup of the in-memory race.
    race.mistakeRand = () => 0;
    const posts = marshalPostsFor(sim.track);
    const zones = createFlagZones(sim.track, posts);
    const cache = new WeakMap();
    const ctx = { sim: readOnly(sim, cache), race: readOnly(race, cache), attackGap: null };
    const input = { steer: 0, throttle: 0, brake: 0 };
    const options = { pace: 1, others: race.opponents.map((opp) => opp.sim) };
    resetAutopilotDriver(sim);

    const length = sim.track.length;
    const count = sim.track.count;
    const where = (s) => (s.recovering && typeof s.trackIndexHint === 'number' ? s.trackIndexHint / count : s.lastProgress);
    const signed = (a, b) => {
        let d = a - b;
        if (d <= -0.5) d += 1;
        else if (d > 0.5) d -= 1;
        return d * length;
    };
    const oracle = race.opponents.map(() => ({ off: 0, ended: -Infinity, incident: false, pos: 0 }));
    const dt = 1 / 60;
    let accumulator = 0;
    let now = 0;
    let botOnsets = 0;
    let shortTrips = 0;
    let yellowFrames = 0;
    let prevYellow = 0;
    for (let frame = 0; frame < 330 * 60 && race.result === null; frame++) {
        accumulator += dt;
        while (accumulator >= FIXED_DT) {
            driveAutopilot(sim, input, options);
            stepRace(race, input);
            accumulator -= FIXED_DT;
        }
        now += dt;
        zones.step(dt, ctx);

        const me = where(sim);
        let mustYellow = false;
        let mayYellow = zones.playerPost >= 0 || sim.recovering;
        race.opponents.forEach((opp, k) => {
            const o = oracle[k];
            const surface = opp.sim.offSurface;
            const offNow = surface === 'grass' || surface === 'gravel';
            if (!offNow && o.off > 0 && o.off < FLAG_TUNING.BOT_OFF_DEBOUNCE_S - 1e-9 && !opp.sim.recovering) shortTrips++;
            o.off = offNow ? o.off + dt : 0;
            const incident = opp.sim.recovering || o.off >= FLAG_TUNING.BOT_OFF_DEBOUNCE_S - 1e-9;
            if (incident) o.pos = where(opp.sim);
            if (o.incident && !incident) o.ended = now;
            o.incident = incident;
            const ahead = signed(where(opp.sim), me);
            if (incident && ahead >= 0 && ahead <= FLAG_TUNING.YELLOW_LOOKAHEAD_M) mustYellow = true;
            if (incident || now - o.ended < FLAG_TUNING.ZONE_LINGER_S + 2 * dt) mayYellow = true;
        });
        if (mustYellow) assert.equal(zones.yellow, 1, `an incident 0..350 m ahead at ${now.toFixed(2)} s`);
        if (zones.yellow === 1) {
            yellowFrames++;
            assert.ok(mayYellow, `a yellow without an incident at ${now.toFixed(2)} s`);
        }
        for (let q = 0; q < zones.postCount; q++) {
            const post = zones.posts[q];
            if (post === zones.playerPost) continue;
            const postAt = posts[post].index / count;
            const near = oracle.some((o) => {
                const back = signed(o.pos, postAt);
                return back >= -1e-6 && back <= FLAG_TUNING.POST_RANGE_M + 1e-6;
            });
            assert.ok(near, `post ${post} waves with no incident up to 400 m after it`);
        }
        if (zones.yellow === 1 && prevYellow === 0 && zones.playerPost < 0) botOnsets++;
        prevYellow = zones.yellow;
    }
    return { botOnsets, yellowFrames, shortTrips };
}

// ── Cost ─────────────────────────────────────────────────────────────────

/** A 6-car race stand-in with three live incidents and a lapping car. */
function busyField() {
    const player = stubSim(1000);
    const bots = [
        stubSim(1100, { offSurface: 'grass' }),
        stubSim(1200, { recovering: true, trackIndexHint: 300 }),
        stubSim(1250, { offSurface: 'gravel' }),
        stubSim(960, { state: { vForward: 50 } }),
        stubSim(2500),
    ];
    const race = stubRace(player, bots);
    race.entries[4].laps = 2;
    return { sim: player, race, attackGap: 0.4 };
}

check('about a microsecond a frame (6 cars, three incidents, a lapping car)', () => {
    const zones = createFlagZones(TRACK, POSTS);
    const ctx = busyField();
    for (let i = 0; i < 20000; i++) zones.step(1 / 60, ctx);
    const frames = 200000;
    const start = process.hrtime.bigint();
    for (let i = 0; i < frames; i++) zones.step(1 / 60, ctx);
    const perFrame = Number(process.hrtime.bigint() - start) / frames / 1000;
    assert.equal(zones.yellow, 1);
    assert.equal(zones.blue, 1);
    console.log(`  step(): ${perFrame.toFixed(3)} µs a frame`);
    // A regression guard, not a benchmark: the machine may be busy (Blender builds).
    assert.ok(perFrame < 10, `step() takes ${perFrame.toFixed(2)} µs (budget about 1; 10 fails)`);
});

function probeZones(leak) {
    const zones = createFlagZones(TRACK, POSTS);
    const ctx = busyField();
    const bot = ctx.race.entries[1].sim;
    const kept = new Array(64).fill(null);
    return (i) => {
        bot.offSurface = i % 240 < 120 ? 'grass' : null;
        ctx.attackGap = i % 90 < 45 ? 0.4 : null;
        if (i % 1000 === 0) zones.reset();
        zones.step(1 / 60, ctx);
        if (leak) kept[i & 63] = { i };
    };
}

{
    const self = fileURLToPath(import.meta.url);
    const clean = probeAllocations(self, 'clean');
    const leak = probeAllocations(self, 'leak');
    console.log(`  allocation: ${clean.toFixed(2)} B/frame (the leak control sees ${leak.toFixed(0)})`);
    check('step() allocates nothing per frame on TurboFan', () => {
        assert.ok(leak >= 24, `the probe sees one small object per call (${leak.toFixed(1)} B)`);
        assert.ok(clean < 4, `step() allocates ${clean.toFixed(1)} B/frame`);
    });
}

console.log(`Flag zones: ${checks} checks pass.`);
