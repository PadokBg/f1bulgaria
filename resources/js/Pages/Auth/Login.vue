<script setup>
import AuthLayout from '@/Layouts/AuthLayout.vue';
import Checkbox from '@/Components/Checkbox.vue';
import GoogleButton from '@/Components/GoogleButton.vue';
import InputError from '@/Components/InputError.vue';
import InputLabel from '@/Components/InputLabel.vue';
import PrimaryButton from '@/Components/PrimaryButton.vue';
import TextInput from '@/Components/TextInput.vue';
import { focusFirstError } from '@/utils/focusFirstError';
import { Link, useForm } from '@inertiajs/vue3';

defineProps({
    canResetPassword: { type: Boolean },
    status: { type: String },
    // 'game' when the login came from the game's „Вход" (/game/save-lap): the
    // register link then carries the same signup label as the game's own.
    registerSource: { type: String, default: null },
});

const form = useForm({
    email: '',
    password: '',
    remember: false,
});

const submit = () => {
    form.post(route('login'), {
        onError: focusFirstError,
        onFinish: () => form.reset('password'),
    });
};
</script>

<template>
    <AuthLayout title="Влез в Падок" subtitle="Прогнози. Класирания. История.">

        <div v-if="status" class="mb-4 text-sm font-medium text-green-400">
            {{ status }}
        </div>

        <form @submit.prevent="submit">
            <div>
                <InputLabel for="email" value="Имейл" />
                <TextInput id="email" type="email" class="mt-1 block w-full" v-model="form.email" required autofocus autocomplete="username" />
                <InputError class="mt-2" :message="form.errors.email" />
            </div>

            <div class="mt-4">
                <InputLabel for="password" value="Парола" />
                <TextInput id="password" type="password" class="mt-1 block w-full" v-model="form.password" required autocomplete="current-password" />
                <InputError class="mt-2" :message="form.errors.password" />
            </div>

            <div class="mt-4 block">
                <label class="flex items-center">
                    <Checkbox name="remember" v-model:checked="form.remember" />
                    <span class="ms-2 text-sm text-zinc-400">Запомни ме</span>
                </label>
            </div>

            <div class="mt-6 flex items-center justify-between">
                <Link
                    v-if="canResetPassword"
                    :href="route('password.request')"
                    class="text-sm text-zinc-400 underline underline-offset-2 transition hover:text-red-400"
                >
                    Забравена парола?
                </Link>
                <PrimaryButton class="ms-auto" :class="{ 'opacity-25': form.processing }" :disabled="form.processing">
                    Влез
                </PrimaryButton>
            </div>
        </form>

        <GoogleButton class="mt-6" />

        <p class="mt-8 text-sm text-zinc-500">
            Нямаш акаунт?
            <Link :href="route('register', registerSource ? { src: registerSource } : {})" class="font-medium text-red-500 transition hover:text-red-400">Регистрирай се</Link>
        </p>
    </AuthLayout>
</template>
