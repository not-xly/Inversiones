// Recadero: trae a la app páginas públicas de datos que el móvil no puede leer directamente.
// Solo admite las consultas de esta lista; no recibe ni guarda participaciones, fechas ni carteras.

const APP = 'https://not-xly.github.io';
const LOCAL = /^http:\/\/127\.0\.0\.1:\d+$/; // pruebas en el ordenador

const DAY = /^\d{4}\/\d\d\/\d\d$/;
const TICKER = /^[A-Z0-9.&-]{1,20}(:[A-Z0-9]{2,5}){1,2}$/;

// ruta: [parámetros con su formato, dirección, segundos en caché]
const ROUTES = {
  '/buscar': [{ q: /^[^<>]{2,60}$/ }, (p) => `https://markets.ft.com/data/searchapi/searchsecurities?query=${encodeURIComponent(p.q)}`, 86400],
  '/buscar-nombre': [{ q: /^[^<>]{2,60}$/ }, (p) => `https://query1.finance.yahoo.com/v1/finance/search?quotesCount=12&newsCount=0&q=${encodeURIComponent(p.q)}`, 86400],
  '/fondo': [{ s: TICKER }, (p) => `https://markets.ft.com/data/funds/tearsheet/summary?s=${encodeURIComponent(p.s)}`, 86400],
  '/accion': [{ s: TICKER }, (p) => `https://markets.ft.com/data/equities/tearsheet/summary?s=${encodeURIComponent(p.s)}`, 86400],
  '/etf': [{ s: TICKER }, (p) => `https://markets.ft.com/data/etfs/tearsheet/summary?s=${encodeURIComponent(p.s)}`, 86400],
  '/composicion-fondo': [{ s: TICKER }, (p) => `https://markets.ft.com/data/funds/tearsheet/holdings?s=${encodeURIComponent(p.s)}`, 86400],
  '/composicion-etf': [{ s: TICKER }, (p) => `https://markets.ft.com/data/etfs/tearsheet/holdings?s=${encodeURIComponent(p.s)}`, 86400],
  '/valores': [{ id: /^\d{1,12}$/, desde: DAY, hasta: DAY }, (p) => `https://markets.ft.com/data/equities/ajax/get-historical-prices?startDate=${p.desde}&endDate=${p.hasta}&symbol=${p.id}`, 900],
};

export default {
  async fetch(request) {
    const origin = request.headers.get('Origin') ?? '';
    const headers = { 'Vary': 'Origin' };
    const answer = (status, text) => new Response(text, { status, headers });
    if (origin !== APP && !LOCAL.test(origin)) return answer(403, 'Solo para la app Inversiones');
    headers['Access-Control-Allow-Origin'] = origin;
    if (request.method !== 'GET') return answer(405, 'Solo consultas');

    const url = new URL(request.url);
    const route = ROUTES[url.pathname];
    if (!route) return answer(404, 'Consulta desconocida');
    const [formats, target, seconds] = route;
    const params = {};
    for (const [name, format] of Object.entries(formats)) {
      params[name] = url.searchParams.get(name) ?? '';
      if (!format.test(params[name])) return answer(400, `Dato no válido: ${name}`);
    }
    try {
      const response = await fetch(target(params), {
        headers: { 'User-Agent': 'Mozilla/5.0' },
        signal: AbortSignal.timeout(25000),
        cf: { cacheEverything: true, cacheTtlByStatus: { '200-299': seconds, '300-599': 0 } },
      });
      headers['Content-Type'] = response.headers.get('Content-Type') ?? 'text/plain; charset=utf-8';
      headers['Cache-Control'] = 'no-store';
      return new Response(response.body, { status: response.ok ? 200 : 502, headers: { ...headers, 'X-Origen': String(response.status), 'Access-Control-Expose-Headers': 'X-Origen' } });
    } catch {
      return answer(504, 'La web de datos no responde');
    }
  },
};
