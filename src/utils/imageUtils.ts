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

export async function fetchUrlAsDataUrl(url: string): Promise<{ dataUrl: string; mimeType: string; sizeBytes: number }> {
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

export function rotateImageDataUrl(
  dataUrl: string,
  mimeType: string,
  rotationDeg: number,
  highContrast = false
): Promise<string> {
  const normalized = ((rotationDeg % 360) + 360) % 360;
  if (normalized === 0 && !highContrast) {
    return Promise.resolve(dataUrl);
  }
  if (!mimeType.startsWith('image/')) {
    return Promise.resolve(dataUrl);
  }

  return new Promise((resolve) => {
    const img = new Image();
    img.onload = () => {
      const swap = normalized === 90 || normalized === 270;
      const canvas = document.createElement('canvas');
      canvas.width = swap ? img.naturalHeight : img.naturalWidth;
      canvas.height = swap ? img.naturalWidth : img.naturalHeight;
      const ctx = canvas.getContext('2d');
      if (!ctx) {
        resolve(dataUrl);
        return;
      }
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      if (highContrast) {
        ctx.filter = 'contrast(1.32) brightness(1.04)';
      }
      ctx.translate(canvas.width / 2, canvas.height / 2);
      ctx.rotate((normalized * Math.PI) / 180);
      ctx.drawImage(img, -img.naturalWidth / 2, -img.naturalHeight / 2);
      resolve(canvas.toDataURL('image/jpeg', 0.92));
    };
    img.onerror = () => resolve(dataUrl);
    img.src = dataUrl;
  });
}

export function createThumbnailDataUrl(dataUrl: string, mimeType: string, maxWidth = 220): Promise<string | undefined> {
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
      // Non-numeric non-total string in this column means don't auto-sum
      return null;
    }
  }
  if (numericCount < 2) return null;
  return total;
}

export function makeId(prefix = 'id'): string {
  return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
}
