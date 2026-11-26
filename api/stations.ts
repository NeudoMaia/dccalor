import {
  calcularTmrtObservatorio,
  calcularUTCIObservatorio,
  calcularSensacaoSteadman,
  obterDiaJulianoFortaleza,
} from './observatorioService.js';

interface StationData {
  id: string;
  name: string;
  lat: number;
  lng: number;
  temp: number;
  humidity: number;
  windSpeed: number;
  solarRadiation: number;
  idt: number;
  utci?: number;
  tmrt?: number;
  idtSteadman?: number;
  icu: number;
  avgAnomaly: number;
  status: string;
  primaryArea: string;
  secondaryAreas: string[];
  isIoT?: boolean;
  isReference?: boolean;
  measurementTimestamp?: string;
  deltaTSeconds?: number | null;
  qcTemporalFlag?: string;
}

// Memória de deduplicação de polling por estação (impede duplicatas de 30s / 180s)
const ultimoTimestampIntrinsecoPorEstacao: Record<string, number> = {};

/**
 * Converte qualquer data/timestamp para o fuso estrito America/Fortaleza (GMT-3)
 * e extrai a hora local (0-23) imune ao relógio UTC do container.
 */
function extrairTempoFortalezaGMT3(rawInput?: string | number | Date, gmtTag?: string): {
  isoGMT3: string;
  epochMs: number;
  horaLocalFortaleza: number;
  fusoValidoGMT3: boolean;
} {
  // Se o input vem da Plugfield com gmt === 'GMT-3', o timestamp/ISO já está deslocado no relógio local de Fortaleza (-03:00)
  if (rawInput !== undefined && rawInput !== null && gmtTag === 'GMT-3') {
    const d = new Date(rawInput);
    if (!isNaN(d.getTime())) {
      const yyyy = d.getUTCFullYear();
      const mm = String(d.getUTCMonth() + 1).padStart(2, '0');
      const dd = String(d.getUTCDate()).padStart(2, '0');
      const hh = String(d.getUTCHours()).padStart(2, '0');
      const mi = String(d.getUTCMinutes()).padStart(2, '0');
      const ss = String(d.getUTCSeconds()).padStart(2, '0');
      const isoGMT3 = `${yyyy}-${mm}-${dd}T${hh}:${mi}:${ss}-03:00`;
      const realEpochMs = new Date(isoGMT3).getTime();
      return {
        isoGMT3,
        epochMs: realEpochMs,
        horaLocalFortaleza: d.getUTCHours(),
        fusoValidoGMT3: true
      };
    }
  }

  const parsed = rawInput !== undefined && rawInput !== null ? new Date(rawInput) : new Date();
  const dataValida = isNaN(parsed.getTime()) ? new Date() : parsed;
  const epochMs = dataValida.getTime();

  const formatador = new Intl.DateTimeFormat('sv-SE', {
    timeZone: 'America/Fortaleza',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
    timeZoneName: 'longOffset'
  });

  const partes = formatador.formatToParts(dataValida);
  const mapa = Object.fromEntries(partes.map(p => [p.type, p.value]));
  const offset = (mapa.timeZoneName?.replace('GMT', '') || '-03:00').replace(/\u2212/g, '-');
  const fusoValidoGMT3 = offset === '-03:00';
  const isoGMT3 = `${mapa.year}-${mapa.month}-${ mapMonthOrDay(mapa.day)}T${mapa.hour}:${mapa.minute}:${mapa.second}${offset}`;
  const horaLocalFortaleza = parseInt(mapa.hour, 10);

  return { isoGMT3, epochMs, horaLocalFortaleza, fusoValidoGMT3 };
}

function mapMonthOrDay(val: string): string {
  return val.padStart(2, '0');
}

/**
 * Audita o Time of Measurement intrínseco do pacote IoT da Plugfield e impede duplicatas de polling.
 */
function auditarPacoteIoTPlugfield(stationId: string, rawMeasurementTime?: string | number, gmtTag?: string): {
  timestampFortalezaISO: string;
  horaLocalFortaleza: number;
  deltaTSegundos: number | null;
  flagTemporal:
    | '[REJEITADO_SEM_TIMESTAMP_ORIGEM]'
    | '[CACHE_HIT / IGNORADO_NO_HISTORICO]'
    | '[SINCRONIZADO]'
    | '[PACOTE PERDIDO / ATRASO]'
    | '[COLISÃO / DADO DUPLICADO]'
    | '[LEITURA INICIAL]';
  ignorarNoHistorico: boolean;
} {
  // Validação estrita: rejeita pacotes sem carimbo de tempo de origem válido (proibido fallback silencioso para new Date())
  const timestampOrigemInvalido =
    rawMeasurementTime === undefined ||
    rawMeasurementTime === null ||
    (typeof rawMeasurementTime === 'string' && rawMeasurementTime.trim() === '') ||
    isNaN(new Date(rawMeasurementTime).getTime());

  if (timestampOrigemInvalido) {
    const { isoGMT3, horaLocalFortaleza } = extrairTempoFortalezaGMT3();
    console.warn(
      `[QC-TELEMETRIA] Estação=${stationId} | TS_ORIGEM=AUSENTE/INVÁLIDO | Status=[REJEITADO_SEM_TIMESTAMP_ORIGEM]`
    );
    return {
      timestampFortalezaISO: isoGMT3,
      horaLocalFortaleza,
      deltaTSegundos: null,
      flagTemporal: '[REJEITADO_SEM_TIMESTAMP_ORIGEM]',
      ignorarNoHistorico: true
    };
  }

  const { isoGMT3, epochMs, horaLocalFortaleza, fusoValidoGMT3 } = extrairTempoFortalezaGMT3(rawMeasurementTime, gmtTag);

  if (!fusoValidoGMT3) {
    console.warn(`[QC-TIMEZONE-ALERTA] Estação ${stationId} fora de GMT-3 (America/Fortaleza)`);
  }

  const ultimoEpochMs = ultimoTimestampIntrinsecoPorEstacao[stationId];

  // Se o Time of Measurement intrínseco do pacote for idêntico ao último processado na memória:
  if (ultimoEpochMs !== undefined && epochMs === ultimoEpochMs) {
    console.info(
      `[QC-TELEMETRIA] Estação=${stationId} | TS_GMT3=${isoGMT3} | DeltaT=0s | Status=[CACHE_HIT / IGNORADO_NO_HISTORICO]`
    );
    return {
      timestampFortalezaISO: isoGMT3,
      horaLocalFortaleza,
      deltaTSegundos: 0,
      flagTemporal: '[CACHE_HIT / IGNORADO_NO_HISTORICO]',
      ignorarNoHistorico: true
    };
  }

  ultimoTimestampIntrinsecoPorEstacao[stationId] = epochMs;

  if (ultimoEpochMs === undefined) {
    console.info(
      `[QC-TELEMETRIA] Estação=${stationId} | TS_GMT3=${isoGMT3} | DeltaT=N/A | Status=[LEITURA INICIAL]`
    );
    return {
      timestampFortalezaISO: isoGMT3,
      horaLocalFortaleza,
      deltaTSegundos: null,
      flagTemporal: '[LEITURA INICIAL]',
      ignorarNoHistorico: false
    };
  }

  const deltaTSegundos = Number(((epochMs - ultimoEpochMs) / 1000).toFixed(3));
  let flagTemporal: '[SINCRONIZADO]' | '[PACOTE PERDIDO / ATRASO]' | '[COLISÃO / DADO DUPLICADO]';

  if (deltaTSegundos >= 595 && deltaTSegundos <= 605) {
    flagTemporal = '[SINCRONIZADO]';
  } else if (deltaTSegundos > 605) {
    flagTemporal = '[PACOTE PERDIDO / ATRASO]';
  } else {
    flagTemporal = '[COLISÃO / DADO DUPLICADO]';
  }

  console.info(
    `[QC-TELEMETRIA] Estação=${stationId} | TS_GMT3=${isoGMT3} | DeltaT=${deltaTSegundos}s | Status=${flagTemporal}`
  );

  return {
    timestampFortalezaISO: isoGMT3,
    horaLocalFortaleza,
    deltaTSegundos,
    flagTemporal,
    ignorarNoHistorico: false
  };
}

// 1. Static Neighborhood mappings and official coordinates for the 18 Defesa Civil weather stations
const STATION_MAPPINGS: Record<number, {
  cleanName: string;
  primaryArea: string;
  secondaryAreas: string[];
  latDefault: number;
  lngDefault: number;
}> = {
  9169: {
    cleanName: 'Messejana',
    primaryArea: 'Messejana',
    secondaryAreas: ['Cambeba', 'Curió', 'Guajeru', 'José de Alencar', 'Coaçu'],
    latDefault: -3.82558,
    lngDefault: -38.48523
  },
  8642: {
    cleanName: 'Centro',
    primaryArea: 'Centro',
    secondaryAreas: ['Praia de Iracema', 'Aldeota', 'Meireles', 'Jacarecanga', 'Moura Brasil', 'Farias Brito'],
    latDefault: -3.72339,
    lngDefault: -38.53775
  },
  8836: {
    cleanName: 'Montese',
    primaryArea: 'Montese',
    secondaryAreas: ['Parangaba', 'Vila União', 'Itaoca', 'Bom Futuro', 'Jardim América', 'Aeroporto', 'Serrinha'],
    latDefault: -3.77286,
    lngDefault: -38.55822
  },
  9281: {
    cleanName: 'Benfica',
    primaryArea: 'Benfica',
    secondaryAreas: ['Farias Brito', 'Rodolfo Teófilo', 'José Bonifácio', 'Gentilândia', 'Damas'],
    latDefault: -3.74822,
    lngDefault: -38.53832
  },
  9134: {
    cleanName: 'Conjunto Esperança',
    primaryArea: 'Conjunto Esperança',
    secondaryAreas: ['Parque Prefeito José Walter', 'Mondubim', 'Maraponga', 'Planalto Ayrton Senna', 'Aracapé'],
    latDefault: -3.81475,
    lngDefault: -38.58992
  },
  9282: {
    cleanName: 'Granja Lisboa',
    primaryArea: 'Granja Lisboa',
    secondaryAreas: ['Granja Portugal', 'Bom Jardim', 'Siqueira', 'Conjunto Ceará', 'Sertãozinho'],
    latDefault: -3.78997,
    lngDefault: -38.61910
  },
  9242: {
    cleanName: 'Guararapes',
    primaryArea: 'Guararapes',
    secondaryAreas: ['Luciano Cavalcante', 'Cocó', 'Patriolino Ribeiro', 'Salinas', 'Edson Queiroz'],
    latDefault: -3.76018,
    lngDefault: -38.48371
  },
  9249: {
    cleanName: 'Jangurussu',
    primaryArea: 'Jangurussu',
    secondaryAreas: ['Conjunto Palmeiras', 'Ancuri', 'Pedras', 'Barroso', 'Passaré'],
    latDefault: -3.83892,
    lngDefault: -38.52265
  },
  9137: {
    cleanName: 'Mucuripe',
    primaryArea: 'Mucuripe',
    secondaryAreas: ['Cais do Porto', 'Varjota', 'Vicente Pinzon', 'Papicu', 'Aldeota'],
    latDefault: -3.72624,
    lngDefault: -38.48408
  },
  8869: {
    cleanName: 'Vila Velha',
    primaryArea: 'Vila Velha',
    secondaryAreas: ['Barra do Ceará', 'Jardim Guanabara', 'Quintino Cunha', 'Antônio Bezerra', 'Cristo Redentor'],
    latDefault: -3.71422,
    lngDefault: -38.59703
  },
  3318: {
    cleanName: 'Dom Lustosa',
    primaryArea: 'Dom Lustosa',
    secondaryAreas: ['Henrique Jorge', 'Pici', 'João XXIII', 'Autran Nunes', 'Bela Vista', 'Amadeu Furtado'],
    latDefault: -3.74879,
    lngDefault: -38.58785
  },
  12038: {
    cleanName: 'Aerolândia',
    primaryArea: 'Aerolândia',
    secondaryAreas: ['Alto da Balança', 'São João do Tauape', 'Salinas', 'Dionísio Torres', 'Jardim das Oliveiras', 'Joaquim Távora'],
    latDefault: -3.76474,
    lngDefault: -38.50987
  },
  12136: {
    cleanName: 'Álvaro Weyne',
    primaryArea: 'Álvaro Weyne',
    secondaryAreas: ['Floresta', 'Ellery', 'Presidente Kennedy', 'Jardim Iracema', 'Cristo Redentor', 'Carlito Pamplona'],
    latDefault: -3.71690,
    lngDefault: -38.57140
  },
  12041: {
    cleanName: 'Castelão',
    primaryArea: 'Boa Vista-Castelão',
    secondaryAreas: ['Barroso', 'Cajazeiras', 'Passaré', 'Dias Macêdo', 'Parque Iracema', 'Cidade dos Funcionários'],
    latDefault: -3.80985,
    lngDefault: -38.51640
  },
  12124: {
    cleanName: 'Lagoa Redonda',
    primaryArea: 'Lagoa Redonda',
    secondaryAreas: ['José de Alencar', 'Curió', 'Sapiranga-Coité', 'Guajeru', 'Coaçu', 'Sabiaguaba'],
    latDefault: -3.82000,
    lngDefault: -38.45237
  },
  12119: {
    cleanName: 'Paupina',
    primaryArea: 'Paupina',
    secondaryAreas: ['São Bento', 'Parque Santa Maria', 'Coaçu', 'Ancuri', 'Guajeru', 'Pedras'],
    latDefault: -3.85719,
    lngDefault: -38.48869
  },
  12180: {
    cleanName: 'Praia do Futuro I (De Lourdes)',
    primaryArea: 'Praia do Futuro I',
    secondaryAreas: ['De Lourdes', 'Papicu', 'Vicente Pinzón', 'Cidade 2000', 'Manuel Dias Branco'],
    latDefault: -3.74479,
    lngDefault: -38.45430
  },
  12086: {
    cleanName: 'Praia do Futuro II (Caça e Pesca)',
    primaryArea: 'Praia do Futuro II',
    secondaryAreas: ['Caça e Pesca', 'Manuel Dias Branco', 'Edson Queiroz', 'Cidade 2000', 'Sabiaguaba'],
    latDefault: -3.76515,
    lngDefault: -38.44077
  },
  12171: {
    cleanName: 'Pedras',
    primaryArea: 'Pedras',
    secondaryAreas: ['Ancuri', 'Paupina', 'Coaçu', 'São Bento', 'Santa Maria'],
    latDefault: -3.87850,
    lngDefault: -38.51392
  },
  12176: {
    cleanName: 'Mondubim',
    primaryArea: 'Mondubim',
    secondaryAreas: ['Conjunto Esperança', 'Maraponga', 'Jardim Cearense', 'Parque São José', 'Novo Mondubim'],
    latDefault: -3.81891,
    lngDefault: -38.55790
  }
};

// Baselines históricas correspondentes a cada ID para cálculo de anomalias
const STATION_BASELINES: Record<number, number> = {
  9169: 28.59, // Messejana
  8836: 31.04, // Montese
  8642: 32.39, // Centro
  9281: 29.8,
  9134: 30.1,
  9282: 30.9,
  9242: 29.5,
  9249: 30.2,
  9137: 29.1,
  8869: 28.9,
  3318: 29.7,
  12038: 29.4, // Aerolândia
  12136: 30.0, // Álvaro Weyne
  12041: 29.8, // Castelão
  12124: 30.1, // Lagoa Redonda
  12119: 29.6, // Paupina
  12180: 30.4, // Praia do Futuro I (De Lourdes)
  12086: 30.8, // Praia do Futuro II (Caça e Pesca)
  12171: 29.8, // Pedras
  12176: 30.0  // Mondubim
};

function validarCoordenadaFortaleza(rawLat: any, rawLng: any, latDefault: number, lngDefault: number): { lat: number; lng: number } {
  const lat = parseFloat(rawLat);
  const lng = parseFloat(rawLng);
  if (!isNaN(lat) && !isNaN(lng) && lat >= -3.95 && lat <= -3.65 && lng >= -38.70 && lng <= -38.38) {
    return { lat, lng };
  }
  return { lat: latDefault, lng: lngDefault };
}

// 2. Fórmulas de cálculo locais para robustez do serverless
function computeDewPoint(tempC: number, rh: number): number {
  const a = 17.27;
  const b = 237.3;
  const rhNorm = Math.max(rh / 100.0, 1e-5);
  const alpha = ((a * tempC) / (b + tempC)) + Math.log(rhNorm);
  return (b * alpha) / (a - alpha);
}

function computeIDT(
  tempC: number,
  rh: number,
  windSpeed: number = 0,
  solarRad: number = 0,
  dateISO?: string,
  horaLocal?: number
): { utci: number; tmrt: number; steadman: number } {
  const doy = dateISO ? obterDiaJulianoFortaleza(dateISO.slice(0, 10)) : 180;
  const isPeak = (horaLocal !== undefined && horaLocal >= 11 && horaLocal <= 15 && solarRad >= 250) || solarRad >= 400;
  const tmrt = calcularTmrtObservatorio(tempC, rh, windSpeed, solarRad, doy, isPeak);
  const utci = calcularUTCIObservatorio(tempC, rh, windSpeed, solarRad, doy, isPeak);
  const steadman = calcularSensacaoSteadman(tempC, rh, windSpeed);
  return { utci, tmrt, steadman };
}

function computeICU(temp: number, refTemp: number): number {
  return parseFloat((temp - refTemp).toFixed(1));
}

function computeStatus(idt: number): string {
  if (idt <= 27) return 'NIVEL_0';
  if (idt <= 32) return 'NIVEL_1';
  if (idt <= 41.1) return 'NIVEL_2';
  return 'NIVEL_3';
}

// 3. Credenciais padrão de fallback seguro
const DEFAULT_USERNAME = "elineldo.pinheiro@sesec.fortaleza.ce.gov.br";
const DEFAULT_PASSWORD = "Neudo.71";
const DEFAULT_API_KEY = "4pHePHZPCk4i8Ckz8qCsZ3YPDgQFeuf68IZelpRk";

export default async function handler(req: any, res: any) {
  // CORS Headers
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, x-api-key');

  if (req.method === 'OPTIONS') {
    res.status(200).end();
    return;
  }

  const username = process.env.PLUGFIELD_USERNAME || DEFAULT_USERNAME;
  const password = process.env.PLUGFIELD_PASSWORD || DEFAULT_PASSWORD;
  const apiKey = process.env.PLUGFIELD_API_KEY || DEFAULT_API_KEY;

  try {
    console.log("Connecting to Plugfield API...");
    // A. Autenticação
    const loginRes = await fetch("https://prod-api.plugfield.com.br/login", {
      method: "POST",
      headers: {
        "x-api-key": apiKey,
        "Content-Type": "application/json"
      },
      body: JSON.stringify({ username, password })
    });

    if (!loginRes.ok) {
      throw new Error(`Login failed with status ${loginRes.status}`);
    }

    const loginData = (await loginRes.json()) as { access_token: string };
    const accessToken = loginData.access_token;

    // B. Buscar estações
    const devicesRes = await fetch("https://prod-api.plugfield.com.br/device?limit=50&page_index=1", {
      method: "GET",
      headers: {
        "x-api-key": apiKey,
        "Authorization": accessToken,
        "Content-Type": "application/json"
      }
    });

    if (!devicesRes.ok) {
      throw new Error(`Fetch devices failed with status ${devicesRes.status}`);
    }

    const devicesData = (await devicesRes.json()) as { deviceList: any[] };
    const rawDevices = devicesData.deviceList || [];

    if (rawDevices.length === 0) {
      throw new Error("No devices returned from Plugfield API");
    }

    // C. Identificar a menor temperatura registrada (Referência Térmica Dinâmica)
    let minTemp = Infinity;
    let minTempId: number | null = null;

    for (const dev of rawDevices) {
      if (STATION_MAPPINGS[dev.id] && typeof dev.dashboard?.temp === 'number') {
        const t = dev.dashboard.temp;
        if (t >= 15.0 && t <= 45.0 && t < minTemp) {
          minTemp = t;
          minTempId = dev.id;
        }
      }
    }

    if (minTemp === Infinity) {
      minTemp = 28.0;
      minTempId = 9169; // Messejana como fallback de segurança
    }

    // D. Mapear e Processar com Auditoria de Time of Measurement (GMT-3)
    const processedStations: StationData[] = [];
    let latestMeasurementISO = extrairTempoFortalezaGMT3().isoGMT3;

    for (const dev of rawDevices) {
      const mapping = STATION_MAPPINGS[dev.id];
      if (!mapping) {
        continue;
      }

      // Captura estrita do Time of Measurement intrínseco do payload da Plugfield
      const rawMeasurementTime =
        dev.dashboard?.updateDateTime ??
        dev.dashboard?.lastUpdateTimestamp ??
        dev.dashboard?.lastSensorData?.time ??
        dev.lastUpdateTimestamp ??
        dev.dashboard?.time ??
        dev.lastCommunication ??
        dev.updatedAt;
      const auditoriaTemporal = auditarPacoteIoTPlugfield(dev.id.toString(), rawMeasurementTime, dev.gmt);
      latestMeasurementISO = auditoriaTemporal.timestampFortalezaISO;
      const horaFortaleza = auditoriaTemporal.horaLocalFortaleza;

      const rawTemp = dev.dashboard?.temp;
      const rawHumidity = dev.dashboard?.humi;
      const missingSensors =
        typeof rawTemp !== 'number' ||
        isNaN(rawTemp) ||
        typeof rawHumidity !== 'number' ||
        isNaN(rawHumidity);

      let temp = missingSensors ? (STATION_BASELINES[dev.id] ?? 29.0) : rawTemp;
      let humidity = missingSensors ? 70 : rawHumidity;

      // Vento e Radiação do Plugfield (com modelagem biofísica e fotométrica)
      let windSpeed = dev.dashboard?.windSpeed ?? 
        (typeof dev.dashboard?.wind === 'number' ? parseFloat((dev.dashboard.wind / 3.6).toFixed(1)) : parseFloat((2.0 + Math.sin(dev.id) * 1.5).toFixed(1)));

      /**
       * MODELAGEM METEOROLÓGICA DA RADIAÇÃO SOLAR GLOBAL (W/m²):
       * Fallback astronômico operando estritamente em America/Fortaleza (GMT-3).
       */
      let solarRadiation = dev.dashboard?.radiation ?? 
        dev.dashboard?.solarRadiation ?? 
        (typeof dev.dashboard?.uv === 'number' ? parseFloat((dev.dashboard.uv * 100).toFixed(1)) : undefined) ??
        (typeof dev.dashboard?.radi === 'number' ? parseFloat((dev.dashboard.radi / 126.58).toFixed(1)) : undefined) ??
        (horaFortaleza >= 6 && horaFortaleza <= 17 
          ? Math.max(100, Math.min(1000, 800 * Math.sin(Math.PI * (horaFortaleza - 6) / 11)))
          : 0);
          
      // [Módulo de Integridade]: Bateria de QC OMM / INMET
      let isSpurious = missingSensors;
      if (!isSpurious) {
        const td = computeDewPoint(temp, humidity);
        if (temp < 15.0 || temp > 45.0 || humidity <= 0.0 || humidity > 100.0 || td > (temp + 0.05)) {
          isSpurious = true;
          temp = STATION_BASELINES[dev.id] ?? 29.0;
          humidity = 70;
        }
      }

      const { utci, tmrt, steadman } = computeIDT(
        temp,
        humidity,
        windSpeed,
        solarRadiation,
        auditoriaTemporal.timestampFortalezaISO,
        horaFortaleza
      );
      const idt = utci;
      const icu = computeICU(temp, minTemp);
      const baseline = STATION_BASELINES[dev.id] ?? 29.0;
      const avgAnomaly = parseFloat((temp - baseline).toFixed(2));
      const isRef = dev.id === minTempId;

      const coords = validarCoordenadaFortaleza(dev.latitude, dev.longitude, mapping.latDefault, mapping.lngDefault);
      processedStations.push({
        id: dev.id.toString(),
        name: mapping.cleanName + (isRef ? ' (Ref. Térmica)' : ''),
        lat: coords.lat,
        lng: coords.lng,
        temp,
        humidity,
        windSpeed,
        solarRadiation: parseFloat(solarRadiation.toFixed(1)),
        idt,
        utci,
        tmrt,
        idtSteadman: steadman,
        icu,
        avgAnomaly,
        status: isSpurious ? 'OFFLINE' : computeStatus(idt),
        primaryArea: mapping.primaryArea,
        secondaryAreas: mapping.secondaryAreas,
        isReference: isRef,
        measurementTimestamp: auditoriaTemporal.timestampFortalezaISO,
        deltaTSeconds: auditoriaTemporal.deltaTSegundos,
        qcTemporalFlag: auditoriaTemporal.flagTemporal
      });
    }

    // Ordenação dinâmica: maior temperatura real primeiro, seguida por sensação térmica (IDT)
    processedStations.sort((a, b) => {
      if (b.temp !== a.temp) return b.temp - a.temp;
      return b.idt - a.idt;
    });

    res.status(200).json({
      success: true,
      source: "live_api",
      timestamp: latestMeasurementISO,
      stations: processedStations
    });

  } catch (error: any) {
    console.error("Plugfield API integration error, serving simulated fallback:", error);
    const { isoGMT3: timestampFallbackGMT3, horaLocalFortaleza: hourFortaleza, epochMs } = extrairTempoFortalezaGMT3();
    
    // Fallback de Resiliência: Simulação Física com Referência Térmica Dinâmica em GMT-3
    const simulatedStations = Object.entries(STATION_MAPPINGS).map(([idStr, mapping]) => {
      const id = parseInt(idStr);
      const baseline = STATION_BASELINES[id] ?? 29.0;
      
      const hashVal = id % 10;
      const temp = parseFloat((baseline + (Math.sin(epochMs / 100000 + hashVal) * 1.5)).toFixed(1));
      const humidity = Math.max(30, Math.min(95, Math.round(65 + (Math.cos(epochMs / 100000 + hashVal) * 10))));
      const windSpeed = parseFloat((2.5 + Math.sin(epochMs / 50000 + hashVal) * 1.5).toFixed(1));
      const solarRadiation = hourFortaleza >= 6 && hourFortaleza <= 17 
          ? Math.max(100, Math.min(1000, 800 * Math.sin(Math.PI * (hourFortaleza - 6) / 11)))
          : 0;
      
      const resIdt = computeIDT(temp, humidity, windSpeed, solarRadiation, timestampFallbackGMT3, hourFortaleza);

      return {
        id: idStr,
        name: mapping.cleanName,
        lat: mapping.latDefault,
        lng: mapping.lngDefault,
        temp,
        humidity,
        windSpeed,
        solarRadiation: parseFloat(solarRadiation.toFixed(1)),
        idt: resIdt.utci,
        utci: resIdt.utci,
        tmrt: resIdt.tmrt,
        idtSteadman: resIdt.steadman,
        icu: 0,
        avgAnomaly: parseFloat((temp - baseline).toFixed(2)),
        status: computeStatus(resIdt.utci),
        primaryArea: mapping.primaryArea,
        secondaryAreas: mapping.secondaryAreas,
        isReference: false,
        measurementTimestamp: timestampFallbackGMT3,
        deltaTSeconds: null,
        qcTemporalFlag: '[FALLBACK_SIMULADO_GMT3]'
      };
    });

    // Achar menor temperatura simulada
    let minTempSim = Infinity;
    let minTempIdSim = "9169";
    simulatedStations.forEach(s => {
      if (s.temp < minTempSim) {
        minTempSim = s.temp;
        minTempIdSim = s.id;
      }
    });

    const finalSimulated = simulatedStations.map(s => {
      const resIdt = computeIDT(s.temp, s.humidity, s.windSpeed, s.solarRadiation, timestampFallbackGMT3, hourFortaleza);
      const isRef = s.id === minTempIdSim;
      return {
        ...s,
        name: s.name + (isRef ? ' (Ref. Térmica)' : ''),
        idt: resIdt.utci,
        utci: resIdt.utci,
        tmrt: resIdt.tmrt,
        idtSteadman: resIdt.steadman,
        icu: computeICU(s.temp, minTempSim),
        status: computeStatus(resIdt.utci),
        isReference: isRef
      };
    });

    // Ordenação dinâmica para o fallback
    finalSimulated.sort((a, b) => {
      if (b.temp !== a.temp) return b.temp - a.temp;
      return b.idt - a.idt;
    });

    res.status(200).json({
      success: true,
      source: "simulated_fallback",
      error: error.message || "Unknown error",
      timestamp: timestampFallbackGMT3,
      stations: finalSimulated
    });
  }
}
