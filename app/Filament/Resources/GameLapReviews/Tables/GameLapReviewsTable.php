<?php

declare(strict_types=1);

namespace App\Filament\Resources\GameLapReviews\Tables;

use App\Models\GameLapRecord;
use App\Services\Game\GameLapReviewService;
use App\Support\LapTime;
use Filament\Actions\Action;
use Filament\Tables\Columns\TextColumn;
use Filament\Tables\Enums\RecordActionsPosition;
use Filament\Tables\Filters\SelectFilter;
use Filament\Tables\Table;

class GameLapReviewsTable
{
    /** @var array<string, string> */
    public const STATUS_LABELS = [
        'review' => 'Чака преглед',
        'verified' => 'Одобрена',
        'rejected' => 'Отхвърлена',
    ];

    public static function configure(Table $table): Table
    {
        return $table
            ->columns([
                TextColumn::make('flagged_at')->label('Маркирана')->dateTime('d.m.Y H:i', 'Europe/Sofia')->sortable()->placeholder('—'),
                TextColumn::make('user.name')->label('Играч'),
                TextColumn::make('track_slug')->label('Писта')
                    ->formatStateUsing(fn (string $state): string => self::trackName($state)),
                TextColumn::make('lap_ms')->label('Време')
                    ->formatStateUsing(fn (int $state): string => LapTime::format($state))
                    ->sortable(),
                TextColumn::make('review_reason')->label('Причина')
                    ->formatStateUsing(fn (string $state): string => GameLapRecord::REVIEW_REASON_LABELS[$state] ?? $state)
                    ->badge()
                    ->color('warning'),
                TextColumn::make('steer_class')->label('Управление')
                    ->formatStateUsing(fn (?string $state): ?string => $state === null ? null : (GameLapRecord::STEER_CLASS_LABELS[$state] ?? $state))
                    ->placeholder('—'),
                TextColumn::make('verify_status')->label('Статус')
                    ->formatStateUsing(fn (string $state): string => self::STATUS_LABELS[$state] ?? $state)
                    ->badge()
                    ->color(fn (string $state): string => match ($state) {
                        'verified' => 'success',
                        'rejected' => 'danger',
                        default => 'warning',
                    }),
                TextColumn::make('auto_approves_at')->label('Одобрява се сама')
                    ->state(fn (GameLapRecord $record): ?string => $record->verify_status === 'review'
                        ? $record->autoApprovesAt()?->setTimezone('Europe/Sofia')->format('d.m.Y H:i')
                        : null)
                    ->placeholder('—'),
                TextColumn::make('reviewed_at')->label('Решено')->dateTime('d.m.Y H:i', 'Europe/Sofia')->placeholder('—')->toggleable(),
            ])
            ->defaultSort('flagged_at', 'asc')
            ->filters([
                SelectFilter::make('verify_status')->label('Статус')->options(self::STATUS_LABELS)->default('review'),
                SelectFilter::make('review_reason')->label('Причина')->options(GameLapRecord::REVIEW_REASON_LABELS),
            ])
            // First, not last: at 1440 px the two buttons stood behind the scroll.
            ->recordActionsPosition(RecordActionsPosition::BeforeColumns)
            ->recordActions([
                Action::make('approve')
                    ->label('Одобри')
                    ->icon('heroicon-o-check')
                    ->color('success')
                    ->visible(fn (GameLapRecord $record): bool => $record->verify_status === 'review')
                    ->authorize(fn (): bool => auth()->user()?->isActiveAdmin() === true)
                    ->requiresConfirmation()
                    ->modalHeading('Одобряване на обиколката')
                    ->modalDescription('Обиколката става потвърдена и получава значките си. Значките не се връщат.')
                    ->modalSubmitActionLabel('Одобри')
                    ->successNotificationTitle('Обиколката е одобрена.')
                    ->failureNotificationTitle('Обиколката вече е решена — опресни списъка.')
                    ->action(function (GameLapRecord $record, Action $action): void {
                        app(GameLapReviewService::class)->approve($record) ? $action->success() : $action->failure();
                    }),
                Action::make('reject')
                    ->label('Отхвърли')
                    ->icon('heroicon-o-x-mark')
                    ->color('danger')
                    ->visible(fn (GameLapRecord $record): bool => $record->verify_status === 'review')
                    ->authorize(fn (): bool => auth()->user()?->isActiveAdmin() === true)
                    ->requiresConfirmation()
                    ->modalHeading('Отхвърляне на обиколката')
                    ->modalDescription('Обиколката излиза от всички класации, губи духа си и не дава значки. Не може да се върне.')
                    ->modalSubmitActionLabel('Отхвърли')
                    ->successNotificationTitle('Обиколката е отхвърлена.')
                    ->failureNotificationTitle('Обиколката вече е решена — опресни списъка.')
                    ->action(function (GameLapRecord $record, Action $action): void {
                        app(GameLapReviewService::class)->reject($record) ? $action->success() : $action->failure();
                    }),
            ])
            ->emptyStateHeading('Няма обиколки за преглед')
            ->emptyStateDescription('Тук идват потвърдени обиколки, по-бързи от най-бързия бот или с голяма преднина на първо място.');
    }

    /** „Баку“, not „baku“: the short name the rest of the site uses. */
    private static function trackName(string $slug): string
    {
        $name = config("game-track-names-bg.{$slug}");

        return is_string($name) && $name !== '' ? $name : $slug;
    }
}
