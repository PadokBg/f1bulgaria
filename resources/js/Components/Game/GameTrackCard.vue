<script setup>
/**
 * One track of the lobby's grid (step 7 W5.9–W5.11, H2): the button that
 * starts it. The page keeps the card's container around it (the track's
 * colours as CSS variables, the spinner, the board and its toggle), so the
 * root is the button itself: the page's prefetch listeners (@pointerenter,
 * @focus) fall through to it, and it keeps data-track-slug, which the page
 * queries. Its title is the Bulgarian name, with the official name small.
 *
 * The chips and the record line are the button's description: its label
 * names only the track, as before.
 */
import GameSeasonChip from '@/Components/Game/GameSeasonChip.vue';
import { bgKilometres, bgPlace } from '@/game/bgFormat.js';
import { computed } from 'vue';

const props = defineProps({
    // The catalogue's {slug, name, location, length, elevation}.
    track: { type: Object, required: true },
    // trackNames[slug], the short Bulgarian name.
    nameBg: { type: String, default: '' },
    // The card's place in the grid, from 0.
    index: { type: Number, default: 0 },
    // The catalogue outline's path, in a 100-unit box.
    outline: { type: String, default: '' },
    presetLabel: { type: String, default: '' },
    backdropLabel: { type: String, default: '' },
    loading: { type: Boolean, default: false },
    // The race-weekend track, or the off-season rotation's (weekTrackKind 'rotation').
    week: { type: Boolean, default: false },
    weekTrackKind: String,
    // Its seasonTracks entry, or null.
    season: Object,
    // lapRecords[slug]: {time, driver, year}, or null.
    lapRecord: Object,
    // No counted time on the track yet.
    free: { type: Boolean, default: false },
    // Nikola Tsolov races here this weekend (Formula 2): the week card only.
    tsolov: { type: Boolean, default: false },
});

defineEmits(['start']);

const title = computed(() => props.nameBg || props.track.name);
// Beside the official name, not on a line of its own: six circuits have one
// (bgFormat.js), and the cards of a row stay equally high.
const place = computed(() => bgPlace(props.track.slug));
const officialName = computed(() => (props.track.name && props.track.name !== title.value ? props.track.name : null));
</script>

<template>
    <button
        type="button"
        :disabled="loading"
        class="track-card-main w-full text-left disabled:cursor-wait"
        :data-track-slug="track.slug"
        :aria-label="`Карай на ${title}${place ? `, ${place}` : ''}`"
        :aria-describedby="`track-info-${track.slug}`"
        @click="$emit('start', track.slug)"
    >
        <div class="track-card-visual relative z-0 h-36 overflow-hidden border-b border-white/10">
            <div class="track-card-grid absolute inset-0 opacity-25" aria-hidden="true"></div>
            <div class="track-card-top absolute inset-x-4 top-3 z-10 flex items-center justify-between gap-2">
                <span class="font-display text-[11px] font-black tabular-nums tracking-[0.22em] text-white/35">
                    {{ String(index + 1).padStart(2, '0') }}
                </span>
                <div class="flex flex-wrap justify-end gap-1.5">
                    <span class="rounded-full border border-white/10 bg-black/25 px-2 py-0.5 text-[10px] font-bold uppercase tracking-wider text-white/70 backdrop-blur-sm">
                        {{ presetLabel }}
                    </span>
                    <span class="rounded-full border border-white/10 bg-black/25 px-2 py-0.5 text-[10px] font-bold uppercase tracking-wider text-white/70 backdrop-blur-sm">
                        {{ backdropLabel }}
                    </span>
                </div>
            </div>
            <svg viewBox="0 0 100 100" class="track-card-outline absolute bottom-1 right-3 h-32 w-32" aria-hidden="true">
                <path :d="outline" fill="none" stroke="rgba(0,0,0,.5)" stroke-width="7" stroke-linecap="round" stroke-linejoin="round" />
                <path :d="outline" fill="none" stroke="var(--track-accent)" stroke-width="2.8" stroke-linecap="round" stroke-linejoin="round" vector-effect="non-scaling-stroke" />
            </svg>
        </div>

        <div class="track-card-copy relative z-10 p-5">
            <div v-if="week" class="track-card-head mb-1.5 flex">
                <div class="inline-flex shrink-0 items-center gap-1 rounded-full bg-[#e10600] px-2 py-0.5 text-[10px] font-black uppercase tracking-wider text-white shadow-lg shadow-red-950/40">
                    <span class="h-1.5 w-1.5 rounded-full bg-white motion-safe:animate-pulse" aria-hidden="true"></span>
                    {{ weekTrackKind === 'rotation' ? 'Зимна купа' : 'Уикендът' }}
                </div>
            </div>
            <div class="track-card-name min-h-[3rem] text-lg font-bold leading-snug text-zinc-100 transition group-hover:text-white">
                {{ title }}
                <span v-if="officialName" class="track-card-official block text-[11px] font-semibold text-zinc-500">{{ officialName }}<template v-if="place"> · {{ place }}</template></span>
            </div>
            <div :id="`track-info-${track.slug}`" class="track-card-info">
                <div class="track-card-chips mt-2 flex flex-wrap gap-1.5">
                    <GameSeasonChip :season="season" />
                    <span v-if="free" class="inline-flex shrink-0 items-center rounded-full bg-emerald-500/15 px-2 py-0.5 text-[10px] font-bold text-emerald-300">№1 е свободно</span>
                    <span v-if="tsolov" class="inline-flex shrink-0 items-center rounded-full border border-white/10 px-2 py-0.5 text-[10px] font-bold text-zinc-300">Тук кара и Никола Цолов · Формула 2</span>
                </div>
                <div v-if="lapRecord" class="track-card-record mt-2 truncate text-[11px] text-zinc-400">
                    Реалният рекорд <span class="font-display font-bold tabular-nums text-zinc-200">{{ lapRecord.time }}</span> · {{ lapRecord.driver }} ({{ lapRecord.year }})
                </div>
            </div>
            <div class="track-card-meta mt-4 flex items-end justify-between gap-3">
                <!-- On a narrow card (two columns under 700 px) the second number goes to its own line whole. -->
                <div class="flex flex-wrap items-baseline gap-x-4">
                    <div class="flex items-baseline gap-1.5">
                        <span class="font-display text-2xl font-black tabular-nums" style="color: var(--track-accent)">
                            {{ bgKilometres(track.length) }}
                        </span>
                        <span class="text-[10px] font-bold uppercase tracking-wider text-zinc-500">км</span>
                    </div>
                    <div v-if="track.elevation > 3" class="flex items-baseline gap-1 whitespace-nowrap">
                        <span class="font-display text-base font-bold tabular-nums text-zinc-300">{{ Math.round(track.elevation) }}</span>
                        <span class="text-[10px] uppercase tracking-wider text-zinc-500">м денивелация</span>
                    </div>
                </div>
                <span class="track-card-arrow grid h-8 w-8 shrink-0 place-items-center rounded-full border border-white/10 bg-white/5 text-sm text-white/70 transition" aria-hidden="true">↗</span>
            </div>
        </div>
    </button>
</template>

<style scoped>
/* The card's inner rules (from the page, which keeps the .track-card
   container and its CSS variables): a scoped page rule does not reach a
   child component's elements. */
.track-card-visual {
    background:
        linear-gradient(to top, rgba(0, 0, 0, 0.58), transparent 65%),
        radial-gradient(circle at 76% 42%, var(--track-glow), transparent 52%);
}

/* The text has an opaque layer of its own under the clipped visual, so the
   outline cannot cover it on narrow laptop cards or a phone held sideways. */
.track-card-copy {
    background: linear-gradient(180deg, rgba(9, 9, 11, 0.34), rgba(9, 9, 11, 0.68));
}

.track-card-name {
    overflow-wrap: anywhere;
}

.track-card-grid {
    background-image:
        linear-gradient(rgba(255, 255, 255, 0.08) 1px, transparent 1px),
        linear-gradient(90deg, rgba(255, 255, 255, 0.08) 1px, transparent 1px);
    background-size: 20px 20px;
    mask-image: linear-gradient(to right, black, transparent 78%);
}

.track-card-outline {
    filter: drop-shadow(0 0 9px var(--track-glow));
    transition: filter 0.3s ease, transform 0.3s ease;
}

.track-card:hover .track-card-outline,
.track-card:focus-within .track-card-outline {
    filter: drop-shadow(0 0 14px var(--track-accent));
    transform: scale(1.035) rotate(-1deg);
}

.track-card:hover .track-card-arrow,
.track-card:focus-within .track-card-arrow {
    border-color: var(--track-accent);
    background: var(--track-accent);
    color: #09090b;
    transform: translate(2px, -2px);
}

.track-card-chips:empty {
    display: none;
}

/* A phone lists the 24 tracks in one column. Below Tailwind's sm each card is
   one row of a fixed 8rem, the outline beside the text and every line cut to
   one, so a card with the page's board toggle takes about 160 px, not 350.
   The chips keep one row: a chip that does not fit drops whole. */
@media not all and (min-width: 640px) {
    .track-card-main {
        display: flex;
        height: 8rem;
        overflow: hidden;
    }

    .track-card-visual {
        width: 7rem;
        height: auto;
        flex: none;
        border-right-width: 1px;
        border-bottom-width: 0;
    }

    .track-card-top,
    .track-card-meta {
        display: none;
    }

    .track-card-outline {
        inset: 0;
        width: 5.5rem;
        height: 5.5rem;
        margin: auto;
    }

    .track-card-copy,
    .track-card-info {
        display: flex;
        min-width: 0;
        flex-direction: column;
        justify-content: center;
        gap: 0.25rem;
    }

    .track-card-copy {
        flex: 1;
        padding: 0.75rem;
    }

    .track-card-head,
    .track-card-chips,
    .track-card-record {
        margin: 0;
    }

    .track-card-name {
        overflow: hidden;
        min-height: 0;
        font-size: 1rem;
        line-height: 1.5rem;
        text-overflow: ellipsis;
        white-space: nowrap;
    }

    .track-card-official {
        display: inline;
        margin-left: 0.375rem;
    }

    .track-card-chips {
        max-height: 1.25rem;
        overflow: hidden;
    }
}

@media (prefers-reduced-motion: reduce) {
    .track-card-outline,
    .track-card-arrow {
        transition: none;
    }

    .track-card:hover .track-card-outline,
    .track-card:focus-within .track-card-outline,
    .track-card:hover .track-card-arrow,
    .track-card:focus-within .track-card-arrow {
        transform: none;
    }
}
</style>
