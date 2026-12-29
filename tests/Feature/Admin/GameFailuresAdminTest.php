<?php

declare(strict_types=1);

use App\Filament\Resources\GameFailures\GameFailureResource;
use App\Filament\Resources\GameFailures\Pages\ListGameFailures;
use App\Filament\Resources\GameSessions\GameSessionPresentation;
use App\Models\GameFailure;
use App\Models\GameSession;
use App\Models\GameSessionEvent;
use App\Models\User;
use Livewire\Livewire;

beforeEach(function () {
    config()->set('app.admin_access_key', '');
    $this->actingAs(User::factory()->create(['is_admin' => true]));
});

it('показва сривовете на гости и регистрирани с български етикети и само за четене', function () {
    $player = User::factory()->create(['name' => 'Пилот Тестов']);
    $session = GameSession::factory()->tracked()->race()->create(['user_id' => $player->id]);
    $guest = GameFailure::factory()->create();
    $registered = GameFailure::factory()->contextLost()->create(['user_id' => $player->id, 'game_session_id' => $session->id]);

    Livewire::test(ListGameFailures::class)->assertOk()
        ->assertCanSeeTableRecords([$guest, $registered])
        ->assertSee('Няма WebGL2')
        ->assertSee('Изгубена 3D графика')
        ->assertSee('При „Карай"')
        ->assertSee('Графиката е пресъздадена')
        ->assertSee('PowerVR')
        ->assertSee('Гост')
        ->assertSee('Пилот Тестов');

    expect(GameFailureResource::canCreate())->toBeFalse()
        ->and(GameFailureResource::canEdit($guest))->toBeFalse()
        ->and(GameFailureResource::canDelete($guest))->toBeFalse()
        ->and(GameFailureResource::canDeleteAny())->toBeFalse();
});

it('филтрира по причина, етап, устройство, браузър и система', function () {
    $braveAndroid = GameFailure::factory()->contextLost()->withContext(['browser' => 'brave'])->create();
    $chromeAndroid = GameFailure::factory()->contextLost()->create();
    $edgeWindows = GameFailure::factory()->withContext(['browser' => 'edge', 'os' => 'windows'])->create();
    $chunk = GameFailure::factory()->create(['stage' => 'load', 'reason' => 'chunk_load_failed', 'recovery' => 'reload_offered', 'context' => []]);

    Livewire::test(ListGameFailures::class)
        ->filterTable('reason', 'context_lost')
        ->assertCanSeeTableRecords([$braveAndroid, $chromeAndroid])->assertCanNotSeeTableRecords([$edgeWindows, $chunk])
        ->resetTableFilters()->filterTable('browser', 'brave')
        ->assertCanSeeTableRecords([$braveAndroid])->assertCanNotSeeTableRecords([$chromeAndroid, $edgeWindows, $chunk])
        ->resetTableFilters()->filterTable('os', 'windows')
        ->assertCanSeeTableRecords([$edgeWindows])->assertCanNotSeeTableRecords([$braveAndroid, $chromeAndroid, $chunk])
        ->resetTableFilters()->filterTable('device', 'mobile')
        ->assertCanSeeTableRecords([$braveAndroid, $chromeAndroid])->assertCanNotSeeTableRecords([$edgeWindows, $chunk])
        ->resetTableFilters()->filterTable('stage', 'load')
        ->assertCanSeeTableRecords([$chunk])->assertCanNotSeeTableRecords([$braveAndroid, $chromeAndroid, $edgeWindows]);
});

it('отказва достъп до сривовете на обикновени потребители', function () {
    $this->actingAs(User::factory()->create(['is_admin' => false]));

    expect(GameFailureResource::canViewAny())->toBeFalse();
    $this->get(GameFailureResource::getUrl('index'))->assertForbidden();
});

it('показва Brave, GPU и етапа на срива в историята на карането', function () {
    $session = GameSession::factory()->tracked()->create([
        'context' => ['browser' => 'brave', 'os' => 'android', 'render_tier' => 'low', 'gpu_family' => 'other', 'max_textures' => 13],
    ]);
    $event = GameSessionEvent::factory()->create([
        'game_session_id' => $session->id,
        'type' => 'error',
        'data' => ['error_code' => 'webgl_context_lost', 'stage' => 'launch', 'recovery' => 'rebuilt', 'orientation' => 'portrait', 'canvas_width' => 1079, 'canvas_height' => 2187],
    ]);

    $context = collect(GameSessionPresentation::context($session))->pluck('value', 'label');

    expect($context['Браузър'])->toBe('Brave')
        ->and($context['Ниво на рендериране'])->toBe('Ниска (L)')
        ->and($context['Графичен процесор'])->toBe('Друг')
        ->and($context['Текстурни слотове на GPU'])->toBe('13')
        ->and(GameSessionPresentation::eventDetails($event))->toContain(
            'Код на грешката: webgl_context_lost',
            'Етап: При „Карай"',
            'Реакция: Графиката е пресъздадена',
            'Вертикално',
            'Платно 1079×2187 px',
        );
});
