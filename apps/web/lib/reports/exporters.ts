import { format } from 'date-fns';
import { Room } from '../../types';
import { ReportData, delta, fmtDate, fmtDateTime } from './analytics';

export type Cell = string | number;
export interface Dataset {
  id: DatasetId;
  title: string;
  columns: string[];
  rows: Cell[][];
}
export type DatasetId = 'summary' | 'bookings' | 'rooms' | 'organisation' | 'people' | 'it' | 'services' | 'peak';

export const DATASET_LABELS: Record<DatasetId, { title: string; hint: string }> = {
  summary: { title: 'Summary KPIs', hint: 'Headline numbers with change vs previous period' },
  bookings: { title: 'Booking records', hint: 'Every booking in the range, all statuses' },
  rooms: { title: 'Room utilisation', hint: 'Bookings, hours and % of capacity per room' },
  organisation: { title: 'Departments & companies', hint: 'Who uses the rooms' },
  people: { title: 'Top bookers', hint: 'Most active users' },
  it: { title: 'IT support requests', hint: 'VC, AV and standby requests with status' },
  services: { title: 'Service requests', hint: 'Catering, stationery and equipment' },
  peak: { title: 'Peak times', hint: 'Bookings by hour and by weekday' },
};

const pct = (d: number | null) => (d === null ? 'new' : `${d > 0 ? '+' : ''}${d}%`);

export function buildDatasets(r: ReportData, rooms: Room[]): Record<DatasetId, Dataset> {
  const roomName = new Map(rooms.map(x => [x.id, x.name]));
  const k = r.kpis, p = r.previous;
  const mk = (id: DatasetId, columns: string[], rows: Cell[][]): Dataset => ({ id, title: DATASET_LABELS[id].title, columns, rows });
  const sorted = [...r.bookings].sort((a, b) => a.startTime.getTime() - b.startTime.getTime());

  return {
    summary: mk('summary', ['Metric', 'Value', 'Previous period', 'Change'], [
      ['Total bookings', k.total, p.total, pct(delta(k.total, p.total))],
      ['Room-occupying bookings', k.active, p.active, pct(delta(k.active, p.active))],
      ['Booked hours', k.bookedHours, p.bookedHours, pct(delta(k.bookedHours, p.bookedHours))],
      ['Cancelled bookings', k.cancelled, p.cancelled, pct(delta(k.cancelled, p.cancelled))],
      ['Cancellation rate %', k.cancellationRate, p.cancellationRate, pct(delta(k.cancellationRate, p.cancellationRate))],
      ['Average participants', k.avgParticipants, p.avgParticipants, pct(delta(k.avgParticipants, p.avgParticipants))],
      ['IT requests', k.itRequests, p.itRequests, pct(delta(k.itRequests, p.itRequests))],
      ['Service requests', k.serviceRequests, p.serviceRequests, pct(delta(k.serviceRequests, p.serviceRequests))],
      ['Room requests awaiting approval', k.awaitingApproval, p.awaitingApproval, pct(delta(k.awaitingApproval, p.awaitingApproval))],
    ]),
    bookings: mk('bookings',
      ['Booking ID', 'Title', 'Room', 'Mode', 'Date', 'Start', 'End', 'Hours', 'Status', 'Booked by', 'Chairperson', 'Company', 'Department', 'Participants', 'IT needed', 'IT status', 'Service requests', 'Note'],
      sorted.map(b => [
        b.id, b.title, b.roomId ? roomName.get(b.roomId) ?? b.roomId : '(no room)', b.meetingMode,
        fmtDate(b.startTime), format(b.startTime, 'HH:mm'), format(b.endTime, 'HH:mm'),
        Math.round(((b.endTime.getTime() - b.startTime.getTime()) / 3_600_000) * 100) / 100,
        b.status, b.userName, b.chairPerson, b.company, b.department, b.participants,
        [b.itRequirements.vcRequired && 'VC', b.itRequirements.avSetup && 'AV', b.itRequirements.supportStandby && 'Standby'].filter(Boolean).join(' + '),
        b.itRequirements.vcRequired || b.itRequirements.avSetup || b.itRequirements.supportStandby ? b.itRequirements.status : '',
        (b.serviceRequests || []).length, b.statusNote ?? '',
      ])),
    rooms: mk('rooms', ['Room', 'Block', 'Capacity', 'Bookings', 'Hours booked', 'Available hours', 'Utilisation %', 'Avg participants'],
      r.rooms.map(x => [x.name, x.block, x.capacity, x.bookings, x.hours, x.capacityHours, x.pct, x.avgParticipants])),
    organisation: mk('organisation', ['Type', 'Name', 'Bookings'], [
      ...r.departments.map(d => ['Department', d.name, d.count] as Cell[]),
      ...r.companies.map(d => ['Company', d.name, d.count] as Cell[]),
    ]),
    people: mk('people', ['Rank', 'User', 'Bookings'], r.topBookers.map((d, i) => [i + 1, d.name, d.count])),
    it: mk('it', ['Booking ID', 'Meeting', 'Date', 'Room', 'VC', 'Platform', 'AV setup', 'Standby', 'Status', 'Requested by', 'Notes'],
      r.itBookings.map(b => [
        b.id, b.title, fmtDateTime(b.startTime), b.roomId ? roomName.get(b.roomId) ?? '' : '(virtual)',
        b.itRequirements.vcRequired ? 'Yes' : 'No', b.itRequirements.platform ?? '',
        b.itRequirements.avSetup ? 'Yes' : 'No', b.itRequirements.supportStandby ? 'Yes' : 'No',
        b.itRequirements.status, b.userName, b.itRequirements.notes ?? '',
      ])),
    services: mk('services', ['Request ID', 'Booking ID', 'Meeting', 'Category', 'Items', 'Quantity', 'Status', 'Requested', 'Handled by', 'Completed', 'Notes'],
      r.serviceRows.map(s => [
        s.id, s.bookingId, s.booking.title, s.category, s.items.join(', '), s.quantity, s.status,
        fmtDateTime(s.createdAt), s.handledByName ?? '', s.completedAt ? fmtDateTime(s.completedAt) : '', s.notes ?? '',
      ])),
    peak: mk('peak', ['Type', 'Slot', 'Bookings'], [
      ...r.hours.map(h => ['Hour', h.label, h.count] as Cell[]),
      ...r.weekdays.map(d => ['Weekday', d.day, d.count] as Cell[]),
    ]),
  };
}

// ── helpers ──────────────────────────────────────────────────────────────────
export const fileStem = (r: ReportData, what: string) => `roomly-${what}-${r.from}_to_${r.to}`;

export function download(filename: string, data: Blob) {
  const url = URL.createObjectURL(data);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/** Stops a cell that starts with = + - @ from being run as a formula when the file is opened in Excel. */
const safe = (c: Cell): Cell => (typeof c === 'string' && /^[=+\-@\t\r]/.test(c) ? `'${c}` : c);

export function toCsv(ds: Dataset): string {
  const esc = (c: Cell) => {
    const s = String(safe(c) ?? '');
    return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  return [ds.columns, ...ds.rows].map(row => row.map(esc).join(',')).join('\r\n');
}

export function exportCsv(ds: Dataset, r: ReportData) {
  // BOM so Excel reads UTF-8 names correctly
  download(`${fileStem(r, ds.id)}.csv`, new Blob(['﻿' + toCsv(ds)], { type: 'text/csv;charset=utf-8' }));
}

export function exportJson(sets: Record<DatasetId, Dataset>, r: ReportData) {
  const out = {
    generatedAt: new Date().toISOString(),
    period: { from: r.from, to: r.to },
    ...Object.fromEntries(Object.values(sets).map(ds => [ds.id, ds.rows.map(row => Object.fromEntries(ds.columns.map((c, i) => [c, row[i]])))])),
  };
  download(`${fileStem(r, 'report')}.json`, new Blob([JSON.stringify(out, null, 2)], { type: 'application/json' }));
}

// ── XLSX (hand-written, no spreadsheet library) ──────────────────────────────
const xmlEsc = (s: string) => s.replace(/[<>&"']/g, c => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;', "'": '&apos;' }[c]!)).replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '');
const colName = (i: number) => { let s = ''; for (let n = i + 1; n > 0; n = Math.floor((n - 1) / 26)) s = String.fromCharCode(65 + ((n - 1) % 26)) + s; return s; };

function sheetXml(ds: Dataset): string {
  const widths = ds.columns.map((c, i) => Math.min(48, Math.max(10, c.length + 2, ...ds.rows.slice(0, 200).map(r => String(r[i] ?? '').length + 2))));
  const cell = (v: Cell, r: number, c: number, style = 0) => {
    const ref = `${colName(c)}${r}`;
    if (typeof v === 'number' && Number.isFinite(v)) return `<c r="${ref}" s="${style}"><v>${v}</v></c>`;
    return `<c r="${ref}" t="inlineStr" s="${style}"><is><t xml:space="preserve">${xmlEsc(String(safe(v) ?? ''))}</t></is></c>`;
  };
  const rows = [
    `<row r="1">${ds.columns.map((h, c) => cell(h, 1, c, 1)).join('')}</row>`,
    ...ds.rows.map((row, i) => `<row r="${i + 2}">${row.map((v, c) => cell(v, i + 2, c)).join('')}</row>`),
  ].join('');
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">`
    + `<sheetViews><sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews>`
    + `<cols>${widths.map((w, i) => `<col min="${i + 1}" max="${i + 1}" width="${w}" customWidth="1"/>`).join('')}</cols>`
    + `<sheetData>${rows}</sheetData>`
    + (ds.rows.length ? `<autoFilter ref="A1:${colName(ds.columns.length - 1)}${ds.rows.length + 1}"/>` : '')
    + `</worksheet>`;
}

export async function exportXlsx(sets: Dataset[], r: ReportData, stem = 'workbook') {
  const { zipSync, strToU8 } = await import('fflate');
  const names = sets.map(s => s.title.replace(/[[\]:*?/\\&]/g, '').slice(0, 31));
  const files: Record<string, Uint8Array> = {
    '[Content_Types].xml': strToU8(`<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>${sets.map((_, i) => `<Override PartName="/xl/worksheets/sheet${i + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`).join('')}</Types>`),
    '_rels/.rels': strToU8(`<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>`),
    'xl/workbook.xml': strToU8(`<?xml version="1.0" encoding="UTF-8" standalone="yes"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets>${names.map((n, i) => `<sheet name="${xmlEsc(n)}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`).join('')}</sheets></workbook>`),
    'xl/_rels/workbook.xml.rels': strToU8(`<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${sets.map((_, i) => `<Relationship Id="rId${i + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`).join('')}<Relationship Id="rId${sets.length + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>`),
    'xl/styles.xml': strToU8(`<?xml version="1.0" encoding="UTF-8" standalone="yes"?><styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><fonts count="2"><font><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="11"/><color rgb="FFFFFFFF"/><name val="Calibri"/></font></fonts><fills count="3"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill><fill><patternFill patternType="solid"><fgColor rgb="FF4F46E5"/></patternFill></fill></fills><borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="2"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/><xf numFmtId="0" fontId="1" fillId="2" borderId="0" xfId="0" applyFont="1" applyFill="1"/></cellXfs></styleSheet>`),
  };
  sets.forEach((s, i) => { files[`xl/worksheets/sheet${i + 1}.xml`] = strToU8(sheetXml(s)); });
  const zipped = zipSync(files, { level: 6 });
  download(`${fileStem(r, stem)}.xlsx`, new Blob([zipped as BlobPart], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }));
}

// ── PDF (jsPDF drawn directly; no browser print dialog involved) ─────────────
// The built-in PDF fonts only cover Latin-1. Text in any other script (Arabic, Hindi, CJK, ...) is drawn with the
// browser's own fonts onto a canvas and placed in the PDF as an image, so names always come out readable.
const NON_LATIN = /[^\x09\x0a\x20-\x7e\xa0-\xff\u2018\u2019\u201c\u201d\u2013\u2014\u2026]/;
const RTL = /[\u0590-\u08ff\ufb1d-\ufdff\ufe70-\ufeff]/;
const PX_PER_MM = 12;
const FONT_STACK = '"Noto Sans", "Segoe UI", "Helvetica Neue", Arial, "Noto Sans Arabic", "Noto Sans Devanagari", "Noto Sans CJK SC", "Microsoft YaHei", "Nirmala UI", sans-serif';
const canvasOk = () => typeof document !== 'undefined';
const needsCanvas = (s: Cell) => canvasOk() && NON_LATIN.test(String(s ?? ''));
const canvasFont = (pt: number, bold: boolean) => `${bold ? 'bold ' : ''}${pt * 0.3528 * PX_PER_MM}px ${FONT_STACK}`;

/** Word-wraps with the browser's text metrics; very long words (and CJK, which has no spaces) break per character. */
function canvasLines(text: string, widthMm: number, pt: number, bold = false): string[] {
  const ctx = document.createElement('canvas').getContext('2d')!;
  ctx.font = canvasFont(pt, bold);
  const max = widthMm * PX_PER_MM;
  const out: string[] = [];
  for (const para of text.split(/\r?\n/)) {
    let line = '';
    for (const word of para.split(/(?<= )/)) {
      if (ctx.measureText(line + word).width <= max) { line += word; continue; }
      if (line) { out.push(line.trimEnd()); line = ''; }
      for (const ch of Array.from(word)) {
        if (ctx.measureText(line + ch).width > max && line) { out.push(line); line = ''; }
        line += ch;
      }
    }
    out.push(line.trimEnd());
  }
  return out;
}

function drawCanvasText(doc: Doc, lines: string[], x: number, y: number, widthMm: number, pt: number, color: [number, number, number], bold = false) {
  const lh = pt * 0.49;
  const canvas = document.createElement('canvas');
  canvas.width = Math.ceil(widthMm * PX_PER_MM);
  canvas.height = Math.ceil(lines.length * lh * PX_PER_MM);
  const ctx = canvas.getContext('2d')!;
  ctx.font = canvasFont(pt, bold);
  ctx.fillStyle = `rgb(${color.join(',')})`;
  ctx.textBaseline = 'alphabetic';
  lines.forEach((l, i) => {
    const rtl = RTL.test(l);
    ctx.direction = rtl ? 'rtl' : 'ltr';
    ctx.textAlign = rtl ? 'right' : 'left';
    ctx.fillText(l, rtl ? canvas.width : 0, (i + 0.78) * lh * PX_PER_MM);
  });
  doc.addImage(canvas.toDataURL('image/png'), 'PNG', x, y, canvas.width / PX_PER_MM, canvas.height / PX_PER_MM, undefined, 'FAST');
}

const pdfText = (s: Cell) => String(s ?? '').replace(/[‘’]/g, "'").replace(/[“”]/g, '"').replace(/[–—]/g, '-').replace(/…/g, '...').replace(/[^\x09\x0a\x20-\x7e\xa0-\xff]/g, '?');

type Doc = import('jspdf').jsPDF;
const INDIGO: [number, number, number] = [79, 70, 229];
const SLATE: [number, number, number] = [51, 65, 85];
const MUTED: [number, number, number] = [100, 116, 139];

class PdfWriter {
  y = 0;
  constructor(public doc: Doc, private title: string, private r: ReportData, private portal: string) {
    this.newPage(true);
  }
  get w() { return this.doc.internal.pageSize.getWidth(); }
  get h() { return this.doc.internal.pageSize.getHeight(); }
  get m() { return 12; }

  newPage(first = false) {
    if (!first) this.doc.addPage();
    const d = this.doc;
    d.setFillColor(...INDIGO); d.rect(0, 0, this.w, 18, 'F');
    d.setTextColor(255, 255, 255); d.setFont('helvetica', 'bold'); d.setFontSize(13);
    d.text(pdfText(this.title), this.m, 11.5);
    d.setFont('helvetica', 'normal'); d.setFontSize(8.5);
    d.text(pdfText(`${this.portal}  |  ${this.r.from} to ${this.r.to}`), this.w - this.m, 11.5, { align: 'right' });
    this.y = 26;
  }
  ensure(h: number) { if (this.y + h > this.h - 14) this.newPage(); }

  heading(text: string, sub?: string) {
    this.ensure(14);
    const d = this.doc;
    d.setTextColor(...SLATE); d.setFont('helvetica', 'bold'); d.setFontSize(11);
    d.text(pdfText(text), this.m, this.y);
    this.y += 1.5;
    d.setDrawColor(...INDIGO); d.setLineWidth(0.5); d.line(this.m, this.y, this.m + 12, this.y);
    this.y += 4.5;
    if (sub) { d.setFont('helvetica', 'normal'); d.setFontSize(8); d.setTextColor(...MUTED); d.text(pdfText(sub), this.m, this.y); this.y += 4.5; }
  }

  kpis(items: { label: string; value: string; sub?: string }[], perRow = 3) {
    const d = this.doc, gap = 3, bw = (this.w - this.m * 2 - gap * (perRow - 1)) / perRow, bh = 19;
    items.forEach((it, i) => {
      if (i % perRow === 0) this.ensure(bh + gap);
      const x = this.m + (i % perRow) * (bw + gap);
      d.setDrawColor(226, 232, 240); d.setFillColor(248, 250, 252); d.roundedRect(x, this.y, bw, bh, 1.5, 1.5, 'FD');
      d.setFont('helvetica', 'bold'); d.setFontSize(7); d.setTextColor(...MUTED); d.text(pdfText(it.label.toUpperCase()), x + 3, this.y + 5);
      d.setFontSize(15); d.setTextColor(15, 23, 42); d.text(pdfText(it.value), x + 3, this.y + 12.5);
      if (it.sub) { d.setFont('helvetica', 'normal'); d.setFontSize(7.5); d.setTextColor(...MUTED); d.text(pdfText(it.sub), x + 3, this.y + 16.5); }
      if (i % perRow === perRow - 1 || i === items.length - 1) this.y += bh + gap;
    });
    this.y += 2;
  }

  bars(rows: { name: string; value: number; label?: string }[], max?: number) {
    const d = this.doc, top = max ?? Math.max(1, ...rows.map(x => x.value)), labelW = 52, barW = this.w - this.m * 2 - labelW - 24;
    rows.forEach(row => {
      this.ensure(6.5);
      d.setFont('helvetica', 'normal'); d.setFontSize(8.5); d.setTextColor(...SLATE);
      if (needsCanvas(row.name)) drawCanvasText(d, canvasLines(row.name, labelW - 3, 8.5).slice(0, 1), this.m, this.y - 0.2, labelW - 3, 8.5, SLATE);
      else d.text(pdfText(row.name).slice(0, 32), this.m, this.y + 3);
      d.setFillColor(241, 245, 249); d.roundedRect(this.m + labelW, this.y, barW, 3.6, 1.8, 1.8, 'F');
      if (row.value > 0) { d.setFillColor(...INDIGO); d.roundedRect(this.m + labelW, this.y, Math.max(2, (row.value / top) * barW), 3.6, 1.8, 1.8, 'F'); }
      d.setFont('helvetica', 'bold'); d.text(pdfText(row.label ?? row.value), this.w - this.m, this.y + 3, { align: 'right' });
      this.y += 6.5;
    });
    this.y += 3;
  }

  table(columns: string[], rows: Cell[][], widths?: number[]) {
    const d = this.doc, avail = this.w - this.m * 2;
    const total = (widths ?? columns.map(() => 1)).reduce((a, b) => a + b, 0);
    const cw = (widths ?? columns.map(() => 1)).map(x => (x / total) * avail);
    const pad = 1.6, lh = 3.7;
    const header = () => {
      this.ensure(14);
      d.setFillColor(...INDIGO); d.rect(this.m, this.y, avail, 7, 'F');
      d.setFont('helvetica', 'bold'); d.setFontSize(7.5); d.setTextColor(255, 255, 255);
      let x = this.m; columns.forEach((c, i) => { d.text(pdfText(c), x + pad, this.y + 4.7); x += cw[i]; });
      this.y += 7;
    };
    header();
    if (!rows.length) { d.setFont('helvetica', 'italic'); d.setTextColor(...MUTED); d.text('No records in this period', this.m + pad, this.y + 5); this.y += 9; return; }
    d.setFont('helvetica', 'normal'); d.setFontSize(7.5);
    rows.forEach((row, ri) => {
      const canvasCell = row.map(c => needsCanvas(c));
      const lines = row.map((c, i) => (canvasCell[i]
        ? canvasLines(String(c), cw[i] - pad * 2, 7.5)
        : d.splitTextToSize(pdfText(c), cw[i] - pad * 2)).slice(0, 4) as string[]);
      const rh = Math.max(...lines.map(l => l.length)) * lh + 2.6;
      if (this.y + rh > this.h - 14) { this.newPage(); header(); d.setFont('helvetica', 'normal'); d.setFontSize(7.5); }
      if (ri % 2 === 1) { d.setFillColor(248, 250, 252); d.rect(this.m, this.y, avail, rh, 'F'); }
      d.setTextColor(...SLATE);
      let x = this.m;
      lines.forEach((l, i) => {
        if (canvasCell[i]) drawCanvasText(d, l, x + pad, this.y + 1.2, cw[i] - pad * 2, 7.5, SLATE);
        else d.text(l, x + pad, this.y + 4.1);
        x += cw[i];
      });
      this.y += rh;
    });
    this.y += 4;
  }

  footers() {
    const n = this.doc.getNumberOfPages();
    for (let i = 1; i <= n; i++) {
      this.doc.setPage(i);
      this.doc.setFont('helvetica', 'normal'); this.doc.setFontSize(7.5); this.doc.setTextColor(...MUTED);
      this.doc.text(pdfText(`Generated ${format(new Date(), 'dd MMM yyyy, HH:mm')}`), this.m, this.h - 7);
      this.doc.text(`Page ${i} of ${n}`, this.w - this.m, this.h - 7, { align: 'right' });
    }
  }
}

export async function exportPdfSummary(r: ReportData, sets: Record<DatasetId, Dataset>, portal: string) {
  const { jsPDF } = await import('jspdf');
  const w = new PdfWriter(new jsPDF({ unit: 'mm', format: 'a4', orientation: 'portrait' }), 'Reports & Analytics', r, portal);
  const k = r.kpis, p = r.previous;
  const sub = (a: number, b: number, extra = '') => `${extra}${extra ? '  ' : ''}${pct(delta(a, b))} vs previous period`;

  w.kpis([
    { label: 'Total bookings', value: String(k.total), sub: sub(k.total, p.total) },
    { label: 'Booked hours', value: `${k.bookedHours}h`, sub: sub(k.bookedHours, p.bookedHours) },
    { label: 'Cancellation rate', value: `${k.cancellationRate}%`, sub: `${k.cancelled} of ${k.total} cancelled` },
    { label: 'IT requests', value: String(k.itRequests), sub: `${k.itPending} pending` },
    { label: 'Service requests', value: String(k.serviceRequests), sub: `${k.serviceRequestsPending} pending` },
    { label: 'Avg. participants', value: String(k.avgParticipants), sub: 'per room booking' },
  ]);

  w.heading('Highlights');
  w.table(['Insight', 'Result'], [
    ['Busiest day', r.busiestDay ? `${r.busiestDay.day} (${r.busiestDay.count} bookings)` : 'No data'],
    ['Peak hour', r.peakHour ? `${r.peakHour.label} (${r.peakHour.count} bookings)` : 'No data'],
    ['Most used room', r.busiestRoom ? `${r.busiestRoom.name} (${r.busiestRoom.pct}% utilisation)` : 'No data'],
    ['Least used room', r.quietestRoom ? `${r.quietestRoom.name} (${r.quietestRoom.pct}% utilisation)` : 'No data'],
    ['Room requests awaiting approval', k.awaitingApproval],
  ], [1, 2]);

  w.heading('Room utilisation', `Share of ${r.hoursPerDay}h x ${r.workingDays} working day(s) booked per room`);
  w.bars(r.rooms.map(x => ({ name: x.name, value: x.pct, label: `${x.pct}%  (${x.hours}h, ${x.bookings})` })), 100);

  w.heading('Bookings by weekday');
  w.bars(r.weekdays.map(d => ({ name: d.day, value: d.count })));
  w.heading('Bookings by hour');
  w.bars(r.hours.map(h => ({ name: h.label, value: h.count })));

  if (r.departments.length) { w.heading('Departments'); w.bars(r.departments.map(d => ({ name: d.name, value: d.count }))); }
  if (r.companies.length) { w.heading('Companies'); w.bars(r.companies.map(d => ({ name: d.name, value: d.count }))); }
  if (r.topBookers.length) { w.heading('Top bookers'); w.bars(r.topBookers.map(d => ({ name: d.name, value: d.count }))); }

  w.heading('IT support', `${k.itRequests} request(s)`);
  w.table(['Status', 'Requests'], r.itStatus.length ? r.itStatus.map(s => [s.name, s.count]) : [['None', 0]]);
  w.heading('Administration services', `${k.serviceRequests} request(s)`);
  w.table(['Category / status', 'Requests'], [...r.serviceCategories.map(s => [s.name, s.count] as Cell[]), ...r.serviceStatus.map(s => [`Status: ${s.name}`, s.count] as Cell[])]);
  void sets;

  w.footers();
  w.doc.save(`${fileStem(r, 'summary')}.pdf`);
}

export async function exportPdfTable(ds: Dataset, r: ReportData, portal: string, columns?: { keep: string[]; widths: number[] }) {
  const { jsPDF } = await import('jspdf');
  const w = new PdfWriter(new jsPDF({ unit: 'mm', format: 'a4', orientation: 'landscape' }), ds.title, r, portal);
  const idx = columns ? columns.keep.map(c => ds.columns.indexOf(c)).filter(i => i >= 0) : ds.columns.map((_, i) => i);
  w.table(idx.map(i => ds.columns[i]), ds.rows.map(row => idx.map(i => row[i])), columns?.widths);
  w.footers();
  w.doc.save(`${fileStem(r, ds.id)}.pdf`);
}

export const BOOKING_PDF_COLUMNS = {
  keep: ['Date', 'Start', 'End', 'Title', 'Room', 'Booked by', 'Department', 'Participants', 'Status'],
  widths: [1.3, 0.8, 0.8, 3, 1.8, 1.8, 1.8, 1, 1.2],
};
