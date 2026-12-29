<?php

declare(strict_types=1);

namespace App\Http\Controllers\Auth;

use App\Http\Controllers\Controller;
use App\Models\User;
use App\Support\InAppBrowser;
use Illuminate\Auth\Events\Registered;
use Illuminate\Http\RedirectResponse;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\Auth;
use Illuminate\Support\Str;
use Laravel\Socialite\Facades\Socialite;
use Symfony\Component\HttpFoundation\RedirectResponse as SymfonyRedirect;
use Throwable;

class GoogleAuthController extends Controller
{
    /**
     * Google answers a sign-in from the browser inside Instagram, Facebook and
     * the like with an error page of its own, so those people stay on our form
     * and read why. A browser {@see InAppBrowser} does not know goes to Google.
     */
    public function redirect(Request $request): SymfonyRedirect
    {
        if (InAppBrowser::detect($request->userAgent()) !== InAppBrowser::NONE) {
            return $this->backToTheForm()->withErrors([
                'email' => 'Google не пуска вход от браузъра вътре в Instagram, Facebook и други приложения. Продължи с имейл или отвори страницата в Chrome или Safari.',
            ]);
        }

        return Socialite::driver('google')->redirect();
    }

    /**
     * To the page with the button, address and all: „?src=game“ labels the
     * sign-up. The intended URL in the session is not touched, so the way back
     * to the game and the lap that waits there survive. Any other previous
     * page would not show the error.
     */
    private function backToTheForm(): RedirectResponse
    {
        $forms = [route('login', absolute: false), route('register', absolute: false)];

        return in_array(url()->previousPath(), $forms, true)
            ? redirect()->back()
            : redirect()->route('login');
    }

    public function callback(): RedirectResponse
    {
        try {
            $googleUser = Socialite::driver('google')->user();
        } catch (Throwable) {
            // Отказано съгласие/изтекъл state — връщаме към login без драма.
            return redirect()->route('login')
                ->withErrors(['email' => 'Входът с Google не мина. Опитай отново.']);
        }

        $user = User::query()->where('google_id', $googleUser->getId())->first();

        if ($user === null) {
            // Свързваме по имейл, ако акаунт вече съществува (регистриран с парола) —
            // иначе същият човек би получил два акаунта.
            $user = User::query()->where('email', mb_strtolower($googleUser->getEmail()))->first();

            if ($user !== null) {
                $user->update(['google_id' => $googleUser->getId()]);
            } else {
                $user = User::create([
                    'name' => $googleUser->getName() ?: Str::before($googleUser->getEmail(), '@'),
                    'email' => mb_strtolower($googleUser->getEmail()),
                    'google_id' => $googleUser->getId(),
                    // Без парола (null): password-гейтнатите форми проверяват
                    // has_password и не искат текуща парола от Google акаунти.
                    'password' => null,
                ]);
            }
        }

        // Google вече е потвърдил имейла — не пращаме наш верификационен.
        if ($user->email_verified_at === null) {
            $user->forceFill(['email_verified_at' => now()])->save();
        }

        // The sign-in log and the daily mail count sign-ups by this event, and
        // one through Google is a sign-up as well.
        if ($user->wasRecentlyCreated) {
            event(new Registered($user));
        }

        Auth::login($user, remember: true);

        return redirect()->intended(route('home'));
    }
}
