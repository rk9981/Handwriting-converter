import { useMemo, useState } from 'react';
import { Download, Plus, Trash2 } from 'lucide-react';
import type { ExtractedTable, TextSizeLevel, TranscribedLine, UiLocale } from '../types';
import { getCopy } from '../i18n';
import { computeColumnNumericSum, makeId } from '../utils/imageUtils';
import { downloadCsv } from '../utils/exporters';

interface SpreadsheetEditorProps {
  title: string;
  detectedLanguage: string;
  rawText: string;
  lines?: TranscribedLine[];
  tables: ExtractedTable[];
  locale: UiLocale;
  onChange: (tables: ExtractedTable[]) => void;
}

function getCellTextSizeClass(size?: TextSizeLevel): string {
  switch (size) {
    case 'xlarge':
      return 'text-[19px] leading-snug';
    case 'large':
      return 'text-[16px] leading-snug';
    case 'small':
      return 'text-[12px] leading-snug';
    default:
      return 'text-[14px] leading-snug';
  }
}

export function SpreadsheetEditor({
  title,
  rawText,
  lines,
  tables,
  locale,
  onChange,
}: SpreadsheetEditorProps) {
  const copy = getCopy(locale);
  const [selectedTab, setSelectedTab] = useState<string>(() =>
    tables.length > 0 ? tables[0].id : '__every_line__'
  );

  // Build live pure A4 "Text" Excel sheet — line-wise AND column-wise matching the photo
  const normalizedLines: TranscribedLine[] = useMemo(() => {
    if (lines && lines.length > 0) return lines;
    return rawText
      .replace(/\r\n/g, '\n')
      .split('\n')
      .map((l) => l.trim())
      .filter((l) => l.length > 0)
      .map((text, idx) => ({
        lineNumber: idx + 1,
        text,
        wordCount: 0,
        commaCount: 0,
        cells: [text],
        size: 'normal' as const,
        bold: false,
        align: 'left' as const,
      }));
  }, [lines, rawText]);

  const everyLineMaxCols = useMemo(
    () =>
      Math.max(
        1,
        ...normalizedLines.map((l) =>
          Array.isArray(l.cells) && l.cells.length > 1 ? l.cells.length : 1
        )
      ),
    [normalizedLines]
  );

  const everyLineTable: ExtractedTable = useMemo(
    () => ({
      id: '__every_line__',
      sheetName: 'Text',
      headers: Array.from({ length: everyLineMaxCols }).map(() => ''),
      rows: normalizedLines.map((line) => {
        const vals =
          Array.isArray(line.cells) && line.cells.length > 1 ? [...line.cells] : [line.text];
        while (vals.length < everyLineMaxCols) vals.push('');
        return vals;
      }),
    }),
    [normalizedLines, everyLineMaxCols]
  );

  const allTabs = [...tables, everyLineTable];
  const activeTabId = allTabs.some((t) => t.id === selectedTab)
    ? selectedTab
    : allTabs[0].id;
  const isEveryLine = activeTabId === '__every_line__';
  const activeTable =
    allTabs.find((t) => t.id === activeTabId) ?? everyLineTable;
  const editableIdx = tables.findIndex((t) => t.id === activeTabId);

  const handleCreateBlankTable = () => {
    const next: ExtractedTable = {
      id: makeId('t'),
      sheetName: `Sheet ${tables.length + 1}`,
      headers: ['Column 1', 'Column 2', 'Column 3'],
      rows: [
        ['', '', ''],
        ['', '', ''],
      ],
    };
    const updated = [...tables, next];
    onChange(updated);
    setSelectedTab(next.id);
  };

  const updateActiveTable = (updater: (t: ExtractedTable) => ExtractedTable) => {
    if (editableIdx < 0) return;
    onChange(tables.map((t, idx) => (idx === editableIdx ? updater(t) : t)));
  };

  const handleHeaderChange = (colIdx: number, value: string) => {
    updateActiveTable((t) => ({
      ...t,
      headers: t.headers.map((h, i) => (i === colIdx ? value : h)),
    }));
  };

  const handleCellChange = (rowIdx: number, colIdx: number, value: string) => {
    updateActiveTable((t) => ({
      ...t,
      rows: t.rows.map((row, r) =>
        r === rowIdx ? row.map((cell, c) => (c === colIdx ? value : cell)) : row
      ),
    }));
  };

  const handleAddRow = () => {
    updateActiveTable((t) => ({
      ...t,
      rows: [...t.rows, Array.from({ length: Math.max(t.headers.length, 1) }).map(() => '')],
    }));
  };

  const handleDeleteRow = (rowIdx: number) => {
    updateActiveTable((t) => ({
      ...t,
      rows: t.rows.filter((_, r) => r !== rowIdx),
    }));
  };

  const handleAddColumn = () => {
    updateActiveTable((t) => ({
      ...t,
      headers: [...t.headers, `Column ${t.headers.length + 1}`],
      rows: t.rows.map((row) => [...row, '']),
    }));
  };

  const handleDeleteColumn = (colIdx: number) => {
    if (activeTable.headers.length <= 1) return;
    updateActiveTable((t) => ({
      ...t,
      headers: t.headers.filter((_, c) => c !== colIdx),
      rows: t.rows.map((row) => row.filter((_, c) => c !== colIdx)),
    }));
  };

  const rowsForSum = isEveryLine
    ? activeTable.rows
    : activeTable.rows.filter((row) => {
        const joined = row.slice(0, -1).join(' ').toLowerCase();
        return !/\btotal\b|\bgrand total\b|\bकुल\b/.test(joined);
      });

  const colSums = isEveryLine
    ? []
    : activeTable.headers.map((_, colIdx) => computeColumnNumericSum(rowsForSum, colIdx));
  const hasAnySum = !isEveryLine && colSums.some((val) => val !== null);

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2.5">
        <div className="flex flex-wrap items-center gap-1.5">
          {allTabs.map((table) => (
            <button
              key={table.id}
              type="button"
              onClick={() => setSelectedTab(table.id)}
              className={`rounded-sm px-3.5 py-2 text-xs font-bold text-white transition-all whitespace-nowrap ${
                table.id === activeTabId
                  ? 'bg-block-emerald ring-2 ring-offset-1 ring-ink'
                  : 'bg-block-emerald/70 hover:bg-block-emerald'
              }`}
            >
              {table.sheetName}
            </button>
          ))}
          <button
            type="button"
            onClick={handleCreateBlankTable}
            className="inline-flex items-center gap-1 rounded-sm bg-block-teal px-3 py-2 text-xs font-bold text-white hover:bg-block-teal-dark whitespace-nowrap"
          >
            <Plus className="h-3.5 w-3.5" />
            {copy.addSheet}
          </button>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {!isEveryLine && (
            <>
              <button
                type="button"
                onClick={handleAddRow}
                className="inline-flex items-center gap-1 rounded-sm bg-block-emerald px-3 py-2 text-xs font-bold text-white hover:bg-block-emerald-dark whitespace-nowrap"
              >
                <Plus className="h-3.5 w-3.5" />
                {copy.addRow}
              </button>
              <button
                type="button"
                onClick={handleAddColumn}
                className="inline-flex items-center gap-1 rounded-sm bg-block-indigo px-3 py-2 text-xs font-bold text-white hover:bg-block-indigo-dark whitespace-nowrap"
              >
                <Plus className="h-3.5 w-3.5" />
                {copy.addCol}
              </button>
            </>
          )}
          <button
            type="button"
            onClick={() => downloadCsv(activeTable, title)}
            className="inline-flex items-center gap-1 rounded-sm bg-block-orange px-3 py-2 text-xs font-bold text-white hover:bg-block-orange-dark whitespace-nowrap"
          >
            <Download className="h-3.5 w-3.5" />
            {copy.downloadCsv}
          </button>
        </div>
      </div>

      {/* Pure A4 Excel Sheet Preview — ONLY exact written text or table cells */}
      <div className="overflow-hidden rounded-sm border-2 border-block-emerald bg-white shadow-sm">
        <div className="overflow-x-auto p-4 sm:p-5">
          <table className="w-full min-w-[320px] border-collapse border border-slate-400 text-left text-sm">
            {!isEveryLine && (
              <thead>
                <tr className="bg-slate-100 text-slate-900">
                  {activeTable.headers.map((header, colIdx) => (
                    <th
                      key={`h_${colIdx}`}
                      className="group relative border border-slate-400 p-0"
                    >
                      <div className="flex items-center">
                        <input
                          type="text"
                          value={header}
                          onChange={(e) => handleHeaderChange(colIdx, e.target.value)}
                          className="w-full bg-transparent px-3 py-2 text-xs font-bold text-slate-900 placeholder:text-slate-400 focus:bg-emerald-50 focus:outline-none"
                        />
                        {activeTable.headers.length > 1 && (
                          <button
                            type="button"
                            onClick={() => handleDeleteColumn(colIdx)}
                            className="mr-1 hidden h-6 w-6 shrink-0 items-center justify-center rounded-xs bg-slate-200 text-slate-700 hover:bg-red-600 hover:text-white group-hover:inline-flex"
                            title={copy.deleteCol}
                            aria-label={copy.deleteCol}
                          >
                            <Trash2 className="h-3 w-3" />
                          </button>
                        )}
                      </div>
                    </th>
                  ))}
                  <th className="w-9 border border-slate-400 px-1 py-2" aria-label="Row actions" />
                </tr>
              </thead>
            )}
            <tbody>
              {activeTable.rows.map((row, rowIdx) => {
                const isTotalRow =
                  !isEveryLine && /\btotal\b|\bकुल\b/i.test(row.slice(0, -1).join(' '));
                const meta = isEveryLine ? normalizedLines[rowIdx] : undefined;
                const isMergedSingleRow =
                  isEveryLine &&
                  everyLineMaxCols > 1 &&
                  (!meta?.cells || meta.cells.length <= 1);
                return (
                  <tr
                    key={`r_${rowIdx}`}
                    className={
                      isTotalRow
                        ? 'bg-emerald-50 font-bold'
                        : 'bg-white'
                    }
                  >
                    {isMergedSingleRow ? (
                      <td
                        colSpan={everyLineMaxCols}
                        className="border border-slate-300 px-3 py-1.5"
                      >
                        <div
                          className={`${getCellTextSizeClass(meta?.size)} ${
                            meta?.bold ? 'font-bold' : 'font-normal'
                          } ${
                            meta?.align === 'center'
                              ? 'text-center'
                              : meta?.align === 'right'
                                ? 'text-right'
                                : 'text-left'
                          } text-slate-900`}
                        >
                          {meta?.text ?? row[0] ?? ''}
                        </div>
                      </td>
                    ) : (
                      activeTable.headers.map((_, colIdx) => {
                        const value = row[colIdx] ?? '';
                        const isNumeric =
                          /^[\d,.-]+$/.test(value.trim()) &&
                          value.trim().length > 0 &&
                          (!isEveryLine || colIdx > 0);
                        return (
                          <td
                            key={`c_${rowIdx}_${colIdx}`}
                            className="border border-slate-300 p-0"
                          >
                            {isEveryLine ? (
                              <div
                                className={`px-3 py-1.5 ${getCellTextSizeClass(meta?.size)} ${
                                  meta?.bold ? 'font-bold' : 'font-normal'
                                } ${
                                  isNumeric
                                    ? 'text-right font-mono tabular-nums'
                                    : meta?.align === 'center'
                                      ? 'text-center'
                                      : meta?.align === 'right'
                                        ? 'text-right'
                                        : 'text-left'
                                } text-slate-900`}
                              >
                                {value}
                              </div>
                            ) : (
                              <input
                                type="text"
                                value={value}
                                onChange={(e) => handleCellChange(rowIdx, colIdx, e.target.value)}
                                className={`w-full bg-transparent px-3 py-1.5 text-[13px] text-slate-900 focus:bg-emerald-50 focus:outline-none ${
                                  isNumeric ? 'text-right font-mono tabular-nums' : 'text-left'
                                }`}
                              />
                            )}
                          </td>
                        );
                      })
                    )}
                    {!isEveryLine && (
                      <td className="border border-block-emerald/25 px-1 text-center">
                        <button
                          type="button"
                          onClick={() => handleDeleteRow(rowIdx)}
                          className="inline-flex h-7 w-7 items-center justify-center rounded-xs text-ink-subtle hover:bg-red-50 hover:text-red-700"
                          title={copy.deleteRow}
                          aria-label={copy.deleteRow}
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      </td>
                    )}
                  </tr>
                );
              })}
            </tbody>
            {hasAnySum && (
              <tfoot>
                <tr className="bg-block-emerald text-white">
                  <td className="border border-white/25 px-2 py-2 text-center font-mono text-xs font-bold">
                    Σ
                  </td>
                  {colSums.map((sum, colIdx) => (
                    <td
                      key={`sum_${colIdx}`}
                      className="border border-white/25 px-3 py-2 text-right font-mono text-xs font-bold tabular-nums"
                    >
                      {sum !== null
                        ? sum.toLocaleString('en-IN', { maximumFractionDigits: 2 })
                        : colIdx === 1 && isEveryLine
                          ? copy.totalLabel
                          : colIdx === 0 && !isEveryLine
                            ? copy.totalLabel
                            : ''}
                    </td>
                  ))}
                  {!isEveryLine && <td className="border border-white/25" />}
                </tr>
              </tfoot>
            )}
          </table>
        </div>
      </div>
    </div>
  );
}
