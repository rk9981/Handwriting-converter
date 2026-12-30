export default async () => {
  return new Response(JSON.stringify({ ok: true, runtime: 'netlify' }), {
    status: 200,
    headers: { 'Content-Type': 'application/json' },
  });
};
