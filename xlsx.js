// Genera un .xlsx sin librerías: XML de cada hoja dentro de un ZIP sin comprimir.
// makeXlsx([{ name, widths, rows }]) → Uint8Array. Cada celda es texto, número, null
// o { v, s } con s: 'head' | 'euro' | 'pct' | 'num' | 'date' | 'bold' | 'boldEuro' | 'boldPct'.
(() => {
  'use strict';

  const STYLES = { head: 1, euro: 2, pct: 3, num: 4, date: 5, bold: 6, boldEuro: 7, boldPct: 8 };
  const XML = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n';
  const NS = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main';
  const REL = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
  const PKG = 'http://schemas.openxmlformats.org/package/2006';
  const TYPE = 'application/vnd.openxmlformats-officedocument.spreadsheetml';

  const escape = (text) => String(text).replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '')
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

  // Excel cuenta los días desde el 30/12/1899
  const serial = (iso) => Date.parse(`${iso}T00:00:00Z`) / 86400000 + 25569;

  function cellXml(cell, ref) {
    const { v, s } = cell !== null && typeof cell === 'object' ? cell : { v: cell };
    if (v === null || v === undefined || v === '') return '';
    const style = s ? ` s="${STYLES[s]}"` : '';
    if (s === 'date') return `<c r="${ref}"${style}><v>${serial(v)}</v></c>`;
    if (typeof v === 'number') return `<c r="${ref}"${style}><v>${v}</v></c>`;
    return `<c r="${ref}"${style} t="inlineStr"><is><t xml:space="preserve">${escape(v)}</t></is></c>`;
  }

  function sheetXml({ rows, widths }) {
    const cols = widths.map((w, i) => `<col min="${i + 1}" max="${i + 1}" width="${w}" customWidth="1"/>`).join('');
    const body = rows.map((row, r) =>
      `<row r="${r + 1}">${row.map((c, i) => cellXml(c, String.fromCharCode(65 + i) + (r + 1))).join('')}</row>`).join('');
    return `${XML}<worksheet xmlns="${NS}"><cols>${cols}</cols><sheetData>${body}</sheetData></worksheet>`;
  }

  const xf = (numFmt, font, fill = 0) =>
    `<xf numFmtId="${numFmt}" fontId="${font}" fillId="${fill}" borderId="0" xfId="0" applyNumberFormat="1" applyFont="1" applyFill="1"/>`;
  const STYLES_XML = `${XML}<styleSheet xmlns="${NS}">`
    + '<numFmts count="4"><numFmt numFmtId="164" formatCode="#,##0.00\\ &quot;€&quot;"/>'
    + '<numFmt numFmtId="165" formatCode="0.00%"/><numFmt numFmtId="166" formatCode="#,##0.00####"/>'
    + '<numFmt numFmtId="167" formatCode="dd/mm/yyyy"/></numFmts>'
    + '<fonts count="2"><font><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="11"/><name val="Calibri"/></font></fonts>'
    + '<fills count="3"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill>'
    + '<fill><patternFill patternType="solid"><fgColor rgb="FFE3EFEB"/><bgColor indexed="64"/></patternFill></fill></fills>'
    + '<borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders>'
    + '<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>'
    + `<cellXfs count="9">${xf(0, 0)}${xf(0, 1, 2)}${xf(164, 0)}${xf(165, 0)}${xf(166, 0)}${xf(167, 0)}${xf(0, 1)}${xf(164, 1)}${xf(165, 1)}</cellXfs>`
    + '</styleSheet>';

  function crc32(bytes) {
    let crc = -1;
    for (const byte of bytes) {
      crc ^= byte;
      for (let k = 0; k < 8; k++) crc = (crc >>> 1) ^ (0xedb88320 & -(crc & 1));
    }
    return (crc ^ -1) >>> 0;
  }

  function zip(files) {
    const encoder = new TextEncoder();
    const parts = [];
    const central = [];
    let offset = 0;
    const header = (signature, fields) => {
      const size = fields.reduce((sum, [n]) => sum + n, 4);
      const view = new DataView(new ArrayBuffer(size));
      view.setUint32(0, signature, true);
      let at = 4;
      for (const [n, value] of fields) {
        if (n === 2) view.setUint16(at, value, true);
        else view.setUint32(at, value, true);
        at += n;
      }
      return new Uint8Array(view.buffer);
    };
    for (const [path, text] of files) {
      const name = encoder.encode(path);
      const data = encoder.encode(text);
      // versión, UTF-8, sin comprimir, hora, fecha (1/1/1980), CRC, tamaños, longitud del nombre
      const common = [[2, 20], [2, 0x800], [2, 0], [2, 0], [2, 0x21], [4, crc32(data)], [4, data.length], [4, data.length], [2, name.length], [2, 0]];
      const local = header(0x04034b50, common);
      central.push(header(0x02014b50, [[2, 20], ...common, [2, 0], [2, 0], [2, 0], [4, 0], [4, offset]]), name);
      parts.push(local, name, data);
      offset += local.length + name.length + data.length;
    }
    const size = central.reduce((sum, part) => sum + part.length, 0);
    parts.push(...central, header(0x06054b50, [[2, 0], [2, 0], [2, files.length], [2, files.length], [4, size], [4, offset], [2, 0]]));
    const out = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0));
    let at = 0;
    for (const part of parts) {
      out.set(part, at);
      at += part.length;
    }
    return out;
  }

  window.makeXlsx = (sheets) => zip([
    ['[Content_Types].xml', `${XML}<Types xmlns="${PKG}/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="${TYPE}.sheet.main+xml"/><Override PartName="/xl/styles.xml" ContentType="${TYPE}.styles+xml"/>${sheets.map((_, i) => `<Override PartName="/xl/worksheets/sheet${i + 1}.xml" ContentType="${TYPE}.worksheet+xml"/>`).join('')}</Types>`],
    ['_rels/.rels', `${XML}<Relationships xmlns="${PKG}/relationships"><Relationship Id="rId1" Type="${REL}/officeDocument" Target="xl/workbook.xml"/></Relationships>`],
    ['xl/workbook.xml', `${XML}<workbook xmlns="${NS}" xmlns:r="${REL}"><sheets>${sheets.map((s, i) => `<sheet name="${escape(s.name)}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`).join('')}</sheets></workbook>`],
    ['xl/_rels/workbook.xml.rels', `${XML}<Relationships xmlns="${PKG}/relationships">${sheets.map((_, i) => `<Relationship Id="rId${i + 1}" Type="${REL}/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`).join('')}<Relationship Id="rId${sheets.length + 1}" Type="${REL}/styles" Target="styles.xml"/></Relationships>`],
    ['xl/styles.xml', STYLES_XML],
    ...sheets.map((s, i) => [`xl/worksheets/sheet${i + 1}.xml`, sheetXml(s)]),
  ]);
})();
