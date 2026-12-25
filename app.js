(() => {
  'use strict';

  const STORAGE_KEY = 'inversiones-v1';
  const TYPES = [['variable', 'Renta variable'], ['mixto', 'Mixto'], ['monetario', 'Monetario']];
  const TYPE_LABEL = Object.fromEntries(TYPES);
  // Datos del ejemplo inicial; se cambian en la ficha de cada activo
  const EXAMPLE = { units: 100, start: '2024-05-20', isins: ['LU0996182563', 'LU1966822956', 'ES0182769002', 'ES0173311103', 'ES0110407097', 'LU1213836080'] };
  const STALE_DAYS = 8;

  const $ = (id) => document.getElementById(id);
  const euro = new Intl.NumberFormat('es-ES', { style: 'currency', currency: 'EUR', useGrouping: 'always' });
  const price = new Intl.NumberFormat('es-ES', { minimumFractionDigits: 2, maximumFractionDigits: 2, useGrouping: 'always' });
  const percent = new Intl.NumberFormat('es-ES', { style: 'percent', minimumFractionDigits: 1, maximumFractionDigits: 1 });
  const change = new Intl.NumberFormat('es-ES', { style: 'percent', minimumFractionDigits: 2, maximumFractionDigits: 2, signDisplay: 'exceptZero' });
  const euroChange = new Intl.NumberFormat('es-ES', { style: 'currency', currency: 'EUR', signDisplay: 'exceptZero', useGrouping: 'always' });
  const COLLATOR = new Intl.Collator('es', { sensitivity: 'base', numeric: true });
  const longDate = (iso) => new Date(`${iso}T12:00:00`).toLocaleDateString('es-ES', { day: 'numeric', month: 'short', year: 'numeric' });
  const today = () => new Date().toLocaleDateString('sv');
  const isDate = (text) => /^\d{4}-\d\d-\d\d$/.test(text) && !Number.isNaN(Date.parse(text));
  const newId = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 8);

  let catalog = [];    // activos publicados con la app
  let values = null;   // valores publicados: { checked, funds }
  let loadError = false;
  let current = '';    // cartera a la vista; '' = Total
  let sheet = null;    // borrador de la ficha abierta
  let groupId = null;  // cartera que se está editando
  let data = load();

  // ---------- Datos guardados en el móvil ----------

  function clean(raw) {
    const holdings = {};
    for (const [isin, h] of Object.entries(raw?.holdings ?? {})) {
      if (!h || typeof h !== 'object') continue;
      holdings[isin] = {
        units: Number.isFinite(h.units) && h.units >= 0 ? h.units : 0,
        start: isDate(h.start) ? h.start : '',
        price: Number.isFinite(h.price) && h.price > 0 ? h.price : null, // null = valor publicado ese día
        type: TYPE_LABEL[h.type] ? h.type : '',                          // '' = el del catálogo
      };
    }
    const groups = (Array.isArray(raw?.groups) ? raw.groups : [])
      .filter((g) => g && typeof g.id === 'string' && typeof g.name === 'string' && g.name.trim())
      .map((g) => ({
        id: g.id,
        name: g.name.trim(),
        isins: [...new Set((Array.isArray(g.isins) ? g.isins : []).filter((i) => typeof i === 'string'))],
      }));
    return { holdings, groups };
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

  function measure(asset, holding) {
    const history = historyOf(asset.isin);
    const last = history.at(-1) ?? null;
    const published = holding.start ? valueAt(history, holding.start) : null;
    const from = holding.price ? [holding.start, holding.price] : published;
    const ready = Boolean(last && from);
    return {
      asset,
      holding,
      published,
      type: asset.kind === 'accion' ? 'variable' : holding.type || asset.type,
      last,
      from,
      ratio: ready ? last[1] / from[1] - 1 : null,
      value: last ? holding.units * last[1] : 0,
      cost: ready ? holding.units * from[1] : null,
    };
  }

  const holdingOf = (isin) => data.holdings[isin] ?? { units: 0, start: '', price: null, type: '' };

  function portfolio(isins) {
    const items = catalog.filter((a) => !isins || isins.includes(a.isin)).map((a) => measure(a, holdingOf(a.isin)));
    const total = items.reduce((sum, i) => sum + i.value, 0);
    // La variación solo cuenta lo que tiene valor inicial
    const known = items.filter((i) => i.cost > 0);
    const cost = known.reduce((sum, i) => sum + i.cost, 0);
    const gain = known.reduce((sum, i) => sum + i.value - i.cost, 0);
    for (const item of items) item.weight = total ? item.value / total : 0;
    items.sort((a, b) => b.value - a.value || COLLATOR.compare(a.asset.name, b.asset.name));
    const split = TYPES.map(([type, label]) => {
      const value = items.filter((i) => i.type === type).reduce((sum, i) => sum + i.value, 0);
      return { type, label, value, weight: total ? value / total : 0 };
    });
    return {
      items, total, cost, gain, split,
      ratio: cost ? gain / cost : null,
      partial: items.some((i) => i.value > 0 && !i.cost),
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
    if (p.ratio === null) line.append(make('span', '', 'Indica participaciones y fecha inicial en cada ficha'));
    else {
      const starts = new Set(p.items.filter((i) => i.cost > 0).map((i) => i.holding.start));
      line.append(
        make('b', tone(p.gain), `${change.format(p.ratio)}  ${euroChange.format(p.gain)}`),
        make('span', '', starts.size === 1 ? ` desde ${longDate([...starts][0])}` : ' desde cada inicio'),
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

  function buildRow(item) {
    const row = make('button', 'row');
    row.type = 'button';
    const text = make('span', 'row-text');
    text.append(
      make('span', 'row-name', item.asset.name),
      make('span', 'row-sub', item.value ? `${TYPE_LABEL[item.type]} · ${percent.format(item.weight)}` : `${TYPE_LABEL[item.type]} · Sin participaciones`),
    );
    const side = make('span', 'row-side');
    side.append(
      make('span', 'row-value', item.last ? euro.format(item.value) : 'Sin datos'),
      make('span', `row-change ${tone(item.ratio)}`, item.ratio === null ? '—' : change.format(item.ratio)),
    );
    row.append(text, side);
    row.addEventListener('click', () => openFund(item.asset));
    const li = make('li');
    li.append(row);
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
    const bad = p.items.filter((i) => problemOf(i.asset.isin)).map((i) => i.asset.name);
    if (bad.length) parts.push(`Revisa: ${bad.join(', ')}.`);
    if (p.partial) parts.push('La variación no incluye los activos sin valor inicial.');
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

  const RANGES = [['start', 'Desde inicio'], ['1', '1 año'], ['5', '5 años']];

  function seriesFor(range, start) {
    const history = historyOf(sheet.asset.isin);
    const last = history.at(-1);
    if (!last) return [];
    let from = start;
    if (range !== 'start') from = `${Number(last[0].slice(0, 4)) - Number(range)}${last[0].slice(4)}`;
    const first = from && valueAt(history, from);
    return first ? history.slice(history.indexOf(first)) : history;
  }

  function svg(tag, attributes, text) {
    const node = document.createElementNS('http://www.w3.org/2000/svg', tag);
    for (const [key, value] of Object.entries(attributes)) node.setAttribute(key, value);
    if (text !== undefined) node.textContent = text;
    return node;
  }

  function renderChart() {
    const points = seriesFor(sheet.range, sheet.holding.start);
    segmented($('ranges'), RANGES, sheet.range, (range) => {
      sheet.range = range;
      renderChart();
    });
    const box = $('chart');
    box.onpointerdown = box.onpointermove = box.onpointerleave = box.onpointerup = box.onpointercancel = null;
    if (points.length < 2) {
      box.replaceChildren();
      $('readout').textContent = 'No hay valores suficientes para este periodo.';
      return;
    }
    const width = box.clientWidth || 330;
    const height = 150;
    const right = width - 46; // hueco para las cifras del eje
    const bottom = height - 20;
    const times = points.map(([date]) => Date.parse(date));
    const nums = points.map(([, value]) => value);
    const low = Math.min(...nums);
    const high = Math.max(...nums);
    const x = (i) => ((times[i] - times[0]) / (times.at(-1) - times[0])) * right;
    const y = (value) => bottom - 6 - ((value - low) / (high - low || 1)) * (bottom - 14);
    const path = points.map((p, i) => `${i ? 'L' : 'M'}${x(i).toFixed(1)} ${y(p[1]).toFixed(1)}`).join('');

    const root = svg('svg', { viewBox: `0 0 ${width} ${height}`, role: 'img', 'aria-label': `Evolución del ${longDate(points[0][0])} al ${longDate(points.at(-1)[0])}` });
    for (const value of high > low ? [high, (high + low) / 2, low] : [high]) {
      root.append(
        svg('line', { class: 'grid', x1: 0, x2: right, y1: y(value), y2: y(value) }),
        svg('text', { x: width, y: y(value) + 4, 'text-anchor': 'end' }, price.format(value)),
      );
    }
    const month = (iso) => new Date(`${iso}T12:00:00`).toLocaleDateString('es-ES', { month: 'short', year: 'numeric' });
    const cursor = svg('line', { class: 'cursor', y1: 0, y2: bottom, visibility: 'hidden' });
    const dot = svg('circle', { class: 'dot', r: 5 });
    root.append(
      svg('path', { class: 'area', d: `${path}L${right} ${bottom}L0 ${bottom}Z` }),
      svg('path', { class: 'line', d: path }),
      svg('text', { x: 0, y: height - 4 }, month(points[0][0])),
      svg('text', { x: right, y: height - 4, 'text-anchor': 'end' }, month(points.at(-1)[0])),
      cursor, dot,
    );
    box.replaceChildren(root);

    const show = (index, touching) => {
      const [date, value] = points[index];
      cursor.setAttribute('x1', x(index));
      cursor.setAttribute('x2', x(index));
      cursor.setAttribute('visibility', touching ? 'visible' : 'hidden');
      dot.setAttribute('cx', x(index));
      dot.setAttribute('cy', y(value));
      const ratio = value / points[0][1] - 1;
      $('readout').replaceChildren(`${longDate(date)} · ${price.format(value)} € · `, make('b', tone(ratio), change.format(ratio)));
    };
    const move = (event) => {
      const time = times[0] + ((event.clientX - box.getBoundingClientRect().left) / right) * (times.at(-1) - times[0]);
      let index = times.findIndex((t) => t >= time);
      if (index < 0) index = times.length - 1;
      else if (index > 0 && time - times[index - 1] < times[index] - time) index--;
      show(index, true);
    };
    const end = () => show(points.length - 1, false);
    box.onpointerdown = box.onpointermove = move;
    box.onpointerleave = box.onpointerup = box.onpointercancel = end;
    end();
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

  function renderFund() {
    const m = measure(sheet.asset, sheet.holding);
    const stat = (label, text, className = '') => {
      const box = make('div');
      box.append(make('span', '', label), make('b', className, text));
      return box;
    };
    const gain = m.cost === null ? null : m.value - m.cost;
    $('fund-stats').replaceChildren(
      stat(m.from ? longDate(m.from[0]) : 'Valor inicial', m.from ? `${price.format(m.from[1])} €` : '—'),
      stat(m.last ? longDate(m.last[0]) : 'Valor actual', m.last ? `${price.format(m.last[1])} €` : '—'),
      stat('Variación', m.ratio === null ? '—' : change.format(m.ratio), tone(m.ratio)),
      stat('Inicial', m.cost === null ? '—' : euro.format(m.cost)),
      stat('Actual', euro.format(m.value)),
      stat('Diferencia', gain === null ? '—' : euroChange.format(gain), tone(gain)),
    );
    $('price').placeholder = m.published ? price.format(m.published[1]) : '—';
    const { start } = sheet.holding;
    let hint = 'Elige la fecha desde la que quieres analizar el activo.';
    if (start && m.published) {
      hint = m.published[0] === start
        ? 'Déjalo vacío para usar el valor publicado ese día.'
        : `Ese día no hay valor publicado: se usa el anterior, del ${longDate(m.published[0])}.`;
    } else if (start) hint = 'No hay valores tan antiguos: escribe tú el valor inicial.';
    $('price-hint').textContent = hint;
    segmented($('types'), TYPES, m.type, (type) => {
      sheet.holding.type = type;
      renderFund();
    }, sheet.asset.kind === 'accion');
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
    sheet = { asset, holding: { ...holdingOf(asset.isin) }, range: 'start', years: false };
    sheet.initial = JSON.stringify(sheet.holding);
    $('fund-title').textContent = asset.name;
    $('fund-meta').textContent = [asset.isin, `Clase ${asset.class}`, asset.manager].join(' · ');
    const problem = problemOf(asset.isin);
    $('fund-warning').hidden = !problem;
    $('fund-warning').textContent = problem;
    $('units').value = showNumber(sheet.holding.units);
    $('start').value = sheet.holding.start;
    $('start').max = today();
    $('price').value = showNumber(sheet.holding.price);
    renderFund();
    renderYears();
    $('fund-sheet').showModal();
    renderChart();
    $('fund-sheet').querySelector('.sheet-body').scrollTop = 0;
    document.activeElement?.blur();
  }

  const formChanged = () => JSON.stringify(sheet.holding) !== sheet.initial;

  function cancelFund() {
    if (formChanged() && !confirm('¿Descartar los cambios?')) return;
    $('fund-sheet').close();
  }

  $('units').addEventListener('input', () => {
    sheet.holding.units = parseNumber($('units').value) || 0;
    renderFund();
  });
  $('price').addEventListener('input', () => {
    sheet.holding.price = parseNumber($('price').value) || null;
    renderFund();
  });
  $('start').addEventListener('change', () => {
    sheet.holding.start = $('start').value;
    renderFund();
    renderChart();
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
    for (const [id, label] of [['units', 'participaciones'], ['price', 'valor inicial']]) {
      const text = $(id).value.trim();
      if (text && Number.isNaN(parseNumber(text))) {
        alert(`Revisa el campo «${label}»: no es un número válido.`);
        return;
      }
    }
    if (sheet.holding.start > today()) {
      alert('La fecha inicial no puede ser futura.');
      return;
    }
    if (sheet.holding.price && !sheet.holding.start) {
      alert('Indica también la fecha inicial.');
      return;
    }
    if (!commit({ ...data, holdings: { ...data.holdings, [sheet.asset.isin]: sheet.holding } })) return;
    $('fund-sheet').close();
    render();
  });
  for (const id of ['units', 'price']) {
    $(id).addEventListener('keydown', (e) => {
      if (e.key !== 'Enter') return;
      e.preventDefault(); // Intro cierra el teclado, no guarda
      $(id).blur();
    });
  }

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
    const sorted = [...catalog].sort((a, b) => COLLATOR.compare(a.name, b.name));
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

    const holdings = [head(['Cartera', 'Activo', 'ISIN', 'Clase', 'Tipo', 'Participaciones', 'Fecha inicial', 'Fecha del valor inicial', 'Valor inicial', 'Fecha del valor actual', 'Valor actual', 'Variación %', 'Importe inicial', 'Importe actual', 'Diferencia', 'Peso'])];
    const split = [head(['Cartera', 'Tipo', 'Importe actual', 'Peso'])];
    for (const { name, p } of all) {
      for (const i of p.items) {
        holdings.push([
          name, i.asset.name, i.asset.isin, i.asset.class, TYPE_LABEL[i.type], cell(i.holding.units, 'num'),
          cell(i.holding.start || null, 'date'), cell(i.from?.[0], 'date'), cell(i.from?.[1], 'num'),
          cell(i.last?.[0], 'date'), cell(i.last?.[1], 'num'), cell(i.ratio, 'pct'), cell(i.cost, 'euro'),
          cell(i.value, 'euro'), cell(i.cost === null ? null : i.value - i.cost, 'euro'), cell(i.weight, 'pct'),
        ]);
      }
      holdings.push([
        cell(name, 'bold'), cell('TOTAL', 'bold'), null, null, null, null, null, null, null, null, null,
        cell(p.ratio, 'boldPct'), cell(p.cost, 'boldEuro'), cell(p.total, 'boldEuro'), cell(p.gain, 'boldEuro'), cell(p.total ? 1 : 0, 'boldPct'),
      ], []);
      for (const s of p.split) split.push([name, s.label, cell(s.value, 'euro'), cell(s.weight, 'pct')]);
      split.push([]);
    }

    const years = [head(['Activo', 'ISIN', 'Año', 'Valor al cierre', 'Rentabilidad'])];
    for (const asset of catalog) {
      for (const y of yearly(asset.isin)) {
        years.push([asset.name, asset.isin, y.running ? `${y.year} (hasta la fecha)` : y.year, cell(y.end, 'num'), cell(y.ratio, 'pct')]);
      }
      years.push([]);
    }
    return [
      { name: 'Carteras', rows: holdings, widths: [16, 30, 16, 20, 16, 15, 13, 21, 13, 21, 13, 12, 16, 16, 16, 10] },
      { name: 'Reparto por tipo', rows: split, widths: [16, 18, 16, 10] },
      { name: 'Histórico por años', rows: years, widths: [30, 16, 22, 16, 14] },
    ];
  }

  $('excel').addEventListener('click', () => {
    toggleMenu(false);
    if (!values) {
      alert('Todavía no se han cargado los valores.');
      return;
    }
    shareFile(window.makeXlsx(excelSheets()), `inversiones-${today()}.xlsx`, 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
  });

  $('export').addEventListener('click', () => {
    toggleMenu(false);
    shareFile(JSON.stringify({ app: 'inversiones', version: 1, ...data }), `inversiones-copia-${today()}.json`, 'application/json');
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
      alert('Ese archivo no es una copia de Inversiones.');
      return;
    }
    if (!confirm('La copia sustituirá las participaciones, fechas y carteras actuales. ¿Continuar?')) return;
    if (commit(clean(raw))) render();
  });

  // ---------- Valores y versión nueva ----------

  let loading = false;

  async function loadValues() {
    if (loading) return;
    loading = true;
    try {
      const [assets, published] = await Promise.all(['data/catalog.json', 'data/values.json'].map((f) =>
        fetch(f, { cache: 'no-cache' }).then((r) => (r.ok ? r.json() : Promise.reject(new Error(f))))));
      catalog = assets;
      values = published;
      loadError = false;
    } catch {
      loadError = true; // si ya había valores, siguen a la vista con su fecha
    }
    loading = false;
    if (!document.querySelector('dialog[open]')) render();
  }

  // Si hay una versión publicada distinta de la cargada, se recarga sola al volver a la app
  const APP_FILES = ['./', 'app.js', 'xlsx.js', 'styles.css'];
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
