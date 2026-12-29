<?php

declare(strict_types=1);

use App\Models\GameFailure;

/*
 * The other half of a two-sided contract. scripts/game/failure-copy-selftest.mjs
 * builds these payloads through the real client modules (probe → classify →
 * failureContext → buildFailurePayload) and asserts they equal the fixture;
 * this test asserts the server accepts every one of them. A change on either
 * side that the other does not follow fails one of the two.
 */

beforeEach(function () {
    config(['features.game' => true]);
});

/** @return list<array<string, mixed>> */
function beaconFixturePayloads(): array
{
    return json_decode(
        (string) file_get_contents(base_path('tests/Fixtures/game/failure-beacon-payloads.json')),
        true,
        flags: JSON_THROW_ON_ERROR,
    );
}

it('приема всеки доклад за срив, който страницата изпраща', function () {
    $payloads = beaconFixturePayloads();

    expect($payloads)->not->toBeEmpty();

    foreach ($payloads as $payload) {
        $this->withServerVariables(['REMOTE_ADDR' => '10.0.2.9'])
            ->withHeader('User-Agent', 'Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/153.0.0.0 Mobile Safari/537.36')
            ->postJson(route('game.failure.store'), $payload)
            ->assertNoContent();
    }

    $stored = GameFailure::query()->orderBy('id')->get();

    expect($stored)->toHaveCount(count($payloads))
        ->and($stored->pluck('reason')->all())->toBe(array_column($payloads, 'reason'))
        ->and($stored->pluck('stage')->all())->toBe(array_column($payloads, 'stage'))
        ->and($stored->pluck('recovery')->all())->toBe(array_column($payloads, 'recovery'));

    foreach ($stored as $index => $failure) {
        expect(array_keys($failure->context ?? []))->toEqualCanonicalizing(array_keys($payloads[$index]['context'] ?? []));
    }
});

it('в доклада няма свободен текст: само кодове, числа и булеви стойности', function () {
    foreach (beaconFixturePayloads() as $payload) {
        $encoded = json_encode($payload, JSON_THROW_ON_ERROR);

        expect($encoded)->not->toContain('Mozilla')
            ->and($encoded)->not->toContain('ANGLE')
            ->and($encoded)->not->toContain('Error');

        array_walk_recursive($payload, function (mixed $value): void {
            if (is_string($value)) {
                expect($value)->toMatch('/^[a-z0-9_:-]{1,64}$/');
            }
        });
    }
});
