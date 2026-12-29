<?php

namespace App\Http\Controllers\Auth;

use App\Http\Controllers\Controller;
use App\Http\Requests\Auth\RegisterUserRequest;
use App\Models\Season;
use App\Models\User;
use App\Support\AttributionLabel;
use Illuminate\Auth\Events\Registered;
use Illuminate\Http\RedirectResponse;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\Auth;
use Illuminate\Support\Facades\Hash;
use Illuminate\Validation\ValidationException;
use Inertia\Inertia;
use Inertia\Response;

class RegisteredUserController extends Controller
{
    /** The label on the game's own „Регистрирай се" links (`?src=game`). */
    private const GAME_SOURCE = 'game';

    /**
     * Display the registration view.
     *
     * `source` is the label of the link that brought the visitor here
     * (`?utm_source=` for links from outside the site, `?src=` for our own
     * placements). The page sends it back as a hidden field — no cookie.
     */
    public function create(Request $request): Response
    {
        $source = AttributionLabel::normalize($request->query('utm_source'))
            ?? AttributionLabel::normalize($request->query('src'));

        if ($source === self::GAME_SOURCE) {
            $this->returnToGameAfterSignup();
        }

        return Inertia::render('Auth/Register', [
            'source' => $source,
        ]);
    }

    /**
     * Handle an incoming registration request.
     *
     * @throws ValidationException
     */
    public function store(RegisterUserRequest $request): RedirectResponse
    {
        $user = new User([
            'name' => $request->validated('name'),
            'email' => $request->validated('email'),
            'password' => Hash::make($request->validated('password')),
        ]);

        // Assigned one by one, outside $fillable on purpose: only this form
        // may set them, never a profile update.
        $user->signup_source = $request->validated('source');
        $user->age_confirmed_at = now();
        $user->save();

        event(new Registered($user));

        Auth::login($user);

        // intended() пази случая „дойдох от нещо конкретно" — гостът, който
        // е направил обиколка в играта и се е регистрирал, за да я запази,
        // трябва да се върне при нея, а не при прогнозите. Без intended в
        // сесията поведението е непроменено.
        return redirect()->intended($this->landingUrl());
    }

    /**
     * A guest who came from the game's own register link goes back to the
     * game after signing up, where the run they drove as a guest is sent on
     * its own. The destination is this one fixed route — never a path taken
     * from the request, so the link cannot become an open redirect — and an
     * intended URL already in the session (the /game/save-lap detour through
     * the auth middleware, or any other flow) is left alone. Google sign-in
     * from this page reads the same session value through intended().
     *
     * Only the destination goes into the session, not the label: attribution
     * still rides in the form's hidden field.
     */
    private function returnToGameAfterSignup(): void
    {
        if (! config('features.game') || redirect()->getIntendedUrl() !== null) {
            return;
        }

        redirect()->setIntendedUrl(route('game', absolute: false));
    }

    /**
     * Къде отива новорегистрираният, когато не е дошъл от конкретна страница.
     *
     * Не към `dashboard` (той е публичният календар и не иска нищо от човека),
     * а към следващия кръг с отворени прогнози — формата е точно там и това е
     * действието, заради което е дошъл. Ако няма отворен кръг, класирането
     * поне показва играта.
     */
    private function landingUrl(): string
    {
        $season = Season::current();

        if ($season !== null) {
            $race = $season->races()
                ->whereNotNull('qualifying_datetime_utc')
                ->where('qualifying_datetime_utc', '>', now())
                ->orderBy('qualifying_datetime_utc')
                ->first();

            if ($race !== null) {
                return route('races.show', $race->id, absolute: false);
            }
        }

        return route('leaderboard', absolute: false);
    }
}
