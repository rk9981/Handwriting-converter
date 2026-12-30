# Photo to Excel and Word

Accurate photo/handwriting reader that prints **exact words, spellings, commas (`,`), columns, and matching text size** into clean A4 **Excel (`.xlsx`)** and **Word (`.docx`)** sheets.

## How to Set `GEMINI_API_KEY` on Netlify & Redeploy

This app keeps `GEMINI_API_KEY` securely on the server (`netlify/functions/ocr.ts`), so it is **not** stored inside GitHub/ZIP files. Follow these steps once on Netlify:

1. Open your site in **Netlify**.
2. Go to **Site configuration → Environment variables**.
3. Click **Add a variable** → **Add a single variable**:
   - **Key**: `GEMINI_API_KEY`
   - **Value**: paste your Gemini API key (without extra quotes or spaces)
   - Click **Create variable**
4. Go to **Deploys → Trigger deploy → Clear cache and deploy site**.

After that redeploy finishes, `/api/ocr` will read photos accurately in ~3–4 seconds and print line-wise, column-wise A4 Excel & Word sheets.
