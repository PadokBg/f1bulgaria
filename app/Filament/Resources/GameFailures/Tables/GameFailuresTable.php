<?php

declare(strict_types=1);

namespace App\Filament\Resources\GameFailures\Tables;

use App\Filament\Resources\GameSessions\GameSessionPresentation;
use App\Filament\Resources\GameSessions\GameSessionResource;
use App\Models\GameFailure;
use App\Models\GameSession;
use Filament\Tables\Columns\TextColumn;
use Filament\Tables\Filters\SelectFilter;
use Filament\Tables\Table;
use Illuminate\Database\Eloquent\Builder;

class GameFailuresTable
{
    public static function configure(Table $table): Table
    {
        return $table
            ->columns([
                TextColumn::make('created_at')->label('Кога')->dateTime('d.m.Y H:i:s', 'Europe/Sofia')->sortable(),
                TextColumn::make('reason')->label('Причина')
                    ->formatStateUsing(fn (string $state): string => GameFailure::REASON_LABELS[$state] ?? $state)
                    ->badge()
                    ->color(fn (string $state): string => self::reasonColor($state)),
                TextColumn::make('stage')->label('Етап')->formatStateUsing(fn (string $state): string => GameFailure::STAGE_LABELS[$state] ?? $state),
                TextColumn::make('recovery')->label('Реакция')->formatStateUsing(fn (string $state): string => GameFailure::RECOVERY_LABELS[$state] ?? $state),
                TextColumn::make('device')->label('Устройство')->formatStateUsing(fn (string $state): string => GameSession::DEVICE_LABELS[$state] ?? $state),
                TextColumn::make('browser')->label('Браузър')
                    ->state(fn (GameFailure $record): ?string => self::label(GameSession::BROWSER_LABELS, $record->context['browser'] ?? null))
                    ->placeholder('—'),
                TextColumn::make('os')->label('Система')
                    ->state(fn (GameFailure $record): ?string => self::label(GameSession::OS_LABELS, $record->context['os'] ?? null))
                    ->placeholder('—'),
                TextColumn::make('gpu_family')->label('Графичен процесор')
                    ->state(fn (GameFailure $record): ?string => self::label(GameFailure::GPU_FAMILY_LABELS, $record->context['gpu_family'] ?? null))
                    ->placeholder('—')
                    ->toggleable(),
                TextColumn::make('webgl2')->label('WebGL2')
                    ->state(fn (GameFailure $record): ?string => self::yesNo($record->context['webgl2'] ?? null))
                    ->placeholder('—')
                    ->toggleable(),
                TextColumn::make('render_tier')->label('Ниво на рендериране')
                    ->state(fn (GameFailure $record): ?string => self::label(GameSession::RENDER_TIER_LABELS, $record->context['render_tier'] ?? null))
                    ->placeholder('—')
                    ->toggleable(isToggledHiddenByDefault: true),
                TextColumn::make('track_slug')->label('Писта')->placeholder('—'),
                TextColumn::make('mode')->label('Режим')
                    ->formatStateUsing(fn (?string $state): ?string => $state === null ? null : (GameSession::MODE_LABELS[$state] ?? $state))
                    ->placeholder('—')
                    ->toggleable(),
                TextColumn::make('user.name')->label('Играч')->placeholder('Гост'),
                TextColumn::make('game_session_id')->label('Каране')
                    ->formatStateUsing(fn (?int $state): ?string => $state === null ? null : '№ '.$state)
                    ->url(fn (GameFailure $record): ?string => $record->game_session_id === null ? null : GameSessionResource::getUrl('view', ['record' => $record->game_session_id]))
                    ->placeholder('—')
                    ->toggleable(),
                TextColumn::make('detail')->label('Подробност')->placeholder('—')->toggleable(),
                TextColumn::make('attempt')->label('Опит №')->toggleable(isToggledHiddenByDefault: true),
                TextColumn::make('elapsed_ms')->label('След (мин:сек)')
                    ->formatStateUsing(fn (?int $state): ?string => $state === null ? null : GameSessionPresentation::duration($state))
                    ->placeholder('—')
                    ->toggleable(isToggledHiddenByDefault: true),
                TextColumn::make('screen')->label('Екран')
                    ->state(fn (GameFailure $record): ?string => self::screen($record->context))
                    ->placeholder('—')
                    ->toggleable(isToggledHiddenByDefault: true),
            ])
            ->defaultSort('created_at', 'desc')
            ->filters([
                SelectFilter::make('reason')->label('Причина')->options(GameFailure::REASON_LABELS),
                SelectFilter::make('stage')->label('Етап')->options(GameFailure::STAGE_LABELS),
                SelectFilter::make('device')->label('Устройство')->options(GameSession::DEVICE_LABELS),
                SelectFilter::make('browser')->label('Браузър')->options(GameSession::BROWSER_LABELS)
                    ->query(fn (Builder $query, array $data): Builder => self::whereContext($query, 'browser', $data['value'] ?? null)),
                SelectFilter::make('os')->label('Система')->options(GameSession::OS_LABELS)
                    ->query(fn (Builder $query, array $data): Builder => self::whereContext($query, 'os', $data['value'] ?? null)),
            ])
            ->emptyStateHeading('Няма отчетени сривове')
            ->emptyStateDescription('Редовете идват от браузъра на играча при неуспешно зареждане или изгубена графика.');
    }

    /**
     * @param  Builder<GameFailure>  $query
     * @return Builder<GameFailure>
     */
    private static function whereContext(Builder $query, string $key, ?string $value): Builder
    {
        return $query->when(filled($value), fn (Builder $q): Builder => $q->where("context->{$key}", $value));
    }

    private static function reasonColor(string $reason): string
    {
        return match ($reason) {
            // A deploy or the network, not the graphics stack (the car model:
            // the game went on with the stand-in).
            'chunk_load_failed', 'track_fetch_failed', 'car_model_fallback' => 'warning',
            'unknown' => 'gray',
            default => 'danger',
        };
    }

    /** @param array<string, string> $labels */
    private static function label(array $labels, mixed $value): ?string
    {
        if (! is_string($value) || $value === '') {
            return null;
        }

        return $labels[$value] ?? $value;
    }

    private static function yesNo(mixed $value): ?string
    {
        return is_bool($value) ? ($value ? 'Да' : 'Не') : null;
    }

    /** @param array<string, mixed>|null $context */
    private static function screen(?array $context): ?string
    {
        if (! isset($context['viewport_width'], $context['viewport_height'])) {
            return null;
        }

        $screen = $context['viewport_width'].'×'.$context['viewport_height'];
        if (isset($context['pixel_ratio'])) {
            $screen .= ' @'.$context['pixel_ratio'];
        }
        if (isset($context['orientation'])) {
            $screen .= $context['orientation'] === 'portrait' ? ', вертикално' : ', хоризонтално';
        }

        return $screen;
    }
}
