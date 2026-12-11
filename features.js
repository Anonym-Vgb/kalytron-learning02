// KALYTRON Learning — fonctions pédagogiques : cours, leçons, classes virtuelles, QCM, certificats, notifications, administration.
const K = window.KL, sb = K.sb, $ = K.$, esc = K.escapeHtml, toast = K.toast;
const fmt = (d) => new Date(d).toLocaleString("fr-FR", { dateStyle: "medium", timeStyle: "short" });
const fail = (e, msg = "Action impossible") => { console.error(e); toast(`${msg} : ${e?.message || e}`); };
const STATUS = { scheduled: "Programmée", live: "En direct", ended: "Terminée", cancelled: "Annulée" };

async function fetchAllPages(buildQuery, pageSize = 500) {
  const rows = [];
  for (let from = 0; ; from += pageSize) {
    const { data, error } = await buildQuery().range(from, from + pageSize - 1);
    if (error) return { data: null, error };
    rows.push(...(data || []));
    if (!data || data.length < pageSize) break;
  }
  return { data: rows, error: null };
}

if (sb) {
  let room = null, chatChannel = null, curSession = null, mgCourse = "";
  let adminUserPage = 0;
  const ADMIN_USER_PAGE_SIZE = 100;

  /* ───── Lecteurs intégrés ───── */
  function media(url, name = "") {
    let safeUrl;
    try {
      const parsed = new URL(String(url), window.location.origin);
      if (!["http:", "https:"].includes(parsed.protocol)) throw new Error("URL non autorisée");
      safeUrl = parsed.href;
    } catch {
      return '<p class="tiny-note">Cette ressource utilise une adresse non autorisée. Utilise un lien HTTP ou HTTPS.</p>';
    }
    const ext = (name || safeUrl).split("?")[0].split(".").pop().toLowerCase();
    const yt = safeUrl.match(/(?:youtu\.be\/|v=|embed\/)([\w-]{11})/);
    if (yt) return `<iframe class="reader-frame" src="https://www.youtube-nocookie.com/embed/${yt[1]}" allow="accelerometer; autoplay; encrypted-media; picture-in-picture" allowfullscreen></iframe>`;
    if (["mp4", "webm", "mov", "m4v"].includes(ext)) return `<video class="reader-media" controls src="${esc(safeUrl)}"></video>`;
    if (["mp3", "wav", "m4a", "ogg", "aac"].includes(ext)) return `<audio controls src="${esc(safeUrl)}" style="width:100%"></audio>`;
    if (["png", "jpg", "jpeg", "gif", "webp", "svg"].includes(ext)) return `<img class="reader-media" src="${esc(safeUrl)}" alt="">`;
    if (["pdf", "txt", "md", "csv", "html"].includes(ext)) return `<iframe class="reader-frame" src="${esc(safeUrl)}" loading="lazy" referrerpolicy="no-referrer"></iframe>`;
    if (["doc", "docx", "xls", "xlsx", "ppt", "pptx"].includes(ext)) return `<iframe class="reader-frame" src="https://view.officeapps.live.com/op/embed.aspx?src=${encodeURIComponent(safeUrl)}" loading="lazy" referrerpolicy="no-referrer"></iframe><p class="tiny-note">Lecture via le visionneur Office en ligne.</p>`;
    return `<p><a class="btn btn-outline btn-small" href="${esc(safeUrl)}" target="_blank" rel="noopener noreferrer">Ouvrir / télécharger le fichier</a></p>`;
  }
  async function lessonMedia(l) {
    let html = "";
    if (l.file_path) {
      const { data, error } = await sb.storage.from("course-files").createSignedUrl(l.file_path, 3600);
      if (error) html += `<p class="tiny-note">Fichier indisponible : ${esc(error.message)}</p>`;
      else if (data?.signedUrl) html += media(data.signedUrl, l.file_path);
    }
    if (l.content_url) html += media(l.content_url);
    return html;
  }

  /* ───── Notifications ───── */
  async function loadNotifs() {
    if (!K.user) return;
    const { data, error } = await sb.from("notifications").select("*").order("created_at", { ascending: false }).limit(40);
    if (error) return fail(error, "Chargement des notifications");
    const list = data || [], n = list.filter((x) => !x.read).length;
    $("notif-count").textContent = n || "";
    $("notif-list").innerHTML = list.map((x) => `<div class="row ${x.read ? "" : "unread"}"><div><strong>${esc(x.title)}</strong><p>${esc(x.body || "")}</p><small>${fmt(x.created_at)}</small></div>${x.read ? "" : `<button class="btn btn-outline btn-small" data-act="notif-read" data-id="${x.id}">Marquer comme lu</button>`}</div>`).join("") || '<div class="empty-state">Aucune notification.</div>';
  }

  /* ───── Demande de rôle (disparaît une fois le rôle accordé) ───── */
  async function renderRoleCard() {
    const card = $("role-card");
    if (!K.user || K.profile?.role !== "student") { card.classList.add("hidden"); return; }
    const { data, error } = await sb.from("role_requests").select("requested_role").eq("user_id", K.user.id).eq("status", "pending").maybeSingle();
    if (error) return fail(error, "Chargement de la demande de rôle");
    card.classList.remove("hidden");
    card.innerHTML = data
      ? `<strong>Demande en cours</strong><p>Ta demande du rôle « ${data.requested_role === "admin" ? "Administrateur" : "Formateur"} » attend sa validation.</p>`
      : `<strong>Tu souhaites enseigner ou administrer ?</strong><p>Une demande de formateur est validée par l'administration ; une demande d'administrateur nécessite l'accord du propriétaire.</p><div class="inline-form"><select id="role-pick"><option value="teacher">Formateur</option><option value="admin">Administrateur</option></select><button class="btn btn-primary btn-small" data-act="role-request">Envoyer la demande</button></div>`;
  }

  /* ───── Cours : leçons, progression, QCM, certificat ───── */
  async function openCourse(id) {
    if (!K.user) { toast("Connecte-toi pour accéder au cours."); return; }
    K.showView("course");
    const v = $("view-course");
    v.innerHTML = '<div class="empty-state">Chargement…</div>';
    const [c, l, p, q, s, cert] = await Promise.all([
      sb.from("courses").select("*").eq("id", id).single(),
      fetchAllPages(() => sb.from("lessons").select("*").eq("course_id", id).order("position").order("created_at").order("id")),
      fetchAllPages(() => sb.from("lesson_progress").select("lesson_id").eq("user_id", K.user.id).order("lesson_id")),
      fetchAllPages(() => sb.from("quizzes").select("id,title").eq("course_id", id).order("created_at").order("id")),
      fetchAllPages(() => sb.from("live_sessions").select("id,title,starts_at,duration_min,status").eq("course_id", id).in("status", ["scheduled", "live"]).order("starts_at").order("id")),
      sb.from("certificates").select("*").eq("course_id", id).eq("user_id", K.user.id).maybeSingle()
    ]);
    const failed = [l, p, q, s, cert].find((r) => r.error);
    if (c.error || failed) {
      const error = c.error || failed.error;
      v.innerHTML = '<div class="empty-state">Impossible de charger complètement ce cours. Vérifie ton inscription et les autorisations Supabase.</div>';
      return fail(error, "Chargement du cours");
    }
    const lessons = l.data || [], done = new Set((p.data || []).map((x) => x.lesson_id));
    const mine = lessons.filter((x) => x.published), nDone = mine.filter((x) => done.has(x.id)).length;
    const pct = mine.length ? Math.round((nDone / mine.length) * 100) : 0;
    v.dataset.course = id;
    v.innerHTML = `<div class="section-heading"><div><div class="eyebrow">${esc(c.data.category)}</div><h2>${esc(c.data.title)}</h2></div><button class="text-link" data-go="my-courses">← Mes apprentissages</button></div>
      <div class="progress"><i style="width:${pct}%"></i></div><small>${nDone} / ${mine.length} leçon(s) terminée(s) — ${pct} %</small>
      <div class="course-layout"><div class="manage-panel"><h3>Leçons</h3><div class="row-list" id="lesson-list">${lessons.map((x) => `<button class="row lesson-row" data-act="lesson-open" data-id="${x.id}"><span>${done.has(x.id) ? "✓" : "○"}</span><strong>${esc(x.title)}</strong>${x.published ? "" : "<small>brouillon</small>"}</button>`).join("") || '<div class="empty-state">Aucune leçon publiée pour le moment.</div>'}</div></div>
      <div class="manage-panel" id="reader"><div class="empty-state">Choisis une leçon.</div></div></div>
      <div class="manage-panel"><h3>Évaluations</h3><div class="row-list">${(q.data || []).map((x) => `<div class="row"><strong>${esc(x.title)}</strong><button class="btn btn-outline btn-small" data-act="quiz-open" data-id="${x.id}">Passer le QCM</button></div>`).join("") || '<div class="empty-state">Aucun QCM.</div>'}</div><div id="quiz-box"></div></div>
      <div class="manage-panel"><h3>Classes virtuelles</h3><div class="row-list">${(s.data || []).map((x) => `<div class="row"><div><strong>${esc(x.title)}</strong><small>${fmt(x.starts_at)} · ${STATUS[x.status]}</small></div><button class="btn btn-primary btn-small" data-act="join" data-id="${x.id}">Rejoindre</button></div>`).join("") || '<div class="empty-state">Aucune séance à venir.</div>'}</div></div>
      <div class="manage-panel"><h3>Certificat</h3>${cert.data ? `<p>Certificat n° <strong>${esc(cert.data.code)}</strong></p><button class="btn btn-primary btn-small" data-act="cert-print" data-code="${esc(cert.data.code)}" data-date="${cert.data.issued_at}">Voir / imprimer</button>` : '<p>Termine toutes les leçons et réussis les QCM pour l\'obtenir.</p><button class="btn btn-primary btn-small" data-act="cert-get">Obtenir mon certificat</button>'}</div>`;
    v._lessons = lessons; v._done = done; v._title = c.data.title;
  }
  async function showLesson(id) {
    const v = $("view-course"), l = v._lessons?.find((x) => x.id === id);
    if (!l) return toast("Cette leçon n'est plus disponible.");
    const done = v._done.has(id);
    $("reader").innerHTML = `<h3>${esc(l.title)}</h3><div class="lesson-body">${esc(l.body || l.description || "")}</div><div id="lesson-media">Chargement du média…</div>${l.published ? `<button class="btn ${done ? "btn-outline" : "btn-primary"} btn-small" data-act="lesson-toggle" data-id="${id}">${done ? "Marquer comme non terminée" : "Marquer comme terminée"}</button>` : ""}`;
    $("lesson-media").innerHTML = (await lessonMedia(l)) || "";
  }
  async function toggleLesson(id) {
    const v = $("view-course"), done = v._done.has(id);
    const r = done ? await sb.from("lesson_progress").delete().eq("lesson_id", id).eq("user_id", K.user.id) : await sb.from("lesson_progress").insert({ lesson_id: id, user_id: K.user.id });
    if (r.error) return fail(r.error);
    await openCourse(v.dataset.course); showLesson(id);
  }
  async function openQuiz(id) {
    const { data, error } = await fetchAllPages(() => sb.from("quiz_questions").select("id,prompt,options").eq("quiz_id", id).order("position").order("id"));
    if (error) return fail(error);
    $("quiz-box").innerHTML = `<form id="quiz-form-run" data-id="${id}">${(data || []).map((x, i) => `<fieldset><legend>${i + 1}. ${esc(x.prompt)}</legend>${x.options.map((o, j) => `<label class="check"><input type="radio" name="q${i}" value="${j}" required> ${esc(o)}</label>`).join("")}</fieldset>`).join("")}<button class="btn btn-primary btn-small" type="submit">Valider mes réponses</button></form>`;
  }
  function printCertificate(code, date) {
    const name = K.profile?.full_name || K.user.email, title = $("view-course")._title;
    const w = window.open("", "_blank");
    w.document.write(`<!doctype html><meta charset="utf-8"><title>Certificat ${code}</title><body style="font-family:Georgia,serif;text-align:center;padding:60px;border:12px double #176b67;margin:20px"><p style="letter-spacing:4px;color:#176b67">KALYTRON LEARNING</p><h1 style="font-size:42px">Certificat de réussite</h1><p>décerné à</p><h2 style="font-size:34px">${esc(name)}</h2><p>pour avoir terminé avec succès la formation</p><h3 style="font-size:26px">${esc(title)}</h3><p>Délivré le ${new Date(date).toLocaleDateString("fr-FR")} — Code de vérification : <strong>${esc(code)}</strong></p><script>setTimeout(()=>print(),400)<\/script>`);
    w.document.close();
  }

  /* ───── Classes virtuelles ───── */
  async function loadSessions() {
    if (!K.user) return;
    if (K.isStaff()) {
      const { error: closeError } = await sb.rpc("close_expired_sessions");
      if (closeError) console.warn("Clôture des séances expirées :", closeError.message);
    }
    const sessionsResult = await fetchAllPages(() => sb.from("live_sessions")
      .select("id,title,starts_at,duration_min,status,course_id,courses(title)")
      .order("starts_at", { ascending: false }).order("id", { ascending: false }));
    if (sessionsResult.error) return fail(sessionsResult.error, "Chargement des séances");
    const list = sessionsResult.data || [];
    const expired = (s) => ["scheduled", "live"].includes(s.status)
      && Date.now() > new Date(s.starts_at).getTime() + (Number(s.duration_min || 60) + 120) * 60000;
    const effectiveStatus = (s) => expired(s) ? "ended" : s.status;
    const row = (s, btn) => {
      const status = effectiveStatus(s);
      return `<div class="row"><div><strong>${esc(s.title)}</strong><small>${esc(s.courses?.title || "")} · ${fmt(s.starts_at)} · ${s.duration_min} min · <span class="badge ${status}">${STATUS[status]}</span></small></div>${btn}</div>`;
    };
    const up = list.filter((s) => ["scheduled", "live"].includes(effectiveStatus(s))).reverse();
    $("sessions-upcoming").innerHTML = up.map((s) => row(s, `<button class="btn btn-primary btn-small" data-act="join" data-id="${s.id}">Rejoindre</button>`)).join("") || '<div class="empty-state">Aucune séance programmée.</div>';
    const past = list.filter((s) => ["ended", "cancelled"].includes(effectiveStatus(s)));
    const att = await fetchAllPages(() => sb.from("session_attendance").select("session_id"));
    if (att.error) return fail(att.error, "Chargement des présences");
    const counts = {}; (att.data || []).forEach((a) => (counts[a.session_id] = (counts[a.session_id] || 0) + 1));
    $("sessions-history").innerHTML = past.map((s) => row(s, K.isStaff() ? `<small>${counts[s.id] || 0} participant(s)</small>` : `<small>${counts[s.id] ? "Suivie" : "Non suivie"}</small>`)).join("") || '<div class="empty-state">Aucune séance passée.</div>';
  }
  const addChat = (m) => {
    const log = $("chat-log"), mine = m.user_id === K.user.id;
    if (!log || !m?.id || log.querySelector(`[data-message-id="${m.id}"]`)) return;
    log.insertAdjacentHTML("beforeend", `<div class="msg ${mine ? "mine" : ""}" data-message-id="${esc(m.id)}"><b>${esc(m.author_name || "Participant")}</b> <small>${new Date(m.created_at).toLocaleTimeString("fr-FR", { timeStyle: "short" })}</small><p>${esc(m.body)}</p></div>`);
    log.scrollTop = log.scrollHeight;
  };
  async function joinSession(id) {
    if (room) { toast("Quitte d'abord la séance en cours."); return; }
    K.showView("classroom");
    let authResult;
    try { authResult = await sb.auth.getSession(); }
    catch (error) { return fail(error, "Vérification de la connexion"); }
    const session = authResult?.data?.session;
    if (authResult?.error || !session?.access_token) { toast("Ta session a expiré. Reconnecte-toi."); return; }
    let res, info;
    try {
      res = await fetch("/api/livekit/token", {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${session.access_token}` },
        body: JSON.stringify({ session_id: id })
      });
      info = await res.json();
    } catch (error) {
      console.error(error); toast("Le service de classe virtuelle est momentanément inaccessible."); return;
    }
    if (!res.ok) { toast(info.error || "Impossible de rejoindre la classe."); return; }
    try {
      const { Room, RoomEvent, Track } = await import("https://cdn.jsdelivr.net/npm/livekit-client@2.15.6/dist/livekit-client.esm.mjs");
      room = new Room({ adaptiveStream: true, dynacast: true });
      const stage = $("video-stage"); stage.innerHTML = "";
      room.on(RoomEvent.TrackSubscribed, (track) => {
        const el = track.attach();
        if (track.kind === "video") { el.autoplay = true; el.playsInline = true; if (track.source === Track.Source.ScreenShare) el.classList.add("screen"); }
        // Les éléments audio restent dans la scène : ils seront supprimés au nettoyage.
        stage.appendChild(el);
      });
      room.on(RoomEvent.TrackUnsubscribed, (track) => track.detach().forEach((e) => e.remove()));
      room.on(RoomEvent.Disconnected, () => cleanupRoom());
      await room.connect(info.serverUrl, info.token);
      try { await room.localParticipant.enableCameraAndMicrophone(); } catch { toast("Caméra ou micro indisponible : tu restes connecté."); }
      $("toggle-mic").textContent = `Micro : ${room.localParticipant.isMicrophoneEnabled ? "actif" : "coupé"}`;
      $("toggle-camera").textContent = `Caméra : ${room.localParticipant.isCameraEnabled ? "active" : "coupée"}`;
      const lv = [...room.localParticipant.videoTrackPublications.values()][0]?.videoTrack;
      if (lv) { const el = lv.attach(); el.classList.add("local-video"); stage.appendChild(el); }
      curSession = id; $("room-title").textContent = info.title;
      $("room-layout").classList.remove("hidden");
      document.querySelectorAll(".teacher-room").forEach((e) => e.classList.toggle("hidden", !info.canManage));
      // chat : historique puis temps réel (protégé par la RLS)
      $("chat-log").innerHTML = "";
      const hist = await fetchAllPages(() => sb.from("session_messages").select("*").eq("session_id", id).order("created_at").order("id"));
      if (hist.error) { await cleanupRoom(); return fail(hist.error, "Chargement de l'historique du chat"); }
      (hist.data || []).forEach(addChat);
      chatChannel = sb.channel(`chat-${id}`).on("postgres_changes", { event: "INSERT", schema: "public", table: "session_messages", filter: `session_id=eq.${id}` }, (p) => addChat(p.new)).subscribe((status) => {
        if (status === "CHANNEL_ERROR" || status === "TIMED_OUT") toast("Le chat temps réel est indisponible ; recharge la salle pour réessayer.");
      });
      toast("Connecté à la classe !");
    } catch (e) { console.error(e); cleanupRoom(); toast("Connexion à la salle impossible."); }
  }
  async function cleanupRoom() {
    if (chatChannel) { sb.removeChannel(chatChannel); chatChannel = null; }
    if (room) { const r = room; room = null; try { await r.disconnect(); } catch {} }
    curSession = null; $("video-stage").innerHTML = ""; $("room-layout").classList.add("hidden");
    $("toggle-mic").textContent = "Micro : actif"; $("toggle-camera").textContent = "Caméra : active";
    document.querySelectorAll(".teacher-room").forEach((e) => e.classList.add("hidden"));
    loadSessions();
  }

  /* ───── Gestion (formateur / admin) ───── */
  async function renderManage() {
    const { data, error } = await sb.from("courses").select("id,title,category,published,created_by").order("created_at", { ascending: false });
    if (error) return fail(error);
    // Les formations publiées d'autres formateurs restent visibles au catalogue,
    // mais ne doivent pas apparaître dans l'espace de gestion d'un formateur.
    const list = K.isAdmin() ? (data || []) : (data || []).filter((c) => c.created_by === K.user?.id);
    $("managed-courses").innerHTML = list.map((c) => `<div class="row"><div><strong>${esc(c.title)}</strong><small>${esc(c.category)} · ${c.published ? "Publiée" : "Brouillon"}</small></div><div class="actions"><button class="btn btn-outline btn-small" data-act="course-toggle" data-id="${c.id}" data-pub="${c.published}">${c.published ? "Dépublier" : "Publier"}</button><button class="btn btn-danger btn-small" data-act="course-del" data-id="${c.id}">Supprimer</button></div></div>`).join("") || '<div class="empty-state">Aucune formation.</div>';
    const sel = $("mg-course"); sel.innerHTML = list.map((c) => `<option value="${c.id}">${esc(c.title)}</option>`).join("");
    if (list.some((c) => c.id === mgCourse)) sel.value = mgCourse; else mgCourse = sel.value;
    renderMgDetails();
  }
  async function renderMgDetails() {
    if (!mgCourse) { ["mg-lessons", "mg-sessions", "mg-learners"].forEach((i) => ($(i).innerHTML = "")); return; }
    const [l, s, e, p] = await Promise.all([
      fetchAllPages(() => sb.from("lessons").select("id,title,published,file_path").eq("course_id", mgCourse).order("position").order("created_at").order("id")),
      fetchAllPages(() => sb.from("live_sessions").select("id,title,starts_at,status").eq("course_id", mgCourse).order("starts_at", { ascending: false }).order("id", { ascending: false })),
      fetchAllPages(() => sb.from("enrollments").select("user_id,profiles(full_name)").eq("course_id", mgCourse).order("enrolled_at").order("user_id")),
      fetchAllPages(() => sb.from("lesson_progress").select("user_id,lesson_id").order("lesson_id").order("user_id"))
    ]);
    const failed = [l, s, e, p].find((r) => r.error);
    if (failed) return fail(failed.error, "Chargement du contenu de la formation");
    const lessons = l.data || [], ids = new Set(lessons.filter((x) => x.published).map((x) => x.id));
    $("mg-lessons").innerHTML = lessons.map((x) => `<div class="row"><strong>${esc(x.title)}</strong><div class="actions"><button class="btn btn-outline btn-small" data-act="lesson-pub" data-id="${x.id}" data-pub="${x.published}">${x.published ? "Dépublier" : "Publier"}</button><button class="btn btn-danger btn-small" data-act="lesson-del" data-id="${x.id}" data-file="${esc(x.file_path || "")}">Supprimer</button></div></div>`).join("") || '<div class="empty-state">Aucune leçon.</div>';
    $("mg-sessions").innerHTML = (s.data || []).map((x) => `<div class="row"><div><strong>${esc(x.title)}</strong><small>${fmt(x.starts_at)} · ${STATUS[x.status]}</small></div><div class="actions">${["scheduled", "live"].includes(x.status) ? `<button class="btn btn-primary btn-small" data-act="join" data-id="${x.id}">Ouvrir la salle</button><button class="btn btn-outline btn-small" data-act="session-status" data-id="${x.id}" data-status="cancelled">Annuler</button>` : ""}</div></div>`).join("") || '<div class="empty-state">Aucune séance.</div>';
    const doneBy = {}; (p.data || []).filter((x) => ids.has(x.lesson_id)).forEach((x) => (doneBy[x.user_id] = (doneBy[x.user_id] || 0) + 1));
    $("mg-learners").innerHTML = (e.data || []).map((x) => `<div class="row"><strong>${esc(x.profiles?.full_name || "Apprenant")}</strong><small>${doneBy[x.user_id] || 0} / ${ids.size} leçon(s)</small></div>`).join("") || '<div class="empty-state">Aucun apprenant inscrit.</div>';
  }

  /* ───── Administration ───── */
  async function renderAdmin() {
    if (!K.isAdmin()) return;
    const isOwner = K.isOwner();
    const query = ($("admin-user-search")?.value || "").trim();
    const buildUsersQuery = () => {
      let q = sb.from("profiles").select("id,full_name,role,created_at", { count: "exact" })
        .order("created_at", { ascending: false })
        .range(adminUserPage * ADMIN_USER_PAGE_SIZE, (adminUserPage + 1) * ADMIN_USER_PAGE_SIZE - 1);
      if (query) q = q.ilike("full_name", `%${query}%`);
      return q;
    };
    const tasks = [
      sb.rpc("admin_stats"),
      sb.from("role_requests").select("id,user_id,requested_role,created_at,profiles!role_requests_user_id_fkey(full_name)").eq("status", "pending").order("created_at"),
      buildUsersQuery(),
      isOwner ? sb.rpc("owner_governance_summary") : Promise.resolve({ data: null, error: null }),
      isOwner ? sb.rpc("owner_role_audit", { p_limit: 40 }) : Promise.resolve({ data: [], error: null })
    ];
    const [st, rq, us, ownerSummary, audit] = await Promise.all(tasks);
    if (st.error) return fail(st.error, "Statistiques administrateur");
    if (rq.error) return fail(rq.error, "Demandes de rôle");
    if (us.error) return fail(us.error, "Liste des utilisateurs");
    if (ownerSummary.error) return fail(ownerSummary.error, "Centre de gouvernance propriétaire");
    if (audit.error) return fail(audit.error, "Historique des décisions de rôle");

    const L = {
      users: "Utilisateurs", students: "Apprenants", teachers: "Formateurs",
      admins: "Administrateurs", owners: "Propriétaires", pending_roles: "Demandes à traiter",
      courses: "Formations", enrollments: "Inscriptions", sessions: "Séances", certificates: "Certificats"
    };
    $("admin-stats").innerHTML = Object.entries(st.data || {}).map(([k, v]) =>
      `<div class="stat"><div><strong>${Number(v) || 0}</strong><small>${L[k] || esc(k)}</small></div></div>`
    ).join("");

    if (isOwner) {
      const summary = ownerSummary.data || {};
      const summaryLabels = [
        ["users", "Comptes"], ["owners", "Propriétaires"], ["admins", "Administrateurs"],
        ["teachers", "Formateurs"], ["students", "Apprenants"],
        ["pending_teacher_requests", "Demandes formateur"], ["pending_admin_requests", "Demandes administrateur"]
      ];
      $("owner-governance-summary").innerHTML = summaryLabels.map(([key, label]) =>
        `<div class="stat"><div><strong>${Number(summary[key]) || 0}</strong><small>${label}</small></div></div>`
      ).join("");
      const actionLabels = { request_approved: "Demande approuvée", request_rejected: "Demande refusée", role_changed: "Rôle modifié" };
      const roleNames = { student: "Apprenant", teacher: "Formateur", admin: "Administrateur", owner: "Propriétaire" };
      $("owner-role-audit").innerHTML = (audit.data || []).map((a) => {
        const from = roleNames[a.previous_role] || a.previous_role || "—";
        const to = roleNames[a.new_role] || a.new_role || "—";
        return `<div class="row audit-row"><div><strong>${esc(actionLabels[a.action] || a.action)}</strong><small>${esc(a.target_name || "Utilisateur")} · ${esc(from)} → ${esc(to)}</small><small>Décision par ${esc(a.actor_name || "Propriétaire")} · ${esc(fmt(a.created_at))}</small>${a.reason ? `<small>Motif : ${esc(a.reason)}</small>` : ""}</div></div>`;
      }).join("") || '<div class="empty-state">Aucune décision enregistrée pour le moment.</div>';
    }

    $("admin-requests").innerHTML = (rq.data || []).map((r) => {
      const roleName = r.requested_role === "admin" ? "Administrateur" : "Formateur";
      const ownerRequired = r.requested_role === "admin" && !isOwner;
      const name = r.profiles?.full_name || "Utilisateur sans nom";
      const actions = ownerRequired
        ? '<small class="permission-note">Décision réservée au propriétaire.</small>'
        : `<div class="actions"><button class="btn btn-primary btn-small" data-act="role-review" data-id="${r.id}" data-ok="true">Approuver</button><button class="btn btn-outline btn-small" data-act="role-review" data-id="${r.id}" data-ok="false">Refuser</button></div>`;
      return `<div class="row"><div><strong>${esc(name)}</strong><small>Demande : ${roleName} · ${esc(fmt(r.created_at))}</small><small>ID : ${esc(String(r.user_id).slice(0, 8))}…</small></div>${actions}</div>`;
    }).join("") || '<div class="empty-state">Aucune demande en attente.</div>';

    const roleNames = { student: "Apprenant", teacher: "Formateur", admin: "Administrateur", owner: "Propriétaire" };
    const totalUsers = us.count ?? (us.data || []).length;
    const totalPages = Math.max(1, Math.ceil(totalUsers / ADMIN_USER_PAGE_SIZE));
    const safePage = Math.min(adminUserPage, totalPages - 1);
    let userRows = us.data || [];
    if (safePage !== adminUserPage) {
      adminUserPage = safePage;
      const refreshed = await buildUsersQuery();
      if (refreshed.error) return fail(refreshed.error, "Liste des utilisateurs");
      userRows = refreshed.data || [];
    }
    $("admin-users").innerHTML = userRows.map((u) => {
      const protectedTarget = u.id === K.user.id || (!isOwner && ["admin", "owner"].includes(u.role));
      const accountId = `${String(u.id).slice(0, 8)}…`;
      if (protectedTarget) {
        return `<div class="row"><div><strong>${esc(u.full_name || "Sans nom")}</strong><small>${roleNames[u.role] || u.role}${u.id === K.user.id ? " · Ton compte" : " · Compte protégé"}</small><small>ID : ${esc(accountId)}</small></div></div>`;
      }
      const roles = isOwner ? ["student", "teacher", "admin", "owner"] : ["student", "teacher"];
      return `<div class="row"><div><strong>${esc(u.full_name || "Sans nom")}</strong><small>${roleNames[u.role] || u.role} · ID : ${esc(accountId)}</small></div><select aria-label="Modifier le rôle de ${esc(u.full_name || "cet utilisateur")}" data-act="user-role" data-id="${u.id}" data-current-role="${u.role}">${roles.map((r) => `<option value="${r}" ${u.role === r ? "selected" : ""}>${roleNames[r]}</option>`).join("")}</select></div>`;
    }).join("") || '<div class="empty-state">Aucun compte ne correspond à cette recherche.</div>';
    $("admin-users").insertAdjacentHTML("beforeend", `<div class="row admin-pagination"><button class="btn btn-outline btn-small" data-act="admin-users-page" data-page="${Math.max(0, adminUserPage - 1)}" ${adminUserPage === 0 ? "disabled" : ""}>Précédent</button><small>Page ${adminUserPage + 1} / ${totalPages} · ${totalUsers} compte(s)</small><button class="btn btn-outline btn-small" data-act="admin-users-page" data-page="${Math.min(totalPages - 1, adminUserPage + 1)}" ${adminUserPage >= totalPages - 1 ? "disabled" : ""}>Suivant</button></div>`);
  }

  /* ───── Événements ───── */
  document.addEventListener("click", async (e) => {
    const b = e.target.closest("[data-act]"); if (!b || b.tagName === "SELECT") return;
    const { act, id } = b.dataset;
    try {
      if (act === "lesson-open") showLesson(id);
      else if (act === "lesson-toggle") await toggleLesson(id);
      else if (act === "quiz-open") await openQuiz(id);
      else if (act === "join") await joinSession(id);
      else if (act === "admin-users-page") { adminUserPage = Math.max(0, Number(b.dataset.page) || 0); await renderAdmin(); }
      else if (act === "admin-users-clear") { $("admin-user-search").value = ""; adminUserPage = 0; await renderAdmin(); }
      else if (act === "cert-print") printCertificate(b.dataset.code, b.dataset.date);
      else if (act === "cert-get") { const { error } = await sb.rpc("issue_certificate", { p_course: $("view-course").dataset.course }); if (error) return toast(error.message); await openCourse($("view-course").dataset.course); toast("Certificat délivré !"); }
      else if (act === "notif-read") { const { error } = await sb.from("notifications").update({ read: true }).eq("id", id); if (error) return fail(error, "Notification"); await loadNotifs(); }
      else if (act === "role-request") { const { error } = await sb.from("role_requests").insert({ user_id: K.user.id, requested_role: $("role-pick").value }); if (error) return fail(error); renderRoleCard(); toast("Demande envoyée."); }
      else if (act === "role-review") {
        const approve = b.dataset.ok === "true";
        let note = "";
        if (K.isOwner()) {
          const entered = prompt(approve ? "Note facultative pour cette approbation :" : "Motif du refus (4 caractères minimum) :", "");
          if (entered === null) return;
          note = entered.trim();
          if (!approve && note.length < 4) return toast("Le refus doit comporter un motif d’au moins quatre caractères.");
        }
        b.disabled = true;
        const result = K.isOwner()
          ? await sb.rpc("owner_review_role_request", { p_id: id, p_approve: approve, p_note: note })
          : await sb.rpc("review_role_request", { p_id: id, p_approve: approve });
        if (result.error) { b.disabled = false; return fail(result.error, approve ? "Approbation de la demande" : "Refus de la demande"); }
        toast(approve ? "Demande approuvée et décision enregistrée." : "Demande refusée et décision enregistrée.");
        await renderAdmin();
      }
      else if (act === "course-toggle") { const { error } = await sb.from("courses").update({ published: b.dataset.pub !== "true" }).eq("id", id); if (error) return fail(error); await K.reload(); await renderManage(); }
      else if (act === "course-del") {
        if (!confirm("Supprimer définitivement cette formation et tout son contenu ?")) return;
        const files = await sb.from("lessons").select("file_path").eq("course_id", id);
        if (files.error) return fail(files.error, "Lecture des ressources");
        const paths = (files.data || []).map((x) => x.file_path).filter(Boolean);
        if (paths.length) {
          const { error: storageError } = await sb.storage.from("course-files").remove(paths);
          if (storageError) return fail(storageError, "Suppression des ressources");
        }
        const { error } = await sb.from("courses").delete().eq("id", id);
        if (error) return fail(error);
        await K.reload(); await renderManage();
      }
      else if (act === "lesson-pub") { const { error } = await sb.from("lessons").update({ published: b.dataset.pub !== "true" }).eq("id", id); if (error) return fail(error); await renderMgDetails(); }
      else if (act === "lesson-del") { if (!confirm("Supprimer cette leçon ?")) return; const { error } = await sb.from("lessons").delete().eq("id", id); if (error) return fail(error); if (b.dataset.file) { const { error: fileError } = await sb.storage.from("course-files").remove([b.dataset.file]); if (fileError) console.warn("Fichier orphelin à nettoyer :", fileError.message); } await renderMgDetails(); }
      else if (act === "session-status") {
        if (b.dataset.status === "cancelled") {
          const { data: { session }, error: authError } = await sb.auth.getSession();
          if (authError || !session?.access_token) return toast("Ta session a expiré. Reconnecte-toi.");
          const response = await fetch("/api/livekit/end", { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${session.access_token}` }, body: JSON.stringify({ session_id: id, status: "cancelled" }) });
          const result = await response.json(); if (!response.ok) return toast(result.error || "Annulation impossible.");
        } else {
          const { error } = await sb.from("live_sessions").update({ status: b.dataset.status }).eq("id", id);
          if (error) return fail(error);
        }
        await renderMgDetails(); await loadSessions();
      }
    } catch (err) { fail(err); }
  });
  document.addEventListener("change", async (e) => {
    if (e.target.dataset.act === "user-role") {
      const select = e.target;
      const previousRole = select.dataset.currentRole;
      const nextRole = select.value;
      if (nextRole === previousRole) return;
      if (!confirm(`Confirmer le changement de rôle : ${previousRole} → ${nextRole} ?`)) {
        select.value = previousRole;
        return;
      }
      select.disabled = true;
      let result;
      if (K.isOwner()) {
        const reason = prompt("Motif obligatoire (4 caractères minimum) pour le journal de gouvernance :", "");
        if (reason === null) { select.value = previousRole; select.disabled = false; return; }
        if (reason.trim().length < 4) {
          toast("Le motif doit comporter au moins quatre caractères.");
          select.value = previousRole; select.disabled = false; return;
        }
        result = await sb.rpc("owner_set_user_role", { p_user: select.dataset.id, p_role: nextRole, p_reason: reason.trim() });
      } else {
        result = await sb.rpc("set_user_role", { p_user: select.dataset.id, p_role: nextRole });
      }
      if (result.error) { fail(result.error, "Changement de rôle"); select.disabled = false; await renderAdmin(); }
      else { toast("Rôle mis à jour et décision enregistrée."); await renderAdmin(); }
    }
    if (e.target.id === "mg-course") { mgCourse = e.target.value; renderMgDetails(); }
  });
  document.addEventListener("submit", async (e) => {
    const f = e.target, fd = new FormData(f);
    if (f.id === "admin-user-search-form") {
      e.preventDefault(); adminUserPage = 0; await renderAdmin();
    } else if (f.id === "quiz-form-run") {
      e.preventDefault();
      const n = f.querySelectorAll("fieldset").length, answers = Array.from({ length: n }, (_, i) => Number(fd.get(`q${i}`)));
      const { data, error } = await sb.rpc("submit_quiz", { p_quiz: f.dataset.id, p_answers: answers });
      if (error) return fail(error);
      $("quiz-box").innerHTML = `<p class="result">Résultat : <strong>${data.score} / ${data.total}</strong> ${data.score * 2 >= data.total ? "— réussi ✓" : "— à retenter"}</p>`;
    } else if (f.id === "lesson-form") {
      e.preventDefault(); if (!mgCourse) return toast("Choisis une formation.");
      let file_path = null; const file = fd.get("file");
      if (file && file.size) {
        file_path = `${mgCourse}/${Date.now()}-${file.name.replace(/[^\w.\-]+/g, "_")}`;
        const up = await sb.storage.from("course-files").upload(file_path, file); if (up.error) return fail(up.error, "Envoi du fichier");
      }
      const { count } = await sb.from("lessons").select("id", { count: "exact", head: true }).eq("course_id", mgCourse);
      const { error } = await sb.from("lessons").insert({ course_id: mgCourse, title: fd.get("title"), body: fd.get("body") || null, content_url: fd.get("content_url") || null, file_path, position: (count || 0) + 1, published: fd.get("published") === "on" });
      if (error) { if (file_path) await sb.storage.from("course-files").remove([file_path]); return fail(error); }
      f.reset(); await renderMgDetails(); toast("Leçon ajoutée.");
    } else if (f.id === "session-form") {
      e.preventDefault(); if (!mgCourse) return toast("Choisis une formation.");
      const startsAt = new Date(fd.get("starts_at"));
      const duration = Number(fd.get("duration_min")) || 60;
      if (!Number.isFinite(startsAt.getTime()) || startsAt.getTime() <= Date.now()) return toast("Choisis une date future pour la séance.");
      if (duration < 15 || duration > 480) return toast("La durée doit être comprise entre 15 et 480 minutes.");
      const { error } = await sb.from("live_sessions").insert({ course_id: mgCourse, title: fd.get("title"), starts_at: startsAt.toISOString(), duration_min: duration });
      if (error) return fail(error); f.reset(); await renderMgDetails(); toast("Séance programmée ; les apprenants sont prévenus.");
    } else if (f.id === "quiz-form") {
      e.preventDefault(); if (!mgCourse) return toast("Choisis une formation.");
      const qs = String(fd.get("questions")).split("\n").map((l) => l.trim()).filter(Boolean).map((l) => { const [prompt, opts, ok] = l.split("|").map((x) => x.trim()); const options = (opts || "").split(";").map((x) => x.trim()).filter(Boolean); return { prompt, options, correct: Number(ok) - 1 }; });
      if (!qs.length || qs.some((q) => !q.prompt || q.options.length < 2 || !(q.correct >= 0 && q.correct < q.options.length))) return toast("Format invalide : Question | A ; B ; C | n° de la bonne réponse");
      const quiz = await sb.from("quizzes").insert({ course_id: mgCourse, title: fd.get("title") }).select("id").single(); if (quiz.error) return fail(quiz.error);
      const { error } = await sb.from("quiz_questions").insert(qs.map((q, i) => ({ ...q, quiz_id: quiz.data.id, position: i + 1 })));
      if (error) { await sb.from("quizzes").delete().eq("id", quiz.data.id); return fail(error); }
      f.reset(); toast("QCM créé.");
    } else if (f.id === "announce-form") {
      e.preventDefault(); if (!mgCourse) return toast("Choisis une formation.");
      const { data, error } = await sb.rpc("notify_course", { p_course: mgCourse, p_title: fd.get("title"), p_body: fd.get("body") });
      if (error) return fail(error); f.reset(); toast(`Annonce envoyée à ${data} apprenant(s).`);
    } else if (f.id === "chat-form") {
      e.preventDefault(); const input = $("chat-input"), body = input.value.trim(); if (!body || !curSession) return;
      const { error } = await sb.from("session_messages").insert({ session_id: curSession, body });
      if (error) fail(error, "Envoi du message"); else input.value = "";
    }
  });
  $("toggle-mic").onclick = async () => {
    if (!room) return;
    try { const on = room.localParticipant.isMicrophoneEnabled; await room.localParticipant.setMicrophoneEnabled(!on); $("toggle-mic").textContent = `Micro : ${on ? "coupé" : "actif"}`; }
    catch { toast("Impossible de modifier le micro."); }
  };
  $("toggle-camera").onclick = async () => {
    if (!room) return;
    try { const on = room.localParticipant.isCameraEnabled; await room.localParticipant.setCameraEnabled(!on); $("toggle-camera").textContent = `Caméra : ${on ? "coupée" : "active"}`; }
    catch { toast("Impossible de modifier la caméra."); }
  };
  $("share-screen").onclick = async () => {
    if (!room) return;
    try { await room.localParticipant.setScreenShareEnabled(!room.localParticipant.isScreenShareEnabled); }
    catch { toast("Partage d'écran annulé ou indisponible."); }
  };
  $("leave-room").onclick = () => cleanupRoom();
  $("end-session").onclick = async () => {
    if (!curSession || !confirm("Terminer la séance et déconnecter tous les participants ?")) return;
    try {
      const { data: { session }, error: authError } = await sb.auth.getSession();
      if (authError || !session?.access_token) return toast("Ta session a expiré. Reconnecte-toi.");
      const response = await fetch("/api/livekit/end", {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${session.access_token}` },
        body: JSON.stringify({ session_id: curSession })
      });
      const result = await response.json();
      if (!response.ok) return toast(result.error || "Impossible de terminer la séance.");
      toast("Séance terminée. Les participants ont été déconnectés.");
      await cleanupRoom();
    } catch (error) { fail(error, "Fin de séance"); }
  };

  K.openCourse = openCourse; K.renderManage = renderManage;
  K.onView = (v) => { if (v === "classroom") loadSessions(); if (v === "notifications") loadNotifs(); if (v === "admin") renderAdmin(); };
  window.addEventListener("kl:profile", () => { loadNotifs(); renderRoleCard(); });
  window.addEventListener("beforeunload", () => room?.disconnect());
}
