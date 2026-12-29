<?php

namespace App\Http\Controllers\Auth;

use App\Http\Controllers\Controller;
use App\Http\Requests\Auth\LoginRequest;
use Illuminate\Http\RedirectResponse;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\Auth;
use Illuminate\Support\Facades\Route;
use Inertia\Inertia;
use Inertia\Response;

class AuthenticatedSessionController extends Controller
{
    /**
     * Display the login view.
     */
    public function create(): Response
    {
        return Inertia::render('Auth/Login', [
            'canResetPassword' => Route::has('password.request'),
            'status' => session('status'),
            'registerSource' => $this->registerSource(),
        ]);
    }

    /**
     * The signup label for the „Регистрирай се" link under the form. A guest
     * who pressed the game's „Вход" (/game/save-lap) arrives here through the
     * auth middleware with the game as the intended URL; registering from
     * here is still a signup from the game, so the link carries `src=game`
     * like the game's own link. Only this fixed label, never the URL itself.
     */
    private function registerSource(): ?string
    {
        $intended = redirect()->getIntendedUrl();
        $path = is_string($intended) ? parse_url($intended, PHP_URL_PATH) : null;

        return is_string($path) && ($path === '/game' || str_starts_with($path, '/game/')) ? 'game' : null;
    }

    /**
     * Handle an incoming authentication request.
     */
    public function store(LoginRequest $request): RedirectResponse
    {
        $request->authenticate();

        $request->session()->regenerate();

        return redirect()->intended(route('dashboard', absolute: false));
    }

    /**
     * Destroy an authenticated session.
     */
    public function destroy(Request $request): RedirectResponse
    {
        Auth::guard('web')->logout();

        $request->session()->invalidate();

        $request->session()->regenerateToken();

        return redirect('/');
    }
}
