import { useEffect, useMemo, useState } from 'react';
import { ArrowDownLeft, Calculator, RotateCcw } from 'lucide-react';
import type { DeliveryZone } from '../../types';
import {
  calculateFreightBase,
  formatBRL,
  type FreightBaseConfig,
} from '../../lib/delivery';

export interface FreightCalcPrefs {
  roundTrip: boolean;
  routeFactor: string;
  fixedFee: string;
  maintenancePerKm: string;
  marginPercent: string;
}

const STORAGE_KEY = 'eskimofood_freight_calc_prefs';

export const DEFAULT_FREIGHT_CALC_PREFS: FreightCalcPrefs = {
  roundTrip: true,
  routeFactor: '1.3',
  fixedFee: '3.00',
  maintenancePerKm: '0.15',
  marginPercent: '20',
};

export function loadFreightCalcPrefs(): FreightCalcPrefs {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return DEFAULT_FREIGHT_CALC_PREFS;
    const parsed = JSON.parse(raw) as Partial<FreightCalcPrefs>;
    return {
      roundTrip:
        typeof parsed.roundTrip === 'boolean'
          ? parsed.roundTrip
          : DEFAULT_FREIGHT_CALC_PREFS.roundTrip,
      routeFactor:
        typeof parsed.routeFactor === 'string' && parsed.routeFactor.trim()
          ? parsed.routeFactor
          : DEFAULT_FREIGHT_CALC_PREFS.routeFactor,
      fixedFee:
        typeof parsed.fixedFee === 'string'
          ? parsed.fixedFee
          : DEFAULT_FREIGHT_CALC_PREFS.fixedFee,
      maintenancePerKm:
        typeof parsed.maintenancePerKm === 'string'
          ? parsed.maintenancePerKm
          : DEFAULT_FREIGHT_CALC_PREFS.maintenancePerKm,
      marginPercent:
        typeof parsed.marginPercent === 'string'
          ? parsed.marginPercent
          : DEFAULT_FREIGHT_CALC_PREFS.marginPercent,
    };
  } catch {
    return DEFAULT_FREIGHT_CALC_PREFS;
  }
}

export function parseFreightNumber(value: string, fallback = 0): number {
  const num = Number(String(value).replace(',', '.').trim());
  return Number.isFinite(num) ? Math.max(0, num) : fallback;
}

export function toFreightConfig(
  prefs: FreightCalcPrefs,
  fuelPricePerLiter: number,
  kmPerLiter: number
): FreightBaseConfig {
  return {
    fuelPricePerLiter,
    kmPerLiter,
    roundTrip: prefs.roundTrip,
    routeFactor: Math.max(1, parseFreightNumber(prefs.routeFactor, 1.3)),
    fixedFee: parseFreightNumber(prefs.fixedFee, 0),
    maintenancePerKm: parseFreightNumber(prefs.maintenancePerKm, 0),
    marginPercent: parseFreightNumber(prefs.marginPercent, 0),
  };
}

interface FreightBaseCalculatorProps {
  fuelPricePerLiter: number;
  kmPerLiter: number;
  zones: DeliveryZone[];
  prefs: FreightCalcPrefs;
  onPrefsChange: (next: FreightCalcPrefs) => void;
  onApplyToRadiusForm: (radiusKm: number, suggestedFee: number) => void;
}

const PRESET_DISTANCES = [1, 2, 3, 5, 7, 10];

function formatNumberBR(num: number, decimals = 1): string {
  return num.toFixed(decimals).replace('.', ',');
}

export function FreightBaseCalculator({
  fuelPricePerLiter,
  kmPerLiter,
  zones,
  prefs,
  onPrefsChange,
  onApplyToRadiusForm,
}: FreightBaseCalculatorProps) {
  const [simKmInput, setSimKmInput] = useState('3');

  useEffect(() => {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(prefs));
    } catch {
      // Ignore storage quota errors
    }
  }, [prefs]);

  const config = useMemo(
    () => toFreightConfig(prefs, fuelPricePerLiter, kmPerLiter),
    [prefs, fuelPricePerLiter, kmPerLiter]
  );

  const simKm = parseFreightNumber(simKmInput, 0);
  const simBreakdown = useMemo(
    () => calculateFreightBase(simKm, config),
    [simKm, config]
  );

  const activeRadiusZones = useMemo(
    () =>
      [...zones]
        .filter((z) => z.active && typeof z.maxKm === 'number' && z.maxKm > 0)
        .sort((a, b) => (a.maxKm ?? 999) - (b.maxKm ?? 999)),
    [zones]
  );

  const referenceRows = useMemo(() => {
    const distanceSet = new Set<number>(PRESET_DISTANCES);
    for (const z of activeRadiusZones) {
      if (z.maxKm && z.maxKm > 0) distanceSet.add(z.maxKm);
    }
    return Array.from(distanceSet)
      .sort((a, b) => a - b)
      .map((km) => {
        const breakdown = calculateFreightBase(km, config);
        // Find the smallest active radius that covers this distance
        const matchingZone =
          activeRadiusZones.find((z) => (z.maxKm ?? 0) >= km) ?? null;
        return { km, breakdown, matchingZone };
      });
  }, [activeRadiusZones, config]);

  const updatePref = <K extends keyof FreightCalcPrefs>(
    key: K,
    value: FreightCalcPrefs[K]
  ) => {
    onPrefsChange({ ...prefs, [key]: value });
  };

  return (
    <div className="bg-white border border-neutral-200 rounded-2xl p-5 space-y-5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex items-start gap-2.5">
          <div className="w-9 h-9 rounded-xl bg-red-50 text-red-600 flex items-center justify-center shrink-0">
            <Calculator className="w-4.5 h-4.5" />
          </div>
          <div>
            <h2 className="font-display text-base font-bold text-neutral-900">
              Calculadora Base de Frete (Referência para o Gestor)
            </h2>
            <p className="text-xs text-neutral-500">
              Simule o custo real por km usando sua gasolina ({formatBRL(fuelPricePerLiter)}/L ·{' '}
              {formatNumberBR(kmPerLiter, kmPerLiter % 1 === 0 ? 0 : 1)} km/L) + saída do entregador, desgaste e margem.
            </p>
          </div>
        </div>

        <button
          type="button"
          onClick={() => onPrefsChange(DEFAULT_FREIGHT_CALC_PREFS)}
          className="inline-flex items-center gap-1.5 px-3 py-1.5 text-[11px] font-semibold text-neutral-600 hover:text-neutral-900 border border-neutral-200 rounded-lg cursor-pointer"
        >
          <RotateCcw className="w-3.5 h-3.5" />
          Restaurar padrão
        </button>
      </div>

      {/* Inputs + Live Breakdown */}
      <div className="grid grid-cols-1 xl:grid-cols-12 gap-5">
        <div className="xl:col-span-7 space-y-4">
          {/* Distance & presets */}
          <div className="space-y-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <label className="text-xs font-semibold text-neutral-700">
                Distância para simular (km no mapa, só ida)
              </label>
              <label className="inline-flex items-center gap-2 text-xs font-medium text-neutral-700 cursor-pointer select-none">
                <input
                  type="checkbox"
                  checked={prefs.roundTrip}
                  onChange={(e) => updatePref('roundTrip', e.target.checked)}
                  className="accent-red-600 w-4 h-4 rounded"
                />
                Considerar ida e volta
              </label>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <input
                type="text"
                inputMode="decimal"
                value={simKmInput}
                onChange={(e) => setSimKmInput(e.target.value)}
                placeholder="3"
                className="w-24 px-3 py-2 text-sm font-bold text-neutral-900 border border-neutral-300 rounded-lg tabular-nums focus:outline-none focus:ring-2 focus:ring-red-600"
              />
              {PRESET_DISTANCES.map((d) => {
                const active = Math.abs(simKm - d) < 0.001;
                return (
                  <button
                    key={d}
                    type="button"
                    onClick={() => setSimKmInput(String(d))}
                    className={`px-3 py-2 text-xs font-bold rounded-lg border cursor-pointer tabular-nums transition-colors ${
                      active
                        ? 'bg-red-600 border-red-600 text-white'
                        : 'bg-neutral-50 border-neutral-200 text-neutral-700 hover:border-red-300 hover:text-red-700'
                    }`}
                  >
                    {d} km
                  </button>
                );
              })}
            </div>
          </div>

          {/* Cost baseline parameters */}
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
            <div>
              <label className="block text-[11px] font-medium text-neutral-700 mb-1">
                Taxa fixa / saída (R$)
              </label>
              <input
                type="text"
                inputMode="decimal"
                value={prefs.fixedFee}
                onChange={(e) => updatePref('fixedFee', e.target.value)}
                placeholder="3,00"
                className="w-full px-3 py-2 text-sm border border-neutral-300 rounded-lg tabular-nums focus:outline-none focus:ring-2 focus:ring-red-600"
              />
            </div>
            <div>
              <label className="block text-[11px] font-medium text-neutral-700 mb-1">
                Desgaste (R$/km)
              </label>
              <input
                type="text"
                inputMode="decimal"
                value={prefs.maintenancePerKm}
                onChange={(e) => updatePref('maintenancePerKm', e.target.value)}
                placeholder="0,15"
                className="w-full px-3 py-2 text-sm border border-neutral-300 rounded-lg tabular-nums focus:outline-none focus:ring-2 focus:ring-red-600"
              />
            </div>
            <div>
              <label className="block text-[11px] font-medium text-neutral-700 mb-1">
                Fator rota (ruas)
              </label>
              <input
                type="text"
                inputMode="decimal"
                value={prefs.routeFactor}
                onChange={(e) => updatePref('routeFactor', e.target.value)}
                placeholder="1,3"
                className="w-full px-3 py-2 text-sm border border-neutral-300 rounded-lg tabular-nums focus:outline-none focus:ring-2 focus:ring-red-600"
              />
            </div>
            <div>
              <label className="block text-[11px] font-medium text-neutral-700 mb-1">
                Margem desejada (%)
              </label>
              <input
                type="text"
                inputMode="decimal"
                value={prefs.marginPercent}
                onChange={(e) => updatePref('marginPercent', e.target.value)}
                placeholder="20"
                className="w-full px-3 py-2 text-sm border border-neutral-300 rounded-lg tabular-nums focus:outline-none focus:ring-2 focus:ring-red-600"
              />
            </div>
          </div>
          <p className="text-[11px] text-neutral-500">
            Dica: o fator de rota (padrão 1,3×) compensa curvas e ruas reais em comparação com o círculo reto do mapa. Use <strong>1,0</strong> para linha reta exata.
          </p>
        </div>

        {/* Live Result Card */}
        <div className="xl:col-span-5 bg-neutral-50 border border-neutral-200 rounded-xl p-4 flex flex-col justify-between gap-3">
          <div className="space-y-2 text-xs">
            <div className="flex items-center justify-between text-neutral-600">
              <span>Distância real considerada</span>
              <span className="font-semibold text-neutral-900 tabular-nums">
                {formatNumberBR(simBreakdown.totalKm)} km{' '}
                <span className="text-neutral-500 font-normal">
                  ({prefs.roundTrip ? 'ida/volta' : 'só ida'})
                </span>
              </span>
            </div>
            <div className="flex items-center justify-between text-neutral-600">
              <span>
                Combustível ({formatNumberBR(simBreakdown.litersUsed, 2)} L)
              </span>
              <span className="font-semibold text-neutral-900 tabular-nums">
                {formatBRL(simBreakdown.fuelCost)}
              </span>
            </div>
            <div className="flex items-center justify-between text-neutral-600">
              <span>Desgaste / manutenção</span>
              <span className="font-semibold text-neutral-900 tabular-nums">
                {formatBRL(simBreakdown.maintenanceCost)}
              </span>
            </div>
            <div className="flex items-center justify-between text-neutral-600">
              <span>Taxa fixa / saída</span>
              <span className="font-semibold text-neutral-900 tabular-nums">
                {formatBRL(simBreakdown.fixedCost)}
              </span>
            </div>
            <div className="flex items-center justify-between pt-2 border-t border-neutral-200 text-neutral-700 font-semibold">
              <span>Custo mínimo (empate)</span>
              <span className="tabular-nums text-neutral-900">
                {formatBRL(simBreakdown.breakEvenCost)}
              </span>
            </div>
            <div className="flex items-center justify-between text-neutral-600">
              <span>Margem ({formatNumberBR(config.marginPercent, 0)}%)</span>
              <span className="font-semibold text-green-700 tabular-nums">
                + {formatBRL(simBreakdown.marginValue)}
              </span>
            </div>
          </div>

          <div className="bg-yellow-50 border border-yellow-200 rounded-xl p-3 flex items-center justify-between gap-3">
            <div>
              <p className="text-[11px] font-semibold text-amber-900">
                Frete sugerido ({formatNumberBR(simKm, simKm % 1 === 0 ? 0 : 1)} km)
              </p>
              <p className="font-display text-2xl font-extrabold text-red-700 tabular-nums leading-tight">
                {formatBRL(simBreakdown.suggestedFee)}
              </p>
            </div>
            <button
              type="button"
              disabled={simKm <= 0}
              onClick={() =>
                onApplyToRadiusForm(simKm, simBreakdown.suggestedFee)
              }
              className="inline-flex items-center gap-1.5 px-3.5 py-2 bg-red-600 hover:bg-red-700 disabled:opacity-50 text-white text-xs font-bold rounded-lg cursor-pointer whitespace-nowrap"
            >
              <ArrowDownLeft className="w-3.5 h-3.5" />
              Aplicar no raio
            </button>
          </div>
        </div>
      </div>

      {/* Reference Table */}
      <div className="space-y-2">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="text-xs font-bold text-neutral-800">
            Tabela Base de Referência por Distância
          </h3>
          <span className="text-[11px] text-neutral-500">
            Arredondado para cima em R$ 0,50 · Comparado com seus raios ativos
          </span>
        </div>

        <div className="overflow-x-auto border border-neutral-200 rounded-xl">
          <table className="w-full text-xs text-left">
            <thead className="bg-neutral-50 text-neutral-600 font-semibold border-b border-neutral-200">
              <tr>
                <th className="px-3 py-2.5 whitespace-nowrap">Raio</th>
                <th className="px-3 py-2.5 whitespace-nowrap">Km real</th>
                <th className="px-3 py-2.5 whitespace-nowrap">Gasolina</th>
                <th className="px-3 py-2.5 whitespace-nowrap">Custo mín.</th>
                <th className="px-3 py-2.5 whitespace-nowrap">Sugerido</th>
                <th className="px-3 py-2.5 whitespace-nowrap">Seu frete atual</th>
                <th className="px-3 py-2.5 text-right whitespace-nowrap">Ação</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-neutral-100">
              {referenceRows.map(({ km, breakdown, matchingZone }) => {
                const currentFee = matchingZone?.fee ?? null;
                const diffFromBreakEven =
                  currentFee !== null ? currentFee - breakdown.breakEvenCost : null;
                return (
                  <tr
                    key={km}
                    className="hover:bg-neutral-50/70 transition-colors"
                  >
                    <td className="px-3 py-2 font-bold text-neutral-900 tabular-nums whitespace-nowrap">
                      até {formatNumberBR(km, km % 1 === 0 ? 0 : 1)} km
                    </td>
                    <td className="px-3 py-2 text-neutral-600 tabular-nums whitespace-nowrap">
                      {formatNumberBR(breakdown.totalKm)} km
                    </td>
                    <td className="px-3 py-2 text-neutral-700 tabular-nums whitespace-nowrap">
                      {formatBRL(breakdown.fuelCost)}
                    </td>
                    <td className="px-3 py-2 text-neutral-800 font-medium tabular-nums whitespace-nowrap">
                      {formatBRL(breakdown.breakEvenCost)}
                    </td>
                    <td className="px-3 py-2 font-extrabold text-red-700 tabular-nums whitespace-nowrap">
                      {formatBRL(breakdown.suggestedFee)}
                    </td>
                    <td className="px-3 py-2 tabular-nums whitespace-nowrap">
                      {currentFee !== null && diffFromBreakEven !== null ? (
                        <div className="flex items-center gap-1.5">
                          <span className="font-semibold text-neutral-900">
                            {formatBRL(currentFee)}
                          </span>
                          <span
                            className={`text-[11px] font-semibold ${
                              diffFromBreakEven < 0
                                ? 'text-red-700'
                                : diffFromBreakEven < 1
                                  ? 'text-amber-700'
                                  : 'text-green-700'
                            }`}
                          >
                            ({diffFromBreakEven >= 0 ? '+' : ''}
                            {formatBRL(diffFromBreakEven)})
                          </span>
                        </div>
                      ) : (
                        <span className="text-neutral-400">Sem raio</span>
                      )}
                    </td>
                    <td className="px-3 py-2 text-right whitespace-nowrap">
                      <button
                        type="button"
                        onClick={() =>
                          onApplyToRadiusForm(km, breakdown.suggestedFee)
                        }
                        className="px-2.5 py-1 text-[11px] font-bold text-red-700 hover:text-white hover:bg-red-600 border border-red-200 rounded-lg cursor-pointer transition-colors"
                      >
                        Usar
                      </button>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}
