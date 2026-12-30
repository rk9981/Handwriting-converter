import { resolveGeminiApiKey } from '../../lib/ocrService';

export default async () => {
  return new Response(
    JSON.stringify({
      ok: true,
      runtime: 'netlify',
      keyConfigured: Boolean(resolveGeminiApiKey()),
    }),
    {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    }
  );
};
