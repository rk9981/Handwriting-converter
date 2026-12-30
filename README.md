# Handwriting to Excel and Word

Fast handwriting reader that preserves **every line, word, spelling, comma (`,`), and repeated word**, with compulsory **A4 Excel (`.xlsx`)** and **A4 Word (`.docx`)** folder display and downloads.

## Deploying via GitHub & Netlify

This project includes `netlify.toml` and serverless functions under `netlify/functions/` (`ocr.ts`, `refine.ts`, `health.ts`) sharing the exact same OCR engine (`lib/ocrService.ts`).

1. Push this repository to GitHub and connect it to Netlify.
2. Netlify automatically uses `netlify.toml` (`npm run build`, publish `dist`, functions `netlify/functions`).
3. For fastest (~2s) and highest-accuracy handwriting + PDF reading, add your API key in **Netlify → Site configuration → Environment variables**:
   - `GEMINI_API_KEY` = your Gemini API key
4. Trigger a **redeploy** so the environment variable takes effect.
   - Even if `GEMINI_API_KEY` is not yet configured (or if only static files are deployed), image uploads automatically fall back to the built-in browser reader (`tesseract.js`) so reading and A4 Excel/Word export still work without showing an API key error.
