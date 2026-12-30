export type DocumentLanguageHint =
  | 'auto'
  | 'english'
  | 'hindi'
  | 'hinglish'
  | 'numbers_tables';

export type ExtractionMode = 'auto' | 'table' | 'document' | 'ledger';

export type DocumentKind = 'table' | 'document' | 'mixed' | 'ledger';

export type PreferredOutput = 'excel' | 'word' | 'both';

export type UiLocale = 'en' | 'hi';

export type TextSizeLevel = 'xlarge' | 'large' | 'normal' | 'small';
export type TextAlign = 'left' | 'center' | 'right';

export interface TranscribedLine {
  lineNumber: number;
  text: string;
  wordCount: number;
  commaCount: number;
  /** Column-wise segments if multiple visual columns appear on this line */
  cells?: string[];
  /** Relative written text size matching the photo */
  size?: TextSizeLevel;
  /** Whether the line is written bold/heavy (e.g., heading) */
  bold?: boolean;
  /** Visual horizontal alignment matching the photo */
  align?: TextAlign;
}

export interface ExtractedParagraph {
  id: string;
  heading?: string;
  text: string;
  uncertain?: boolean;
}

export interface ExtractedTable {
  id: string;
  sheetName: string;
  headers: string[];
  rows: string[][];
}

export interface ExtractedContent {
  title: string;
  detectedLanguage: string;
  documentType: DocumentKind;
  summary: string;
  confidenceNotes: string[];
  lineByLine: TranscribedLine[];
  totalWords: number;
  totalLines: number;
  totalCommas: number;
  paragraphs: ExtractedParagraph[];
  tables: ExtractedTable[];
  rawText: string;
}

export interface ScannedDocument {
  id: string;
  fileName: string;
  mimeType: string;
  sizeBytes: number;
  createdAt: string;
  status: 'pending' | 'processing' | 'done' | 'error';
  errorMessage?: string;
  previewDataUrl?: string;
  thumbnailDataUrl?: string;
  languageHint: DocumentLanguageHint;
  mode: ExtractionMode;
  preferredOutput: PreferredOutput;
  rotation: number;
  highContrast: boolean;
  data?: ExtractedContent;
}

export interface FolderExportConfig {
  folderName: string;
  format: PreferredOutput;
  combineFiles: boolean;
}
