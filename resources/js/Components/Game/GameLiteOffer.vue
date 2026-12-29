<script setup>
/**
 * The lite-mode offer (step 7 W5.5): the game stutters on this device, so
 * the page offers the rescue look (useSafeGraphics). The page mounts it when
 * the offer fires, at most once per device, and remembers the answer; this
 * only asks. It mounts already filled, so it is an alert rather than a
 * persistent status region. No autofocus: the player is driving.
 * compact: a phone's box, flat enough for its place beside the car, over the
 * brake (Index.vue .hud-offer).
 */
defineProps({
    compact: { type: Boolean, default: false },
});
defineEmits(['accept', 'dismiss']);
</script>

<template>
    <div role="alert" class="mx-auto flex w-full max-w-sm flex-wrap items-center gap-2 rounded-xl border border-white/15 bg-black/80 text-white shadow-xl" :class="compact ? 'p-2 text-[11px]' : 'p-3 text-sm'">
        <p class="w-full font-semibold leading-snug">Играта върви накъсано на това устройство.</p>
        <button
            type="button"
            class="min-h-11 flex-1 rounded-lg bg-[#e10600] text-xs text-white transition-colors hover:bg-[#fa241d] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-white"
            :class="compact ? 'px-3 font-bold' : 'px-4 font-black uppercase tracking-widest'"
            @click="$emit('accept')"
        >
            Пробвай лекия режим
        </button>
        <button
            type="button"
            class="min-h-11 rounded-lg px-4 text-xs font-semibold text-zinc-300 transition-colors hover:text-white focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-white"
            @click="$emit('dismiss')"
        >
            Не сега
        </button>
    </div>
</template>
