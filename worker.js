/* Le site est servi tel quel. Trois exceptions seulement.               */
const S3 = "polymarket-upload.s3.us-east-2.amazonaws.com";

/* Les hotes dont on accepte de relayer une image. Le seau Polymarket
   porte les ecussons et les drapeaux, ESPN les photos de joueurs,
   Wikimedia les photos que ESPN n'a pas. Rien d'autre. */
const HOTES = [S3, "a.espncdn.com", "upload.wikimedia.org"];

const UA = "moonx.fi image resolver (contact via https://moonx.fi)";
const SEMAINE = 604800;

const ENTETES = (type) => ({
  "content-type": type,
  "cache-control": "public, max-age=" + SEMAINE + ", immutable",
  "access-control-allow-origin": "*",
  "cross-origin-resource-policy": "cross-origin",
  "x-content-type-options": "nosniff",
});


let TRACE = null;
function note(k, v) { if (TRACE) TRACE.push(k + "=" + v); }

async function json(u) {
  const r = await fetch(u, { headers: { "user-agent": UA, accept: "application/json" },
    cf: { cacheEverything: true, cacheTtl: 86400 } });
  note("http", r.status);
  if (!r.ok) throw new Error("http " + r.status);
  return await r.json();
}

/* ESPN refuse ses recherches aux requetes venant de Cloudflare: verifie,
   elle repond 403 depuis le worker alors qu'elle repond 200 ailleurs. Le
   jeu porte donc la table des identifiants, etablie a l'avance, et ne
   demande ici que l'image, que le CDN d'ESPN sert sans difficulte. */
/* L'image principale de la page Wikipedia anglaise. On ne la garde que
   si la page parle bien d'un joueur de tennis ou d'un combattant: sans
   ce controle, un homonyme quelconque finirait sur la fiche du match.
   L'API renvoie aujourd'hui thumb.wikimedia.org, qui sert exactement le
   meme fichier qu'upload.wikimedia.org; on ramene a ce dernier, le seul
   hote que le relais autorise. */
async function visageWiki(nom, sport) {
  const u = "https://en.wikipedia.org/w/api.php?action=query&prop=pageimages%7Cdescription"
    + "&piprop=thumbnail&pithumbsize=400&format=json&redirects=1&titles="
    + encodeURIComponent(nom.replace(/\s+/g, "_"));
  let d;
  try { d = await json(u); } catch { return null; }
  const pages = (d.query || {}).pages || {};
  const attendu = sport === "mma" ? /mixed martial|\bmma\b|fighter|boxer|kickbox/i : /tennis/i;
  for (const k of Object.keys(pages)) {
    const p = pages[k];
    const src = (p.thumbnail || {}).source;
    if (!src) continue;
    if (!attendu.test(String(p.description || ""))) continue;
    let t;
    try { t = new URL(src); } catch { continue; }
    if (!/^(upload|thumb)\.wikimedia\.org$/.test(t.hostname)) continue;
    t.hostname = "upload.wikimedia.org";
    t.search = "";
    return t.toString();
  }
  return null;
}

async function image(u) {
  let r;
  try { r = await fetch(u, { headers: { "user-agent": UA },
    cf: { cacheEverything: true, cacheTtl: SEMAINE } }); }
  catch (e) { note("img", "ECHEC " + e.message); return null; }
  note("img", r.status + " " + (r.headers.get("content-type") || "?"));
  if (!r.ok) return null;
  const type = r.headers.get("content-type") || "";
  if (!type.startsWith("image/")) { await r.body?.cancel(); return null; }
  return new Response(r.body, { status: 200, headers: ENTETES(type) });
}

/* Photo ESPN d'abord: un PNG detoure, fait pour etre pose sur un fond.
   Sinon Wikipedia. Sinon rien, et le jeu retombe sur le drapeau ou les
   initiales. */
async function visage(nom, sport, id) {
  note("id", id || "-");
  if (id) {
    const r = await image("https://a.espncdn.com/i/headshots/" + sport + "/players/full/" + id + ".png");
    note("headshot", r ? "ok" : "ko");
    if (r) return r;
  }
  const w = await visageWiki(nom, sport);
  note("wiki", w ? "ok" : "-");
  if (w) return await image(w);
  return null;
}


const PM_G = "https://gamma-api.polymarket.com";
const PM_D = "https://data-api.polymarket.com";
const JOUR = 86400;

async function pm(u) {
  for (let i = 0; ; i++) {
    const r = await fetch(u, { headers: { "user-agent": UA, accept: "application/json" } });
    if (r.ok) return await r.json();
    if ((r.status === 429 || r.status >= 500) && i < 4) {
      await r.body?.cancel();
      const w = Math.min(8, Number(r.headers.get("retry-after")) || [1, 2, 3, 5][i]);
      await new Promise((ok) => setTimeout(ok, w * 1000));
      continue;
    }
    throw new Error("pm " + r.status);
  }
}
function liste(d) {
  if (Array.isArray(d)) return d;
  for (const k of ["data", "activity", "activities", "items", "results", "history"]) {
    if (d && Array.isArray(d[k])) return d[k];
  }
  return [];
}
function suite(d) {
  if (!d || Array.isArray(d)) return null;
  if (d.pagination && typeof d.pagination === "object") d = d.pagination;
  const c = d.next_cursor ?? d.nextCursor ?? d.cursor ?? d.next ?? null;
  return c === "" || c === "LTE=" ? null : c;
}
function quand(x) {
  const t = x.timestamp ?? x.time ?? x.created_at ?? x.createdAt ?? x.block_timestamp;
  const n = typeof t === "number" ? t : Number(t);
  if (Number.isFinite(n) && n > 0) return n > 1e12 ? n / 1000 : n;
  const p = Date.parse(t);
  return Number.isFinite(p) ? p / 1000 : 0;
}
function sens(x) { return String(x.side ?? x.SIDE ?? x.trade_side ?? "").toUpperCase(); }
function trace(x) { return x.transaction_hash ?? x.transactionHash ?? x.tx_hash ?? x.txHash ?? x.hash ?? null; }

function lire(q) {
  q = String(q || "").trim().slice(0, 200);
  const a = q.match(/0x[0-9a-fA-F]{40}/);
  if (a) return { addr: a[0].toLowerCase() };
  try { q = decodeURIComponent(q); } catch {}
  let n = q.replace(/^(https?:\/\/)?(www\.)?polymarket\.com\//i, "").replace(/^profile\//i, "")
    .replace(/^@/, "").replace(/[\/?#].*$/, "").trim();
  if (!/^[A-Za-z0-9_.\-]{1,42}$/.test(n)) return null;
  return { name: n };
}

async function profil(q) {
  const k = lire(q);
  if (!k) return null;
  if (k.addr) {
    let p = null;
    try { p = await pm(PM_G + "/public-profile?address=" + k.addr); } catch { p = null; }
    const w = (p && (p.proxyWallet || p.proxy_wallet)) || k.addr;
    const nom = p && (p.name || p.pseudonym) && !/^0x[0-9a-f]{40}/i.test(p.name || "") ? (p.name || p.pseudonym) : null;
    return { addr: String(w).toLowerCase(), name: nom };
  }
  const d = await pm(PM_G + "/public-search?q=" + encodeURIComponent(k.name) + "&search_profiles=true&limit_per_type=20");
  const ps = (d && (d.profiles || d.users)) || [];
  const bas = k.name.toLowerCase();
  const t = ps.find((p) => String(p.name || "").toLowerCase() === bas)
    || ps.find((p) => String(p.pseudonym || "").toLowerCase() === bas);
  const w = t && (t.proxyWallet || t.proxy_wallet || t.address);
  if (!w) return null;
  return { addr: String(w).toLowerCase(), name: t.name || k.name };
}

async function compte(addr) {
  const depuis = Date.now() / 1000 - 30 * JOUR;
  const vus = new Set();
  let c = null, pages = 0, fini = false;
  while (pages < 20) {
    const u = PM_D + "/v2/activity?user=" + addr + "&type=TRADE&limit=500" + (c ? "&cursor=" + encodeURIComponent(c) : "");
    let d;
    try { d = await pm(u); } catch (e) { if (!pages) throw e; return { shots: vus.size, plus: true, part: true }; }
    const l = liste(d);
    pages++;
    for (const x of l) {
      const t = quand(x);
      if (t && t < depuis) { fini = true; continue; }
      if (x.type && String(x.type).toUpperCase() !== "TRADE") continue;
      if (sens(x) !== "BUY") continue;
      vus.add(trace(x) || JSON.stringify([t, x.asset ?? x.asset_id ?? "", x.size ?? ""]));
    }
    c = suite(d);
    if (fini || !c || !l.length) { fini = true; break; }
  }
  return { shots: vus.size, plus: !fini };
}

async function verifie(q, ctx) {
  const k = lire(q);
  if (!k) return { ok: false, err: "bad" };
  const clef = new Request("https://moonx.fi/_check/v1/" + encodeURIComponent((k.addr || k.name).toLowerCase()));
  const cache = caches.default;
  const vu = await cache.match(clef);
  if (vu) return await vu.json();
  let out, age = 600;
  try {
    const p = await profil(q);
    if (!p) out = { ok: false, err: "notfound" };
    else {
      const n = await compte(p.addr);
      out = { ok: true, name: p.name, addr: p.addr, shots: n.shots, plus: n.plus, mnx: n.shots * 1000 };
      if (n.part) age = 60;
    }
  } catch (e) {
    return { ok: false, err: "upstream", why: String((e && e.message) || e).slice(0, 40) };
  }
  const garde = (c) => ctx.waitUntil(cache.put(c, new Response(JSON.stringify(out),
    { headers: { "content-type": "application/json", "cache-control": "public, max-age=" + age } })));
  garde(clef);
  if (out.ok && out.addr !== k.addr) garde(new Request("https://moonx.fi/_check/v1/" + out.addr));
  return out;
}

let CARTE = null;
let CRC = null;

async function octets(env, chemin) {
  const r = await env.ASSETS.fetch(new Request("https://moonx.fi" + chemin));
  if (!r.ok) throw new Error("asset " + chemin);
  return new Uint8Array(await r.arrayBuffer());
}
async function flux(b, z) {
  const s = new Blob([b]).stream().pipeThrough(z ? new CompressionStream("deflate") : new DecompressionStream("deflate"));
  return new Uint8Array(await new Response(s).arrayBuffer());
}
async function materiel(env) {
  if (CARTE) return CARTE;
  const [f, g] = await Promise.all([octets(env, "/assets/check/fond-v1.bin"), octets(env, "/assets/check/glyphs-v1.bin")]);
  const W = (f[0] << 8) | f[1], H = (f[2] << 8) | f[3], B0 = f[4], n = (f[5] << 8) | f[6];
  const pal = f.slice(10, 10 + n * 3);
  const pix = await flux(f.slice(10 + n * 3), false);
  const hl = ((g[0] << 24) >>> 0) + (g[1] << 16) + (g[2] << 8) + g[3];
  const tete = JSON.parse(new TextDecoder().decode(g.subarray(4, 4 + hl)));
  CARTE = { W, H, B0, debut: [f[7], f[8], f[9]], pal, pix, tete, nib: g.subarray(4 + hl) };
  return CARTE;
}
function glyphe(F, ch) { return F.g[ch.codePointAt(0)] || F.g[63]; }
function largeur(c, f, t, esp) {
  const F = c.tete[f];
  let w = 0;
  for (const ch of t) w += glyphe(F, ch)[4] + esp;
  return w - esp;
}
function ecrit(c, img, f, t, x, y, coul, esp) {
  const F = c.tete[f], base = c.debut[coul];
  for (const ch of t) {
    const [w, h, ox, oy, adv, off] = glyphe(F, ch);
    const gx = Math.round(x + ox), gy = Math.round(y + oy);
    for (let j = 0; j < h; j++) {
      const py = gy + j;
      if (py < 0 || py >= c.H) continue;
      for (let i = 0; i < w; i++) {
        const px = gx + i;
        if (px < 0 || px >= c.W) continue;
        const k = j * w + i, b = c.nib[off + (k >> 1)], l = k & 1 ? b & 15 : b >> 4;
        if (!l) continue;
        const p = py * c.W + px, cur = img[p];
        if (cur === c.B0) img[p] = base + l - 1;
        else if (cur >= base && cur < base + 15) img[p] = base + Math.max(l, cur - base + 1) - 1;
        else if (l >= 8) img[p] = base + 14;
      }
    }
    x += adv + esp;
  }
}
function crc(b) {
  if (!CRC) {
    CRC = new Uint32Array(256);
    for (let n = 0; n < 256; n++) {
      let c = n;
      for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
      CRC[n] = c >>> 0;
    }
  }
  let c = 0xffffffff;
  for (let i = 0; i < b.length; i++) c = CRC[(c ^ b[i]) & 255] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
function morceau(type, data) {
  const o = new Uint8Array(12 + data.length), dv = new DataView(o.buffer);
  dv.setUint32(0, data.length);
  for (let i = 0; i < 4; i++) o[4 + i] = type.charCodeAt(i);
  o.set(data, 8);
  dv.setUint32(8 + data.length, crc(o.subarray(4, 8 + data.length)));
  return o;
}
async function png(c, img) {
  const L = c.W + 1, raw = new Uint8Array(L * c.H);
  for (let y = 0; y < c.H; y++) raw.set(img.subarray(y * c.W, (y + 1) * c.W), y * L + 1);
  const z = await flux(raw, true);
  const ih = new Uint8Array(13), dv = new DataView(ih.buffer);
  dv.setUint32(0, c.W); dv.setUint32(4, c.H); ih[8] = 8; ih[9] = 3;
  const parts = [new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]), morceau("IHDR", ih),
    morceau("PLTE", c.pal), morceau("IDAT", z), morceau("IEND", new Uint8Array(0))];
  const out = new Uint8Array(parts.reduce((a, p) => a + p.length, 0));
  let o = 0;
  for (const p of parts) { out.set(p, o); o += p.length; }
  return out;
}
function nombre(n) { return String(n).replace(/\B(?=(\d{3})+(?!\d))/g, ","); }
function qui(r) {
  if (r.name) return r.name;
  return r.addr.slice(0, 6) + "…" + r.addr.slice(-4);
}
function textes(r) {
  if (!r || !r.ok) return { k: "STACK CHECK", a: "every shot on MOONX =", b: "1,000 $MNX", c: "see what yours would have stacked." };
  const n = nombre(r.shots) + (r.plus ? "+" : "");
  if (!r.shots) return { k: "LAST 30 DAYS ON POLYMARKET: 0 SHOTS", nom: qui(r), a: ", your first shot =", b: "1,000 $MNX", c: "on MOONX. win or lose." };
  return { k: "LAST 30 DAYS ON POLYMARKET: " + n + (r.shots === 1 ? " SHOT" : " SHOTS"), nom: qui(r), a: " left", b: nombre(r.mnx) + (r.plus ? "+" : "") + " $MNX", c: "on the table." };
}
async function carte(env, r) {
  const c = await materiel(env);
  const img = c.pix.slice();
  const t = textes(r);
  const X = 64, MAX = 1072, EL = -1.2;
  ecrit(c, img, "m", t.k, X, 186, 2, 3);
  let a = t.a;
  if (t.nom) {
    let nom = t.nom;
    while (nom.length > 4 && largeur(c, "l", nom + a, EL) > MAX) nom = nom.slice(0, -2) + "…";
    a = nom + a;
  }
  while (a.length > 4 && largeur(c, "l", a, EL) > MAX) a = a.slice(0, -2) + "…";
  ecrit(c, img, "l", a, X, 266, 0, EL);
  let f = "b76";
  for (const k of ["b136", "b112", "b92", "b76"]) {
    if (largeur(c, k, t.b, -0.035 * c.tete[k].s) <= MAX) { f = k; break; }
  }
  const s = c.tete[f].s, cap = -glyphe(c.tete[f], "0")[3];
  ecrit(c, img, f, t.b, X - 4, Math.round(352 + cap / 2), 1, -0.035 * s);
  ecrit(c, img, "l", t.c, X, 488, 0, EL);
  return await png(c, img);
}

const SUPA = "https://xcyqdfhnpntcloimotoo.supabase.co/rest/v1/rpc/mnx_check_hit";
const SUPA_CLE = "sb_publishable_yNkJH7UWdsi7w_J_Qt1yQg_EzBDI2ao";
async function base(fn, corps) {
  return await fetch("https://xcyqdfhnpntcloimotoo.supabase.co/rest/v1/rpc/" + fn, {
    method: "POST",
    headers: { apikey: SUPA_CLE, authorization: "Bearer " + SUPA_CLE, "content-type": "application/json" },
    body: JSON.stringify(corps),
  });
}
function reponse(statut, corps) {
  return new Response(JSON.stringify(corps), { status: statut,
    headers: { "content-type": "application/json", "cache-control": "no-store" } });
}
async function croissance(request, url) {
  const m = (request.headers.get("authorization") || "").match(/^Bearer ([0-9a-f]{64})$/);
  if (request.method === "POST") return await croissanceApp(request, m);
  if (request.method !== "GET") return reponse(405, { ok: false, err: "method" });
  if (!m) return reponse(401, { ok: false, err: "unauthorized" });
  const days = Math.min(90, Math.max(1, parseInt(url.searchParams.get("days") || "7", 10) || 7));
  let r, d, a, app = [];
  try {
    [r, a] = await Promise.all([
      base("growth_read", { p_token: m[1], p_days: days }),
      base("growth_app_read", { p_token: m[1], p_days: days }).catch(() => null),
    ]);
    d = await r.json();
  } catch { return reponse(502, { ok: false, err: "upstream" }); }
  if (!r.ok) {
    if (d && d.message === "unauthorized") return reponse(401, { ok: false, err: "unauthorized" });
    if (d && d.code === "PGRST202") return reponse(503, { ok: false, err: "not_ready" });
    return reponse(502, { ok: false, err: "upstream" });
  }
  if (a && a.ok) { try { app = await a.json(); } catch {} }
  const V = ["visits", "signup_clicks", "login_clicks"], A = ["accounts", "first_shots", "shots"];
  const recus = new Set(app.map((x) => x.day));
  const ligne = (day, code) => {
    const t = { day, code };
    for (const k of V) t[k] = 0;
    for (const k of A) t[k] = recus.has(day) ? 0 : null;
    return t;
  };
  const rows = new Map();
  const prend = (x) => {
    const c = x.day + " " + x.code;
    if (!rows.has(c)) rows.set(c, ligne(x.day, x.code));
    return rows.get(c);
  };
  for (const x of d) { const t = prend(x); for (const k of V) t[k] = x[k]; }
  for (const x of app) if (x.by === "last") { const t = prend(x); for (const k of A) t[k] = x[k]; }
  const codes = {}, premiers = {};
  for (const x of rows.values()) {
    const t = codes[x.code] || (codes[x.code] = { code: x.code, visits: 0, signup_clicks: 0, login_clicks: 0,
      accounts: app.length ? 0 : null, first_shots: app.length ? 0 : null, shots: app.length ? 0 : null });
    for (const k of V) t[k] += x[k];
    for (const k of A) if (x[k] !== null) t[k] += x[k];
  }
  for (const x of app) if (x.by === "first") {
    const t = premiers[x.code] || (premiers[x.code] = { code: x.code, accounts: 0, first_shots: 0, shots: 0 });
    for (const k of A) t[k] += x[k];
  }
  return reponse(200, { ok: true, tz: "Europe/Paris", days, generated_at: new Date().toISOString(),
    missing: app.length ? [] : A,
    app_days: [...recus].sort(),
    codes: Object.values(codes).sort((x, y) => y.first_shots - x.first_shots || y.accounts - x.accounts || y.signup_clicks - x.signup_clicks || y.visits - x.visits),
    first_touch: Object.values(premiers).sort((x, y) => y.first_shots - x.first_shots || y.accounts - x.accounts),
    rows: [...rows.values()].sort((x, y) => (x.day < y.day ? 1 : x.day > y.day ? -1 : y.visits - x.visits)) });
}
// L'app envoie ici ses totaux du jour : comptes, premiers shots et shots par code.
async function croissanceApp(request, m) {
  if (!m) return reponse(401, { ok: false, err: "unauthorized" });
  const brut = await request.text();
  let l = null;
  if (brut.length <= 300000) { try { l = JSON.parse(brut); } catch {} }
  if (!Array.isArray(l) || !l.length || l.length > 2000) return reponse(400, { ok: false, err: "bad_rows" });
  let r, d;
  try { r = await base("growth_app_write", { p_token: m[1], p_rows: l }); d = await r.json(); }
  catch { return reponse(502, { ok: false, err: "upstream" }); }
  if (r.ok) return reponse(200, { ok: true, saved: d });
  if (d && d.message === "unauthorized") return reponse(401, { ok: false, err: "unauthorized" });
  if (d && d.code === "PGRST202") return reponse(503, { ok: false, err: "not_ready" });
  if (r.status < 500 || (d && d.code === "21000")) return reponse(400, { ok: false, err: "bad_rows" });
  return reponse(502, { ok: false, err: "upstream" });
}
async function compteur() {
  try {
    const r = await fetch(SUPA, { method: "POST", headers: { apikey: SUPA_CLE, authorization: "Bearer " + SUPA_CLE, "content-type": "application/json" }, body: "{}" });
    await r.body?.cancel();
  } catch {}
}

function utf8(r) {
  const t = r.headers.get("content-type") || "";
  if (!/^text\/(html|plain)/i.test(t) || /charset/i.test(t)) return r;
  const n = new Response(r.body, r);
  n.headers.set("content-type", t.split(";")[0].trim() + "; charset=utf-8");
  return n;
}

async function route(request, env, ctx) {
    const url = new URL(request.url);

    if (url.pathname.startsWith("/assets/launch/") && url.pathname.endsWith(".mp4")) {
      const r = await env.ASSETS.fetch(new Request(url.origin + url.pathname));
      if (!r.ok) return r;
      const h = new Headers(r.headers);
      h.set("accept-ranges", "bytes");
      h.set("content-type", "video/mp4");
      const range = request.headers.get("range");
      const m = range && /^bytes=(\d*)-(\d*)$/.exec(range.trim());
      if (!m || (m[1] === "" && m[2] === "")) return new Response(r.body, { status: 200, headers: h });
      const buf = await r.arrayBuffer();
      const size = buf.byteLength;
      let start, end;
      if (m[1] === "") { start = Math.max(0, size - Number(m[2])); end = size - 1; }
      else { start = Number(m[1]); end = m[2] === "" ? size - 1 : Math.min(Number(m[2]), size - 1); }
      if (start >= size || start > end) {
        h.set("content-range", "bytes */" + size);
        h.delete("content-length");
        return new Response(null, { status: 416, headers: h });
      }
      h.set("content-range", "bytes " + start + "-" + end + "/" + size);
      h.set("content-length", String(end - start + 1));
      return new Response(buf.slice(start, end + 1), { status: 206, headers: h });
    }

    if (url.hostname === "www.moonx.fi") {
      url.hostname = "moonx.fi";
      return Response.redirect(url.toString(), 301);
    }

    /* Play a ete debranche. Les vieux liens, les partages et les pubs
       encore en vol atterrissent sur l'accueil plutot que sur un mur.
       On garde la chaine de parametres: une visite venue d'une pub reste
       attribuee a sa campagne. Redirection temporaire et non permanente,
       pour que le jeu puisse revenir en retirant simplement ce bloc. */
    if (url.pathname === "/play" || url.pathname === "/play.html") {
      const vers = new URL("https://moonx.fi/");
      vers.search = url.search;
      return Response.redirect(vers.toString(), 302);
    }

    /* Le visage d'un combattant ou d'un joueur de tennis. On garde la
       reponse une semaine, y compris l'absence de photo: sans ca chaque
       affichage d'une liste de tennis relancerait deux recherches par
       joueur. */
    if (url.pathname === "/face") {
      const nom = (url.searchParams.get("n") || "").trim().replace(/\s+/g, " ").slice(0, 64);
      const sport = url.searchParams.get("s") === "mma" ? "mma" : "tennis";
      if (nom.length < 3) return new Response("bad name", { status: 400 });
      const brut = url.searchParams.get("i") || "";
      const id = /^[0-9]{1,9}$/.test(brut) ? brut : null;
      if (url.searchParams.get("d") === "1") {
        TRACE = [];
        let got = null;
        try { got = await visage(nom, sport, id); } catch (e) { note("erreur", e.message); }
        const t = TRACE.join(" | ");
        TRACE = null;
        if (got) await got.body?.cancel();
        return new Response(JSON.stringify({ nom, sport, id, trouve: !!got, etapes: t }, null, 1),
          { headers: { "content-type": "application/json", "cache-control": "no-store" } });
      }
      const clef = new Request("https://moonx.fi/_face/" + sport + "/" + (id || "0") + "/"
        + encodeURIComponent(nom.toLowerCase()));
      const cache = caches.default;
      const vu = await cache.match(clef);
      if (vu) return vu;
      let rep = null;
      try { rep = await visage(nom, sport, id); } catch { rep = null; }
      if (!rep) {
        rep = new Response("no face", {
          status: 404,
          headers: { "content-type": "text/plain", "cache-control": "public, max-age=" + SEMAINE },
        });
      }
      ctx.waitUntil(cache.put(clef, rep.clone()));
      return rep;
    }

    /* Une image que l'on dessine sur une toile, la carte de partage,
       doit etre chargee en mode "anonymous", et le navigateur refuse un
       hote qui ne renvoie pas d'en-tete d'origine. On la fait donc
       passer par ici, qui est notre domaine.

       Relais volontairement etroit: trois hotes nommes, en lecture
       seule, et seulement des images. Ce n'est pas un relais ouvert. */
    if (url.pathname === "/crest") {
      const raw = url.searchParams.get("u") || "";
      let target;
      try { target = new URL(raw); } catch { return new Response("bad url", { status: 400 }); }
      if (target.protocol !== "https:" || HOTES.indexOf(target.hostname) < 0) {
        return new Response("forbidden host", { status: 403 });
      }
      const up = await fetch(target.toString(), {
        method: "GET",
        headers: { "user-agent": UA },
        cf: { cacheEverything: true, cacheTtl: 86400 },
      });
      if (!up.ok) return new Response("upstream", { status: 502 });
      const type = up.headers.get("content-type") || "";
      if (!type.startsWith("image/")) return new Response("not an image", { status: 415 });
      return new Response(up.body, { status: 200, headers: ENTETES(type) });
    }

    if (url.pathname === "/pass" && Date.now() >= Date.parse("2026-12-16T07:30:00Z")) {
      const page = await env.ASSETS.fetch(request);
      const met = (v) => ({ element(e) { e.setAttribute("content", v); } });
      const fini = Date.now() >= Date.parse("2027-01-22T00:00:00Z");
      const desc = fini
        ? "Trade Polymarket. Stack $MNX with every shot: +1,000 $MNX per shot, win or lose. Unlock $SPCX rewards. Sign up with your email, pay by card."
        : "10,000 $MNX free. 5 shots before Jan 21 add 90,000. Open until Jan 21, 23:59 UTC.";
      const alt = fini
        ? "MOONX: Trade Polymarket. Stack $MNX with every shot. Unlock $SPCX rewards. +1,000 $MNX on every Polymarket shot."
        : "MOONX Launch Pass: 10,000 $MNX. Free. 5 quests, no deposit. +90,000 for 5 shots before Jan 21. Open until Jan 21, 23:59 UTC.";
      const img = "https://moonx.fi/" + (fini ? "og-image-v4.png" : "assets/img/og-pass-open-v4.png");
      let h = new HTMLRewriter()
        .on('meta[property="og:image"]', met(img))
        .on('meta[name="twitter:image"]', met(img))
        .on('meta[property="og:image:alt"]', met(alt))
        .on('meta[name="twitter:image:alt"]', met(alt))
        .on('meta[property="og:description"]', met(desc));
      if (fini) h = h.on('meta[property="og:title"]', met("MOONX | Trade Polymarket. Stack $MNX with every shot. Unlock $SPCX rewards."))
        .on('meta[name="description"]', met(desc));
      return h.transform(page);
    }

    if (url.pathname === "/check" || url.pathname === "/check.html") {
      if (url.pathname === "/check.html") {
        url.pathname = "/check";
        return Response.redirect(url.toString(), 301);
      }
      const page = await env.ASSETS.fetch(new Request("https://moonx.fi/check.html"));
      const q = (url.searchParams.get("u") || "").trim().slice(0, 200);
      if (!q || !lire(q)) return page;
      const img = "https://moonx.fi/check/card.png?u=" + encodeURIComponent(q);
      const lien = "https://moonx.fi/check?u=" + encodeURIComponent(q);
      const k = lire(q);
      const nom = k.name ? k.name : k.addr.slice(0, 6) + "\u2026" + k.addr.slice(-4);
      const titre = nom + " on MOONX Stack Check: what 30 days of Polymarket shots would have stacked";
      const fixe = (v) => ({ element(e) { e.setAttribute("content", v); } });
      return new HTMLRewriter()
        .on('meta[property="og:image"]', fixe(img))
        .on('meta[name="twitter:image"]', fixe(img))
        .on('meta[property="og:url"]', fixe(lien))
        .on('meta[property="og:title"]', fixe(titre))
        .transform(page);
    }

    if (url.pathname === "/check/card.png") {
      const q = (url.searchParams.get("u") || "").trim().slice(0, 200);
      const clef = new Request("https://moonx.fi/_card/v3/" + encodeURIComponent(q.toLowerCase()));
      const cache = caches.default;
      const vu = await cache.match(clef);
      if (vu) return vu;
      let r = null, corps = null, err = "";
      try {
        r = q ? await verifie(q, ctx) : null;
        corps = await carte(env, r);
      } catch (e) {
        err = String((e && e.message) || e).slice(0, 120);
        CARTE = null;
        try { corps = await carte(env, null); r = null; } catch { corps = null; }
      }
      if (!corps) return Response.redirect("https://moonx.fi/og-image-v4.png", 302);
      const age = err ? 30 : !q || (r && (r.ok || r.err === "notfound")) ? 600 : 60;
      const h = { "content-type": "image/png", "cache-control": "public, max-age=" + age };
      if (err) h["x-check"] = err;
      const rep = new Response(corps, { headers: h });
      if (!err) ctx.waitUntil(cache.put(clef, rep.clone()));
      return rep;
    }

    if (url.pathname === "/api/check") {
      const q = url.searchParams.get("u") || "";
      const out = await verifie(q, ctx);
      if (out.ok || out.err === "notfound") ctx.waitUntil(compteur());
      return new Response(JSON.stringify(out), {
        status: out.ok || out.err === "notfound" ? 200 : out.err === "bad" ? 400 : 502,
        headers: { "content-type": "application/json", "cache-control": "no-store" },
      });
    }

    if (url.pathname === "/api/hit") {
      if (request.method !== "POST") return new Response("method", { status: 405 });
      const de = request.headers.get("origin") || "";
      const ua = request.headers.get("user-agent") || "";
      if (!/^https:\/\/(www\.)?moonx\.fi$/.test(de)) return new Response(null, { status: 403 });
      if (!ua || /bot|crawl|spider|slurp|preview|headless|lighthouse|facebookexternalhit|curl|python/i.test(ua)) return new Response(null, { status: 204 });
      const brut = (await request.text()).slice(0, 200);
      let d = null;
      try { d = JSON.parse(brut); } catch {}
      const e = d && String(d.e || "");
      if (!d || !["visit", "signup_click", "login_click"].includes(e)) return new Response(null, { status: 400 });
      ctx.waitUntil(base("growth_hit", { p_code: String(d.c || "none"), p_event: e }).catch(() => {}));
      return new Response(null, { status: 204, headers: { "cache-control": "no-store" } });
    }

    if (url.pathname === "/api/growth") return await croissance(request, url);

    return env.ASSETS.fetch(request);
}

export default {
  async fetch(request, env, ctx) {
    return utf8(await route(request, env, ctx));
  }
};
