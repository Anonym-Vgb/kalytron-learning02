// KALYTRON Learning — fonctions pédagogiques : cours, leçons, classes virtuelles, QCM, certificats, notifications, administration.
const K = window.KL, sb = K.sb, $ = K.$, esc = K.escapeHtml, toast = K.toast;
const fmt = (d) => new Date(d).toLocaleString("fr-FR", { dateStyle: "medium", timeStyle: "short" });
const fail = (e, msg = "Action impossible") => { console.error(e); toast(`${msg} : ${e?.message || e}`); };
const STATUS = { scheduled: "Programmée", live: "En direct", ended: "Terminée", cancelled: "Annulée" };

if (sb) {
  let room = null, chatChannel = null, curSession = null, mgCourse = "";

  /* ───── Lecteurs intégrés ───── */
  function media(url, name = "") {
    const ext = (name || url).split("?")[0].split(".").pop().toLowerCase();
    const yt = url.match(/(?:youtu\.be\/|v=|embed\/)([\w-]{11})/);
    if (yt) return `<iframe class="reader-frame" src="https://www.youtube-nocookie.com/embed/${yt[1]}" allowfullscreen></iframe>`;
    if (["mp4", "webm", "mov", "m4v"].includes(ext)) return `<video class="reader-media" controls src="${esc(url)}"></video>`;
    if (["mp3", "wav", "m4a", "ogg", "aac"].includes(ext)) return `<audio controls src="${esc(url)}" style="width:100%"></audio>`;
    if (["png", "jpg", "jpeg", "gif", "webp", "svg"].includes(ext)) return `<img class="reader-media" src="${esc(url)}" alt="">`;
    if (["pdf", "txt", "md", "csv", "html"].includes(ext)) return `<iframe class="reader-frame" src="${esc(url)}"></iframe>`;
    if (["doc", "docx", "xls", "xlsx", "ppt", "pptx"].includes(ext)) return `<iframe class="reader-frame" src="https://view.officeapps.live.com/op/embed.aspx?src=${encodeURIComponent(url)}"></iframe><p class="tiny-note">Lecture via le visionneur Office en ligne.</p>`;
    return `<p><a class="btn btn-outline btn-small" href="${esc(url)}" target="_blank" rel="noopener">Ouvrir / télécharger le fichier</a></p>`;
  }
  async function lessonMedia(l) {
    let html = "";
    if (l.file_path) {
      const { data } = await sb.storage.from("course-files").createSignedUrl(l.file_path, 3600);
      if (data?.signedUrl) html += media(data.signedUrl, l.file_path);
    }
    if (l.content_url) html += media(l.content_url);
    return html;
  }

  /* ───── Notifications ───── */
  async function loadNotifs() {
    if (!K.user) return;
    const { data } = await sb.from("notifications").select("*").order("created_at", { ascending: false }).limit(40);
    const list = data || [], n = list.filter((x) => !x.read).length;
    $("notif-count").textContent = n || "";
    $("notif-list").innerHTML = list.map((x) => `<div class="row ${x.read ? "" : "unread"}"><div><strong>${esc(x.title)}</strong><p>${esc(x.body || "")}</p><small>${fmt(x.created_at)}</small></div>${x.read ? "" : `<button class="btn btn-outline btn-small" data-act="notif-read" data-id="${x.id}">Marquer comme lu</button>`}</div>`).join("") || '<div class="empty-state">Aucune notification.</div>';
  }

  /* ───── Demande de rôle (disparaît une fois le rôle accordé) ───── */
  async function renderRoleCard() {
    const card = $("role-card");
    if (!K.user || K.profile?.role !== "student") { card.classList.add("hidden"); return; }
    const { data } = await sb.from("role_requests").select("requested_role").eq("user_id", K.user.id).eq("status", "pending").maybeSingle();
    card.classList.remove("hidden");
    card.innerHTML = data
      ? `<strong>Demande en cours</strong><p>Ta demande du rôle « ${data.requested_role === "admin" ? "Administrateur" : "Formateur"} » attend la validation d'un administrateur.</p>`
      : `<strong>Tu souhaites enseigner ou administrer ?</strong><p>Demande l'activation d'un rôle ; un administrateur la validera.</p><div class="inline-form"><select id="role-pick"><option value="teacher">Formateur</option><option value="admin">Administrateur</option></select><button class="btn btn-primary btn-small" data-act="role-request">Envoyer la demande</button></div>`;
  }

  /* ───── Cours : leçons, progression, QCM, certificat ───── */
  async function openCourse(id) {
    if (!K.user) { toast("Connecte-toi pour accéder au cours."); return; }
    K.showView("course");
    const v = $("view-course");
    v.innerHTML = '<div class="empty-state">Chargement…</div>';
    const [c, l, p, q, s, cert] = await Promise.all([
      sb.from("courses").select("*").eq("id", id).single(),
      sb.from("lessons").select("*").eq("course_id", id).order("position").order("created_at"),
      sb.from("lesson_progress").select("lesson_id").eq("user_id", K.user.id),
      sb.from("quizzes").select("id,title").eq("course_id", id),
      sb.from("live_sessions").select("id,title,starts_at,status").eq("course_id", id).in("status", ["scheduled", "live"]).order("starts_at"),
      sb.from("certificates").select("*").eq("course_id", id).eq("user_id", K.user.id).maybeSingle()
    ]);
    if (c.error) { v.innerHTML = '<div class="empty-state">Cours inaccessible. Inscris-toi d\'abord.</div>'; return; }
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
    const v = $("view-course"), l = v._lessons.find((x) => x.id === id), done = v._done.has(id);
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
    const { data, error } = await sb.from("quiz_questions").select("id,prompt,options").eq("quiz_id", id).order("position").order("id");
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
    const { data, error } = await sb.from("live_sessions").select("id,title,starts_at,duration_min,status,course_id,courses(title)").order("starts_at", { ascending: false }).limit(60);
    if (error) return fail(error, "Chargement des séances");
    const list = data || [], row = (s, btn) => `<div class="row"><div><strong>${esc(s.title)}</strong><small>${esc(s.courses?.title || "")} · ${fmt(s.starts_at)} · ${s.duration_min} min · <span class="badge ${s.status}">${STATUS[s.status]}</span></small></div>${btn}</div>`;
    const up = list.filter((s) => ["scheduled", "live"].includes(s.status)).reverse();
    $("sessions-upcoming").innerHTML = up.map((s) => row(s, `<button class="btn btn-primary btn-small" data-act="join" data-id="${s.id}">Rejoindre</button>`)).join("") || '<div class="empty-state">Aucune séance programmée.</div>';
    const past = list.filter((s) => ["ended", "cancelled"].includes(s.status));
    const att = await sb.from("session_attendance").select("session_id");
    const counts = {}; (att.data || []).forEach((a) => (counts[a.session_id] = (counts[a.session_id] || 0) + 1));
    $("sessions-history").innerHTML = past.map((s) => row(s, K.isStaff() ? `<small>${counts[s.id] || 0} participant(s)</small>` : `<small>${counts[s.id] ? "Suivie" : "Non suivie"}</small>`)).join("") || '<div class="empty-state">Aucune séance passée.</div>';
  }
  const addChat = (m) => {
    const log = $("chat-log"), mine = m.user_id === K.user.id;
    log.insertAdjacentHTML("beforeend", `<div class="msg ${mine ? "mine" : ""}"><b>${esc(m.author_name || "Participant")}</b> <small>${new Date(m.created_at).toLocaleTimeString("fr-FR", { timeStyle: "short" })}</small><p>${esc(m.body)}</p></div>`);
    log.scrollTop = log.scrollHeight;
  };
  async function joinSession(id) {
    if (room) { toast("Quitte d'abord la séance en cours."); return; }
    K.showView("classroom");
    const { data: { session } } = await sb.auth.getSession();
    const res = await fetch("/api/livekit/token", { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${session.access_token}` }, body: JSON.stringify({ session_id: id }) });
    const info = await res.json();
    if (!res.ok) { toast(info.error || "Impossible de rejoindre la classe."); return; }
    try {
      const { Room, RoomEvent, Track } = await import("https://cdn.jsdelivr.net/npm/livekit-client@2.15.6/dist/livekit-client.esm.mjs");
      room = new Room({ adaptiveStream: true, dynacast: true });
      const stage = $("video-stage"); stage.innerHTML = "";
      room.on(RoomEvent.TrackSubscribed, (track) => {
        const el = track.attach();
        if (track.kind === "video") { el.autoplay = true; el.playsInline = true; if (track.source === Track.Source.ScreenShare) el.classList.add("screen"); stage.appendChild(el); }
        else document.body.appendChild(el);
      });
      room.on(RoomEvent.TrackUnsubscribed, (track) => track.detach().forEach((e) => e.remove()));
      room.on(RoomEvent.Disconnected, () => cleanupRoom());
      await room.connect(info.serverUrl, info.token);
      try { await room.localParticipant.enableCameraAndMicrophone(); } catch { toast("Caméra ou micro indisponible : tu restes connecté."); }
      const lv = [...room.localParticipant.videoTrackPublications.values()][0]?.videoTrack;
      if (lv) { const el = lv.attach(); el.classList.add("local-video"); stage.appendChild(el); }
      curSession = id; $("room-title").textContent = info.title;
      $("room-layout").classList.remove("hidden");
      document.querySelectorAll(".teacher-room").forEach((e) => e.classList.toggle("hidden", !info.canManage));
      // chat : historique puis temps réel (protégé par la RLS)
      $("chat-log").innerHTML = "";
      const hist = await sb.from("session_messages").select("*").eq("session_id", id).order("created_at");
      (hist.data || []).forEach(addChat);
      chatChannel = sb.channel(`chat-${id}`).on("postgres_changes", { event: "INSERT", schema: "public", table: "session_messages", filter: `session_id=eq.${id}` }, (p) => addChat(p.new)).subscribe();
      toast("Connecté à la classe !");
    } catch (e) { console.error(e); cleanupRoom(); toast("Connexion à la salle impossible."); }
  }
  async function cleanupRoom() {
    if (chatChannel) { sb.removeChannel(chatChannel); chatChannel = null; }
    if (room) { const r = room; room = null; try { await r.disconnect(); } catch {} }
    curSession = null; $("video-stage").innerHTML = ""; $("room-layout").classList.add("hidden"); loadSessions();
  }

  /* ───── Gestion (formateur / admin) ───── */
  async function renderManage() {
    const { data, error } = await sb.from("courses").select("id,title,category,published").order("created_at", { ascending: false });
    if (error) return fail(error);
    const list = data || [];
    $("managed-courses").innerHTML = list.map((c) => `<div class="row"><div><strong>${esc(c.title)}</strong><small>${esc(c.category)} · ${c.published ? "Publiée" : "Brouillon"}</small></div><div class="actions"><button class="btn btn-outline btn-small" data-act="course-toggle" data-id="${c.id}" data-pub="${c.published}">${c.published ? "Dépublier" : "Publier"}</button><button class="btn btn-danger btn-small" data-act="course-del" data-id="${c.id}">Supprimer</button></div></div>`).join("") || '<div class="empty-state">Aucune formation.</div>';
    const sel = $("mg-course"); sel.innerHTML = list.map((c) => `<option value="${c.id}">${esc(c.title)}</option>`).join("");
    if (list.some((c) => c.id === mgCourse)) sel.value = mgCourse; else mgCourse = sel.value;
    renderMgDetails();
  }
  async function renderMgDetails() {
    if (!mgCourse) { ["mg-lessons", "mg-sessions", "mg-learners"].forEach((i) => ($(i).innerHTML = "")); return; }
    const [l, s, e, p] = await Promise.all([
      sb.from("lessons").select("id,title,published,file_path").eq("course_id", mgCourse).order("position").order("created_at"),
      sb.from("live_sessions").select("id,title,starts_at,status").eq("course_id", mgCourse).order("starts_at", { ascending: false }),
      sb.from("enrollments").select("user_id,profiles(full_name)").eq("course_id", mgCourse),
      sb.from("lesson_progress").select("user_id,lesson_id")
    ]);
    const lessons = l.data || [], ids = new Set(lessons.filter((x) => x.published).map((x) => x.id));
    $("mg-lessons").innerHTML = lessons.map((x) => `<div class="row"><strong>${esc(x.title)}</strong><div class="actions"><button class="btn btn-outline btn-small" data-act="lesson-pub" data-id="${x.id}" data-pub="${x.published}">${x.published ? "Dépublier" : "Publier"}</button><button class="btn btn-danger btn-small" data-act="lesson-del" data-id="${x.id}" data-file="${esc(x.file_path || "")}">Supprimer</button></div></div>`).join("") || '<div class="empty-state">Aucune leçon.</div>';
    $("mg-sessions").innerHTML = (s.data || []).map((x) => `<div class="row"><div><strong>${esc(x.title)}</strong><small>${fmt(x.starts_at)} · ${STATUS[x.status]}</small></div><div class="actions">${["scheduled", "live"].includes(x.status) ? `<button class="btn btn-primary btn-small" data-act="join" data-id="${x.id}">Ouvrir la salle</button><button class="btn btn-outline btn-small" data-act="session-status" data-id="${x.id}" data-status="cancelled">Annuler</button>` : ""}</div></div>`).join("") || '<div class="empty-state">Aucune séance.</div>';
    const doneBy = {}; (p.data || []).filter((x) => ids.has(x.lesson_id)).forEach((x) => (doneBy[x.user_id] = (doneBy[x.user_id] || 0) + 1));
    $("mg-learners").innerHTML = (e.data || []).map((x) => `<div class="row"><strong>${esc(x.profiles?.full_name || "Apprenant")}</strong><small>${doneBy[x.user_id] || 0} / ${ids.size} leçon(s)</small></div>`).join("") || '<div class="empty-state">Aucun apprenant inscrit.</div>';
  }

  /* ───── Administration ───── */
  async function renderAdmin() {
    if (K.profile?.role !== "admin") return;
    const [st, rq, us] = await Promise.all([sb.rpc("admin_stats"), sb.from("role_requests").select("id,requested_role,created_at,profiles(full_name)").eq("status", "pending"), sb.from("profiles").select("id,full_name,role").order("created_at", { ascending: false }).limit(200)]);
    const L = { users: "Utilisateurs", teachers: "Formateurs", courses: "Formations", enrollments: "Inscriptions", sessions: "Séances", certificates: "Certificats" };
    $("admin-stats").innerHTML = Object.entries(st.data || {}).map(([k, v]) => `<div class="stat"><div><strong>${v}</strong><small>${L[k] || k}</small></div></div>`).join("");
    $("admin-requests").innerHTML = (rq.data || []).map((r) => `<div class="row"><div><strong>${esc(r.profiles?.full_name || "Utilisateur")}</strong><small>demande : ${r.requested_role === "admin" ? "Administrateur" : "Formateur"}</small></div><div class="actions"><button class="btn btn-primary btn-small" data-act="role-review" data-id="${r.id}" data-ok="true">Approuver</button><button class="btn btn-outline btn-small" data-act="role-review" data-id="${r.id}" data-ok="false">Refuser</button></div></div>`).join("") || '<div class="empty-state">Aucune demande en attente.</div>';
    $("admin-users").innerHTML = (us.data || []).map((u) => `<div class="row"><strong>${esc(u.full_name || "Sans nom")}</strong>${u.id === K.user.id ? "<small>Toi</small>" : `<select data-act="user-role" data-id="${u.id}">${["student", "teacher", "admin"].map((r) => `<option value="${r}" ${u.role === r ? "selected" : ""}>${{ student: "Apprenant", teacher: "Formateur", admin: "Administrateur" }[r]}</option>`).join("")}</select>`}</div>`).join("");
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
      else if (act === "cert-print") printCertificate(b.dataset.code, b.dataset.date);
      else if (act === "cert-get") { const { error } = await sb.rpc("issue_certificate", { p_course: $("view-course").dataset.course }); if (error) return toast(error.message); await openCourse($("view-course").dataset.course); toast("Certificat délivré !"); }
      else if (act === "notif-read") { await sb.from("notifications").update({ read: true }).eq("id", id); loadNotifs(); }
      else if (act === "role-request") { const { error } = await sb.from("role_requests").insert({ user_id: K.user.id, requested_role: $("role-pick").value }); if (error) return fail(error); renderRoleCard(); toast("Demande envoyée."); }
      else if (act === "role-review") { const { error } = await sb.rpc("review_role_request", { p_id: id, p_approve: b.dataset.ok === "true" }); if (error) return fail(error); renderAdmin(); }
      else if (act === "course-toggle") { await sb.from("courses").update({ published: b.dataset.pub !== "true" }).eq("id", id); await K.reload(); renderManage(); }
      else if (act === "course-del") { if (!confirm("Supprimer définitivement cette formation et tout son contenu ?")) return; const { error } = await sb.from("courses").delete().eq("id", id); if (error) return fail(error); await K.reload(); renderManage(); }
      else if (act === "lesson-pub") { await sb.from("lessons").update({ published: b.dataset.pub !== "true" }).eq("id", id); renderMgDetails(); }
      else if (act === "lesson-del") { if (!confirm("Supprimer cette leçon ?")) return; if (b.dataset.file) await sb.storage.from("course-files").remove([b.dataset.file]); await sb.from("lessons").delete().eq("id", id); renderMgDetails(); }
      else if (act === "session-status") { await sb.from("live_sessions").update({ status: b.dataset.status }).eq("id", id); renderMgDetails(); }
    } catch (err) { fail(err); }
  });
  document.addEventListener("change", async (e) => {
    if (e.target.dataset.act === "user-role") { const { error } = await sb.rpc("set_user_role", { p_user: e.target.dataset.id, p_role: e.target.value }); error ? fail(error) : toast("Rôle mis à jour."); }
    if (e.target.id === "mg-course") { mgCourse = e.target.value; renderMgDetails(); }
  });
  document.addEventListener("submit", async (e) => {
    const f = e.target, fd = new FormData(f);
    if (f.id === "quiz-form-run") {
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
      if (error) return fail(error); f.reset(); renderMgDetails(); toast("Leçon ajoutée.");
    } else if (f.id === "session-form") {
      e.preventDefault(); if (!mgCourse) return toast("Choisis une formation.");
      const { error } = await sb.from("live_sessions").insert({ course_id: mgCourse, title: fd.get("title"), starts_at: new Date(fd.get("starts_at")).toISOString(), duration_min: Number(fd.get("duration_min")) || 60 });
      if (error) return fail(error); f.reset(); renderMgDetails(); toast("Séance programmée ; les apprenants sont prévenus.");
    } else if (f.id === "quiz-form") {
      e.preventDefault(); if (!mgCourse) return toast("Choisis une formation.");
      const qs = String(fd.get("questions")).split("\n").map((l) => l.trim()).filter(Boolean).map((l) => { const [prompt, opts, ok] = l.split("|").map((x) => x.trim()); const options = (opts || "").split(";").map((x) => x.trim()).filter(Boolean); return { prompt, options, correct: Number(ok) - 1 }; });
      if (!qs.length || qs.some((q) => !q.prompt || q.options.length < 2 || !(q.correct >= 0 && q.correct < q.options.length))) return toast("Format invalide : Question | A ; B ; C | n° de la bonne réponse");
      const quiz = await sb.from("quizzes").insert({ course_id: mgCourse, title: fd.get("title") }).select("id").single(); if (quiz.error) return fail(quiz.error);
      const { error } = await sb.from("quiz_questions").insert(qs.map((q, i) => ({ ...q, quiz_id: quiz.data.id, position: i + 1 })));
      if (error) return fail(error); f.reset(); toast("QCM créé.");
    } else if (f.id === "announce-form") {
      e.preventDefault(); if (!mgCourse) return toast("Choisis une formation.");
      const { data, error } = await sb.rpc("notify_course", { p_course: mgCourse, p_title: fd.get("title"), p_body: fd.get("body") });
      if (error) return fail(error); f.reset(); toast(`Annonce envoyée à ${data} apprenant(s).`);
    } else if (f.id === "chat-form") {
      e.preventDefault(); const input = $("chat-input"), body = input.value.trim(); if (!body || !curSession) return; input.value = "";
      const { error } = await sb.from("session_messages").insert({ session_id: curSession, body }); if (error) fail(error);
    }
  });
  $("toggle-mic").onclick = async () => { if (!room) return; const on = room.localParticipant.isMicrophoneEnabled; await room.localParticipant.setMicrophoneEnabled(!on); $("toggle-mic").textContent = `Micro : ${on ? "coupé" : "actif"}`; };
  $("toggle-camera").onclick = async () => { if (!room) return; const on = room.localParticipant.isCameraEnabled; await room.localParticipant.setCameraEnabled(!on); $("toggle-camera").textContent = `Caméra : ${on ? "coupée" : "active"}`; };
  $("share-screen").onclick = async () => { if (!room) return; try { await room.localParticipant.setScreenShareEnabled(!room.localParticipant.isScreenShareEnabled); } catch { toast("Partage d'écran annulé ou indisponible."); } };
  $("leave-room").onclick = () => cleanupRoom();
  $("end-session").onclick = async () => { if (!curSession || !confirm("Terminer la séance pour tous ?")) return; await sb.from("live_sessions").update({ status: "ended" }).eq("id", curSession); cleanupRoom(); };

  K.openCourse = openCourse; K.renderManage = renderManage;
  K.onView = (v) => { if (v === "classroom") loadSessions(); if (v === "notifications") loadNotifs(); if (v === "admin") renderAdmin(); };
  window.addEventListener("kl:profile", () => { loadNotifs(); renderRoleCard(); });
  window.addEventListener("beforeunload", () => room?.disconnect());
}
