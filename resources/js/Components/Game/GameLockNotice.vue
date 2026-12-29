<script setup>
/**
 * One line over the game for an admin while it is locked for everybody else
 * (App\Services\Game\GameAccess). Nobody else ever gets the prop it needs.
 * dateLabel brings its own full stop („… в 10:30 ч.“).
 */
defineProps({
    dateLabel: { type: String, required: true },
});
</script>

<template>
    <p class="mb-6 rounded-xl border border-amber-900/50 bg-amber-950/30 px-4 py-2.5 text-xs leading-relaxed text-amber-200">
        Играта е заключена: виждаш я, защото си админ. Всички останали виждат обратното броене до {{ dateLabel }} Обиколките и състезанията, които караш сега, няма да се броят след отварянето.
    </p>
</template>
