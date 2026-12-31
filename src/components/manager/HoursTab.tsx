import {
  CalendarClock,
  Clock,
  Copy,
  Lock,
  Power,
  RotateCcw,
  Timer,
  Unlock,
  X,
} from 'lucide-react';
import {
  parseTimeToMinutes,
  WEEKDAY_LABELS,
} from '../../lib/delivery';
import type {
  StoreManualOverride,
  StoreOpenStatus,
  WeekdayKey,
  WeeklySchedule,
} from '../../types';

interface HoursTabProps {
  nowMs: number;
  liveStoreStatus: StoreOpenStatus;
  scheduleEnabled: boolean;
  onChangeScheduleEnabled: (val: boolean) => void;
  manualOverride: StoreManualOverride;
  openingTime: string;
  onChangeOpeningTime: (val: string) => void;
  closingTime: string;
  onChangeClosingTime: (val: string) => void;
  weeklySchedule: WeeklySchedule;
  onChangeWeeklySchedule: (next: WeeklySchedule) => void;
  closedMessage: string;
  onChangeClosedMessage: (val: string) => void;
  togglingStoreOpen: boolean;
  savingSettings: boolean;
  hoursNotice: string;
  onDismissNotice: () => void;
  onSetOverrideMode: (mode: StoreManualOverride, durationMinutes?: number | null) => void;
  onSaveSettings: (e: React.FormEvent) => void;
}

function getSegments(
  open: boolean,
  openStr: string,
  closeStr: string
): Array<{ leftPct: number; widthPct: number }> {
  if (!open) return [];
  const openMin = parseTimeToMinutes(openStr);
  const closeMin = parseTimeToMinutes(closeStr);
  if (openMin === null || closeMin === null || openMin === closeMin) {
    return [{ leftPct: 0, widthPct: 100 }];
  }
  if (openMin < closeMin) {
    return [
      {
        leftPct: (openMin / 1440) * 100,
        widthPct: ((closeMin - openMin) / 1440) * 100,
      },
    ];
  }
  // Overnight shift wraps past midnight
  return [
    { leftPct: (openMin / 1440) * 100, widthPct: ((1440 - openMin) / 1440) * 100 },
    { leftPct: 0, widthPct: (closeMin / 1440) * 100 },
  ];
}

export function HoursTab({
  nowMs,
  liveStoreStatus,
  scheduleEnabled,
  onChangeScheduleEnabled,
  manualOverride,
  openingTime,
  onChangeOpeningTime,
  closingTime,
  onChangeClosingTime,
  weeklySchedule,
  onChangeWeeklySchedule,
  closedMessage,
  onChangeClosedMessage,
  togglingStoreOpen,
  savingSettings,
  hoursNotice,
  onDismissNotice,
  onSetOverrideMode,
  onSaveSettings,
}: HoursTabProps) {
  const now = new Date(nowMs);
  const todayKey = String(now.getDay()) as WeekdayKey;
  const todaySched = weeklySchedule[todayKey];
  const clockStr = now.toLocaleTimeString('pt-BR', {
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });
  const nowPct = ((now.getHours() * 60 + now.getMinutes()) / 1440) * 100;
  const todaySegments = scheduleEnabled
    ? getSegments(todaySched.open, todaySched.openingTime, todaySched.closingTime)
    : [{ leftPct: 0, widthPct: 100 }];

  const effectiveMode = liveStoreStatus.mode;

  function updateDay(
    key: WeekdayKey,
    patch: Partial<{ open: boolean; openingTime: string; closingTime: string }>
  ) {
    onChangeWeeklySchedule({
      ...weeklySchedule,
      [key]: { ...weeklySchedule[key], ...patch },
    });
  }

  function applyUniformToAll() {
    const next = { ...weeklySchedule };
    for (const { key } of WEEKDAY_LABELS) {
      next[key] = {
        open: true,
        openingTime,
        closingTime,
      };
    }
    onChangeWeeklySchedule(next);
  }

  function applyWeekdayWeekendPreset() {
    const next = { ...weeklySchedule };
    for (const { key } of WEEKDAY_LABELS) {
      const isWeekend = key === '0' || key === '5' || key === '6';
      next[key] = isWeekend
        ? { open: true, openingTime: '10:00', closingTime: '23:00' }
        : { open: true, openingTime: '09:00', closingTime: '22:00' };
    }
    onChangeWeeklySchedule(next);
  }

  const modeBadge =
    effectiveMode === 'force_open'
      ? { label: 'Abertura Manual', cls: 'bg-emerald-700 text-white' }
      : effectiveMode === 'force_closed'
        ? { label: 'Fechamento Manual', cls: 'bg-red-700 text-white' }
        : { label: 'Modo Automático', cls: 'bg-neutral-900 text-yellow-300' };

  return (
    <section className="space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="font-display text-2xl font-bold text-neutral-900">
            Central Inteligente de Horários
          </h1>
          <p className="text-sm text-neutral-500">
            Configure a agenda automática por dia da semana e assuma o controle manual para abrir ou fechar na hora — mesmo fora ou dentro do horário marcado.
          </p>
        </div>

        <div className="inline-flex items-center gap-2 px-3.5 py-2 rounded-xl bg-white border border-neutral-200 text-xs font-bold text-neutral-900 tabular-nums">
          <Clock className="w-4 h-4 text-red-600" />
          <span>Agora: {clockStr}</span>
        </div>
      </div>

      {hoursNotice && (
        <div className="flex items-center justify-between gap-3 px-4 py-2.5 bg-green-50 border border-green-200 text-green-900 text-xs font-semibold rounded-xl">
          <span>{hoursNotice}</span>
          <button
            type="button"
            onClick={onDismissNotice}
            className="p-1 text-green-700 hover:text-green-950 cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      )}

      {/* Live Master Control Card */}
      <div
        className={`border-2 rounded-2xl p-5 sm:p-6 space-y-5 ${
          liveStoreStatus.isOpen
            ? 'bg-emerald-50/70 border-emerald-300'
            : 'bg-red-50/70 border-red-300'
        }`}
      >
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="space-y-1.5">
            <div className="flex flex-wrap items-center gap-2">
              <span
                className={`text-[11px] font-extrabold uppercase tracking-wide px-2.5 py-0.5 rounded-full ${
                  liveStoreStatus.isOpen
                    ? 'bg-emerald-600 text-white'
                    : 'bg-red-600 text-white'
                }`}
              >
                {liveStoreStatus.isOpen ? 'ABERTA NA VITRINE' : 'FECHADA NA VITRINE'}
              </span>
              <span
                className={`text-[11px] font-bold px-2.5 py-0.5 rounded-full ${modeBadge.cls}`}
              >
                {modeBadge.label}
              </span>
            </div>

            <h2 className="font-display text-xl sm:text-2xl font-extrabold text-neutral-900">
              {liveStoreStatus.isOpen
                ? effectiveMode === 'force_open'
                  ? 'Aberta manualmente pelo gerente'
                  : 'Aberta automaticamente pela agenda'
                : effectiveMode === 'force_closed'
                  ? 'Fechada manualmente pelo gerente'
                  : liveStoreStatus.reason === 'closed_day'
                    ? 'Hoje é dia de folga na agenda'
                    : 'Fechada (fora do horário marcado)'}
            </h2>
            <p className="text-sm text-neutral-700">{liveStoreStatus.detailLabel}</p>
            <p className="text-xs font-semibold text-neutral-600 inline-flex items-center gap-1.5">
              <Timer className="w-3.5 h-3.5" />
              {liveStoreStatus.nextChangeLabel}
            </p>
          </div>

          {effectiveMode !== 'auto' && (
            <button
              type="button"
              disabled={togglingStoreOpen}
              onClick={() => onSetOverrideMode('auto', null)}
              className="inline-flex items-center gap-1.5 px-4 py-2.5 bg-white hover:bg-neutral-50 border border-neutral-300 text-neutral-900 text-xs font-bold rounded-xl cursor-pointer shadow-xs"
            >
              <RotateCcw className="w-3.5 h-3.5" />
              Voltar ao automático agora
            </button>
          )}
        </div>

        {/* 3-Way Master Override Buttons */}
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
          <button
            type="button"
            disabled={togglingStoreOpen}
            onClick={() => onSetOverrideMode('force_open', null)}
            className={`min-h-[60px] px-4 py-3 rounded-xl border-2 text-left transition-all cursor-pointer flex items-center gap-3 ${
              effectiveMode === 'force_open'
                ? 'bg-emerald-600 border-emerald-700 text-white shadow-sm'
                : 'bg-white border-emerald-200 hover:border-emerald-400 text-neutral-900'
            }`}
          >
            <Unlock
              className={`w-5 h-5 shrink-0 ${
                effectiveMode === 'force_open' ? 'text-white' : 'text-emerald-600'
              }`}
            />
            <div>
              <p className="text-sm font-extrabold leading-tight">Abrir Manual</p>
              <p
                className={`text-[11px] mt-0.5 ${
                  effectiveMode === 'force_open' ? 'text-emerald-100' : 'text-neutral-500'
                }`}
              >
                Abre mesmo fora do horário
              </p>
            </div>
          </button>

          <button
            type="button"
            disabled={togglingStoreOpen}
            onClick={() => onSetOverrideMode('auto', null)}
            className={`min-h-[60px] px-4 py-3 rounded-xl border-2 text-left transition-all cursor-pointer flex items-center gap-3 ${
              effectiveMode === 'auto'
                ? 'bg-neutral-900 border-neutral-900 text-white shadow-sm'
                : 'bg-white border-neutral-300 hover:border-neutral-500 text-neutral-900'
            }`}
          >
            <CalendarClock
              className={`w-5 h-5 shrink-0 ${
                effectiveMode === 'auto' ? 'text-yellow-300' : 'text-neutral-700'
              }`}
            />
            <div>
              <p className="text-sm font-extrabold leading-tight">Automático</p>
              <p
                className={`text-[11px] mt-0.5 ${
                  effectiveMode === 'auto' ? 'text-neutral-300' : 'text-neutral-500'
                }`}
              >
                Segue o horário marcado
              </p>
            </div>
          </button>

          <button
            type="button"
            disabled={togglingStoreOpen}
            onClick={() => onSetOverrideMode('force_closed', null)}
            className={`min-h-[60px] px-4 py-3 rounded-xl border-2 text-left transition-all cursor-pointer flex items-center gap-3 ${
              effectiveMode === 'force_closed'
                ? 'bg-red-600 border-red-700 text-white shadow-sm'
                : 'bg-white border-red-200 hover:border-red-400 text-neutral-900'
            }`}
          >
            <Lock
              className={`w-5 h-5 shrink-0 ${
                effectiveMode === 'force_closed' ? 'text-white' : 'text-red-600'
              }`}
            />
            <div>
              <p className="text-sm font-extrabold leading-tight">Fechar Manual</p>
              <p
                className={`text-[11px] mt-0.5 ${
                  effectiveMode === 'force_closed' ? 'text-red-100' : 'text-neutral-500'
                }`}
              >
                Fecha mesmo no horário aberto
              </p>
            </div>
          </button>
        </div>

        {/* Quick Timed Override Chips */}
        <div className="pt-3 border-t border-black/10 space-y-2">
          <p className="text-[11px] font-bold text-neutral-700">
            Atalhos com retorno automático (não esquece de desfazer):
          </p>
          <div className="flex flex-wrap gap-2">
            {[
              { label: 'Fechar 30 min', mode: 'force_closed' as const, mins: 30, cls: 'bg-white border-red-200 text-red-700 hover:bg-red-50' },
              { label: 'Fechar 1 hora', mode: 'force_closed' as const, mins: 60, cls: 'bg-white border-red-200 text-red-700 hover:bg-red-50' },
              { label: 'Fechar 2 horas', mode: 'force_closed' as const, mins: 120, cls: 'bg-white border-red-200 text-red-700 hover:bg-red-50' },
              { label: 'Abrir +1 hora', mode: 'force_open' as const, mins: 60, cls: 'bg-white border-emerald-200 text-emerald-800 hover:bg-emerald-50' },
              { label: 'Abrir +2 horas', mode: 'force_open' as const, mins: 120, cls: 'bg-white border-emerald-200 text-emerald-800 hover:bg-emerald-50' },
            ].map((chip) => (
              <button
                key={chip.label}
                type="button"
                disabled={togglingStoreOpen}
                onClick={() => onSetOverrideMode(chip.mode, chip.mins)}
                className={`px-3 py-1.5 rounded-lg border text-xs font-bold cursor-pointer transition-colors ${chip.cls}`}
              >
                {chip.label}
              </button>
            ))}
          </div>
        </div>

        {/* 24h Live Day Timeline */}
        <div className="pt-3 border-t border-black/10 space-y-2">
          <div className="flex items-center justify-between text-[11px] font-semibold text-neutral-600">
            <span>Linha do tempo de hoje</span>
            <span className="tabular-nums">
              {scheduleEnabled
                ? todaySched.open
                  ? `Agenda: ${todaySched.openingTime} às ${todaySched.closingTime}`
                  : 'Agenda: Folga hoje'
                : 'Agenda automática desativada'}
            </span>
          </div>
          <div className="relative h-5 rounded-full bg-neutral-200/90 overflow-hidden">
            {todaySegments.map((seg, i) => (
              <div
                key={i}
                style={{ left: `${seg.leftPct}%`, width: `${seg.widthPct}%` }}
                className={`absolute top-0 bottom-0 transition-all ${
                  effectiveMode === 'force_closed'
                    ? 'bg-red-400/50'
                    : effectiveMode === 'force_open'
                      ? 'bg-emerald-500'
                      : 'bg-emerald-500/85'
                }`}
              />
            ))}
            {effectiveMode === 'force_open' && (
              <div className="absolute inset-0 border-2 border-emerald-700 rounded-full pointer-events-none" />
            )}
            <div
              style={{ left: `${nowPct}%` }}
              className="absolute top-0 bottom-0 w-0.5 bg-neutral-950 shadow-sm"
              title={`Agora: ${clockStr}`}
            >
              <span className="absolute -top-0.5 -left-1 w-2.5 h-2.5 rounded-full bg-yellow-400 border border-neutral-950" />
            </div>
          </div>
          <div className="flex justify-between text-[10px] text-neutral-500 tabular-nums font-medium">
            <span>00h</span>
            <span>06h</span>
            <span>12h</span>
            <span>18h</span>
            <span>24h</span>
          </div>
        </div>
      </div>

      {/* Automatic Weekly Schedule Form */}
      <form
        onSubmit={onSaveSettings}
        className="bg-white border border-neutral-200 rounded-2xl p-5 sm:p-6 space-y-5"
      >
        <div className="flex flex-wrap items-start justify-between gap-4 pb-4 border-b border-neutral-100">
          <div>
            <h3 className="font-display text-base font-bold text-neutral-900">
              Agenda Automática por Dia da Semana
            </h3>
            <p className="text-xs text-neutral-500 mt-0.5">
              A loja abre e fecha sozinha nos horários abaixo. Mesmo assim, os botões manuais acima sempre têm prioridade imediata.
            </p>
          </div>
          <label className="inline-flex items-center gap-2 text-xs font-bold text-neutral-900 cursor-pointer shrink-0 bg-neutral-100 px-3 py-2 rounded-xl">
            <input
              type="checkbox"
              checked={scheduleEnabled}
              onChange={(e) => onChangeScheduleEnabled(e.target.checked)}
              className="rounded border-neutral-300 accent-red-600 w-4 h-4"
            />
            Ativar agenda automática
          </label>
        </div>

        {/* Quick Global Apply + Presets */}
        <div className="bg-neutral-50 border border-neutral-200 rounded-xl p-4 space-y-3">
          <div className="flex flex-wrap items-end gap-3">
            <div>
              <label className="block text-[11px] font-semibold text-neutral-600 mb-1">
                Abertura padrão
              </label>
              <input
                type="time"
                value={openingTime}
                onChange={(e) => onChangeOpeningTime(e.target.value)}
                className="px-3 py-2 text-sm font-bold border border-neutral-300 rounded-lg bg-white tabular-nums"
              />
            </div>
            <div>
              <label className="block text-[11px] font-semibold text-neutral-600 mb-1">
                Fechamento padrão
              </label>
              <input
                type="time"
                value={closingTime}
                onChange={(e) => onChangeClosingTime(e.target.value)}
                className="px-3 py-2 text-sm font-bold border border-neutral-300 rounded-lg bg-white tabular-nums"
              />
            </div>
            <button
              type="button"
              onClick={applyUniformToAll}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 bg-neutral-900 hover:bg-neutral-800 text-white text-xs font-bold rounded-lg cursor-pointer"
            >
              <Copy className="w-3.5 h-3.5" />
              Aplicar a todos os dias
            </button>
            <button
              type="button"
              onClick={applyWeekdayWeekendPreset}
              className="px-3.5 py-2 bg-white hover:bg-yellow-50 border border-neutral-300 text-neutral-800 text-xs font-bold rounded-lg cursor-pointer"
            >
              Modelo: Fim de semana até 23h
            </button>
          </div>
        </div>

        {/* 7-Day Rows */}
        <div className={`divide-y divide-neutral-100 border border-neutral-200 rounded-xl overflow-hidden ${!scheduleEnabled ? 'opacity-60' : ''}`}>
          {WEEKDAY_LABELS.map(({ key, short, full }) => {
            const day = weeklySchedule[key];
            const isToday = key === todayKey;
            return (
              <div
                key={key}
                className={`flex flex-wrap items-center justify-between gap-3 px-4 py-3 ${
                  isToday ? 'bg-yellow-50/70' : 'bg-white'
                }`}
              >
                <div className="flex items-center gap-3 min-w-[155px]">
                  <label className="inline-flex items-center gap-2 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={day.open}
                      onChange={(e) => updateDay(key, { open: e.target.checked })}
                      className="accent-emerald-600 w-4 h-4 rounded"
                    />
                    <span className="text-sm font-bold text-neutral-900">
                      <span className="hidden sm:inline">{full}</span>
                      <span className="sm:hidden">{short}</span>
                    </span>
                  </label>
                  {isToday && (
                    <span className="text-[10px] font-extrabold uppercase bg-yellow-400 text-red-950 px-2 py-0.5 rounded-full">
                      Hoje
                    </span>
                  )}
                </div>

                {day.open ? (
                  <div className="flex items-center gap-2 text-xs">
                    <input
                      type="time"
                      aria-label={`Abertura ${full}`}
                      value={day.openingTime}
                      onChange={(e) => updateDay(key, { openingTime: e.target.value })}
                      className="px-2.5 py-1.5 font-bold border border-neutral-300 rounded-lg bg-white tabular-nums"
                    />
                    <span className="text-neutral-500 font-semibold">às</span>
                    <input
                      type="time"
                      aria-label={`Fechamento ${full}`}
                      value={day.closingTime}
                      onChange={(e) => updateDay(key, { closingTime: e.target.value })}
                      className="px-2.5 py-1.5 font-bold border border-neutral-300 rounded-lg bg-white tabular-nums"
                    />
                  </div>
                ) : (
                  <span className="text-xs font-bold text-red-700 bg-red-50 px-2.5 py-1 rounded-lg">
                    Fechado (folga)
                  </span>
                )}
              </div>
            );
          })}
        </div>

        {/* Custom Closed Message */}
        <div>
          <label className="block text-xs font-semibold text-neutral-700 mb-1.5">
            Aviso personalizado quando a loja estiver fechada (opcional)
          </label>
          <input
            type="text"
            maxLength={160}
            value={closedMessage}
            onChange={(e) => onChangeClosedMessage(e.target.value)}
            placeholder="Ex: Estamos reabastecendo os freezers! Voltamos já já às 14h."
            className="w-full px-3.5 py-2.5 text-sm border border-neutral-300 rounded-xl focus:outline-none focus:ring-2 focus:ring-red-600"
          />
        </div>

        <div className="flex flex-wrap items-center justify-between gap-3 pt-2 border-t border-neutral-100">
          <div className="inline-flex items-center gap-1.5 text-xs text-neutral-600">
            <Power className="w-3.5 h-3.5 text-neutral-500" />
            <span>
              Modo salvo:{' '}
              <strong className="text-neutral-900">
                {manualOverride === 'force_open'
                  ? 'Abertura Manual'
                  : manualOverride === 'force_closed'
                    ? 'Fechamento Manual'
                    : 'Automático'}
              </strong>
            </span>
          </div>

          <button
            type="submit"
            disabled={savingSettings}
            className="px-5 py-2.5 bg-red-600 hover:bg-red-700 text-white text-xs font-bold rounded-xl cursor-pointer shadow-xs"
          >
            {savingSettings ? 'Salvando...' : 'Salvar Agenda e Aviso'}
          </button>
        </div>
      </form>
    </section>
  );
}
