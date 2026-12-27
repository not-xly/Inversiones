// Búsqueda de fondos, acciones y ETF, y lectura de sus valores.
// - Financial Times (a través del recadero): nombres, ISIN y valores diarios.
// - Yahoo (a través del recadero): solo para encontrar acciones por su nombre comercial.
// - Banco Central Europeo: cambio oficial de cada día, para pasar los valores a euros
//   (servido por frankfurter.dev, más rápido; si falla, por el propio BCE).
// Solo sale del móvil el texto buscado o el identificador del activo.
window.Market = (() => {
  'use strict';

  const RELAY = 'https://inversiones.not-xly.workers.dev';
  const FIRST_DAY = '2016-12-01'; // permite calcular 10 años
  const MAX_JUMP = 0.12;    // en un fondo, un salto mayor entre valores seguidos necesita confirmarse
  const MAX_WEEKEND = 0.01; // un valor de fin de semana no puede salirse más de esto de los días de alrededor
  const MAX_REVISED = 0.02; // si los valores ya guardados cambian más de esto (p. ej. un split), se baja todo de nuevo
  const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
  const CLASSES = { Funds: 'fondo', Equities: 'accion', ETFs: 'etf' };
  const MARKETS = {
    MCE: 'Bolsa de Madrid', NSQ: 'Nasdaq', NYQ: 'Bolsa de Nueva York', NYS: 'Bolsa de Nueva York', PCQ: 'NYSE Arca', LSE: 'Bolsa de Londres',
    PAR: 'Bolsa de París', GER: 'Xetra, Alemania', FRA: 'Bolsa de Fráncfort', AEX: 'Bolsa de Ámsterdam', MIL: 'Bolsa de Milán',
    SWX: 'Bolsa de Zúrich', BRU: 'Bolsa de Bruselas', LIS: 'Bolsa de Lisboa', STO: 'Bolsa de Estocolmo', CPH: 'Bolsa de Copenhague',
    HEL: 'Bolsa de Helsinki', OSL: 'Bolsa de Oslo', VIE: 'Bolsa de Viena', TYO: 'Bolsa de Tokio', HKG: 'Bolsa de Hong Kong', TOR: 'Bolsa de Toronto',
  };

  const fold = (text) => text.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
  const addDays = (iso, n) => new Date(Date.parse(iso) + n * 86400000).toISOString().slice(0, 10);
  const today = () => new Date().toLocaleDateString('sv');

  // Dígito de control del ISIN (Luhn sobre las letras convertidas en números)
  function isIsin(text) {
    if (!/^[A-Z]{2}[A-Z0-9]{9}\d$/.test(text)) return false;
    const digits = [...text].map((c) => parseInt(c, 36)).join('');
    return [...digits].reverse().reduce((sum, d, i) => {
      const n = Number(d) * (i % 2 ? 2 : 1);
      return sum + (n > 9 ? n - 9 : n);
    }, 0) % 10 === 0;
  }

  async function relay(path, params) {
    const response = await fetch(`${RELAY}${path}?${new URLSearchParams(params)}`, { signal: AbortSignal.timeout(30000) });
    if (!response.ok) throw new Error(`recadero ${response.status}`);
    return response.text();
  }

  // ---------- Búsqueda ----------

  function toAsset(security) {
    const kind = CLASSES[security.assetClass];
    const [code, market] = security.symbol.split(':');
    if (!kind || !market || !/^\d+$/.test(security.xid)) return null;
    if (kind === 'fondo' && !isIsin(code)) return null;
    if (kind === 'etf' && security.symbol.split(':').length < 3) return null; // cotización sin divisa
    return {
      isin: kind === 'fondo' ? code : security.symbol, // identificador en la app
      code, kind, xid: security.xid, symbol: security.symbol, name: security.name,
      market: kind === 'fondo' ? '' : MARKETS[market] ?? market,
      currency: kind === 'accion' ? '' : security.symbol.split(':').at(-1),
      primary: security.isPrimary,
    };
  }

  async function searchFT(query) {
    const list = JSON.parse(await relay('/buscar', { q: query.slice(0, 60) })).data?.security ?? [];
    return list.map(toAsset).filter(Boolean);
  }

  // Un mismo valor cotiza en muchas bolsas: se deja la principal (en los ETF, mejor una en euros)
  function mainListings(list) {
    const score = (a) => (a.kind === 'etf' && a.currency === 'EUR' ? 2 : 0) + (a.primary ? 1 : 0);
    const best = new Map();
    for (const asset of list) {
      const key = asset.kind === 'fondo' ? asset.isin : `${asset.kind} ${fold(asset.name)}`;
      if (!best.has(key) || score(asset) > score(best.get(key))) best.set(key, asset);
    }
    // Algunas bolsas dan un ETF como si fuera una acción
    return [...best.values()].filter((a) => a.kind !== 'accion' || !best.has(`etf ${fold(a.name)}`));
  }

  async function searchByBrand(query) {
    const quotes = JSON.parse(await relay('/buscar-nombre', { q: query.slice(0, 60) })).quotes ?? [];
    const names = quotes.filter((q) => ['EQUITY', 'ETF'].includes(q.quoteType) && q.longname)
      .map((q) => fold(q.longname).replace(/\bs\.? ?a\.?$/, '').replace(/[^a-z0-9& ]+/g, ' ').replace(/\s+/g, ' ').trim());
    const found = await Promise.all([...new Set(names)].filter((n) => n.length > 1).slice(0, 3).map(async (name) => {
      const words = name.split(' ');
      return (await searchFT(name)).filter((a) => a.kind !== 'fondo' && words.every((w) => fold(a.name).includes(w)));
    }));
    return found.flat();
  }

  async function search(text) {
    const code = text.toUpperCase().replace(/\s/g, '');
    if (isIsin(code)) {
      const found = await searchFT(code);
      const fund = found.filter((a) => a.kind === 'fondo' && a.code === code);
      if (fund.length) return fund.sort((a, b) => (b.currency === 'EUR') - (a.currency === 'EUR')).slice(0, 1);
      // Con un ISIN que no conoce, FT devuelve parecidos de muchos nombres: eso no es un resultado
      const listed = found.filter((a) => a.kind !== 'fondo');
      return new Set(listed.map((a) => a.name)).size === 1 && listed.length === found.length ? mainListings(listed) : [];
    }
    const words = fold(text).split(/\s+/).filter(Boolean);
    const [direct, brand] = await Promise.allSettled([searchFT(text), searchByBrand(text)]);
    if (direct.status === 'rejected' && brand.status === 'rejected') throw direct.reason;
    const matches = (direct.value ?? []).filter((a) => words.every((w) => fold(`${a.name} ${a.symbol}`).includes(w)));
    const rank = (a) => (a.kind === 'accion' ? (a.symbol.endsWith(':MCE') ? 0 : 1) : 2);
    return mainListings([...matches, ...(brand.value ?? [])]).sort((a, b) => rank(a) - rank(b)).slice(0, 12);
  }

  // ---------- Ficha ----------

  function typeOf(category) {
    if (/money market/i.test(category)) return 'monetario';
    if (/\bbonds?\b|fixed income/i.test(category)) return 'fija'; // antes que mixto: hay «Flexible Bond»
    if (/allocation|target date|mixed|flexible|multi-?asset/i.test(category)) return 'mixto';
    if (/equity|stock|large-cap|mid-cap|small-cap/i.test(category)) return 'variable';
    return ''; // alternativos, materias primas…: lo decide el usuario
  }

  // Completa un resultado de la búsqueda y comprueba en la ficha oficial que el ISIN es el pedido
  async function describe(found) {
    const page = await relay({ fondo: '/fondo', accion: '/accion', etf: '/etf' }[found.kind], { s: found.symbol });
    const cell = (label) => page.match(new RegExp(`<th>${label}</th><td>([^<]*)</td>`))?.[1].trim() ?? '';
    const currency = page.match(/Price \(([A-Z]{3})\)/)?.[1];
    const isin = cell('ISIN');
    if (!currency) throw new Error('sin divisa');
    if (found.kind === 'fondo' && isin !== found.code) throw new Error('ISIN distinto');
    const { primary, ...asset } = found;
    const category = cell('Morningstar category').replace(/^--$/, '');
    return {
      ...asset,
      currency,
      code: isIsin(isin) ? isin : found.code,
      type: found.kind === 'accion' ? 'variable' : typeOf(category),
      category,
      pays: found.kind === 'accion' || /^inc/i.test(cell('Income treatment')),
    };
  }

  // ---------- Valores ----------

  const rateCache = new Map();

  async function fetchRates(currency, start) {
    try {
      const response = await fetch(`https://api.frankfurter.dev/v1/${start}..?base=EUR&symbols=${currency}`, { signal: AbortSignal.timeout(8000) });
      if (!response.ok) throw new Error(`frankfurter ${response.status}`);
      return Object.entries((await response.json()).rates).map(([date, rate]) => [date, rate[currency]]).sort((a, b) => (a[0] < b[0] ? -1 : 1));
    } catch {
      const response = await fetch(`https://data-api.ecb.europa.eu/service/data/EXR/D.${currency}.EUR.SP00.A?startPeriod=${start}&format=csvdata&detail=dataonly`, { signal: AbortSignal.timeout(40000) });
      if (response.status === 404) throw Object.assign(new Error('divisa sin cambio oficial'), { currency });
      if (!response.ok) throw new Error(`BCE ${response.status}`);
      return (await response.text()).trim().split('\n').slice(1).map((line) => line.trim().split(',').slice(-2))
        .map(([date, rate]) => [date, Number(rate)]).filter(([, rate]) => rate > 0);
    }
  }

  // Unidades de la divisa por euro: [[fecha, cambio], …]
  function rates(currency, from) {
    const start = addDays(from, -10); // para tener cambio aunque el primer día sea festivo
    const key = `${currency} ${start} ${today()}`;
    if (!rateCache.has(key)) {
      const request = fetchRates(currency, start);
      request.catch(() => rateCache.delete(key));
      rateCache.set(key, request);
    }
    return rateCache.get(key);
  }

  function parsePrices(text) {
    const rows = [];
    for (const [, row] of (JSON.parse(text).html ?? '').matchAll(/<tr>(.*?)<\/tr>/gs)) {
      const date = row.match(/>\w+, (\w+) (\d+), (\d{4})</);
      const close = [...row.matchAll(/<td>([\d.,]+)<\/td>/g)][3]?.[1];
      const month = date ? MONTHS.indexOf(date[1]) + 1 : 0;
      const value = close ? Number(close.replace(/,/g, '')) : NaN;
      if (month && value > 0) rows.push([`${date[3]}-${String(month).padStart(2, '0')}-${date[2].padStart(2, '0')}`, value]);
    }
    return rows.sort((a, b) => (a[0] < b[0] ? -1 : 1));
  }

  // Valores en euros desde una fecha, y el último en su propia divisa
  async function prices(asset, from) {
    const slash = (iso) => iso.replace(/-/g, '/');
    const rows = parsePrices(await relay('/valores', { id: asset.xid, desde: slash(from), hasta: slash(today()) }));
    const native = rows.at(-1) ?? null;
    if (asset.currency === 'EUR') return { rows, native };
    const pence = asset.currency === 'GBX'; // Londres cotiza en peniques
    const table = await rates(pence ? 'GBP' : asset.currency, from);
    let i = -1;
    const converted = [];
    for (const [date, value] of rows) {
      while (i + 1 < table.length && table[i + 1][0] <= date) i++;
      if (i >= 0) converted.push([date, Number((value / (pence ? 100 : 1) / table[i][1]).toPrecision(7))]);
    }
    return { rows: converted, native };
  }

  // Quita errores conocidos de la fuente en los fondos; nunca inventa valores
  function tidy(history) {
    const weekend = ([date]) => [0, 6].includes(new Date(`${date}T12:00:00Z`).getUTCDay());
    const far = (a, b, max) => Math.abs(a / b - 1) > max;
    const warnings = [];
    let before = null;
    const kept = history.filter((point, i) => {
      if (!weekend(point)) {
        before = point;
        return true;
      }
      const after = history.slice(i + 1, i + 8).find((p) => !weekend(p));
      if (!after) return false;
      const around = [before ?? after, after].map((p) => p[1]);
      return point[1] >= Math.min(...around) * (1 - MAX_WEEKEND) && point[1] <= Math.max(...around) * (1 + MAX_WEEKEND);
    });
    const result = kept.filter(([, value], i) => {
      if (!i || i === kept.length - 1) return true;
      const [previous, next] = [kept[i - 1][1], kept[i + 1][1]];
      return !(far(value, previous, MAX_JUMP) && far(value, next, MAX_JUMP) && !far(next, previous, MAX_JUMP));
    });
    if (result.length > 1 && far(result.at(-1)[1], result.at(-2)[1], MAX_JUMP)) {
      warnings.push(`salto sin confirmar el ${result.pop()[0]}`);
    }
    return { history: result, warnings };
  }

  // Trae lo que falta desde el último valor conocido
  async function update(asset, have) {
    const last = have.at(-1)?.[0];
    let from = last ? addDays(last, -30) : FIRST_DAY;
    let got = await prices(asset, from);
    const old = new Map(have);
    if (last && got.rows.some(([date, value]) => old.has(date) && Math.abs(value / old.get(date) - 1) > MAX_REVISED)) {
      from = FIRST_DAY;
      got = await prices(asset, from);
    }
    if (!got.rows.length) {
      if (last) return { history: have, native: null, warnings: [] };
      throw new Error('sin valores');
    }
    const merged = [...have.filter(([date]) => date < from), ...got.rows];
    const { history, warnings } = asset.kind === 'fondo' ? tidy(merged) : { history: merged, warnings: [] };
    return { history, native: got.native, warnings };
  }

  // ---------- Composición ----------

  const REGIONS = {
    Americas: 'América', 'United States': 'Estados Unidos', Canada: 'Canadá', 'Latin America': 'Latinoamérica',
    'Greater Asia': 'Asia y Oceanía', Japan: 'Japón', Australasia: 'Australia y Nueva Zelanda', 'Developed Asia': 'Asia desarrollada', 'Emerging Asia': 'Asia emergente',
    'Greater Europe': 'Europa', Eurozone: 'Zona euro', 'Europe - ex Euro': 'Resto de Europa', 'United Kingdom': 'Reino Unido',
    'Emerging Europe': 'Europa emergente', 'Middle East': 'Oriente Medio', Africa: 'África',
  };
  const SECTORS = {
    Technology: 'Tecnología', 'Financial Services': 'Finanzas', Healthcare: 'Salud', Industrials: 'Industria', 'Consumer Cyclical': 'Consumo cíclico',
    'Consumer Defensive': 'Consumo básico', 'Communication Services': 'Comunicaciones', 'Basic Materials': 'Materiales', 'Real Estate': 'Inmobiliario',
    Energy: 'Energía', Utilities: 'Suministros (luz, agua, gas)', Other: 'Otros',
  };
  const COUNTRIES = { Germany: 'Alemania', Spain: 'España', France: 'Francia', Italy: 'Italia', Japan: 'Japón', Portugal: 'Portugal', 'United States': 'Estados Unidos' };

  // «Germany (Federal Republic Of) 0.5%» → «Alemania, bono al 0,5 %»: así no se confunde con el peso
  function holdingName(text) {
    const country = Object.keys(COUNTRIES).find((c) => new RegExp(`^${c} ?\\(`, 'i').test(text));
    const named = country ? text.replace(/^[^)]*\)/, COUNTRIES[country]) : text;
    return named
      .replace(/\s+([\d.]+)%$/, (_, rate) => `, bono al ${rate.replace('.', ',')} %`)
      .replace(/,? (Inc|Corp|Corporation|Company Limited|Co Ltd|Corp Ltd|Limited|Ltd|PLC|N\.?V|S\.?A|SE|AG)\.?$/i, '');
  }

  // Regiones, sectores y principales valores, en % del fondo: { regions, sectors, holdings, date }
  async function composition(asset) {
    const symbol = asset.symbol || `${asset.isin}:EUR`;
    const page = new DOMParser().parseFromString(await relay(asset.kind === 'etf' ? '/composicion-etf' : '/composicion-fondo', { s: symbol }), 'text/html');
    if (!page.title.includes(symbol)) throw new Error('página de otro activo');
    const weight = (cell) => (/^-?[\d.]+%$/.test(cell?.textContent.trim() ?? '') ? parseFloat(cell.textContent) : 0);
    const table = (box, names) => [...page.querySelectorAll(`${box} tbody tr`)].map((row) => {
      const name = row.cells[0]?.textContent.trim() ?? '';
      return { name: names[name] ?? name, weight: weight(row.cells[1]), group: /row--colored/.test(row.className) };
    }).filter((r) => r.name && r.weight);
    const regions = table('.mod-weightings__regions__table', REGIONS);
    // La fuente agrupa por continentes; el nombre se ajusta a lo que hay dentro
    const has = (name) => regions.some((r) => r.name === name);
    for (const r of regions) {
      if (r.name === 'América' && !has('Latinoamérica')) r.name = 'Norteamérica';
      if (r.name === 'Europa' && has('Oriente Medio')) r.name = 'Europa y Oriente Medio';
    }
    const top = [...page.querySelectorAll('table')].find((t) => /^\s*Company/.test(t.querySelector('thead')?.textContent ?? ''));
    const holdings = [...(top?.rows ?? [])].filter((row) => row.cells.length >= 3 && row.querySelector('td')).map((row) => ({
      name: holdingName((row.cells[0].querySelector('a') ?? row.cells[0].firstChild)?.textContent.trim() ?? ''), weight: weight(row.cells[2]),
    })).filter((r) => r.name && r.weight).slice(0, 10);
    const day = [...page.querySelectorAll('.mod-disclaimer')].map((n) => n.textContent.match(/As of (\w{3})\w* (\d+) (\d{4})\. (?:Sectors|Regions)/)).find(Boolean);
    const month = day ? MONTHS.findIndex((m) => m.startsWith(day[1])) + 1 : 0;
    return {
      regions, holdings, sectors: table('.mod-weightings__sectors__table', SECTORS),
      date: month ? `${day[3]}-${String(month).padStart(2, '0')}-${day[2].padStart(2, '0')}` : '',
    };
  }

  return { search, describe, update, composition, isIsin, fold };
})();
