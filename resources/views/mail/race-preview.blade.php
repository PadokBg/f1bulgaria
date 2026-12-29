@component('mail::message')
# Този уикенд: {{ $race->name_bg }} 🏁

{{ $race->circuit }}, {{ $race->country }}{{ $race->has_sprint ? ' · спринтов уикенд' : '' }}

@if ($stake)
{{ $stake }}
@endif

## Програма (софийско време)
@component('mail::table')
| Сесия | Кога |
| :--- | :--- |
@foreach ($program as $row)
| {{ $row['label'] }} | {{ $row['when'] }} |
@endforeach
@endcomponent

@if ($unsubscribeToken === null)
@if ($deadline)
Прогнозите се заключват в **{{ $deadline }}** — не чакай последния момент.
@endif
@component('mail::button', ['url' => route('races.show', $race)])
Подай прогноза
@endcomponent
@else
Прогнозираш топ 3, pole позиция, най-бърза обиколка и още — и се бориш за върха на класирането.
@component('mail::button', ['url' => url('/register')])
Включи се в prediction league
@endcomponent
@endif

{{--
    The game rides inside this mail instead of getting its own send. An inline link, never a second button: the prediction stays the one thing this mail asks for. One paragraph on one line (see MailSoftWrapTest) — the inline @if keeps it that way. --}}
@if ($game ?? null)
🎮 **{{ $game['track'] }} е и в играта.** Изкарай една обиколка {{ $game['before_qualifying'] ? 'преди квалификацията' : 'преди старта' }}, направо в браузъра{{ $game['desktop_hint'] ? ' (най-добре на компютър)' : '' }}.@if ($game['target']) Целта е да слезеш под **{{ $game['target'] }}**.@endif{{ $game['first_time_free'] ? ' Първото валидно време на пистата още е свободно.' : '' }} [Карай {{ $game['track'] }} →]({{ $game['url'] }})
@endif

@include('mail.partials.community')

Успешен уикенд!<br> Екипът на Падок

@if ($unsubscribeToken)
<small>Получаваш този имейл като абонат на бюлетина на Падок. [Отпиши се]({{ route('newsletter.unsubscribe', $unsubscribeToken) }})</small>
@elseif ($userUnsubscribeUrl)
<small>Получаваш този имейл, защото имаш акаунт в Падок. [Спри имейлите]({{ $userUnsubscribeUrl }})</small>
@endif
@endcomponent
