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
const MODEL_NAME = 'gemini-helium';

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

const EXTRACTION_SCHEMA = {
  type: 'object',
  properties: {
    title: {
      type: 'string',
      description:
        'Short clean document title (2-6 words) suitable for an Excel or Word filename.',
    },
    detectedLanguage: {
      type: 'string',
      description:
        'Detected script/language(s), e.g., English, Hindi (Devanagari), Hindi & English, Marathi, etc.',
    },
    documentType: {
      type: 'string',
      enum: ['table', 'document', 'mixed', 'ledger'],
      description: 'Primary structure of the handwritten page.',
    },
    summary: {
      type: 'string',
      description: 'Concise one-sentence summary of the page content.',
    },
    confidenceNotes: {
      type: 'array',
      items: { type: 'string' },
      description:
        'List of any smudged, crossed-out, or uncertain words/digits the user should double-check. Empty array if everything is clearly legible.',
    },
    lineByLine: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          lineNumber: {
            type: 'integer',
            description: 'Sequential 1-based line number from top to bottom of the page.',
          },
          text: {
            type: 'string',
            description:
              'EXACT verbatim text of this handwritten line. CRITICAL: If ANY word or number is repeated multiple times on this line, write EVERY single occurrence in full. Never skip, deduplicate, shorten, or replace repeated words with ditto marks, etc., or counts.',
          },
        },
        required: ['lineNumber', 'text'],
      },
      description:
        'MANDATORY complete top-to-bottom line-by-line transcription covering EVERY SINGLE handwritten line on the page without omitting even one word or repetition.',
    },
    paragraphs: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          heading: {
            type: 'string',
            description: 'Optional section heading if written on the page.',
          },
          text: {
            type: 'string',
            description:
              'EXACT verbatim paragraph transcription preserving every single word and EVERY repeated word exactly as many times as it appears on the page.',
          },
          uncertain: {
            type: 'boolean',
            description: 'True only if this paragraph contains ambiguous or hard-to-read handwriting.',
          },
        },
        required: ['text'],
      },
      description:
        'Structured verbatim text blocks for Word (.docx) export. Must contain ALL words from lineByLine with ZERO omissions and ALL repetitions intact.',
    },
    tables: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          sheetName: {
            type: 'string',
            description: 'Short Excel sheet tab name (max 28 characters, no / \\ ? * [ ] :).',
          },
          headers: {
            type: 'array',
            items: { type: 'string' },
            description: 'Column headers for the table.',
          },
          rows: {
            type: 'array',
            items: {
              type: 'array',
              items: { type: 'string' },
            },
            description:
              'ALL data rows faithfully extracted without dropping any duplicate or repeated row/word. If a row or word repeats 10 times on the page, emit it all 10 times.',
          },
        },
        required: ['sheetName', 'headers', 'rows'],
      },
      description:
        'Structured tabular data for Excel (.xlsx) and embedded Word tables. Preserve duplicate rows and repeated words exactly as written.',
    },
    rawText: {
      type: 'string',
      description:
        'Complete exact line-by-line verbatim text joining every line in lineByLine with newline characters. ZERO skipped words, ZERO collapsed repetitions.',
    },
  },
  required: [
    'title',
    'detectedLanguage',
    'documentType',
    'summary',
    'confidenceNotes',
    'lineByLine',
    'paragraphs',
    'tables',
    'rawText',
  ],
};

function sanitizeExtractedPayload(parsed: Record<string, unknown>) {
  const safeDocType = ['table', 'document', 'mixed', 'ledger'].includes(
    String(parsed.documentType)
  )
    ? (String(parsed.documentType) as 'table' | 'document' | 'mixed' | 'ledger')
    : 'mixed';

  const rawLines = Array.isArray(parsed.lineByLine) ? parsed.lineByLine : [];
  let lineByLine = rawLines
    .map((item, idx) => {
      const l = (item ?? {}) as Record<string, unknown>;
      const text = typeof l.text === 'string' ? l.text.trim() : String(l.text ?? '').trim();
      return {
        lineNumber: typeof l.lineNumber === 'number' && l.lineNumber > 0 ? Math.floor(l.lineNumber) : idx + 1,
        text,
        wordCount: countWordsUnicode(text),
      };
    })
    .filter((l) => l.text.length > 0);

  const rawTextFromModel = typeof parsed.rawText === 'string' ? parsed.rawText.trim() : '';

  if (lineByLine.length === 0 && rawTextFromModel) {
    lineByLine = rawTextFromModel
      .split(/\r?\n/)
      .map((t) => t.trim())
      .filter(Boolean)
      .map((text, idx) => ({
        lineNumber: idx + 1,
        text,
        wordCount: countWordsUnicode(text),
      }));
  }

  // Always renumber sequentially so line numbers are clean and exact
  lineByLine = lineByLine.map((l, idx) => ({
    lineNumber: idx + 1,
    text: l.text,
    wordCount: countWordsUnicode(l.text),
  }));

  // Derive guaranteed complete rawText from lineByLine so not a single repeated word is dropped
  const combinedFromLines = lineByLine.map((l) => l.text).join('\n');
  const rawText =
    countWordsUnicode(combinedFromLines) >= countWordsUnicode(rawTextFromModel)
      ? combinedFromLines
      : rawTextFromModel;

  const rawParagraphs = Array.isArray(parsed.paragraphs) ? parsed.paragraphs : [];
  let paragraphs = rawParagraphs
    .map((item, index) => {
      const p = (item ?? {}) as Record<string, unknown>;
      return {
        id: `p_${index + 1}`,
        heading:
          typeof p.heading === 'string' && p.heading.trim() ? p.heading.trim() : undefined,
        text: typeof p.text === 'string' ? p.text : String(p.text ?? ''),
        uncertain: Boolean(p.uncertain),
      };
    })
    .filter((p) => (p.heading && p.heading.trim()) || p.text.trim());

  // Ensure Word paragraphs never have fewer words than the full line-by-line transcription
  const paragraphWords = countWordsUnicode(
    paragraphs.map((p) => `${p.heading ?? ''} ${p.text}`).join(' ')
  );
  const fullWordCount = countWordsUnicode(rawText);
  if (paragraphs.length === 0 && rawText) {
    paragraphs = [
      {
        id: 'p_1',
        heading: undefined,
        text: rawText,
        uncertain: false,
      },
    ];
  } else if (fullWordCount > paragraphWords && lineByLine.length > 0 && safeDocType === 'document') {
    paragraphs = [
      {
        id: 'p_1',
        heading: undefined,
        text: rawText,
        uncertain: false,
      },
    ];
  }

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
    summary:
      typeof parsed.summary === 'string' && parsed.summary.trim()
        ? parsed.summary.trim()
        : 'Complete verbatim transcription of handwritten page.',
    confidenceNotes,
    lineByLine,
    totalWords: countWordsUnicode(rawText),
    totalLines: lineByLine.length,
    paragraphs,
    tables,
    rawText,
  };
}

function buildLanguageInstruction(languageHint?: string): string {
  switch (languageHint) {
    case 'english':
      return 'Expect primarily English handwriting (print or cursive).';
    case 'hindi':
      return 'Expect primarily Hindi (Devanagari script) handwriting. Preserve accurate matras, halant, chandrabindu, conjunct characters, and Devanagari spelling. Do NOT transliterate Hindi into Roman letters.';
    case 'hinglish':
      return 'Expect mixed Hindi (Devanagari or Romanized Hinglish) and English handwriting. Preserve each word in the exact script it is written in.';
    case 'numbers_tables':
      return 'Focus heavily on verifying every handwritten digit (0 vs 6, 1 vs 7, 3 vs 8, 4 vs 9), decimal point, date, quantity, rate, and row total. Flag any arithmetic mismatch in confidenceNotes.';
    default:
      return 'Auto-detect the script(s) on the page (English, Hindi/Devanagari, Hinglish, Marathi, Urdu, Bengali, etc.) and transcribe verbatim in the original script.';
  }
}

function buildModeInstruction(mode?: string): string {
  switch (mode) {
    case 'table':
      return 'Prioritize exact table/row/column extraction for Excel. Keep EVERY single row including duplicate/repeated rows and words.';
    case 'ledger':
      return 'This is a handwritten register, bill, invoice, or expense ledger. Extract EVERY line item into a clean table with accurate quantities, rates, and amounts. Double-check totals and note any mismatch in confidenceNotes.';
    case 'document':
      return 'Prioritize complete verbatim prose, headings, lists, and paragraphs for Word (.docx). Do NOT omit any repeated words or lines.';
    default:
      return 'Analyze the page carefully. Extract ALL text verbatim into lineByLine and rawText. Also extract clean structured tables for Excel when tabular/itemized data is present, and complete verbatim paragraphs for Word.';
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

async function runWithRetry<T>(fn: () => Promise<T>, maxRetries = 2): Promise<T> {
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
      await new Promise((r) => setTimeout(r, 800 * Math.pow(2, attempt)));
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
      customInstruction?: string;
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
      ? {
          type: 'document' as const,
          mime_type: mimeType,
          data: cleanBase64,
        }
      : {
          type: 'image' as const,
          mime_type: mimeType,
          data: cleanBase64,
        };

    const systemInstruction = [
      'You are an ultra-accurate verbatim handwriting OCR specialist.',
      'MANDATORY RULES (FOLLOW WITHOUT EXCEPTION):',
      '1. Read EVERY SINGLE LINE from top to bottom and EVERY SINGLE WORD from left to right. Never skip a single line, word, bullet, heading, margin note, or digit.',
      '2. REPEATED WORDS RULE: If the same word, phrase, name, or number appears multiple times on the page (whether 2 times, 5 times, 20 times, or 100 times — for example handwriting practice, chants/naam-jap, tally lists, attendance, or repeated entries), you MUST write EVERY single occurrence individually in exact order. Count carefully! NEVER deduplicate, NEVER summarize, NEVER write "(repeated X times)", NEVER write "etc." or "...". Zero words may be missing.',
      '3. Populate `lineByLine` first with EVERY line from top to bottom, then make sure `rawText` contains the exact same complete text joined by newlines, and make sure `paragraphs` and `tables` preserve ALL repeated words/rows without omission.',
      '4. Never invent words that are not visible on the page. If a word is smudged or unclear, transcribe your best careful reading and note it in `confidenceNotes`.',
      buildLanguageInstruction(body.languageHint),
      buildModeInstruction(body.mode),
      body.customInstruction && body.customInstruction.trim()
        ? `User refinement request: ${body.customInstruction.trim().slice(0, 600)}`
        : '',
    ]
      .filter(Boolean)
      .join('\n\n');

    const promptText =
      'Carefully scan this handwritten page line by line, left to right, top to bottom. Transcribe EVERY single line and EVERY single word verbatim. If any word repeats multiple times, count every repetition accurately and output that word the exact number of times it appears — do not skip even a single word.';

    const interaction = await runWithRetry(() =>
      ai.interactions.create({
        model: MODEL_NAME,
        system_instruction: systemInstruction,
        input: [
          mediaBlock,
          {
            type: 'text',
            text: promptText,
          },
        ],
        generation_config: {
          thinking_level: body.highAccuracy ? 'medium' : 'low',
        },
        response_format: {
          type: 'text',
          mime_type: 'application/json',
          schema: EXTRACTION_SCHEMA,
        },
        store: false,
      })
    );

    const rawJson = interaction.output_text?.trim();
    if (!rawJson) {
      res.status(502).json({
        error: 'The reader returned an empty result. Please try again with a clearer image.',
      });
      return;
    }

    let parsed: Record<string, unknown>;
    try {
      parsed = JSON.parse(rawJson) as Record<string, unknown>;
    } catch {
      res.status(502).json({
        error: 'Could not parse structured output from the reader. Please try scanning again.',
      });
      return;
    }

    res.json({ result: sanitizeExtractedPayload(parsed) });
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
    const interaction = await runWithRetry(() =>
      ai.interactions.create({
        model: MODEL_NAME,
        system_instruction:
          'You are a careful verbatim document editor. Apply ONLY the requested update while strictly keeping EVERY word and EVERY repeated occurrence intact (never deduplicate or delete repeated words unless explicitly asked). Keep `lineByLine`, `rawText`, `paragraphs`, and `tables` synchronized.',
        input: `Current extracted document JSON:\n${JSON.stringify(body.currentData).slice(0, 45000)}\n\nRequested update:\n${instruction.slice(0, 800)}`,
        generation_config: {
          thinking_level: 'low',
        },
        response_format: {
          type: 'text',
          mime_type: 'application/json',
          schema: EXTRACTION_SCHEMA,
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
    res.json({ result: sanitizeExtractedPayload(parsed) });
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
