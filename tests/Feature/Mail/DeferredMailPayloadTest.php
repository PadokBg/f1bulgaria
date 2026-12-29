<?php

declare(strict_types=1);

use App\Mail\RaceWeekendPreviewMail;
use App\Mail\WeeklyDigestMail;
use App\Models\Race;
use App\Models\Season;
use Illuminate\Mail\Mailable;

/*
 * A bulk mail over the provider's daily cap waits in `deferred_mails` as a
 * serialized Mailable and leaves the next morning. When a deploy lands in
 * between, the payload was written by the OLD class: a property the new class
 * adds comes back uninitialized, Laravel leaves it out of the view data, and
 * the view must cope with the missing variable.
 */

/** The mail as unserialize() returns it from a payload written before the property existed. */
function mailFromOldPayload(Mailable $mail, string $newProperty): Mailable
{
    $payload = str_replace(sprintf('s:%d:"%s";N;', strlen($newProperty), $newProperty), '', serialize($mail), $removed);
    $payload = (string) preg_replace_callback(
        '/^(O:\d+:"[^"]+":)(\d+)/',
        fn (array $head): string => $head[1].((int) $head[2] - 1),
        $payload,
    );

    expect($removed)->toBe(1);

    return unserialize($payload);
}

it('still renders a mail that was deferred before the game block existed', function (string $class) {
    $race = Race::factory()->create(['season_id' => Season::factory()->create(['is_current' => true])->id]);

    $mail = mailFromOldPayload(
        $class === WeeklyDigestMail::class ? new WeeklyDigestMail($race, [], []) : new RaceWeekendPreviewMail($race, []),
        'game',
    );

    expect((new ReflectionProperty($mail, 'game'))->isInitialized($mail))->toBeFalse()
        ->and($mail->render())->toContain($race->name_bg);
})->with([
    'weekly digest' => WeeklyDigestMail::class,
    'race weekend preview' => RaceWeekendPreviewMail::class,
]);
