import { GoogleGenAI } from '@google/genai';

export const ALLOWED_MIME_TYPES = new Set([
  'image/jpeg',
  'image/png',
  'image/webp',
  'application/pdf',
]);

export const MAX_BASE64_LENGTH = 16_000_000; // ~12MB binary limit
export const FAST_MODEL_NAME = 'gemini-3.5-flash-lite';
export const FALLBACK_MODEL_NAME = 'gemini-helium';

export interface ServiceResult<T> {
  status: number;
  body: T | { error: string; code?: string };
}

export interface OcrRequestBody {
  dataBase64?: string;
  mimeType?: string;
  languageHint?: string;
  mode?: string;
  highAccuracy?: boolean;
}

export interface RefineRequestBody {
  currentData?: Record<string, unknown>;
  instruction?: string;
}

export function resolveGeminiApiKey(): string {
  const netlifyEnv = (
    globalThis as { Netlify?: { env?: { get?: (key: string) => string | undefined } } }
  ).Netlify?.env;

  const keyNames = [
    'GEMINI_API_KEY',
    'GOOGLE_API_KEY',
    'GOOGLE_GEMINI_API_KEY',
    'GEMINI_KEY',
  ];

  for (const name of keyNames) {
    const candidates = [process.env[name], netlifyEnv?.get?.(name)];
    for (const val of candidates) {
      if (typeof val === 'string') {
        const cleaned = val.trim().replace(/^["']|["']$/g, '').trim();
        if (cleaned) return cleaned;
      }
    }
  }
  return '';
}

function getGeminiClient(): GoogleGenAI {
  const apiKey = resolveGeminiApiKey();
  if (!apiKey) {
    throw new Error('MISSING_GEMINI_API_KEY');
  }
  return new GoogleGenAI({
    apiKey,
    httpOptions: { headers: { 'User-Agent': 'aistudio-build' } },
  });
}

function normalizeMimeType(rawMime: string, cleanBase64: string, fullDataUrl: string): string {
  let mime = rawMime.trim().toLowerCase();

  // Extract MIME from data URL prefix if present
  if (!mime && fullDataUrl.startsWith('data:')) {
    const match = fullDataUrl.match(/^data:([^;,]+)/i);
    if (match) mime = match[1].trim().toLowerCase();
  }

  if (mime === 'image/jpg' || mime === 'image/pjpeg' || mime === 'image/jfif') {
    return 'image/jpeg';
  }
  if (mime === 'image/x-png') {
    return 'image/png';
  }
  if (mime === 'image/x-webp') {
    return 'image/webp';
  }
  if (ALLOWED_MIME_TYPES.has(mime)) {
    return mime;
  }

  // Fallback: sniff magic bytes from base64 prefix
  const prefix = cleanBase64.slice(0, 16);
  if (prefix.startsWith('/9j/')) return 'image/jpeg';
  if (prefix.startsWith('iVBOR')) return 'image/png';
  if (prefix.startsWith('UklGR')) return 'image/webp';
  if (prefix.startsWith('JVBERi')) return 'application/pdf';

  return mime;
}

export function countWordsUnicode(text: string): number {
  const cleaned = text.replace(/\r\n/g, '\n').trim();
  if (!cleaned) return 0;
  const matches = cleaned.match(/[\p{L}\p{M}\p{N}]+(?:['’\-/][\p{L}\p{M}\p{N}]+)*/gu);
  return matches ? matches.length : 0;
}

export function countCommas(text: string): number {
  if (!text) return 0;
  const matches = text.match(/[,،]/g);
  return matches ? matches.length : 0;
}

const EXTRACTION_SCHEMA = {
  type: 'object',
  properties: {
    title: {
      type: 'string',
      description: 'Short 2-5 word title for filename.',
    },
    detectedLanguage: {
      type: 'string',
      description: 'Script/language(s), e.g., English, Hindi, Hindi & English.',
    },
    documentType: {
      type: 'string',
      enum: ['table', 'document', 'mixed', 'ledger'],
    },
    lines: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          text: {
            type: 'string',
            description:
              'EXACT verbatim text of this handwritten line from left to right. Keep EVERY spelling, Hindi matra, comma (,), period (.), danda (।), and repeated word. NEVER skip, merge, or deduplicate.',
          },
          cells: {
            type: 'array',
            items: { type: 'string' },
            description:
              'If this line visually has separate columns (separated by large horizontal gaps, vertical lines, or aligned tabular spacing), split into those exact column values verbatim. Do NOT split normal sentences at commas. For a single-column line, return [text].',
          },
          size: {
            type: 'string',
            enum: ['xlarge', 'large', 'normal', 'small'],
            description:
              'Relative written font size compared to body text on the page: xlarge = big main title, large = section heading, normal = regular body text, small = tiny/caption text.',
          },
          bold: {
            type: 'boolean',
            description: 'true if written thicker, heavier, underlined, or clearly a heading.',
          },
          align: {
            type: 'string',
            enum: ['left', 'center', 'right'],
            description: 'Visual alignment of this line on the page.',
          },
        },
        required: ['text', 'cells', 'size', 'bold', 'align'],
      },
      description:
        'EVERY handwritten line from top to bottom with exact verbatim text, column-wise cells, relative size, bold weight, and alignment.',
    },
    tables: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          sheetName: { type: 'string' },
          headers: { type: 'array', items: { type: 'string' } },
          rows: {
            type: 'array',
            items: { type: 'array', items: { type: 'string' } },
          },
        },
        required: ['sheetName', 'headers', 'rows'],
      },
      description:
        'Only populate if the page contains structured rows/columns (tables, bills, ledgers). Empty array [] for plain notes/lists.',
    },
    confidenceNotes: {
      type: 'array',
      items: { type: 'string' },
      description: 'Unclear/smudged words if any; empty array [] if legible.',
    },
  },
  required: ['title', 'detectedLanguage', 'documentType', 'lines', 'tables', 'confidenceNotes'],
};

function sanitizeFastPayload(parsed: Record<string, unknown>) {
  const safeDocType = ['table', 'document', 'mixed', 'ledger'].includes(
    String(parsed.documentType)
  )
    ? (String(parsed.documentType) as 'table' | 'document' | 'mixed' | 'ledger')
    : 'mixed';

  const validSizes = new Set(['xlarge', 'large', 'normal', 'small']);
  const validAligns = new Set(['left', 'center', 'right']);

  const parsedEntries: Array<{
    text: string;
    cells: string[];
    size: 'xlarge' | 'large' | 'normal' | 'small';
    bold: boolean;
    align: 'left' | 'center' | 'right';
  }> = [];

  if (Array.isArray(parsed.lines)) {
    for (const item of parsed.lines) {
      if (typeof item === 'string') {
        const text = item.trim();
        if (!text) continue;
        parsedEntries.push({
          text,
          cells: [text],
          size: 'normal',
          bold: false,
          align: 'left',
        });
      } else if (item && typeof item === 'object') {
        const obj = item as Record<string, unknown>;
        const rawCells = Array.isArray(obj.cells)
          ? obj.cells.map((c) => String(c ?? '').trim())
          : [];
        const nonEmptyCells = rawCells.filter(Boolean);
        const rawText = typeof obj.text === 'string' ? obj.text.trim() : '';
        const text = rawText || nonEmptyCells.join(' ');
        if (!text) continue;

        const cells =
          nonEmptyCells.length > 1 ? rawCells : [text];
        const sizeStr = String(obj.size ?? 'normal');
        const alignStr = String(obj.align ?? 'left');

        parsedEntries.push({
          text,
          cells,
          size: (validSizes.has(sizeStr) ? sizeStr : 'normal') as
            | 'xlarge'
            | 'large'
            | 'normal'
            | 'small',
          bold: Boolean(obj.bold),
          align: (validAligns.has(alignStr) ? alignStr : 'left') as
            | 'left'
            | 'center'
            | 'right',
        });
      }
    }
  }

  const fallbackRaw = typeof parsed.rawText === 'string' ? parsed.rawText.trim() : '';
  if (parsedEntries.length === 0 && fallbackRaw) {
    for (const l of fallbackRaw.split(/\r?\n/)) {
      const text = l.trim();
      if (!text) continue;
      parsedEntries.push({
        text,
        cells: [text],
        size: 'normal',
        bold: false,
        align: 'left',
      });
    }
  }

  const finalLines = parsedEntries.map((e) => e.text);
  const lineByLine = parsedEntries.map((entry, idx) => ({
    lineNumber: idx + 1,
    text: entry.text,
    wordCount: countWordsUnicode(entry.text),
    commaCount: countCommas(entry.text),
    cells: entry.cells,
    size: entry.size,
    bold: entry.bold,
    align: entry.align,
  }));

  const rawText = finalLines.join('\n');
  const totalWords = countWordsUnicode(rawText);
  const totalCommas = countCommas(rawText);

  const paragraphs =
    finalLines.length > 0
      ? [
          {
            id: 'p_1',
            heading: undefined,
            text: rawText,
            uncertain: false,
          },
        ]
      : [];

  const rawTables = Array.isArray(parsed.tables) ? parsed.tables : [];
  const tables = rawTables
    .map((item, index) => {
      const t = (item ?? {}) as Record<string, unknown>;
      const headers = Array.isArray(t.headers)
        ? t.headers.map((h) => String(h ?? '').trim())
        : [];
      const rows = Array.isArray(t.rows)
        ? t.rows
            .filter((r) => Array.isArray(r))
            .map((r) => {
              const cells = (r as unknown[]).map((c) => String(c ?? '').trim());
              if (headers.length > 0 && cells.length < headers.length) {
                while (cells.length < headers.length) cells.push('');
              }
              return headers.length > 0 ? cells.slice(0, headers.length) : cells;
            })
        : [];

      const rawSheetName =
        typeof t.sheetName === 'string' && t.sheetName.trim()
          ? t.sheetName.trim()
          : `Sheet ${index + 1}`;
      const sheetName =
        rawSheetName.replace(/[\\/?*[\]:]/g, ' ').slice(0, 28).trim() ||
        `Sheet ${index + 1}`;

      return {
        id: `t_${index + 1}`,
        sheetName,
        headers,
        rows,
      };
    })
    .filter((t) => t.headers.length > 0 || t.rows.length > 0);

  const confidenceNotes = Array.isArray(parsed.confidenceNotes)
    ? parsed.confidenceNotes.map((n) => String(n ?? '').trim()).filter(Boolean)
    : [];

  return {
    title:
      typeof parsed.title === 'string' && parsed.title.trim()
        ? parsed.title.trim()
        : 'Handwritten Document',
    detectedLanguage:
      typeof parsed.detectedLanguage === 'string' && parsed.detectedLanguage.trim()
        ? parsed.detectedLanguage.trim()
        : 'Auto-detected',
    documentType: safeDocType,
    summary: `${lineByLine.length} lines · ${totalWords} words · ${totalCommas} commas`,
    confidenceNotes,
    lineByLine,
    totalWords,
    totalLines: lineByLine.length,
    totalCommas,
    paragraphs,
    tables,
    rawText,
  };
}

function buildPayloadFromPlainText(plainText: string, languageHint?: string) {
  const cleanedLines = plainText
    .replace(/\r\n/g, '\n')
    .replace(/^```[\w-]*\s*|\s*```$/g, '')
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean);

  const firstLine = cleanedLines[0] ?? 'Handwritten Document';
  const shortTitle = firstLine
    .replace(/[\\/?*[\]:<>|"]/g, ' ')
    .split(/\s+/)
    .slice(0, 4)
    .join(' ')
    .slice(0, 40)
    .trim();

  const hasDevanagari = /[\u0900-\u097F]/.test(plainText);
  const hasLatin = /[A-Za-z]/.test(plainText);
  const detectedLanguage =
    hasDevanagari && hasLatin
      ? 'Hindi & English'
      : hasDevanagari
        ? 'Hindi'
        : hasLatin
          ? 'English'
          : languageHint === 'hindi'
            ? 'Hindi'
            : 'Auto-detected';

  return sanitizeFastPayload({
    title: shortTitle || 'Handwritten Document',
    detectedLanguage,
    documentType: 'document',
    lines: cleanedLines,
    tables: [],
    confidenceNotes: [],
  });
}

function extractInteractionText(interaction: unknown): string {
  const obj = interaction as {
    output_text?: string;
    outputs?: Array<{
      type?: string;
      text?: string;
      content?: Array<{ type?: string; text?: string }>;
    }>;
  } | null;

  if (typeof obj?.output_text === 'string' && obj.output_text.trim()) {
    return obj.output_text.trim();
  }

  if (Array.isArray(obj?.outputs)) {
    const parts: string[] = [];
    for (const out of obj.outputs) {
      if (typeof out?.text === 'string' && out.text.trim()) {
        parts.push(out.text.trim());
      }
      if (Array.isArray(out?.content)) {
        for (const item of out.content) {
          if (typeof item?.text === 'string' && item.text.trim()) {
            parts.push(item.text.trim());
          }
        }
      }
    }
    if (parts.length > 0) {
      return parts.join('\n').trim();
    }
  }

  return '';
}

function extractJsonObject(raw: string): Record<string, unknown> | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;

  // Try direct parse first
  try {
    const direct = JSON.parse(trimmed);
    if (direct && typeof direct === 'object' && !Array.isArray(direct)) {
      return direct as Record<string, unknown>;
    }
  } catch {
    // Fall through to fence/substring extraction
  }

  // Strip markdown code fences if present
  const fenceMatch = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidate = fenceMatch ? fenceMatch[1].trim() : trimmed;
  try {
    const fenced = JSON.parse(candidate);
    if (fenced && typeof fenced === 'object' && !Array.isArray(fenced)) {
      return fenced as Record<string, unknown>;
    }
  } catch {
    // Fall through to brace extraction
  }

  const start = candidate.indexOf('{');
  const end = candidate.lastIndexOf('}');
  if (start !== -1 && end > start) {
    try {
      const sliced = JSON.parse(candidate.slice(start, end + 1));
      if (sliced && typeof sliced === 'object' && !Array.isArray(sliced)) {
        return sliced as Record<string, unknown>;
      }
    } catch {
      return null;
    }
  }

  return null;
}

function buildLanguageInstruction(languageHint?: string): string {
  switch (languageHint) {
    case 'english':
      return 'Language: English handwriting.';
    case 'hindi':
      return 'Language: Hindi (Devanagari). Keep exact matras, halant, chandrabindu. Do not transliterate.';
    case 'hinglish':
      return 'Language: Mixed Hindi + English. Keep each word in its original script.';
    case 'numbers_tables':
      return 'Focus on exact digits, dates, quantities, rates, and totals.';
    default:
      return 'Auto-detect language/script and transcribe verbatim.';
  }
}

function buildModeInstruction(mode?: string): string {
  switch (mode) {
    case 'table':
      return 'Extract structured table rows/columns into `tables`, preserving duplicate rows.';
    case 'ledger':
      return 'Extract ledger/bill items into `tables` with exact quantities, rates, amounts, and total.';
    case 'document':
      return 'Notes/prose mode: keep `tables` empty unless a clear grid table exists.';
    default:
      return 'Populate `tables` only if structured tabular/bill rows exist; otherwise [].';
  }
}

function isAuthOrQuotaError(err: unknown): boolean {
  const lower = (err instanceof Error ? err.message : '').toLowerCase();
  return (
    lower.includes('missing_gemini_api_key') ||
    lower.includes('api_key_invalid') ||
    lower.includes('permission_denied') ||
    lower.includes('gemini_api_key is not configured') ||
    lower.includes('403') ||
    lower.includes('invalid api key')
  );
}

function isRetryableError(err: unknown): boolean {
  const lower = (err instanceof Error ? err.message : '').toLowerCase();
  return (
    lower.includes('429') ||
    lower.includes('500') ||
    lower.includes('502') ||
    lower.includes('503') ||
    lower.includes('504') ||
    lower.includes('timeout') ||
    lower.includes('temporar') ||
    lower.includes('overloaded') ||
    lower.includes('unavailable') ||
    lower.includes('internal') ||
    lower.includes('fetch failed') ||
    lower.includes('econnreset') ||
    lower.includes('socket') ||
    lower.includes('network')
  );
}

function formatApiError(err: unknown): { status: number; message: string; code?: string } {
  const message = err instanceof Error ? err.message : 'Unexpected server error.';
  const lower = message.toLowerCase();

  if (
    lower.includes('missing_gemini_api_key') ||
    lower.includes('gemini_api_key is not configured')
  ) {
    return {
      status: 503,
      code: 'MISSING_API_KEY',
      message:
        'GEMINI_API_KEY is not set on this host. Add GEMINI_API_KEY in Netlify → Site configuration → Environment variables, then redeploy.',
    };
  }
  if (
    lower.includes('api_key_invalid') ||
    lower.includes('invalid api key') ||
    lower.includes('permission_denied') ||
    lower.includes('403')
  ) {
    return {
      status: 403,
      code: 'INVALID_API_KEY',
      message: 'GEMINI_API_KEY is invalid. Please check your key in environment settings and redeploy.',
    };
  }
  if (lower.includes('resource_exhausted') || lower.includes('429') || lower.includes('quota')) {
    return {
      status: 429,
      code: 'RATE_LIMIT',
      message: 'Too many requests right now. Please wait a few seconds and try again.',
    };
  }
  if (lower.includes('not_found') || lower.includes('404')) {
    return {
      status: 404,
      message: 'Reading service is temporarily unavailable. Please try again in a moment.',
    };
  }
  return {
    status: 500,
    message: 'Reading took longer than expected. Please click Re-read or upload a clearer photo.',
  };
}

async function runWithRetry<T>(fn: () => Promise<T>, maxRetries = 2): Promise<T> {
  let lastError: unknown;
  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    try {
      return await fn();
    } catch (err) {
      lastError = err;
      if (isAuthOrQuotaError(err) || !isRetryableError(err) || attempt === maxRetries) {
        throw err;
      }
      await new Promise((r) => setTimeout(r, 500 * (attempt + 1)));
    }
  }
  throw lastError;
}

async function callStructuredOcr(
  ai: GoogleGenAI,
  model: string,
  thinkingLevel: 'minimal' | 'low' | 'medium',
  systemInstruction: string,
  mediaBlock:
    | { type: 'document'; mime_type: string; data: string }
    | { type: 'image'; mime_type: string; data: string }
) {
  const interaction = await runWithRetry(() =>
    ai.interactions.create({
      model,
      system_instruction: systemInstruction,
      input: [
        mediaBlock,
        {
          type: 'text',
          text: 'Carefully read EVERY single handwritten line top-to-bottom. Keep EVERY exact spelling, Hindi matra, comma (,), period (.), danda (।), number, and repeated word verbatim. Do not skip, merge, paraphrase, or invent any word.',
        },
      ],
      generation_config: {
        thinking_level: thinkingLevel,
      },
      response_format: {
        type: 'text',
        mime_type: 'application/json',
        schema: EXTRACTION_SCHEMA,
      },
      store: false,
    })
  );

  const rawText = extractInteractionText(interaction);
  const parsed = extractJsonObject(rawText);
  if (!parsed) {
    return null;
  }
  const sanitized = sanitizeFastPayload(parsed);
  if (sanitized.lineByLine.length === 0 && sanitized.tables.length === 0) {
    return null;
  }
  return sanitized;
}

async function callPlainTextOcr(
  ai: GoogleGenAI,
  model: string,
  languageHint: string | undefined,
  mediaBlock:
    | { type: 'document'; mime_type: string; data: string }
    | { type: 'image'; mime_type: string; data: string }
) {
  const systemInstruction = [
    'Transcribe every handwritten line top-to-bottom as plain text, one line per line.',
    'Keep EVERY exact spelling, Hindi matra, comma (,), period (.), danda (।), and repeated word. Do NOT skip, summarize, or add commentary.',
    buildLanguageInstruction(languageHint),
  ].join(' ');

  const interaction = await runWithRetry(
    () =>
      ai.interactions.create({
        model,
        system_instruction: systemInstruction,
        input: [
          mediaBlock,
          {
            type: 'text',
            text: 'Output only the exact handwritten text, line by line.',
          },
        ],
        generation_config: {
          thinking_level: 'low',
        },
        store: false,
      }),
    1
  );

  const rawText = extractInteractionText(interaction);
  if (!rawText) return null;
  const payload = buildPayloadFromPlainText(rawText, languageHint);
  return payload.lineByLine.length > 0 ? payload : null;
}

export async function handleOcrRequest(
  body: OcrRequestBody
): Promise<ServiceResult<{ result: ReturnType<typeof sanitizeFastPayload> }>> {
  try {
    const rawData = typeof body.dataBase64 === 'string' ? body.dataBase64.trim() : '';
    if (!rawData) {
      return { status: 400, body: { error: 'Missing file data.' } };
    }

    const cleanBase64 = (rawData.includes(',') ? rawData.split(',')[1] : rawData).replace(
      /\s+/g,
      ''
    );
    if (!cleanBase64 || !/^[A-Za-z0-9+/=_-]+$/.test(cleanBase64)) {
      return { status: 400, body: { error: 'Invalid image/PDF data. Please upload the file again.' } };
    }
    if (cleanBase64.length > MAX_BASE64_LENGTH) {
      return {
        status: 413,
        body: { error: 'File is too large. Please keep each page under 12 MB.' },
      };
    }

    const mimeType = normalizeMimeType(
      typeof body.mimeType === 'string' ? body.mimeType : '',
      cleanBase64,
      rawData
    );
    if (!ALLOWED_MIME_TYPES.has(mimeType)) {
      return {
        status: 400,
        body: { error: 'Unsupported file format. Please upload JPG, PNG, WEBP, or PDF files.' },
      };
    }

    // Standardize URL-safe base64 just in case
    const standardBase64 = cleanBase64.replace(/-/g, '+').replace(/_/g, '/');

    const ai = getGeminiClient();
    const isPdf = mimeType === 'application/pdf';
    const mediaBlock = isPdf
      ? { type: 'document' as const, mime_type: mimeType, data: standardBase64 }
      : { type: 'image' as const, mime_type: mimeType, data: standardBase64 };

    const systemInstruction = [
      'You are an expert forensic handwriting OCR transcriber for English, Hindi (Devanagari), Hinglish, numbers, bills, and tables.',
      'Read EVERY handwritten line from top to bottom with MAXIMUM accuracy and preserve its exact line-wise, column-wise, and visual size layout.',
      'STRICT VERBATIM RULES: (1) Preserve exact spelling of every word — never autocorrect or change names, numbers, or codes. (2) For Hindi/Devanagari, preserve every matra (ा, ि, ी, ु, ू, े, ै, ो, ौ, ं, ँ, ्), halant, and danda (।) — never transliterate into English. (3) Keep every comma (,), period (.), colon (:), hyphen (-), bracket, and rupee/number digit. (4) If any word is repeated 2, 3, or 100 times on a line or page, write that word EVERY SINGLE TIME — never skip, shorten, summarize, or deduplicate. (5) Do not invent extra words or drop partial lines.',
      'LAYOUT RULES: For each line, populate `cells` with separate column values ONLY when the photo visually places items in distinct aligned columns (large gaps or vertical borders) — NEVER split normal sentences at commas. Match relative `size` (xlarge/large/normal/small), `bold`, and `align` (left/center/right) faithfully to the photo.',
      buildLanguageInstruction(body.languageHint),
      buildModeInstruction(body.mode),
    ].join(' ');

    // Use 'low' thinking on gemini-3.5-flash-lite (~2.5-3.5s) so it stays accurate AND fast under Netlify's 10s limit
    const primaryThinking = 'low' as const;
    let lastErr: unknown = null;

    // Step 1: High-accuracy line/column/size structured JSON on gemini-3.5-flash-lite
    try {
      const result = await callStructuredOcr(
        ai,
        FAST_MODEL_NAME,
        primaryThinking,
        systemInstruction,
        mediaBlock
      );
      if (result) {
        return { status: 200, body: { result } };
      }
    } catch (err) {
      if (isAuthOrQuotaError(err)) throw err;
      lastErr = err;
    }

    // Step 2: Plain-text verbatim fallback on gemini-3.5-flash-lite
    try {
      const plainResult = await callPlainTextOcr(
        ai,
        FAST_MODEL_NAME,
        body.languageHint,
        mediaBlock
      );
      if (plainResult) {
        return { status: 200, body: { result: plainResult } };
      }
    } catch (err) {
      if (isAuthOrQuotaError(err)) throw err;
      lastErr = err;
    }

    // Step 3: Alternate model fallback (gemini-helium)
    try {
      const altResult = await callStructuredOcr(
        ai,
        FALLBACK_MODEL_NAME,
        'low',
        systemInstruction,
        mediaBlock
      );
      if (altResult) {
        return { status: 200, body: { result: altResult } };
      }
    } catch (err) {
      if (isAuthOrQuotaError(err)) throw err;
      lastErr = err;
    }

    // Step 4: Last-resort plain-text fallback on gemini-helium
    try {
      const altPlain = await callPlainTextOcr(
        ai,
        FALLBACK_MODEL_NAME,
        body.languageHint,
        mediaBlock
      );
      if (altPlain) {
        return { status: 200, body: { result: altPlain } };
      }
    } catch (err) {
      if (isAuthOrQuotaError(err)) throw err;
      lastErr = err;
    }

    if (lastErr) {
      throw lastErr;
    }

    return {
      status: 200,
      body: {
        result: sanitizeFastPayload({
          title: 'Handwritten Page',
          detectedLanguage: body.languageHint === 'hindi' ? 'Hindi' : 'Auto-detected',
          documentType: 'document',
          lines: [],
          tables: [],
          confidenceNotes: ['No clear handwritten text was detected. Try rotating or taking a brighter photo.'],
        }),
      },
    };
  } catch (err) {
    const formatted = formatApiError(err);
    return {
      status: formatted.status,
      body: { error: formatted.message, code: formatted.code },
    };
  }
}

export async function handleRefineRequest(
  body: RefineRequestBody
): Promise<ServiceResult<{ result: ReturnType<typeof sanitizeFastPayload> }>> {
  try {
    if (!body.currentData || typeof body.currentData !== 'object') {
      return { status: 400, body: { error: 'Missing current document data.' } };
    }
    const instruction = typeof body.instruction === 'string' ? body.instruction.trim() : '';
    if (!instruction) {
      return {
        status: 400,
        body: { error: 'Please enter a cleanup or formatting instruction.' },
      };
    }

    const ai = getGeminiClient();
    const compactInput = {
      title: body.currentData.title,
      detectedLanguage: body.currentData.detectedLanguage,
      documentType: body.currentData.documentType,
      lines: Array.isArray(body.currentData.lineByLine)
        ? (body.currentData.lineByLine as { text?: string }[]).map((l) => l.text ?? '')
        : String(body.currentData.rawText ?? '')
            .split('\n')
            .filter(Boolean),
      tables: body.currentData.tables ?? [],
      confidenceNotes: body.currentData.confidenceNotes ?? [],
    };

    const interaction = await runWithRetry(() =>
      ai.interactions.create({
        model: FAST_MODEL_NAME,
        system_instruction:
          'Apply ONLY the requested edit while preserving EVERY repeated word, spelling, and comma unless explicitly asked to change them.',
        input: `Document:\n${JSON.stringify(compactInput).slice(0, 35000)}\n\nInstruction:\n${instruction.slice(0, 600)}`,
        generation_config: {
          thinking_level: 'minimal',
        },
        response_format: {
          type: 'text',
          mime_type: 'application/json',
          schema: EXTRACTION_SCHEMA,
        },
        store: false,
      })
    );

    const rawJson = extractInteractionText(interaction);
    const parsed = extractJsonObject(rawJson);
    if (!parsed) {
      return { status: 502, body: { error: 'No updated document returned. Please try again.' } };
    }

    return { status: 200, body: { result: sanitizeFastPayload(parsed) } };
  } catch (err) {
    const formatted = formatApiError(err);
    return { status: formatted.status, body: { error: formatted.message } };
  }
}
