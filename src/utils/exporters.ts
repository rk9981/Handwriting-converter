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
  table: ExtractedTable,
  title: string,
  language: string
): XLSX.WorkSheet {
  const fullColCount = Math.max(
    table.headers.length,
    ...table.rows.map((r) => r.length),
    2
  );
  const aoa: (string | number)[][] = [];
  const dateStr = new Date().toLocaleDateString();

  // Neat A4 document heading rows
  aoa.push([title]);
  aoa.push([`${table.sheetName}  |  Language: ${language}  |  Date: ${dateStr}  |  Layout: A4`]);
  aoa.push([]);

  if (table.headers.length > 0) {
    aoa.push(table.headers);
  }
  for (const row of table.rows) {
    aoa.push(row.map((cell) => parseCellValue(cell)));
  }

  const ws = XLSX.utils.aoa_to_sheet(aoa);
  ws['!merges'] = [
    { s: { r: 0, c: 0 }, e: { r: 0, c: fullColCount - 1 } },
    { s: { r: 1, c: 0 }, e: { r: 1, c: fullColCount - 1 } },
  ];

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

  const rowHeights = aoa.map((_, idx) => {
    if (idx === 0) return 28;
    if (idx === 1) return 20;
    if (idx === 2) return 10;
    if (idx === 3) return 24;
    return 20;
  });

  applyA4SheetLayout(ws, scaledWidths, rowHeights);
  return ws;
}

function buildLineByLineWorksheet(content: ExtractedContent): XLSX.WorkSheet {
  const text = getEffectiveText(content);
  const lines = text
    .replace(/\r\n/g, '\n')
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l.length > 0);
  const stats = computeWordStats(text);
  const dateStr = new Date().toLocaleDateString();

  const aoa: (string | number)[][] = [
    [content.title],
    [
      `Language: ${content.detectedLanguage}  |  Lines: ${stats.totalLines}  |  Total Words: ${stats.totalWords}  |  Commas: ${stats.totalCommas}  |  Date: ${dateStr}  |  A4`,
    ],
    [],
    ['Line #', 'Exact Text (Every Word, Spelling & Comma Kept)', 'Words', 'Commas'],
  ];

  lines.forEach((line, idx) => {
    aoa.push([idx + 1, line, countWordsInLine(line), countCommas(line)]);
  });
  aoa.push(['', 'TOTAL (WITH REPEATS & COMMAS)', stats.totalWords, stats.totalCommas]);

  const ws = XLSX.utils.aoa_to_sheet(aoa);
  ws['!merges'] = [
    { s: { r: 0, c: 0 }, e: { r: 0, c: 3 } },
    { s: { r: 1, c: 0 }, e: { r: 1, c: 3 } },
  ];

  const rowHeights = aoa.map((row, idx) => {
    if (idx === 0) return 28;
    if (idx === 1) return 20;
    if (idx === 2) return 10;
    if (idx === 3) return 24;
    const len = String(row[1] ?? '').length;
    return len > 68 ? Math.min(84, Math.ceil(len / 64) * 18) : 21;
  });

  applyA4SheetLayout(ws, [8, 62, 10, 10], rowHeights);
  return ws;
}

function buildWordCountWorksheet(content: ExtractedContent): XLSX.WorkSheet {
  const text = getEffectiveText(content);
  const stats = computeWordStats(text);

  const aoa: (string | number)[][] = [
    [`${content.title} — Word Count Report`],
    [
      `Total Lines: ${stats.totalLines}  |  Total Words: ${stats.totalWords}  |  Unique Words: ${stats.uniqueWords}  |  Repeated Words: ${stats.repeatedWords.length}`,
    ],
    [],
    ['S. No.', 'Word', 'Repeat Count'],
  ];

  stats.allFrequencies.forEach((item, idx) => {
    aoa.push([idx + 1, item.word, item.count]);
  });

  const ws = XLSX.utils.aoa_to_sheet(aoa);
  ws['!merges'] = [
    { s: { r: 0, c: 0 }, e: { r: 0, c: 2 } },
    { s: { r: 1, c: 0 }, e: { r: 1, c: 2 } },
  ];

  const rowHeights = aoa.map((_, idx) => {
    if (idx === 0) return 28;
    if (idx === 1) return 20;
    if (idx === 2) return 10;
    if (idx === 3) return 24;
    return 20;
  });

  applyA4SheetLayout(ws, [10, 56, 18], rowHeights);
  return ws;
}

export function buildExcelBlob(content: ExtractedContent): Blob {
  const wb = XLSX.utils.book_new();
  const used = new Set<string>();

  if (content.tables.length > 0) {
    for (const table of content.tables) {
      const sheetName = uniqueSheetName(table.sheetName || 'Data', used);
      XLSX.utils.book_append_sheet(
        wb,
        buildWorksheetFromTable(table, content.title, content.detectedLanguage),
        sheetName
      );
    }
  }

  XLSX.utils.book_append_sheet(
    wb,
    buildLineByLineWorksheet(content),
    uniqueSheetName('Every Line', used)
  );
  XLSX.utils.book_append_sheet(
    wb,
    buildWordCountWorksheet(content),
    uniqueSheetName('Word Count', used)
  );

  const arrayBuffer = XLSX.write(wb, { bookType: 'xlsx', type: 'array' }) as ArrayBuffer;
  return new Blob([arrayBuffer], {
    type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  });
}

export function buildCombinedExcelBlob(docs: ScannedDocument[]): Blob {
  const wb = XLSX.utils.book_new();
  const used = new Set<string>();

  const summaryRows: (string | number)[][] = [
    ['Handwriting Converter — Combined A4 Workbook'],
    [`Total Pages: ${docs.filter((d) => d.data).length}  |  Generated: ${new Date().toLocaleDateString()}`],
    [],
    ['Page #', 'Document Title', 'Language', 'Total Lines', 'Total Words'],
  ];

  let grandLines = 0;
  let grandWords = 0;
  docs.forEach((doc, idx) => {
    if (!doc.data) return;
    const stats = computeWordStats(getEffectiveText(doc.data));
    grandLines += stats.totalLines;
    grandWords += stats.totalWords;
    summaryRows.push([
      idx + 1,
      doc.data.title,
      doc.data.detectedLanguage,
      stats.totalLines,
      stats.totalWords,
    ]);
  });
  summaryRows.push(['', 'TOTAL', '', grandLines, grandWords]);

  const summaryWs = XLSX.utils.aoa_to_sheet(summaryRows);
  summaryWs['!merges'] = [
    { s: { r: 0, c: 0 }, e: { r: 0, c: 4 } },
    { s: { r: 1, c: 0 }, e: { r: 1, c: 4 } },
  ];
  applyA4SheetLayout(
    summaryWs,
    [10, 36, 18, 12, 14],
    summaryRows.map((_, i) => (i === 0 ? 28 : i === 3 ? 24 : 20))
  );
  XLSX.utils.book_append_sheet(wb, summaryWs, uniqueSheetName('Summary', used));

  docs.forEach((doc, idx) => {
    if (!doc.data) return;
    const prefix = `P${idx + 1}`;
    if (doc.data.tables.length > 0) {
      doc.data.tables.forEach((table) => {
        XLSX.utils.book_append_sheet(
          wb,
          buildWorksheetFromTable(table, doc.data!.title, doc.data!.detectedLanguage),
          uniqueSheetName(`${prefix} ${table.sheetName || 'Table'}`, used)
        );
      });
    }
    XLSX.utils.book_append_sheet(
      wb,
      buildLineByLineWorksheet(doc.data),
      uniqueSheetName(`${prefix} Lines`, used)
    );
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
  content: ExtractedContent,
  fileName: string
): (Paragraph | Table)[] {
  const children: (Paragraph | Table)[] = [];
  const fullText = getEffectiveText(content);
  const stats = computeWordStats(fullText);

  // Colored A4 Title Banner
  children.push(
    new Table({
      width: { size: 100, type: WidthType.PERCENTAGE },
      rows: [
        new TableRow({
          children: [
            new TableCell({
              shading: { type: ShadingType.CLEAR, color: 'auto', fill: '1E40AF' },
              margins: { top: 140, bottom: 140, left: 180, right: 180 },
              borders: {
                top: createStyledBorder('1E40AF'),
                bottom: createStyledBorder('1E40AF'),
                left: createStyledBorder('1E40AF'),
                right: createStyledBorder('1E40AF'),
              },
              children: [
                new Paragraph({
                  children: [
                    new TextRun({
                      text: content.title,
                      bold: true,
                      size: 32,
                      color: 'FFFFFF',
                    }),
                  ],
                }),
                new Paragraph({
                  spacing: { before: 40 },
                  children: [
                    new TextRun({
                      text: `${fileName}  ·  ${content.detectedLanguage}  ·  A4 Size`,
                      size: 18,
                      color: 'DBEAFE',
                    }),
                  ],
                }),
              ],
            }),
          ],
        }),
      ],
    })
  );

  children.push(new Paragraph({ spacing: { after: 120 } }));

  // Neat 4-column A4 Summary Strip
  const summaryCells = [
    { label: 'Total Lines', value: String(stats.totalLines), fill: 'EEF2FF', color: '3730A3' },
    { label: 'Total Words', value: String(stats.totalWords), fill: 'FFFBEB', color: '9A3412' },
    { label: 'Unique Words', value: String(stats.uniqueWords), fill: 'F0FDFA', color: '0F766E' },
    { label: 'Repeated Words', value: String(stats.repeatedWords.length), fill: 'F5F3FF', color: '6D28D9' },
  ];

  children.push(
    new Table({
      width: { size: 100, type: WidthType.PERCENTAGE },
      rows: [
        new TableRow({
          children: summaryCells.map(
            (cell) =>
              new TableCell({
                width: { size: 25, type: WidthType.PERCENTAGE },
                shading: { type: ShadingType.CLEAR, color: 'auto', fill: cell.fill },
                margins: { top: 80, bottom: 80, left: 100, right: 100 },
                borders: {
                  top: createStyledBorder(cell.color),
                  bottom: createStyledBorder(cell.color),
                  left: createStyledBorder(cell.color),
                  right: createStyledBorder(cell.color),
                },
                children: [
                  new Paragraph({
                    alignment: AlignmentType.CENTER,
                    children: [
                      new TextRun({ text: cell.label, bold: true, size: 17, color: cell.color }),
                    ],
                  }),
                  new Paragraph({
                    alignment: AlignmentType.CENTER,
                    children: [
                      new TextRun({ text: cell.value, bold: true, size: 26, color: cell.color }),
                    ],
                  }),
                ],
              })
          ),
        }),
      ],
    })
  );

  // Exact Line-by-Line Table (fits A4 width cleanly)
  const lines = fullText
    .replace(/\r\n/g, '\n')
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l.length > 0);

  if (lines.length > 0) {
    children.push(
      new Paragraph({
        text: 'Line-by-Line Exact Transcription',
        heading: HeadingLevel.HEADING_2,
        spacing: { before: 220, after: 100 },
      })
    );

    const border = createStyledBorder('94A3B8');
    const lineRows: TableRow[] = [
      new TableRow({
        tableHeader: true,
        children: [
          { text: 'Line', width: 9, align: AlignmentType.CENTER },
          { text: 'Exact Text (Every Spelling & Comma Kept)', width: 69, align: AlignmentType.LEFT },
          { text: 'Words', width: 11, align: AlignmentType.RIGHT },
          { text: 'Commas', width: 11, align: AlignmentType.RIGHT },
        ].map(
          (h) =>
            new TableCell({
              width: { size: h.width, type: WidthType.PERCENTAGE },
              shading: { type: ShadingType.CLEAR, color: 'auto', fill: '1E40AF' },
              margins: { top: 80, bottom: 80, left: 85, right: 85 },
              borders: { top: border, bottom: border, left: border, right: border },
              children: [
                new Paragraph({
                  alignment: h.align,
                  children: [new TextRun({ text: h.text, bold: true, size: 18, color: 'FFFFFF' })],
                }),
              ],
            })
        ),
      }),
      ...lines.map(
        (line, idx) =>
          new TableRow({
            children: [
              new TableCell({
                width: { size: 9, type: WidthType.PERCENTAGE },
                shading:
                  idx % 2 === 1
                    ? { type: ShadingType.CLEAR, color: 'auto', fill: 'F8FAFC' }
                    : undefined,
                margins: { top: 65, bottom: 65, left: 70, right: 70 },
                borders: { top: border, bottom: border, left: border, right: border },
                children: [
                  new Paragraph({
                    alignment: AlignmentType.CENTER,
                    children: [new TextRun({ text: String(idx + 1), size: 19, color: '3730A3' })],
                  }),
                ],
              }),
              new TableCell({
                width: { size: 69, type: WidthType.PERCENTAGE },
                shading:
                  idx % 2 === 1
                    ? { type: ShadingType.CLEAR, color: 'auto', fill: 'F8FAFC' }
                    : undefined,
                margins: { top: 65, bottom: 65, left: 95, right: 95 },
                borders: { top: border, bottom: border, left: border, right: border },
                children: [
                  new Paragraph({
                    children: [new TextRun({ text: line, size: 20, color: '0F172A' })],
                  }),
                ],
              }),
              new TableCell({
                width: { size: 11, type: WidthType.PERCENTAGE },
                shading:
                  idx % 2 === 1
                    ? { type: ShadingType.CLEAR, color: 'auto', fill: 'F8FAFC' }
                    : undefined,
                margins: { top: 65, bottom: 65, left: 70, right: 70 },
                borders: { top: border, bottom: border, left: border, right: border },
                children: [
                  new Paragraph({
                    alignment: AlignmentType.RIGHT,
                    children: [
                      new TextRun({
                        text: String(countWordsInLine(line)),
                        bold: true,
                        size: 19,
                        color: '9A3412',
                      }),
                    ],
                  }),
                ],
              }),
              new TableCell({
                width: { size: 11, type: WidthType.PERCENTAGE },
                shading:
                  idx % 2 === 1
                    ? { type: ShadingType.CLEAR, color: 'auto', fill: 'F8FAFC' }
                    : undefined,
                margins: { top: 65, bottom: 65, left: 70, right: 70 },
                borders: { top: border, bottom: border, left: border, right: border },
                children: [
                  new Paragraph({
                    alignment: AlignmentType.RIGHT,
                    children: [
                      new TextRun({
                        text: String(countCommas(line)),
                        bold: true,
                        size: 19,
                        color: 'BE123C',
                      }),
                    ],
                  }),
                ],
              }),
            ],
          })
      ),
    ];

    children.push(
      new Table({
        width: { size: 100, type: WidthType.PERCENTAGE },
        rows: lineRows,
      })
    );
  }

  // Structured Data Tables (if present)
  for (const table of content.tables) {
    children.push(
      new Paragraph({
        text: table.sheetName || 'Data Table',
        heading: HeadingLevel.HEADING_2,
        spacing: { before: 240, after: 100 },
      })
    );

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
                shading: { type: ShadingType.CLEAR, color: 'auto', fill: '047857' },
                margins: { top: 80, bottom: 80, left: 100, right: 100 },
                borders: { top: border, bottom: border, left: border, right: border },
                children: [
                  new Paragraph({
                    children: [
                      new TextRun({
                        text: table.headers[idx] ?? '',
                        bold: true,
                        size: 19,
                        color: 'FFFFFF',
                      }),
                    ],
                  }),
                ],
              })
          ),
        })
      );
    }

    table.rows.forEach((row, rIdx) => {
      rows.push(
        new TableRow({
          children: Array.from({ length: colCount }).map((_, idx) => {
            const value = row[idx] ?? '';
            const isNumeric = /^[\d,.-]+$/.test(value.trim()) && value.trim().length > 0;
            return new TableCell({
              width: { size: colWidthPercent, type: WidthType.PERCENTAGE },
              shading:
                rIdx % 2 === 1
                  ? { type: ShadingType.CLEAR, color: 'auto', fill: 'F0FDF4' }
                  : undefined,
              margins: { top: 65, bottom: 65, left: 100, right: 100 },
              borders: { top: border, bottom: border, left: border, right: border },
              children: [
                new Paragraph({
                  alignment: isNumeric ? AlignmentType.RIGHT : AlignmentType.LEFT,
                  children: [new TextRun({ text: value, size: 19, color: '0F172A' })],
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
  }

  // Repeated Words Breakdown Table
  if (stats.repeatedWords.length > 0) {
    children.push(
      new Paragraph({
        text: `Repeated Words Count (${stats.totalWords} Total Words)`,
        heading: HeadingLevel.HEADING_2,
        spacing: { before: 240, after: 100 },
      })
    );
    const border = createStyledBorder('D97706');
    const freqRows: TableRow[] = [
      new TableRow({
        tableHeader: true,
        children: ['Word', 'Times Repeated'].map(
          (heading, i) =>
            new TableCell({
              width: { size: i === 0 ? 72 : 28, type: WidthType.PERCENTAGE },
              shading: { type: ShadingType.CLEAR, color: 'auto', fill: 'B45309' },
              margins: { top: 75, bottom: 75, left: 100, right: 100 },
              borders: { top: border, bottom: border, left: border, right: border },
              children: [
                new Paragraph({
                  alignment: i === 1 ? AlignmentType.RIGHT : AlignmentType.LEFT,
                  children: [new TextRun({ text: heading, bold: true, size: 19, color: 'FFFFFF' })],
                }),
              ],
            })
        ),
      }),
      ...stats.repeatedWords.map(
        (item, idx) =>
          new TableRow({
            children: [
              new TableCell({
                width: { size: 72, type: WidthType.PERCENTAGE },
                shading:
                  idx % 2 === 1
                    ? { type: ShadingType.CLEAR, color: 'auto', fill: 'FFFBEB' }
                    : undefined,
                margins: { top: 60, bottom: 60, left: 100, right: 100 },
                borders: { top: border, bottom: border, left: border, right: border },
                children: [new Paragraph({ children: [new TextRun({ text: item.word, size: 19 })] })],
              }),
              new TableCell({
                width: { size: 28, type: WidthType.PERCENTAGE },
                shading:
                  idx % 2 === 1
                    ? { type: ShadingType.CLEAR, color: 'auto', fill: 'FFFBEB' }
                    : undefined,
                margins: { top: 60, bottom: 60, left: 100, right: 100 },
                borders: { top: border, bottom: border, left: border, right: border },
                children: [
                  new Paragraph({
                    alignment: AlignmentType.RIGHT,
                    children: [new TextRun({ text: String(item.count), bold: true, size: 19 })],
                  }),
                ],
              }),
            ],
          })
      ),
    ];

    children.push(
      new Table({
        width: { size: 100, type: WidthType.PERCENTAGE },
        rows: freqRows,
      })
    );
  }

  return children;
}

function createA4SectionProperties(title: string) {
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
    headers: {
      default: new Header({
        children: [
          new Paragraph({
            alignment: AlignmentType.RIGHT,
            children: [
              new TextRun({
                text: `${title}  ·  Handwriting Converter (A4)`,
                size: 16,
                color: '64748B',
              }),
            ],
          }),
        ],
      }),
    },
    footers: {
      default: new Footer({
        children: [
          new Paragraph({
            alignment: AlignmentType.CENTER,
            children: [
              new TextRun({ text: 'Page ', size: 16, color: '64748B' }),
              new TextRun({ children: [PageNumber.CURRENT], size: 16, color: '64748B' }),
              new TextRun({ text: ' of ', size: 16, color: '64748B' }),
              new TextRun({ children: [PageNumber.TOTAL_PAGES], size: 16, color: '64748B' }),
            ],
          }),
        ],
      }),
    },
  };
}

export async function buildWordBlob(
  content: ExtractedContent,
  fileName: string
): Promise<Blob> {
  const doc = new DocxDocument({
    sections: [
      {
        ...createA4SectionProperties(content.title),
        children: createDocxSectionsForDocument(content, fileName),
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
    children.push(...createDocxSectionsForDocument(doc.data, doc.fileName));
  });
  const combined = new DocxDocument({
    sections: [
      {
        ...createA4SectionProperties('Handwriting Converter'),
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
