"""Actualiza data/values.json con el último valor publicado de cada fondo del catálogo.

- quefondos: último valor (6 decimales), nombre para comprobar el ISIN y cierres de año.
- Financial Times: valores diarios (2 decimales), para el histórico y como contraste.

Nunca inventa datos: si algo falta o no cuadra, conserva lo anterior y deja un aviso.
"""
import datetime as dt
import html
import json
import re
import sys
import time
import urllib.request
from pathlib import Path

DATA = Path(__file__).resolve().parent.parent / 'data'
CATALOG = DATA / 'catalog.json'
VALUES = DATA / 'values.json'
FIRST_DAY = dt.date(2016, 12, 1)  # permite calcular 10 años
MAX_JUMP = 0.12       # un salto mayor entre valores seguidos necesita confirmarse en las dos fuentes
MAX_WEEKEND = 0.01    # un valor de fin de semana no puede salirse más de esto de los días de alrededor
MAX_MISMATCH = 0.005  # diferencia admitida entre fuentes para el mismo día


def get(url):
    request = urllib.request.Request(url, headers={'User-Agent': 'Mozilla/5.0'})
    for attempt in range(3):
        try:
            with urllib.request.urlopen(request, timeout=30) as response:
                return response.read().decode('utf-8', 'replace')
        except OSError:
            if attempt == 2:
                raise
            time.sleep(5 * (attempt + 1))


def number(text):
    return float(text.replace('.', '').replace(',', '.'))


def quefondos(fund):
    page = get(f"https://www.quefondos.com/es/fondos/ficha/index.html?isin={fund['isin']}")
    text = re.sub(r'(?s)<(script|style).*?</\1>', ' ', page)
    text = re.sub(r'\s+', ' ', html.unescape(re.sub(r'<[^>]+>', ' ', text)))
    name = html.unescape(re.search(r'var label_fondo = "(.*?)"', page).group(1))
    if fund['match'] not in name.upper() or f"ISIN: {fund['isin']}" not in text:
        raise ValueError(f'el fondo no coincide: {name}')
    found = re.search(r'Valor liquidativo: ([\d.,]+) (\w+) .*?Fecha: (\d\d)/(\d\d)/(\d{4})', text)
    value, currency, day, month, year = found.groups()
    if currency != 'EUR':
        raise ValueError(f'divisa no admitida: {currency}')
    monthly = json.loads(re.search(r'var fondo = (\[\[.*?\]\])', page).group(1))
    this_year = dt.date.today().year
    closes = {d[6:]: v for d, v in monthly if d[:2] == '12' and int(d[6:]) < this_year}
    return f'{year}-{month}-{day}', number(value), closes


def financial_times(isin, start):
    page = get(f'https://markets.ft.com/data/funds/tearsheet/historical?s={isin}:EUR')
    symbol = re.search(r'symbol&quot;:&quot;(\d+)', page) or re.search(r'xid[^0-9]{1,20}(\d+)', page)
    end = dt.date.today()
    table = json.loads(get(
        'https://markets.ft.com/data/equities/ajax/get-historical-prices'
        f'?startDate={start:%Y/%m/%d}&endDate={end:%Y/%m/%d}&symbol={symbol.group(1)}'))['html']
    values = {}
    for row in re.findall(r'(?s)<tr>.*?</tr>', table):
        date = re.search(r'>\w+, (\w+ \d+, \d{4})<', row)
        cells = re.findall(r'<td>([\d.,]+)</td>', row)
        if date and len(cells) >= 4:
            day = dt.datetime.strptime(date.group(1), '%B %d, %Y').date()
            values[day.isoformat()] = float(cells[3].replace(',', ''))
    return values


def drop_weekend_errors(history, official):
    """FT publica a veces en sábado o domingo valores que no son de esta clase del fondo."""
    weekend = {day for day in history if dt.date.fromisoformat(day).weekday() > 4}
    days = sorted(set(history) - weekend)
    for day in weekend - {official}:
        before = max((d for d in days if d < day), default=None)
        after = min((d for d in days if d > day), default=None)
        around = [history[d] for d in (before, after) if d]
        if not after or not min(around) * (1 - MAX_WEEKEND) <= history[day] <= max(around) * (1 + MAX_WEEKEND):
            del history[day]


def update(fund, old):
    warnings = []
    history = dict(old.get('history', []))
    closes = old.get('closes', {})
    before = max(history, default=None)
    start = dt.date.fromisoformat(before) - dt.timedelta(days=30) if before else FIRST_DAY

    try:
        date, value, new_closes = quefondos(fund)
        closes = {**closes, **new_closes}
    except Exception as error:
        date = value = None
        warnings.append(f'quefondos no disponible ({error})')
    try:
        ft = financial_times(fund['isin'], start)
        if not ft:
            raise ValueError('sin valores')
    except Exception as error:
        ft = {}
        warnings.append(f'Financial Times no disponible ({error})')

    if date in ft and abs(ft[date] / value - 1) > MAX_MISMATCH:
        warnings.append(f'las dos fuentes no coinciden el {date}: {value} y {ft[date]}')
        del ft[date]
        date = None

    new = {day: v for day, v in ft.items() if day not in history}
    confirmed = date in ft
    if date:
        new[date] = value
    last = history[before] if before else None
    for day in sorted(new):
        if last and before and day > before and abs(new[day] / last - 1) > MAX_JUMP and not (day == date and confirmed):
            warnings.append(f'salto sin confirmar el {day}: {new[day]}')
            continue
        history[day] = new[day]
        if before is None or day > before:
            last = new[day]

    drop_weekend_errors(history, date)
    return {'history': [[day, history[day]] for day in sorted(history)],
            'closes': dict(sorted(closes.items())), 'warnings': warnings}


def main():
    catalog = json.loads(CATALOG.read_text())
    old = json.loads(VALUES.read_text())['funds'] if VALUES.exists() else {}
    funds = {}
    for fund in catalog:
        result = funds[fund['isin']] = update(fund, old.get(fund['isin'], {}))
        last = result['history'][-1] if result['history'] else 'SIN DATOS'
        print(fund['isin'], fund['name'], len(result['history']), last, *result['warnings'], sep=' | ')
        time.sleep(1)
    checked = dt.datetime.now(dt.timezone.utc).isoformat(timespec='minutes')
    VALUES.write_text(json.dumps({'checked': checked, 'funds': funds}, ensure_ascii=False, separators=(',', ':')) + '\n')
    # Si ninguna fuente responde para ningún fondo, la tarea debe fallar a la vista
    if all(len(f['warnings']) >= 2 for f in funds.values()):
        sys.exit('Ninguna fuente disponible')


if __name__ == '__main__':
    main()
