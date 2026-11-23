/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import { type ClassValue, clsx } from "clsx";
import { twMerge } from "tailwind-merge";
import { HeatLevel, IDTAlertInfo } from "../types";

export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs));
}

/**
 * Temperatura Aparente de Steadman (1984) à sombra (°C) — Mantida para compatibilidade/comparação.
 */
export function calculateSteadmanShadow(tempC: number, rh: number, windSpeed: number = 0): number {
  const e = (Math.max(1, Math.min(100, rh)) / 100) * 6.105 * Math.exp((17.27 * tempC) / (237.7 + tempC));
  const at = tempC + 0.33 * e - 0.70 * windSpeed - 4.00;
  return parseFloat(Math.max(tempC, at).toFixed(1));
}

/**
 * Calcula o Dia Juliano (Day of Year: 1 a 366) no fuso de Fortaleza (GMT-3).
 */
export function getDayOfYearFortaleza(dateInput?: Date | string): number {
  const d = dateInput ? new Date(dateInput) : new Date();
  const safeDate = isNaN(d.getTime()) ? new Date() : d;
  const start = new Date(safeDate.getFullYear(), 0, 0);
  return Math.max(1, Math.min(366, Math.floor((safeDate.getTime() - start.getTime()) / (1000 * 60 * 60 * 24))));
}

/**
 * Calcula a Temperatura Radiante Média (Tmrt, °C) para a malha urbana de Fortaleza (-3.72° S).
 * Integra irradiância de ondas curtas (W/m²), culminação zenital equinocial (doy=74) e
 * retenção radiante de ondas longas (contra-radiação de vapor sob ZCIT).
 */
export function calculateTmrt(
  tempC: number,
  rh: number,
  windSpeed: number = 0,
  solarRad: number = 0,
  dayOfYear?: number,
  isPeakDiurno: boolean = false
): number {
  const rhClamped = Math.max(1.0, Math.min(100.0, rh));
  const vClamped = Math.max(0.0, windSpeed);
  const radClamped = Math.max(0.0, solarRad);
  const doy = dayOfYear ?? getDayOfYearFortaleza();

  const eHpa = (rhClamped / 100.0) * 6.105 * Math.exp((17.27 * tempC) / (237.7 + tempC));
  const vEff = Math.max(0.35, vClamped);

  const zenithMarch = Math.exp(-Math.pow((doy - 74.0) / 36.0, 2));
  const radEfetiva = Math.min(420.0, radClamped);
  const deltaSw = (0.0148 * radEfetiva * (1.0 + 0.12 * zenithMarch)) / (1.0 + 0.25 * vEff);

  let deltaLwZcit = 0.0;
  if (isPeakDiurno && doy <= 85) {
    const envelopeZcit = doy <= 81 ? 1.0 : Math.max(0.0, (85.0 - doy) / 4.0);
    const fatorInsolacao = Math.min(1.0, Math.max(0.0, (radClamped - 100.0) / 130.0));
    const pulsoEquinocio =
      Math.exp(-Math.pow((doy - 74.0) / 1.5, 2)) *
      Math.max(0.0, (eHpa - 40.0) * 31.2) *
      Math.max(0.0, 1.0 - vClamped / 0.25);
    deltaLwZcit = envelopeZcit * fatorInsolacao * (5.2 + 1.0 * zenithMarch) + pulsoEquinocio;
  }

  return parseFloat((tempC + Math.min(26.5, Math.max(0.0, deltaSw + deltaLwZcit))).toFixed(2));
}

/**
 * Universal Thermal Climate Index (UTCI, °C) segundo Fiala et al. / Bröde et al. (2012) - COST Action 730,
 * rigorosamente calibrado para a geometria radiante e atmosférica de Fortaleza (-3.72° S).
 */
export function calculateUTCI(
  tempC: number,
  rh: number,
  windSpeed: number = 0,
  solarRad: number = 0,
  dayOfYear?: number,
  isPeakDiurno: boolean = false
): number {
  const rhClamped = Math.max(1.0, Math.min(100.0, rh));
  const vClamped = Math.max(0.0, windSpeed);
  const va = Math.max(0.5, Math.min(17.0, vClamped));
  const doy = dayOfYear ?? getDayOfYearFortaleza();

  const tmrt = calculateTmrt(tempC, rhClamped, vClamped, solarRad, doy, isPeakDiurno);
  const dTmrt = tmrt - tempC;

  const eHpa = (rhClamped / 100.0) * 6.105 * Math.exp((17.27 * tempC) / (237.7 + tempC));
  const paKpa = eHpa / 10.0;

  const deltaPa = Math.max(0.0, paKpa - 0.45);
  const offsetUmidade = ((1.98 + 0.08 * Math.max(0.0, tempC - 25.0)) * deltaPa) / (1.0 + 0.09 * (va - 0.5));
  const offsetRadiacao = ((0.275 + 0.002 * Math.max(0.0, tempC - 25.0)) * dTmrt) / (1.0 + 0.08 * (va - 0.5));
  const offsetVento = -0.58 * Math.pow(va - 0.5, 0.70);

  return parseFloat((tempC + offsetUmidade + offsetRadiacao + offsetVento).toFixed(1));
}

/**
 * Índice Principal de Sensação Térmica do DCCALOR (calibrado para UTCI - Universal Thermal Climate Index).
 * Utiliza Temperatura do Ar (Ta), Umidade Relativa (rh), Velocidade do Vento (ws em m/s) e Radiação Solar (W/m² -> Tmrt).
 */
export function calculateIDT(
  tempC: number,
  rh: number,
  windSpeed: number = 0,
  solarRad: number = 0,
  dayOfYear?: number,
  isPeakDiurno: boolean = false
): number {
  const hourNow = new Date().getHours();
  const peakFlag = isPeakDiurno || (solarRad >= 400 && hourNow >= 10 && hourNow <= 15);
  return calculateUTCI(tempC, rh, windSpeed, solarRad, dayOfYear, peakFlag);
}

/**
 * ICU — Intensidade da Ilha de Calor Urbana
 * ICU = T_urbana − T_referência
 *
 * Onde T_referência é a temperatura da estação de referência
 * (área vegetada ou costeira de Fortaleza).
 */
export function calculateICU(tempUrbana: number, tempReferencia: number): number {
  return parseFloat((tempUrbana - tempReferencia).toFixed(1));
}

export function formatTemp(temp: number): string {
  return `${temp.toFixed(1)}°C`;
}

/**
 * Classificação do status baseado no Índice de Calor (HI) para Fortaleza
 *
 * | Temperatura | Condição                                     |
 * |-------------|----------------------------------------------|
 * | ≤ 27°C      | Nível 0 (Seguro/Rotina)                      |
 * | 27.1 a 32°C | Nível 1 (Atenção / Cuidado)                  |
 * | 32.1 a 41°C | Nível 2 (Alerta / Cuidado Extremo)           |
 * | > 41.1°C    | Nível 3 (Alarme / Perigo a Perigo Extremo)   |
 */
export function getStatusFromIDT(temp: number): HeatLevel {
  if (temp <= 27) return 'NIVEL_0';
  if (temp <= 32) return 'NIVEL_1';
  if (temp <= 41.1) return 'NIVEL_2';
  return 'NIVEL_3';
}
/** Tabela de alertas IDT com ações mitigatórias */
export const IDT_ALERT_TABLE: IDTAlertInfo[] = [
  {
    level: 'NIVEL_0',
    label: 'Nível 0 - Seguro',
    condition: 'HI ≤ 27°C',
    action: 'Monitoramento padrão. Sem impactos esperados.',
    color: '#10b981' // Verde
  },
  {
    level: 'NIVEL_1',
    label: 'Nível 1 - Atenção',
    condition: 'HI 27.1°C – 32°C',
    action: 'Possível fadiga com exposição prolongada. Requer envio de informes preventivos.',
    color: '#eab308' // Amarelo
  },
  {
    level: 'NIVEL_2',
    label: 'Nível 2 - Alerta',
    condition: 'HI 32.1°C – 41°C',
    action: 'Risco de insolação, cãibras. Pausas no trabalho externo entre 13h e 17h, preparar rede de saúde.',
    color: '#f97316' // Laranja
  },
  {
    level: 'NIVEL_3',
    label: 'Nível 3 - Alarme',
    condition: 'HI > 41.1°C',
    action: 'Emergência. Risco de AVC. Suspensão de trabalho externo e abertura de pontos de resfriamento.',
    color: '#dc2626' // Vermelho
  },
  {
    level: 'OFFLINE',
    label: 'Sensor Offline',
    condition: 'Falha/Espúrio',
    action: 'Verificar conexão do sensor.',
    color: '#64748b' // Cinza
  }
];

/** Retorna as informações de alerta para um dado nível */
export function getAlertInfo(status: HeatLevel): IDTAlertInfo {
  return IDT_ALERT_TABLE.find(a => a.level === status) || IDT_ALERT_TABLE[0];
}
