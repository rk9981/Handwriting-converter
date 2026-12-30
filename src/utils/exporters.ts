import * as XLSX from 'xlsx';
import JSZip from 'jszip';
import {
  AlignmentType,
  BorderStyle,
  Document as DocxDocument,
  Footer,
  Header,
  HeadingLevel,
  Packer,
  PageBreak,
  PageNumber,
  Paragraph,
  ShadingType,
  Table,
  TableCell,
  TableRow,
  TextRun,
  WidthType,
} from 'docx';
import type {
  ExtractedContent,
  ExtractedTable,
  FolderExportConfig,
  ScannedDocument,
} from '../types';
import { sanitizeFileName } from './imageUtils';
import { countCommas, computeWordStats, countWordsInLine } from './wordCount';

// ISO A4 dimensions in twips (210mm x 297mm)
const A4_WIDTH_TWIPS = 11906;
const A4_HEIGHT_TWIPS = 16838;
const A4_MARGIN_TWIPS = 960; // ~17mm clean print margins

function triggerDownload(blob: Blob, fileName: string) {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = fileName;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  window.setTimeout(() => URL.revokeObjectURL(url), 2500);
}

function parseCellValue(raw: string): string | number {
  const trimmed = raw.trim();
  if (!trimmed) return '';
  if (/^0\d+$/.test(trimmed)) return trimmed;
  const normalized = trimmed.replace(/,/g, '');
  if (/^-?\d+(\.\d+)?$/.test(normalized)) {
    const num = Number(normalized);
    if (Number.isFinite(num) && Math.abs(num) < 1e14) {
      return num;
    }
  }
  return raw;
}

function uniqueSheetName(name: string, used: Set<string>): string {
  const base =
    name
      .replace(/[\\/?*[\]:]/g, ' ')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 28) || 'Sheet';
  let candidate = base;
  let counter = 2;
  while (used.has(candidate.toLowerCase())) {
    const suffix = ` ${counter}`;
    candidate = `${base.slice(0, 31 - suffix.length)}${suffix}`;
    counter += 1;
  }
  used.add(candidate.toLowerCase());
  return candidate;
}

function getEffectiveText(content: ExtractedContent): string {
  if (content.rawText && content.rawText.trim()) return content.rawText;
  if (content.lineByLine && content.lineByLine.length > 0) {
    return content.lineByLine.map((l) => l.text).join('\n');
  }
  return content.paragraphs
    .map((p) => (p.heading ? `${p.heading}\n${p.text}` : p.text))
    .join('\n\n');
}

/**
 * Configure clean A4 page print margins and orientation on a SheetJS worksheet.
 */
function applyA4SheetLayout(
  ws: XLSX.WorkSheet,
  colWidths: number[],
  rowHeights: number[]
) {
  ws['!cols'] = colWidths.map((wch) => ({ wch }));
  ws['!rows'] = rowHeights.map((hpt) => ({ hpt }));
  ws['!margins'] = {
    left: 0.45,
    right: 0.45,
    top: 0.55,
    bottom: 0.55,
    header: 0.25,
    footer: 0.25,
  };
  const totalWidth = colWidths.reduce((a, b) => a + b, 0);
  // Set SheetJS print page setup for ISO A4 (paperSize 9)
  (ws as Record<string, unknown>)['!pageSetup'] = {
    paperSize: 9,
    orientation: totalWidth > 95 ? 'landscape' : 'portrait',
    fitToWidth: 1,
    fitToHeight: 0,
  };
}

function buildWorksheetFromTable(
  table: ExtractedTable
): XLSX.WorkSheet {
  const fullColCount = Math.max(
    table.headers.length,
    ...table.rows.map((r) => r.length),
    1
  );
  const aoa: (string | number)[][] = [];

  if (table.headers.length > 0) {
    aoa.push(table.headers);
  }
  for (const row of table.rows) {
    aoa.push(row.map((cell) => parseCellValue(cell)));
  }

  const ws = XLSX.utils.aoa_to_sheet(aoa);

  // Auto-calculate balanced A4 column widths
  const maxTotalBudget = fullColCount > 5 ? 115 : 88;
  const rawWidths: number[] = [];
  for (let c = 0; c < fullColCount; c++) {
    let maxLen = String(table.headers[c] ?? '').length;
    for (const row of table.rows) {
      maxLen = Math.max(maxLen, String(row[c] ?? '').length);
    }
    rawWidths.push(Math.min(Math.max(maxLen + 4, 12), 42));
  }
  const sumW = rawWidths.reduce((a, b) => a + b, 0);
  const scaledWidths =
    sumW > maxTotalBudget
      ? rawWidths.map((w) => Math.max(10, Math.floor((w / sumW) * maxTotalBudget)))
      : rawWidths;

  const rowHeights = aoa.map((_, idx) => (idx === 0 && table.headers.length > 0 ? 22 : 20));
  applyA4SheetLayout(ws, scaledWidths, rowHeights);
  return ws;
}

function getRowHeightForSize(size?: string): number {
  switch (size) {
    case 'xlarge':
      return 30;
    case 'large':
      return 25;
    case 'small':
      return 17;
    default:
      return 20;
  }
}

function getDocxHalfPointsForSize(size?: string): number {
  switch (size) {
    case 'xlarge':
      return 36; // 18pt
    case 'large':
      return 28; // 14pt
    case 'small':
      return 19; // 9.5pt
    default:
      return 22; // 11pt
  }
}

function getDocxAlignment(align?: string) {
  if (align === 'center') return AlignmentType.CENTER;
  if (align === 'right') return AlignmentType.RIGHT;
  return AlignmentType.LEFT;
}

function buildExactTextWorksheet(content: ExtractedContent): XLSX.WorkSheet {
  const structuredLines =
    content.lineByLine && content.lineByLine.length > 0
      ? content.lineByLine
      : getEffectiveText(content)
          .replace(/\r\n/g, '\n')
          .split('\n')
          .map((l) => l.trim())
          .filter(Boolean)
          .map((text, idx) => ({
            lineNumber: idx + 1,
            text,
            wordCount: countWordsInLine(text),
            commaCount: countCommas(text),
            cells: [text],
            size: 'normal' as const,
            bold: false,
            align: 'left' as const,
          }));

  if (structuredLines.length === 0) {
    const emptyWs = XLSX.utils.aoa_to_sheet([['']]);
    applyA4SheetLayout(emptyWs, [88], [20]);
    return emptyWs;
  }

  // Determine max column count across all lines (line-wise + column-wise layout)
  const maxCols = Math.max(
    1,
    ...structuredLines.map((line) =>
      Array.isArray(line.cells) && line.cells.length > 1 ? line.cells.length : 1
    )
  );

  // ONLY the exact written words, spellings, commas, and columns — zero extra clutter
  const aoa: (string | number)[][] = structuredLines.map((line) => {
    const rowCells =
      Array.isArray(line.cells) && line.cells.length > 1 ? line.cells : [line.text];
    const padded = rowCells.map((cell) => (maxCols > 1 ? parseCellValue(cell) : cell));
    while (padded.length < maxCols) padded.push('');
    return padded;
  });

  const ws = XLSX.utils.aoa_to_sheet(aoa);

  // Merge single-column lines cleanly across all columns when the page mixes headings + columns
  const merges: XLSX.Range[] = [];
  if (maxCols > 1) {
    structuredLines.forEach((line, rIdx) => {
      const isSingle = !Array.isArray(line.cells) || line.cells.length <= 1;
      if (isSingle) {
        merges.push({ s: { r: rIdx, c: 0 }, e: { r: rIdx, c: maxCols - 1 } });
      }
    });
    if (merges.length > 0) {
      ws['!merges'] = merges;
    }
  }

  // Auto-calculate balanced A4 column widths
  const maxBudget = maxCols > 5 ? 115 : 88;
  const rawWidths: number[] = [];
  for (let c = 0; c < maxCols; c++) {
    let maxLen = 6;
    structuredLines.forEach((line) => {
      const isMulti = Array.isArray(line.cells) && line.cells.length > 1;
      if (maxCols > 1 && !isMulti) return;
      const val = isMulti ? line.cells![c] ?? '' : line.text;
      maxLen = Math.max(maxLen, val.length);
    });
    rawWidths.push(Math.min(Math.max(maxLen + 4, maxCols === 1 ? 88 : 10), maxCols === 1 ? 92 : 44));
  }
  const sumW = rawWidths.reduce((a, b) => a + b, 0);
  const colWidths =
    sumW > maxBudget
      ? rawWidths.map((w) => Math.max(9, Math.floor((w / sumW) * maxBudget)))
      : rawWidths;

  const rowHeights = structuredLines.map((line) => {
    const baseH = getRowHeightForSize(line.size);
    const maxLen = Math.max(
      line.text.length,
      ...(Array.isArray(line.cells) ? line.cells.map((c) => c.length) : [0])
    );
    const wrapLines = maxLen > 78 ? Math.ceil(maxLen / 74) : 1;
    return Math.min(110, Math.max(baseH, wrapLines * (baseH - 2)));
  });

  applyA4SheetLayout(ws, colWidths, rowHeights);
  return ws;
}

export function buildExcelBlob(content: ExtractedContent): Blob {
  const wb = XLSX.utils.book_new();
  const used = new Set<string>();

  if (content.tables.length > 0) {
    for (const table of content.tables) {
      const sheetName = uniqueSheetName(table.sheetName || 'Data', used);
      XLSX.utils.book_append_sheet(wb, buildWorksheetFromTable(table), sheetName);
    }
    XLSX.utils.book_append_sheet(
      wb,
      buildExactTextWorksheet(content),
      uniqueSheetName('Text', used)
    );
  } else {
    XLSX.utils.book_append_sheet(
      wb,
      buildExactTextWorksheet(content),
      uniqueSheetName('Sheet1', used)
    );
  }

  const arrayBuffer = XLSX.write(wb, { bookType: 'xlsx', type: 'array' }) as ArrayBuffer;
  return new Blob([arrayBuffer], {
    type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  });
}

export function buildCombinedExcelBlob(docs: ScannedDocument[]): Blob {
  const wb = XLSX.utils.book_new();
  const used = new Set<string>();

  docs.forEach((doc, idx) => {
    if (!doc.data) return;
    const prefix = `P${idx + 1}`;
    if (doc.data.tables.length > 0) {
      doc.data.tables.forEach((table) => {
        XLSX.utils.book_append_sheet(
          wb,
          buildWorksheetFromTable(table),
          uniqueSheetName(`${prefix} ${table.sheetName || 'Table'}`, used)
        );
      });
    } else {
      XLSX.utils.book_append_sheet(
        wb,
        buildExactTextWorksheet(doc.data),
        uniqueSheetName(`${prefix}`, used)
      );
    }
  });

  const arrayBuffer = XLSX.write(wb, { bookType: 'xlsx', type: 'array' }) as ArrayBuffer;
  return new Blob([arrayBuffer], {
    type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  });
}

function createStyledBorder(color = '94A3B8') {
  return {
    style: BorderStyle.SINGLE,
    size: 4,
    color,
  };
}

function createDocxSectionsForDocument(
  content: ExtractedContent
): (Paragraph | Table)[] {
  const children: (Paragraph | Table)[] = [];
  const fullText = getEffectiveText(content);

  // If the handwritten page has structured tables, print only those clean tables verbatim
  if (content.tables.length > 0) {
    for (const table of content.tables) {
      const colCount = Math.max(table.headers.length, ...table.rows.map((r) => r.length), 1);
      const colWidthPercent = Math.floor(100 / colCount);
      const border = createStyledBorder('64748B');
      const rows: TableRow[] = [];

      if (table.headers.length > 0) {
        rows.push(
          new TableRow({
            tableHeader: true,
            children: Array.from({ length: colCount }).map(
              (_, idx) =>
                new TableCell({
                  width: { size: colWidthPercent, type: WidthType.PERCENTAGE },
                  margins: { top: 80, bottom: 80, left: 100, right: 100 },
                  borders: { top: border, bottom: border, left: border, right: border },
                  children: [
                    new Paragraph({
                      children: [
                        new TextRun({
                          text: table.headers[idx] ?? '',
                          bold: true,
                          size: 20,
                          color: '0F172A',
                        }),
                      ],
                    }),
                  ],
                })
            ),
          })
        );
      }

      table.rows.forEach((row) => {
        rows.push(
          new TableRow({
            children: Array.from({ length: colCount }).map((_, idx) => {
              const value = row[idx] ?? '';
              const isNumeric = /^[\d,.-]+$/.test(value.trim()) && value.trim().length > 0;
              return new TableCell({
                width: { size: colWidthPercent, type: WidthType.PERCENTAGE },
                margins: { top: 65, bottom: 65, left: 100, right: 100 },
                borders: { top: border, bottom: border, left: border, right: border },
                children: [
                  new Paragraph({
                    alignment: isNumeric ? AlignmentType.RIGHT : AlignmentType.LEFT,
                    children: [new TextRun({ text: value, size: 20, color: '0F172A' })],
                  }),
                ],
              });
            }),
          })
        );
      });

      children.push(
        new Table({
          width: { size: 100, type: WidthType.PERCENTAGE },
          rows,
        })
      );
      children.push(new Paragraph({ spacing: { after: 160 } }));
    }
    return children;
  }

  // Otherwise print line-wise, column-wise, and in matching relative text size/bold/alignment on A4
  const structuredLines =
    content.lineByLine && content.lineByLine.length > 0
      ? content.lineByLine
      : fullText
          .replace(/\r\n/g, '\n')
          .split('\n')
          .map((l) => l.trim())
          .filter((l) => l.length > 0)
          .map((text, idx) => ({
            lineNumber: idx + 1,
            text,
            wordCount: countWordsInLine(text),
            commaCount: countCommas(text),
            cells: [text],
            size: 'normal' as const,
            bold: false,
            align: 'left' as const,
          }));

  if (structuredLines.length === 0) {
    children.push(new Paragraph({ children: [new TextRun({ text: '', size: 22 })] }));
    return children;
  }

  const noBorder = { style: BorderStyle.NONE, size: 0, color: 'FFFFFF' };
  const fontFace = {
    ascii: 'Calibri',
    hAnsi: 'Calibri',
    cs: 'Noto Sans Devanagari',
    eastAsia: 'Noto Sans Devanagari',
  };

  let idx = 0;
  while (idx < structuredLines.length) {
    const line = structuredLines[idx];
    const isMultiCol = Array.isArray(line.cells) && line.cells.length > 1;

    if (!isMultiCol) {
      const sizePt = getDocxHalfPointsForSize(line.size);
      children.push(
        new Paragraph({
          alignment: getDocxAlignment(line.align),
          spacing: {
            before: line.size === 'xlarge' || line.size === 'large' ? 80 : 0,
            after: line.size === 'xlarge' ? 140 : line.size === 'large' ? 100 : 80,
            line: Math.round(sizePt * 14),
          },
          children: [
            new TextRun({
              text: line.text,
              size: sizePt,
              bold: Boolean(line.bold),
              color: '0F172A',
              font: fontFace,
            }),
          ],
        })
      );
      idx += 1;
      continue;
    }

    // Group consecutive multi-column lines with the same column count so they align vertically
    const colCount = line.cells!.length;
    const group = [];
    while (
      idx < structuredLines.length &&
      Array.isArray(structuredLines[idx].cells) &&
      structuredLines[idx].cells!.length === colCount
    ) {
      group.push(structuredLines[idx]);
      idx += 1;
    }

    const colWidthPercent = Math.floor(100 / colCount);
    const rows = group.map(
      (rowLine) =>
        new TableRow({
          children: rowLine.cells!.map((cellVal, cIdx) => {
            const trimmed = cellVal.trim();
            const isNum = /^[\d,.-]+$/.test(trimmed) && trimmed.length > 0 && cIdx > 0;
            const sizePt = getDocxHalfPointsForSize(rowLine.size);
            return new TableCell({
              width: { size: colWidthPercent, type: WidthType.PERCENTAGE },
              borders: { top: noBorder, bottom: noBorder, left: noBorder, right: noBorder },
              margins: { top: 45, bottom: 45, left: 60, right: 60 },
              children: [
                new Paragraph({
                  alignment: isNum ? AlignmentType.RIGHT : getDocxAlignment(rowLine.align),
                  children: [
                    new TextRun({
                      text: cellVal,
                      size: sizePt,
                      bold: Boolean(rowLine.bold),
                      color: '0F172A',
                      font: fontFace,
                    }),
                  ],
                }),
              ],
            });
          }),
        })
    );

    children.push(
      new Table({
        width: { size: 100, type: WidthType.PERCENTAGE },
        rows,
      })
    );
    children.push(new Paragraph({ spacing: { after: 80 } }));
  }

  return children;
}

function createA4SectionProperties() {
  return {
    properties: {
      page: {
        size: {
          width: A4_WIDTH_TWIPS,
          height: A4_HEIGHT_TWIPS,
        },
        margin: {
          top: A4_MARGIN_TWIPS,
          bottom: A4_MARGIN_TWIPS,
          left: A4_MARGIN_TWIPS,
          right: A4_MARGIN_TWIPS,
        },
      },
    },
  };
}

export async function buildWordBlob(
  content: ExtractedContent,
  _fileName?: string
): Promise<Blob> {
  const doc = new DocxDocument({
    sections: [
      {
        ...createA4SectionProperties(),
        children: createDocxSectionsForDocument(content),
      },
    ],
  });
  return Packer.toBlob(doc);
}

export async function buildCombinedWordBlob(docs: ScannedDocument[]): Promise<Blob> {
  const children: (Paragraph | Table)[] = [];
  docs.forEach((doc, idx) => {
    if (!doc.data) return;
    if (idx > 0) {
      children.push(new Paragraph({ children: [new PageBreak()] }));
    }
    children.push(...createDocxSectionsForDocument(doc.data));
  });
  const combined = new DocxDocument({
    sections: [
      {
        ...createA4SectionProperties(),
        children,
      },
    ],
  });
  return Packer.toBlob(combined);
}

function escapeCsvCell(value: string): string {
  if (/[",\n\r]/.test(value)) {
    return `"${value.replace(/"/g, '""')}"`;
  }
  return value;
}

export function buildCsvString(table: ExtractedTable): string {
  const lines: string[] = [];
  if (table.headers.length > 0) {
    lines.push(table.headers.map(escapeCsvCell).join(','));
  }
  for (const row of table.rows) {
    lines.push(row.map(escapeCsvCell).join(','));
  }
  return `\uFEFF${lines.join('\r\n')}`;
}

export function downloadExcel(content: ExtractedContent) {
  const blob = buildExcelBlob(content);
  triggerDownload(blob, `${sanitizeFileName(content.title)}_A4.xlsx`);
}

export async function downloadWord(content: ExtractedContent, fileName: string) {
  const blob = await buildWordBlob(content, fileName);
  triggerDownload(blob, `${sanitizeFileName(content.title)}_A4.docx`);
}

export function downloadCsv(table: ExtractedTable, title: string) {
  const csv = buildCsvString(table);
  const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
  triggerDownload(
    blob,
    `${sanitizeFileName(title)}_${sanitizeFileName(table.sheetName)}.csv`
  );
}

export function buildFolderTreePreview(
  docs: ScannedDocument[],
  config: FolderExportConfig
): string[] {
  const readyDocs = docs.filter((d) => d.status === 'done' && d.data);
  const root = sanitizeFileName(config.folderName || 'Handwriting_A4');
  const lines: string[] = [`${root}/`];

  const includeExcel = config.format === 'excel' || config.format === 'both';
  const includeWord = config.format === 'word' || config.format === 'both';

  if (config.combineFiles) {
    if (includeExcel) lines.push(`  All_Pages_A4.xlsx`);
    if (includeWord) lines.push(`  All_Pages_A4.docx`);
    return lines;
  }

  readyDocs.forEach((doc, i) => {
    const base = `${String(i + 1).padStart(2, '0')}_${sanitizeFileName(doc.data!.title)}_A4`;
    if (includeExcel) lines.push(`  ${base}.xlsx`);
    if (includeWord) lines.push(`  ${base}.docx`);
  });

  return lines;
}

export async function downloadExportFolder(
  docs: ScannedDocument[],
  config: FolderExportConfig
): Promise<void> {
  const readyDocs = docs.filter((d) => d.status === 'done' && d.data);
  if (readyDocs.length === 0) return;

  const zip = new JSZip();
  const rootName = sanitizeFileName(config.folderName || 'Handwriting_A4');
  const root = zip.folder(rootName)!;

  const includeExcel = config.format === 'excel' || config.format === 'both';
  const includeWord = config.format === 'word' || config.format === 'both';

  if (config.combineFiles) {
    if (includeExcel) {
      root.file('All_Pages_A4.xlsx', buildCombinedExcelBlob(readyDocs));
    }
    if (includeWord) {
      root.file('All_Pages_A4.docx', await buildCombinedWordBlob(readyDocs));
    }
  } else {
    for (let idx = 0; idx < readyDocs.length; idx++) {
      const doc = readyDocs[idx];
      const base = `${String(idx + 1).padStart(2, '0')}_${sanitizeFileName(doc.data!.title)}_A4`;
      if (includeExcel) {
        root.file(`${base}.xlsx`, buildExcelBlob(doc.data!));
      }
      if (includeWord) {
        root.file(`${base}.docx`, await buildWordBlob(doc.data!, doc.fileName));
      }
    }
  }

  const zipBlob = await zip.generateAsync({ type: 'blob' });
  triggerDownload(zipBlob, `${rootName}.zip`);
}
