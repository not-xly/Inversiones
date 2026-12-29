(() => {
  'use strict';

  const STORAGE_KEY = 'inversiones-v1';
  const TYPES = [['variable', 'Renta variable'], ['mixto', 'Mixto'], ['fija', 'Renta fija'], ['monetario', 'Monetario']];
  const TYPE_LABEL = Object.fromEntries(TYPES);
  // Datos del ejemplo inicial; se cambian en la ficha de cada activo
  const EXAMPLE = { units: 100, start: '2024-05-20', isins: ['LU0996182563', 'LU1966822956', 'ES0182769002', 'ES0173311103', 'ES0110407097', 'LU1213836080'] };
  const STALE_DAYS = 8;
  const FIRST_YEAR = 2017; // primer año con el cierre anterior conocido: los valores empiezan en diciembre de 2016
  const MAX_YEARS = 10;    // años completos del histórico, además del año en curso
  const PERIODS = [1, 3, 5, 7, 10]; // años de las rentabilidades anualizadas
  const yearsLabel = (n) => (n === 1 ? '1 año' : `${n} años`);
  const MAX_COMPARED = 4;
  const MAX_RESEARCH = 10;       // activos en estudio que se recuerdan sin estar en la lista ni comparándose
  const REFRESH_MINUTES = 15;
  const CACHE_KEY = 'inversiones-valores-v1'; // valores descargados; se pueden volver a bajar
  const COMPOSITION_KEY = 'inversiones-composicion-v1'; // regiones, sectores y valores de cada fondo; se pueden volver a bajar
  const COMPOSITION_DAYS = 1;
  const KINDS = { fondo: 'Fondo', accion: 'Acción', etf: 'ETF' };
  const { isIsin, fold } = window.Market;

  const $ = (id) => document.getElementById(id);
  // En pantalla los importes totales van sin decimales y el valor de cada participación, con dos.
  // Los cálculos y el Excel usan la cifra exacta
  const euro = new Intl.NumberFormat('es-ES', { style: 'currency', currency: 'EUR', maximumFractionDigits: 0, useGrouping: 'always' });
  const price = new Intl.NumberFormat('es-ES', { minimumFractionDigits: 2, maximumFractionDigits: 2, useGrouping: 'always' });
  const amount = new Intl.NumberFormat('es-ES', { maximumFractionDigits: 6, useGrouping: 'always' });
  const percent = new Intl.NumberFormat('es-ES', { style: 'percent', minimumFractionDigits: 1, maximumFractionDigits: 1 });
  const change = new Intl.NumberFormat('es-ES', { style: 'percent', minimumFractionDigits: 2, maximumFractionDigits: 2, signDisplay: 'exceptZero' });
  const euroChange = new Intl.NumberFormat('es-ES', { style: 'currency', currency: 'EUR', maximumFractionDigits: 0, signDisplay: 'exceptZero', useGrouping: 'always' });
  const unitChange = new Intl.NumberFormat('es-ES', { style: 'currency', currency: 'EUR', signDisplay: 'exceptZero', useGrouping: 'always' });
  const COLLATOR = new Intl.Collator('es', { sensitivity: 'base', numeric: true });
  const longDate = (iso) => new Date(`${iso}T12:00:00`).toLocaleDateString('es-ES', { day: 'numeric', month: 'short', year: 'numeric' });
  const monthYear = (iso) => new Date(`${iso}T12:00:00`).toLocaleDateString('es-ES', { month: 'short', year: 'numeric' });
  const shortDate = (iso) => new Date(`${iso}T12:00:00`).toLocaleDateString('es-ES', { day: 'numeric', month: 'short' });
  const today = () => new Date().toLocaleDateString('sv');
  const isDate = (text) => /^\d{4}-\d\d-\d\d$/.test(text) && !Number.isNaN(Date.parse(text));
  // Para mostrar las compras ya medidas: la más reciente arriba y las que no tienen fecha al final
  const newestFirst = (buys) => [...buys.filter((b) => b.buy.start).reverse(), ...buys.filter((b) => !b.buy.start)];
  const byDate = (a, b) => ((a.start || '9') < (b.start || '9') ? -1 : a.start === b.start ? 0 : 1);
  const newId = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 8);

  const MAX_SLICES = 8; // porciones de la tarta, con «Otros»
  const RESEARCH = '#investigacion'; // pestaña de los activos que solo se siguen

  let catalog = [];    // activos publicados con la app
  let published = null; // sus valores publicados: { checked, funds }
  let values = null;   // valores a la vista: publicados y descargados, { funds }
  let cache = loadCache(); // descargado en el móvil: { ISIN: { history, native, warnings, checked } }
  let draft = null;    // activo encontrado que aún no se ha guardado
  let loadError = false;
  let current = '';    // cartera a la vista; '' = Total, o RESEARCH
  let period = 'all';  // lo que enseña la lista: 'all', 'year', 'day' o los meses de LIST_MONTHS
  const LIST_MONTHS = { 12: ['1 a', '1 año'], 6: ['6 m', '6 meses'], 3: ['3 m', '3 meses'] };
  let overview = false; // si se ve el resumen con el reparto y la tarta
  let sheet = null;    // borrador de la ficha abierta
  let groupId = null;  // cartera que se está editando
  let data = load();

  // ---------- Datos guardados en el móvil ----------

  // Una compra: { start, units, price }; price null = valor publicado ese día.
  // Sin participaciones sirve para seguir el activo desde una fecha.
  function cleanBuys(h) {
    // Antes había una sola compra, guardada en el propio activo
    return (Array.isArray(h.buys) ? h.buys : [h]).filter((b) => b && typeof b === 'object').map((b) => ({
      start: isDate(b.start) ? b.start : '',
      units: Number.isFinite(b.units) && b.units >= 0 ? b.units : 0,
      price: Number.isFinite(b.price) && b.price > 0 ? b.price : null,
    })).filter((b) => b.start || b.units || b.price).sort(byDate);
  }

  function clean(raw) {
    const holdings = {};
    for (const [isin, h] of Object.entries(raw?.holdings ?? {})) {
      if (!h || typeof h !== 'object') continue;
      holdings[isin] = {
        buys: cleanBuys(h),
        type: TYPE_LABEL[h.type] ? h.type : '', // '' = el del catálogo
        ...(h.research === true && { research: true }), // en investigación: compra virtual, no cuenta en las carteras
      };
    }
    const groups = (Array.isArray(raw?.groups) ? raw.groups : [])
      .filter((g) => g && typeof g.id === 'string' && typeof g.name === 'string' && g.name.trim())
      .map((g) => ({
        id: g.id,
        name: g.name.trim(),
        isins: [...new Set((Array.isArray(g.isins) ? g.isins : []).filter((i) => typeof i === 'string'))],
      }));
    const compare = [...new Set((Array.isArray(raw?.compare) ? raw.compare : []).filter((i) => typeof i === 'string'))].slice(0, MAX_COMPARED);
    const text = (v) => (typeof v === 'string' ? v : '');
    const assets = {};
    for (const [isin, a] of Object.entries(raw?.assets ?? {})) {
      if (!a || !KINDS[a.kind] || !text(a.name) || !/^\d+$/.test(a.xid) || !/^[A-Z]{3}$/.test(a.currency)) continue;
      assets[isin] = {
        isin, kind: a.kind, name: a.name, xid: a.xid, currency: a.currency,
        code: text(a.code), symbol: text(a.symbol), market: text(a.market), category: text(a.category),
        type: TYPE_LABEL[a.type] ? a.type : '', pays: a.pays === true,
      };
    }
    // aside: activos fuera de la lista (quitados, o solo en estudio en el comparador)
    const aside = [...new Set((Array.isArray(raw?.aside) ? raw.aside : []).filter((i) => typeof i === 'string'))];
    const since = isDate(raw?.since) ? raw.since : ''; // '' = 1 de enero del año en curso
    const order = ['ratio', 'gain'].includes(raw?.order) ? raw.order : ''; // orden de la lista: '' = por valor (en investigación, por nombre)
    return { holdings, groups, compare, assets, aside, since, order };
  }

  function example() {
    const { units, start, isins } = EXAMPLE;
    return clean({
      holdings: Object.fromEntries(isins.map((isin) => [isin, { units, start }])),
      groups: [{ id: newId(), name: 'Cartera 1', isins: isins.slice(0, 4) }],
    });
  }

  function load() {
    const stored = localStorage.getItem(STORAGE_KEY);
    if (stored === null) return example();
    try {
      return clean(JSON.parse(stored));
    } catch {
      // Datos ilegibles: se apartan para poder recuperarlos, en vez de sobrescribirlos
      localStorage.setItem(`${STORAGE_KEY}-ilegible`, stored);
      return clean(null);
    }
  }

  // Solo cambia lo que hay en memoria si se ha podido guardar
  function commit(next) {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
    } catch {
      alert('No se ha podido guardar: el almacenamiento está lleno.');
      return false;
    }
    data = next;
    return true;
  }

  // ---------- Activos y valores ----------

  // Los valores se guardan compactos: días desde el anterior y valor
  function loadCache() {
    const result = {};
    try {
      for (const [isin, c] of Object.entries(JSON.parse(localStorage.getItem(CACHE_KEY)) ?? {})) {
        let day = 0;
        const history = c.days.map((step, i) => {
          day += step;
          return [new Date(day * 86400000).toISOString().slice(0, 10), c.values[i]];
        });
        result[isin] = { history, native: c.native ?? null, warnings: c.warnings ?? [], checked: c.checked ?? 0 };
      }
      return result;
    } catch {
      return {};
    }
  }

  function saveCache() {
    const keep = {};
    for (const { isin } of [...catalog, ...Object.values(data.assets)]) {
      const c = cache[isin];
      if (!c) continue;
      let before = 0;
      const days = c.history.map(([date]) => {
        const day = Date.parse(date) / 86400000;
        const step = day - before;
        before = day;
        return step;
      });
      keep[isin] = { days, values: c.history.map((p) => p[1]), native: c.native, warnings: c.warnings, checked: c.checked };
    }
    try {
      localStorage.setItem(CACHE_KEY, JSON.stringify(keep));
    } catch { /* sin sitio: se volverán a bajar la próxima vez */ }
  }

  const known = () => {
    const isins = new Set(catalog.map((a) => a.isin));
    const own = Object.values(data.assets).filter((a) => !isins.has(a.isin));
    return [...catalog, ...own, ...(draft && !isins.has(draft.isin) && !data.assets[draft.isin] ? [draft] : [])];
  };
  const isListed = (isin) => !data.aside.includes(isin) && draft?.isin !== isin;
  const listed = () => known().filter((a) => isListed(a.isin));
  const inResearch = (isin) => data.holdings[isin]?.research === true;
  const owned = () => listed().filter((a) => !inResearch(a.isin));
  const researched = () => listed().filter((a) => inResearch(a.isin));

  // Cierres de cada año según los valores diarios
  function closesOf(history) {
    const closes = {};
    for (const [date, value] of history) {
      if (date.slice(5, 10) >= '12-20') closes[date.slice(0, 4)] = value;
    }
    delete closes[today().slice(0, 4)];
    return closes;
  }

  function rebuild() {
    if (!published && !Object.keys(cache).length) return;
    const funds = {};
    for (const { isin } of known()) {
      const base = published?.funds?.[isin];
      const extra = cache[isin];
      if (!base && !extra) continue;
      const last = base?.history?.at(-1)?.[0] ?? '';
      const history = [...(base?.history ?? []), ...(extra?.history ?? []).filter(([date]) => date > last)];
      funds[isin] = { history, closes: { ...closesOf(history), ...base?.closes }, warnings: extra?.warnings ?? base?.warnings ?? [], native: extra?.native ?? null };
    }
    values = { funds };
  }

  async function updateAsset(asset) {
    const isin = asset.isin;
    const { history, native, warnings } = await window.Market.update({ currency: 'EUR', ...asset }, historyOf(isin));
    const last = published?.funds?.[isin]?.history?.at(-1)?.[0] ?? '';
    cache[isin] = { history: history.filter(([date]) => date > last), native: native ?? cache[isin]?.native ?? null, warnings, checked: Date.now() };
    rebuild();
  }

  let refreshing = false;
  let refreshFailed = false;

  // Al abrir la app: trae los últimos valores de la lista y de lo que se está comparando
  async function refresh() {
    if (refreshing) return;
    const due = known().filter((a) => (isListed(a.isin) || data.compare.includes(a.isin))
      && Date.now() - (cache[a.isin]?.checked ?? 0) > REFRESH_MINUTES * 60000);
    if (!due.length) return;
    refreshing = true;
    refreshFailed = false;
    showNews();
    const work = async () => {
      for (let asset = due.shift(); asset; asset = due.shift()) {
        try {
          await updateAsset(asset);
        } catch {
          refreshFailed = true; // siguen a la vista los valores anteriores, con su fecha
        }
      }
    };
    await Promise.all([work(), work(), work(), work()]);
    saveCache();
    refreshing = false;
    showNews();
  }

  // Con una hoja abierta no se toca nada: se actualiza al cerrarla
  function showNews() {
    if (!document.querySelector('dialog[open]')) render();
  }

  // ---------- Cálculos ----------

  const historyOf = (isin) => values?.funds?.[isin]?.history ?? [];

  // Último valor publicado en esa fecha o antes
  function valueAt(history, date) {
    let low = 0;
    let high = history.length;
    while (low < high) {
      const mid = (low + high) >> 1;
      if (history[mid][0] <= date) low = mid + 1;
      else high = mid;
    }
    return low ? history[low - 1] : null;
  }

  function measureBuy(history, buy) {
    const last = history.at(-1) ?? null;
    const published = buy.start ? valueAt(history, buy.start) : null;
    const from = buy.price ? [buy.start, buy.price] : published;
    const value = last ? buy.units * last[1] : 0;
    const cost = last && from ? buy.units * from[1] : null;
    return { buy, published, from, value, cost, gain: cost === null ? null : value - cost, ratio: last && from ? last[1] / from[1] - 1 : null };
  }

  // Suma de todas las compras. La rentabilidad solo cuenta las que tienen valor de compra
  function measure(asset, holding) {
    const history = historyOf(asset.isin);
    const buys = holding.buys.map((b) => measureBuy(history, b));
    const known = buys.filter((b) => b.cost > 0);
    const sum = (list, get) => list.reduce((total, b) => total + get(b), 0);
    const cost = known.length ? sum(known, (b) => b.cost) : null;
    const gain = known.length ? sum(known, (b) => b.gain) : null;
    return {
      asset,
      holding,
      buys,
      type: asset.kind === 'accion' ? 'variable' : holding.type || asset.type || 'variable',
      last: history.at(-1) ?? null,
      units: sum(buys, (b) => b.buy.units),
      start: (buys.find((b) => b.buy.units && b.buy.start) ?? buys[0])?.buy.start ?? '',
      average: known.length ? cost / sum(known, (b) => b.buy.units) : null,
      value: sum(buys, (b) => b.value),
      cost,
      gain,
      ratio: known.length ? gain / cost : buys[0]?.ratio ?? null,
      partial: buys.some((b) => b.value > 0 && b.cost === null),
    };
  }

  const holdingOf = (isin) => data.holdings[isin] ?? { buys: [], type: '' };

  // Variación desde una fecha: lo comprado antes parte de su valor ese día; lo comprado después, de su compra
  function changeSince(items, since) {
    let base = 0;
    let gain = 0;
    let later = false;
    let partial = false;
    for (const { asset, buys } of items) {
      const then = valueAt(historyOf(asset.isin), since);
      for (const { buy, value, cost } of buys) {
        if (!value) continue;
        const after = buy.start >= since;
        const from = after ? cost : buy.start && then ? buy.units * then[1] : null;
        if (from === null) {
          partial = true;
          continue;
        }
        later ||= after;
        base += from;
        gain += value - from;
      }
    }
    return { base, gain, later, partial, ratio: base ? gain / base : null };
  }

  // El año en curso, el mismo para toda la lista: el del valor más reciente. En los primeros
  // días de enero, los que aún no tengan valor del año nuevo salen a cero
  const listYear = () => listed().map((a) => historyOf(a.isin).at(-1)?.[0] ?? '').sort().at(-1)?.slice(0, 4) || today().slice(0, 4);

  // El mismo activo con el cambio del periodo elegido. Cada uno se mide hasta su
  // último valor publicado, que no es del mismo día en todos
  function inPeriod(item, research) {
    const history = historyOf(item.asset.isin);
    const none = { ...item, base: 0, gain: null, ratio: null };
    if (history.length < 2) return none;
    const end = history.at(-1);
    const wanted = period === 'day' ? history.at(-2)[0] : period === 'year' ? yearStart(listYear()) : monthsBefore(end[0], Number(period));
    const then = valueAt(history, wanted);
    // Sin dinero invertido solo cuenta lo que ha hecho el activo
    if (research || !item.value) return then ? { ...none, ratio: end[1] / then[1] - 1 } : none;
    const since = then ? then[0] : wanted;
    const { base, gain, partial, ratio } = changeSince([item], since);
    if (ratio === null) return { ...none, missing: true };
    return { ...item, base, gain, ratio, own: then ? end[1] / then[1] - 1 : null, missing: partial }; // own: lo que ha hecho el activo, se tuviera o no
  }

  const sinceDate = () => data.since || `${today().slice(0, 4)}-01-01`;

  function portfolio(isins, assets = owned()) {
    const items = assets.filter((a) => !isins || isins.includes(a.isin)).map((a) => measure(a, holdingOf(a.isin)));
    const total = items.reduce((sum, i) => sum + i.value, 0);
    const known = items.filter((i) => i.cost > 0);
    const cost = known.reduce((sum, i) => sum + i.cost, 0);
    const gain = known.reduce((sum, i) => sum + i.gain, 0);
    for (const item of items) item.weight = total ? item.value / total : 0;
    items.sort((a, b) => b.value - a.value || COLLATOR.compare(a.asset.name, b.asset.name));
    const split = TYPES.map(([type, label]) => {
      const value = items.filter((i) => i.type === type).reduce((sum, i) => sum + i.value, 0);
      return { type, label, value, weight: total ? value / total : 0 };
    });
    return {
      items, total, cost, gain, split,
      ratio: cost ? gain / cost : null,
      partial: items.some((i) => i.partial),
    };
  }

  // Rentabilidad de hasta 10 años completos y de lo que va de año; null en los años sin datos
  function yearly(isin) {
    const closes = values?.funds?.[isin]?.closes ?? {};
    const last = historyOf(isin).at(-1);
    if (!last) return [];
    const year = Number(last[0].slice(0, 4));
    const rows = [];
    for (let y = year; y >= Math.max(FIRST_YEAR, year - MAX_YEARS); y--) {
      const end = y === year ? last[1] : closes[y];
      const begin = closes[y - 1];
      rows.push({ year: y, running: y === year, end: end ?? null, ratio: end && begin ? end / begin - 1 : null });
    }
    return rows;
  }

  function monthsBefore(iso, n) {
    const [year, month, day] = iso.split('-').map(Number);
    const lastDay = new Date(Date.UTC(year, month - n, 0)).getUTCDate(); // el 31 de mayo menos 3 meses es el 28 de febrero
    return new Date(Date.UTC(year, month - 1 - n, Math.min(day, lastDay))).toISOString().slice(0, 10);
  }
  const yearStart = (iso) => `${iso.slice(0, 4) - 1}-12-31`; // el año parte del cierre del anterior
  const yearsBefore = (iso, n) => `${Number(iso.slice(0, 4)) - n}${iso.slice(4)}`;

  // Rentabilidad media por año hasta el último valor; null si el activo es más joven
  function annualized(isin, years) {
    const history = historyOf(isin);
    const last = history.at(-1);
    const from = last && valueAt(history, yearsBefore(last[0], years));
    return from ? (last[1] / from[1]) ** (1 / years) - 1 : null;
  }

  // Rentabilidad media por año desde las compras, según la fecha y el importe de cada una.
  // null si falta algún dato o si, de media, el dinero lleva menos de un año: saldría un porcentaje engañoso
  function yearlyReturn({ buys, last }) {
    const bought = buys.filter((b) => b.buy.units);
    // Sin participaciones se sigue el activo como si fuera una
    const flows = (bought.length ? bought : buys.slice(0, 1)).map(({ buy, from }) => ({
      units: buy.units || 1, price: from?.[1], years: last && buy.start ? (Date.parse(last[0]) - Date.parse(buy.start)) / 86400000 / 365.25 : NaN,
    }));
    if (!flows.length || flows.some((f) => !f.price || !(f.years >= 0))) return null;
    const sum = (get) => flows.reduce((total, f) => total + get(f), 0);
    const cost = sum((f) => f.units * f.price);
    if (sum((f) => f.units * f.price * f.years) / cost < 0.998) return null; // un año justo son 365 días
    const value = sum((f) => f.units) * last[1];
    let low = -1;
    let high = 1;
    const grown = (rate) => sum((f) => f.units * f.price * (1 + rate) ** f.years);
    while (grown(high) < value) high *= 2;
    for (let i = 0; i < 60; i++) {
      const middle = (low + high) / 2;
      if (grown(middle) > value) high = middle;
      else low = middle;
    }
    return (low + high) / 2;
  }

  // ---------- Pantalla principal ----------

  function make(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
  }

  const tone = (n) => (n > 0 ? 'up' : n < 0 ? 'down' : '');

  function show(id) {
    current = id;
    render();
    document.querySelector('.main').scrollTop = 0;
  }

  // Total, un desplegable para elegir cartera y el botón de añadir otra
  let tabNames = '';
  function renderTabs() {
    const options = [...data.groups.map((g) => [g.id, g.name]), [RESEARCH, 'Investigación']];
    // Solo se rehace si cambia algo: en el iPhone se cerraría la lista abierta
    if (tabNames !== JSON.stringify(options)) {
      tabNames = JSON.stringify(options);
      const hint = new Option('Carteras', '');
      hint.disabled = hint.hidden = true;
      $('tab-group').replaceChildren(hint, ...options.map(([id, name]) => new Option(name, id)));
    }
    $('tab-group').value = current;
    $('tab-group').classList.toggle('selected', Boolean(current));
    $('tab-total').classList.toggle('selected', !current);
    $('tab-total').setAttribute('aria-pressed', String(!current));
  }

  $('tab-total').addEventListener('click', () => show(''));
  $('tab-group').addEventListener('change', () => {
    $('tab-group').blur();
    show($('tab-group').value);
  });
  $('tab-new').addEventListener('click', () => openGroup(null));

  function renderSummary(p, group) {
    const top = make('div', 'summary-top');
    top.append(make('span', '', group ? 'Valor actual de la cartera' : 'Valor total actual'));
    const line = make('p', 'change');
    if (p.ratio === null) line.append(make('span', '', 'Añade tus compras en la ficha de cada activo'));
    else {
      line.append(
        make('b', tone(p.gain), change.format(p.ratio)),
        make('span', `gain ${tone(p.gain)}`, euroChange.format(p.gain)),
        make('span', '', ` · Compra ${euro.format(p.cost)}`),
      );
    }
    const bar = make('div', 'split');
    bar.setAttribute('aria-hidden', 'true');
    const legend = make('dl', 'legend');
    for (const { type, label, weight } of p.split) {
      if (weight) {
        const part = make('i');
        part.style.cssText = `flex:${weight} 0 0;background:var(--type-${type})`;
        bar.append(part);
      }
      const box = make('div');
      const term = make('dt', '', label);
      term.style.setProperty('--dot', `var(--type-${type})`);
      box.append(term, make('dd', '', percent.format(weight)));
      legend.append(box);
    }
    $('summary').replaceChildren(top, make('p', 'total', euro.format(p.total)), line, bar, legend);
  }

  function renderResearch(p) {
    const count = p.items.length;
    $('summary').replaceChildren(
      make('p', 'research-title', 'Investigación'),
      make('p', 'research-text', count
        ? `${count} ${count === 1 ? 'activo' : 'activos'} en seguimiento, con una participación virtual de cada uno. No cuentan en tus carteras.`
        : 'Aquí puedes seguir un fondo o una acción antes de decidir si lo compras. Pulsa + para añadirlo.'),
    );
  }

  // Tarta con el peso de cada activo, de mayor a menor; los más pequeños se agrupan en «Otros»
  function renderPie(items) {
    const owned = items.filter((i) => i.value > 0);
    $('pie').hidden = !owned.length;
    if (!owned.length) return;
    const shown = owned.length > MAX_SLICES ? owned.slice(0, MAX_SLICES - 1) : owned;
    const slices = shown.map(({ asset, value, weight }, i) => ({
      name: asset.name, value, weight, color: `color-mix(in oklab, var(--tint) ${Math.round(100 - (i * 78) / Math.max(shown.length - 1, 3))}%, var(--card))`,
    }));
    const rest = owned.slice(shown.length);
    if (rest.length) {
      const sum = (key) => rest.reduce((total, i) => total + i[key], 0);
      slices.push({ name: `Otros (${rest.length})`, value: sum('value'), weight: sum('weight'), color: 'var(--rest)' });
    }

    const root = svg('svg', { viewBox: '0 0 120 120', role: 'img', 'aria-label': 'Peso de cada activo' });
    const gap = slices.length > 1 ? 0.7 : 0;
    let before = 0;
    const arcs = slices.map((slice) => {
      const size = slice.weight * 100;
      const arc = svg('circle', {
        cx: 60, cy: 60, r: 48, pathLength: 100, transform: 'rotate(-90 60 60)',
        'stroke-dasharray': `${Math.max(size - gap, 0.3)} 100`, 'stroke-dashoffset': -before,
      });
      arc.style.stroke = slice.color;
      before += size;
      slice.end = before;
      return arc;
    });
    const figure = svg('text', { class: 'pie-figure', x: 60, y: 63 });
    const caption = svg('text', { class: 'pie-caption', x: 60, y: 78 });
    root.append(...arcs, figure, caption);

    let picked = -1;
    const pick = (index) => {
      picked = index === picked ? -1 : index;
      const slice = slices[picked];
      figure.textContent = slice ? percent.format(slice.weight) : owned.length;
      caption.textContent = slice ? euro.format(slice.value) : owned.length === 1 ? 'activo' : 'activos';
      [arcs, rows].forEach((list) => list.forEach((node, i) => node.classList.toggle('faded', picked >= 0 && i !== picked)));
    };
    const rows = slices.map(({ name, weight, color }, i) => {
      const row = make('button', 'pie-row');
      row.type = 'button';
      const label = make('span', '', name);
      label.style.setProperty('--dot', color);
      row.append(label, make('b', '', percent.format(weight)));
      row.addEventListener('click', () => pick(i));
      return row;
    });
    root.addEventListener('click', (event) => {
      const box = root.getBoundingClientRect();
      const [x, y] = [event.clientX - box.left - box.width / 2, event.clientY - box.top - box.height / 2];
      if (Math.hypot(x, y) < box.width * 0.28) return;
      const turn = ((Math.atan2(x, -y) / (2 * Math.PI) + 1) % 1) * 100;
      pick(Math.max(slices.findIndex((slice) => turn <= slice.end), 0));
    });
    const legend = make('div', 'pie-legend');
    legend.append(...rows);
    pick(-1);
    $('pie').replaceChildren(root, legend);
  }

  // El campo de fecha no se vuelve a crear: en el iPhone se cerraría el calendario
  function renderSince(p) {
    $('since').hidden = p.ratio === null;
    if (document.activeElement !== $('since-date')) $('since-date').value = sinceDate();
    $('since-date').max = today();
    const c = changeSince(p.items, sinceDate());
    const figures = ({ ratio, gain }) => (ratio === null ? [make('span', '', '—')] : [
      make('b', tone(gain), change.format(ratio)),
      make('span', `gain ${tone(gain)}`, euroChange.format(gain)),
    ]);
    $('since-result').replaceChildren(...figures(c));
    // Solo si hay renta fija o monetario, y algo más: si no, repetiría la cifra de arriba
    const risky = p.items.filter((i) => i.type !== 'fija' && i.type !== 'monetario');
    const r = changeSince(risky, sinceDate());
    const differs = r.ratio !== null && p.items.some((i) => i.value > 0 && !risky.includes(i));
    $('since-risky').hidden = $('since-risky-label').hidden = !differs;
    $('since-risky').replaceChildren(...figures(r));
    const notes = [];
    if (c.later) notes.push('Lo comprado después de esa fecha cuenta desde su compra.');
    if (c.partial) notes.push('No incluye compras sin valor conocido en esa fecha.');
    $('since-note').textContent = notes.join(' ');
    $('since-note').hidden = !notes.length;
  }

  $('since-date').addEventListener('change', () => {
    const date = $('since-date').value;
    if (date > today()) return;
    if (commit({ ...data, since: date })) renderSince(portfolio(data.groups.find((g) => g.id === current)?.isins));
  });
  $('since-date').addEventListener('blur', () => { $('since-date').value = sinceDate(); });

  // Fila con el nombre y detalles a la izquierda, y el valor con su ganancia a la derecha
  function makeRow(name, details, value, gain, ratio, open, gainFormat = euroChange, yearly = null) {
    const row = make('button', 'row');
    row.type = 'button';
    const left = [make('span', 'row-name', name), ...details.map((d) => make('span', 'row-sub', d))];
    const right = [make('span', 'row-value', value)];
    if (ratio !== null) right.push(make('span', `row-change ${tone(ratio)}`, change.format(ratio)));
    if (yearly !== null) right.at(-1).prepend(make('span', 'row-yearly', `(${percent.format(yearly)}) `));
    if (gain !== null) right.push(make('span', `row-gain ${tone(gain)}`, gainFormat.format(gain)));
    // Línea a línea, para que cada texto aproveche todo el hueco de la suya
    for (let i = 0; i < Math.max(left.length, right.length); i++) {
      const line = make('span', 'row-line');
      line.append(left[i] ?? make('span'), right[i] ?? '');
      row.append(line);
    }
    row.addEventListener('click', open);
    const li = make('li');
    li.append(row);
    return li;
  }

  function buildRow(item) {
    const details = [item.cost !== null ? `Compra ${euro.format(item.cost)}` : item.units ? 'Falta el valor de compra' : item.start ? 'Sin participaciones' : 'Sin compras'];
    const last = [];
    if (item.start) last.push(`Desde ${monthYear(item.start)}`);
    if (item.value) last.push(`peso ${percent.format(item.weight)}`);
    if (last.length) details.unshift(last.join(' · ')); // la compra, a la altura de la ganancia
    return makeRow(item.asset.name, details, item.last ? euro.format(item.value) : 'Sin datos', item.gain, item.ratio, () => openFund(item.asset), euroChange, yearlyReturn(item));
  }

  function buildResearchRow(item) {
    const from = item.buys[0]?.from;
    const details = from ? [`Desde ${longDate(item.start)}`, `Valor inicial ${price.format(from[1])} €`] : ['Sin valor inicial'];
    return makeRow(item.asset.name, details, item.last ? `${price.format(item.last[1])} €` : 'Sin datos', item.gain, item.ratio, () => openFund(item.asset), unitChange, yearlyReturn(item));
  }

  // Cada cifra va en la misma línea que en «Desde compra», para que nada se mueva al cambiar de periodo
  function buildPeriodRow(item, research) {
    const value = !item.last ? 'Sin datos' : research ? `${price.format(item.last[1])} €` : euro.format(item.value);
    const details = [item.value && !research ? `Peso ${percent.format(item.weight)}` : ''];
    // Con compras dentro del periodo, lo ganado no coincide con el gráfico de la ficha: se enseñan los dos
    if (item.own != null && change.format(item.own) !== change.format(item.ratio)) {
      details.push(`${{ fondo: 'El fondo', accion: 'La acción', etf: 'El ETF' }[item.asset.kind]}: ${change.format(item.own)}`);
    }
    const li = makeRow(item.asset.name, details, value, item.gain, item.ratio, () => openFund(item.asset));
    if (item.ratio === null) li.querySelectorAll('.row-line')[1].append(make('span', 'row-change', '—'));
    return li;
  }

  function buildTotal(name, ratio, gain) {
    const label = period === 'all' ? 'desde compra' : period === 'year' ? `en ${listYear()}` : period === 'day' ? 'último día' : LIST_MONTHS[period][1];
    const result = make('span', 'period-result');
    if (ratio === null) result.append(make('span', 'row-change', '—'));
    else result.append(make('span', `row-change ${tone(gain)}`, change.format(ratio)), make('span', `row-gain ${tone(gain)}`, euroChange.format(gain)));
    const line = make('span', 'row-line');
    line.append(make('span', 'row-name', `${name}, ${label}`), result);
    const li = make('li', 'period-total');
    li.append(line);
    return li;
  }

  const ageInDays = (iso) => (Date.parse(today()) - Date.parse(iso)) / 86400000;

  function problemOf(isin) {
    const last = historyOf(isin).at(-1);
    if (!last) return 'Todavía no hay valores publicados de este activo.';
    const warnings = values.funds[isin].warnings ?? [];
    if (ageInDays(last[0]) > STALE_DAYS) return `Valor sin actualizar desde el ${longDate(last[0])}.`;
    // Si solo falla una de las dos fuentes, el valor sigue siendo bueno
    const serious = warnings.filter((w) => !w.includes('no disponible'));
    return serious.length ? `Dato por revisar: ${serious.join('; ')}.` : '';
  }

  function renderNote(p) {
    if (!values) {
      $('note').textContent = loadError ? 'No se han podido cargar los valores. Comprueba la conexión y vuelve a abrir la aplicación.' : 'Cargando valores…';
      return;
    }
    const dates = p.items.filter((i) => i.last).map((i) => i.last[0]).sort();
    const parts = [];
    if (dates.length) {
      parts.push(dates[0] === dates.at(-1)
        ? `Valores del ${longDate(dates[0])}.`
        : `Valores publicados entre el ${longDate(dates[0])} y el ${longDate(dates.at(-1))}.`);
    }
    if (period === 'all' && p.items.some((i) => yearlyReturn(i) !== null)) parts.push('Entre paréntesis, la rentabilidad media por año.');
    if (refreshing) parts.push('Actualizando…');
    else if (refreshFailed) parts.push('No se han podido actualizar todos: se muestra el último valor conocido.');
    const bad = p.items.filter((i) => problemOf(i.asset.isin)).map((i) => i.asset.name);
    if (bad.length) parts.push(`Revisa: ${bad.join(', ')}.`);
    if (period === 'day' && dates[0] !== dates.at(-1)) parts.push('El último día de cada activo es el de su último valor.');
    if (period === 'all' ? p.partial : p.items.some((i) => i.missing)) {
      parts.push(period === 'all'
        ? 'La rentabilidad no incluye las compras a las que les falta el valor de compra.'
        : 'La rentabilidad no incluye las compras sin valor al empezar el periodo.');
    }
    $('note').textContent = parts.join(' ');
  }

  // En investigación no se ordena por euros: con una participación de cada uno no son comparables
  const orderOf = (research) => (research && data.order === 'gain' ? '' : data.order);

  // El orden solo afecta a la lista: la tarta va siempre por peso
  function sorted(items, research) {
    const byName = (a, b) => COLLATOR.compare(a.asset.name, b.asset.name);
    const order = orderOf(research);
    // Los que no tienen rentabilidad quedan al final
    const rank = (i) => i[order] ?? -Infinity;
    if (order) return [...items].sort((a, b) => (rank(a) === rank(b) ? byName(a, b) : rank(b) - rank(a)));
    return research ? [...items].sort(byName) : items;
  }

  function renderOrder(count, research) {
    $('order-line').hidden = count < 2;
    const options = [['', research ? 'Nombre' : 'Valor'], ['ratio', 'Rentabilidad %'], ...(research ? [] : [['gain', 'Ganancia €']])];
    segmented($('order'), options, orderOf(research), (order) => {
      if (commit({ ...data, order })) render();
    });
  }

  function renderPeriods(count, research) {
    $('period').hidden = !count;
    const options = [['all', research ? 'Desde inicio' : 'Desde compra'], ['year', listYear()], ...['12', '6', '3'].map((n) => [n, LIST_MONTHS[n][0]]), ['day', '1 d']];
    segmented($('period'), options, period, (id) => {
      period = id;
      render();
    });
  }

  // El resumen se abre con su botón. En investigación, o sin activos, es solo un texto y se ve siempre
  function renderOverview(count, group, research) {
    const optional = count > 0 && !research;
    $('overview').hidden = optional && !overview;
    $('overview-btn').hidden = !optional;
    $('overview-btn').textContent = overview ? 'Ocultar situación actual' : 'Ver situación actual';
    $('overview-btn').setAttribute('aria-expanded', String(overview));
    $('group-edit').hidden = !group;
    $('overview-line').hidden = !optional && !group;
  }

  $('overview-btn').addEventListener('click', () => {
    overview = !overview;
    render();
  });
  $('group-edit').addEventListener('click', () => openGroup(data.groups.find((g) => g.id === current)));

  function render() {
    const group = data.groups.find((g) => g.id === current);
    const research = current === RESEARCH;
    if (!group && !research) current = '';
    const p = research ? portfolio(null, researched()) : portfolio(group?.isins);
    renderTabs();
    if (research) {
      renderResearch(p);
      $('since').hidden = true;
    } else {
      renderSummary(p, group);
      renderSince(p);
    }
    renderPie(research ? [] : p.items);
    renderOverview(p.items.length, group, research);
    $('list').hidden = !p.items.length;
    renderPeriods(p.items.length, research);
    renderOrder(p.items.length, research);
    const all = period === 'all';
    const items = sorted(all ? p.items : p.items.map((i) => inPeriod(i, research)), research);
    const rows = items.map((i) => (!all ? buildPeriodRow(i, research) : research ? buildResearchRow(i) : buildRow(i)));
    if (!research && items.length > 1) {
      const base = all ? p.cost : items.reduce((sum, i) => sum + i.base, 0);
      const gain = all ? p.gain : items.reduce((sum, i) => sum + (i.gain ?? 0), 0);
      rows.unshift(buildTotal(group ? 'Cartera' : 'Todo', base ? gain / base : null, gain));
    }
    $('list').replaceChildren(...rows);
    renderNote({ ...p, items });
  }

  // ---------- Gráfico ----------

  const RANGES = [['year', 'Este año'], ['month', '1 m'], ['months', '3 m'], ['1', '1 a'], ['3', '3 a'], ['5', '5 a'], ['10', '10 a']];

  function seriesFor(range) {
    const history = historyOf(sheet.asset.isin);
    const last = history.at(-1);
    if (!last) return [];
    const from = range === 'year' ? yearStart(last[0])
      : range === 'month' ? monthsBefore(last[0], 1)
      : range === 'months' ? monthsBefore(last[0], 3)
      : yearsBefore(last[0], Number(range));
    const first = valueAt(history, from);
    return first ? history.slice(history.indexOf(first)) : history;
  }

  function svg(tag, attributes, text) {
    const node = document.createElementNS('http://www.w3.org/2000/svg', tag);
    for (const [key, value] of Object.entries(attributes)) node.setAttribute(key, value);
    if (text !== undefined) node.textContent = text;
    return node;
  }

  // Dibuja una o varias series [[fecha, valor], …] y avisa con show(fecha) al tocar.
  // Con varias, cada línea lleva su número y su color.
  function drawChart(box, series, format, show) {
    box.onpointerdown = box.onpointermove = box.onpointerleave = box.onpointerup = box.onpointercancel = null;
    const single = series.length === 1;
    const width = box.clientWidth || 330;
    const height = box.clientHeight || 150;
    const right = width - 46; // hueco para las cifras del eje
    const bottom = height - 20;
    const all = series.flat();
    const dates = [...new Set(all.map(([date]) => date))].sort();
    const [first, last] = [dates[0], dates.at(-1)];
    const nums = all.map(([, value]) => value);
    const low = Math.min(...nums);
    const high = Math.max(...nums);
    const span = Date.parse(last) - Date.parse(first);
    const x = (date) => ((Date.parse(date) - Date.parse(first)) / span) * right;
    const y = (value) => bottom - 6 - ((value - low) / (high - low || 1)) * (bottom - 14);
    const colour = (node, i) => {
      if (!single) node.style.setProperty('--serie', `var(--serie-${i})`);
      return node;
    };

    const root = svg('svg', { viewBox: `0 0 ${width} ${height}`, role: 'img', 'aria-label': `Evolución del ${longDate(first)} al ${longDate(last)}` });
    const marks = new Set(); // sin decimales, dos marcas cercanas darían la misma cifra
    for (const value of high > low ? [high, (high + low) / 2, low] : [high]) {
      if (marks.has(format(value))) continue;
      marks.add(format(value));
      root.append(
        svg('line', { class: 'grid', x1: 0, x2: right, y1: y(value), y2: y(value) }),
        svg('text', { x: width, y: y(value) + 4, 'text-anchor': 'end' }, format(value)),
      );
    }
    const label = span < 100 * 86400000 ? shortDate : monthYear;
    // Dos fechas intermedias, a un tercio y a dos; en periodos de pocos días podrían repetirse
    const used = new Set([label(first), label(last)]);
    for (const part of [1 / 3, 2 / 3]) {
      const date = new Date(Date.parse(first) + span * part).toISOString().slice(0, 10);
      if (used.has(label(date))) continue;
      used.add(label(date));
      root.append(
        svg('line', { class: 'grid', x1: x(date), x2: x(date), y1: 0, y2: bottom }),
        svg('text', { x: x(date), y: height - 4, 'text-anchor': 'middle' }, label(date)),
      );
    }
    const cursor = svg('line', { class: 'cursor', y1: 0, y2: bottom, visibility: 'hidden' });
    const extra = single ? '' : ' serie';
    series.forEach((points, i) => {
      const path = points.map((p, k) => `${k ? 'L' : 'M'}${x(p[0]).toFixed(1)} ${y(p[1]).toFixed(1)}`).join('');
      if (single) root.append(svg('path', { class: 'area', d: `${path}L${right} ${bottom}L0 ${bottom}Z` }));
      root.append(colour(svg('path', { class: `line${extra}`, d: path }), i));
    });
    const dots = series.map((_, i) => colour(svg('circle', { class: `dot${extra}`, r: 5 }), i));
    root.append(
      svg('text', { x: 0, y: height - 4 }, label(first)),
      svg('text', { x: right, y: height - 4, 'text-anchor': 'end' }, label(last)),
      cursor, ...dots,
    );
    box.replaceChildren(root);

    const mark = (date, touching) => {
      cursor.setAttribute('x1', x(date));
      cursor.setAttribute('x2', x(date));
      cursor.setAttribute('visibility', touching ? 'visible' : 'hidden');
      series.forEach((points, i) => {
        const point = valueAt(points, date) ?? points[0];
        dots[i].setAttribute('cx', x(touching ? date : point[0]));
        dots[i].setAttribute('cy', y(point[1]));
      });
      show(date);
    };
    const move = (event) => {
      const time = Date.parse(first) + ((event.clientX - box.getBoundingClientRect().left) / right) * span;
      let index = dates.findIndex((d) => Date.parse(d) >= time);
      if (index < 0) index = dates.length - 1;
      else if (index > 0 && time - Date.parse(dates[index - 1]) < Date.parse(dates[index]) - time) index--;
      mark(dates[index], true);
    };
    const end = () => mark(last, false);
    box.onpointerdown = box.onpointermove = move;
    box.onpointerleave = box.onpointerup = box.onpointercancel = end;
    end();
  }

  function renderChart() {
    const points = seriesFor(sheet.range);
    // El año del último valor, que en los primeros días de enero aún puede ser el anterior
    const year = historyOf(sheet.asset.isin).at(-1)?.[0].slice(0, 4);
    segmented($('ranges'), RANGES.map(([id, label]) => [id, id === 'year' && year ? year : label]), sheet.range, (range) => {
      sheet.range = range;
      renderChart();
    });
    if (points.length < 2) {
      $('chart').replaceChildren();
      $('readout').textContent = 'No hay valores suficientes para este periodo.';
      return;
    }
    drawChart($('chart'), [points], (n) => price.format(n), (date) => {
      const value = valueAt(points, date)[1];
      const ratio = value / points[0][1] - 1;
      $('readout').replaceChildren(`${longDate(date)} · ${price.format(value)} € · `, make('b', tone(ratio), change.format(ratio)));
    });
  }

  // ---------- Ficha del activo ----------

  function segmented(box, options, selected, choose, disabled = false) {
    box.replaceChildren(...options.map(([id, label]) => {
      const button = make('button', '', label);
      button.type = 'button';
      button.disabled = disabled;
      button.setAttribute('aria-pressed', String(id === selected));
      button.addEventListener('click', () => choose(id));
      return button;
    }));
  }

  // «1.234,56» o «1234.56» → 1234.56; NaN si no es un número
  function parseNumber(text) {
    let t = text.replace(/\s/g, '');
    if (t.includes(',')) t = t.replace(/\./g, '').replace(',', '.');
    return /^\d*\.?\d+$|^\d+\.$/.test(t) ? Number(t) : NaN;
  }
  const showNumber = (n) => (n ? String(n).replace('.', ',') : '');

  function stat(label, text, className = '') {
    const box = make('div');
    box.append(make('span', '', label), make('b', className, text));
    return box;
  }

  const unitsName = (n) => (sheet.asset.kind === 'accion' ? (n === 1 ? 'acción' : 'acciones') : (n === 1 ? 'participación' : 'participaciones'));

  function renderFund() {
    const { asset } = sheet;
    const m = measure(asset, sheet.holding);
    const watched = m.cost === null ? m.buys[0]?.from : null; // sin participaciones: se sigue desde una fecha
    const research = sheet.holding.research === true;
    if (research) {
      $('fund-stats').replaceChildren(
        stat(m.start ? `Desde ${longDate(m.start)}` : 'Inicio', watched || m.average === null ? '—' : `${price.format(m.average)} €`),
        stat(m.last ? `Valor ${shortDate(m.last[0])}` : 'Valor', m.last ? `${price.format(m.last[1])} €` : '—'),
        stat('Rentabilidad', m.ratio === null ? '—' : change.format(m.ratio), tone(m.ratio)),
      );
    } else $('fund-stats').replaceChildren(
      watched ? stat(longDate(watched[0]), `${price.format(watched[1])} €`) : stat('Compra media', m.average === null ? '—' : `${price.format(m.average)} €`),
      stat(m.last ? `Valor ${shortDate(m.last[0])}` : 'Valor', m.last ? `${price.format(m.last[1])} €` : '—'),
      stat('Rentabilidad', m.ratio === null ? '—' : change.format(m.ratio), tone(m.ratio)),
      stat('Compra total', m.cost === null ? '—' : euro.format(m.cost)),
      stat('Valor actual', euro.format(m.value)),
      stat('Ganancia', m.gain === null ? '—' : euroChange.format(m.gain), `soft ${tone(m.gain)}`),
    );
    $('buys-title').textContent = research ? 'Seguimiento' : m.units ? `Compras · ${amount.format(m.units)} ${unitsName(m.units)}` : 'Compras';
    $('buys').hidden = !m.buys.length;
    $('buys').replaceChildren(...newestFirst(m.buys).map((b) => {
      const { units, start } = b.buy;
      const index = m.buys.indexOf(b); // su sitio en los datos guardados
      if (research) {
        return makeRow(start ? longDate(start) : 'Sin fecha', ['Compra virtual de una ' + unitsName(1)], m.last ? `${price.format(b.value)} €` : 'Sin datos', b.gain, b.ratio, () => openBuy(index), unitChange);
      }
      const details = units
        ? [`${amount.format(units)} ${asset.kind === 'accion' ? 'acc.' : 'part.'}${b.from ? ` a ${price.format(b.from[1])} €` : ''}`, b.cost === null ? 'Falta el valor de compra' : `Compra ${euro.format(b.cost)}`]
        : ['Sin participaciones'];
      return makeRow(start ? longDate(start) : 'Sin fecha', details, euro.format(b.value), units ? b.gain : null, b.ratio, () => openBuy(index));
    }));
    $('buy-add').hidden = research;
    $('fund-move').hidden = sheet.isNew || (!research && m.units > 0);
    $('fund-move').textContent = research ? 'Pasar a mis carteras' : 'Pasar a Investigación';
    $('dest').hidden = !sheet.isNew;
    segmented($('dest'), [['', 'Mis carteras'], [RESEARCH, 'Investigación']], research ? RESEARCH : '', (id) => {
      if ((id === RESEARCH) === research) return;
      const { type, buys } = sheet.holding;
      sheet.holding = id ? virtual({ type, buys: sheet.other ?? [] }) : { type, buys: sheet.other ?? [] };
      sheet.other = buys; // por si se vuelve a la otra opción
      sheet.range = id ? '1' : 'year';
      renderFund();
      renderChart();
    });
    $('buys-hint').textContent = research ? 'Se sigue como si hubieras comprado una ese día. Toca para cambiar la fecha.' : m.buys.length ? 'Toca una compra para cambiarla o borrarla.' : 'Añade cada compra con su fecha y sus participaciones.';
    const unknown = asset.kind !== 'accion' && !asset.type && !sheet.holding.type;
    $('type-hint').hidden = !unknown;
    $('type-hint').textContent = `Elige el tipo.${asset.category ? ` Categoría del fondo: ${asset.category}.` : ''}`;
    segmented($('types'), TYPES, unknown ? '' : m.type, (type) => {
      if (saveHolding({ ...sheet.holding, type })) renderFund();
    }, asset.kind === 'accion');
  }

  // Compra virtual de una participación, desde hoy si no había otra fecha
  const virtual = ({ type, buys }) => ({ type, research: true, buys: [{ start: buys[0]?.start || today(), units: 1, price: buys[0]?.price ?? null }] });

  function metaOf(asset) {
    if (asset.kind === 'accion') return `Acción · ${asset.code} · ${asset.market}`;
    if (asset.kind === 'etf') return `ETF · ${asset.code} · ${asset.market}`;
    return [asset.code || asset.isin, asset.class && `Clase ${asset.class}`, asset.manager].filter(Boolean).join(' · ');
  }

  function noteOf(asset) {
    const parts = [];
    if (asset.currency && asset.currency !== 'EUR') {
      const native = values?.funds?.[asset.isin]?.native;
      const unit = asset.currency === 'GBX' ? 'peniques' : asset.currency;
      parts.push(`Cotiza en ${unit}${native ? ` (${price.format(native[1])} el ${longDate(native[0])})` : ''}. Aquí todo está en euros, con el cambio oficial de cada día.`);
    }
    if (asset.pays) parts.push('Los dividendos que reparte no están incluidos en la rentabilidad.');
    return parts.join(' ');
  }

  function renderYears() {
    $('years-btn').textContent = sheet.years ? 'Ocultar histórico por años' : 'Ver histórico por años';
    $('years-btn').setAttribute('aria-expanded', String(sheet.years));
    $('years').hidden = !sheet.years;
    const table = make('table', 'years');
    const head = make('tr');
    head.append(make('th', '', 'Año'), make('th', '', 'Valor al cierre'), make('th', '', 'Rentabilidad'));
    const thead = make('thead');
    thead.append(head);
    const body = make('tbody');
    for (const { year, running, end, ratio } of yearly(sheet.asset.isin)) {
      const row = make('tr');
      row.append(
        make('th', '', running ? `${year} (hasta hoy)` : String(year)),
        make('td', '', end === null ? '—' : price.format(end)),
        make('td', tone(ratio), ratio === null ? '—' : change.format(ratio)),
      );
      body.append(row);
    }
    table.append(thead, body);
    $('years').replaceChildren(table);
  }

  // ---------- Composición del fondo ----------

  const PARTS = [['regions', 'composición geográfica', 'región'], ['holdings', 'cartera de valores', ''], ['sectors', 'sectores', 'sector']];

  function savedCompositions() {
    try {
      return JSON.parse(localStorage.getItem(COMPOSITION_KEY)) ?? {};
    } catch {
      return {};
    }
  }

  // Se pide al abrir el primer apartado. Sin conexión vale la última guardada, que lleva su fecha
  async function loadComposition() {
    const mine = sheet;
    const { isin } = mine.asset;
    const saved = savedCompositions()[isin];
    if (saved && Date.now() - saved.checked < COMPOSITION_DAYS * 86400000) {
      mine.composition = saved;
      return;
    }
    mine.composition = 'loading';
    try {
      mine.composition = { ...await window.Market.composition(mine.asset), checked: Date.now() };
      try {
        localStorage.setItem(COMPOSITION_KEY, JSON.stringify({ ...savedCompositions(), [isin]: mine.composition }));
      } catch { /* sin sitio: se volverá a pedir */ }
    } catch {
      mine.composition = saved ?? 'failed';
    }
    if (sheet === mine) renderComposition();
  }

  function compositionBox(key, noun) {
    const box = make('div', 'parts');
    const c = sheet.composition;
    const say = (text) => box.append(make('p', '', text));
    if (typeof c !== 'object') {
      say(c === 'failed' ? 'No se ha podido cargar. Comprueba la conexión, oculta este apartado y vuelve a mostrarlo.' : 'Cargando…');
      return box;
    }
    const rows = c[key];
    if (!rows.length) {
      say('El Financial Times no publica este dato para este activo.');
      return box;
    }
    const add = ({ name, weight }, className) => {
      const row = make('div', className);
      row.style.setProperty('--weight', `${Math.min(Math.max(weight, 0), 100)}%`);
      row.append(make('span', '', name), make('b', '', percent.format(weight / 100)));
      box.append(row);
    };
    const sum = (list) => list.reduce((total, r) => total + r.weight, 0);
    if (key === 'holdings') {
      rows.forEach((r) => add(r, ''));
      add({ name: `Suma de los ${rows.length}`, weight: sum(rows) }, 'part-total');
      say('Fuente: Financial Times. Los fondos lo publican con retraso.');
      return box;
    }
    rows.forEach((r) => add(r, key === 'sectors' || r.group ? 'part-main' : 'part-detail'));
    const rest = 100 - sum(key === 'regions' ? rows.filter((r) => r.group) : rows);
    if (rest >= 0.05) add({ name: `Sin ${noun} (bonos, liquidez y otros)`, weight: rest }, 'part-main part-rest');
    say(`${c.date ? `A ${longDate(c.date)}. ` : ''}Fuente: Financial Times.`);
    return box;
  }

  function renderComposition() {
    $('composition').hidden = sheet.asset.kind === 'accion';
    $('composition').replaceChildren(...PARTS.flatMap(([key, label, noun]) => {
      const open = sheet.parts.includes(key);
      const button = make('button', 'wide', `${open ? 'Ocultar' : 'Mostrar'} ${label}`);
      button.type = 'button';
      button.setAttribute('aria-expanded', String(open));
      button.addEventListener('click', () => {
        sheet.parts = open ? sheet.parts.filter((k) => k !== key) : [...sheet.parts, key];
        if (!open && (!sheet.composition || sheet.composition === 'failed')) loadComposition();
        renderComposition();
      });
      return open ? [button, compositionBox(key, noun)] : [button];
    }));
  }

  function openFund(asset) {
    const isNew = !isListed(asset.isin);
    sheet = { asset, isNew, holding: holdingOf(asset.isin), range: 'year', years: false, parts: [], composition: null };
    if (isNew) sheet.holding = current === RESEARCH ? virtual({ type: '', buys: [] }) : { type: '', buys: [] };
    if (sheet.holding.research) sheet.range = '1';
    sheet.initial = sheet.holding;
    $('fund-title').textContent = asset.name;
    $('fund-meta').textContent = metaOf(asset);
    $('fund-bar').textContent = isNew ? 'Nuevo activo' : sheet.holding.research ? 'Investigación' : 'Ficha';
    $('fund-save').textContent = isNew ? 'Añadir' : 'Listo';
    $('fund-cancel').style.visibility = isNew ? '' : 'hidden'; // oculto, pero guarda el hueco del título
    $('fund-remove').hidden = isNew;
    $('fund-note').textContent = noteOf(asset);
    $('fund-note').hidden = !noteOf(asset);
    const problem = problemOf(asset.isin);
    $('fund-warning').hidden = !problem;
    $('fund-warning').textContent = problem;
    $('annual').replaceChildren(...PERIODS.map((years) => {
      const ratio = annualized(asset.isin, years);
      return stat(yearsLabel(years), ratio === null ? '—' : change.format(ratio), tone(ratio));
    }));
    renderFund();
    renderComposition();
    renderYears();
    $('fund-sheet').showModal();
    renderChart();
    $('fund-sheet').querySelector('.sheet-body').scrollTop = 0;
    document.activeElement?.blur();
  }

  // Lo que ya está en la lista se guarda en el momento; lo nuevo, al pulsar «Añadir»
  function saveHolding(holding) {
    if (!sheet.isNew && !commit({ ...data, holdings: { ...data.holdings, [sheet.asset.isin]: holding } })) return false;
    sheet.holding = holding;
    return true;
  }

  function cancelFund() {
    if (sheet.isNew && sheet.holding !== sheet.initial && !confirm('¿Descartar los cambios?')) return;
    $('fund-sheet').close();
  }

  // ---------- Compra ----------

  let buyIndex = null; // compra que se está editando; null = nueva
  let buyInitial = '';

  const readBuy = () => ({
    start: $('start').value,
    units: parseNumber($('units').value) || 0,
    price: parseNumber($('price').value) || null,
  });

  function renderBuy() {
    const b = measureBuy(historyOf(sheet.asset.isin), readBuy());
    const { start } = b.buy;
    $('price').placeholder = b.published ? price.format(b.published[1]) : '—';
    let hint = 'El valor de compra se rellena solo al elegir la fecha.';
    if (start && b.published) {
      hint = b.published[0] === start
        ? 'Déjalo vacío para usar el valor publicado ese día, o escribe el que pagaste.'
        : `Ese día no hay valor publicado: se usa el anterior, del ${longDate(b.published[0])}. También puedes escribir el que pagaste.`;
    } else if (start) hint = 'No hay valores tan antiguos: escribe tú el valor de compra.';
    if (sheet.asset.currency && sheet.asset.currency !== 'EUR') hint += ' Siempre en euros.';
    if (sheet.holding.research) hint = hint.replace(', o escribe el que pagaste', '').replace(' También puedes escribir el que pagaste.', '');
    $('price-hint').textContent = hint;
    const money = (n) => (sheet.holding.research ? `${price.format(n)} €` : euro.format(n));
    $('buy-stats').replaceChildren(
      stat('Compra', b.cost ? money(b.cost) : '—'),
      stat('Valor actual', money(b.value)),
      stat('Rentabilidad', b.ratio === null ? '—' : change.format(b.ratio), tone(b.ratio)),
    );
  }

  function openBuy(index) {
    buyIndex = index;
    const buy = sheet.holding.buys[index] ?? { start: '', units: 0, price: null };
    const research = sheet.holding.research === true;
    $('buy-title').textContent = research ? 'Compra virtual' : index === null ? 'Nueva compra' : 'Compra';
    $('units-field').hidden = research;
    $('units-label').textContent = sheet.asset.kind === 'accion' ? 'Acciones' : 'Participaciones';
    $('buy-remove').hidden = research || index === null;
    $('start').value = buy.start;
    $('start').max = today();
    $('units').value = showNumber(buy.units);
    $('price').value = showNumber(buy.price);
    buyInitial = JSON.stringify(readBuy());
    renderBuy();
    $('buy-sheet').showModal();
    document.activeElement?.blur();
  }

  function saveBuys(buys) {
    if (!saveHolding({ ...sheet.holding, buys: buys.sort(byDate) })) return;
    $('buy-sheet').close();
    renderFund();
    renderChart();
  }

  function cancelBuy() {
    if (JSON.stringify(readBuy()) !== buyInitial && !confirm('¿Descartar los cambios?')) return;
    $('buy-sheet').close();
  }

  $('buy-add').addEventListener('click', () => openBuy(null));
  $('buy-cancel').addEventListener('click', cancelBuy);
  $('buy-sheet').addEventListener('cancel', (e) => {
    e.preventDefault();
    cancelBuy();
  });
  for (const id of ['units', 'price']) {
    $(id).addEventListener('input', renderBuy);
    $(id).addEventListener('keydown', (e) => {
      if (e.key !== 'Enter') return;
      e.preventDefault(); // Intro cierra el teclado, no guarda
      $(id).blur();
    });
  }
  $('start').addEventListener('change', renderBuy);
  $('buy-form').addEventListener('submit', (e) => {
    e.preventDefault();
    for (const [id, label] of [['units', $('units-label').textContent.toLowerCase()], ['price', 'valor de compra']]) {
      const text = $(id).value.trim();
      if (text && Number.isNaN(parseNumber(text))) {
        alert(`Revisa el campo «${label}»: no es un número válido.`);
        return;
      }
    }
    const buy = readBuy();
    if (!buy.start) {
      alert('Indica la fecha de compra.');
      return;
    }
    if (buy.start > today()) {
      alert('La fecha de compra no puede ser futura.');
      return;
    }
    if (!measureBuy(historyOf(sheet.asset.isin), buy).from) {
      alert('No hay valores tan antiguos: escribe el valor de compra.');
      return;
    }
    const buys = [...sheet.holding.buys];
    if (buyIndex === null) buys.push(buy);
    else buys[buyIndex] = buy;
    saveBuys(buys);
  });
  $('buy-remove').addEventListener('click', () => {
    if (!confirm('¿Borrar esta compra?')) return;
    saveBuys(sheet.holding.buys.filter((_, i) => i !== buyIndex));
  });

  $('years-btn').addEventListener('click', () => {
    sheet.years = !sheet.years;
    renderYears();
    if (sheet.years) $('years').scrollIntoView({ behavior: 'smooth', block: 'end' });
  });
  $('fund-cancel').addEventListener('click', cancelFund);
  $('fund-sheet').addEventListener('cancel', (e) => {
    e.preventDefault();
    cancelFund();
  });
  $('fund-form').addEventListener('submit', (e) => {
    e.preventDefault();
    const { asset, holding, isNew } = sheet;
    if (!isNew) {
      $('fund-sheet').close();
      return;
    }
    if (asset.kind !== 'accion' && !asset.type && !holding.type) {
      alert('Elige el tipo: renta variable, mixto, renta fija o monetario.');
      return;
    }
    if (!commit({
      ...data,
      holdings: { ...data.holdings, [asset.isin]: holding },
      assets: withAsset(asset),
      aside: data.aside.filter((i) => i !== asset.isin),
    })) return;
    saveCache();
    current = holding.research ? RESEARCH : '';
    $('add-sheet').close();
    $('fund-sheet').close();
  });
  const groupsWithout = (isin) => data.groups.map((g) => ({ ...g, isins: g.isins.filter((i) => i !== isin) })).filter((g) => g.isins.length);

  $('fund-move').addEventListener('click', () => {
    const { asset, holding } = sheet;
    const leaving = holding.research === true;
    if (!confirm(leaving
      ? `¿Pasar ${asset.name} a tus carteras? La compra virtual se borra: añade después tu compra real.`
      : `¿Pasar ${asset.name} a Investigación? Dejará de aparecer en tus carteras.`)) return;
    const next = leaving ? { type: holding.type, buys: [] } : virtual(holding);
    const groups = leaving ? data.groups : groupsWithout(asset.isin);
    if (!commit({ ...data, groups, holdings: { ...data.holdings, [asset.isin]: next } })) return;
    current = leaving ? '' : RESEARCH;
    sheet.holding = next;
    sheet.range = leaving ? 'year' : '1';
    $('fund-bar').textContent = leaving ? 'Ficha' : 'Investigación';
    renderFund();
    renderChart();
  });
  $('fund-remove').addEventListener('click', () => {
    const { isin, name } = sheet.asset;
    if (!confirm(sheet.holding.research
      ? `¿Quitar ${name} de Investigación?`
      : `¿Quitar ${name} de tu lista? Se borran sus compras, y sale de tus carteras.`)) return;
    const { [isin]: gone, ...holdings } = data.holdings;
    if (!commit(prune({ ...data, holdings, groups: groupsWithout(isin), aside: [...data.aside, isin] }))) return;
    saveCache();
    $('fund-sheet').close();
  });
  $('fund-sheet').addEventListener('close', () => {
    draft = null;
    rebuild();
    if ($('compare-sheet').open) renderCompare();
    showNews();
  });
  // ---------- Buscar y añadir ----------

  const withAsset = (asset) => (catalog.some((a) => a.isin === asset.isin) ? data.assets : { ...data.assets, [asset.isin]: asset });

  // Olvida los activos en estudio más antiguos que ya no se usan
  function prune(next) {
    const idle = Object.keys(next.assets).filter((i) => next.aside.includes(i) && !next.compare.includes(i));
    const old = new Set(idle.slice(0, Math.max(0, idle.length - MAX_RESEARCH)));
    return {
      ...next,
      assets: Object.fromEntries(Object.entries(next.assets).filter(([i]) => !old.has(i))),
      aside: next.aside.filter((i) => !old.has(i)),
    };
  }

  // Datos y valores de un resultado de la búsqueda, listos para usarse
  async function prepare(found) {
    const asset = known().find((a) => a.isin === found.isin) ?? await window.Market.describe(found);
    if (historyOf(asset.isin).length < 2) {
      const before = draft;
      draft = asset;
      try {
        await updateAsset(asset);
      } finally {
        draft = before;
      }
    }
    return asset;
  }

  function explain(error) {
    if (error.currency) return `Cotiza en ${error.currency} y no hay cambio oficial a euros: no se puede añadir.`;
    if (error.message === 'ISIN distinto') return 'La ficha encontrada no corresponde a ese ISIN, así que no se añade.';
    if (error.message === 'sin valores') return 'Ese activo no tiene valores publicados.';
    return 'No se ha podido consultar. Comprueba la conexión y vuelve a intentarlo.';
  }

  // Busca fuera de la app y muestra los resultados; choose(activo) al elegir uno
  function lookup(text, box, hint, choose) {
    const token = {};
    box.token = token; // si se busca otra cosa antes de terminar, este resultado se ignora
    const say = (message) => {
      hint.textContent = message;
      hint.hidden = !message;
    };
    box.replaceChildren();
    const code = text.toUpperCase().replace(/\s/g, '');
    if (/^[A-Z]{2}[A-Z0-9]{9}\d$/.test(code) && !isIsin(code)) {
      say('Ese ISIN no es correcto: revisa los caracteres.');
      return;
    }
    if (text.length < 2) {
      say('Escribe el ISIN o al menos dos letras del nombre.');
      return;
    }
    say('Buscando…');
    window.Market.search(text).then((found) => {
      if (box.token !== token) return;
      say(found.length ? 'Comprueba el nombre y la clase antes de elegir.' : isIsin(code)
        ? 'No se ha encontrado ese ISIN.'
        : 'No se ha encontrado nada con ese nombre. Prueba con el ISIN o con el nombre completo de la empresa.');
      box.replaceChildren(...found.map((asset) => {
        const button = make('button', 'option found');
        button.type = 'button';
        const label = make('span');
        const detail = asset.kind === 'fondo' ? [asset.code, asset.currency] : [KINDS[asset.kind], asset.symbol.split(':')[0], asset.market];
        label.append(make('span', 'pick-name', asset.name), make('small', '', detail.join(' · ')));
        button.append(label);
        button.addEventListener('click', async () => {
          for (const other of box.children) other.disabled = true;
          button.classList.add('busy');
          say('Descargando sus valores…');
          try {
            const ready = await prepare(asset);
            if (box.token === token) choose(ready);
          } catch (error) {
            if (box.token === token) say(explain(error));
          }
          for (const other of box.children) other.disabled = false;
          button.classList.remove('busy');
        });
        return button;
      }));
    }).catch((error) => {
      if (box.token === token) say(explain(error));
    });
  }

  $('add-btn').addEventListener('click', () => {
    $('add-text').value = '';
    $('add-options').token = null;
    $('add-options').replaceChildren();
    $('add-hint').hidden = false;
    $('add-hint').textContent = 'Los fondos, mejor por su ISIN: así aciertas con la clase exacta. Las acciones, por su nombre.';
    $('add-sheet').showModal();
    $('add-text').focus();
  });
  $('add-cancel').addEventListener('click', () => $('add-sheet').close());
  $('add-sheet').addEventListener('close', () => {
    $('add-options').token = null;
    showNews();
  });
  $('add-form').addEventListener('submit', (e) => {
    e.preventDefault();
    $('add-text').blur();
    lookup($('add-text').value.trim(), $('add-options'), $('add-hint'), (asset) => {
      if (known().some((a) => a.isin === asset.isin) && isListed(asset.isin)) {
        $('add-hint').textContent = `${asset.name} ya está en ${inResearch(asset.isin) ? 'Investigación' : 'tu lista'}.`;
        return;
      }
      $('add-hint').textContent = 'Comprueba el nombre y la clase antes de elegir.';
      if (!known().some((a) => a.isin === asset.isin)) draft = asset;
      rebuild();
      openFund(asset);
    });
  });

  // ---------- Carteras ----------

  const pickedIsins = () => [...$('group-funds').querySelectorAll('input:checked')].map((i) => i.value);

  function updateGroupSave() {
    $('group-save').disabled = !$('group-name').value.trim() || !pickedIsins().length;
  }

  function openGroup(group) {
    groupId = group?.id ?? null;
    $('group-title').textContent = group ? 'Editar cartera' : 'Nueva cartera';
    $('group-name').value = group?.name ?? '';
    $('group-name').placeholder = `Cartera ${data.groups.length + 1}`;
    $('group-delete').hidden = !group;
    const sorted = owned().sort((a, b) => COLLATOR.compare(a.name, b.name));
    $('group-funds').replaceChildren(...sorted.map((asset) => {
      const label = make('label', 'field pick');
      const text = make('span', '', asset.name);
      text.append(make('small', '', TYPE_LABEL[measure(asset, holdingOf(asset.isin)).type]));
      const input = make('input');
      input.type = 'checkbox';
      input.value = asset.isin;
      input.checked = Boolean(group?.isins.includes(asset.isin));
      label.append(text, input);
      return label;
    }));
    updateGroupSave();
    $('group-sheet').showModal();
    $('group-sheet').querySelector('.sheet-body').scrollTop = 0;
    document.activeElement?.blur();
  }

  $('group-form').addEventListener('input', updateGroupSave);
  $('group-cancel').addEventListener('click', () => $('group-sheet').close());
  $('group-form').addEventListener('submit', (e) => {
    e.preventDefault();
    const name = $('group-name').value.trim();
    const isins = pickedIsins();
    if (!name || !isins.length) return;
    const id = groupId ?? newId();
    const groups = groupId
      ? data.groups.map((g) => (g.id === id ? { id, name, isins } : g))
      : [...data.groups, { id, name, isins }];
    if (!commit({ ...data, groups })) return;
    current = id;
    $('group-sheet').close();
    render();
  });
  $('group-delete').addEventListener('click', () => {
    if (!confirm('¿Eliminar esta cartera? Los activos y sus datos se conservan.')) return;
    if (!commit({ ...data, groups: data.groups.filter((g) => g.id !== groupId) })) return;
    $('group-sheet').close();
    render();
  });

  // ---------- Comparador ----------

  const COMPARE_RANGES = [['year', 'Este año'], ['months', '3 m'], ['1', '1 a'], ['3', '3 a'], ['5', '5 a'], ['10', '10 a']];
  let compareRange = '5';
  let choosing = false; // lista de sugerencias a la vista

  const compared = () => data.compare.map((isin) => known().find((a) => a.isin === isin)).filter(Boolean);

  function key(i) {
    const node = make('span', 'key', String(i + 1));
    node.style.setProperty('--serie', `var(--serie-${i})`);
    return node;
  }

  function setCompared(isins, extra = {}) {
    if (!commit(prune({ ...data, ...extra, compare: isins }))) return;
    saveCache();
    $('compare-options').token = null;
    choosing = false;
    $('compare-search').value = '';
    $('compare-search').blur();
    renderCompare();
  }

  function renderOptions() {
    const text = $('compare-search').value.trim();
    const words = fold(text).split(/\s+/);
    const free = known().filter((a) => !data.compare.includes(a.isin));
    const found = free.filter((a) => words.every((w) => fold(`${a.name} ${a.isin} ${a.code ?? ''} ${a.manager ?? ''}`).includes(w)))
      .sort((a, b) => COLLATOR.compare(a.name, b.name));
    $('compare-options').replaceChildren(...(choosing || text || !compared().length ? found : []).map((asset) => {
      const button = make('button', 'option');
      button.type = 'button';
      button.append(make('span', 'pick-name', asset.name), make('small', '', asset.code || asset.isin));
      button.addEventListener('click', () => setCompared([...compared().map((a) => a.isin), asset.isin]));
      return button;
    }));
    $('compare-options').token = null;
    $('compare-more').hidden = text.length < 2;
    $('compare-more').textContent = `Buscar «${text}» fuera de mi lista`;
    const code = text.toUpperCase().replace(/\s/g, '');
    let hint = compared().length < 2 ? `Elige entre 2 y ${MAX_COMPARED} activos. Puedes buscar cualquiera, aunque no esté en tu lista.` : '';
    if (data.compare.includes(code)) hint = 'Ese activo ya está en la comparación.';
    $('compare-hint').textContent = hint;
    $('compare-hint').hidden = !hint;
  }

  function renderCompare() {
    const assets = compared();
    $('compare-picks').replaceChildren(...assets.map((asset, i) => {
      const row = make('div', 'pick-row');
      const remove = make('button', 'remove', '×');
      remove.type = 'button';
      remove.setAttribute('aria-label', `Quitar ${asset.name}`);
      remove.addEventListener('click', () => setCompared(assets.filter((a) => a !== asset).map((a) => a.isin)));
      const open = make('button', 'pick-open');
      open.type = 'button';
      open.append(make('span', 'pick-name', asset.name));
      if (!isListed(asset.isin)) open.append(make('small', '', 'Tocar para añadir a mis listas'));
      open.addEventListener('click', () => openFund(asset));
      row.append(key(i), open, remove);
      return row;
    }));
    $('compare-picks').hidden = !assets.length;
    $('compare-add').hidden = assets.length >= MAX_COMPARED;
    renderOptions();
    const ready = assets.filter((a) => historyOf(a.isin).length > 1);
    $('compare-result').hidden = ready.length < 2 || ready.length < assets.length;
    if ($('compare-result').hidden) return;
    renderCompareChart(assets);
    renderCompareTable(assets);
  }

  function renderCompareChart(assets) {
    const histories = assets.map((a) => historyOf(a.isin));
    // Mismo periodo para todos: hasta el último día común y desde que existe el más joven
    const end = histories.map((h) => h.at(-1)[0]).sort()[0];
    segmented($('compare-ranges'), COMPARE_RANGES.map(([id, label]) => [id, id === 'year' ? end.slice(0, 4) : label]), compareRange, (range) => {
      compareRange = range;
      renderCompareChart(assets);
    });
    const wanted = compareRange === 'year' ? yearStart(end) : compareRange === 'months' ? monthsBefore(end, 3) : yearsBefore(end, Number(compareRange));
    const youngest = histories.map((h) => h[0][0]).sort().at(-1);
    const start = youngest > wanted ? youngest : wanted;
    const limiting = assets.filter((a, i) => histories[i][0][0] === youngest).map((a) => a.name).join(' y ');
    $('compare-note').textContent = `Variación desde el ${longDate(start)}`
      + (start === wanted ? ', igual para todos.' : `, cuando empieza ${limiting}: no hay datos anteriores.`);
    const series = histories.map((h) => {
      const base = valueAt(h, start)[1];
      return [[start, 0], ...h.filter(([date]) => date > start && date <= end).map(([date, value]) => [date, value / base - 1])];
    });
    const axis = new Intl.NumberFormat('es-ES', { style: 'percent', maximumFractionDigits: 0, signDisplay: 'exceptZero' });
    drawChart($('compare-chart'), series, (n) => axis.format(n), (date) => {
      $('compare-readout').replaceChildren(make('span', 'date', longDate(date)), ...series.map((points, i) => {
        const ratio = valueAt(points, date)[1];
        const item = make('span');
        item.append(key(i), make('b', '', percentShort.format(ratio)));
        return item;
      }));
    });
  }

  const percentShort = new Intl.NumberFormat('es-ES', { style: 'percent', minimumFractionDigits: 1, maximumFractionDigits: 1, signDisplay: 'exceptZero' });

  function renderCompareTable(assets) {
    const table = (title, rows) => {
      const node = make('table', 'years compare');
      const head = make('tr');
      head.append(make('th', '', ''), ...assets.map((asset, i) => {
        const th = make('th');
        th.setAttribute('aria-label', asset.name);
        th.append(key(i));
        return th;
      }));
      const thead = make('thead');
      thead.append(head);
      const body = make('tbody');
      for (const [label, ratios] of rows) {
        const row = make('tr');
        row.append(make('th', '', label), ...ratios.map((n) => make('td', n < 0 ? 'down' : '', n === null ? '—' : percentShort.format(n))));
        body.append(row);
      }
      node.append(thead, body);
      return [make('h3', '', title), node];
    };
    const byYear = assets.map((a) => yearly(a.isin));
    const years = [...new Set(byYear.flat().map((y) => y.year))].sort((a, b) => b - a);
    $('compare-table').replaceChildren(
      ...table('Rentabilidad anualizada', PERIODS.map((n) => [yearsLabel(n), assets.map((a) => annualized(a.isin, n))])),
      ...table('Rentabilidad por años', years.map((year) =>
        [byYear.flat().some((y) => y.year === year && y.running) ? `${year}*` : String(year), byYear.map((rows) => rows.find((y) => y.year === year)?.ratio ?? null)])),
      make('p', 'hint', '* Hasta el último valor publicado. El guion indica que el activo no tiene datos de todo ese periodo.'),
    );
  }

  $('compare-btn').addEventListener('click', () => {
    choosing = false;
    $('compare-search').value = '';
    $('compare-sheet').showModal();
    renderCompare();
    $('compare-sheet').querySelector('.sheet-body').scrollTop = 0;
    document.activeElement?.blur();
  });
  $('compare-search').addEventListener('focus', () => {
    choosing = true;
    renderOptions();
  });
  $('compare-search').addEventListener('input', renderOptions);
  $('compare-search').addEventListener('keydown', (e) => {
    if (e.key !== 'Enter') return;
    e.preventDefault();
    const options = $('compare-options').querySelectorAll('.option');
    if ($('compare-search').value.trim() && options.length === 1) options[0].click();
    else if ($('compare-search').value.trim() && !options.length) searchOutside();
    else $('compare-search').blur();
  });
  function searchOutside() {
    $('compare-search').blur();
    $('compare-more').hidden = true;
    lookup($('compare-search').value.trim(), $('compare-options'), $('compare-hint'), (asset) => {
      if (data.compare.includes(asset.isin)) {
        $('compare-hint').textContent = 'Ese activo ya está en la comparación.';
        return;
      }
      const isins = [...compared().map((a) => a.isin), asset.isin];
      // Si no se conocía, queda en estudio: no cuenta en el total ni en las carteras
      if (known().some((a) => a.isin === asset.isin)) setCompared(isins);
      else setCompared(isins, { assets: withAsset(asset), aside: [...data.aside, asset.isin] });
      rebuild();
      renderCompare();
    });
  }
  $('compare-more').addEventListener('click', searchOutside);
  $('compare-sheet').addEventListener('close', showNews);
  $('compare-form').addEventListener('submit', (e) => {
    e.preventDefault();
    $('compare-sheet').close();
  });

  // ---------- Excel y copia de seguridad ----------

  function toggleMenu(open) {
    $('menu').hidden = !open;
    $('backdrop').hidden = !open;
    $('menu-btn').setAttribute('aria-expanded', String(open));
  }
  $('menu-btn').addEventListener('click', () => toggleMenu($('menu').hidden));
  $('backdrop').addEventListener('click', () => toggleMenu(false));

  async function shareFile(content, name, type) {
    const file = new File([content], name, { type });
    if (navigator.canShare?.({ files: [file] })) {
      try {
        await navigator.share({ files: [file] });
        return;
      } catch (error) {
        if (error.name === 'AbortError') return;
      }
    }
    const link = make('a');
    link.href = URL.createObjectURL(file);
    link.download = name;
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 60000);
  }

  function excelSheets() {
    const head = (labels) => labels.map((v) => ({ v, s: 'head' }));
    const cell = (v, s) => ({ v, s });
    const all = [{ name: 'Total', p: portfolio() }, ...data.groups.map((g) => ({ name: g.name, p: portfolio(g.isins) }))];

    const holdings = [head(['Cartera', 'Activo', 'ISIN o símbolo', 'Clase o mercado', 'Tipo', 'Participaciones', 'Primera compra', 'Valor medio de compra', 'Fecha del valor actual', 'Valor actual', 'Compra total', 'Importe actual', 'Ganancia', 'Rentabilidad', 'Peso'])];
    const split = [head(['Cartera', 'Tipo', 'Importe actual', 'Peso'])];
    for (const { name, p } of all) {
      for (const i of p.items) {
        holdings.push([
          name, i.asset.name, i.asset.code || i.asset.isin, i.asset.class || i.asset.market || '', TYPE_LABEL[i.type], cell(i.units, 'num'),
          cell(i.start || null, 'date'), cell(i.average, 'num'), cell(i.last?.[0], 'date'), cell(i.last?.[1], 'num'),
          cell(i.cost, 'euro'), cell(i.value, 'euro'), cell(i.gain, 'euro'), cell(i.ratio, 'pct'), cell(i.weight, 'pct'),
        ]);
      }
      holdings.push([
        cell(name, 'bold'), cell('TOTAL', 'bold'), null, null, null, null, null, null, null, null,
        cell(p.cost, 'boldEuro'), cell(p.total, 'boldEuro'), cell(p.gain, 'boldEuro'), cell(p.ratio, 'boldPct'), cell(p.total ? 1 : 0, 'boldPct'),
      ], []);
      for (const s of p.split) split.push([name, s.label, cell(s.value, 'euro'), cell(s.weight, 'pct')]);
      split.push([]);
    }

    const buys = [head(['Activo', 'ISIN o símbolo', 'Fecha de compra', 'Participaciones', 'Valor de compra', 'Compra', 'Valor actual', 'Importe actual', 'Ganancia', 'Rentabilidad'])];
    for (const i of all[0].p.items) {
      for (const b of newestFirst(i.buys)) {
        buys.push([
          i.asset.name, i.asset.code || i.asset.isin, cell(b.buy.start || null, 'date'), cell(b.buy.units, 'num'), cell(b.from?.[1], 'num'),
          cell(b.cost, 'euro'), cell(i.last?.[1], 'num'), cell(b.value, 'euro'), cell(b.gain, 'euro'), cell(b.ratio, 'pct'),
        ]);
      }
    }

    const research = [head(['Activo', 'ISIN o símbolo', 'Desde', 'Valor inicial', 'Fecha del valor actual', 'Valor actual', 'Variación', 'Rentabilidad'])];
    for (const i of portfolio(null, researched()).items) {
      research.push([
        i.asset.name, i.asset.code || i.asset.isin, cell(i.start || null, 'date'), cell(i.average, 'num'),
        cell(i.last?.[0], 'date'), cell(i.last?.[1], 'num'), cell(i.gain, 'euro'), cell(i.ratio, 'pct'),
      ]);
    }

    const years = [head(['Activo', 'ISIN', 'Año', 'Valor al cierre', 'Rentabilidad'])];
    for (const asset of listed()) {
      for (const y of yearly(asset.isin)) {
        years.push([asset.name, asset.code || asset.isin, y.running ? `${y.year} (hasta la fecha)` : y.year, cell(y.end, 'num'), cell(y.ratio, 'pct')]);
      }
      years.push([]);
    }
    const annual = [head(['Activo', 'ISIN', 'Hasta', ...PERIODS.map(yearsLabel)])];
    for (const asset of listed()) {
      annual.push([asset.name, asset.code || asset.isin, cell(historyOf(asset.isin).at(-1)?.[0], 'date'), ...PERIODS.map((n) => {
        const ratio = annualized(asset.isin, n);
        return ratio === null ? '—' : cell(ratio, 'pct');
      })]);
    }
    return [
      { name: 'Carteras', rows: holdings, widths: [16, 30, 16, 20, 16, 15, 15, 21, 21, 13, 16, 16, 16, 13, 10] },
      { name: 'Compras', rows: buys, widths: [30, 16, 16, 15, 16, 16, 13, 16, 16, 13] },
      { name: 'Investigación', rows: research, widths: [30, 16, 13, 14, 21, 13, 13, 13] },
      { name: 'Reparto por tipo', rows: split, widths: [16, 18, 16, 10] },
      { name: 'Rentabilidad anualizada', rows: annual, widths: [30, 16, 13, ...PERIODS.map(() => 12)] },
      { name: 'Histórico por años', rows: years, widths: [30, 16, 22, 16, 14] },
    ];
  }

  $('excel').addEventListener('click', () => {
    toggleMenu(false);
    if (!values) {
      alert('Todavía no se han cargado los valores.');
      return;
    }
    shareFile(window.makeXlsx(excelSheets()), `cosecha-${today()}.xlsx`, 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
  });

  $('export').addEventListener('click', () => {
    toggleMenu(false);
    shareFile(JSON.stringify({ app: 'inversiones', version: 2, ...data }), `cosecha-copia-${today()}.json`, 'application/json');
  });

  $('import').addEventListener('click', () => {
    toggleMenu(false);
    $('import-file').click();
  });

  $('import-file').addEventListener('change', async () => {
    const file = $('import-file').files[0];
    $('import-file').value = '';
    if (!file) return;
    let raw;
    try {
      raw = JSON.parse(await file.text());
    } catch { /* se avisa abajo */ }
    if (raw?.app !== 'inversiones') {
      alert('Ese archivo no es una copia de Cosecha.');
      return;
    }
    if (!confirm('La copia sustituirá las compras y carteras actuales. ¿Continuar?')) return;
    if (!commit(clean(raw))) return;
    rebuild();
    render();
    refresh();
  });

  // ---------- Valores y versión nueva ----------

  let loading = false;

  async function loadValues() {
    if (loading) return;
    loading = true;
    try {
      const [assets, fresh] = await Promise.all(['data/catalog.json', 'data/values.json'].map((f) =>
        fetch(f, { cache: 'no-cache' }).then((r) => (r.ok ? r.json() : Promise.reject(new Error(f))))));
      catalog = assets;
      published = fresh;
      loadError = false;
    } catch {
      loadError = true; // si ya había valores, siguen a la vista con su fecha
    }
    loading = false;
    rebuild();
    showNews();
    refresh();
  }

  // Si hay una versión publicada distinta de la cargada, se recarga sola al volver a la app
  const APP_FILES = ['./', 'app.js', 'market.js', 'xlsx.js', 'styles.css'];
  let loadedVersion = null;

  async function checkForUpdate() {
    try {
      const texts = await Promise.all(APP_FILES.map((f) =>
        fetch(f, { cache: 'no-store' }).then((r) => (r.ok ? r.text() : Promise.reject()))));
      const version = texts.join('\n');
      if (loadedVersion === null) loadedVersion = version;
      else if (version !== loadedVersion && !document.querySelector('dialog[open]')) location.reload();
    } catch {
      // sin conexión: seguimos con la versión cargada
    }
  }

  // ---------- Arranque ----------

  if ('serviceWorker' in navigator && location.protocol === 'https:') {
    navigator.serviceWorker.register('sw.js');
    checkForUpdate();
  }
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState !== 'visible') return;
    loadValues();
    if (location.protocol === 'https:') checkForUpdate();
  });
  navigator.storage?.persist?.().catch(() => {});

  render();
  loadValues();
})();
