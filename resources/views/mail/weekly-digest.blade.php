@use('App\Support\{MarkdownText, PublicName}')
@component('mail::message')
# Рекап: {{ $race->name_bg }}

@if ($userStats)
Ето как мина последното състезание и къде си в класирането на прогнозите.
@else
Ето как мина последното състезание във Формула 1.
@endif

## Подиум
@component('mail::table')
| Поз. | Пилот |
| :--- | :--- |
@foreach ($recap as $row)
| {{ $row['position'] }} | {{ $row['driver'] }}{{ $row['fastest_lap'] ? ' ⏱️ (най-бърза обиколка)' : '' }} |
@endforeach
@endcomponent

{{--
    Човек без нито една прогноза не бива да получава таблица от нули — „точки 0, прогнози 0, най-добър резултат 0“ е демотивиращо и заема мястото на единственото полезно нещо за него: поканата да започне. --}}
@if ($userStats && $userStats['predictions'] > 0)
## Твоята статистика този сезон
@if (!empty($userStats['rank']))
- Позиция в лигата: **#{{ $userStats['rank'] }}** от {{ $userStats['players'] }} играчи
@endif
- Точки: **{{ $userStats['points'] }}**
- Подадени прогнози: **{{ $userStats['predictions'] }}**
- Най-добър резултат: **{{ $userStats['best'] }}** точки
- Среден резултат: **{{ $userStats['average'] }}** точки
@if (!empty($userStats['new_badges']))
- Нови значки тази седмица: **{{ implode(', ', $userStats['new_badges']) }}** 🏅
@endif
@elseif ($userStats)
## Още не си играл този сезон
Класирането отдолу е на хора, които просто са познали три имена преди старта. Отнема по-малко от минута: топ 3, пол позиция, най-бърза обиколка.
@endif

## Класиране (топ 10)
@component('mail::table')
| # | Играч | Точки |
| :--- | :--- | :--- |
@foreach ($leaderboard as $entry)
| {{ $entry['position'] }} | {{ MarkdownText::escape(PublicName::short($entry['user']->name)) }} | {{ $entry['points'] }} |
@endforeach
@endcomponent

@if ($f2)
## Ф2: уикендът на Никола Цолов 🇧🇬
{{ $f2['race'] }}:
@component('mail::table')
| Сесия | Резултат |
| :--- | :--- |
@foreach ($f2['results'] as $row)
| {{ $row['session'] }} | {{ $row['position'] !== null ? 'P'.$row['position'] : ($row['status'] ?? '—') }} |
@endforeach
@endcomponent
@if ($f2['standings_position'] !== null)
В шампионата: **#{{ $f2['standings_position'] }}** с **{{ $f2['points'] }} т.**
@endif
@endif

@if ($news !== [])
## От новините тази седмица
@foreach ($news as $item)
- [{{ $item['title'] }}]({{ $item['url'] }})
@endforeach
@endif

@if ($quiz)
## Куизът на Падок 🧠
Имаш **{{ $quiz['points'] }}** {{ $quiz['points'] == 1 ? 'точка' : 'точки' }}. Новите въпроси излизат всеки понеделник — [към куиза]({{ url('/quiz') }}).
@endif

{{--
    The game's weekly results ride in the digest instead of a separate send. Inline links only — a second button would dilute the one the mail ends with. Names are always the short form: this block also reaches subscribers without an account. --}}
@if ($game ?? null)
## Играта{{ $game['track'] ? ': '.$game['track'] : '' }} 🎮
@if ($game['track'] && $game['top'] !== [])
Най-бързите обиколки тази седмица:

@foreach ($game['top'] as $row)
{{ $row['position'] }}. {{ MarkdownText::escape($row['name']) }} — **{{ $row['lap'] }}**
@endforeach

@elseif ($game['track'] && $game['first_time_free'])
В режима „Сам на пистата“ още няма нито едно време — първото оглавява класацията.@if ($game['target']) Целта е да слезеш под **{{ $game['target'] }}**.@endif

@elseif ($game['track'] && $game['record'])
Тази седмица няма нови времена в режима „Сам на пистата“. Рекордът е на {{ MarkdownText::escape($game['record']['name']) }}: **{{ $game['record']['lap'] }}**.

@endif
{{--
    Laps the server sent to review are not in this mail (it cannot be corrected once sent); the mail says how many players' times wait, never whose. --}}
@if ($game['track'] && ($game['in_review'] ?? 0) > 0)
{{ $game['in_review'] === 1 ? '1 време от седмицата чака проверка и не е в това писмо.' : $game['in_review'].' времена от седмицата чакат проверка и не са в това писмо.' }}

@endif
@if ($game['race_winner'])
Най-доброто състезание тази седмица ({{ $game['race_winner']['board_label'] ?? config('game.race.total_laps', 3).' обиколки' }} срещу {{ config('game.race.opponents', 5) }} съперници): {{ MarkdownText::escape($game['race_winner']['name']) }} — **{{ $game['race_winner']['total'] }}**.

@endif
@if ($game['you'])
Твоето най-добро тази седмица: **{{ $game['you']['lap'] }}** — #{{ $game['you']['position'] }} от {{ $game['you']['of'] }}.

@endif
@if ($game['next'])
Следващата писта е **{{ $game['next']['track'] }}**: [карай я още сега]({{ $game['next']['url'] }}){{ $game['desktop_hint'] ? ' (най-добре на компютър)' : '' }}.
@else
[Карай {{ $game['track'] }}]({{ $game['url'] }}){{ $game['desktop_hint'] ? ' (най-добре на компютър)' : '' }}.
@endif
@endif

@if ($nextRace)
## Следващ кръг: {{ $nextRace['name'] }}
@if ($nextRace['deadline'])
Прогнозите се заключват **{{ $nextRace['deadline'] }}** — 5 минути преди квалификацията.
@endif
@endif

{{--
    Приоритетът на бутона следва това, което липсва на получателя: непознат има нужда от акаунт, играч без прогноза за следващия кръг — от прогноза, и чак редовният играч печели от класирането. Куизът нарочно е само инлайн линк по-горе — втори бутон би размил тази подредба. --}}
@if (! $userStats)
@component('mail::button', ['url' => url('/register')])
Включи се в prediction league
@endcomponent
@elseif ($nextRace)
@component('mail::button', ['url' => $nextRace['url']])
Дай прогноза за {{ $nextRace['name'] }}
@endcomponent
@else
@component('mail::button', ['url' => url('/leaderboard')])
Виж пълното класиране
@endcomponent
@endif

@include('mail.partials.community')

До следващото състезание! 🏁<br> Екипът на Падок

@if ($unsubscribeToken)
<small>Получаваш този имейл като абонат на бюлетина на Падок. [Отпиши се]({{ route('newsletter.unsubscribe', $unsubscribeToken) }})</small>
@elseif ($userUnsubscribeUrl)
<small>Получаваш този имейл, защото имаш акаунт в Падок. [Спри имейлите]({{ $userUnsubscribeUrl }})</small>
@else
<small>Получаваш този имейл, защото имаш акаунт в Падок и участваш в prediction league.</small>
@endif
@endcomponent
