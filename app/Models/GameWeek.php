<?php

declare(strict_types=1);

namespace App\Models;

use Database\Factories\GameWeekFactory;
use Illuminate\Database\Eloquent\Factories\HasFactory;
use Illuminate\Database\Eloquent\Model;
use Illuminate\Support\Carbon;

/**
 * A weekly game challenge without a calendar race: the off-season rotation.
 * It is the ChannelQueue subject of that week's Telegram posts (race weeks
 * use their Race) and pins the week's track once it has been announced.
 *
 * @property int $id
 * @property string $iso_week
 * @property string $kind
 * @property string $track_slug
 * @property Carbon $starts_at
 * @property Carbon $ends_at
 */
class GameWeek extends Model
{
    /** @use HasFactory<GameWeekFactory> */
    use HasFactory;

    /** The off-season: from the week after the season finale until the next opener. */
    public const KIND_ROTATION = 'rotation';

    /** @var list<string> */
    protected $fillable = [
        'iso_week',
        'kind',
        'track_slug',
        'starts_at',
        'ends_at',
    ];

    /** @return array<string, string> */
    protected function casts(): array
    {
        return [
            'starts_at' => 'datetime',
            'ends_at' => 'datetime',
        ];
    }
}
