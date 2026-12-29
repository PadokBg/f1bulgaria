/**
 * Селфтест на гласа на радиото (resources/js/game/radioVoice.js) с фалшив
 * плейър и fetch: случаен инженер за състезание (различен от предишния),
 * ред на клиповете, къса опашка, приоритет на наказанията, пропускане на
 * остарели съобщения и тихо текстово радио без клипове. W4.15: липсващ клип
 * се съобщава веднъж (onMissingClip), а неуспешно теглене се опитва пак, но
 * не по-рано от 30 s; успешното остава в кеша.
 *
 *   node scripts/game/radio-voice-selftest.mjs
 */

import { createRadioVoice } from '../../resources/js/game/radioVoice.js';

const fail = (message) => {
    console.error(`СЕЛФТЕСТ (радио глас): ${message}`);
    process.exit(1);
};

const clipsFor = (voice) =>
    Object.fromEntries(
        ['a', 'b', 'c', 'd', 'penalty'].map((id) => [id, { file: `${voice}/${id}.mp3`, hash: `hash-${voice}-${id}-123` }])
    );

const MANIFEST = {
    version: 1,
    voices: {
        daniel: { id: 'v-daniel', clips: clipsFor('daniel') },
        adam: { id: 'v-adam', clips: clipsFor('adam') },
    },
};

function harness({ manifest = MANIFEST, playMs = 5, randoms = [0] } = {}) {
    let clock = 0;
    let draw = 0;
    const played = [];
    const fetched = [];

    const fetchImpl = async (url) => {
        fetched.push(url);
        if (url.endsWith('manifest.json')) {
            return manifest ? { ok: true, json: async () => manifest } : { ok: false };
        }
        const key = url.replace('/radio/', '').split('.mp3')[0];
        return { ok: true, arrayBuffer: async () => new TextEncoder().encode(key).buffer };
    };

    const player = {
        async decodeClip(data) {
            return { key: new TextDecoder().decode(data) };
        },
        async playRadio(buffer) {
            played.push(buffer.key);
            clock += playMs;
            await new Promise((resolve) => setTimeout(resolve, 1));
        },
    };

    const voice = createRadioVoice(player, {
        fetch: fetchImpl,
        baseUrl: '/radio/',
        now: () => clock,
        random: () => randoms[draw++ % randoms.length],
    });

    return { voice, played, fetched };
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Waits for the fake player instead of a fixed window: every clip awaits a
 * 1 ms timer, which Windows resolves at ~15 ms and a loaded machine (a
 * Blender export, the PHP suite) much later, so a fixed 50 ms failed the
 * ordering cases under load. `done` says what must have played; the cap only
 * bounds a real failure. The 50 ms floor and the short grace after `done`
 * give a clip that must NOT play its chance to show up.
 *
 * @param {() => boolean} [done]
 */
const settle = async (done = () => true) => {
    const deadline = Date.now() + 5000;
    await sleep(50);
    while (!done() && Date.now() < deadline) {
        await sleep(5);
    }
    await sleep(20);
};

/**
 * W4.15: a server and a player whose failures each case sets. `down` holds
 * URL parts that fail (a 404, or with `throws` a network error), `bad` the
 * clip keys that do not decode (null, or with `badThrows` a throw). Every
 * request is kept, so a case can count the requests per URL, and so is every
 * line onMissingClip reports. The clock moves only by `playMs` per clip.
 *
 * @param {{playMs?: number}} [options]
 */
function flaky({ playMs = 5 } = {}) {
    const state = { clock: 0, down: new Set(), throws: false, bad: new Set(), badThrows: false, requests: [], missing: [], played: [] };
    const fetchImpl = async (url) => {
        state.requests.push(url);
        if ([...state.down].some((part) => url.includes(part))) {
            if (state.throws) {
                throw new TypeError('Failed to fetch');
            }
            return { ok: false, status: 404 };
        }
        if (url.endsWith('manifest.json')) {
            return { ok: true, json: async () => MANIFEST };
        }
        const key = url.replace('/radio/', '').split('.mp3')[0];
        return { ok: true, arrayBuffer: async () => new TextEncoder().encode(key).buffer };
    };
    const player = {
        async decodeClip(data) {
            const key = new TextDecoder().decode(data);
            if (state.bad.has(key)) {
                if (state.badThrows) {
                    throw new Error('EncodingError: undecodable');
                }
                return null;
            }
            return { key, duration: 0.5 };
        },
        async playRadio(buffer) {
            state.played.push(buffer.key);
            state.clock += playMs;
        },
    };
    const voice = createRadioVoice(player, {
        fetch: fetchImpl,
        baseUrl: '/radio/',
        now: () => state.clock,
        random: () => 0,
        onMissingClip: (line) => state.missing.push(line),
    });
    const requestsFor = (part) => state.requests.filter((url) => url.includes(part)).length;

    return { voice, state, requestsFor };
}

// 1. Инженерът се избира при старта; клиповете му звучат по ред.
{
    const { voice, played, fetched } = harness({ randoms: [0.99] });
    await voice.startRace();
    const engineer = voice.voice();
    if (!['daniel', 'adam'].includes(engineer)) fail(`няма избран инженер: ${engineer}`);
    voice.say(['a', 'b']);
    voice.say(['c']);
    await settle(() => played.length >= 3);
    const expected = ['a', 'b', 'c'].map((id) => `${engineer}/${id}`).join(',');
    if (played.join(',') !== expected) fail(`редът е ${played.join(',')}, очаквано ${expected}`);
    if (fetched.some((url) => url.includes('.mp3') && !url.includes(`/${engineer}/`))) fail('изтеглени са клипове на друг инженер');
}

// 2. Следващото състезание е с различен инженер, когато има избор.
{
    const { voice } = harness({ randoms: [0, 0, 0] });
    await voice.startRace();
    const first = voice.voice();
    await voice.startRace();
    if (voice.voice() === first) fail(`същият инженер (${first}) две състезания поред`);
}

// 3. Препълнената опашка изхвърля най-старото чакащо, не текущото.
{
    const { voice, played } = harness();
    await voice.startRace();
    const v = voice.voice();
    voice.say(['a']); // тръгва веднага
    voice.say(['b']);
    voice.say(['c']);
    voice.say(['d']); // b отпада
    await settle(() => played.length >= 3);
    if (played.join(',') !== `${v}/a,${v}/c,${v}/d`) fail(`при препълване звучи ${played.join(',')}`);
}

// 4. Наказанието минава преди чакащите и не отпада при препълване.
{
    const { voice, played } = harness();
    await voice.startRace();
    voice.say(['a']);
    voice.say(['b']);
    voice.say(['penalty'], true);
    voice.say(['c']);
    voice.say(['d']);
    await settle(() => played.length >= 2);
    if (!played[1]?.endsWith('/penalty')) fail(`наказанието не е веднага след текущото: ${played.join(',')}`);
}

// 5. Остаряло съобщение (чакало над 2.5 s) не се казва.
{
    const { voice, played } = harness({ playMs: 3000 });
    await voice.startRace();
    voice.say(['a']); // трае 3 s по фалшивия часовник
    voice.say(['b']); // докато a свири, b остарява
    await settle(() => played.length >= 1);
    if (played.length !== 1) fail(`остаряло съобщение прозвуча: ${played.join(',')}`);
}

// 6. Без manifest (клиповете не са генерирани) радиото мълчи без грешка.
{
    const { voice, played } = harness({ manifest: null });
    await voice.startRace();
    voice.say(['a']);
    await settle();
    if (played.length !== 0 || voice.available()) fail('без manifest гласът не бива да звучи');
}

// 7. Изключеният глас не звучи и чисти опашката.
{
    const { voice, played } = harness();
    await voice.startRace();
    voice.setEnabled(false);
    voice.say(['a']);
    await settle();
    if (played.length !== 0 || voice.available()) fail('изключеният глас прозвуча');
}

// 8. speaking() (the wheel's РАДИО pill): false while a clip downloads or
// decodes, true while playRadio is pending, false after it ends. A suspended
// AudioContext never fires onended: the cap is the clip length + 0.38 s.
{
    let clock = 0;
    const held = { fetch: [], decode: [], play: [] };
    const hold = (list, value) => new Promise((resolve) => list.push(() => resolve(value)));
    const fetchImpl = async (url) => {
        if (url.endsWith('manifest.json')) {
            return { ok: true, json: async () => MANIFEST };
        }
        await hold(held.fetch);
        return { ok: true, arrayBuffer: async () => new ArrayBuffer(8) };
    };
    const player = {
        decodeClip: () => hold(held.decode, { duration: 1.5 }),
        playRadio: () => hold(held.play),
    };
    const voice = createRadioVoice(player, { fetch: fetchImpl, baseUrl: '/radio/', now: () => clock, random: () => 0 });
    const flush = () => new Promise((resolve) => setTimeout(resolve, 5));

    if (voice.speaking()) fail('speaking() преди първото съобщение');
    // Disabled at the start: the engineer is picked but no clips are
    // preloaded, so the first message goes through a download.
    voice.setEnabled(false);
    await voice.startRace();
    voice.setEnabled(true);
    voice.say(['a']);
    await flush();
    if (held.fetch.length !== 1) fail(`очаквах едно чакащо изтегляне, има ${held.fetch.length}`);
    if (voice.speaking()) fail('speaking() докато клипът се тегли');
    held.fetch.shift()();
    await flush();
    if (held.decode.length !== 1) fail('клипът не стигна до декодиране');
    if (voice.speaking()) fail('speaking() докато клипът се декодира');
    held.decode.shift()();
    await flush();
    if (held.play.length !== 1) fail('клипът не стигна до playRadio');
    if (!voice.speaking()) fail('speaking() е false, докато playRadio чака');
    clock += 1000;
    if (!voice.speaking()) fail('speaking() угасна по средата на клипа');
    held.play.shift()();
    await flush();
    if (voice.speaking()) fail('speaking() остана true след края на клипа');

    // A suspended context: playRadio never settles.
    voice.say(['a']); // already decoded: straight to playRadio
    await flush();
    if (held.play.length !== 1 || !voice.speaking()) fail('второто съобщение не свири');
    const start = clock;
    clock = start + 1500 + 370;
    if (!voice.speaking()) fail('таванът удари преди дължината на клипа + 0.38 s');
    clock = start + 1500 + 381;
    if (voice.speaking()) fail('speaking() остана true след тавана (спрял AudioContext)');
}

// 9. W2.3: Game passes the player as a getter (() => this.sound), because its
// sound is a stub until the lazy sound chunk arrives. Every clip goes to the
// player of that moment: the stub decodes nothing (null), so that message
// falls back (W4.15: onMissingClip, once) and the same clip is decoded again
// after the swap, not cached as missing. The stub never plays.
{
    let clock = 0;
    const played = [];
    const missing = [];
    const fetchImpl = async (url) => {
        if (url.endsWith('manifest.json')) {
            return { ok: true, json: async () => MANIFEST };
        }
        const key = url.replace('/radio/', '').split('.mp3')[0];
        return { ok: true, arrayBuffer: async () => new TextEncoder().encode(key).buffer };
    };
    const stub = {
        decodeClip: async () => null,
        playRadio: async () => fail('стъбът на звука не бива да пуска клипове'),
    };
    const real = {
        async decodeClip(data) {
            return { key: new TextDecoder().decode(data), duration: 0.5 };
        },
        async playRadio(buffer) {
            played.push(buffer.key);
            clock += 5;
        },
    };
    let current = stub;
    const voice = createRadioVoice(() => current, {
        fetch: fetchImpl,
        baseUrl: '/radio/',
        now: () => clock,
        random: () => 0,
        onMissingClip: (line) => missing.push(line),
    });
    await voice.startRace();
    const engineer = voice.voice();
    voice.say(['a']);
    await settle();
    if (played.length !== 0) fail(`преди смяната на звука прозвуча ${played.join(',')}`);
    if (missing.length !== 1) fail(`преди смяната на звука onMissingClip трябва да е викнат веднъж, викнат е ${missing.length} пъти`);
    current = real;
    voice.say(['a']);
    await settle(() => played.length >= 1);
    if (played.join(',') !== `${engineer}/a`) fail(`след смяната звучи ${played.join(',')}, очаквано ${engineer}/a`);
    if (missing.length !== 1) fail('след смяната клипът звучи и не бива да се съобщава като липсващ');
    // An object still works as before (the lab, the other cases above).
    if (typeof createRadioVoice(real, { fetch: fetchImpl }).say !== 'function') fail('обект като плейър вече не се приема');
}

// 10. W4.15 onMissingClip: a line that cannot play whole is reported once,
// with its own ids, priority and tag, and none of it plays (Game gives the
// beep and the RADIO light instead): a clip the manifest lacks, a clip whose
// fetch failed (a 404 in the race-start preload, still inside its 30 s), a
// clip that does not decode (twice in one line: still one report). A cached
// clip plays, is not fetched again and is never reported.
{
    const { voice, state, requestsFor } = flaky();
    state.down.add('/daniel/b.mp3');
    state.bad.add('daniel/c');
    await voice.startRace();
    if (voice.voice() !== 'daniel') fail(`очаквах инженер daniel, избран е ${voice.voice()}`);
    voice.say(['a'], false, 'info');
    await settle(() => state.played.length >= 1);
    voice.say(['a', 'nope'], true, 'bad');
    await settle(() => state.missing.length >= 1);
    voice.say(['b'], false, 'good');
    await settle(() => state.missing.length >= 2);
    voice.say(['c', 'c'], false, 'info');
    await settle(() => state.missing.length >= 3);
    voice.say(['a']);
    await settle(() => state.played.length >= 2);
    const expected = [
        { ids: ['a', 'nope'], priority: true, tag: 'bad' },
        { ids: ['b'], priority: false, tag: 'good' },
        { ids: ['c', 'c'], priority: false, tag: 'info' },
    ];
    if (JSON.stringify(state.missing) !== JSON.stringify(expected)) {
        fail(`onMissingClip: ${JSON.stringify(state.missing)}, очаквано ${JSON.stringify(expected)}`);
    }
    if (state.played.join(',') !== 'daniel/a,daniel/a') fail(`звучи ${state.played.join(',')}: ред с липсващ клип не звучи наполовина, кешираният звучи`);
    if (requestsFor('/daniel/b.mp3') !== 1) fail(`клипът b е теглен ${requestsFor('/daniel/b.mp3')} пъти в 30-те секунди след неуспеха`);
    if (requestsFor('/daniel/a.mp3') !== 1 || requestsFor('nope') !== 0) fail('кешираният клип се тегли пак или се тегли клип, който manifest-ът няма');
}

// 11. A failed clip is fetched again once 30 s have passed since its failed
// request, not before (a call inside the wait makes no request and does not
// restart it); a clip fetched at last stays cached.
{
    const { voice, state, requestsFor } = flaky();
    state.down.add('/daniel/b.mp3');
    await voice.startRace(); // the preload's request fails at 0 s
    state.down.clear(); // the server is back
    state.clock = 29999;
    voice.say(['b'], false, 'info');
    await settle(() => state.missing.length >= 1);
    if (requestsFor('/daniel/b.mp3') !== 1) fail(`клипът е теглен пак преди 30 s (${requestsFor('/daniel/b.mp3')} заявки)`);
    if (state.missing.length !== 1 || state.played.length !== 0) fail('преди 30 s клипът трябва да липсва');
    state.clock = 30000;
    voice.say(['b'], false, 'info');
    await settle(() => state.played.length >= 1);
    if (requestsFor('/daniel/b.mp3') !== 2) fail(`след 30 s клипът трябва да се изтегли пак (${requestsFor('/daniel/b.mp3')} заявки)`);
    if (state.played.join(',') !== 'daniel/b' || state.missing.length !== 1) fail(`след 30 s звучи ${state.played.join(',')}, липсващи ${state.missing.length}`);
    voice.say(['b']);
    await settle(() => state.played.length >= 2);
    if (requestsFor('/daniel/b.mp3') !== 2) fail('изтегленият клип трябва да остане в кеша');
}

// 12. A failed manifest is not kept either. available() stays false, so Game
// keeps its text-and-beep radio; a race inside the 30 s asks nobody; the
// first race after them asks again. A 404 and a network error both count,
// each failed request restarts the wait, and a loaded manifest stays.
{
    const { voice, state, requestsFor } = flaky();
    state.down.add('manifest.json');
    await voice.startRace(); // a 404 at 0 s
    if (voice.available() || voice.voice() !== null) fail('available() без manifest');
    state.clock = 10000;
    await voice.startRace();
    if (requestsFor('manifest.json') !== 1 || voice.available()) fail(`manifest-ът е поискан пак преди 30 s (${requestsFor('manifest.json')} заявки)`);
    state.clock = 30000;
    state.throws = true; // a network error this time
    await voice.startRace();
    if (requestsFor('manifest.json') !== 2 || voice.available()) fail(`след 30 s manifest-ът трябва да се поиска пак (${requestsFor('manifest.json')} заявки)`);
    state.down.clear();
    state.throws = false;
    state.clock = 59999; // the wait runs from the second failure, not the first
    await voice.startRace();
    if (requestsFor('manifest.json') !== 2) fail('вторият неуспех трябва да започне чакането отначало');
    state.clock = 60000;
    await voice.startRace();
    if (requestsFor('manifest.json') !== 3 || !voice.available()) fail(`manifest-ът трябва да се зареди (${requestsFor('manifest.json')} заявки)`);
    await voice.startRace();
    if (requestsFor('manifest.json') !== 3) fail('зареденият manifest трябва да остане в кеша');
    voice.say(['a']);
    await settle(() => state.played.length >= 1);
    if (!state.played[0]?.endsWith('/a') || state.missing.length !== 0) fail(`след късния manifest звучи ${state.played.join(',')}`);
}

// 13. A player whose decode throws counts as a failed decode: the line falls
// back, nothing is left unhandled, and the next line still plays.
{
    const { voice, state } = flaky();
    state.bad.add('daniel/a');
    state.badThrows = true;
    await voice.startRace();
    voice.say(['a'], false, 'bad');
    voice.say(['b'], false, 'info');
    await settle(() => state.played.length >= 1);
    if (state.missing.length !== 1 || state.missing[0].ids.join(',') !== 'a') fail(`хвърлящ декодер: ${JSON.stringify(state.missing)}`);
    if (state.played.join(',') !== 'daniel/b') fail(`след хвърлящия декодер звучи ${state.played.join(',')}`);
}

// 14. Only a line whose turn came is reported: one that went stale in the
// queue (behind a 3 s clip) or whose voice was switched off while it loaded
// is dropped unreported, as every dropped line before W4.15.
{
    const { voice, state } = flaky({ playMs: 3000 });
    await voice.startRace();
    voice.say(['a']);
    voice.say(['nope']); // 3 s old when its turn comes
    await settle(() => state.played.length >= 1);
    if (state.missing.length !== 0) fail(`остаряло съобщение е съобщено като липсващо: ${JSON.stringify(state.missing)}`);
    voice.say(['nope']);
    voice.setEnabled(false); // while the line loads
    await settle();
    if (state.missing.length !== 0) fail('съобщение на изключен глас е съобщено като липсващо');
}

console.log(
    'Радио глас: случаен инженер, ред, опашка, приоритет, остаряване, тихо радио, speaking(), плейър-getter, onMissingClip и повторни опити след 30 s — OK.'
);
