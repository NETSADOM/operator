// A small client for an MCP server over streamable HTTP: enough for the relay and for a world's tools.
export async function mcpClient(url, token, { timeoutMs = 35000 } = {}) {
  let session = null, id = 0;
  async function rpc(method, params, notify = false) {
    const mine = notify ? null : ++id; // calls may run side by side, so each looks for its own answer
    const r = await fetch(url, {
      method: "POST", signal: AbortSignal.timeout(timeoutMs),
      headers: { "Content-Type": "application/json", Accept: "application/json, text/event-stream", Authorization: `Bearer ${token}`, "MCP-Protocol-Version": "2025-06-18", ...(session ? { "Mcp-Session-Id": session } : {}) },
      body: JSON.stringify({ jsonrpc: "2.0", ...(notify ? {} : { id: mine }), method, params })
    });
    session = r.headers.get("mcp-session-id") ?? session;
    const text = await r.text();
    if (!r.ok) throw Object.assign(new Error(`HTTP ${r.status}: ${text.slice(0, 200)}`), { status: r.status });
    if (notify) return null;
    const lines = [...text.matchAll(/^data: (.*)$/gm)].map(m => m[1]), msg = (lines.length ? lines : [text]).map(x => JSON.parse(x)).find(m => m.id === mine);
    if (!msg) throw new Error(`${method}: no answer`);
    if (msg.error) throw new Error(`${method}: ${msg.error.message}`);
    return msg.result;
  }
  await rpc("initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "operator-desk", version: "0.2.0" } });
  await rpc("notifications/initialized", {}, true);
  return {
    async listTools() { const out = []; let cursor; do { const r = await rpc("tools/list", cursor ? { cursor } : {}); out.push(...r.tools); cursor = r.nextCursor; } while (cursor); return out; },
    async call(name, args) { const r = await rpc("tools/call", { name, arguments: args }); if (r?.isError) throw new Error(r.content?.[0]?.text ?? "tool error"); return r?.structuredContent ?? JSON.parse(r?.content?.[0]?.text ?? "null"); }
  };
}
