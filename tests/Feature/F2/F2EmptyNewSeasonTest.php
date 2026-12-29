<?php

declare(strict_types=1);

use App\Models\F2Driver;
use App\Models\F2Race;
use App\Models\F2Season;
use App\Models\F2Team;
use Inertia\Testing\AssertableInertia as Assert;

/*
 * From 1 January f2:sync asks for the new year and makes a current season with
 * nothing in it. The pages keep the last one that has something to show.
 */

beforeEach(function () {
    $this->finished = F2Season::create(['year' => 2026, 'is_current' => false]);
    $this->empty = F2Season::create(['year' => 2027, 'is_current' => true]);

    addF2Rows($this->finished);
});

function addF2Rows(F2Season $season): void
{
    $team = F2Team::create(['f2_season_id' => $season->id, 'name' => 'Campos Racing', 'slug' => 'campos-racing']);

    F2Driver::create([
        'f2_season_id' => $season->id, 'f2_team_id' => $team->id, 'first_name' => 'Nikola', 'last_name' => 'Tsolov',
        'slug' => 'nikola-tsolov', 'position' => 2, 'points' => 220,
    ]);

    F2Race::create(['f2_season_id' => $season->id, 'location_name' => 'Baku', 'round' => 1, 'slug' => "baku-{$season->year}"]);
}

it('keeps the last season with content while the new one is empty', function (string $uri, string $rows) {
    $this->get($uri)->assertOk()->assertInertia(fn (Assert $page) => $page->where('season', 2026)->has($rows, 1));

    addF2Rows($this->empty);

    $this->get($uri)->assertOk()->assertInertia(fn (Assert $page) => $page->where('season', 2027)->has($rows, 1));
})->with([
    ['/f2', 'standings'],
    ['/f2/drivers', 'drivers'],
    ['/f2/teams', 'teams'],
    ['/f2/calendar', 'rounds'],
]);
