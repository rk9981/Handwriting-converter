import { useEffect, useState } from 'react';
import { FolderDown, X } from 'lucide-react';
import type {
  FolderExportConfig,
  PreferredOutput,
  ScannedDocument,
  UiLocale,
} from '../types';
import { getCopy } from '../i18n';
import { buildFolderTreePreview, downloadExportFolder } from '../utils/exporters';

interface FolderExportModalProps {
  open: boolean;
  documents: ScannedDocument[];
  defaultFormat: PreferredOutput;
  locale: UiLocale;
  onClose: () => void;
}

export function FolderExportModal({
  open,
  documents,
  defaultFormat,
  locale,
  onClose,
}: FolderExportModalProps) {
  const copy = getCopy(locale);
  const today = new Date().toISOString().slice(0, 10);

  const [config, setConfig] = useState<FolderExportConfig>({
    folderName: `Handwriting_A4_${today}`,
    format: defaultFormat,
    combineFiles: false,
  });
  const [exporting, setExporting] = useState(false);

  useEffect(() => {
    if (open) {
      setConfig((prev) => ({ ...prev, format: defaultFormat }));
    }
  }, [open, defaultFormat]);

  if (!open) return null;

  const readyDocs = documents.filter((d) => d.status === 'done' && d.data);
  const treeLines = buildFolderTreePreview(readyDocs, config);

  const handleDownload = async () => {
    if (readyDocs.length === 0) return;
    setExporting(true);
    try {
      await downloadExportFolder(readyDocs, config);
      onClose();
    } finally {
      setExporting(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-ink/60 p-4 backdrop-blur-[2px]"
      role="dialog"
      aria-modal="true"
      aria-labelledby="folder-modal-title"
    >
      <div className="w-full max-w-lg overflow-hidden rounded-md border-4 border-block-plum bg-surface shadow-xl">
        <div className="flex items-center justify-between bg-block-plum px-5 py-4 text-white">
          <h2 id="folder-modal-title" className="font-display text-lg font-bold">
            {copy.folderModalTitle}
          </h2>
          <button
            type="button"
            onClick={onClose}
            className="inline-flex h-8 w-8 items-center justify-center rounded-sm bg-white/15 text-white hover:bg-white/25"
            aria-label={copy.closeBtn}
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="space-y-5 p-5">
          <div className="rounded-sm bg-block-indigo p-3.5 text-white">
            <label
              htmlFor="folder-name-input"
              className="mb-1.5 block text-xs font-bold"
            >
              {copy.folderNameLabel}
            </label>
            <input
              id="folder-name-input"
              type="text"
              value={config.folderName}
              onChange={(e) => setConfig({ ...config, folderName: e.target.value })}
              className="w-full rounded-sm bg-surface px-3 py-2 font-mono text-sm text-ink focus:outline-none"
            />
          </div>

          <div>
            <p className="mb-2 text-xs font-bold text-ink">
              {copy.folderFormatLabel}
            </p>
            <div className="grid grid-cols-3 gap-2.5">
              {[
                {
                  id: 'excel' as const,
                  label: copy.fmtExcel,
                  bg: 'bg-block-emerald hover:bg-block-emerald-dark',
                },
                {
                  id: 'word' as const,
                  label: copy.fmtWord,
                  bg: 'bg-block-blue hover:bg-block-blue-dark',
                },
                {
                  id: 'both' as const,
                  label: copy.fmtBoth,
                  bg: 'bg-block-plum hover:bg-block-plum-dark',
                },
              ].map((opt) => (
                <button
                  key={opt.id}
                  type="button"
                  onClick={() => setConfig({ ...config, format: opt.id })}
                  className={`rounded-sm px-3 py-3 text-xs font-bold text-white transition-all whitespace-nowrap ${
                    opt.bg
                  } ${
                    config.format === opt.id
                      ? 'ring-3 ring-offset-2 ring-ink'
                      : 'opacity-75 hover:opacity-100'
                  }`}
                >
                  {opt.label}
                </button>
              ))}
            </div>
          </div>

          {readyDocs.length > 1 && (
            <div className="grid grid-cols-2 gap-2.5">
              <button
                type="button"
                onClick={() => setConfig({ ...config, combineFiles: false })}
                className={`rounded-sm px-3 py-2.5 text-xs font-bold text-white transition-all ${
                  !config.combineFiles
                    ? 'bg-block-teal ring-2 ring-offset-2 ring-ink'
                    : 'bg-block-teal/65 hover:bg-block-teal'
                }`}
              >
                {copy.separateLabel}
              </button>
              <button
                type="button"
                onClick={() => setConfig({ ...config, combineFiles: true })}
                className={`rounded-sm px-3 py-2.5 text-xs font-bold text-white transition-all ${
                  config.combineFiles
                    ? 'bg-block-orange ring-2 ring-offset-2 ring-ink'
                    : 'bg-block-orange/65 hover:bg-block-orange'
                }`}
              >
                {copy.combineLabel}
              </button>
            </div>
          )}

          <pre className="max-h-40 overflow-auto rounded-sm border-2 border-block-plum/30 bg-canvas p-3 font-mono text-xs leading-relaxed text-ink">
            {treeLines.join('\n')}
          </pre>

          <div className="flex items-center justify-end gap-3">
            <button
              type="button"
              onClick={onClose}
              className="rounded-sm bg-block-rose px-4 py-2.5 text-xs font-bold text-white hover:bg-block-rose-dark whitespace-nowrap"
            >
              {copy.closeBtn}
            </button>
            <button
              type="button"
              onClick={handleDownload}
              disabled={exporting || readyDocs.length === 0}
              className="inline-flex items-center gap-2 rounded-sm bg-block-plum px-5 py-2.5 text-xs font-bold text-white hover:bg-block-plum-dark disabled:opacity-50 whitespace-nowrap"
            >
              <FolderDown className="h-4 w-4" />
              {exporting ? copy.exportingZip : copy.downloadFolder}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
