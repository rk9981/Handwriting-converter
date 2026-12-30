export function sanitizeFileName(name: string): string {
  return (
    name
      .trim()
      .replace(/[<>:"/\\|?*]+/g, '')
      .replace(/\s+/g, '_')
      .slice(0, 60) || 'handwriting_export'
  );
}

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export function readFileAsDataUrl(file: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(new Error('Failed to read file.'));
    reader.readAsDataURL(file);
  });
}

export async function fetchUrlAsDataUrl(
  url: string
): Promise<{ dataUrl: string; mimeType: string; sizeBytes: number }> {
  const response = await fetch(url);
  if (!response.ok) {
    throw new Error('Could not load sample image.');
  }
  const blob = await response.blob();
  const dataUrl = await readFileAsDataUrl(blob);
  return {
    dataUrl,
    mimeType: blob.type || 'image/jpeg',
    sizeBytes: blob.size,
  };
}

export function inferImageMimeType(fileName: string, rawType?: string): string {
  const normalized = (rawType || '').trim().toLowerCase();
  if (normalized === 'image/jpg' || normalized === 'image/pjpeg' || normalized === 'image/jfif') {
    return 'image/jpeg';
  }
  if (normalized === 'image/x-png') return 'image/png';
  if (normalized === 'image/x-webp') return 'image/webp';
  if (
    normalized === 'image/jpeg' ||
    normalized === 'image/png' ||
    normalized === 'image/webp' ||
    normalized === 'application/pdf'
  ) {
    return normalized;
  }

  const ext = fileName.trim().toLowerCase().split('.').pop() || '';
  if (ext === 'jpg' || ext === 'jpeg' || ext === 'jfif') return 'image/jpeg';
  if (ext === 'png') return 'image/png';
  if (ext === 'webp') return 'image/webp';
  if (ext === 'pdf') return 'application/pdf';
  return normalized || 'image/jpeg';
}

/**
 * Prepares an image for blazing-fast, crisp OCR:
 * - Downscales oversized camera photos (>1600px) so upload & vision processing stay super fast
 * - Compresses heavy PNGs/large JPEGs to crisp JPEG so requests always fit inside Netlify's 6 MB limit
 * - Applies optional rotation & high contrast in a single pass
 */
export function rotateImageDataUrl(
  dataUrl: string,
  mimeType: string,
  rotationDeg: number,
  highContrast = false,
  maxDimension = 1600,
  quality = 0.84
): Promise<{ dataUrl: string; mimeType: string }> {
  const normalized = ((rotationDeg % 360) + 360) % 360;
  const safeMime = mimeType.toLowerCase();
  if (!safeMime.startsWith('image/')) {
    return Promise.resolve({ dataUrl, mimeType: safeMime });
  }

  return new Promise((resolve) => {
    const img = new Image();
    img.onload = () => {
      const tooHeavyForServerless =
        dataUrl.length > 2_400_000 || (safeMime === 'image/png' && dataUrl.length > 1_200_000);
      const needsResize = img.naturalWidth > maxDimension || img.naturalHeight > maxDimension;
      if (normalized === 0 && !highContrast && !needsResize && !tooHeavyForServerless) {
        resolve({ dataUrl, mimeType: safeMime === 'image/jpg' ? 'image/jpeg' : safeMime });
        return;
      }

      const renderAt = (targetMax: number, targetQuality: number): string => {
        const scale =
          img.naturalWidth > targetMax || img.naturalHeight > targetMax
            ? targetMax / Math.max(img.naturalWidth, img.naturalHeight)
            : 1;
        const drawW = Math.max(1, Math.round(img.naturalWidth * scale));
        const drawH = Math.max(1, Math.round(img.naturalHeight * scale));

        const swap = normalized === 90 || normalized === 270;
        const canvas = document.createElement('canvas');
        canvas.width = swap ? drawH : drawW;
        canvas.height = swap ? drawW : drawH;
        const ctx = canvas.getContext('2d');
        if (!ctx) return dataUrl;

        ctx.fillStyle = '#ffffff';
        ctx.fillRect(0, 0, canvas.width, canvas.height);
        if (highContrast) {
          ctx.filter = 'contrast(1.32) brightness(1.04)';
        }
        ctx.translate(canvas.width / 2, canvas.height / 2);
        ctx.rotate((normalized * Math.PI) / 180);
        ctx.drawImage(img, -drawW / 2, -drawH / 2, drawW, drawH);
        return canvas.toDataURL('image/jpeg', targetQuality);
      };

      let encoded = renderAt(maxDimension, quality);
      // Guarantee payload stays safely below Netlify's 6 MB synchronous request cap
      if (encoded.length > 3_800_000) {
        encoded = renderAt(Math.min(maxDimension, 1280), 0.76);
      }

      resolve({
        dataUrl: encoded,
        mimeType: 'image/jpeg',
      });
    };
    img.onerror = () => resolve({ dataUrl, mimeType: safeMime });
    img.src = dataUrl;
  });
}

export function createThumbnailDataUrl(
  dataUrl: string,
  mimeType: string,
  maxWidth = 200
): Promise<string | undefined> {
  if (!mimeType.startsWith('image/')) {
    return Promise.resolve(undefined);
  }
  return new Promise((resolve) => {
    const img = new Image();
    img.onload = () => {
      const scale = Math.min(1, maxWidth / img.naturalWidth);
      const canvas = document.createElement('canvas');
      canvas.width = Math.max(1, Math.round(img.naturalWidth * scale));
      canvas.height = Math.max(1, Math.round(img.naturalHeight * scale));
      const ctx = canvas.getContext('2d');
      if (!ctx) {
        resolve(undefined);
        return;
      }
      ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
      resolve(canvas.toDataURL('image/jpeg', 0.65));
    };
    img.onerror = () => resolve(undefined);
    img.src = dataUrl;
  });
}

export function computeColumnNumericSum(rows: string[][], colIdx: number): number | null {
  let numericCount = 0;
  let total = 0;
  for (const row of rows) {
    const raw = (row[colIdx] ?? '').trim();
    if (!raw) continue;
    const cleaned = raw.replace(/,/g, '');
    if (/^-?\d+(\.\d+)?$/.test(cleaned)) {
      const val = Number(cleaned);
      if (Number.isFinite(val)) {
        numericCount += 1;
        total += val;
      }
    } else if (!/total/i.test(raw)) {
      return null;
    }
  }
  if (numericCount < 2) return null;
  return total;
}

export function makeId(prefix = 'id'): string {
  return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
}
