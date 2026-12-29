<?php

declare(strict_types=1);

namespace App\Filament\Resources\GameFailures;

use App\Filament\Resources\GameFailures\Pages\ListGameFailures;
use App\Filament\Resources\GameFailures\Tables\GameFailuresTable;
use App\Models\GameFailure;
use BackedEnum;
use Filament\Resources\Resource;
use Filament\Schemas\Schema;
use Filament\Support\Icons\Heroicon;
use Filament\Tables\Table;
use Illuminate\Database\Eloquent\Builder;
use Illuminate\Database\Eloquent\Model;

/**
 * What the failure beacon reported: guests included, failures before "Карай"
 * included. Read-only — the rows come from the game itself and are pruned
 * after GameFailure::RETENTION_DAYS.
 */
class GameFailureResource extends Resource
{
    protected static ?string $model = GameFailure::class;

    protected static string|BackedEnum|null $navigationIcon = Heroicon::OutlinedExclamationTriangle;

    protected static string|\UnitEnum|null $navigationGroup = 'Общност';

    protected static ?string $navigationLabel = 'Сривове на играта';

    protected static ?string $modelLabel = 'срив на играта';

    protected static ?string $pluralModelLabel = 'Сривове на играта';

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

    public static function getEloquentQuery(): Builder
    {
        return parent::getEloquentQuery()->with('user:id,name');
    }

    public static function form(Schema $schema): Schema
    {
        return $schema;
    }

    public static function table(Table $table): Table
    {
        return GameFailuresTable::configure($table);
    }

    public static function getPages(): array
    {
        return [
            'index' => ListGameFailures::route('/'),
        ];
    }
}
