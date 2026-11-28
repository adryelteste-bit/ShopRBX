/**
 * Cloudflare Worker – Loja do Fisch / Turbo Soccer / ROBUX
 *  1) recebe o pedido do site e manda no Discord com o botão "Aprovar";
 *  2) quando você clica em Aprovar, marca o pedido como aprovado (o site do cliente passa a mostrar "Aprovada");
 *  3) controla o estoque: cada pedido aprovado desconta do estoque (o site usa o de ROBUX).
 *
 * COMO CONFIGURAR (Cloudflare gratuito):
 *  - Workers & Pages > Create > Worker > cole este código > Deploy.
 *  - Storage & Databases > KV > Create namespace (ex.: "fisch-orders").
 *  - No Worker: Settings > Bindings > Add > KV namespace: nome da variável = ORDERS.
 *  - Settings > Variables and Secrets:
 *       DISCORD_WEBHOOK = URL do webhook do Discord (tipo "Secret")  <- use um webhook NOVO
 *       SITE_ORIGIN     = endereço do seu site, ex.: https://seuusuario.github.io  (opcional, mais seguro)
 *  - Copie a URL do Worker (https://nome.seuusuario.workers.dev) e cole em CONFIG.workerUrl no index.html.
 */
export default {
  async fetch(req, env) {
    const url = new URL(req.url);
    const cors = {
      "Access-Control-Allow-Origin": env.SITE_ORIGIN || "*",
      "Access-Control-Allow-Methods": "GET,POST,OPTIONS",
      "Access-Control-Allow-Headers": "Content-Type",
    };
    const json = (o, s = 200) =>
      new Response(JSON.stringify(o), { status: s, headers: { ...cors, "Content-Type": "application/json" } });
    const html = (body, s = 200) =>
      new Response(
        `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><body style="font-family:system-ui;background:#04222c;color:#e9fbff;display:grid;place-items:center;min-height:100vh;margin:0;text-align:center;padding:20px">${body}</body>`,
        { status: s, headers: { "Content-Type": "text/html; charset=utf-8" } }
      );
    const esc = (x) => String(x).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));

    if (req.method === "OPTIONS") return new Response(null, { headers: cors });

    // ---------- novo pedido ----------
    if (url.pathname === "/order" && req.method === "POST") {
      let b;
      try { b = await req.json(); } catch { return json({ ok: false, message: "json inválido" }, 400); }
      const id = String(b.id || "").toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 12);
      if (!id || !Array.isArray(b.items) || !b.items.length) return json({ ok: false, message: "pedido inválido" }, 400);
      if (await env.ORDERS.get("o:" + id)) return json({ ok: false, message: "pedido duplicado" }, 409);

      const order = {
        id,
        nick: String(b.nick || "").slice(0, 40),
        items: b.items.slice(0, 30).map((i) => ({
          k: String(i.k).slice(0, 40),
          name: String(i.name || "").slice(0, 80),
          // ROBUX pode ter quantidades grandes (até o estoque); os outros itens ficam em 1–20
          q: Math.max(1, Math.min(i.k === "rbx" ? 100000 : 20, Math.floor(+i.q) || 1)),
          island: i.island ? String(i.island).slice(0, 40) : undefined,
        })),
        total: String(b.total || "").slice(0, 20),
        status: "pending",
        token: crypto.randomUUID().replace(/-/g, ""),
        at: Date.now(),
      };
      await env.ORDERS.put("o:" + id, JSON.stringify(order), { expirationTtl: 60 * 60 * 24 * 90 });

      const approveUrl = `${url.origin}/approve?id=${id}&t=${order.token}`;
      const shop = { coin: "Fisch", best: "Fisch", acc: "Turbo Soccer", rbx: "ROBUX" };
      const lojas = [...new Set(order.items.map((i) => shop[i.k] || "Fisch"))].join(" + ");
      const lines = order.items.map((i) => `• ${i.q}× ${i.name}${i.island ? ` – ${i.island}` : ""}`).join("\n");
      const onlyNormal = order.items.some((i) => i.k === "best")
        ? "\n⚠️ **SOMENTE bestiário NORMAL – sem Shiny / Sparkling**"
        : "";
      const rbxNote = order.items.some((i) => i.k === "rbx")
        ? "\n⏳ ROBUX: entrega em até 14 dias (7 de entrega + 7 de chegada)"
        : "";
      const content =
        `🛒 **Novo pedido #${id}** (${lojas})\n👤 Nick: **${order.nick}**\n${lines}\n💰 Total: **${order.total}**${onlyNormal}${rbxNote}`;

      const send = (payload, q) =>
        fetch(env.DISCORD_WEBHOOK + q, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ allowed_mentions: { parse: [] }, ...payload }),
        });

      // 1ª tentativa: botão "Aprovar"
      let r = await send(
        { content, components: [{ type: 1, components: [{ type: 2, style: 5, label: "Aprovar", url: approveUrl }] }] },
        "?with_components=true"
      );
      // plano B: link no texto
      if (!r.ok) r = await send({ content: `${content}\n\n✅ [**APROVAR**](${approveUrl})` }, "");
      if (!r.ok) return json({ ok: false, message: "Discord " + r.status }, 502);
      return json({ ok: true });
    }

    // ---------- aprovar (clique no botão do Discord) ----------
    if (url.pathname === "/approve") {
      // evita que o "preview" de link do Discord aprove sozinho
      if (/discordbot|bot|preview|crawler|spider/i.test(req.headers.get("user-agent") || "")) return new Response("ok");
      const id = String(url.searchParams.get("id") || "").toUpperCase().replace(/[^A-Z0-9]/g, "");
      const raw = id && (await env.ORDERS.get("o:" + id));
      if (!raw) return html("<h1>Pedido não encontrado</h1>", 404);
      const order = JSON.parse(raw);
      if (order.token !== url.searchParams.get("t")) return html("<h1>Link inválido</h1>", 403);
      if (order.status !== "approved") {
        order.status = "approved";
        order.approvedAt = Date.now();
        await env.ORDERS.put("o:" + id, JSON.stringify(order), { expirationTtl: 60 * 60 * 24 * 90 });
        const sold = JSON.parse((await env.ORDERS.get("sold")) || "{}");
        for (const i of order.items) sold[i.k] = (sold[i.k] || 0) + i.q;
        await env.ORDERS.put("sold", JSON.stringify(sold));
      }
      return html(
        `<div><div style="font-size:4rem">✅</div><h1>Pedido #${esc(id)} aprovado!</h1><p>${esc(order.nick)} · ${esc(order.total)}</p><p>O site do cliente já vai mostrar “Aprovada”.</p></div>`
      );
    }

    // ---------- consultas do site ----------
    if (url.pathname === "/status") {
      const id = String(url.searchParams.get("id") || "").toUpperCase().replace(/[^A-Z0-9]/g, "");
      const raw = id && (await env.ORDERS.get("o:" + id));
      return json({ status: raw ? JSON.parse(raw).status : "none" });
    }
    if (url.pathname === "/stock") {
      return json({ sold: JSON.parse((await env.ORDERS.get("sold")) || "{}") });
    }

    return json({ ok: true, name: "loja-fisch" });
  },
};
