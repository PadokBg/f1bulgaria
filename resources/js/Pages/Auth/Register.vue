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

const props = defineProps({
    // Label of the link that brought the visitor here (?src= / ?utm_source=),
    // read by the server from this page's URL and sent back as a hidden
    // field. Nothing is stored in the browser.
    source: { type: String, default: null },
});

const form = useForm({
    name: '',
    email: '',
    password: '',
    password_confirmation: '',
    age_confirmed: false,
    source: props.source,
});

const submit = () => {
    form.post(route('register'), {
        onError: focusFirstError,
        onFinish: () => form.reset('password', 'password_confirmation'),
    });
};
</script>

<template>
    <AuthLayout title="Стани част от общността" subtitle="Прави прогнози, събирай точки и значки, пази времената си в играта.">

        <form @submit.prevent="submit">
            <div>
                <InputLabel for="name" value="Име или псевдоним" />
                <!-- nickname, not name: browsers would otherwise autofill the full legal name. -->
                <TextInput id="name" type="text" class="mt-1 block w-full" v-model="form.name" required autofocus autocomplete="nickname" aria-describedby="name-hint" />
                <p id="name-hint" class="mt-1 text-xs text-zinc-500">В класациите го показваме съкратено, напр. „Иван П.“</p>
                <InputError class="mt-2" :message="form.errors.name" />
            </div>

            <div class="mt-4">
                <InputLabel for="email" value="Имейл" />
                <TextInput id="email" type="email" class="mt-1 block w-full" v-model="form.email" required autocomplete="username" />
                <InputError class="mt-2" :message="form.errors.email" />
            </div>

            <div class="mt-4">
                <InputLabel for="password" value="Парола" />
                <TextInput id="password" type="password" class="mt-1 block w-full" v-model="form.password" required autocomplete="new-password" />
                <InputError class="mt-2" :message="form.errors.password" />
            </div>

            <div class="mt-4">
                <InputLabel for="password_confirmation" value="Потвърди паролата" />
                <TextInput id="password_confirmation" type="password" class="mt-1 block w-full" v-model="form.password_confirmation" required autocomplete="new-password" />
                <InputError class="mt-2" :message="form.errors.password_confirmation" />
            </div>

            <div class="mt-5">
                <label class="flex items-start gap-2">
                    <Checkbox id="age_confirmed" name="age_confirmed" class="mt-0.5" v-model:checked="form.age_confirmed" required />
                    <span class="text-sm text-zinc-400">
                        Имам навършени 16 години и приемам
                        <!-- A new tab, not an Inertia visit: leaving would wipe the half-filled form. -->
                        <a :href="route('terms')" target="_blank" rel="noopener" class="font-medium text-red-500 underline-offset-2 transition hover:text-red-400 hover:underline">Условията за ползване</a>.
                    </span>
                </label>
                <InputError class="mt-2" :message="form.errors.age_confirmed" />
            </div>

            <p class="mt-3 text-xs text-zinc-500">
                Как пазим данните ти:
                <a :href="route('privacy')" target="_blank" rel="noopener" class="text-zinc-400 underline underline-offset-2 transition hover:text-red-400">Политика за поверителност</a>.
            </p>

            <div class="mt-6">
                <PrimaryButton class="w-full justify-center" :class="{ 'opacity-25': form.processing }" :disabled="form.processing">
                    Регистрирай се
                </PrimaryButton>
            </div>
        </form>

        <GoogleButton class="mt-6" />

        <p class="mt-8 text-sm text-zinc-500">
            Вече имаш акаунт?
            <Link :href="route('login')" class="font-medium text-red-500 transition hover:text-red-400">Влез</Link>
        </p>
    </AuthLayout>
</template>
