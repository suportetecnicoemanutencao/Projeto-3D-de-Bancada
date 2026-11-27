// Análise da foto da bancada com Google Gemini (visão).
// Recebe { prompt, images: [{ mime, data(base64) }] } e devolve o JSON gerado pelo modelo.
// A chave fica só no Netlify: variável de ambiente GEMINI_API_KEY (escopo Functions).
// Modelo opcional: GEMINI_MODEL. Sem ela, tenta gemini-3.6-flash e, se não existir para a chave, os seguintes da lista.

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

  // Tenta o modelo configurado e, se ele não existir para esta chave (404), os próximos da lista.
  const models = [Netlify.env.get("GEMINI_MODEL"), "gemini-3.6-flash", "gemini-3.5-flash-lite", "gemini-3.8-flash", "gemini-2.5-flash", "gemini-flash-latest"]
    .filter((m, i, a): m is string => !!m && a.indexOf(m) === i);
  const parts = [{ text: prompt }, ...images.map((im: any) => ({ inline_data: { mime_type: im.mime, data: im.data } }))];
  const call = (model: string, withJsonMode: boolean) => fetch(
    `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`, {
    method: "POST",
    headers: { "content-type": "application/json", "x-goog-api-key": key },
    body: JSON.stringify({
      contents: [{ role: "user", parts }],
      ...(withJsonMode ? { generationConfig: { responseMimeType: "application/json" } } : {}),
    }),
  });

  let r: Response | null = null, used = "", detail = "";
  for (const model of models) {
    used = model;
    r = await call(model, true);
    if (r.status === 400) {                      // pode ser o modo JSON: tenta sem ele antes de desistir
      const d400 = await r.text();
      if (/api key|API_KEY|permission/i.test(d400)) { detail = d400; break; }
      r = await call(model, false);
    }
    if (r.status === 404) { detail = await r.text(); console.error("Gemini 404", model); continue; }
    break;
  }
  if (!r) return json({ error: "gemini", detail: "nenhum modelo" }, 502);
  if (r.status === 429) return json({ error: "rate_limited", modelo: used }, 429);
  if (!r.ok) {
    if (!r.bodyUsed) detail = await r.text();
    console.error("Gemini", r.status, used, detail.slice(0, 600));
    let msg = detail;
    try { msg = JSON.parse(detail)?.error?.message || detail; } catch {}
    return json({ error: "gemini", status: r.status, modelo: used, detail: String(msg).slice(0, 300) }, 502);
  }
  const data: any = await r.json();
  const text = (data?.candidates?.[0]?.content?.parts || []).map((p: any) => p.text || "").join("");
  if (!text) return json({ error: "vazio", motivo: data?.candidates?.[0]?.finishReason || data?.promptFeedback?.blockReason || null }, 502);
  try { return json({ resultado: parseJson(text) }); }
  catch { return json({ error: "formato", detail: text.slice(0, 300) }, 502); }
};
