const json = (data, status = 200) => new Response(JSON.stringify(data), {
  status,
  headers: {
    "content-type": "application/json; charset=utf-8",
    "cache-control": "no-store, no-cache, must-revalidate",
    "x-content-type-options": "nosniff",
    "referrer-policy": "no-referrer"
  }
});

function base64url(input) {
  const bytes = input instanceof Uint8Array ? input : new TextEncoder().encode(input);
  let binary = "";
  bytes.forEach((b) => (binary += String.fromCharCode(b)));
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

async function signJwt(payload, secret) {
  const data = `${base64url(JSON.stringify({ alg: "HS256", typ: "JWT" }))}.${base64url(JSON.stringify(payload))}`;
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"]
  );
  const signature = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(data));
  return `${data}.${base64url(new Uint8Array(signature))}`;
}

// Toutes les requêtes PostgREST utilisent le jeton de l'utilisateur : Supabase applique sa RLS.
const supabaseBaseUrl = (env) => String(env.SUPABASE_URL || "").replace(/\/+$/, "");
const rest = (env, token, path, init = {}) => fetch(`${supabaseBaseUrl(env)}/rest/v1/${path}`, {
  ...init,
  headers: {
    apikey: env.SUPABASE_ANON_KEY,
    authorization: `Bearer ${token}`,
    "content-type": "application/json",
    ...(init.headers || {})
  }
});

// Cette clé privilégiée n'est utilisée que par la tâche cron du Worker. Elle n'est
// jamais exposée aux routes publiques ni au navigateur.
const serviceRest = (env, path, init = {}) => {
  const serviceKey = env.SUPABASE_SERVICE_ROLE_KEY;
  const headers = {
    apikey: serviceKey,
    "content-type": "application/json",
    ...(init.headers || {})
  };
  // Les anciennes clés service_role sont des JWT ; les nouvelles clés sb_secret
  // doivent être envoyées uniquement dans apikey (pas dans Authorization).
  if (!serviceKey.startsWith("sb_secret_")) headers.authorization = `Bearer ${serviceKey}`;
  return fetch(`${supabaseBaseUrl(env)}/rest/v1/${path}`, { ...init, headers });
};

function liveKitRoomServiceUrl(env) {
  const url = new URL(env.LIVEKIT_URL);
  if (url.protocol === "wss:") url.protocol = "https:";
  else if (url.protocol === "ws:") url.protocol = "http:";
  url.pathname = "/twirp/livekit.RoomService/DeleteRoom";
  url.search = "";
  url.hash = "";
  return url;
}

async function deleteLiveKitRoom(env, roomName, subject) {
  const now = Math.floor(Date.now() / 1000);
  const adminToken = await signJwt({
    iss: env.LIVEKIT_API_KEY,
    sub: subject,
    nbf: now - 5,
    iat: now,
    exp: now + 300,
    video: { roomCreate: true }
  }, env.LIVEKIT_API_SECRET);
  return fetch(liveKitRoomServiceUrl(env).toString(), {
    method: "POST",
    headers: { authorization: `Bearer ${adminToken}`, "content-type": "application/json" },
    body: JSON.stringify({ room: roomName })
  });
}

async function isRoomAlreadyGone(response) {
  if (response.ok || response.status === 404) return true;
  let detail = {};
  try { detail = await response.clone().json(); } catch {}
  return detail.code === "not_found" || /room.*(not found|does not exist)/i.test(detail.msg || detail.message || "");
}

async function markRoomClosed(env, sessionId) {
  if (!env.SUPABASE_SERVICE_ROLE_KEY) return false;
  const response = await serviceRest(env, `live_sessions?id=eq.${sessionId}&room_closed_at=is.null`, {
    method: "PATCH",
    body: JSON.stringify({ room_closed_at: new Date().toISOString() }),
    headers: { prefer: "return=minimal" }
  });
  return response.ok;
}

async function runLiveRoomMaintenance(env) {
  const missing = ["SUPABASE_URL", "SUPABASE_SERVICE_ROLE_KEY", "LIVEKIT_URL", "LIVEKIT_API_KEY", "LIVEKIT_API_SECRET"]
    .filter((key) => !env[key]);
  if (missing.length) {
    console.error(`LiveKit maintenance skipped; missing secrets: ${missing.join(", ")}`);
    return;
  }
  const listed = await serviceRest(env, "rpc/list_live_rooms_to_close", { method: "POST", body: "{}" });
  if (!listed.ok) throw new Error(`Unable to list expired rooms (${listed.status})`);
  const sessions = await listed.json();
  for (const session of Array.isArray(sessions) ? sessions : []) {
    if (!session?.session_id || !session?.room_name) continue;
    // Le statut est rendu terminal avant l'appel LiveKit pour empêcher de nouveaux jetons.
    if (["scheduled", "live"].includes(session.status)) {
      const updated = await serviceRest(env, `live_sessions?id=eq.${session.session_id}&status=in.(scheduled,live)`, {
        method: "PATCH",
        body: JSON.stringify({ status: "ended" }),
        headers: { prefer: "return=minimal" }
      });
      if (!updated.ok) {
        console.error("Could not mark expired session ended:", session.session_id, updated.status);
        continue;
      }
    }
    try {
      const deleted = await deleteLiveKitRoom(env, session.room_name, "kalytron-scheduled-maintenance");
      if (!(await isRoomAlreadyGone(deleted))) {
        console.error("Could not close expired LiveKit room:", session.session_id, deleted.status);
        continue; // Le cron réessaiera tant que room_closed_at reste NULL.
      }
      const marked = await markRoomClosed(env, session.session_id);
      if (!marked) console.error("Room closed but database marker could not be updated:", session.session_id);
    } catch (error) {
      console.error("LiveKit maintenance failed for session:", session.session_id, error?.message || "unknown");
    }
  }
}

async function handleToken(request, env) {
  if (request.method !== "POST") return json({ error: "Méthode non autorisée." }, 405);

  const authorization = request.headers.get("authorization") || "";
  const accessToken = authorization.startsWith("Bearer ") ? authorization.slice(7).trim() : "";
  if (!accessToken) return json({ error: "Connexion requise." }, 401);

  const missing = ["SUPABASE_URL", "SUPABASE_ANON_KEY", "LIVEKIT_URL", "LIVEKIT_API_KEY", "LIVEKIT_API_SECRET"]
    .filter((key) => !env[key]);
  if (missing.length) return json({ error: `Configuration serveur incomplète : ${missing.join(", ")}` }, 503);

  // Vérifie le jeton auprès de Supabase Auth ; on ne décode jamais un JWT client sans vérification.
  const userResponse = await fetch(`${supabaseBaseUrl(env)}/auth/v1/user`, {
    headers: { apikey: env.SUPABASE_ANON_KEY, authorization: `Bearer ${accessToken}` }
  });
  if (!userResponse.ok) return json({ error: "Session invalide ou expirée." }, 401);
  const user = await userResponse.json();
  if (!user?.id) return json({ error: "Identité utilisateur invalide." }, 401);

  let body;
  try {
    body = await request.json();
  } catch {
    return json({ error: "Corps JSON invalide." }, 400);
  }
  const sessionId = String(body?.session_id || "");
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(sessionId)) {
    return json({ error: "Identifiant de séance invalide." }, 400);
  }

  // La fonction SQL ne retourne une séance que si la personne est inscrite ou la gère.
  // Le client ne transmet jamais room_name, course_id, rôle ou permissions.
  const sessionResponse = await rest(env, accessToken, "rpc/get_live_session_token_data", {
    method: "POST",
    body: JSON.stringify({ p_session_id: sessionId })
  });
  if (!sessionResponse.ok) {
    if ([400, 401, 403, 404].includes(sessionResponse.status)) {
      return json({ error: "Séance introuvable ou accès non autorisé." }, 403);
    }
    return json({ error: "Impossible de vérifier les autorisations de cette séance." }, 502);
  }
  const sessionRows = await sessionResponse.json();
  const session = Array.isArray(sessionRows) ? sessionRows[0] : null;
  if (!session?.session_id || !session.room_name || !session.course_id) {
    return json({ error: "Séance introuvable ou accès non autorisé." }, 403);
  }

  const canManage = session.can_manage === true;
  const role = String(session.caller_role || "student");
  if (session.status === "cancelled") return json({ error: "Cette séance a été annulée." }, 403);
  if (session.status === "ended") return json({ error: "Cette séance est terminée." }, 403);

  const startTime = Date.parse(session.starts_at);
  const duration = Number(session.duration_min);
  if (!Number.isFinite(startTime) || !Number.isFinite(duration) || duration < 15 || duration > 480) {
    return json({ error: "Les horaires de cette séance sont invalides." }, 500);
  }
  const nowMs = Date.now();
  const opensAt = startTime - 15 * 60_000;
  const closesAt = startTime + (duration + 120) * 60_000;
  // Le statut "live" ne permet jamais de contourner les bornes horaires.
  if (nowMs < opensAt) return json({ error: "La salle ouvre 15 minutes avant le début de la séance." }, 403);
  if (nowMs >= closesAt) return json({ error: "La fenêtre de cette séance est terminée." }, 403);

  if (canManage && session.status === "scheduled") {
    const updateResponse = await rest(env, accessToken, `live_sessions?id=eq.${sessionId}`, {
      method: "PATCH",
      body: JSON.stringify({ status: "live" }),
      headers: { prefer: "return=minimal" }
    });
    if (!updateResponse.ok) return json({ error: "Impossible de démarrer la séance." }, 502);
  }

  // Enregistre la présence. En cas d'échec, aucun jeton LiveKit n'est délivré.
  const attendanceResponse = await rest(env, accessToken, "session_attendance?on_conflict=session_id,user_id", {
    method: "POST",
    body: JSON.stringify({ session_id: sessionId, user_id: user.id }),
    headers: { prefer: "resolution=ignore-duplicates,return=minimal" }
  });
  if (!attendanceResponse.ok) return json({ error: "Impossible d'enregistrer ta présence." }, 502);

  const now = Math.floor(Date.now() / 1000);
  const video = {
    room: session.room_name, // Toujours la valeur récupérée dans Supabase.
    roomJoin: true,
    canPublish: true,
    canSubscribe: true,
    canPublishData: canManage,
    ...(canManage
      ? { roomAdmin: true }
      : { canPublishSources: ["microphone", "camera"] })
  };
  const tokenExpiry = Math.floor(closesAt / 1000);
  const token = await signJwt({
    iss: env.LIVEKIT_API_KEY,
    sub: user.id,
    nbf: now - 5,
    iat: now,
    exp: tokenExpiry,
    name: user.user_metadata?.full_name || `Participant ${String(user.id).slice(0, 8)}`,
    metadata: JSON.stringify({ role, canManage }),
    video
  }, env.LIVEKIT_API_SECRET);

  return json({ token, serverUrl: env.LIVEKIT_URL, canManage, role, title: session.title });
}

async function handleEndSession(request, env) {
  if (request.method !== "POST") return json({ error: "Méthode non autorisée." }, 405);
  const authorization = request.headers.get("authorization") || "";
  const accessToken = authorization.startsWith("Bearer ") ? authorization.slice(7).trim() : "";
  if (!accessToken) return json({ error: "Connexion requise." }, 401);

  const missing = ["SUPABASE_URL", "SUPABASE_ANON_KEY", "LIVEKIT_URL", "LIVEKIT_API_KEY", "LIVEKIT_API_SECRET"]
    .filter((key) => !env[key]);
  if (missing.length) return json({ error: `Configuration serveur incomplète : ${missing.join(", ")}` }, 503);

  const userResponse = await fetch(`${supabaseBaseUrl(env)}/auth/v1/user`, {
    headers: { apikey: env.SUPABASE_ANON_KEY, authorization: `Bearer ${accessToken}` }
  });
  if (!userResponse.ok) return json({ error: "Session invalide ou expirée." }, 401);
  const user = await userResponse.json();
  if (!user?.id) return json({ error: "Identité utilisateur invalide." }, 401);

  let body;
  try { body = await request.json(); }
  catch { return json({ error: "Corps JSON invalide." }, 400); }
  const sessionId = String(body?.session_id || "");
  const nextStatus = body?.status === "cancelled" ? "cancelled" : "ended";
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(sessionId)) {
    return json({ error: "Identifiant de séance invalide." }, 400);
  }

  const sessionResponse = await rest(env, accessToken, "rpc/get_live_session_token_data", {
    method: "POST", body: JSON.stringify({ p_session_id: sessionId })
  });
  if (!sessionResponse.ok) {
    if ([400, 401, 403, 404].includes(sessionResponse.status)) return json({ error: "Séance introuvable ou accès non autorisé." }, 403);
    return json({ error: "Impossible de vérifier les autorisations de cette séance." }, 502);
  }
  const rows = await sessionResponse.json();
  const session = Array.isArray(rows) ? rows[0] : null;
  if (!session?.session_id || !session.room_name || !session.course_id) return json({ error: "Séance introuvable." }, 404);
  if (session.can_manage !== true) return json({ error: "Seul le formateur responsable, un administrateur ou le propriétaire peut terminer cette séance." }, 403);
  // Interdit d'abord toute nouvelle connexion, puis ferme réellement la salle LiveKit.
  if (session.status !== nextStatus) {
    const updateResponse = await rest(env, accessToken, `live_sessions?id=eq.${sessionId}`, {
      method: "PATCH", body: JSON.stringify({ status: nextStatus }), headers: { prefer: "return=minimal" }
    });
    if (!updateResponse.ok) return json({ error: "Impossible de marquer la séance comme terminée." }, 502);
  }

  const deleteResponse = await deleteLiveKitRoom(env, session.room_name, `kalytron-worker-${user.id}`);
  if (!(await isRoomAlreadyGone(deleteResponse))) {
    let detail = {};
    try { detail = await deleteResponse.clone().json(); } catch {}
    console.error("LiveKit DeleteRoom failed:", deleteResponse.status, detail.code || "unknown");
    return json({ error: "La séance est marquée terminée, mais LiveKit n'a pas pu déconnecter les participants. Réessaie la fermeture." }, 502);
  }
  // Le cron est un filet de sécurité ; on enregistre aussi la fermeture immédiate quand possible.
  if (env.SUPABASE_SERVICE_ROLE_KEY) {
    const marked = await markRoomClosed(env, sessionId);
    if (!marked) console.error("Room closed but database marker could not be updated:", sessionId);
  }
  return json({ success: true, disconnected: true, status: nextStatus });
}

export default {
  async scheduled(_controller, env, ctx) {
    ctx.waitUntil(runLiveRoomMaintenance(env));
  },
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname === "/api/health") {
      if (request.method !== "GET") return json({ error: "Méthode non autorisée." }, 405);
      return json({ status: "ok", app: env.APP_NAME || "KALYTRON Learning" });
    }
    if (url.pathname === "/api/livekit/token") {
      try {
        return await handleToken(request, env);
      } catch (error) {
        console.error("LiveKit token error:", error?.message || "unknown");
        return json({ error: "Erreur serveur lors de la création de la session." }, 500);
      }
    }
    if (url.pathname === "/api/livekit/end") {
      try {
        return await handleEndSession(request, env);
      } catch (error) {
        console.error("LiveKit end-session error:", error?.message || "unknown");
        return json({ error: "Erreur serveur lors de la fermeture de la salle." }, 500);
      }
    }
    return env.ASSETS.fetch(request);
  }
};
