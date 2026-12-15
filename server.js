const http = require("http");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { spawn } = require("child_process");

const PORT = Number(process.env.PORT || 3000);
const PROM = process.env.PROMETHEUS_DIR || path.join(__dirname, "Prometheus");
const LUA = process.env.LUA_BIN || "lua5.1";
const FRONTEND_ORIGIN = process.env.FRONTEND_ORIGIN || "*";
const MAX_BODY = 256 * 1024;
const MAX_CODE = 200 * 1024;
const TIMEOUT_MS = 45000;
const rate = new Map();

function cors(res, origin) {
  const allowed = FRONTEND_ORIGIN === "*" ? "*" : FRONTEND_ORIGIN;
  res.setHeader("Access-Control-Allow-Origin", allowed);
  res.setHeader("Vary", "Origin");
  res.setHeader("Access-Control-Allow-Methods", "GET,POST,OPTIONS");
  res.setHeader("Access-Control-Allow-Headers", "Content-Type");
}
function send(res, status, data) {
  res.writeHead(status, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" });
  res.end(JSON.stringify(data));
}
function readJson(req) {
  return new Promise((resolve, reject) => {
    let body = "";
    req.on("data", chunk => {
      body += chunk;
      if (Buffer.byteLength(body) > MAX_BODY) {
        reject(new Error("Request terlalu besar. Maksimum 256 KB."));
        req.destroy();
      }
    });
    req.on("end", () => {
      try { resolve(JSON.parse(body || "{}")); }
      catch { reject(new Error("Format JSON tidak valid.")); }
    });
    req.on("error", reject);
  });
}
function obfuscate(code, requestedPreset) {
  return new Promise((resolve, reject) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "sekt-"));
    const input = path.join(dir, "input.lua");
    const output = path.join(dir, "output.lua");
    fs.writeFileSync(input, code, "utf8");
    const enginePreset = requestedPreset === "Hard" ? "Strong" : requestedPreset;
    const cli = path.join(PROM, "cli.lua");
    if (!fs.existsSync(cli)) {
      fs.rmSync(dir, { recursive: true, force: true });
      return reject(new Error("Prometheus cli.lua tidak ditemukan di direktori engine."));
    }
    const child = spawn(LUA, [cli, "--preset", enginePreset, "--out", output, input], { cwd: PROM, stdio: ["ignore", "pipe", "pipe"] });
    let stdout = "", stderr = "", finished = false;
    const timer = setTimeout(() => child.kill("SIGKILL"), TIMEOUT_MS);
    child.stdout.on("data", d => { stdout += d.toString(); });
    child.stderr.on("data", d => { stderr += d.toString(); });
    const finish = (err, result) => {
      if (finished) return;
      finished = true; clearTimeout(timer);
      fs.rmSync(dir, { recursive: true, force: true });
      err ? reject(err) : resolve(result);
    };
    child.on("error", e => finish(new Error("Gagal menjalankan Lua: " + e.message)));
    child.on("close", code => {
      if (code !== 0) return finish(new Error((stderr || stdout || "Prometheus gagal memproses script.").trim().slice(-1800)));
      try {
        if (!fs.existsSync(output)) throw new Error("Prometheus tidak menghasilkan file output.");
        finish(null, fs.readFileSync(output, "utf8"));
      } catch (e) { finish(e); }
    });
    timer.unref?.();
  });
}
const server = http.createServer(async (req, res) => {
  cors(res, req.headers.origin);
  if (req.method === "OPTIONS") { res.writeHead(204); return res.end(); }
  const url = new URL(req.url, "http://localhost");
  if (req.method === "GET" && url.pathname === "/api/health") {
    return send(res, 200, { ok: true, engine: "Prometheus", presets: ["Weak", "Medium", "Hard"] });
  }
  if (req.method === "POST" && url.pathname === "/api/obfuscate") {
    const ip = (req.headers["x-forwarded-for"] || req.socket.remoteAddress || "unknown").split(",")[0].trim();
    const now = Date.now(), previous = rate.get(ip) || [];
    const recent = previous.filter(t => now - t < 60_000);
    if (recent.length >= 8) return send(res, 429, { error: "Batas 8 proses per menit tercapai. Coba lagi sebentar." });
    recent.push(now); rate.set(ip, recent);
    try {
      const data = await readJson(req);
      if (typeof data.code !== "string" || !data.code.trim()) return send(res, 400, { error: "Masukkan kode Lua terlebih dahulu." });
      if (Buffer.byteLength(data.code, "utf8") > MAX_CODE) return send(res, 413, { error: "Ukuran script maksimal 200 KB." });
      const presets = { Weak: "Weak", Medium: "Medium", Hard: "Hard" };
      const preset = presets[data.preset || "Medium"];
      if (!preset) return send(res, 400, { error: "Preset tidak dikenal." });
      const output = await obfuscate(data.code, preset);
      return send(res, 200, { output, preset });
    } catch (e) { return send(res, 400, { error: e.message || "Terjadi kesalahan." }); }
  }
  return send(res, 404, { error: "Not found" });
});
server.listen(PORT, "0.0.0.0", () => console.log(`SEKTENJOY backend listening on ${PORT}; Prometheus: ${PROM}; Lua: ${LUA}`));
