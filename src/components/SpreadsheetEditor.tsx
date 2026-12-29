import { useState } from 'react';
import { Download, Plus, Trash2 } from 'lucide-react';
import type { ExtractedTable, UiLocale } from '../types';
import { getCopy } from '../i18n';
import { computeColumnNumericSum, makeId } from '../utils/imageUtils';
import { downloadCsv } from '../utils/exporters';

interface SpreadsheetEditorProps {
  title: string;
  detectedLanguage: string;
  tables: ExtractedTable[];
  locale: UiLocale;
  onChange: (tables: ExtractedTable[]) => void;
}

export function SpreadsheetEditor({
  title,
  detectedLanguage,
  tables,
  locale,
  onChange,
}: SpreadsheetEditorProps) {
  const copy = getCopy(locale);
  const [activeSheetIdx, setActiveSheetIdx] = useState(0);

  const safeIdx = Math.min(activeSheetIdx, Math.max(0, tables.length - 1));
  const activeTable = tables[safeIdx];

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
    setActiveSheetIdx(updated.length - 1);
  };

  if (!activeTable) {
    return (
      <div className="rounded-sm bg-block-emerald p-8 text-center text-white">
        <p className="font-display text-lg font-bold">{copy.noTablesTitle}</p>
        <p className="mx-auto mt-2 max-w-md text-sm text-white/90">{copy.noTablesDesc}</p>
        <button
          type="button"
          onClick={handleCreateBlankTable}
          className="mt-5 inline-flex items-center gap-2 rounded-sm bg-white px-5 py-2.5 text-xs font-bold text-block-emerald hover:bg-emerald-50 whitespace-nowrap"
        >
          <Plus className="h-4 w-4" />
          {copy.createTable}
        </button>
      </div>
    );
  }

  const updateActiveTable = (updater: (t: ExtractedTable) => ExtractedTable) => {
    onChange(tables.map((t, idx) => (idx === safeIdx ? updater(t) : t)));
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

  const rowsForSum = activeTable.rows.filter((row) => {
    const joined = row.slice(0, -1).join(' ').toLowerCase();
    return !/\btotal\b|\bgrand total\b|\bकुल\b/.test(joined);
  });

  const colSums = activeTable.headers.map((_, colIdx) =>
    computeColumnNumericSum(rowsForSum, colIdx)
  );
  const hasAnySum = colSums.some((val) => val !== null);

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2.5">
        <div className="flex flex-wrap items-center gap-1.5">
          {tables.map((table, idx) => (
            <button
              key={table.id}
              type="button"
              onClick={() => setActiveSheetIdx(idx)}
              className={`rounded-sm px-3.5 py-2 text-xs font-bold text-white transition-all whitespace-nowrap ${
                idx === safeIdx
                  ? 'bg-block-emerald ring-2 ring-offset-1 ring-ink'
                  : 'bg-block-emerald/70 hover:bg-block-emerald'
              }`}
            >
              {table.sheetName || `Sheet ${idx + 1}`}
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

      {/* Neat A4-styled Excel Print Sheet Preview */}
      <div className="overflow-hidden rounded-sm border-2 border-block-emerald bg-surface shadow-sm">
        <div className="flex flex-wrap items-center justify-between gap-2 bg-block-emerald px-5 py-3 text-white">
          <div>
            <h3 className="font-display text-base font-bold">{title}</h3>
            <p className="text-xs text-white/90">
              {activeTable.sheetName} · {detectedLanguage} · {copy.a4Label}
            </p>
          </div>
          <span className="font-mono text-xs font-bold tabular-nums text-white">
            {activeTable.rows.length} rows × {activeTable.headers.length} cols
          </span>
        </div>

        <div className="overflow-x-auto p-4 sm:p-5">
          <table className="w-full min-w-[520px] border-collapse border border-block-emerald/40 text-left text-sm">
            <thead>
              <tr className="bg-block-emerald text-white">
                <th className="w-10 border border-white/25 px-2 py-2.5 text-center font-mono text-xs font-bold">
                  #
                </th>
                {activeTable.headers.map((header, colIdx) => (
                  <th
                    key={`h_${colIdx}`}
                    className="group relative border border-white/25 p-0"
                  >
                    <div className="flex items-center">
                      <input
                        type="text"
                        value={header}
                        onChange={(e) => handleHeaderChange(colIdx, e.target.value)}
                        className="w-full bg-transparent px-3 py-2.5 text-xs font-bold text-white placeholder:text-white/70 focus:bg-block-emerald-dark focus:outline-none"
                      />
                      {activeTable.headers.length > 1 && (
                        <button
                          type="button"
                          onClick={() => handleDeleteColumn(colIdx)}
                          className="mr-1 hidden h-6 w-6 shrink-0 items-center justify-center rounded-xs bg-white/15 text-white hover:bg-red-600 group-hover:inline-flex"
                          title={copy.deleteCol}
                          aria-label={copy.deleteCol}
                        >
                          <Trash2 className="h-3 w-3" />
                        </button>
                      )}
                    </div>
                  </th>
                ))}
                <th className="w-9 border border-white/25 px-1 py-2.5" aria-label="Row actions" />
              </tr>
            </thead>
            <tbody>
              {activeTable.rows.map((row, rowIdx) => {
                const isTotalRow = /\btotal\b|\bकुल\b/i.test(row.slice(0, -1).join(' '));
                return (
                  <tr
                    key={`r_${rowIdx}`}
                    className={
                      isTotalRow
                        ? 'bg-emerald-100/80 font-bold'
                        : rowIdx % 2 === 1
                          ? 'bg-emerald-50/40'
                          : 'bg-surface'
                    }
                  >
                    <td className="border border-block-emerald/25 px-2 py-2 text-center font-mono text-xs tabular-nums text-ink-subtle">
                      {rowIdx + 1}
                    </td>
                    {activeTable.headers.map((_, colIdx) => {
                      const value = row[colIdx] ?? '';
                      const isNumeric =
                        /^[\d,.-]+$/.test(value.trim()) && value.trim().length > 0;
                      return (
                        <td
                          key={`c_${rowIdx}_${colIdx}`}
                          className="border border-block-emerald/25 p-0"
                        >
                          <input
                            type="text"
                            value={value}
                            onChange={(e) => handleCellChange(rowIdx, colIdx, e.target.value)}
                            className={`w-full bg-transparent px-3 py-2 text-[13px] text-ink focus:bg-emerald-100/70 focus:outline-none ${
                              isNumeric ? 'text-right font-mono tabular-nums' : 'text-left'
                            }`}
                          />
                        </td>
                      );
                    })}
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
                        : colIdx === 0
                          ? copy.totalLabel
                          : ''}
                    </td>
                  ))}
                  <td className="border border-white/25" />
                </tr>
              </tfoot>
            )}
          </table>
        </div>
      </div>
    </div>
  );
}
