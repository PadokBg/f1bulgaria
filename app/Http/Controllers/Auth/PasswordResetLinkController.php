<?php

namespace App\Http\Controllers\Auth;

use App\Http\Controllers\Controller;
use Illuminate\Http\RedirectResponse;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\Cache;
use Illuminate\Support\Facades\Password;
use Illuminate\Validation\ValidationException;
use Inertia\Inertia;
use Inertia\Response;
use Symfony\Component\Mailer\Exception\TransportExceptionInterface;

class PasswordResetLinkController extends Controller
{
    /** Set when the last mail was refused; see store(). */
    private const REFUSED_CACHE_KEY = 'password-reset-mail-refused';

    /**
     * Display the password reset link request view.
     */
    public function create(): Response
    {
        return Inertia::render('Auth/ForgotPassword', [
            'status' => session('status'),
        ]);
    }

    /**
     * Handle an incoming password reset link request.
     *
     * The answer never says whether the address has an account: „sent“,
     * „no such account“ and „asked a minute ago“ read alike. When the provider
     * refuses (its limit for the day) or cannot be reached, only an address
     * with an account can find that out. So the refusal is remembered, and the
     * others read the same sentence until a mail goes through again or the
     * provider's day ends: it counts by UTC.
     *
     * @throws ValidationException
     */
    public function store(Request $request): RedirectResponse
    {
        $request->validate([
            'email' => 'required|email',
        ]);

        $status = null;

        try {
            $status = Password::sendResetLink($request->only('email'));
        } catch (TransportExceptionInterface $exception) {
            report($exception);
            Cache::put(self::REFUSED_CACHE_KEY, true, now('UTC')->endOfDay());
        }

        if ($status === Password::RESET_LINK_SENT) {
            Cache::forget(self::REFUSED_CACHE_KEY);
        } elseif (Cache::has(self::REFUSED_CACHE_KEY)) {
            throw ValidationException::withMessages([
                'email' => [__('passwords.refused')],
            ]);
        }

        return back()->with('status', __('passwords.sent'));
    }
}
