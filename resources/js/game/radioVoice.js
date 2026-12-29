/**
 * Гласът на радиото: клиповете от `php artisan game:generate-radio-voice`
 * (manifest.json + mp3 в public/game-audio/radio/{инженер}/) се теглят и се
 * пускат по ред през player.playRadio (sound.js — радио филтър).
 *
 * Всяко състезание има СВОЙ инженер: startRace() избира случаен глас,
 * различен от предишния (един отбор — един глас по радиото, но не винаги
 * същият). Изборът е чисто презентационен, затова е Math.random — не пипа
 * детерминизма на симулацията.
 *
 * Съобщенията са спешни: „Колев е точно зад теб" две секунди по-късно е
 * лъжа. Затова опашката е къса, старите съобщения се пропускат, а
 * наказанията минават най-отпред. Липсващ manifest (клиповете още не са
 * генерирани) → радиото остава само текстово, без грешка: available() е
 * false и играта дава сигнал. Съобщение, на което липсва клип (няма го в
 * manifest-а, не се изтегли или не се декодира), не звучи наполовина:
 * onMissingClip(line) се вика веднъж и играта дава сигнала и светлината
 * РАДИО вместо гласа.
 *
 * Неуспехите не се помнят: manifest или клип, който не се изтегли, се тегли
 * отново при следващото поискване, но не по-рано от RETRY_AFTER_MS след
 * неуспеха за същия URL — мъртва връзка не се удря при всяко съобщение.
 * Изтеглените и декодираните клипове остават в кеша.
 */

/** Колко съобщения чакат най-много; при препълване отпада най-старото. */
const MAX_QUEUE = 2;

/** Съобщение, чакало по-дълго от това, вече не е вярно — пропуска се. */
const MAX_AGE_MS = 2500;

/**
 * How long past a clip's own length speaking() may stay true (s): the
 * scheduling slack of a started source plus the display's 0.3 s linger.
 * playRadio resolves on the source's `onended`, which a suspended
 * AudioContext never fires, so the clip length caps the "speaking" state.
 */
const SPEAKING_SLACK = 0.08 + 0.3;

/** A decoded clip without a usable duration (s): the cap still ends it. */
const FALLBACK_CLIP_SECONDS = 3;

/**
 * A fetch that failed (the manifest or a clip) is tried again by a later
 * call, but not sooner than this after the failure (ms, per URL): a dead
 * link would otherwise be hit by every radio line.
 */
const RETRY_AFTER_MS = 30000;

/**
 * @typedef {{decodeClip: (data: ArrayBuffer) => Promise<object|null>,
 *            playRadio: (buffer: object) => Promise<void>}} RadioPlayer
 */

/**
 * One say() call as onMissingClip gets it: its clip ids, its priority and
 * the caller's own `tag`, untouched (Game passes the message's tone).
 *
 * @typedef {{ids: string[], priority: boolean, tag: *}} RadioLine
 */

/**
 * A lazy chunk of its own (step 7, W2.3): Game.js imports it with the first
 * race grid, never for solo laps. Game passes the player as a getter,
 * `() => this.sound`, because its sound is a stub until the sound chunk
 * arrives and is then replaced: every clip goes to the sound of that moment.
 * The stub decodes nothing (null), so a line asked for before the swap falls
 * back (onMissingClip) and its clips are decoded again next time, as without
 * an AudioContext.
 *
 * @param {RadioPlayer|(() => RadioPlayer)} player The sound, or a getter for it
 * @param {{fetch?: typeof fetch, baseUrl?: string, now?: () => number,
 *          random?: () => number, onMissingClip?: (line: RadioLine) => void}} [options]
 *   onMissingClip: called once for a line whose turn came but which cannot
 *   play whole (a clip without a manifest entry, a failed fetch or one still
 *   waiting for RETRY_AFTER_MS, a failed decode). The line is skipped whole,
 *   and Game gives its beep and the RADIO light instead. Lines dropped
 *   unplayed (stale, the queue overflowing, the voice switched off) are not
 *   reported.
 */
export function createRadioVoice(player, options = {}) {
    const currentPlayer = typeof player === 'function' ? player : () => player;
    const fetchImpl = options.fetch ?? ((...args) => fetch(...args));
    const baseUrl = options.baseUrl ?? '/game-audio/radio/';
    const now = options.now ?? (() => performance.now());
    const random = options.random ?? Math.random;
    const onMissingClip = options.onMissingClip ?? (() => {});

    let manifestPromise = null;
    let manifest = null;
    let voice = null; // ключът на инженера за текущото състезание
    const clipData = new Map(); // "инженер/id" → Promise<ArrayBuffer|null>, while pending or once fetched
    const decoded = new Map(); // "инженер/id" → AudioBuffer
    const failedAt = new Map(); // URL → now() of its last failed fetch
    const queue = [];
    let playing = false;
    let enabled = true;
    // One clip in player.playRadio right now; `playing` also covers the
    // downloads and decodes, which must not light the wheel's РАДИО pill.
    let clipPending = false;
    let speakingUntil = 0;

    /**
     * The body that `read` makes of the response, or null: a network error,
     * an HTTP error, an unreadable body, or no request at all while the
     * URL's last failure is younger than RETRY_AFTER_MS. Only a request that
     * was made and failed restarts that wait.
     *
     * @param {string} url
     * @param {(response: Response) => Promise<*>} read
     */
    const fetchOrNull = (url, read) =>
        now() - (failedAt.get(url) ?? -Infinity) < RETRY_AFTER_MS
            ? Promise.resolve(null)
            : fetchImpl(url)
                  .then((response) => (response.ok ? read(response) : null))
                  .catch(() => null)
                  .then((body) => {
                      if (body === null) {
                          failedAt.set(url, now());
                      }
                      return body;
                  });

    const loadManifest = () => {
        manifestPromise ??= fetchOrNull(`${baseUrl}manifest.json`, (response) =>
            response.json().then((json) => (json && typeof json.voices === 'object' && json.voices !== null ? json : null))
        ).then((loaded) => {
            // Kept only once loaded: a later call asks again.
            if (loaded === null) {
                manifestPromise = null;
            }
            manifest = loaded;
            return loaded;
        });

        return manifestPromise;
    };

    const voicesWithClips = () =>
        manifest === null
            ? []
            : Object.keys(manifest.voices).filter((key) => Object.keys(manifest.voices[key]?.clips ?? {}).length > 0);

    const loadClip = (voiceKey, id) => {
        const cacheKey = `${voiceKey}/${id}`;
        if (!clipData.has(cacheKey)) {
            clipData.set(
                cacheKey,
                loadManifest()
                    .then((loaded) => {
                        const clip = loaded?.voices?.[voiceKey]?.clips?.[id];
                        if (!clip) {
                            return null;
                        }
                        // Хешът в URL-а: регенериран клип не идва от стар кеш.
                        return fetchOrNull(`${baseUrl}${clip.file}?v=${String(clip.hash).slice(0, 8)}`, (response) =>
                            response.arrayBuffer()
                        );
                    })
                    .catch(() => null)
                    .then((data) => {
                        // Only a fetched clip stays: a missing entry or a failed fetch is asked for again next time.
                        if (data === null) {
                            clipData.delete(cacheKey);
                        }
                        return data;
                    })
            );
        }

        return clipData.get(cacheKey);
    };

    const bufferFor = async (voiceKey, id) => {
        const cacheKey = `${voiceKey}/${id}`;
        if (decoded.has(cacheKey)) {
            return decoded.get(cacheKey);
        }
        const data = await loadClip(voiceKey, id);
        if (!data) {
            return null;
        }
        // decodeAudioData отнема буфера — копие, за да може да се опита пак
        // (напр. преди звукът да е тръгнал, когато още няма AudioContext).
        let audio = null;
        try {
            audio = await currentPlayer().decodeClip(data.slice(0));
        } catch {
            // A player that throws is a failed decode too: the line falls back.
        }
        if (audio) {
            decoded.set(cacheKey, audio);
        }

        return audio;
    };

    const pump = async () => {
        if (playing) {
            return;
        }
        playing = true;
        try {
            while (queue.length > 0) {
                const item = queue.shift();
                if (!enabled || now() - item.at > MAX_AGE_MS) {
                    continue;
                }
                // Every clip of the line first: a message missing one does not play half of itself.
                const clips = await Promise.all(item.ids.map((id) => bufferFor(item.voice, id)));
                if (!enabled) {
                    continue;
                }
                if (clips.some((audio) => !audio)) {
                    onMissingClip({ ids: item.ids, priority: item.priority, tag: item.tag });
                    continue;
                }
                for (const audio of clips) {
                    if (!enabled) {
                        break;
                    }
                    const seconds = Number.isFinite(audio.duration) && audio.duration > 0 ? audio.duration : FALLBACK_CLIP_SECONDS;
                    speakingUntil = now() + (seconds + SPEAKING_SLACK) * 1000;
                    clipPending = true;
                    try {
                        await currentPlayer().playRadio(audio);
                    } finally {
                        clipPending = false;
                    }
                }
            }
        } finally {
            playing = false;
        }
    };

    return {
        /**
         * Ново състезание: случаен инженер (различен от предишния, ако има
         * избор) и предварително изтеглени негови клипове — първото
         * съобщение да не закъснее.
         */
        async startRace() {
            queue.length = 0;
            await loadManifest();
            const voices = voicesWithClips();
            if (voices.length === 0) {
                voice = null;
                return;
            }

            const candidates = voices.length > 1 ? voices.filter((key) => key !== voice) : voices;
            voice = candidates[Math.min(candidates.length - 1, Math.floor(random() * candidates.length))];

            if (enabled) {
                await Promise.all(Object.keys(manifest.voices[voice].clips).map((id) => loadClip(voice, id)));
            }
        },

        /** Кой инженер кара това състезание (null без клипове). */
        voice() {
            return voice;
        },

        /** Има ли глас за текущото състезание. */
        available() {
            return enabled && voice !== null;
        },

        /**
         * Whether a clip is being played right now (the wheel's РАДИО pill):
         * true while player.playRadio is pending, never while clips download
         * or decode, and never past the clip's length plus SPEAKING_SLACK,
         * so a suspended AudioContext cannot leave it on. Allocation-free:
         * Game polls it every frame.
         *
         * @returns {boolean}
         */
        speaking() {
            return clipPending && now() < speakingUntil;
        },

        /**
         * @param {string[]} ids Клиповете на съобщението, по ред
         * @param {boolean} [priority] Наказанията: най-отпред и не отпадат
         * @param {*} [tag] Returned untouched to onMissingClip (Game: the message's tone)
         */
        say(ids, priority = false, tag) {
            if (!enabled || voice === null || ids.length === 0) {
                return;
            }

            const item = { ids, priority, tag, voice, at: now() };
            if (priority) {
                const firstNormal = queue.findIndex((queued) => !queued.priority);
                queue.splice(firstNormal === -1 ? queue.length : firstNormal, 0, item);
            } else {
                queue.push(item);
            }

            while (queue.length > MAX_QUEUE) {
                const oldestNormal = queue.findIndex((queued) => !queued.priority);
                queue.splice(oldestNormal === -1 ? 0 : oldestNormal, 1);
            }

            void pump();
        },

        /** @param {boolean} value */
        setEnabled(value) {
            enabled = value;
            if (!value) {
                queue.length = 0;
            }
        },

        /** Чакащите съобщения са за старо състезание. */
        clear() {
            queue.length = 0;
        },
    };
}
