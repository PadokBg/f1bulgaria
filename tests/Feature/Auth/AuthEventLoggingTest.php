<?php

declare(strict_types=1);

use App\Filament\Resources\UserResource\Pages\EditUser;
use App\Models\AuthEvent;
use App\Models\User;
use Filament\Actions\DeleteAction;
use Illuminate\Auth\Events\Failed;
use Illuminate\Auth\Events\Login;
use Illuminate\Auth\Events\Registered;
use Illuminate\Console\Scheduling\Schedule;
use Illuminate\Support\Facades\Schema;
use Laravel\Socialite\Facades\Socialite;
use Laravel\Socialite\Two\User as SocialiteUser;
use Livewire\Livewire;

it('логва влизане', function () {
    $user = User::factory()->create();

    event(new Login('web', $user, false));

    $this->assertDatabaseHas('auth_events', [
        'user_id' => $user->id,
        'email' => $user->email,
        'type' => AuthEvent::TYPE_LOGIN,
    ]);
});

it('логва регистрация', function () {
    $user = User::factory()->create();

    event(new Registered($user));

    expect(AuthEvent::where('type', AuthEvent::TYPE_REGISTERED)->where('user_id', $user->id)->exists())
        ->toBeTrue();
});

it('логва неуспешен опит с подадения имейл (без потребител)', function () {
    event(new Failed('web', null, ['email' => 'attacker@example.com', 'password' => 'x']));

    $this->assertDatabaseHas('auth_events', [
        'user_id' => null,
        'email' => 'attacker@example.com',
        'type' => AuthEvent::TYPE_FAILED,
    ]);
});

it('логинът работи дори когато одит таблицата липсва (миграция не е пусната)', function () {
    // Реален прод инцидент: деплой без `php artisan migrate` → всеки login
    // POST гърмеше с 500, защото subscriber-ът пишеше в липсваща таблица.
    $user = User::factory()->create();
    Schema::drop('auth_events');

    $this->post('/login', ['email' => $user->email, 'password' => 'password'])
        ->assertRedirect(route('dashboard', absolute: false));

    $this->assertAuthenticatedAs($user);
});

it('записва всяко събитие точно по веднъж', function () {
    // The framework finds the listener by itself. Registered by hand as well,
    // it wrote every row twice, and the daily mail counted every person twice.
    $this->post('/register', [
        'name' => 'Мария Иванова',
        'email' => 'maria@example.bg',
        'password' => 'password',
        'password_confirmation' => 'password',
        'age_confirmed' => '1',
    ])->assertRedirect();
    $this->post('/logout');
    $this->post('/login', ['email' => 'maria@example.bg', 'password' => 'greshna-parola']);
    $this->post('/login', ['email' => 'maria@example.bg', 'password' => 'password']);

    expect(AuthEvent::query()->orderBy('id')->pluck('type')->all())->toBe([
        AuthEvent::TYPE_REGISTERED,
        AuthEvent::TYPE_LOGIN,
        AuthEvent::TYPE_LOGOUT,
        AuthEvent::TYPE_FAILED,
        AuthEvent::TYPE_LOGIN,
    ]);
});

it('записва и регистрацията през Google, веднъж, а после само влизания', function () {
    Socialite::shouldReceive('driver->user')->andReturn((new SocialiteUser)->map([
        'id' => 'g-7',
        'name' => 'Мария Иванова',
        'email' => 'maria@example.bg',
    ]));

    $this->get(route('google.callback'));
    $this->post('/logout');
    $this->get(route('google.callback'));

    expect(User::query()->count())->toBe(1)
        ->and(AuthEvent::query()->orderBy('id')->pluck('type')->all())->toBe([
            AuthEvent::TYPE_REGISTERED,
            AuthEvent::TYPE_LOGIN,
            AuthEvent::TYPE_LOGOUT,
            AuthEvent::TYPE_LOGIN,
        ]);
});

it('изтрива записите след 90 дни и е в дневния model:prune', function () {
    AuthEvent::query()->forceCreate(['type' => AuthEvent::TYPE_LOGIN, 'created_at' => now()->subDays(91)]);
    $kept = AuthEvent::query()->forceCreate(['type' => AuthEvent::TYPE_LOGIN, 'created_at' => now()->subDays(89)]);

    $this->artisan('model:prune', ['--model' => [AuthEvent::class]])->assertSuccessful();

    expect(AuthEvent::query()->pluck('id')->all())->toBe([$kept->id]);

    $scheduled = collect(app(Schedule::class)->events())
        ->filter(fn ($event): bool => str_contains((string) $event->command, 'model:prune')
            && str_contains(str_replace('\\\\', '\\', (string) $event->command), AuthEvent::class));
    expect($scheduled)->toHaveCount(1);
});

it('записите на човека си отиват с акаунта, изтрит от профила, и този за самия изход', function () {
    $user = User::factory()->create(['email' => 'maria@example.bg']);
    $other = User::factory()->create();

    event(new Failed('web', null, ['email' => 'maria@example.bg', 'password' => 'x']));
    event(new Login('web', $other, false));
    $this->post('/login', ['email' => 'maria@example.bg', 'password' => 'password']);

    expect(AuthEvent::query()->count())->toBe(3);

    $this->delete('/profile', ['password' => 'password'])->assertRedirect('/');

    $this->assertModelMissing($user);
    expect(AuthEvent::query()->pluck('user_id')->all())->toBe([$other->id]);
});

it('записите на човека си отиват и когато админ изтрие акаунта', function () {
    $user = User::factory()->create();
    event(new Login('web', $user, false));

    $this->actingAs(User::factory()->create(['is_admin' => true]));

    Livewire::test(EditUser::class, ['record' => $user->getRouteKey()])
        ->callAction(DeleteAction::class);

    $this->assertModelMissing($user);
    expect(AuthEvent::query()->where('email', $user->email)->exists())->toBeFalse();
});
