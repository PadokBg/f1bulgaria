<script setup>
/**
 * A render scope of its own (step 7 W5.6): it only renders its slot, so what
 * the slot reads is tracked here. The game page puts the whole stage in one:
 * a HUD tick (the telemetry, thirty times a second) no longer renders
 * PublicLayout with its header, its footer and the rest of the page. Each
 * part of the HUD that reads the telemetry sits in another (the page imports
 * this file as HudCell too), so a tick renders that part, not the stage.
 *
 * The slot's elements stay the page's own: its refs, its scoped styles, its
 * state. A compiled <slot />, not a function calling slots.default(): that
 * call switches Vue's block tracking off, and every tick would compare the
 * slot's whole tree.
 */
</script>

<template>
    <slot />
</template>
