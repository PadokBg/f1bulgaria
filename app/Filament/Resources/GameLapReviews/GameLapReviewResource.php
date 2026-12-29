<?php

declare(strict_types=1);

namespace App\Filament\Resources\GameLapReviews;

use App\Filament\Resources\GameLapReviews\Pages\ListGameLapReviews;
use App\Filament\Resources\GameLapReviews\Tables\GameLapReviewsTable;
use App\Models\GameLapRecord;
use BackedEnum;
use Filament\Resources\Resource;
use Filament\Schemas\Schema;
use Filament\Support\Icons\Heroicon;
use Filament\Tables\Table;
use Illuminate\Database\Eloquent\Builder;
use Illuminate\Database\Eloquent\Model;

/**
 * The anti-cheat review (W3.8, owner answer D7-5): solo laps the replay
 * reproduced but the server flagged (fast_bot, p1_margin). They count on the
 * boards already; „Одобри“ gives them their badges now, „Отхвърли“ takes them
 * off every board, and game:review-sweep approves the rest 48 h after the
 * flag. Every lap that ever went to review stays listed (filter „Статус“),
 * so Йордан can see what the sweep approved while he was away.
 *
 * Its own slug: the first resource on GameLapRecord, but not a lap browser.
 */
class GameLapReviewResource extends Resource
{
    protected static ?string $model = GameLapRecord::class;

    protected static ?string $slug = 'game-lap-reviews';

    protected static string|BackedEnum|null $navigationIcon = Heroicon::OutlinedShieldExclamation;

    protected static string|\UnitEnum|null $navigationGroup = 'Общност';

    protected static ?string $navigationLabel = 'Обиколки за преглед';

    protected static ?string $modelLabel = 'обиколка за преглед';

    protected static ?string $pluralModelLabel = 'Обиколки за преглед';

    // Bulgarian headings take one capital letter, not one for each word.
    protected static bool $hasTitleCaseModelLabel = false;

    protected static bool $isGloballySearchable = false;

    public static function canViewAny(): bool
    {
        return auth()->user()?->is_admin === true;
    }

    public static function canView(Model $record): bool
    {
        return static::canViewAny();
    }

    public static function canCreate(): bool
    {
        return false;
    }

    public static function canEdit(Model $record): bool
    {
        return false;
    }

    public static function canDelete(Model $record): bool
    {
        return false;
    }

    public static function canDeleteAny(): bool
    {
        return false;
    }

    /** How many laps wait for a decision, on the menu itself; nothing when none. */
    public static function getNavigationBadge(): ?string
    {
        $waiting = GameLapRecord::query()->inReview()->count();

        return $waiting > 0 ? (string) $waiting : null;
    }

    public static function getNavigationBadgeColor(): string|array|null
    {
        return 'warning';
    }

    /**
     * Only laps that went through review, and never the trace or the frames:
     * both are MEDIUMTEXT of hundreds of KB a row and the list shows neither.
     */
    public static function getEloquentQuery(): Builder
    {
        return parent::getEloquentQuery()
            ->whereNotNull('review_reason')
            ->select([
                'id', 'user_id', 'track_slug', 'lap_ms', 'sim_version', 'verify_status', 'steer_class',
                'review_reason', 'flagged_at', 'reviewed_at', 'created_at', 'updated_at',
            ])
            ->with('user:id,name');
    }

    public static function form(Schema $schema): Schema
    {
        return $schema;
    }

    public static function table(Table $table): Table
    {
        return GameLapReviewsTable::configure($table);
    }

    public static function getPages(): array
    {
        return [
            'index' => ListGameLapReviews::route('/'),
        ];
    }
}
