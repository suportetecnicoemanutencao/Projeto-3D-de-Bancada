// Análise da foto da bancada com Google Gemini (visão).
// Recebe { prompt, images: [{ mime, data(base64) }] } e devolve o JSON gerado pelo modelo.
// A chave fica só no Netlify: variável de ambiente GEMINI_API_KEY (escopo Functions).
// Modelo opcional: GEMINI_MODEL (padrão gemini-3.6-flash, que tem cota gratuita).

const MAX_IMAGES = 3;
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json; charset=utf-8" } });

function parseJson(text: string) {
  const t = text.trim().replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/, "");
  try { return JSON.parse(t); } catch {}
  const a = t.indexOf("{"), b = t.lastIndexOf("}");
  if (a >= 0 && b > a) return JSON.parse(t.slice(a, b + 1));
  throw new Error("resposta sem JSON");
}

export default async (req: Request) => {
  const key = Netlify.env.get("GEMINI_API_KEY");
  if (req.method === "GET") return json({ configurado: !!key });
  if (req.method !== "POST") return json({ error: "metodo" }, 405);
  if (!key) return json({ error: "sem_chave" }, 503);

  let body: any;
  try { body = await req.json(); } catch { return json({ error: "entrada" }, 400); }
  const prompt = typeof body?.prompt === "string" ? body.prompt.slice(0, 20000) : "";
  const images = Array.isArray(body?.images) ? body.images.slice(0, MAX_IMAGES) : [];
  if (!prompt || !images.length) return json({ error: "entrada" }, 400);
  for (const im of images) {
    if (!/^image\/(jpeg|png|webp)$/.test(im?.mime) || typeof im?.data !== "string") return json({ error: "imagem" }, 400);
  }

  const model = Netlify.env.get("GEMINI_MODEL") || "gemini-3.6-flash";
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`;
  const parts = [{ text: prompt }, ...images.map((im: any) => ({ inline_data: { mime_type: im.mime, data: im.data } }))];
  const call = (withJsonMode: boolean) => fetch(url, {
    method: "POST",
    headers: { "content-type": "application/json", "x-goog-api-key": key },
    body: JSON.stringify({
      contents: [{ role: "user", parts }],
      ...(withJsonMode ? { generationConfig: { responseMimeType: "application/json" } } : {}),
    }),
  });

  let r = await call(true);
  if (r.status === 400) r = await call(false); // modelo sem modo JSON: tenta sem ele
  if (r.status === 429) return json({ error: "rate_limited" }, 429);
  if (!r.ok) {
    const detail = (await r.text()).slice(0, 400);
    console.error("Gemini", r.status, detail);
    return json({ error: "gemini", status: r.status, detail }, 502);
  }
  const data: any = await r.json();
  const text = (data?.candidates?.[0]?.content?.parts || []).map((p: any) => p.text || "").join("");
  if (!text) return json({ error: "vazio", motivo: data?.candidates?.[0]?.finishReason || data?.promptFeedback?.blockReason || null }, 502);
  try { return json({ resultado: parseJson(text) }); }
  catch { return json({ error: "formato", detail: text.slice(0, 300) }, 502); }
};
