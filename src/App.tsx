import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  Camera,
  Check,
  Contrast,
  Copy,
  FileSpreadsheet,
  FileText,
  FolderDown,
  Plus,
  RefreshCw,
  RotateCw,
  Trash2,
  Upload,
  Wand2,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import type {
  DocumentLanguageHint,
  ExtractedContent,
  ExtractionMode,
  PreferredOutput,
  ScannedDocument,
  UiLocale,
} from './types';
import { getCopy } from './i18n';
import {
  createThumbnailDataUrl,
  formatBytes,
  inferImageMimeType,
  makeId,
  readFileAsDataUrl,
  rotateImageDataUrl,
  sanitizeFileName,
} from './utils/imageUtils';
import {
  computeWordStats,
  countCommas,
  countWordsInLine,
  tokenizeExactWithPunctuation,
} from './utils/wordCount';
import { runBrowserOcrFallback } from './utils/browserOcr';
import { downloadExcel, downloadWord } from './utils/exporters';
import { SpreadsheetEditor } from './components/SpreadsheetEditor';
import { WordDocumentEditor } from './components/WordDocumentEditor';
import { FolderExportModal } from './components/FolderExportView';
import { HistoryView } from './components/HistoryView';
import { CameraCaptureModal } from './components/CameraCaptureModal';

type AppView = 'workspace' | 'history';
type EditorTab = 'lines' | 'excel' | 'word' | 'count';

const HISTORY_STORAGE_KEY = 'handwriting_converter_history_v3';
const ACCEPTED_MIME_TYPES = [
  'image/jpeg',
  'image/png',
  'image/webp',
  'application/pdf',
];
const MAX_FILE_SIZE_BYTES = 12 * 1024 * 1024;

function loadSavedHistory(): ScannedDocument[] {
  try {
    const raw = localStorage.getItem(HISTORY_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function saveHistory(items: ScannedDocument[]) {
  try {
    const compact = items.slice(0, 20).map(({ previewDataUrl: _omitted, ...rest }) => rest);
    localStorage.setItem(HISTORY_STORAGE_KEY, JSON.stringify(compact));
  } catch {
    try {
      const minimal = items
        .slice(0, 10)
        .map(({ previewDataUrl: _a, thumbnailDataUrl: _b, ...rest }) => rest);
      localStorage.setItem(HISTORY_STORAGE_KEY, JSON.stringify(minimal));
    } catch {
      // Ignore storage quota errors
    }
  }
}

function getEffectiveText(content?: ExtractedContent): string {
  if (!content) return '';
  if (content.rawText && content.rawText.trim()) return content.rawText;
  if (content.lineByLine && content.lineByLine.length > 0) {
    return content.lineByLine.map((l) => l.text).join('\n');
  }
  return content.paragraphs
    .map((p) => (p.heading ? `${p.heading}\n${p.text}` : p.text))
    .join('\n');
}

export default function App() {
  const [locale, setLocale] = useState<UiLocale>('en');
  const [activeView, setActiveView] = useState<AppView>('workspace');
  const [documents, setDocuments] = useState<ScannedDocument[]>([]);
  const [activeDocId, setActiveDocId] = useState<string | null>(null);
  const [editorTab, setEditorTab] = useState<EditorTab>('excel');
  const [history, setHistory] = useState<ScannedDocument[]>(() => loadSavedHistory());

  const [languageHint, setLanguageHint] = useState<DocumentLanguageHint>('auto');
  const [extractionMode, setExtractionMode] = useState<ExtractionMode>('auto');
  const [preferredOutput, setPreferredOutput] = useState<PreferredOutput>('both');
  const [highAccuracy, setHighAccuracy] = useState<boolean>(false);
  const [isDragging, setIsDragging] = useState<boolean>(false);
  const [cameraOpen, setCameraOpen] = useState<boolean>(false);
  const [folderModalOpen, setFolderModalOpen] = useState<boolean>(false);
  const [zoom, setZoom] = useState<number>(1);
  const [copiedText, setCopiedText] = useState<boolean>(false);
  const [refineInput, setRefineInput] = useState<string>('');
  const [refining, setRefining] = useState<boolean>(false);
  const [bannerError, setBannerError] = useState<string | null>(null);

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const copy = getCopy(locale);

  const activeDoc = documents.find((d) => d.id === activeDocId) ?? documents[0] ?? null;
  const activeOutputChoice = activeDoc?.preferredOutput ?? preferredOutput;

  const activeStats = useMemo(
    () => computeWordStats(getEffectiveText(activeDoc?.data)),
    [activeDoc?.data]
  );

  const activeLines = useMemo(() => {
    const text = getEffectiveText(activeDoc?.data);
    if (!text) return [];
    return text
      .replace(/\r\n/g, '\n')
      .split('\n')
      .map((l) => l.trim())
      .filter((l) => l.length > 0)
      .map((lineText, idx) => ({
        lineNumber: idx + 1,
        text: lineText,
        wordCount: countWordsInLine(lineText),
        commaCount: countCommas(lineText),
        tokens: tokenizeExactWithPunctuation(lineText),
      }));
  }, [activeDoc?.data]);

  useEffect(() => {
    if (documents.length > 0 && !documents.some((d) => d.id === activeDocId)) {
      setActiveDocId(documents[0].id);
    }
  }, [documents, activeDocId]);

  const upsertHistoryItem = useCallback((doc: ScannedDocument) => {
    if (doc.status !== 'done' || !doc.data) return;
    setHistory((prev) => {
      const next = [doc, ...prev.filter((p) => p.id !== doc.id)].slice(0, 20);
      saveHistory(next);
      return next;
    });
  }, []);

  const runOcrForDocument = useCallback(
    async (
      doc: ScannedDocument,
      options?: {
        languageHint?: DocumentLanguageHint;
        mode?: ExtractionMode;
        rotation?: number;
        highContrast?: boolean;
        highAccuracy?: boolean;
      }
    ) => {
      if (!doc.previewDataUrl) {
        setDocuments((prev) =>
          prev.map((d) =>
            d.id === doc.id
              ? {
                  ...d,
                  status: 'error',
                  errorMessage: 'Original file not available for re-reading.',
                }
              : d
          )
        );
        return;
      }

      const targetLang = options?.languageHint ?? doc.languageHint;
      const targetMode = options?.mode ?? doc.mode;
      const targetRotation = options?.rotation ?? doc.rotation;
      const targetContrast = options?.highContrast ?? doc.highContrast;
      const targetAccuracy = options?.highAccuracy ?? highAccuracy;

      setDocuments((prev) =>
        prev.map((d) =>
          d.id === doc.id
            ? {
                ...d,
                status: 'processing',
                errorMessage: undefined,
                languageHint: targetLang,
                mode: targetMode,
                rotation: targetRotation,
                highContrast: targetContrast,
              }
            : d
        )
      );

      try {
        const executeAttempt = async (maxDim: number, quality: number) => {
          const processed = await rotateImageDataUrl(
            doc.previewDataUrl!,
            doc.mimeType,
            targetRotation,
            targetContrast,
            maxDim,
            quality
          );

          const response = await fetch('/api/ocr', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              dataBase64: processed.dataUrl,
              mimeType: processed.mimeType,
              languageHint: targetLang,
              mode: targetMode,
              highAccuracy: targetAccuracy,
            }),
          });

          const contentType = response.headers.get('content-type') || '';
          const rawBody = await response.text();
          if (!contentType.includes('application/json')) {
            const err = new Error('SERVER_UNAVAILABLE');
            (err as Error & { status?: number; code?: string }).status = response.status;
            (err as Error & { status?: number; code?: string }).code = 'SERVER_UNAVAILABLE';
            throw err;
          }
          const payload = JSON.parse(rawBody) as {
            result?: ExtractedContent;
            error?: string;
            code?: string;
          };

          if (!response.ok || !payload.result) {
            const err = new Error(
              payload.error || 'Could not finish reading this page. Please try again.'
            );
            (err as Error & { status?: number; code?: string }).status = response.status;
            (err as Error & { status?: number; code?: string }).code = payload.code;
            throw err;
          }
          return payload.result;
        };

        let result: ExtractedContent;
        try {
          result = await executeAttempt(1600, 0.84);
        } catch (firstErr) {
          const typedErr = firstErr as Error & { status?: number; code?: string };
          const status = typedErr?.status;
          const code = typedErr?.code;
          const needsBrowserFallback =
            code === 'MISSING_API_KEY' ||
            code === 'INVALID_API_KEY' ||
            code === 'SERVER_UNAVAILABLE' ||
            status === 404;

          if (needsBrowserFallback) {
            const processedForLocal = await rotateImageDataUrl(
              doc.previewDataUrl!,
              doc.mimeType,
              targetRotation,
              targetContrast,
              1600,
              0.88
            );
            result = await runBrowserOcrFallback(
              processedForLocal.dataUrl,
              processedForLocal.mimeType,
              targetLang
            );
          } else {
            const isPermanent = status === 400 || status === 401 || status === 403;
            if (isPermanent) {
              throw firstErr;
            }
            // Automatic retry with slightly smaller crisp JPEG for flaky networks or serverless timeouts
            await new Promise((r) => setTimeout(r, 450));
            try {
              result = await executeAttempt(1280, 0.78);
            } catch {
              const processedForLocal = await rotateImageDataUrl(
                doc.previewDataUrl!,
                doc.mimeType,
                targetRotation,
                targetContrast,
                1600,
                0.88
              );
              result = await runBrowserOcrFallback(
                processedForLocal.dataUrl,
                processedForLocal.mimeType,
                targetLang
              );
            }
          }
        }
        const updatedDoc: ScannedDocument = {
          ...doc,
          status: 'done',
          errorMessage: undefined,
          languageHint: targetLang,
          mode: targetMode,
          rotation: targetRotation,
          highContrast: targetContrast,
          data: result,
        };

        setDocuments((prev) => prev.map((d) => (d.id === doc.id ? updatedDoc : d)));
        upsertHistoryItem(updatedDoc);

        // Open exact line-by-line spelling/comma check right after upload so every word & comma is immediately verified
        if (doc.preferredOutput === 'excel' && result.tables.length > 0 && (result.documentType === 'table' || result.documentType === 'ledger')) {
          setEditorTab('excel');
        } else {
          setEditorTab('lines');
        }
      } catch (err) {
        const message =
          err instanceof Error ? err.message : 'Unexpected error while reading handwriting.';
        setDocuments((prev) =>
          prev.map((d) =>
            d.id === doc.id
              ? {
                  ...d,
                  status: 'error',
                  errorMessage: message,
                }
              : d
          )
        );
      }
    },
    [highAccuracy, upsertHistoryItem]
  );

  const enqueueFiles = useCallback(
    async (
      items: {
        fileName: string;
        mimeType: string;
        sizeBytes: number;
        dataUrl: string;
      }[]
    ) => {
      setBannerError(null);
      const validDocs: ScannedDocument[] = [];

      for (const item of items) {
        if (!ACCEPTED_MIME_TYPES.includes(item.mimeType)) {
          setBannerError(
            `Skipped "${item.fileName}". Supported formats: JPG, PNG, WEBP, and PDF.`
          );
          continue;
        }
        if (item.sizeBytes > MAX_FILE_SIZE_BYTES) {
          setBannerError(
            `Skipped "${item.fileName}". Each file must be under 12 MB.`
          );
          continue;
        }
        const thumbnailDataUrl = await createThumbnailDataUrl(item.dataUrl, item.mimeType);
        validDocs.push({
          id: makeId('doc'),
          fileName: item.fileName,
          mimeType: item.mimeType,
          sizeBytes: item.sizeBytes,
          createdAt: new Date().toISOString(),
          status: 'pending',
          previewDataUrl: item.dataUrl,
          thumbnailDataUrl,
          languageHint,
          mode: extractionMode,
          preferredOutput,
          rotation: 0,
          highContrast: false,
        });
      }

      if (validDocs.length === 0) return;

      setDocuments((prev) => [...prev, ...validDocs]);
      setActiveDocId(validDocs[0].id);
      setActiveView('workspace');

      // Process up to 2 pages concurrently for fast multi-page conversion
      const concurrency = 2;
      for (let i = 0; i < validDocs.length; i += concurrency) {
        const batch = validDocs.slice(i, i + concurrency);
        await Promise.all(batch.map((doc) => runOcrForDocument(doc)));
      }
    },
    [extractionMode, languageHint, preferredOutput, runOcrForDocument]
  );

  const handleFileList = useCallback(
    async (fileList: FileList | null) => {
      if (!fileList || fileList.length === 0) return;
      const entries = await Promise.all(
        Array.from(fileList).map(async (file) => ({
          fileName: file.name,
          mimeType: inferImageMimeType(file.name, file.type),
          sizeBytes: file.size,
          dataUrl: await readFileAsDataUrl(file),
        }))
      );
      await enqueueFiles(entries);
    },
    [enqueueFiles]
  );

  const handleCameraCapture = async (dataUrl: string, fileName: string) => {
    const approxSize = Math.round((dataUrl.length * 3) / 4);
    await enqueueFiles([
      {
        fileName,
        mimeType: 'image/jpeg',
        sizeBytes: approxSize,
        dataUrl,
      },
    ]);
  };

  const handleSetActiveOutputChoice = (choice: PreferredOutput) => {
    setPreferredOutput(choice);
    if (activeDoc) {
      const updated = { ...activeDoc, preferredOutput: choice };
      setDocuments((prev) => prev.map((d) => (d.id === activeDoc.id ? updated : d)));
      if (choice === 'word') {
        setEditorTab('word');
      } else if (choice === 'excel') {
        setEditorTab(activeDoc.data && activeDoc.data.tables.length > 0 ? 'excel' : 'lines');
      }
    }
  };

  const handleUpdateActiveData = (updated: ExtractedContent) => {
    if (!activeDoc) return;
    const stats = computeWordStats(getEffectiveText(updated));
    const synced: ExtractedContent = {
      ...updated,
      totalWords: stats.totalWords,
      totalLines: stats.totalLines,
      totalCommas: stats.totalCommas,
    };
    const nextDoc: ScannedDocument = { ...activeDoc, data: synced };
    setDocuments((prev) => prev.map((d) => (d.id === activeDoc.id ? nextDoc : d)));
    upsertHistoryItem(nextDoc);
  };

  const handleUpdateRawText = (nextRaw: string) => {
    if (!activeDoc?.data) return;
    const stats = computeWordStats(nextRaw);
    const nextLines = nextRaw
      .replace(/\r\n/g, '\n')
      .split('\n')
      .map((l) => l.trim())
      .filter(Boolean)
      .map((text, idx) => ({
        lineNumber: idx + 1,
        text,
        wordCount: countWordsInLine(text),
        commaCount: countCommas(text),
      }));

    handleUpdateActiveData({
      ...activeDoc.data,
      rawText: nextRaw,
      lineByLine: nextLines,
      totalWords: stats.totalWords,
      totalLines: stats.totalLines,
      totalCommas: stats.totalCommas,
    });
  };

  const handleRemoveDocument = (id: string) => {
    setDocuments((prev) => {
      const next = prev.filter((d) => d.id !== id);
      if (activeDocId === id) {
        setActiveDocId(next[0]?.id ?? null);
      }
      return next;
    });
  };

  const handleRotateActive = () => {
    if (!activeDoc) return;
    setDocuments((prev) =>
      prev.map((d) =>
        d.id === activeDoc.id ? { ...d, rotation: (d.rotation + 90) % 360 } : d
      )
    );
  };

  const handleToggleContrast = () => {
    if (!activeDoc) return;
    setDocuments((prev) =>
      prev.map((d) =>
        d.id === activeDoc.id ? { ...d, highContrast: !d.highContrast } : d
      )
    );
  };

  const handleCopyAllText = async () => {
    const text = getEffectiveText(activeDoc?.data);
    if (!text) return;
    try {
      await navigator.clipboard.writeText(text);
      setCopiedText(true);
      window.setTimeout(() => setCopiedText(false), 1800);
    } catch {
      // Ignore clipboard failures
    }
  };

  const handleRefine = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeDoc?.data || !refineInput.trim()) return;
    setRefining(true);
    setBannerError(null);
    try {
      const response = await fetch('/api/refine', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          currentData: activeDoc.data,
          instruction: refineInput.trim(),
        }),
      });
      const contentType = response.headers.get('content-type') || '';
      const rawBody = await response.text();
      if (!contentType.includes('application/json')) {
        throw new Error('Automatic cleanup is unavailable on this deployment. You can edit the text directly below.');
      }
      const payload = JSON.parse(rawBody) as {
        result?: ExtractedContent;
        error?: string;
      };
      if (!response.ok || !payload.result) {
        throw new Error(payload.error || 'Could not apply update.');
      }
      handleUpdateActiveData(payload.result);
      setRefineInput('');
    } catch (err) {
      setBannerError(err instanceof Error ? err.message : 'Update failed.');
    } finally {
      setRefining(false);
    }
  };

  const handleOpenFromHistory = (savedDoc: ScannedDocument) => {
    setDocuments((prev) => {
      const exists = prev.some((d) => d.id === savedDoc.id);
      return exists ? prev : [savedDoc, ...prev];
    });
    setActiveDocId(savedDoc.id);
    setPreferredOutput(savedDoc.preferredOutput || 'excel');
    setActiveView('workspace');
  };

  const handleDeleteHistory = (id: string) => {
    setHistory((prev) => {
      const next = prev.filter((item) => item.id !== id);
      saveHistory(next);
      return next;
    });
  };

  const handleClearHistory = () => {
    setHistory([]);
    try {
      localStorage.removeItem(HISTORY_STORAGE_KEY);
    } catch {
      // Ignore
    }
  };

  const readyCount = documents.filter((d) => d.status === 'done' && d.data).length;

  return (
    /* Full 4-sided colorful border ribbon frame around the entire website */
    <div className="colored-page-frame">
      <div className="flex min-h-[calc(100vh-16px)] flex-col bg-surface text-ink">
        <input
          ref={fileInputRef}
          type="file"
          multiple
          accept="image/jpeg,image/png,image/webp,application/pdf"
          className="hidden"
          onChange={(e) => {
            handleFileList(e.target.files);
            e.target.value = '';
          }}
        />

        {/* Solid Colored Top Header Bar with Pure White Lettering */}
        <header className="sticky top-0 z-30 bg-block-indigo text-white shadow-sm">
          <div className="mx-auto flex h-16 max-w-[1440px] items-center justify-between gap-6 px-4 sm:px-6 lg:px-8">
            <a
              href="#upload"
              onClick={(e) => {
                e.preventDefault();
                setActiveView('workspace');
              }}
              className="font-display text-xl font-bold tracking-tight text-white whitespace-nowrap shrink-0"
            >
              {copy.brandTitle}
            </a>

            <nav className="flex items-center gap-6 text-sm font-semibold">
              <button
                type="button"
                onClick={() => setActiveView('workspace')}
                className={`border-b-2 py-1 text-white transition-opacity whitespace-nowrap shrink-0 ${
                  activeView === 'workspace'
                    ? 'border-white opacity-100'
                    : 'border-transparent opacity-80 hover:opacity-100'
                }`}
              >
                {copy.navUpload}
              </button>
              <button
                type="button"
                onClick={() => setActiveView('history')}
                className={`border-b-2 py-1 text-white transition-opacity whitespace-nowrap shrink-0 ${
                  activeView === 'history'
                    ? 'border-white opacity-100'
                    : 'border-transparent opacity-80 hover:opacity-100'
                }`}
              >
                {copy.navHistory}
                {history.length > 0 && (
                  <span className="ml-1.5 font-mono text-xs tabular-nums text-white/85">
                    {history.length}
                  </span>
                )}
              </button>
            </nav>

            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              className="rounded-sm bg-block-emerald px-4 py-2 text-sm font-bold text-white transition-colors hover:bg-block-emerald-dark whitespace-nowrap shrink-0"
            >
              {copy.newScan}
            </button>
          </div>
        </header>

        <main className="mx-auto w-full max-w-[1440px] flex-1 bg-canvas px-4 py-6 sm:px-6 lg:px-8 lg:py-8">
          {bannerError && (
            <div
              role="alert"
              className="mb-6 flex items-center justify-between gap-4 rounded-sm bg-block-rose px-4 py-3 text-sm font-semibold text-white"
            >
              <div className="flex items-center gap-2.5">
                <AlertTriangle className="h-4 w-4 shrink-0" />
                <span>{bannerError}</span>
              </div>
              <button
                type="button"
                onClick={() => setBannerError(null)}
                className="rounded-xs bg-white/20 px-2.5 py-1 text-xs font-bold text-white hover:bg-white/30 whitespace-nowrap"
              >
                Dismiss
              </button>
            </div>
          )}

          {activeView === 'history' && (
            <HistoryView
              history={history}
              locale={locale}
              onOpen={handleOpenFromHistory}
              onDelete={handleDeleteHistory}
              onClearAll={handleClearHistory}
            />
          )}

          {activeView === 'workspace' && (
            <div className="space-y-6">
              {/* Compact Language Switcher & Active Actions */}
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="flex items-center gap-1 rounded-sm bg-block-blue p-1">
                  <button
                    type="button"
                    onClick={() => setLocale('en')}
                    className={`rounded-xs px-3 py-1.5 text-xs font-bold transition-colors whitespace-nowrap ${
                      locale === 'en'
                        ? 'bg-white text-block-blue'
                        : 'text-white hover:bg-white/15'
                    }`}
                  >
                    English
                  </button>
                  <button
                    type="button"
                    onClick={() => setLocale('hi')}
                    className={`rounded-xs px-3 py-1.5 text-xs font-bold transition-colors whitespace-nowrap ${
                      locale === 'hi'
                        ? 'bg-white text-block-blue'
                        : 'text-white hover:bg-white/15'
                    }`}
                  >
                    हिंदी
                  </button>
                </div>

                {documents.length > 0 && (
                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      onClick={() => fileInputRef.current?.click()}
                      className="inline-flex items-center gap-1.5 rounded-sm bg-block-teal px-3.5 py-2 text-xs font-bold text-white hover:bg-block-teal-dark whitespace-nowrap"
                    >
                      <Plus className="h-3.5 w-3.5" />
                      {copy.addMore}
                    </button>
                    <button
                      type="button"
                      onClick={() => setCameraOpen(true)}
                      className="inline-flex items-center gap-1.5 rounded-sm bg-block-amber px-3.5 py-2 text-xs font-bold text-white hover:bg-block-amber-dark whitespace-nowrap"
                    >
                      <Camera className="h-3.5 w-3.5" />
                      {copy.openCamera}
                    </button>
                    {readyCount > 0 && (
                      <button
                        type="button"
                        onClick={() => setFolderModalOpen(true)}
                        className="inline-flex items-center gap-1.5 rounded-sm bg-block-plum px-4 py-2 text-xs font-bold text-white hover:bg-block-plum-dark whitespace-nowrap"
                      >
                        <FolderDown className="h-3.5 w-3.5" />
                        {copy.downloadFolder}
                      </button>
                    )}
                  </div>
                )}
              </div>

              {documents.length === 0 ? (
                /* Front Screen: All Rectangular Blocks Solid Colored with Crisp White Lettering */
                <section className="mx-auto flex max-w-4xl flex-col gap-5 py-2 sm:py-4">
                  {/* Solid Colored Big Title Block */}
                  <div className="rounded-sm bg-block-indigo px-6 py-8 text-center text-white shadow-sm sm:px-10 sm:py-10">
                    <h1 className="text-balance font-display text-4xl font-bold leading-tight tracking-tight text-white sm:text-6xl">
                      {copy.heroTitle}
                    </h1>
                    <p className="mx-auto mt-3 max-w-2xl text-sm leading-relaxed text-white/95 sm:text-base">
                      {copy.heroSubtitle}
                    </p>
                  </div>

                  {/* Step 1: Choose Output Format (Excel / Word / Both) — Solid Different Colors */}
                  <div>
                    <p className="mb-2 text-center text-xs font-bold uppercase tracking-wide text-ink">
                      {copy.outputChoiceLabel}
                    </p>
                    <div className="grid gap-3 sm:grid-cols-3">
                      <button
                        type="button"
                        onClick={() => setPreferredOutput('excel')}
                        className={`flex flex-col items-center justify-center rounded-sm bg-block-emerald px-4 py-4 text-white transition-all hover:bg-block-emerald-dark ${
                          preferredOutput === 'excel'
                            ? 'ring-4 ring-offset-2 ring-ink'
                            : 'opacity-85 hover:opacity-100'
                        }`}
                      >
                        <div className="flex items-center gap-2">
                          <FileSpreadsheet className="h-5 w-5" />
                          <span className="font-display text-base font-bold">
                            {copy.outExcel}
                          </span>
                          {preferredOutput === 'excel' && (
                            <Check className="h-4 w-4 stroke-[3]" />
                          )}
                        </div>
                        <span className="mt-1 text-xs text-white/90">
                          {copy.outExcelSub}
                        </span>
                      </button>

                      <button
                        type="button"
                        onClick={() => setPreferredOutput('word')}
                        className={`flex flex-col items-center justify-center rounded-sm bg-block-blue px-4 py-4 text-white transition-all hover:bg-block-blue-dark ${
                          preferredOutput === 'word'
                            ? 'ring-4 ring-offset-2 ring-ink'
                            : 'opacity-85 hover:opacity-100'
                        }`}
                      >
                        <div className="flex items-center gap-2">
                          <FileText className="h-5 w-5" />
                          <span className="font-display text-base font-bold">
                            {copy.outWord}
                          </span>
                          {preferredOutput === 'word' && (
                            <Check className="h-4 w-4 stroke-[3]" />
                          )}
                        </div>
                        <span className="mt-1 text-xs text-white/90">
                          {copy.outWordSub}
                        </span>
                      </button>

                      <button
                        type="button"
                        onClick={() => setPreferredOutput('both')}
                        className={`flex flex-col items-center justify-center rounded-sm bg-block-plum px-4 py-4 text-white transition-all hover:bg-block-plum-dark ${
                          preferredOutput === 'both'
                            ? 'ring-4 ring-offset-2 ring-ink'
                            : 'opacity-85 hover:opacity-100'
                        }`}
                      >
                        <div className="flex items-center gap-2">
                          <FolderDown className="h-5 w-5" />
                          <span className="font-display text-base font-bold">
                            {copy.outBoth}
                          </span>
                          {preferredOutput === 'both' && (
                            <Check className="h-4 w-4 stroke-[3]" />
                          )}
                        </div>
                        <span className="mt-1 text-xs text-white/90">
                          {copy.outBothSub}
                        </span>
                      </button>
                    </div>
                  </div>

                  {/* Language & Type Solid Colored Rectangles */}
                  <div className="grid gap-3 sm:grid-cols-2">
                    <div className="rounded-sm bg-block-teal p-4 text-white">
                      <label
                        htmlFor="lang-hint-select"
                        className="mb-1.5 block text-xs font-bold text-white"
                      >
                        {copy.scriptLabel}
                      </label>
                      <select
                        id="lang-hint-select"
                        value={languageHint}
                        onChange={(e) =>
                          setLanguageHint(e.target.value as DocumentLanguageHint)
                        }
                        className="w-full rounded-xs bg-surface px-3 py-2 text-sm font-semibold text-ink focus:outline-none"
                      >
                        <option value="auto">{copy.langAuto}</option>
                        <option value="hindi">{copy.langHindi}</option>
                        <option value="english">{copy.langEnglish}</option>
                        <option value="hinglish">{copy.langHinglish}</option>
                        <option value="numbers_tables">{copy.langNumbers}</option>
                      </select>
                    </div>

                    <div className="rounded-sm bg-block-rose p-4 text-white">
                      <label
                        htmlFor="mode-select"
                        className="mb-1.5 block text-xs font-bold text-white"
                      >
                        {copy.modeLabel}
                      </label>
                      <select
                        id="mode-select"
                        value={extractionMode}
                        onChange={(e) =>
                          setExtractionMode(e.target.value as ExtractionMode)
                        }
                        className="w-full rounded-xs bg-surface px-3 py-2 text-sm font-semibold text-ink focus:outline-none"
                      >
                        <option value="auto">{copy.modeAuto}</option>
                        <option value="document">{copy.modeDocument}</option>
                        <option value="ledger">{copy.modeLedger}</option>
                        <option value="table">{copy.modeTable}</option>
                      </select>
                    </div>
                  </div>

                  {/* Solid Colored Upload File Rectangle */}
                  <div
                    onDragOver={(e) => {
                      e.preventDefault();
                      setIsDragging(true);
                    }}
                    onDragLeave={() => setIsDragging(false)}
                    onDrop={(e) => {
                      e.preventDefault();
                      setIsDragging(false);
                      handleFileList(e.dataTransfer.files);
                    }}
                    className={`rounded-sm px-6 py-10 text-center text-white transition-colors sm:py-12 ${
                      isDragging ? 'bg-block-emerald' : 'bg-block-orange'
                    }`}
                  >
                    <div className="mx-auto flex h-14 w-14 items-center justify-center rounded-sm bg-white/20 text-white">
                      <Upload className="h-7 w-7" />
                    </div>

                    <h2 className="mt-4 font-display text-2xl font-bold text-white">
                      {copy.dropTitle}
                    </h2>
                    <p className="mt-1 text-sm text-white/90">{copy.dropSubtitle}</p>

                    <div className="mt-6 flex flex-wrap items-center justify-center gap-3">
                      <button
                        type="button"
                        onClick={() => fileInputRef.current?.click()}
                        className="inline-flex items-center gap-2 rounded-sm bg-white px-7 py-3 text-base font-bold text-block-orange transition-colors hover:bg-orange-50 whitespace-nowrap"
                      >
                        <Upload className="h-5 w-5" />
                        {copy.chooseFiles}
                      </button>
                      <button
                        type="button"
                        onClick={() => setCameraOpen(true)}
                        className="inline-flex items-center gap-2 rounded-sm bg-block-indigo px-6 py-3 text-base font-bold text-white transition-colors hover:bg-block-indigo-dark whitespace-nowrap"
                      >
                        <Camera className="h-5 w-5" />
                        {copy.openCamera}
                      </button>
                    </div>

                    <label className="mt-5 inline-flex cursor-pointer items-center gap-2 rounded-sm bg-white/15 px-3.5 py-1.5 text-xs font-bold text-white">
                      <input
                        type="checkbox"
                        checked={highAccuracy}
                        onChange={(e) => setHighAccuracy(e.target.checked)}
                        className="h-3.5 w-3.5 accent-white"
                      />
                      <span>{copy.highAccuracy}</span>
                    </label>
                  </div>
                </section>
              ) : (
                /* Active Workspace after Upload */
                <div className="space-y-5">
                  {documents.length > 1 && (
                    <div className="flex items-center gap-2.5 overflow-x-auto pb-1">
                      {documents.map((doc, idx) => {
                        const isSelected = activeDoc?.id === doc.id;
                        return (
                          <button
                            key={doc.id}
                            type="button"
                            onClick={() => {
                              setActiveDocId(doc.id);
                              setZoom(1);
                            }}
                            className={`flex shrink-0 items-center gap-2.5 rounded-sm px-3 py-2 text-left text-white transition-all ${
                              isSelected
                                ? 'bg-block-indigo ring-2 ring-offset-1 ring-ink'
                                : 'bg-block-indigo/75 hover:bg-block-indigo'
                            }`}
                          >
                            {doc.thumbnailDataUrl ? (
                              <img
                                src={doc.thumbnailDataUrl}
                                alt={doc.fileName}
                                referrerPolicy="no-referrer"
                                className="h-9 w-7 rounded-xs border border-white/40 object-cover"
                              />
                            ) : (
                              <div className="flex h-9 w-7 items-center justify-center rounded-xs bg-white/20 font-mono text-[9px] font-bold text-white">
                                PDF
                              </div>
                            )}
                            <div className="max-w-[140px]">
                              <p className="truncate text-xs font-bold text-white">
                                {idx + 1}. {doc.data?.title || doc.fileName}
                              </p>
                              <p className="font-mono text-[11px] tabular-nums text-white/85">
                                {doc.status === 'processing'
                                  ? copy.scanning
                                  : doc.status === 'error'
                                    ? copy.failed
                                    : doc.data
                                      ? `${doc.data.totalWords} words`
                                      : copy.queued}
                              </p>
                            </div>
                          </button>
                        );
                      })}
                    </div>
                  )}

                  {activeDoc && (
                    <div className="grid items-start gap-6 lg:grid-cols-12">
                      {/* Left: Original Image Frame */}
                      <div className="overflow-hidden rounded-sm border-2 border-block-indigo bg-surface lg:sticky lg:top-20 lg:col-span-5">
                        <div className="flex flex-wrap items-center justify-between gap-2 bg-block-indigo px-3 py-2.5 text-white">
                          <div className="flex items-center gap-1">
                            <button
                              type="button"
                              onClick={() =>
                                setZoom((z) => Math.max(0.6, +(z - 0.2).toFixed(1)))
                              }
                              className="inline-flex h-8 w-8 items-center justify-center rounded-xs bg-white/15 text-white hover:bg-white/25"
                              aria-label="Zoom out"
                            >
                              <ZoomOut className="h-4 w-4" />
                            </button>
                            <span className="min-w-[44px] text-center font-mono text-xs font-bold tabular-nums">
                              {Math.round(zoom * 100)}%
                            </span>
                            <button
                              type="button"
                              onClick={() =>
                                setZoom((z) => Math.min(2.4, +(z + 0.2).toFixed(1)))
                              }
                              className="inline-flex h-8 w-8 items-center justify-center rounded-xs bg-white/15 text-white hover:bg-white/25"
                              aria-label="Zoom in"
                            >
                              <ZoomIn className="h-4 w-4" />
                            </button>
                            <button
                              type="button"
                              onClick={() => setZoom(1)}
                              className="ml-1 rounded-xs bg-white/15 px-2 py-1 text-xs font-bold text-white hover:bg-white/25 whitespace-nowrap"
                            >
                              {copy.zoomFit}
                            </button>
                          </div>

                          <div className="flex items-center gap-1">
                            <button
                              type="button"
                              onClick={handleRotateActive}
                              className="inline-flex h-8 w-8 items-center justify-center rounded-xs bg-white/15 text-white hover:bg-white/25"
                              title={copy.rotateBtn}
                              aria-label={copy.rotateBtn}
                            >
                              <RotateCw className="h-3.5 w-3.5" />
                            </button>
                            <button
                              type="button"
                              onClick={handleToggleContrast}
                              className={`inline-flex h-8 w-8 items-center justify-center rounded-xs ${
                                activeDoc.highContrast
                                  ? 'bg-white text-block-indigo'
                                  : 'bg-white/15 text-white hover:bg-white/25'
                              }`}
                              title={copy.contrastToggle}
                              aria-label={copy.contrastToggle}
                            >
                              <Contrast className="h-3.5 w-3.5" />
                            </button>
                            <button
                              type="button"
                              onClick={() => handleRemoveDocument(activeDoc.id)}
                              className="inline-flex h-8 w-8 items-center justify-center rounded-xs bg-block-rose text-white hover:bg-block-rose-dark"
                              title={copy.removePage}
                              aria-label={copy.removePage}
                            >
                              <Trash2 className="h-3.5 w-3.5" />
                            </button>
                          </div>
                        </div>

                        <div className="max-h-[580px] overflow-auto bg-canvas p-4">
                          {activeDoc.previewDataUrl ? (
                            activeDoc.mimeType === 'application/pdf' ? (
                              <iframe
                                src={activeDoc.previewDataUrl}
                                title={activeDoc.fileName}
                                className="h-[520px] w-full rounded-sm border border-line bg-surface"
                              />
                            ) : (
                              <div className="flex min-h-[360px] items-center justify-center">
                                <img
                                  src={activeDoc.previewDataUrl}
                                  alt={activeDoc.fileName}
                                  referrerPolicy="no-referrer"
                                  style={{
                                    transform: `scale(${zoom}) rotate(${activeDoc.rotation}deg)`,
                                    filter: activeDoc.highContrast
                                      ? 'contrast(1.32) brightness(1.04)'
                                      : undefined,
                                  }}
                                  className="max-h-[520px] w-auto origin-center rounded-sm shadow-xs transition-transform duration-150"
                                />
                              </div>
                            )
                          ) : (
                            <div className="flex min-h-[240px] flex-col items-center justify-center text-center text-sm text-ink-muted">
                              {activeDoc.thumbnailDataUrl && (
                                <img
                                  src={activeDoc.thumbnailDataUrl}
                                  alt={activeDoc.fileName}
                                  referrerPolicy="no-referrer"
                                  className="mb-3 max-h-56 rounded-sm border border-line"
                                />
                              )}
                              <p className="text-xs text-ink-subtle">
                                Opened from history. Upload original file again to re-read.
                              </p>
                            </div>
                          )}
                        </div>

                        {activeDoc.previewDataUrl && (
                          <div className="flex flex-wrap items-center justify-between gap-2 bg-block-teal px-3 py-2.5">
                            <select
                              value={activeDoc.languageHint}
                              onChange={(e) => {
                                const nextLang = e.target.value as DocumentLanguageHint;
                                setDocuments((prev) =>
                                  prev.map((d) =>
                                    d.id === activeDoc.id
                                      ? { ...d, languageHint: nextLang }
                                      : d
                                  )
                                );
                              }}
                              className="rounded-xs bg-surface px-2.5 py-1.5 text-xs font-semibold text-ink focus:outline-none"
                              aria-label={copy.scriptLabel}
                            >
                              <option value="auto">{copy.langAuto}</option>
                              <option value="hindi">{copy.langHindi}</option>
                              <option value="english">{copy.langEnglish}</option>
                              <option value="hinglish">{copy.langHinglish}</option>
                              <option value="numbers_tables">{copy.langNumbers}</option>
                            </select>

                            <button
                              type="button"
                              disabled={activeDoc.status === 'processing'}
                              onClick={() =>
                                runOcrForDocument(activeDoc, { highAccuracy: true })
                              }
                              className="inline-flex items-center gap-1.5 rounded-xs bg-white px-3.5 py-1.5 text-xs font-bold text-block-teal hover:bg-teal-50 disabled:opacity-60 whitespace-nowrap"
                            >
                              <RefreshCw
                                className={`h-3.5 w-3.5 ${
                                  activeDoc.status === 'processing' ? 'animate-spin' : ''
                                }`}
                              />
                              {copy.rereadPage}
                            </button>
                          </div>
                        )}
                      </div>

                      {/* Right: Exact Counts, Format Choice, A4 Preview & Downloads */}
                      <div className="space-y-4 lg:col-span-7">
                        {activeDoc.status === 'processing' ||
                        activeDoc.status === 'pending' ? (
                          <div className="rounded-sm bg-block-indigo p-6 text-white">
                            <div className="flex items-center gap-3 text-sm font-bold">
                              <RefreshCw className="h-4 w-4 animate-spin" />
                              <span>
                                {activeDoc.status === 'processing'
                                  ? copy.scanning
                                  : copy.queued}
                              </span>
                            </div>
                            <div className="mt-5 space-y-2.5">
                              <div className="h-5 w-2/3 animate-pulse rounded-xs bg-white/25" />
                              <div className="h-9 w-full animate-pulse rounded-xs bg-white/20" />
                              <div className="h-9 w-full animate-pulse rounded-xs bg-white/20" />
                              <div className="h-9 w-full animate-pulse rounded-xs bg-white/20" />
                            </div>
                          </div>
                        ) : activeDoc.status === 'error' ? (
                          <div className="rounded-sm bg-block-rose p-6 text-white">
                            <div className="flex items-start gap-3">
                              <AlertTriangle className="mt-0.5 h-5 w-5 shrink-0" />
                              <div>
                                <h3 className="text-sm font-bold">{copy.failed}</h3>
                                <p className="mt-1 text-sm text-white/95">
                                  {activeDoc.errorMessage}
                                </p>
                                {activeDoc.previewDataUrl && (
                                  <button
                                    type="button"
                                    onClick={() => runOcrForDocument(activeDoc)}
                                    className="mt-4 inline-flex items-center gap-1.5 rounded-sm bg-white px-4 py-2 text-xs font-bold text-block-rose hover:bg-rose-50 whitespace-nowrap"
                                  >
                                    <RefreshCw className="h-3.5 w-3.5" />
                                    {copy.rereadPage}
                                  </button>
                                )}
                              </div>
                            </div>
                          </div>
                        ) : activeDoc.data ? (
                          <>
                            {/* 4 Solid Distinctly Colored Word & Comma Count Tiles */}
                            <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
                              <div className="rounded-sm bg-block-indigo p-3 text-white">
                                <p className="text-[11px] font-semibold text-white/90">
                                  {copy.totalLinesLabel}
                                </p>
                                <p className="mt-0.5 font-mono text-2xl font-bold tabular-nums">
                                  {activeStats.totalLines}
                                </p>
                              </div>
                              <div className="rounded-sm bg-block-orange p-3 text-white">
                                <p className="text-[11px] font-semibold text-white/90">
                                  {copy.totalWordsLabel}
                                </p>
                                <p className="mt-0.5 font-mono text-2xl font-bold tabular-nums">
                                  {activeStats.totalWords}
                                </p>
                              </div>
                              <div className="rounded-sm bg-block-rose p-3 text-white">
                                <p className="text-[11px] font-semibold text-white/90">
                                  {copy.totalCommasLabel}
                                </p>
                                <p className="mt-0.5 font-mono text-2xl font-bold tabular-nums">
                                  {activeStats.totalCommas}
                                </p>
                              </div>
                              <div className="rounded-sm bg-block-plum p-3 text-white">
                                <p className="text-[11px] font-semibold text-white/90">
                                  {copy.repeatsLabel}
                                </p>
                                <p className="mt-0.5 font-mono text-2xl font-bold tabular-nums">
                                  {activeStats.repeatedWords.length}
                                </p>
                              </div>
                            </div>

                            {/* Medium-Sized Solid Colored Excel & Word Folder Cards (Compulsory Display) */}
                            <div className="space-y-3">
                              <div className="grid gap-3 sm:grid-cols-2">
                                <div className="flex min-h-[132px] flex-col justify-between rounded-sm bg-block-emerald p-4 text-white shadow-sm">
                                  <div className="flex items-start gap-3">
                                    <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-sm bg-white/20">
                                      <FileSpreadsheet className="h-6 w-6 text-white" />
                                    </div>
                                    <div className="min-w-0">
                                      <p className="text-[11px] font-semibold uppercase tracking-wide text-white/85">
                                        {copy.excelFolderLabel}
                                      </p>
                                      <p className="truncate font-display text-sm font-bold text-white">
                                        {sanitizeFileName(activeDoc.data.title)}_A4.xlsx
                                      </p>
                                      <p className="mt-0.5 font-mono text-[11px] tabular-nums text-white/90">
                                        A4 · {activeStats.totalLines} lines · {activeStats.totalWords} words · {activeStats.totalCommas} ,
                                      </p>
                                    </div>
                                  </div>
                                  <div className="mt-3 flex items-center gap-2">
                                    <button
                                      type="button"
                                      onClick={() => downloadExcel(activeDoc.data!)}
                                      className="flex-1 rounded-xs bg-white px-3 py-2 text-xs font-bold text-block-emerald hover:bg-emerald-50 whitespace-nowrap"
                                    >
                                      {copy.clickDownload} (.xlsx)
                                    </button>
                                    <button
                                      type="button"
                                      onClick={() => setEditorTab('excel')}
                                      className="rounded-xs bg-white/20 px-3 py-2 text-xs font-bold text-white hover:bg-white/30 whitespace-nowrap"
                                    >
                                      Open
                                    </button>
                                  </div>
                                </div>

                                <div className="flex min-h-[132px] flex-col justify-between rounded-sm bg-block-blue p-4 text-white shadow-sm">
                                  <div className="flex items-start gap-3">
                                    <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-sm bg-white/20">
                                      <FileText className="h-6 w-6 text-white" />
                                    </div>
                                    <div className="min-w-0">
                                      <p className="text-[11px] font-semibold uppercase tracking-wide text-white/85">
                                        {copy.wordFolderLabel}
                                      </p>
                                      <p className="truncate font-display text-sm font-bold text-white">
                                        {sanitizeFileName(activeDoc.data.title)}_A4.docx
                                      </p>
                                      <p className="mt-0.5 font-mono text-[11px] tabular-nums text-white/90">
                                        A4 · {activeStats.totalLines} lines · {activeStats.totalWords} words · {activeStats.totalCommas} ,
                                      </p>
                                    </div>
                                  </div>
                                  <div className="mt-3 flex items-center gap-2">
                                    <button
                                      type="button"
                                      onClick={() =>
                                        downloadWord(activeDoc.data!, activeDoc.fileName)
                                      }
                                      className="flex-1 rounded-xs bg-white px-3 py-2 text-xs font-bold text-block-blue hover:bg-blue-50 whitespace-nowrap"
                                    >
                                      {copy.clickDownload} (.docx)
                                    </button>
                                    <button
                                      type="button"
                                      onClick={() => setEditorTab('word')}
                                      className="rounded-xs bg-white/20 px-3 py-2 text-xs font-bold text-white hover:bg-white/30 whitespace-nowrap"
                                    >
                                      Open
                                    </button>
                                  </div>
                                </div>
                              </div>

                              <div className="flex flex-wrap items-center justify-between gap-3 rounded-sm bg-block-plum px-4 py-3 text-white shadow-sm">
                                <div className="flex min-w-0 items-center gap-3">
                                  <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-sm bg-white/20">
                                    <FolderDown className="h-5 w-5 text-white" />
                                  </div>
                                  <div className="min-w-0">
                                    <p className="truncate font-display text-sm font-bold text-white">
                                      {sanitizeFileName(activeDoc.data.title)}_A4.zip
                                    </p>
                                    <p className="text-[11px] text-white/90">
                                      {copy.zipFolderLabel} · {copy.a4Label}
                                    </p>
                                  </div>
                                </div>
                                <button
                                  type="button"
                                  onClick={() => setFolderModalOpen(true)}
                                  className="rounded-xs bg-white px-4 py-2 text-xs font-bold text-block-plum hover:bg-violet-50 whitespace-nowrap"
                                >
                                  {copy.downloadFolder}
                                </button>
                              </div>
                            </div>

                            {/* Output Title & Format Switch Block */}
                            <div className="rounded-sm border-2 border-block-indigo bg-surface p-4">
                              <div className="flex flex-wrap items-center justify-between gap-3">
                                <div className="min-w-0 flex-1">
                                  <input
                                    type="text"
                                    value={activeDoc.data.title}
                                    onChange={(e) =>
                                      handleUpdateActiveData({
                                        ...activeDoc.data!,
                                        title: e.target.value,
                                      })
                                    }
                                    className="w-full bg-transparent font-display text-xl font-bold text-ink focus:outline-none"
                                    aria-label={copy.documentTitleLabel}
                                  />
                                  <p className="mt-0.5 text-xs text-ink-muted">
                                    {activeDoc.data.detectedLanguage} ·{' '}
                                    {formatBytes(activeDoc.sizeBytes)} · {copy.a4Label}
                                  </p>
                                </div>

                                <div className="flex items-center gap-1.5">
                                  {(
                                    [
                                      { id: 'excel', label: 'Excel', bg: 'bg-block-emerald' },
                                      { id: 'word', label: 'Word', bg: 'bg-block-blue' },
                                      { id: 'both', label: 'Both', bg: 'bg-block-plum' },
                                    ] as const
                                  ).map((opt) => (
                                    <button
                                      key={opt.id}
                                      type="button"
                                      onClick={() => handleSetActiveOutputChoice(opt.id)}
                                      className={`rounded-xs px-2.5 py-1.5 text-xs font-bold text-white transition-all whitespace-nowrap ${opt.bg} ${
                                        activeOutputChoice === opt.id
                                          ? 'ring-2 ring-offset-1 ring-ink'
                                          : 'opacity-65 hover:opacity-100'
                                      }`}
                                    >
                                      {opt.label}
                                    </button>
                                  ))}
                                </div>
                              </div>

                              {activeDoc.data.confidenceNotes.length > 0 && (
                                <div className="mt-3 rounded-sm bg-block-amber px-3.5 py-2.5 text-white">
                                  <p className="text-xs font-bold">
                                    {copy.checkNotesTitle}
                                  </p>
                                  <ul className="mt-1 list-disc space-y-0.5 pl-4 text-xs text-white/95">
                                    {activeDoc.data.confidenceNotes.map((note, i) => (
                                      <li key={i}>{note}</li>
                                    ))}
                                  </ul>
                                </div>
                              )}

                              {/* 4 Solid Colored Navigation Tabs with White Lettering */}
                              <div className="mt-4 grid grid-cols-2 gap-2 sm:grid-cols-4">
                                <button
                                  type="button"
                                  onClick={() => setEditorTab('lines')}
                                  className={`rounded-sm bg-block-indigo px-3 py-2 text-xs font-bold text-white transition-all whitespace-nowrap ${
                                    editorTab === 'lines'
                                      ? 'ring-2 ring-offset-1 ring-ink'
                                      : 'opacity-75 hover:opacity-100'
                                  }`}
                                >
                                  {copy.tabLines} ({activeStats.totalLines})
                                </button>
                                <button
                                  type="button"
                                  onClick={() => setEditorTab('excel')}
                                  className={`rounded-sm bg-block-emerald px-3 py-2 text-xs font-bold text-white transition-all whitespace-nowrap ${
                                    editorTab === 'excel'
                                      ? 'ring-2 ring-offset-1 ring-ink'
                                      : 'opacity-75 hover:opacity-100'
                                  }`}
                                >
                                  {copy.tabExcel}
                                </button>
                                <button
                                  type="button"
                                  onClick={() => setEditorTab('word')}
                                  className={`rounded-sm bg-block-blue px-3 py-2 text-xs font-bold text-white transition-all whitespace-nowrap ${
                                    editorTab === 'word'
                                      ? 'ring-2 ring-offset-1 ring-ink'
                                      : 'opacity-75 hover:opacity-100'
                                  }`}
                                >
                                  {copy.tabWord}
                                </button>
                                <button
                                  type="button"
                                  onClick={() => setEditorTab('count')}
                                  className={`rounded-sm bg-block-amber px-3 py-2 text-xs font-bold text-white transition-all whitespace-nowrap ${
                                    editorTab === 'count'
                                      ? 'ring-2 ring-offset-1 ring-ink'
                                      : 'opacity-75 hover:opacity-100'
                                  }`}
                                >
                                  {copy.tabCount} ({activeStats.totalWords})
                                </button>
                              </div>
                            </div>

                            {/* Active A4 Preview & Editor Panel */}
                            <div className="rounded-sm border-2 border-line bg-surface p-4 sm:p-5">
                              {editorTab === 'excel' && (
                                <SpreadsheetEditor
                                  title={activeDoc.data.title}
                                  detectedLanguage={activeDoc.data.detectedLanguage}
                                  rawText={getEffectiveText(activeDoc.data)}
                                  tables={activeDoc.data.tables}
                                  locale={locale}
                                  onChange={(tables) =>
                                    handleUpdateActiveData({
                                      ...activeDoc.data!,
                                      tables,
                                    })
                                  }
                                />
                              )}

                              {editorTab === 'word' && (
                                <WordDocumentEditor
                                  content={activeDoc.data}
                                  locale={locale}
                                  onChange={handleUpdateActiveData}
                                />
                              )}

                              {editorTab === 'lines' && (
                                <div className="space-y-4">
                                  <div className="flex flex-wrap items-center justify-between gap-2 rounded-sm bg-block-indigo px-4 py-2.5 text-white">
                                    <p className="font-mono text-xs font-bold tabular-nums">
                                      {activeStats.totalLines} lines · {activeStats.totalWords} words · {activeStats.totalCommas} commas (,)
                                    </p>
                                    <button
                                      type="button"
                                      onClick={handleCopyAllText}
                                      className="inline-flex items-center gap-1.5 rounded-xs bg-white px-3 py-1 text-xs font-bold text-block-indigo hover:bg-indigo-50 whitespace-nowrap"
                                    >
                                      {copiedText ? (
                                        <>
                                          <Check className="h-3.5 w-3.5" />
                                          {copy.copied}
                                        </>
                                      ) : (
                                        <>
                                          <Copy className="h-3.5 w-3.5" />
                                          {copy.copyText}
                                        </>
                                      )}
                                    </button>
                                  </div>

                                  <div className="overflow-x-auto border-2 border-block-indigo bg-surface">
                                    <table className="w-full border-collapse text-left text-sm">
                                      <thead>
                                        <tr className="bg-block-indigo text-xs font-bold text-white">
                                          <th className="w-12 border border-white/25 px-2 py-2 text-center font-mono">
                                            Line
                                          </th>
                                          <th className="border border-white/25 px-3 py-2">
                                            {copy.spellingCheckLabel}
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
                                        {activeLines.map((line, idx) => (
                                          <tr
                                            key={line.lineNumber}
                                            className={idx % 2 === 1 ? 'bg-indigo-50/40' : 'bg-surface'}
                                          >
                                            <td className="border border-block-indigo/20 px-2 py-2.5 text-center align-top font-mono text-xs font-bold tabular-nums text-block-indigo">
                                              {line.lineNumber}
                                            </td>
                                            <td className="border border-block-indigo/20 px-3 py-2.5">
                                              <p className="text-sm font-medium text-ink">
                                                {line.text}
                                              </p>
                                              {/* Per-word exact spelling & comma verification row */}
                                              <div className="mt-1.5 flex flex-wrap gap-x-2 gap-y-1 border-t border-block-indigo/10 pt-1.5 font-mono text-[11px] text-ink-muted">
                                                {line.tokens.map((tok, tIdx) => {
                                                  const hasComma = tok.includes(',');
                                                  return (
                                                    <span
                                                      key={`${line.lineNumber}_${tIdx}`}
                                                      className={
                                                        hasComma
                                                          ? 'font-bold text-block-rose'
                                                          : 'text-ink-muted'
                                                      }
                                                    >
                                                      {tIdx + 1}.{tok}
                                                    </span>
                                                  );
                                                })}
                                              </div>
                                            </td>
                                            <td className="border border-block-indigo/20 px-2 py-2.5 text-right align-top font-mono text-xs font-bold tabular-nums text-block-orange">
                                              {line.wordCount}
                                            </td>
                                            <td className="border border-block-indigo/20 px-2 py-2.5 text-right align-top font-mono text-xs font-bold tabular-nums text-block-rose">
                                              {line.commaCount}
                                            </td>
                                          </tr>
                                        ))}
                                      </tbody>
                                      <tfoot>
                                        <tr className="bg-block-indigo font-mono text-xs font-bold text-white">
                                          <td className="border border-white/25 px-2 py-2 text-center">
                                            Σ
                                          </td>
                                          <td className="border border-white/25 px-3 py-2">
                                            TOTAL ({activeStats.totalLines} lines)
                                          </td>
                                          <td className="border border-white/25 px-2 py-2 text-right tabular-nums">
                                            {activeStats.totalWords}
                                          </td>
                                          <td className="border border-white/25 px-2 py-2 text-right tabular-nums">
                                            {activeStats.totalCommas}
                                          </td>
                                        </tr>
                                      </tfoot>
                                    </table>
                                  </div>

                                  <div>
                                    <label
                                      htmlFor="raw-lines-editor"
                                      className="mb-1.5 block text-xs font-bold text-block-indigo"
                                    >
                                      Edit full text directly (updates words &amp; commas live)
                                    </label>
                                    <textarea
                                      id="raw-lines-editor"
                                      value={getEffectiveText(activeDoc.data)}
                                      rows={Math.min(16, Math.max(6, activeLines.length + 2))}
                                      onChange={(e) => handleUpdateRawText(e.target.value)}
                                      className="w-full rounded-sm border-2 border-block-indigo/50 bg-canvas p-3.5 text-sm leading-relaxed text-ink focus:border-block-indigo focus:outline-none"
                                    />
                                  </div>
                                </div>
                              )}

                              {editorTab === 'count' && (
                                <div className="space-y-4">
                                  <div className="rounded-sm bg-block-amber px-4 py-3 text-xs font-bold text-white">
                                    {copy.totalWordsLabel}:{' '}
                                    <span className="font-mono text-sm tabular-nums">
                                      {activeStats.totalWords}
                                    </span>{' '}
                                    · {copy.totalLinesLabel}:{' '}
                                    <span className="font-mono text-sm tabular-nums">
                                      {activeStats.totalLines}
                                    </span>{' '}
                                    · {copy.uniqueWordsLabel}:{' '}
                                    <span className="font-mono text-sm tabular-nums">
                                      {activeStats.uniqueWords}
                                    </span>
                                  </div>

                                  <div className="overflow-x-auto border-2 border-block-amber bg-surface">
                                    <table className="w-full border-collapse text-left text-sm">
                                      <thead>
                                        <tr className="bg-block-amber text-xs font-bold text-white">
                                          <th className="w-12 border border-white/25 px-2 py-2.5 text-center font-mono">
                                            #
                                          </th>
                                          <th className="border border-white/25 px-3 py-2.5">
                                            Word
                                          </th>
                                          <th className="w-32 border border-white/25 px-3 py-2.5 text-right font-mono">
                                            Count
                                          </th>
                                        </tr>
                                      </thead>
                                      <tbody>
                                        {activeStats.allFrequencies.map((item, idx) => (
                                          <tr
                                            key={`${item.word}_${idx}`}
                                            className={
                                              item.count > 1
                                                ? 'bg-amber-50 font-semibold'
                                                : 'bg-surface'
                                            }
                                          >
                                            <td className="border border-block-amber/20 px-2 py-2 text-center font-mono text-xs tabular-nums text-ink-subtle">
                                              {idx + 1}
                                            </td>
                                            <td className="border border-block-amber/20 px-3 py-2 text-ink">
                                              {item.word}
                                            </td>
                                            <td className="border border-block-amber/20 px-3 py-2 text-right font-mono text-sm font-bold tabular-nums text-block-amber">
                                              {item.count}
                                            </td>
                                          </tr>
                                        ))}
                                      </tbody>
                                    </table>
                                  </div>
                                </div>
                              )}
                            </div>

                            {/* Solid Colored Cleanup Bar */}
                            <form
                              onSubmit={handleRefine}
                              className="flex flex-col gap-2 rounded-sm bg-block-plum p-3 sm:flex-row sm:items-center"
                            >
                              <input
                                type="text"
                                value={refineInput}
                                onChange={(e) => setRefineInput(e.target.value)}
                                placeholder={copy.refinePlaceholder}
                                className="flex-1 rounded-xs bg-surface px-3 py-2 text-sm text-ink placeholder:text-ink-subtle focus:outline-none"
                              />
                              <button
                                type="submit"
                                disabled={refining || !refineInput.trim()}
                                className="inline-flex items-center justify-center gap-1.5 rounded-xs bg-white px-4 py-2 text-xs font-bold text-block-plum hover:bg-violet-50 disabled:opacity-60 whitespace-nowrap"
                              >
                                <Wand2 className="h-3.5 w-3.5" />
                                {refining ? copy.refining : copy.refineButton}
                              </button>
                            </form>
                          </>
                        ) : null}
                      </div>
                    </div>
                  )}
                </div>
              )}
            </div>
          )}
        </main>

        <CameraCaptureModal
          open={cameraOpen}
          locale={locale}
          onClose={() => setCameraOpen(false)}
          onCapture={handleCameraCapture}
        />

        <FolderExportModal
          open={folderModalOpen}
          documents={documents}
          defaultFormat={activeOutputChoice}
          locale={locale}
          onClose={() => setFolderModalOpen(false)}
        />
      </div>
    </div>
  );
}
