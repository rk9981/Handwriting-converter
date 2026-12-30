import { useState } from 'react';
import { Eye, Pencil } from 'lucide-react';
import type { ExtractedContent, TextSizeLevel, TranscribedLine, UiLocale } from '../types';
import { getCopy } from '../i18n';
import { countCommas, countWordsInLine } from '../utils/wordCount';

interface WordDocumentEditorProps {
  content: ExtractedContent;
  locale: UiLocale;
  onChange: (updated: ExtractedContent) => void;
}

function getSizeClass(size?: TextSizeLevel): string {
  switch (size) {
    case 'xlarge':
      return 'text-[22px] leading-snug';
    case 'large':
      return 'text-[18px] leading-snug';
    case 'small':
      return 'text-[12px] leading-relaxed';
    default:
      return 'text-[15px] leading-relaxed';
  }
}

function getAlignClass(align?: string): string {
  if (align === 'center') return 'text-center';
  if (align === 'right') return 'text-right';
  return 'text-left';
}

export function WordDocumentEditor({
  content,
  locale,
  onChange,
}: WordDocumentEditorProps) {
  const copy = getCopy(locale);
  const [editing, setEditing] = useState(false);

  const fullText =
    content.rawText?.trim() ||
    content.lineByLine.map((l) => l.text).join('\n') ||
    content.paragraphs
      .map((p) => (p.heading ? `${p.heading}\n${p.text}` : p.text))
      .join('\n');

  const structuredLines: TranscribedLine[] =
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
            size: 'normal',
            bold: false,
            align: 'left',
          }));

  const handleTextChange = (nextText: string) => {
    const rawLines = nextText
      .replace(/\r\n/g, '\n')
      .split('\n')
      .map((l) => l.trim())
      .filter((l) => l.length > 0);

    const nextLines: TranscribedLine[] = rawLines.map((text, idx) => {
      const prev = structuredLines[idx];
      return {
        lineNumber: idx + 1,
        text,
        wordCount: countWordsInLine(text),
        commaCount: countCommas(text),
        cells: prev?.cells && prev.text === text ? prev.cells : [text],
        size: prev?.size ?? 'normal',
        bold: prev?.bold ?? false,
        align: prev?.align ?? 'left',
      };
    });

    onChange({
      ...content,
      rawText: nextText,
      lineByLine: nextLines,
      paragraphs: nextText.trim()
        ? [{ id: 'p_1', text: nextText, uncertain: false }]
        : [],
    });
  };

  // Group consecutive multi-column lines with the same column count for crisp vertical alignment
  const renderBlocks = () => {
    const nodes: React.ReactNode[] = [];
    let i = 0;
    while (i < structuredLines.length) {
      const line = structuredLines[i];
      const isMultiCol = Array.isArray(line.cells) && line.cells.length > 1;
      if (!isMultiCol) {
        nodes.push(
          <p
            key={`wl_${i}`}
            className={`${getSizeClass(line.size)} ${getAlignClass(line.align)} ${
              line.bold ? 'font-bold' : 'font-normal'
            } text-slate-900 whitespace-pre-wrap`}
          >
            {line.text}
          </p>
        );
        i += 1;
        continue;
      }

      const colCount = line.cells!.length;
      const group: TranscribedLine[] = [];
      while (
        i < structuredLines.length &&
        Array.isArray(structuredLines[i].cells) &&
        structuredLines[i].cells!.length === colCount
      ) {
        group.push(structuredLines[i]);
        i += 1;
      }

      nodes.push(
        <div key={`wg_${i}`} className="overflow-x-auto">
          <table className="w-full border-collapse text-slate-900">
            <tbody>
              {group.map((rowLine, rIdx) => (
                <tr key={`wgr_${rIdx}`}>
                  {rowLine.cells!.map((cellVal, cIdx) => {
                    const trimmed = cellVal.trim();
                    const isNum =
                      /^[\d,.-]+$/.test(trimmed) && trimmed.length > 0 && cIdx > 0;
                    return (
                      <td
                        key={`wgc_${rIdx}_${cIdx}`}
                        className={`px-1.5 py-1 align-top ${getSizeClass(rowLine.size)} ${
                          rowLine.bold ? 'font-bold' : 'font-normal'
                        } ${isNum ? 'text-right font-mono tabular-nums' : getAlignClass(rowLine.align)}`}
                      >
                        {cellVal}
                      </td>
                    );
                  })}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      );
    }
    return nodes;
  };

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="rounded-sm bg-block-blue px-3 py-1.5 font-mono text-xs font-bold tabular-nums text-white">
          {copy.a4Label}
        </span>
        {content.tables.length === 0 && (
          <button
            type="button"
            onClick={() => setEditing((v) => !v)}
            className="inline-flex items-center gap-1.5 rounded-sm bg-block-indigo px-3 py-1.5 text-xs font-bold text-white hover:bg-block-indigo-dark whitespace-nowrap"
          >
            {editing ? (
              <>
                <Eye className="h-3.5 w-3.5" />
                Preview
              </>
            ) : (
              <>
                <Pencil className="h-3.5 w-3.5" />
                Edit Text
              </>
            )}
          </button>
        )}
      </div>

      {/* Pure Printable A4 Word Sheet — exact line-wise, column-wise, size-matched layout */}
      <div className="mx-auto max-w-[740px] rounded-sm border-2 border-block-blue bg-white p-7 shadow-sm sm:p-10">
        {content.tables.length > 0 ? (
          <div className="space-y-6">
            {content.tables.map((table) => (
              <div key={table.id} className="overflow-x-auto">
                <table className="w-full border-collapse border border-slate-500 text-left text-sm text-ink">
                  {table.headers.length > 0 && (
                    <thead>
                      <tr>
                        {table.headers.map((h, i) => (
                          <th
                            key={`wh_${i}`}
                            className="border border-slate-500 px-3 py-2 font-bold"
                          >
                            {h}
                          </th>
                        ))}
                      </tr>
                    </thead>
                  )}
                  <tbody>
                    {table.rows.map((row, rIdx) => (
                      <tr key={`wr_${rIdx}`}>
                        {table.headers.map((_, cIdx) => {
                          const val = row[cIdx] ?? '';
                          const isNum =
                            /^[\d,.-]+$/.test(val.trim()) && val.trim().length > 0;
                          return (
                            <td
                              key={`wc_${rIdx}_${cIdx}`}
                              className={`border border-slate-500 px-3 py-1.5 ${
                                isNum ? 'text-right font-mono tabular-nums' : ''
                              }`}
                            >
                              {val}
                            </td>
                          );
                        })}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ))}
          </div>
        ) : editing ? (
          <textarea
            value={fullText}
            rows={Math.max(12, structuredLines.length + 3)}
            onChange={(e) => handleTextChange(e.target.value)}
            aria-label="Exact printable Word text"
            className="w-full resize-y bg-white text-[15px] leading-8 text-slate-900 focus:outline-none"
          />
        ) : (
          <div className="space-y-1.5">{renderBlocks()}</div>
        )}
      </div>
    </div>
  );
}
