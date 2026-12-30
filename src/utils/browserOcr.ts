import type { DocumentLanguageHint, ExtractedContent } from '../types';
import { countCommas, countWordsInLine } from './wordCount';

function getTesseractLanguage(hint: DocumentLanguageHint): string {
  switch (hint) {
    case 'hindi':
      return 'hin';
    case 'hinglish':
      return 'hin+eng';
    case 'english':
    case 'numbers_tables':
    default:
      return 'eng';
  }
}

/**
 * Zero-key, in-browser OCR fallback powered by Tesseract.js.
 * Only loaded dynamically if the server API is unavailable or no server API key
 * is configured (for example on a static Netlify drag-and-drop deploy).
 */
export async function runBrowserOcrFallback(
  dataUrl: string,
  mimeType: string,
  languageHint: DocumentLanguageHint
): Promise<ExtractedContent> {
  if (mimeType === 'application/pdf') {
    throw new Error(
      'PDF reading requires the server API key. Please upload a JPG/PNG photo of each page instead.'
    );
  }

  const { createWorker } = await import('tesseract.js');
  const lang = getTesseractLanguage(languageHint);
  const worker = await createWorker(lang);

  try {
    const result = await worker.recognize(dataUrl);
    const raw = (result.data?.text ?? '').replace(/\r\n/g, '\n');
    const lines = raw
      .split('\n')
      .map((line) => line.trim())
      .filter((line) => line.length > 0);

    const lineByLine = lines.map((text, idx) => ({
      lineNumber: idx + 1,
      text,
      wordCount: countWordsInLine(text),
      commaCount: countCommas(text),
    }));

    const joined = lines.join('\n');
    const totalWords = lineByLine.reduce((sum, l) => sum + l.wordCount, 0);
    const totalCommas = countCommas(joined);

    const firstLine = lines[0] ?? 'Handwritten Document';
    const shortTitle = firstLine
      .replace(/[\\/?*[\]:<>|"]/g, ' ')
      .split(/\s+/)
      .slice(0, 4)
      .join(' ')
      .slice(0, 40)
      .trim();

    const hasDevanagari = /[\u0900-\u097F]/.test(joined);
    const hasLatin = /[A-Za-z]/.test(joined);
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

    return {
      title: shortTitle || 'Handwritten Page',
      detectedLanguage,
      documentType: 'document',
      summary: `${lineByLine.length} lines · ${totalWords} words · ${totalCommas} commas`,
      confidenceNotes:
        lineByLine.length === 0
          ? ['No clear text was detected. Try taking a brighter, sharper photo.']
          : ['Read using built-in browser mode. Please double-check any tricky handwritten spelling.'],
      lineByLine,
      totalWords,
      totalLines: lineByLine.length,
      totalCommas,
      paragraphs:
        joined.length > 0
          ? [
              {
                id: 'p_1',
                text: joined,
                uncertain: false,
              },
            ]
          : [],
      tables: [],
      rawText: joined,
    };
  } finally {
    await worker.terminate();
  }
}
