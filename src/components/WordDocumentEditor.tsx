import { Plus, Trash2 } from 'lucide-react';
import type { ExtractedContent, ExtractedParagraph, UiLocale } from '../types';
import { getCopy } from '../i18n';
import { makeId } from '../utils/imageUtils';
import { countCommas, computeWordStats, countWordsInLine } from '../utils/wordCount';

interface WordDocumentEditorProps {
  content: ExtractedContent;
  locale: UiLocale;
  onChange: (updated: ExtractedContent) => void;
}

export function WordDocumentEditor({
  content,
  locale,
  onChange,
}: WordDocumentEditorProps) {
  const copy = getCopy(locale);
  const fullText =
    content.rawText?.trim() ||
    content.lineByLine.map((l) => l.text).join('\n') ||
    content.paragraphs
      .map((p) => (p.heading ? `${p.heading}\n${p.text}` : p.text))
      .join('\n');
  const stats = computeWordStats(fullText);

  const lines = fullText
    .replace(/\r\n/g, '\n')
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l.length > 0);

  const handleParagraphChange = (id: string, patch: Partial<ExtractedParagraph>) => {
    onChange({
      ...content,
      paragraphs: content.paragraphs.map((p) => (p.id === id ? { ...p, ...patch } : p)),
    });
  };

  const handleAddParagraph = () => {
    onChange({
      ...content,
      paragraphs: [
        ...content.paragraphs,
        {
          id: makeId('p'),
          heading: '',
          text: '',
          uncertain: false,
        },
      ],
    });
  };

  const handleDeleteParagraph = (id: string) => {
    onChange({
      ...content,
      paragraphs: content.paragraphs.filter((p) => p.id !== id),
    });
  };

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="rounded-sm bg-block-blue px-3 py-1.5 font-mono text-xs font-bold tabular-nums text-white">
          {copy.a4Label} · {stats.totalLines} lines · {stats.totalWords} words
        </span>
        <button
          type="button"
          onClick={handleAddParagraph}
          className="inline-flex items-center gap-1 rounded-sm bg-block-blue px-3.5 py-1.5 text-xs font-bold text-white hover:bg-block-blue-dark whitespace-nowrap"
        >
          <Plus className="h-3.5 w-3.5" />
          {copy.addParagraph}
        </button>
      </div>

      {/* Neat A4-proportioned Word Sheet Preview */}
      <div className="mx-auto max-w-[740px] overflow-hidden rounded-sm border-2 border-block-blue bg-surface shadow-sm">
        <div className="bg-block-blue px-7 py-5 text-white">
          <input
            type="text"
            value={content.title}
            onChange={(e) => onChange({ ...content, title: e.target.value })}
            className="w-full bg-transparent font-display text-2xl font-bold text-white placeholder:text-white/70 focus:outline-none"
            aria-label={copy.documentTitleLabel}
          />
          <p className="mt-1 text-xs text-white/90">
            {content.detectedLanguage} · {stats.totalLines} lines · {stats.totalWords} total words · {stats.uniqueWords} unique words
          </p>
        </div>

        <div className="space-y-6 p-6 sm:p-8">
          {/* Colored mini A4 summary tiles inside Word page */}
          <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-4">
            <div className="rounded-sm bg-block-indigo px-3 py-2 text-center text-white">
              <p className="text-[10px] font-semibold uppercase tracking-wide text-white/90">
                {copy.totalLinesLabel}
              </p>
              <p className="font-mono text-lg font-bold tabular-nums">{stats.totalLines}</p>
            </div>
            <div className="rounded-sm bg-block-orange px-3 py-2 text-center text-white">
              <p className="text-[10px] font-semibold uppercase tracking-wide text-white/90">
                {copy.totalWordsLabel}
              </p>
              <p className="font-mono text-lg font-bold tabular-nums">{stats.totalWords}</p>
            </div>
            <div className="rounded-sm bg-block-teal px-3 py-2 text-center text-white">
              <p className="text-[10px] font-semibold uppercase tracking-wide text-white/90">
                {copy.uniqueWordsLabel}
              </p>
              <p className="font-mono text-lg font-bold tabular-nums">{stats.uniqueWords}</p>
            </div>
            <div className="rounded-sm bg-block-plum px-3 py-2 text-center text-white">
              <p className="text-[10px] font-semibold uppercase tracking-wide text-white/90">
                {copy.repeatsLabel}
              </p>
              <p className="font-mono text-lg font-bold tabular-nums">
                {stats.repeatedWords.length}
              </p>
            </div>
          </div>

          {/* Neat A4 line-by-line table inside Word preview */}
          {lines.length > 0 && (
            <div className="overflow-x-auto border border-block-blue/35">
              <table className="w-full border-collapse text-left text-xs sm:text-sm">
                <thead>
                  <tr className="bg-block-blue text-white">
                    <th className="w-12 border border-white/25 px-2 py-2 text-center font-mono">
                      Line
                    </th>
                    <th className="border border-white/25 px-3 py-2">
                      Exact Text (Every Spelling &amp; Comma Kept)
                    </th>
                    <th className="w-16 border border-white/25 px-2 py-2 text-right font-mono">
                      Words
                    </th>
                    <th className="w-20 border border-white/25 px-2 py-2 text-right font-mono">
                      Commas
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {lines.map((line, idx) => (
                    <tr key={idx} className={idx % 2 === 1 ? 'bg-blue-50/50' : 'bg-surface'}>
                      <td className="border border-block-blue/20 px-2 py-1.5 text-center font-mono text-xs tabular-nums text-block-blue">
                        {idx + 1}
                      </td>
                      <td className="border border-block-blue/20 px-3 py-1.5 text-ink">
                        {line}
                      </td>
                      <td className="border border-block-blue/20 px-2 py-1.5 text-right font-mono text-xs font-bold tabular-nums text-block-orange">
                        {countWordsInLine(line)}
                      </td>
                      <td className="border border-block-blue/20 px-2 py-1.5 text-right font-mono text-xs font-bold tabular-nums text-block-rose">
                        {countCommas(line)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}

          {/* Editable Word Notes Paragraphs */}
          {content.paragraphs.length > 0 && (
            <div className="space-y-3 border-t border-line pt-5">
              {content.paragraphs.map((para) => (
                <div
                  key={para.id}
                  className="group rounded-sm border border-line bg-canvas/70 p-3"
                >
                  <div className="flex items-start justify-between gap-2">
                    <input
                      type="text"
                      value={para.heading ?? ''}
                      placeholder="Optional heading"
                      onChange={(e) =>
                        handleParagraphChange(para.id, { heading: e.target.value })
                      }
                      className="w-full bg-transparent text-sm font-bold text-block-blue placeholder:font-normal placeholder:text-ink-subtle/60 focus:outline-none"
                    />
                    <button
                      type="button"
                      onClick={() => handleDeleteParagraph(para.id)}
                      className="inline-flex h-6 w-6 items-center justify-center rounded-xs text-ink-subtle opacity-0 transition-opacity hover:bg-red-50 hover:text-red-700 group-hover:opacity-100"
                      aria-label="Delete paragraph"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  </div>
                  <textarea
                    value={para.text}
                    rows={Math.max(2, Math.ceil((para.text.length || 1) / 62))}
                    onChange={(e) =>
                      handleParagraphChange(para.id, {
                        text: e.target.value,
                        uncertain: false,
                      })
                    }
                    className="mt-1 w-full resize-y bg-transparent text-sm leading-relaxed text-ink focus:outline-none"
                  />
                </div>
              ))}
            </div>
          )}

          {content.tables.length > 0 && (
            <div className="space-y-4 border-t border-line pt-5">
              {content.tables.map((table) => (
                <div key={table.id}>
                  <h4 className="mb-2 text-sm font-bold text-block-emerald">
                    {table.sheetName}
                  </h4>
                  <div className="overflow-x-auto border border-block-emerald/35">
                    <table className="w-full border-collapse text-left text-xs">
                      <thead>
                        <tr className="bg-block-emerald text-white">
                          {table.headers.map((h, i) => (
                            <th
                              key={`wh_${i}`}
                              className="border border-white/25 px-3 py-2 font-bold"
                            >
                              {h}
                            </th>
                          ))}
                        </tr>
                      </thead>
                      <tbody>
                        {table.rows.map((row, rIdx) => (
                          <tr
                            key={`wr_${rIdx}`}
                            className={rIdx % 2 === 1 ? 'bg-emerald-50/40' : 'bg-surface'}
                          >
                            {table.headers.map((_, cIdx) => {
                              const val = row[cIdx] ?? '';
                              const isNum =
                                /^[\d,.-]+$/.test(val.trim()) && val.trim().length > 0;
                              return (
                                <td
                                  key={`wc_${rIdx}_${cIdx}`}
                                  className={`border border-block-emerald/20 px-3 py-1.5 text-ink ${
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
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
