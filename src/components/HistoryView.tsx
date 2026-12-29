import { ArrowUpRight, Clock, Trash2 } from 'lucide-react';
import type { ScannedDocument, UiLocale } from '../types';
import { getCopy } from '../i18n';
import { formatBytes } from '../utils/imageUtils';

interface HistoryViewProps {
  history: ScannedDocument[];
  locale: UiLocale;
  onOpen: (doc: ScannedDocument) => void;
  onDelete: (id: string) => void;
  onClearAll: () => void;
}

export function HistoryView({
  history,
  locale,
  onOpen,
  onDelete,
  onClearAll,
}: HistoryViewProps) {
  const copy = getCopy(locale);

  return (
    <section className="mx-auto max-w-5xl space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4 rounded-sm bg-block-blue px-6 py-4 text-white">
        <h2 className="font-display text-2xl font-bold">{copy.historyHeading}</h2>
        {history.length > 0 && (
          <button
            type="button"
            onClick={onClearAll}
            className="rounded-sm bg-block-rose px-4 py-2 text-xs font-bold text-white hover:bg-block-rose-dark whitespace-nowrap"
          >
            {copy.clearHistory}
          </button>
        )}
      </div>

      {history.length === 0 ? (
        <div className="rounded-sm bg-block-indigo py-16 text-center text-white">
          <Clock className="mx-auto h-10 w-10 text-white/90" />
          <p className="mt-3 text-sm font-semibold">{copy.historyEmpty}</p>
        </div>
      ) : (
        <div className="overflow-x-auto rounded-sm border-2 border-block-blue bg-surface">
          <table className="w-full border-collapse text-left text-sm">
            <thead>
              <tr className="bg-block-blue text-xs font-bold text-white">
                <th className="px-4 py-3">Document</th>
                <th className="hidden px-4 py-3 sm:table-cell">Words</th>
                <th className="hidden px-4 py-3 md:table-cell">Language</th>
                <th className="hidden px-4 py-3 text-right sm:table-cell">Size</th>
                <th className="px-4 py-3 text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-line">
              {history.map((item) => (
                <tr key={item.id} className="hover:bg-canvas">
                  <td className="px-4 py-3">
                    <div className="flex items-center gap-3">
                      {item.thumbnailDataUrl ? (
                        <img
                          src={item.thumbnailDataUrl}
                          alt={item.data?.title || item.fileName}
                          referrerPolicy="no-referrer"
                          className="h-11 w-9 shrink-0 rounded-xs border-2 border-block-blue/40 object-cover"
                        />
                      ) : (
                        <div className="flex h-11 w-9 shrink-0 items-center justify-center rounded-xs bg-block-indigo font-mono text-[10px] font-bold text-white">
                          DOC
                        </div>
                      )}
                      <div className="min-w-0">
                        <p className="truncate font-semibold text-ink">
                          {item.data?.title || item.fileName}
                        </p>
                        <p className="truncate text-xs text-ink-subtle">
                          {item.fileName}
                        </p>
                      </div>
                    </div>
                  </td>
                  <td className="hidden px-4 py-3 font-mono text-xs font-bold tabular-nums text-block-orange sm:table-cell">
                    {item.data?.totalWords ?? '—'}
                  </td>
                  <td className="hidden px-4 py-3 text-xs text-ink-muted md:table-cell">
                    {item.data?.detectedLanguage || item.languageHint}
                  </td>
                  <td className="hidden px-4 py-3 text-right font-mono text-xs tabular-nums text-ink-subtle sm:table-cell">
                    {formatBytes(item.sizeBytes)}
                  </td>
                  <td className="px-4 py-3">
                    <div className="flex items-center justify-end gap-2">
                      <button
                        type="button"
                        onClick={() => onOpen(item)}
                        className="inline-flex items-center gap-1 rounded-sm bg-block-emerald px-3 py-1.5 text-xs font-bold text-white hover:bg-block-emerald-dark whitespace-nowrap"
                      >
                        {copy.openScan}
                        <ArrowUpRight className="h-3.5 w-3.5" />
                      </button>
                      <button
                        type="button"
                        onClick={() => onDelete(item.id)}
                        className="inline-flex h-8 w-8 items-center justify-center rounded-sm bg-block-rose text-white hover:bg-block-rose-dark"
                        aria-label={copy.deleteScan}
                      >
                        <Trash2 className="h-4 w-4" />
                      </button>
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}
