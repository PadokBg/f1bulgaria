<?php

declare(strict_types=1);

namespace App\Models;

use App\Services\Game\GameAccess;
use Database\Factories\GameRaceRecordFactory;
use Illuminate\Database\Eloquent\Builder;
use Illuminate\Database\Eloquent\Factories\HasFactory;
use Illuminate\Database\Eloquent\Model;
use Illuminate\Database\Eloquent\Relations\BelongsTo;

class GameRaceRecord extends Model
{
    /** @use HasFactory<GameRaceRecordFactory> */
    use HasFactory;

    /**
     * The board of a race whose trace names no level or laps: today's race
     * (C1), so omitting them gains nothing.
     */
    public const DEFAULT_LEVEL = 'champion';

    public const DEFAULT_LAPS = 3;

    /** @var list<string> */
    protected $fillable = [
        'user_id',
        'track_slug',
        'race_ms',
        'penalties',
        'total_ms',
        'position',
        'input_trace',
        'sim_version',
        'race_version',
        'level',
        'laps',
        'verify_status',
        'verified_total_ms',
        'ghost_frames',
        'race_ticks',
        'steer_class',
        'driven_locked',
    ];

    /** @var list<string> */
    protected $hidden = ['input_trace', 'ghost_frames'];

    /** @return array<string, string> */
    protected function casts(): array
    {
        return [
            'race_ms' => 'integer',
            'penalties' => 'integer',
            'total_ms' => 'integer',
            'position' => 'integer',
            'sim_version' => 'integer',
            'race_version' => 'integer',
            'laps' => 'integer',
            'verified_total_ms' => 'integer',
            'race_ticks' => 'integer',
            'driven_locked' => 'boolean',
        ];
    }

    /**
     * Състезанията, които се броят в класацията: текущите версии на
     * симулацията и правилата. The rest is as for laps, with the reasons
     * there (GameLapRecord::scopeCounted): 'pending' counts, 'rejected' and
     * 'error' do not, a blocked player is on no board, and races an admin
     * drove while the game was locked count only until it opens.
     *
     * @param  Builder<GameRaceRecord>  $query
     * @return Builder<GameRaceRecord>
     */
    public function scopeCounted(Builder $query): Builder
    {
        return $query
            ->where($query->qualifyColumn('sim_version'), (int) config('game.sim_version', 3))
            ->where($query->qualifyColumn('race_version'), (int) config('game.race_version', 1))
            ->whereNotIn($query->qualifyColumn('verify_status'), ['rejected', 'error'])
            ->whereNotIn($query->qualifyColumn('user_id'), User::query()->whereNotNull('banned_at')->select('id'))
            ->unless(
                app(GameAccess::class)->isAnnounced(),
                fn (Builder $inner) => $inner->where($inner->qualifyColumn('driven_locked'), false),
            );
    }

    /**
     * One board (W3.4): races are ranked per level and lap count, never
     * across them — a 1-lap Новак sprint and a 3-lap Шампион race are
     * different contests.
     *
     * @param  Builder<GameRaceRecord>  $query
     * @return Builder<GameRaceRecord>
     */
    public function scopeOnBoard(Builder $query, string $level, int $laps): Builder
    {
        return $query
            ->where($query->qualifyColumn('level'), $level)
            ->where($query->qualifyColumn('laps'), $laps);
    }

    /** @return BelongsTo<User, $this> */
    public function user(): BelongsTo
    {
        return $this->belongsTo(User::class);
    }
}
