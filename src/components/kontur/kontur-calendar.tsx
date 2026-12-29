'use client';

import { useEffect, useMemo, useState } from 'react';
import { AlertTriangle, ArrowUpRight, CalendarDays, CalendarRange, ChevronLeft, ChevronRight, Clock3, List } from 'lucide-react';
import type { KanbanCard } from '@/lib/kanban/types';
import type { PersonalCalendarEvent } from '@/lib/kanban/keeper-events';
import {
  calendarEventTime, calendarEventsByDay, calendarFetchRange, calendarWeekCells, calendarWeekRangeLabel,
  clearCalendarUrl, parseCalendarFeed, readCalendarUrl, shiftCalendarDay, writeCalendarUrl,
  type CalendarFeed, type CalendarMode, type CalendarUrlState,
} from './kontur-calendar-view';
import {
  buildCalendarModel, calendarDayLabel, calendarEntryIsPast, calendarMonth,
  calendarMonthCells, calendarMonthLabel, calendarTime, calendarWeekLabel,
  formatStamp, isCalendarCardClosed, moscowDay, shiftCalendarMonth,
  type CalendarEntry, type CalendarKind,
} from './kontur-calendar-model';

export { formatStamp, moscowDay } from './kontur-calendar-model';

const kindLabel = (kind: CalendarKind) => kind === 'deadline' ? 'Дедлайн' : 'Когда начать';

function DateIssue({ fields }: { fields: CalendarKind[] | undefined }) {
  return fields?.length ? <small className="k-calendar-invalid">
    {fields.map(field => `${kindLabel(field)}: неизвестно`).join(' · ')}. Проверь дату в карточке.
  </small> : null;
}

const FEED_NOTE: Record<CalendarFeed['state'], string> = {
  loading: 'События календаря Keeper загружаются…',
  connected: 'События календаря Keeper показаны только для чтения.',
  not_connected: 'Календарь Keeper не подключён — показаны только задачи.',
  disabled: 'Связь с календарём Keeper выключена — показаны только задачи.',
  error: 'События календаря Keeper сейчас недоступны — задачи показаны полностью.',
};

function ExternalEvent({ event }: { event: PersonalCalendarEvent }) {
  return <div className="k-calendar-external" aria-label={`Событие календаря: ${event.title || 'без названия'}, ${calendarEventTime(event)}`}>
    <span className="k-calendar-kind" data-kind="external">Календарь</span>
    <strong>{event.title || 'Без названия'}</strong><small><Clock3 size={12} aria-hidden="true" />{calendarEventTime(event)}</small>
  </div>;
}

type CalendarProps = {
  cards: KanbanCard[]; onOpen: (card: KanbanCard) => void;
  /** Signed-in account; the feed for any other account is discarded. */
  account?: string | null;
  initialView?: CalendarUrlState; initialFeed?: CalendarFeed;
};

export function KonturCalendar({ cards, onOpen, account, initialView, initialFeed }: CalendarProps) {
  const [clock, setClock] = useState(() => new Date());
  const today = moscowDay(clock)!;
  const [month, setMonth] = useState(() => calendarMonth(initialView?.day ?? today));
  const [selectedDay, setSelectedDay] = useState(() => {
    if (initialView?.day) return initialView.day;
    const initial = buildCalendarModel(cards, clock);
    const inMonth = (entry: CalendarEntry) => calendarMonth(entry.day) === calendarMonth(today);
    const open = [...initial.upcoming, ...initial.past].find(entry => inMonth(entry) && !isCalendarCardClosed(entry.card));
    return initial.byDay.has(today) ? today : open?.day ?? initial.entries.find(inMonth)?.day ?? today;
  });
  const [mode, setMode] = useState<CalendarMode>(initialView?.mode ?? 'month');
  const [urlRead, setUrlRead] = useState(!!initialView);
  const [feed, setFeed] = useState<CalendarFeed>(initialFeed ?? { state: 'loading', events: [] });
  const [upcomingLimit, setUpcomingLimit] = useState(40);
  const [pastLimit, setPastLimit] = useState(40);
  const [undatedLimit, setUndatedLimit] = useState(12);
  const [overdueLimit, setOverdueLimit] = useState(12);

  useEffect(() => {
    const interval = window.setInterval(() => setClock(new Date()), 60_000);
    return () => window.clearInterval(interval);
  }, []);

  // A shared address opens the same view and day for anyone signed in to the board.
  useEffect(() => {
    if (initialView) return;
    const shared = readCalendarUrl(new URLSearchParams(window.location.search));
    setMode(shared.mode);
    if (shared.day) { setSelectedDay(shared.day); setMonth(calendarMonth(shared.day)); }
    setUrlRead(true);
  }, [initialView]);

  useEffect(() => {
    if (!urlRead) return;
    const params = writeCalendarUrl(new URLSearchParams(window.location.search), { mode, day: selectedDay });
    window.history.replaceState(window.history.state, '', `${window.location.pathname}?${params}${window.location.hash}`);
  }, [mode, selectedDay, urlRead]);

  useEffect(() => () => {
    const params = clearCalendarUrl(new URLSearchParams(window.location.search));
    window.history.replaceState(window.history.state, '', `${window.location.pathname}?${params}${window.location.hash}`);
  }, []);

  const range = calendarFetchRange(mode, mode === 'week' ? selectedDay : month);
  const rangeKey = range ? `${range.from}/${range.to}` : '';
  useEffect(() => {
    if (initialFeed || !range || !account) return;
    const controller = new AbortController();
    setFeed({ state: 'loading', events: [] });
    void fetch(`/api/kanban/calendar/events?${new URLSearchParams(range)}`, { cache: 'no-store', credentials: 'same-origin', signal: controller.signal })
      .then(async response => response.ok ? parseCalendarFeed(await response.json(), account) : { state: 'error' as const, events: [] })
      .catch(() => ({ state: 'error' as const, events: [] }))
      .then(next => { if (!controller.signal.aborted) setFeed(next); });
    return () => controller.abort();
  }, [rangeKey, account, initialFeed]);

  const model = useMemo(() => buildCalendarModel(cards, clock), [cards, clock]);
  const cells = useMemo(() => calendarMonthCells(month), [month]);
  const weekCells = useMemo(() => calendarWeekCells(selectedDay), [selectedDay]);
  const externalByDay = useMemo(() => calendarEventsByDay(feed.events, mode === 'week' ? weekCells : cells), [feed.events, mode, weekCells, cells]);
  const selectedEntries = model.byDay.get(selectedDay) ?? [];
  const selectedExternal = externalByDay.get(selectedDay) ?? [];
  const selectedTaskCount = new Set(selectedEntries.map(entry => entry.card.id)).size;
  const monthEntryCount = model.entries.filter(entry => entry.day.slice(0, 7) === month.slice(0, 7)).length;
  const weekEntryCount = weekCells.reduce((sum, day) => sum + (model.byDay.get(day)?.length ?? 0), 0);
  const nearest = model.nearest;
  const attentionFirst = mode === 'month' ? monthEntryCount === 0 : mode === 'week' ? weekEntryCount === 0 : model.entries.length === 0;

  const selectDay = (day: string) => { setMonth(calendarMonth(day)); setSelectedDay(day); };
  const changeMonth = (delta: number) => {
    if (mode === 'week') { selectDay(shiftCalendarDay(selectedDay, 7 * delta)); return; }
    const nextMonth = shiftCalendarMonth(month, delta);
    const firstEntry = model.entries.find(entry => entry.day.slice(0, 7) === nextMonth.slice(0, 7));
    setMonth(nextMonth);
    setSelectedDay(firstEntry?.day ?? nextMonth);
  };
  const focusQueue = (id: string) => {
    const section = document.getElementById(id);
    section?.scrollIntoView({ block: 'start' });
    section?.focus({ preventScroll: true });
  };

  const eventRow = (entry: CalendarEntry, includeDate = false) => {
    const card = entry.card;
    const closed = isCalendarCardClosed(card);
    const overdue = entry.kind === 'deadline' && !closed && calendarEntryIsPast(entry, clock);
    return <button type="button" className={`k-calendar-event${closed ? ' is-closed' : ''}`} key={entry.id}
      onClick={() => onOpen(card)} aria-label={`Открыть задачу: ${card.title}. ${kindLabel(entry.kind)}: ${formatStamp(entry.value)}`}>
      <span className={`k-event-line k-priority-line-${card.priority}`} aria-hidden="true" />
      <span className="k-event-copy">
        <small>{card.project?.trim() || 'неизвестно'}</small><strong>{card.title}</strong>
        <span><span className="k-calendar-kind" data-kind={entry.kind}>{kindLabel(entry.kind)}</span><Clock3 size={12} aria-hidden="true" />
          {includeDate ? formatStamp(entry.value) : calendarTime(entry)}
          {closed ? ' · закрыто' : overdue ? ' · просрочено' : entry.kind === 'plan' && calendarEntryIsPast(entry, clock) ? ' · прошедший план' : ''}
        </span>
        <DateIssue fields={model.issueByCard.get(card.id)} />
      </span>
      <ArrowUpRight size={15} aria-hidden="true" />
    </button>;
  };

  const attention = <div className="k-calendar-attention">
    {model.overdue.length > 0 && <section id="calendar-overdue" className="k-panel" tabIndex={-1} aria-labelledby="calendar-overdue-title">
      <div className="k-panel-head"><div><h2 id="calendar-overdue-title">Просрочено</h2><p>Незавершённые задачи с прошедшей датой готовности</p></div><span className="k-count">{model.overdue.length}</span></div>
      {model.overdue.slice(0, overdueLimit).map(entry => eventRow(entry, true))}
      {model.overdue.length > overdueLimit && <button type="button" className="k-load-more" onClick={() => setOverdueLimit(value => value + 24)}>Показать ещё просроченные · осталось {model.overdue.length - overdueLimit}</button>}
    </section>}
    <section id="calendar-undated" className="k-panel k-undated" tabIndex={-1} aria-labelledby="calendar-undated-title">
      <div className="k-panel-head"><div><h2 id="calendar-undated-title">Без даты</h2><p>Не задано ни «Дедлайн», ни «Когда начать»</p></div><span className="k-count">{model.undated.length}</span></div>
      <p className="k-section-note">Открой задачу, чтобы заполнить «Дедлайн» или «Когда начать».  Дата создания и номер недели не заменяют выбранный день.</p>
      {model.undated.slice(0, undatedLimit).map(card => {
        const week = calendarWeekLabel(card.week);
        return <button type="button" key={card.id} className="k-undated-row" onClick={() => onOpen(card)} aria-label={`Задать дату: ${card.title}`}>
          <span><small>{card.project?.trim() || 'неизвестно'}</small><strong>{card.title}</strong>
            {week && <small>{week}</small>}
            <small>{isCalendarCardClosed(card) ? 'Закрыто · открыть карточку' : 'Задать дату в карточке'}</small>
            <DateIssue fields={model.issueByCard.get(card.id)} />
          </span><ArrowUpRight size={15} aria-hidden="true" />
        </button>;
      })}
      {!model.undated.length && <p className="k-section-note">{cards.length ? 'У всех задач по этим фильтрам заполнено «Дедлайн» или «Когда начать».' : 'По текущим фильтрам задач нет.'}</p>}
      {model.undated.length > undatedLimit && <button type="button" className="k-load-more" onClick={() => setUndatedLimit(value => value + 24)}>Показать ещё без даты · осталось {model.undated.length - undatedLimit}</button>}
    </section>
  </div>;

  return <section className="k-calendar" aria-label="Календарь задач">
    <div className="k-section-toolbar">
      <div className="k-calendar-navigation">
        <button type="button" className="k-icon-button" onClick={() => changeMonth(-1)} aria-label={mode === 'week' ? 'Предыдущая неделя' : 'Предыдущий месяц'}><ChevronLeft size={18} /></button>
        <h2 aria-live="polite">{mode === 'week' ? calendarWeekRangeLabel(selectedDay) : calendarMonthLabel(month)}</h2>
        <button type="button" className="k-icon-button" onClick={() => changeMonth(1)} aria-label={mode === 'week' ? 'Следующая неделя' : 'Следующий месяц'}><ChevronRight size={18} /></button>
        <button type="button" className="k-button k-button-small" onClick={() => selectDay(today)}>Сегодня</button>
      </div>
      <div className="k-segmented" aria-label="Вид календаря">
        <button type="button" aria-pressed={mode === 'month'} onClick={() => setMode('month')}><CalendarDays size={15} />Месяц</button>
        <button type="button" aria-pressed={mode === 'week'} onClick={() => setMode('week')}><CalendarRange size={15} />Неделя</button>
        <button type="button" aria-pressed={mode === 'agenda'} onClick={() => setMode('agenda')}><List size={15} />Расписание</button>
      </div>
    </div>
    <div className="k-notice"><Clock3 size={16} /><p>Поля «Дедлайн» и «Когда начать» из карточек · Москва, UTC+3. {mode === 'agenda' ? 'В расписании показаны только задачи.' : FEED_NOTE[feed.state]} Ссылку на этот вид можно отправить коллеге — она открывается после входа в доску.</p></div>
    <div className="k-calendar-context" aria-label="Состояние календаря">
      <span>С датами: <strong>{model.datedCardCount}</strong> · всего задач: {cards.length}</span>
      <button type="button" className="k-button k-button-small" disabled={!model.undated.length} onClick={() => focusQueue('calendar-undated')}>Без даты · {model.undated.length}</button>
      <button type="button" className="k-button k-button-small" disabled={!model.overdue.length} onClick={() => focusQueue('calendar-overdue')}>Просрочено · {model.overdue.length}</button>
      {nearest && <button type="button" className="k-button k-button-small" onClick={() => { selectDay(nearest.day); setMode('month'); }}>
        {calendarEntryIsPast(nearest, clock) ? 'К последней дате' : 'К ближайшей дате'} · {formatStamp(nearest.value, true)}<ArrowUpRight size={14} aria-hidden="true" />
      </button>}
    </div>
    {model.invalidDates.length > 0 && <div className="k-notice k-calendar-invalid" role="status"><AlertTriangle size={16} /><p>Задач с нераспознанной датой: {model.invalidDates.length}. Такие даты отмечены как «неизвестно». Задачи сохранены; открой карточку, чтобы проверить дату.</p></div>}
    {mode === 'month' && monthEntryCount === 0 && <p className="k-section-note" role="status">
      {model.entries.length ? 'В выбранном месяце дат нет. Просроченные задачи и очередь без даты остаются доступны ниже.' : cards.length ? 'Точные даты пока неизвестны. Задачи доступны в открытой очереди «Без даты».' : 'По текущим фильтрам задач нет.'}
    </p>}
    {attentionFirst && attention}
    {mode === 'week' && <div className="k-panel k-calendar-week">
      {weekCells.map(day => {
        const entries = model.byDay.get(day) ?? [];
        const external = externalByDay.get(day) ?? [];
        return <section key={day} className={`k-week-day${day === today ? ' is-today' : ''}${day === selectedDay ? ' is-selected' : ''}`} aria-label={calendarDayLabel(day)}>
          <button type="button" className="k-week-day-head" onClick={() => selectDay(day)} aria-pressed={day === selectedDay} aria-current={day === today ? 'date' : undefined}>
            <span>{calendarDayLabel(day)}</span>{entries.length + external.length > 0 && <span className="k-count">{entries.length + external.length}</span>}
          </button>
          {entries.map(entry => eventRow(entry))}
          {external.map(event => <ExternalEvent key={event.id} event={event} />)}
          {!entries.length && !external.length && <p className="k-section-note">Свободно</p>}
        </section>;
      })}
    </div>}
    {mode === 'month' && <div className="k-calendar-layout">
      <div className="k-panel k-calendar-month">
        <div className="k-weekdays" aria-hidden="true">{['ПН', 'ВТ', 'СР', 'ЧТ', 'ПТ', 'СБ', 'ВС'].map(day => <span key={day}>{day}</span>)}</div>
        <div className="k-calendar-grid">
          {cells.map(day => {
            const entries = model.byDay.get(day) ?? [];
            const external = externalByDay.get(day) ?? [];
            const taskCount = new Set(entries.map(entry => entry.card.id)).size;
            const outside = day.slice(0, 7) !== month.slice(0, 7);
            return <button type="button" key={day} className={`k-calendar-cell${outside ? ' is-outside' : ''}${day === today ? ' is-today' : ''}${day === selectedDay ? ' is-selected' : ''}`}
              onClick={() => selectDay(day)} aria-pressed={day === selectedDay} aria-current={day === today ? 'date' : undefined}
              aria-label={`${calendarDayLabel(day)}. Задач: ${taskCount}. Дат: ${entries.length}${external.length ? `. Событий календаря: ${external.length}` : ''}`}>
              <span className="k-cell-day">{Number(day.slice(8))}</span>
              <span className="k-cell-events" aria-hidden="true">{entries.slice(0, 2).map(entry => <span key={entry.id} className={isCalendarCardClosed(entry.card) ? 'is-closed' : ''}>
                <span className="k-calendar-kind" data-kind={entry.kind}>{kindLabel(entry.kind)}</span> {entry.card.title}
              </span>)}{entries.length < 2 && external.slice(0, 2 - entries.length).map(event => <span key={event.id} className="is-external">
                <span className="k-calendar-kind" data-kind="external">Календарь</span> {event.title || 'Без названия'}
              </span>)}{entries.length + external.length > 2 && <small>ещё: {entries.length + external.length - 2}</small>}</span>
              {taskCount > 0 && <span className="k-cell-count" aria-hidden="true">{taskCount}</span>}
            </button>;
          })}
        </div>
      </div>
      <aside className="k-panel k-day-agenda" aria-label={`Задачи на ${calendarDayLabel(selectedDay)}`}>
        <div className="k-panel-head"><div><span className="k-eyebrow">ВЫБРАННЫЙ ДЕНЬ</span><h2>{calendarDayLabel(selectedDay)}</h2><p>Задач: {selectedTaskCount} · дат: {selectedEntries.length}{selectedExternal.length ? ` · событий календаря: ${selectedExternal.length}` : ''}</p></div></div>
        {selectedEntries.length ? selectedEntries.map(entry => eventRow(entry)) : !selectedExternal.length && <div className="k-empty k-empty-small"><CalendarDays size={28} /><h3>На этот день дат нет</h3><p>«Дедлайн» и «Когда начать» задаются в карточке. Недатированные задачи остаются в открытой очереди.</p></div>}
        {selectedExternal.map(event => <ExternalEvent key={event.id} event={event} />)}
      </aside>
    </div>}
    {mode === 'agenda' && <div className="k-panel k-agenda-list">
      <div className="k-panel-head"><div><h2>Предстоящие даты</h2><p>Поля «Дедлайн» и «Когда начать» по текущим фильтрам, по Москве</p></div><span className="k-count">{model.upcoming.length}</span></div>
      {model.upcoming.length ? model.upcoming.slice(0, upcomingLimit).map(entry => eventRow(entry, true)) : <p className="k-section-note">Предстоящие даты неизвестны. Прошедшие даты и задачи без даты сохранены ниже.</p>}
      {model.upcoming.length > upcomingLimit && <button type="button" className="k-load-more" onClick={() => setUpcomingLimit(value => value + 40)}>Показать ещё предстоящие · осталось {model.upcoming.length - upcomingLimit}</button>}
      <div className="k-panel-head"><div><h2>Прошедшие даты</h2><p>От недавних к ранним. Прошедший план не означает завершение задачи.</p></div><span className="k-count">{model.past.length}</span></div>
      {model.past.length ? model.past.slice(0, pastLimit).map(entry => eventRow(entry, true)) : <p className="k-section-note">Прошедших дат по этим фильтрам нет.</p>}
      {model.past.length > pastLimit && <button type="button" className="k-load-more" onClick={() => setPastLimit(value => value + 40)}>Показать ещё прошедшие · осталось {model.past.length - pastLimit}</button>}
    </div>}
    {!attentionFirst && attention}
  </section>;
}
