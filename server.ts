import 'dotenv/config';
import express, { type Request, type Response } from 'express';
import { GoogleGenAI } from '@google/genai';
import path from 'path';
import fs from 'fs';
import { fileURLToPath } from 'url';
import { createServer as createViteServer } from 'vite';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT = Number(process.env.PORT) || 3000;
const ALLOWED_MIME_TYPES = new Set([
  'image/jpeg',
  'image/png',
  'image/webp',
  'application/pdf',
]);

const MAX_BASE64_LENGTH = 16_000_000; // ~12MB binary limit
const FAST_MODEL_NAME = 'gemini-3.5-flash-lite';
const ACCURATE_MODEL_NAME = 'gemini-helium';

function getGeminiClient(): GoogleGenAI {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) {
    throw new Error(
      'GEMINI_API_KEY is not configured. Please check the Settings > Secrets panel.'
    );
  }
  return new GoogleGenAI({
    apiKey,
    httpOptions: { headers: { 'User-Agent': 'aistudio-build' } },
  });
}

function countWordsUnicode(text: string): number {
  const cleaned = text.replace(/\r\n/g, '\n').trim();
  if (!cleaned) return 0;
  const matches = cleaned.match(/[\p{L}\p{M}\p{N}]+(?:['’\-/][\p{L}\p{M}\p{N}]+)*/gu);
  return matches ? matches.length : 0;
}

function countCommas(text: string): number {
  if (!text) return 0;
  const matches = text.match(/[,،]/g);
  return matches ? matches.length : 0;
}

/**
 * Lean single-pass OCR schema so the model writes every handwritten line
 * ONCE instead of duplicating it across 3 fields. Server derives lineByLine,
 * rawText, paragraphs, and exact word/comma counts in <1ms.
 */
const FAST_EXTRACTION_SCHEMA = {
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
      items: { type: 'string' },
      description:
        'EVERY handwritten line from top to bottom as exact verbatim strings. Preserve EVERY spelling, Hindi matra, comma (,), period (.), danda (।), colon, semicolon, and EVERY repeated word in full. NEVER skip, merge, or deduplicate.',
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

const REFINE_SCHEMA = {
  type: 'object',
  properties: {
    title: { type: 'string' },
    detectedLanguage: { type: 'string' },
    documentType: {
      type: 'string',
      enum: ['table', 'document', 'mixed', 'ledger'],
    },
    lines: {
      type: 'array',
      items: { type: 'string' },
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
    },
    confidenceNotes: {
      type: 'array',
      items: { type: 'string' },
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

  const rawLineList = Array.isArray(parsed.lines)
    ? parsed.lines.map((l) => String(l ?? '').trim()).filter(Boolean)
    : [];

  // Fallback if refine or legacy payload provides rawText
  const fallbackRaw = typeof parsed.rawText === 'string' ? parsed.rawText.trim() : '';
  const finalLines =
    rawLineList.length > 0
      ? rawLineList
      : fallbackRaw
          .split(/\r?\n/)
          .map((l) => l.trim())
          .filter(Boolean);

  const lineByLine = finalLines.map((text, idx) => ({
    lineNumber: idx + 1,
    text,
    wordCount: countWordsUnicode(text),
    commaCount: countCommas(text),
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

function formatApiError(err: unknown): { status: number; message: string } {
  const message = err instanceof Error ? err.message : 'Unexpected server error.';
  const lower = message.toLowerCase();

  if (lower.includes('api_key_invalid') || lower.includes('permission_denied') || lower.includes('403')) {
    return {
      status: 403,
      message: 'Gemini API key issue detected. Please check your key in the Settings > Secrets panel.',
    };
  }
  if (lower.includes('resource_exhausted') || lower.includes('429') || lower.includes('quota')) {
    return {
      status: 429,
      message: 'API rate limit reached. Please wait a few seconds and try again.',
    };
  }
  if (lower.includes('not_found') || lower.includes('404')) {
    return {
      status: 404,
      message: 'The configured handwriting reading model was not found.',
    };
  }
  if (lower.includes('gemini_api_key is not configured')) {
    return {
      status: 500,
      message: 'GEMINI_API_KEY is missing. Please configure it in the Settings > Secrets panel.',
    };
  }
  return {
    status: 500,
    message: `Could not read handwriting: ${message}`,
  };
}

async function runWithRetry<T>(fn: () => Promise<T>, maxRetries = 1): Promise<T> {
  let lastError: unknown;
  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    try {
      return await fn();
    } catch (err) {
      lastError = err;
      const msg = err instanceof Error ? err.message.toLowerCase() : '';
      const retryable =
        msg.includes('429') ||
        msg.includes('503') ||
        msg.includes('timeout') ||
        msg.includes('temporar');
      if (!retryable || attempt === maxRetries) {
        throw err;
      }
      await new Promise((r) => setTimeout(r, 600 * (attempt + 1)));
    }
  }
  throw lastError;
}

const app = express();
app.use(express.json({ limit: '25mb' }));

app.get('/api/health', (_req: Request, res: Response) => {
  res.json({ ok: true });
});

app.post('/api/ocr', async (req: Request, res: Response) => {
  try {
    const body = req.body as {
      dataBase64?: string;
      mimeType?: string;
      languageHint?: string;
      mode?: string;
      highAccuracy?: boolean;
    };

    const dataBase64 = typeof body.dataBase64 === 'string' ? body.dataBase64.trim() : '';
    const mimeType = typeof body.mimeType === 'string' ? body.mimeType.trim().toLowerCase() : '';

    if (!dataBase64) {
      res.status(400).json({ error: 'Missing file data.' });
      return;
    }
    if (!ALLOWED_MIME_TYPES.has(mimeType)) {
      res.status(400).json({
        error: 'Unsupported file format. Please upload JPG, PNG, WEBP, or PDF files.',
      });
      return;
    }
    if (dataBase64.length > MAX_BASE64_LENGTH) {
      res.status(413).json({
        error: 'File is too large. Please keep each page under 12 MB.',
      });
      return;
    }

    const cleanBase64 = dataBase64.includes(',') ? dataBase64.split(',')[1] : dataBase64;
    if (!/^[A-Za-z0-9+/=\s]+$/.test(cleanBase64)) {
      res.status(400).json({ error: 'Invalid base64 payload.' });
      return;
    }

    const ai = getGeminiClient();
    const isPdf = mimeType === 'application/pdf';
    const mediaBlock = isPdf
      ? { type: 'document' as const, mime_type: mimeType, data: cleanBase64 }
      : { type: 'image' as const, mime_type: mimeType, data: cleanBase64 };

    const systemInstruction = [
      'Transcribe handwritten text verbatim into JSON fast and accurately.',
      'Rules: Read every line top-to-bottom. Keep exact spelling, matras, commas (,), periods (.), dandas (।), and punctuation. Write repeated words EVERY time they appear — never skip, shorten, or deduplicate.',
      buildLanguageInstruction(body.languageHint),
      buildModeInstruction(body.mode),
    ].join(' ');

    const selectedModel = body.highAccuracy ? ACCURATE_MODEL_NAME : FAST_MODEL_NAME;
    const selectedThinking = body.highAccuracy ? 'low' : 'minimal';

    const interaction = await runWithRetry(() =>
      ai.interactions.create({
        model: selectedModel,
        system_instruction: systemInstruction,
        input: [
          mediaBlock,
          {
            type: 'text',
            text: 'Read every line verbatim keeping every spelling, comma, and repeated word.',
          },
        ],
        generation_config: {
          thinking_level: selectedThinking,
        },
        response_format: {
          type: 'text',
          mime_type: 'application/json',
          schema: FAST_EXTRACTION_SCHEMA,
        },
        store: false,
      })
    );

    const rawJson = interaction.output_text?.trim();
    if (!rawJson) {
      res.status(502).json({
        error: 'The reader returned an empty result. Please try again.',
      });
      return;
    }

    let parsed: Record<string, unknown>;
    try {
      parsed = JSON.parse(rawJson) as Record<string, unknown>;
    } catch {
      res.status(502).json({
        error: 'Could not parse structured output. Please try scanning again.',
      });
      return;
    }

    res.json({ result: sanitizeFastPayload(parsed) });
  } catch (err) {
    const formatted = formatApiError(err);
    res.status(formatted.status).json({ error: formatted.message });
  }
});

app.post('/api/refine', async (req: Request, res: Response) => {
  try {
    const body = req.body as {
      currentData?: Record<string, unknown>;
      instruction?: string;
    };

    if (!body.currentData || typeof body.currentData !== 'object') {
      res.status(400).json({ error: 'Missing current document data.' });
      return;
    }
    const instruction = typeof body.instruction === 'string' ? body.instruction.trim() : '';
    if (!instruction) {
      res.status(400).json({ error: 'Please enter a cleanup or formatting instruction.' });
      return;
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
          schema: REFINE_SCHEMA,
        },
        store: false,
      })
    );

    const rawJson = interaction.output_text?.trim();
    if (!rawJson) {
      res.status(502).json({ error: 'No updated document returned.' });
      return;
    }

    const parsed = JSON.parse(rawJson) as Record<string, unknown>;
    res.json({ result: sanitizeFastPayload(parsed) });
  } catch (err) {
    const formatted = formatApiError(err);
    res.status(formatted.status).json({ error: formatted.message });
  }
});

async function startServer() {
  const isProd = process.env.NODE_ENV === 'production';
  const distPath = path.resolve(__dirname, 'dist');

  if (!isProd) {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else if (fs.existsSync(distPath)) {
    app.use(express.static(distPath));
    app.get('*', (_req: Request, res: Response) => {
      res.sendFile(path.join(distPath, 'index.html'));
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`Handwriting Converter server listening on http://0.0.0.0:${PORT}`);
  });
}

startServer().catch((err) => {
  console.error('Failed to start server:', err);
  process.exit(1);
});
