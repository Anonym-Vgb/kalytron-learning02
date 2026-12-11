const json = (data, status = 200) => new Response(JSON.stringify(data), {
  status,
  headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store", "x-content-type-options": "nosniff" }
});

function base64url(input) {
  const bytes = input instanceof Uint8Array ? input : new TextEncoder().encode(input);
  let binary = "";
  bytes.forEach((b) => (binary += String.fromCharCode(b)));
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

async function signJwt(payload, secret) {
  const data = `${base64url(JSON.stringify({ alg: "HS256", typ: "JWT" }))}.${base64url(JSON.stringify(payload))}`;
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const sig = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(data));
  return `${data}.${base64url(new Uint8Array(sig))}`;
}

// Appel PostgREST avec le jeton de l'utilisateur : la RLS de Supabase s'applique.
const rest = (env, token, path, init = {}) => fetch(`${env.SUPABASE_URL}/rest/v1/${path}`, {
  ...init,
  headers: { apikey: env.SUPABASE_ANON_KEY, authorization: `Bearer ${token}`, "content-type": "application/json", ...(init.headers || {}) }
});

async function handleToken(request, env) {
  if (request.method !== "POST") return json({ error: "Méthode non autorisée." }, 405);
  const auth = request.headers.get("authorization") || "";
  const accessToken = auth.startsWith("Bearer ") ? auth.slice(7) : "";
  if (!accessToken) return json({ error: "Connexion requise." }, 401);

  const missing = ["SUPABASE_URL", "SUPABASE_ANON_KEY", "LIVEKIT_URL", "LIVEKIT_API_KEY", "LIVEKIT_API_SECRET"].filter((k) => !env[k]);
  if (missing.length) return json({ error: `Configuration serveur incomplète : ${missing.join(", ")}` }, 503);

  const userRes = await fetch(`${env.SUPABASE_URL}/auth/v1/user`, { headers: { apikey: env.SUPABASE_ANON_KEY, authorization: `Bearer ${accessToken}` } });
  if (!userRes.ok) return json({ error: "Session invalide ou expirée." }, 401);
  const user = await userRes.json();

  let body;
  try { body = await request.json(); } catch { return json({ error: "Corps JSON invalide." }, 400); }
  const sessionId = String(body.session_id || "");
  if (!/^[0-9a-f-]{36}$/i.test(sessionId)) return json({ error: "Séance invalide." }, 400);

  // La RLS ne renvoie la séance que si l'utilisateur est inscrit au cours ou le gère.
  const sRes = await rest(env, accessToken, `live_sessions?id=eq.${sessionId}&select=id,title,course_id,room_name,starts_at,duration_min,status`);
  const rows = sRes.ok ? await sRes.json() : [];
  const session = rows[0];
  if (!session) return json({ error: "Séance introuvable ou accès non autorisé." }, 403);

  const mRes = await rest(env, accessToken, "rpc/can_manage_course", { method: "POST", body: JSON.stringify({ cid: session.course_id }) });
  const canManage = mRes.ok && (await mRes.json()) === true;

  if (session.status === "cancelled") return json({ error: "Cette séance a été annulée." }, 403);
  if (session.status === "ended" && !canManage) return json({ error: "Cette séance est terminée." }, 403);
  if (!canManage && session.status !== "live") {
    const start = Date.parse(session.starts_at), now = Date.now();
    if (now < start - 15 * 60000) return json({ error: "La salle ouvre 15 minutes avant le début de la séance." }, 403);
    if (now > start + (session.duration_min + 120) * 60000) return json({ error: "Cette séance est terminée." }, 403);
  }

  if (canManage && session.status === "scheduled") {
    await rest(env, accessToken, `live_sessions?id=eq.${sessionId}`, { method: "PATCH", body: JSON.stringify({ status: "live" }), headers: { prefer: "return=minimal" } });
  }
  await rest(env, accessToken, "session_attendance?on_conflict=session_id,user_id", {
    method: "POST", body: JSON.stringify({ session_id: sessionId, user_id: user.id }),
    headers: { prefer: "resolution=ignore-duplicates,return=minimal" }
  });

  const now = Math.floor(Date.now() / 1000);
  const video = canManage
    ? { room: session.room_name, roomJoin: true, roomAdmin: true, canPublish: true, canSubscribe: true, canPublishData: true }
    : { room: session.room_name, roomJoin: true, canPublish: true, canSubscribe: true, canPublishData: false, canPublishSources: ["microphone", "camera"] };
  const token = await signJwt({
    iss: env.LIVEKIT_API_KEY, sub: user.id, nbf: now - 5, iat: now, exp: now + 3 * 3600,
    name: user.user_metadata?.full_name || user.email || "Participant",
    metadata: JSON.stringify({ role: canManage ? "teacher" : "student" }), video
  }, env.LIVEKIT_API_SECRET);

  return json({ token, serverUrl: env.LIVEKIT_URL, canManage, title: session.title });
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname === "/api/health") return json({ status: "ok", app: env.APP_NAME || "KALYTRON Learning" });
    if (url.pathname === "/api/livekit/token") {
      try { return await handleToken(request, env); }
      catch { return json({ error: "Erreur serveur lors de la création de la session." }, 500); }
    }
    return env.ASSETS.fetch(request);
  }
};
