(() => {
  'use strict';

  const STORAGE_KEY = 'inversiones-v1';
  const TYPES = [['variable', 'Renta variable'], ['mixto', 'Mixto'], ['fija', 'Renta fija'], ['monetario', 'Monetario']];
  const TYPE_LABEL = Object.fromEntries(TYPES);
  // Datos del ejemplo inicial; se cambian en la ficha de cada activo
  const EXAMPLE = { units: 100, start: '2024-05-20', isins: ['LU0996182563', 'LU1966822956', 'ES0182769002', 'ES0173311103', 'ES0110407097', 'LU1213836080'] };
  const STALE_DAYS = 8;
  const PERIODS = [3, 5, 10]; // años de las rentabilidades anualizadas
  const MAX_COMPARED = 4;
  const MAX_RESEARCH = 10;       // activos en estudio que se recuerdan sin estar en la lista ni comparándose
  const REFRESH_MINUTES = 15;
  const CACHE_KEY = 'inversiones-valores-v1'; // valores descargados; se pueden volver a bajar
  const KINDS = { fondo: 'Fondo', accion: 'Acción', etf: 'ETF' };
  const { isIsin, fold } = window.Market;

  const $ = (id) => document.getElementById(id);
  // En pantalla los importes van sin decimales; los cálculos y el Excel usan la cifra exacta
  const euro = new Intl.NumberFormat('es-ES', { style: 'currency', currency: 'EUR', maximumFractionDigits: 0, useGrouping: 'always' });
  const price = new Intl.NumberFormat('es-ES', { maximumFractionDigits: 0, useGrouping: 'always' });
  const amount = new Intl.NumberFormat('es-ES', { maximumFractionDigits: 6, useGrouping: 'always' });
  const percent = new Intl.NumberFormat('es-ES', { style: 'percent', minimumFractionDigits: 1, maximumFractionDigits: 1 });
  const change = new Intl.NumberFormat('es-ES', { style: 'percent', minimumFractionDigits: 2, maximumFractionDigits: 2, signDisplay: 'exceptZero' });
  const euroChange = new Intl.NumberFormat('es-ES', { style: 'currency', currency: 'EUR', maximumFractionDigits: 0, signDisplay: 'exceptZero', useGrouping: 'always' });
  const COLLATOR = new Intl.Collator('es', { sensitivity: 'base', numeric: true });
  const longDate = (iso) => new Date(`${iso}T12:00:00`).toLocaleDateString('es-ES', { day: 'numeric', month: 'short', year: 'numeric' });
  const monthYear = (iso) => new Date(`${iso}T12:00:00`).toLocaleDateString('es-ES', { month: 'short', year: 'numeric' });
  const shortDate = (iso) => new Date(`${iso}T12:00:00`).toLocaleDateString('es-ES', { day: 'numeric', month: 'short' });
  const today = () => new Date().toLocaleDateString('sv');
  const isDate = (text) => /^\d{4}-\d\d-\d\d$/.test(text) && !Number.isNaN(Date.parse(text));
  const byDate = (a, b) => ((a.start || '9') < (b.start || '9') ? -1 : a.start === b.start ? 0 : 1);
  const newId = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 8);

  let catalog = [];    // activos publicados con la app
  let published = null; // sus valores publicados: { checked, funds }
  let values = null;   // valores a la vista: publicados y descargados, { funds }
  let cache = loadCache(); // descargado en el móvil: { ISIN: { history, native, warnings, checked } }
  let draft = null;    // activo encontrado que aún no se ha guardado
  let loadError = false;
  let current = '';    // cartera a la vista; '' = Total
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
    return { holdings, groups, compare, assets, aside };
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

  function portfolio(isins) {
    const items = listed().filter((a) => !isins || isins.includes(a.isin)).map((a) => measure(a, holdingOf(a.isin)));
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

  // Rentabilidad de los 5 años completos anteriores y de lo que va de año
  function yearly(isin) {
    const closes = values?.funds?.[isin]?.closes ?? {};
    const last = historyOf(isin).at(-1);
    if (!last) return [];
    const year = Number(last[0].slice(0, 4));
    const rows = [];
    for (let y = year; y >= year - 5; y--) {
      const end = y === year ? last[1] : closes[y];
      const begin = closes[y - 1];
      rows.push({ year: y, running: y === year, end: end ?? null, ratio: end && begin ? end / begin - 1 : null });
    }
    return rows;
  }

  function monthBefore(iso) {
    const [year, month, day] = iso.split('-');
    return month === '01' ? `${year - 1}-12-${day}` : `${year}-${String(month - 1).padStart(2, '0')}-${day}`;
  }
  const yearsBefore = (iso, n) => `${Number(iso.slice(0, 4)) - n}${iso.slice(4)}`;

  // Rentabilidad media por año hasta el último valor; null si el activo es más joven
  function annualized(isin, years) {
    const history = historyOf(isin);
    const last = history.at(-1);
    const from = last && valueAt(history, yearsBefore(last[0], years));
    return from ? (last[1] / from[1]) ** (1 / years) - 1 : null;
  }

  // ---------- Pantalla principal ----------

  function make(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
  }

  const tone = (n) => (n > 0 ? 'up' : n < 0 ? 'down' : '');

  function renderTabs() {
    const tab = (id, name) => {
      const button = make('button', id === current ? 'tab selected' : 'tab', name);
      button.type = 'button';
      button.setAttribute('aria-pressed', String(id === current));
      button.addEventListener('click', () => {
        current = id;
        render();
        document.querySelector('.main').scrollTop = 0;
      });
      return button;
    };
    const add = make('button', 'tab new', '+ Cartera');
    add.type = 'button';
    add.addEventListener('click', () => openGroup(null));
    $('tabs').replaceChildren(tab('', 'Total'), ...data.groups.map((g) => tab(g.id, g.name)), add);
    $('tabs').querySelector('.selected').scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }

  function renderSummary(p, group) {
    const top = make('div', 'summary-top');
    top.append(make('span', '', group ? 'Valor de la cartera' : 'Valor total'));
    if (group) {
      const edit = make('button', 'link', 'Editar');
      edit.type = 'button';
      edit.addEventListener('click', () => openGroup(group));
      top.append(edit);
    }
    const line = make('p', 'change');
    if (p.ratio === null) line.append(make('span', '', 'Añade tus compras en la ficha de cada activo'));
    else {
      line.append(
        make('b', tone(p.gain), `${change.format(p.ratio)}  ${euroChange.format(p.gain)}`),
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

  // Fila con el nombre y detalles a la izquierda, y el valor con su ganancia a la derecha
  function makeRow(name, details, value, gain, ratio, open) {
    const row = make('button', 'row');
    row.type = 'button';
    const text = make('span', 'row-text');
    text.append(make('span', 'row-name', name), ...details.map((d) => make('span', 'row-sub', d)));
    const side = make('span', 'row-side');
    side.append(make('span', 'row-value', value));
    if (gain !== null) side.append(make('span', `row-change ${tone(gain)}`, euroChange.format(gain)));
    if (ratio !== null) side.append(make('span', `row-change ${tone(ratio)}`, change.format(ratio)));
    row.append(text, side);
    row.addEventListener('click', open);
    const li = make('li');
    li.append(row);
    return li;
  }

  function buildRow(item) {
    const details = [item.cost !== null ? `Compra ${euro.format(item.cost)}` : item.units ? 'Falta el valor de compra' : item.start ? 'Sin participaciones' : 'Sin compras'];
    if (item.start) details.push(`Desde ${monthYear(item.start)}`);
    return makeRow(item.asset.name, details, item.last ? euro.format(item.value) : 'Sin datos', item.gain, item.ratio, () => openFund(item.asset));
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
    if (refreshing) parts.push('Actualizando…');
    else if (refreshFailed) parts.push('No se han podido actualizar todos: se muestra el último valor conocido.');
    const bad = p.items.filter((i) => problemOf(i.asset.isin)).map((i) => i.asset.name);
    if (bad.length) parts.push(`Revisa: ${bad.join(', ')}.`);
    if (p.partial) parts.push('La rentabilidad no incluye las compras a las que les falta el valor de compra.');
    $('note').textContent = parts.join(' ');
  }

  function render() {
    const group = data.groups.find((g) => g.id === current);
    if (!group) current = '';
    const p = portfolio(group?.isins);
    renderTabs();
    renderSummary(p, group);
    $('list').replaceChildren(...p.items.map(buildRow));
    renderNote(p);
  }

  // ---------- Gráfico ----------

  const RANGES = [['start', 'Inicio'], ['month', '1 mes'], ['1', '1 año'], ['5', '5 años'], ['10', '10 años']];

  function seriesFor(range, start) {
    const history = historyOf(sheet.asset.isin);
    const last = history.at(-1);
    if (!last) return [];
    let from = start;
    if (range === 'month') from = monthBefore(last[0]);
    else if (range !== 'start') from = yearsBefore(last[0], Number(range));
    const first = from && valueAt(history, from);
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
    const label = span < 70 * 86400000 ? shortDate : monthYear;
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
    const points = seriesFor(sheet.range, measure(sheet.asset, sheet.holding).start);
    segmented($('ranges'), RANGES, sheet.range, (range) => {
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
    $('fund-stats').replaceChildren(
      watched ? stat(longDate(watched[0]), `${price.format(watched[1])} €`) : stat('Compra media', m.average === null ? '—' : `${price.format(m.average)} €`),
      stat(m.last ? `Valor ${shortDate(m.last[0])}` : 'Valor', m.last ? `${price.format(m.last[1])} €` : '—'),
      stat('Rentabilidad', m.ratio === null ? '—' : change.format(m.ratio), tone(m.ratio)),
      stat('Compra total', m.cost === null ? '—' : euro.format(m.cost)),
      stat('Valor actual', euro.format(m.value)),
      stat('Ganancia', m.gain === null ? '—' : euroChange.format(m.gain), tone(m.gain)),
    );
    $('buys-title').textContent = m.units ? `Compras · ${amount.format(m.units)} ${unitsName(m.units)}` : 'Compras';
    $('buys').hidden = !m.buys.length;
    $('buys').replaceChildren(...m.buys.map((b, index) => {
      const { units, start } = b.buy;
      const details = units
        ? [`${amount.format(units)} ${asset.kind === 'accion' ? 'acc.' : 'part.'}${b.from ? ` a ${price.format(b.from[1])} €` : ''}`, b.cost === null ? 'Falta el valor de compra' : `Compra ${euro.format(b.cost)}`]
        : ['Sin participaciones'];
      return makeRow(start ? longDate(start) : 'Sin fecha', details, euro.format(b.value), units ? b.gain : null, b.ratio, () => openBuy(index));
    }));
    $('buys-hint').textContent = m.buys.length ? 'Toca una compra para cambiarla o borrarla.' : 'Añade cada compra con su fecha y sus participaciones.';
    const unknown = asset.kind !== 'accion' && !asset.type && !sheet.holding.type;
    $('type-hint').hidden = !unknown;
    $('type-hint').textContent = `Elige el tipo.${asset.category ? ` Categoría del fondo: ${asset.category}.` : ''}`;
    segmented($('types'), TYPES, unknown ? '' : m.type, (type) => {
      if (saveHolding({ ...sheet.holding, type })) renderFund();
    }, asset.kind === 'accion');
  }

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

  function openFund(asset) {
    const isNew = !isListed(asset.isin);
    sheet = { asset, isNew, holding: holdingOf(asset.isin), range: 'start', years: false };
    sheet.initial = sheet.holding;
    $('fund-title').textContent = asset.name;
    $('fund-meta').textContent = metaOf(asset);
    $('fund-bar').textContent = isNew ? 'Añadir a mi lista' : 'Ficha';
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
      return stat(`${years} años`, ratio === null ? '—' : change.format(ratio), tone(ratio));
    }));
    renderFund();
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
    $('price-hint').textContent = hint;
    $('buy-stats').replaceChildren(
      stat('Compra', b.cost ? euro.format(b.cost) : '—'),
      stat('Valor actual', euro.format(b.value)),
      stat('Rentabilidad', b.ratio === null ? '—' : change.format(b.ratio), tone(b.ratio)),
    );
  }

  function openBuy(index) {
    buyIndex = index;
    const buy = sheet.holding.buys[index] ?? { start: '', units: 0, price: null };
    $('buy-title').textContent = index === null ? 'Nueva compra' : 'Compra';
    $('units-label').textContent = sheet.asset.kind === 'accion' ? 'Acciones' : 'Participaciones';
    $('buy-remove').hidden = index === null;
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
    current = '';
    $('add-sheet').close();
    $('fund-sheet').close();
  });
  $('fund-remove').addEventListener('click', () => {
    const { isin, name } = sheet.asset;
    if (!confirm(`¿Quitar ${name} de tu lista? Se borran sus compras, y sale de tus carteras.`)) return;
    const { [isin]: gone, ...holdings } = data.holdings;
    const groups = data.groups.map((g) => ({ ...g, isins: g.isins.filter((i) => i !== isin) })).filter((g) => g.isins.length);
    if (!commit(prune({ ...data, holdings, groups, aside: [...data.aside, isin] }))) return;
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
        $('add-hint').textContent = `${asset.name} ya está en tu lista.`;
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
    const sorted = listed().sort((a, b) => COLLATOR.compare(a.name, b.name));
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

  const COMPARE_RANGES = [['1', '1 año'], ['3', '3 años'], ['5', '5 años'], ['10', '10 años']];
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
      if (!isListed(asset.isin)) open.append(make('small', '', 'En estudio · Tocar para añadir a mi lista'));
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
    segmented($('compare-ranges'), COMPARE_RANGES, compareRange, (range) => {
      compareRange = range;
      renderCompareChart(assets);
    });
    const histories = assets.map((a) => historyOf(a.isin));
    // Mismo periodo para todos: hasta el último día común y desde que existe el más joven
    const end = histories.map((h) => h.at(-1)[0]).sort()[0];
    const wanted = yearsBefore(end, Number(compareRange));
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
    const years = [...new Set(byYear.flat().map((y) => y.year))].sort((a, b) => b - a).slice(0, 6);
    $('compare-table').replaceChildren(
      ...table('Rentabilidad anualizada', PERIODS.map((n) => [`${n} años`, assets.map((a) => annualized(a.isin, n))])),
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
      for (const b of i.buys) {
        buys.push([
          i.asset.name, i.asset.code || i.asset.isin, cell(b.buy.start || null, 'date'), cell(b.buy.units, 'num'), cell(b.from?.[1], 'num'),
          cell(b.cost, 'euro'), cell(i.last?.[1], 'num'), cell(b.value, 'euro'), cell(b.gain, 'euro'), cell(b.ratio, 'pct'),
        ]);
      }
    }

    const years = [head(['Activo', 'ISIN', 'Año', 'Valor al cierre', 'Rentabilidad'])];
    for (const asset of listed()) {
      for (const y of yearly(asset.isin)) {
        years.push([asset.name, asset.code || asset.isin, y.running ? `${y.year} (hasta la fecha)` : y.year, cell(y.end, 'num'), cell(y.ratio, 'pct')]);
      }
      years.push([]);
    }
    const annual = [head(['Activo', 'ISIN', 'Hasta', ...PERIODS.map((n) => `${n} años`)])];
    for (const asset of listed()) {
      annual.push([asset.name, asset.code || asset.isin, cell(historyOf(asset.isin).at(-1)?.[0], 'date'), ...PERIODS.map((n) => {
        const ratio = annualized(asset.isin, n);
        return ratio === null ? '—' : cell(ratio, 'pct');
      })]);
    }
    return [
      { name: 'Carteras', rows: holdings, widths: [16, 30, 16, 20, 16, 15, 15, 21, 21, 13, 16, 16, 16, 13, 10] },
      { name: 'Compras', rows: buys, widths: [30, 16, 16, 15, 16, 16, 13, 16, 16, 13] },
      { name: 'Reparto por tipo', rows: split, widths: [16, 18, 16, 10] },
      { name: 'Rentabilidad anualizada', rows: annual, widths: [30, 16, 13, 12, 12, 12] },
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
