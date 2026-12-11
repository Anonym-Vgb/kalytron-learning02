import { Room, RoomEvent, Track } from 'https://esm.sh/livekit-client@2.17.2?bundle';

const cfg = window.KALYTRON_CONFIG || {};
const $ = (sel, root=document) => root.querySelector(sel);
const $$ = (sel, root=document) => [...root.querySelectorAll(sel)];
const escapeHtml = (v='') => String(v).replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const roleLabels = {student:'Apprenant',teacher:'Formateur',admin:'Administrateur',owner:'Propriétaire'};
const state = { client:null, session:null, profile:null, page:'dashboard', currentCourse:null, liveRoom:null, liveSession:null, chatChannel:null, communityChannel:null, attendanceId:null, currentQuiz:null, leavingRoom:false };

function toast(message, type='') {
  const el = document.createElement('div'); el.className = `toast ${type}`; el.textContent = message;
  $('#toast-region').append(el); setTimeout(()=>el.remove(), 4200);
}
function showError(error, fallback='Une erreur est survenue.') {
  console.error(error); const msg = error?.message || fallback; toast(msg.replace(/^.*?:\s*/,''), 'error');
}
function fmtDate(value, options={dateStyle:'medium',timeStyle:'short'}) {
  return new Intl.DateTimeFormat('fr-FR', options).format(new Date(value));
}
function slugInitials(name='K') { return String(name).trim().split(/\s+/).slice(0,2).map(x=>x[0]||'').join('').toUpperCase() || 'K'; }
function roleForUi() { return state.profile?.role || 'student'; }
function isManager() { return ['admin','owner'].includes(roleForUi()); }
function canTeach() { return ['teacher','admin','owner'].includes(roleForUi()); }
function setLoading(message='Chargement…') { $('#page-content').innerHTML = `<div class="loading"><span class="spinner"></span>${escapeHtml(message)}</div>`; }

function initClient() {
  if (!cfg.SUPABASE_URL || cfg.SUPABASE_URL.includes('VOTRE-PROJET') || !cfg.SUPABASE_ANON_KEY || cfg.SUPABASE_ANON_KEY.includes('VOTRE_CLE')) {
    $('#auth-form-area').innerHTML = `<div class="setup-warning"><h2>Configuration requise</h2><p>Renseigne l’URL et la clé publique de ton projet Supabase dans <code>public/config.js</code>, puis recharge la page.</p><p class="muted tiny">Ne place jamais la clé <code>service_role</code> dans ce fichier.</p></div>`;
    return false;
  }
  state.client = window.supabase.createClient(cfg.SUPABASE_URL, cfg.SUPABASE_ANON_KEY, {
    auth: { persistSession:true, autoRefreshToken:true, detectSessionInUrl:true },
    realtime: { params: { eventsPerSecond: 5 } }
  });
  return true;
}

function setAuthMode(mode='login') {
  if (!state.client) { $('#auth-form-area').innerHTML = `<div class="setup-warning"><h2>Configuration requise</h2><p>Renseigne les valeurs Supabase dans <code>public/config.js</code>, puis recharge la page.</p></div>`; return; }
  $$('.tab').forEach(b=>b.classList.toggle('active', b.dataset.authMode===mode));
  $('#auth-form-area').innerHTML = mode === 'login' ? `
    <h2>Heureux de te revoir.</h2><p class="muted">Connecte-toi pour retrouver tes formations.</p>
    <form id="login-form"><div class="field"><label>Adresse e-mail</label><input name="email" type="email" required autocomplete="email" placeholder="nom@exemple.com"></div>
    <div class="field"><label>Mot de passe</label><input name="password" type="password" required autocomplete="current-password" placeholder="Ton mot de passe"></div>
    <button class="primary-btn full" type="submit">Se connecter <span>→</span></button></form>
    <p class="form-note">Tu n’as pas encore de compte ? Choisis « Créer un compte ».</p>` : `
    <h2>Créer ton espace.</h2><p class="muted">Une inscription gratuite pour apprendre et enseigner.</p>
    <form id="register-form"><div class="field"><label>Nom affiché</label><input name="display_name" required minlength="2" maxlength="80" placeholder="Ton nom"></div>
    <div class="field"><label>Adresse e-mail</label><input name="email" type="email" required autocomplete="email" placeholder="nom@exemple.com"></div>
    <div class="field"><label>Mot de passe (12 caractères minimum)</label><input name="password" type="password" required minlength="12" autocomplete="new-password" placeholder="Choisis un mot de passe robuste"></div>
    <button class="primary-btn full" type="submit">Créer mon compte <span>→</span></button></form>
    <p class="form-note">Les nouveaux comptes commencent avec le rôle apprenant. Tu pourras demander le rôle formateur depuis ton espace. Les rôles administrateur et propriétaire ne sont jamais attribués à l’inscription.</p>`;
  $('#login-form')?.addEventListener('submit', login);
  $('#register-form')?.addEventListener('submit', register);
}
async function login(event) {
  event.preventDefault(); const data = Object.fromEntries(new FormData(event.currentTarget));
  const {data:result,error} = await state.client.auth.signInWithPassword({email:data.email,password:data.password});
  if (error) return showError(error,'Connexion impossible.');
  state.session = result.session; await loadProfile(); await showApp(); toast('Connexion réussie.','success');
}
async function register(event) {
  event.preventDefault(); const data = Object.fromEntries(new FormData(event.currentTarget));
  const {data:result,error} = await state.client.auth.signUp({email:data.email,password:data.password,options:{data:{display_name:data.display_name}}});
  if (error) return showError(error,'Création du compte impossible.');
  if (result.session) { state.session=result.session; await loadProfile(); await showApp(); toast('Ton compte est créé.','success'); }
  else { toast('Compte créé. Vérifie ton e-mail pour confirmer ton adresse, puis connecte-toi.','success'); setAuthMode('login'); }
}
async function loadProfile() {
  if (!state.session) return;
  const {error:statusError}=await state.client.rpc('refresh_my_account_status');
  if(statusError)throw statusError;
  let {data,error} = await state.client.from('profiles').select('*').eq('id',state.session.user.id).single();
  if (error) throw error;
  if (data.account_status && data.account_status !== 'active') { await state.client.auth.signOut(); state.session=null; state.profile=null; showAuth(); throw new Error('Ce compte est suspendu ou banni. Contacte le propriétaire de la plateforme.'); }
  state.profile=data;
}
async function logout() {
  await state.client.auth.signOut(); state.session=null; state.profile=null; stopLiveRoom(); showAuth();
}
function showAuth() {
  $('#auth-view').classList.remove('hidden'); $('#app-view').classList.add('hidden'); setAuthMode('login');
}
async function showApp() {
  $('#auth-view').classList.add('hidden'); $('#app-view').classList.remove('hidden');
  const name=state.profile?.display_name || state.session?.user?.email || 'Compte';
  $('#side-name').textContent=name; $('#side-role').textContent=roleLabels[roleForUi()];
  $('#side-avatar').textContent=slugInitials(name); $('#top-avatar').textContent=slugInitials(name);
  $('#teacher-nav').classList.toggle('hidden',!canTeach());
  $('#admin-nav').classList.toggle('hidden',!isManager());
  $('#owner-nav').classList.toggle('hidden',roleForUi()!=='owner');
  if('serviceWorker' in navigator)navigator.serviceWorker.register('/sw.js').catch(()=>{});
  await refreshNotificationCount(); await navigate('dashboard');
}
function pageTitle(page) {
  return ({dashboard:['Tableau de bord','VOTRE ESPACE D’APPRENTISSAGE'],catalogue:['Catalogue des formations','DÉCOUVRIR ET APPRENDRE'], 'mes-cours':['Mes cours','VOTRE PARCOURS'],classes:['Classes virtuelles','APPRENDRE EN DIRECT'],forum:['Forum communautaire','ÉCHANGER ET PARTAGER'], 'chat-general':['Chat général','DISCUSSION COMMUNAUTAIRE'],notifications:['Notifications','RESTER INFORMÉ'], 'gestion-cours':['Gestion des cours','ESPACE FORMATEUR'],suivi:['Suivi des apprenants','ESPACE FORMATEUR'],utilisateurs:['Gestion des utilisateurs','ADMINISTRATION'],gouvernance:['Centre propriétaire','GOUVERNANCE ET SÉCURITÉ'],detail:['Détail de la formation','FORMATION']})[page] || ['KALYTRON Learning','APPRENDRE · ENSEIGNER · PROGRESSER'];
}
async function navigate(page, args={}) {
  if (!state.client || !state.session) return;
  state.page=page; if(args.courseId) state.currentCourse=args.courseId;
  const [title,eyebrow]=pageTitle(page); $('#page-title').textContent=title; $('#page-eyebrow').textContent=eyebrow;
  $$('.nav-item').forEach(b=>b.classList.toggle('active',b.dataset.page===page));
  $('#sidebar').classList.remove('open'); setLoading();
  try {
    if(page==='dashboard') await renderDashboard();
    else if(page==='catalogue') await renderCatalogue();
    else if(page==='mes-cours') await renderMyCourses();
    else if(page==='detail') await renderCourseDetail(state.currentCourse);
    else if(page==='gestion-cours') await renderTeacherCourses();
    else if(page==='classes') await renderLiveSessions();
    else if(page==='suivi') await renderLearnerTracking();
    else if(page==='forum') await renderForum();
    else if(page==='chat-general') await renderGeneralChat();
    else if(page==='notifications') await renderNotifications();
    else if(page==='utilisateurs') await renderUsers();
    else if(page==='gouvernance') await renderGovernance();
    else $('#page-content').innerHTML='<div class="empty-state">Cette rubrique arrive bientôt.</div>';
  } catch(error) { showError(error); $('#page-content').innerHTML='<div class="empty-state"><strong>Chargement impossible</strong>Vérifie la configuration Supabase et les règles de sécurité (RLS), puis réessaie.</div>'; }
}

function courseCard(course, enrolled=false) {
  const title=escapeHtml(course.title), subject=escapeHtml(course.subject||'Formation'), level=escapeHtml(course.level||'Tous niveaux');
  return `<article class="course-card"><div class="course-cover">${title.slice(0,45)}</div><div class="course-body"><div class="course-meta"><span class="pill purple">${subject}</span><span class="pill">${level}</span></div><h4>${title}</h4><p>${escapeHtml((course.description||'').slice(0,110))}</p><div class="course-footer"><span>${enrolled?'Inscrit':'Formation'}</span><button class="small-btn" data-open-course="${course.id}">Découvrir →</button></div></div></article>`;
}
async function renderDashboard() {
  const uid=state.session.user.id;
  const [{data:enrolls},{data:sessions},{data:lessons}]=await Promise.all([
    state.client.from('enrollments').select('id,status,courses(id,title,subject,description,level,cover_url,status)').eq('student_id',uid).in('status',['active','completed']).order('enrolled_at',{ascending:false}).limit(6),
    state.client.from('live_sessions').select('id,title,starts_at,ends_at,status,courses(title)').gte('ends_at',new Date().toISOString()).neq('status','cancelled').order('starts_at').limit(4),
    state.client.from('lesson_progress').select('id,completed').eq('student_id',uid).eq('completed',true)
  ]);
  let coursesHtml=(enrolls||[]).filter(e=>e.courses).map(e=>courseCard(e.courses,true)).join('');
  $('#page-content').innerHTML=`<div class="welcome-row"><div><div class="eyebrow">BON RETOUR PARMI NOUS</div><h3>Bonjour ${escapeHtml(state.profile.display_name.split(' ')[0])} 👋</h3><p>Continue ton apprentissage là où tu l’as laissé.</p></div><div class="actions">${roleForUi()==='student'?'<button class="secondary-btn" id="request-teacher-role">Devenir formateur</button>':''}<button class="primary-btn" data-page="catalogue">Explorer les cours →</button></div></div>
    <div class="stats-grid"><div class="stat-card"><div class="stat-top">Mes formations <span class="stat-icon">▦</span></div><div class="stat-value">${enrolls?.length||0}</div><div class="stat-sub">Cours auxquels tu es inscrit</div></div><div class="stat-card"><div class="stat-top">Leçons terminées <span class="stat-icon">✓</span></div><div class="stat-value">${lessons?.length||0}</div><div class="stat-sub">Progression enregistrée</div></div><div class="stat-card"><div class="stat-top">Classes à venir <span class="stat-icon">◉</span></div><div class="stat-value">${sessions?.length||0}</div><div class="stat-sub">Séances programmées</div></div><div class="stat-card"><div class="stat-top">Mon rôle <span class="stat-icon">♙</span></div><div class="stat-value" style="font-size:18px">${roleLabels[roleForUi()]}</div><div class="stat-sub">Profil de la plateforme</div></div></div>
    <section class="panel"><div class="panel-head"><div><h3>Reprendre mes formations</h3><p>Retrouve les cours en cours.</p></div><button class="small-btn" data-page="mes-cours">Tout voir →</button></div>${coursesHtml?`<div class="course-grid">${coursesHtml}</div>`:'<div class="empty-state"><strong>Ton parcours commence ici.</strong>Explore le catalogue et inscris-toi à une formation.<br><br><button class="primary-btn" data-page="catalogue">Voir le catalogue</button></div>'}</section>
    <section class="panel"><div class="panel-head"><div><h3>Prochaines classes virtuelles</h3><p>Les séances accessibles prochainement.</p></div><button class="small-btn" data-page="classes">Voir le calendrier →</button></div>${sessions?.length?sessions.map(sessionMini).join(''):'<div class="empty-state">Aucune classe programmée pour le moment.</div>'}</section>`;
  $('#request-teacher-role')?.addEventListener('click',askTeacherRole);
  $$('[data-join-session]').forEach(b=>b.addEventListener('click',()=>joinLiveSession(b.dataset.joinSession)));
}
function sessionMini(s) { const d=new Date(s.starts_at),now=Date.now(),start=d.getTime(),end=new Date(s.ends_at).getTime();const canJoin=s.status!=='completed'&&now>=start-15*60*1000&&now<=end+15*60*1000;const label=s.status==='completed'||now>end+15*60*1000?'Terminée':s.status==='live'?'En direct':canJoin?'Ouverte':'Programmée';return `<div class="session-card"><div class="session-date"><strong>${d.getDate()}</strong><small>${d.toLocaleDateString('fr-FR',{month:'short'})}</small></div><div class="session-info"><strong>${escapeHtml(s.title)}</strong><small>${escapeHtml(s.courses?.title||'Formation')} · ${fmtDate(s.starts_at)}</small></div><span class="pill ${label==='En direct'||label==='Ouverte'?'green':'purple'}">${label}</span>${canJoin?`<button class="small-btn" data-join-session="${s.id}">Rejoindre</button>`:''}</div>`; }
async function renderCatalogue() {
  const {data,error}=await state.client.from('courses').select('*').eq('status','published').order('created_at',{ascending:false}).limit(100); if(error)throw error;
  $('#page-content').innerHTML=`<div class="welcome-row"><div><div class="eyebrow">APPRENDRE À TON RYTHME</div><h3>Découvre nos formations</h3><p>Choisis une formation et construis tes compétences.</p></div></div><div class="toolbar"><input id="course-search" class="search-input" placeholder="Rechercher une formation…"><span class="muted tiny">${data?.length||0} formation(s)</span></div><div id="catalogue-grid" class="course-grid">${data?.length?data.map(c=>courseCard(c)).join(''):'<div class="empty-state"><strong>Aucune formation publiée pour le moment.</strong>Reviens bientôt pour découvrir les premiers cours.</div>'}</div>`;
  $('#course-search')?.addEventListener('input',e=>{$$('#catalogue-grid .course-card').forEach(card=>card.classList.toggle('hidden',!card.textContent.toLowerCase().includes(e.target.value.toLowerCase())));});
}
async function renderMyCourses() {
  const {data,error}=await state.client.from('enrollments').select('id,status,enrolled_at,courses(*)').eq('student_id',state.session.user.id).in('status',['pending','active','completed','rejected']).order('enrolled_at',{ascending:false}); if(error)throw error;
  const cards=(data||[]).filter(e=>e.courses).map(e=>`<article class="course-card"><div class="course-cover">${escapeHtml(e.courses.title).slice(0,45)}</div><div class="course-body"><div class="course-meta"><span class="pill ${e.status==='active'||e.status==='completed'?'green':e.status==='rejected'?'orange':'purple'}">${e.status==='active'?'Accès approuvé':e.status==='completed'?'Terminée':e.status==='rejected'?'Refusée':'En attente'}</span></div><h4>${escapeHtml(e.courses.title)}</h4><p>${escapeHtml((e.courses.description||'').slice(0,110))}</p><div class="course-footer"><span>${e.status==='pending'?'Validation du formateur requise':'Formation'}</span><button class="small-btn" data-open-course="${e.courses.id}">Ouvrir →</button></div></div></article>`).join('');
  $('#page-content').innerHTML=`<div class="welcome-row"><div><div class="eyebrow">VOTRE PARCOURS</div><h3>Mes formations</h3><p>Accès activé après validation du formateur.</p></div><button class="primary-btn" data-page="catalogue">+ Ajouter une formation</button></div><div class="course-grid">${cards||'<div class="empty-state"><strong>Aucune inscription pour le moment.</strong>Parcours le catalogue pour trouver ta première formation.</div>'}</div>`;
}
async function renderCourseDetail(courseId) {
  if(!courseId) return navigate('catalogue');
  const {data:course,error:cError}=await state.client.from('courses').select('*').eq('id',courseId).single();
  if(cError)throw cError;
  state.currentCourse=course;
  const {data:enrollment,error:enrollError}=await state.client.from('enrollments').select('id,status').eq('course_id',courseId).eq('student_id',state.session.user.id).maybeSingle();
  if(enrollError)throw enrollError;
  const manage=course.teacher_id===state.session.user.id||isManager();
  const hasAccess=manage||['active','completed'].includes(enrollment?.status);
  let lessons=[];let done=new Set();
  if(hasAccess){
    const {data,error}=await state.client.from('lessons').select('*').eq('course_id',courseId).order('sort_order');if(error)throw error;lessons=data||[];
    const ids=lessons.map(l=>l.id);if(ids.length){const {data:progress,error:pe}=await state.client.from('lesson_progress').select('lesson_id,completed').eq('student_id',state.session.user.id).in('lesson_id',ids);if(pe)throw pe;done=new Set((progress||[]).filter(p=>p.completed).map(p=>p.lesson_id));}
  }
  const lessonHtml=lessons.map((l,i)=>`<div class="lesson-row"><div class="lesson-number">${done.has(l.id)?'✓':i+1}</div><div class="lesson-info"><strong>${escapeHtml(l.title)}</strong><small>${l.duration_minutes||0} min · ${done.has(l.id)?'Terminée':'Leçon'}</small></div><button class="small-btn" data-open-lesson="${l.id}" data-course-id="${courseId}">Ouvrir</button></div>`).join('');
  const enrollmentState=enrollment?.status==='pending'?'<div class="empty-state"><strong>Demande reçue — validation en attente.</strong><p>Le formateur doit approuver ton inscription. Les leçons, documents et évaluations restent verrouillés jusqu’à sa décision.</p></div>':enrollment?.status==='rejected'?'<div class="empty-state"><strong>Demande d’inscription refusée.</strong><p>Tu peux contacter le formateur pour obtenir des précisions.</p></div>':'';
  const enrollAction=!enrollment&&!manage&&roleForUi()==='student'?'<button id="enroll-btn" class="primary-btn">Demander l’accès à la formation</button>':!manage&&enrollment?.status==='rejected'?'<button id="reenroll-btn" class="primary-btn">Soumettre une nouvelle demande</button>':'';
  $('#page-content').innerHTML=`<div class="welcome-row"><div><button class="small-btn neutral" data-page="${manage?'gestion-cours':'catalogue'}">← Retour</button><h3 style="margin-top:14px">${escapeHtml(course.title)}</h3><p>${escapeHtml(course.subject)} · ${escapeHtml(course.level)}</p></div>${enrollAction}</div><section class="panel"><div class="panel-head"><div><h3>À propos de la formation</h3><p>${escapeHtml(course.description)}</p></div><span class="pill ${course.status==='published'?'green':'orange'}">${course.status==='published'?'Publiée':'Brouillon'}</span></div>${hasAccess?`<div class="progress"><span style="width:${lessons.length?Math.round(done.size/lessons.length*100):0}%"></span></div><div class="muted tiny">${done.size} / ${lessons.length} leçon(s) terminée(s)</div>`:''}</section>${!hasAccess?`<section class="panel">${enrollmentState||'<div class="empty-state">Inscris-toi pour demander l’accès aux contenus pédagogiques.</div>'}</section>`:`<section class="panel"><div class="panel-head"><div><h3>Contenu de la formation</h3><p>Leçons organisées dans l’ordre pédagogique.</p></div>${manage?'<button id="add-lesson-btn" class="primary-btn">+ Ajouter une leçon</button>':''}</div>${lessonHtml||'<div class="empty-state">Aucune leçon publiée pour le moment.</div>'}</section><section class="panel"><div class="panel-head"><div><h3>Ressources pédagogiques</h3><p>Documents et supports du cours.</p></div>${manage?'<button id="upload-resource-btn" class="secondary-btn">Téléverser un document</button>':''}</div><div id="resource-list">Chargement…</div></section><section class="panel"><div class="panel-head"><div><h3>Évaluations</h3><p>QCM, réponses exactes et exercices de classement.</p></div>${manage?'<button id="create-quiz-btn" class="secondary-btn">+ Créer une évaluation</button>':''}</div><div id="quiz-list">Chargement…</div></section><section class="panel"><div class="panel-head"><div><h3>Annonces</h3><p>Informations importantes concernant cette formation.</p></div>${manage?'<button id="announcement-btn" class="secondary-btn">+ Publier une annonce</button>':''}</div><div id="announcement-list">Chargement…</div></section><section class="panel"><div class="panel-head"><div><h3>Classes virtuelles</h3><p>Retrouve les séances de cette formation.</p></div><button class="small-btn" data-page="classes">Voir les séances</button></div></section>${enrollment?'<section class="panel"><button id="certificate-btn" class="secondary-btn">Vérifier mon certificat de réussite</button></section>':''}`}`;
  if(!enrollment&&!manage&&roleForUi()==='student') $('#enroll-btn')?.addEventListener('click',()=>enrollCourse(courseId));
  $('#reenroll-btn')?.addEventListener('click',()=>enrollCourse(courseId,true));
  $('#add-lesson-btn')?.addEventListener('click',()=>showLessonModal(courseId));
  $('#upload-resource-btn')?.addEventListener('click',()=>showUploadModal(courseId));
  $('#create-quiz-btn')?.addEventListener('click',()=>showQuizModal(courseId));
  $('#certificate-btn')?.addEventListener('click',()=>issueCertificate(courseId));
  $('#announcement-btn')?.addEventListener('click',()=>showAnnouncementModal(courseId));
  if(hasAccess){await loadCourseResources(courseId);await loadCourseQuizzes(courseId);await loadAnnouncements(courseId);}
}
async function enrollCourse(courseId,renew=false) {
  if(renew){const {error:delError}=await state.client.from('enrollments').delete().eq('course_id',courseId).eq('student_id',state.session.user.id).eq('status','rejected');if(delError)return showError(delError,'Impossible de renvoyer la demande.');}
  const {error}=await state.client.from('enrollments').insert({course_id:courseId,student_id:state.session.user.id,status:'pending'});
  if(error)return showError(error,'Demande d’inscription impossible.');
  toast('Demande envoyée. Le contenu sera déverrouillé après validation du formateur.','success');await renderCourseDetail(courseId);
}
async function showLessonModal(courseId) {
  openModal('Ajouter une leçon',`<form id="lesson-form"><div class="field"><label>Titre de la leçon</label><input name="title" required maxlength="180"></div><div class="field"><label>Contenu (texte ou HTML simple)</label><textarea name="content" placeholder="Objectifs, explications, exemples…"></textarea></div><div class="field"><label>URL vidéo (facultatif)</label><input name="video_url" type="url" placeholder="https://…"></div><div class="field"><label>Durée estimée (minutes)</label><input name="duration_minutes" type="number" min="0" value="10"></div><div class="field"><label><input type="checkbox" name="is_published" checked> Publier immédiatement</label></div><div class="modal-actions"><button type="button" class="secondary-btn" data-close-modal>Annuler</button><button class="primary-btn">Enregistrer la leçon</button></div></form>`);
  $('#lesson-form').addEventListener('submit',async e=>{e.preventDefault();const f=Object.fromEntries(new FormData(e.currentTarget));const {data:existing}=await state.client.from('lessons').select('sort_order').eq('course_id',courseId).order('sort_order',{ascending:false}).limit(1);const {error}=await state.client.from('lessons').insert({course_id:courseId,title:f.title,content:f.content,video_url:f.video_url||null,duration_minutes:Number(f.duration_minutes)||0,is_published:$('#lesson-form [name=is_published]').checked,sort_order:(existing?.[0]?.sort_order||0)+1});if(error)return showError(error);closeModal();toast('Leçon ajoutée.','success');await renderCourseDetail(courseId);});
}
async function openLesson(lessonId,courseId) {
  const {data:lesson,error}=await state.client.from('lessons').select('*').eq('id',lessonId).single();if(error)return showError(error);
  const safeVideo=lesson.video_url?normalizeVideo(lesson.video_url):'';const video=safeVideo?`<div class="video-frame"><iframe sandbox="allow-scripts allow-presentation" src="${escapeHtml(safeVideo)}" allow="accelerometer;autoplay;clipboard-write;encrypted-media;gyroscope;picture-in-picture" allowfullscreen style="width:100%;aspect-ratio:16/9;border:0;border-radius:14px"></iframe></div>`:'';
  openModal(lesson.title,`${video}<div class="lesson-content">${escapeHtml(lesson.content).replace(/\n/g,'<br>')}</div><div class="modal-actions"><button class="primary-btn" id="complete-lesson">Marquer comme terminée ✓</button></div>`);
  $('#complete-lesson').addEventListener('click',async()=>{const {error}=await state.client.from('lesson_progress').upsert({lesson_id:lessonId,student_id:state.session.user.id,completed:true,completed_at:new Date().toISOString(),updated_at:new Date().toISOString()},{onConflict:'lesson_id,student_id'});if(error)return showError(error);closeModal();toast('Progression enregistrée.','success');await renderCourseDetail(courseId);});
}
function normalizeVideo(url) { try { const u=new URL(url); if(!['https:','http:'].includes(u.protocol)) return ''; if(u.hostname.includes('youtube.com'))return `https://www.youtube.com/embed/${u.searchParams.get('v')||''}`; if(u.hostname==='youtu.be')return `https://www.youtube.com/embed/${u.pathname.slice(1)}`; if(u.hostname.includes('vimeo.com'))return `https://player.vimeo.com/video/${u.pathname.split('/').filter(Boolean).pop()}`; return url;}catch{return url;} }
async function loadCourseResources(courseId) {
  const {data,error}=await state.client.from('resources').select('*').eq('course_id',courseId).order('created_at',{ascending:false});if(error){$('#resource-list').textContent='Ressources indisponibles.';return;}
  $('#resource-list').innerHTML=data?.length?data.map(r=>`<div class="lesson-row"><div class="lesson-number">↧</div><div class="lesson-info"><strong>${escapeHtml(r.title)}</strong><small>${escapeHtml(r.mime_type||'Document')} · ${Math.round((r.size_bytes||0)/1024)} Ko</small></div><button class="small-btn" data-download-resource="${r.id}">Ouvrir</button></div>`).join(''):'<p class="muted tiny">Aucune ressource pour cette formation.</p>';
  $$('[data-download-resource]').forEach(b=>b.addEventListener('click',()=>downloadResource(b.dataset.downloadResource)));
}
async function downloadResource(id) { const {data:r,error}=await state.client.from('resources').select('*').eq('id',id).single();if(error)return showError(error);const {data,error:se}=await state.client.storage.from('course-resources').createSignedUrl(r.file_path,300);if(se)return showError(se);window.open(data.signedUrl,'_blank','noopener'); }
async function showUploadModal(courseId) {
  openModal('Ajouter une ressource',`<form id="resource-form"><div class="field"><label>Nom du document</label><input name="title" required></div><div class="field"><label>Fichier (50 Mo maximum)</label><input name="file" type="file" required></div><div class="modal-actions"><button type="button" class="secondary-btn" data-close-modal>Annuler</button><button class="primary-btn">Téléverser</button></div></form>`);
  $('#resource-form').addEventListener('submit',async e=>{e.preventDefault();const f=new FormData(e.currentTarget);const file=f.get('file');if(file.size>50*1024*1024)return toast('Fichier trop volumineux (50 Mo maximum).','error');const path=`${courseId}/${crypto.randomUUID()}-${file.name.replace(/[^\w.\-]/g,'_')}`;const {error:upError}=await state.client.storage.from('course-resources').upload(path,file,{contentType:file.type||'application/octet-stream',upsert:false});if(upError)return showError(upError);const {error}=await state.client.from('resources').insert({course_id:courseId,title:f.get('title'),file_path:path,mime_type:file.type,size_bytes:file.size,uploaded_by:state.session.user.id});if(error)return showError(error);closeModal();toast('Ressource ajoutée.','success');await loadCourseResources(courseId);});
}
async function loadCourseQuizzes(courseId) {
  const {data,error}=await state.client.from('quizzes').select('id,title,description,pass_percent,is_required,is_published').eq('course_id',courseId).order('created_at');if(error){$('#quiz-list').textContent='Évaluations indisponibles.';return;}
  $('#quiz-list').innerHTML=data?.length?data.map(q=>`<div class="lesson-row"><div class="lesson-number">?</div><div class="lesson-info"><strong>${escapeHtml(q.title)}</strong><small>Réussite : ${q.pass_percent}% · ${q.is_required?'Obligatoire':'Facultatif'}</small></div>${q.is_published?`<button class="small-btn" data-run-quiz="${q.id}">Commencer</button>`:'<span class="pill orange">Brouillon</span>'}</div>`).join(''):'<p class="muted tiny">Aucune évaluation pour cette formation.</p>';
  $$('[data-run-quiz]').forEach(b=>b.addEventListener('click',()=>runQuiz(b.dataset.runQuiz)));
}
function questionEditorCard(index){
  return `<article class="panel quiz-editor-card" data-question-card><div class="panel-head"><h4>Question ${index+1}</h4><button type="button" class="small-btn reject" data-remove-question>Supprimer</button></div>
    <div class="field"><label>Type de question</label><select data-question-type><option value="choice">QCM — choisir une option</option><option value="exact">Réponse exacte — saisir un texte</option><option value="ordering">Glisser-déposer — remettre dans l’ordre</option></select></div>
    <div class="field"><label>Question</label><textarea data-q-prompt required rows="2" placeholder="Écris l’énoncé de la question…"></textarea></div>
    <div class="field" data-options-wrap><label data-options-label>Options (une par ligne)</label><textarea data-q-options rows="4" placeholder="Option A&#10;Option B&#10;Option C&#10;Option D"></textarea></div>
    <div class="field"><label data-answer-label>Réponse attendue (copie exactement une option)</label><textarea data-q-answer rows="2" placeholder="Réponse attendue"></textarea></div>
    <div class="field"><label>Points accordés</label><input data-q-points type="number" min="0.01" step="0.01" value="1" required></div></article>`;
}
function refreshQuestionEditor(card){
  const type=card.querySelector('[data-question-type]').value,options=card.querySelector('[data-options-wrap]'),label=card.querySelector('[data-answer-label]'),answer=card.querySelector('[data-q-answer]');
  options.classList.toggle('hidden',type==='exact');
  if(type==='choice'){label.textContent='Réponse attendue (copie exactement une option)';answer.placeholder='Ex. Option B';}
  else if(type==='exact'){label.textContent='Réponse exacte attendue';answer.placeholder='Ex. Paris';}
  else{label.textContent='Ordre attendu (un élément par ligne)';answer.placeholder='Élément 1\nÉlément 2\nÉlément 3';}
}
async function showQuizModal(courseId) {
  openModal('Créer une évaluation',`<form id="quiz-form"><div class="field"><label>Titre de l’évaluation</label><input name="title" required maxlength="180" placeholder="Ex. Évaluation du chapitre 1"></div>
    <div class="field"><label>Seuil de réussite (%)</label><input name="pass_percent" type="number" min="1" max="100" value="50" required></div>
    <div class="field"><label><input type="checkbox" name="is_published" checked> Publier immédiatement</label></div>
    <div class="panel-head"><div><h3>Questions</h3><p>Ajoute des QCM, des réponses exactes ou des questions à remettre dans l’ordre. Le total des points forme automatiquement la note sur N.</p></div><button type="button" class="secondary-btn" id="add-quiz-question">+ Ajouter une question</button></div>
    <div id="quiz-question-editors">${questionEditorCard(0)}</div><div class="modal-actions"><button type="button" class="secondary-btn" data-close-modal>Annuler</button><button class="primary-btn">Enregistrer l’évaluation</button></div></form>`);
  let counter=1;
  const container=$('#quiz-question-editors');
  $('#add-quiz-question').addEventListener('click',()=>{container.insertAdjacentHTML('beforeend',questionEditorCard(counter++));refreshQuestionEditor(container.lastElementChild);});
  container.addEventListener('change',e=>{if(e.target.matches('[data-question-type]'))refreshQuestionEditor(e.target.closest('[data-question-card]'));});
  container.addEventListener('click',e=>{if(e.target.closest('[data-remove-question]')){const cards=$$('[data-question-card]',container);if(cards.length===1)return toast('Une évaluation doit contenir au moins une question.','error');e.target.closest('[data-question-card]').remove();}});
  container.querySelectorAll('[data-question-card]').forEach(refreshQuestionEditor);
  $('#quiz-form').addEventListener('submit',async e=>{
    e.preventDefault();const form=new FormData(e.currentTarget),cards=$$('[data-question-card]',container);const rows=[];
    for(let i=0;i<cards.length;i++){
      const card=cards[i],type=card.querySelector('[data-question-type]').value,prompt=card.querySelector('[data-q-prompt]').value.trim(),points=Number(card.querySelector('[data-q-points]').value),opts=card.querySelector('[data-q-options]').value.split('\n').map(x=>x.trim()).filter(Boolean),answerText=card.querySelector('[data-q-answer]').value.trim();
      if(!prompt||!Number.isFinite(points)||points<=0)return toast(`Vérifie l’énoncé et les points de la question ${i+1}.`,'error');
      let row={prompt,question_type:type,options:[],correct_option:'',expected_answer:null,expected_order:null,points,sort_order:i};
      if(type==='choice'){
        if(opts.length<2||!answerText||!opts.some(x=>x.toLocaleLowerCase()===answerText.toLocaleLowerCase()))return toast(`Question ${i+1} : saisis au moins deux options et une réponse exacte parmi elles.`,'error');
        row.options=opts;row.correct_option=answerText;
      } else if(type==='exact'){
        if(!answerText)return toast(`Question ${i+1} : saisis la réponse exacte attendue.`,'error');
        row.expected_answer=answerText;row.correct_option=answerText;
      } else {
        const expected=answerText.split('\n').map(x=>x.trim()).filter(Boolean);
        if(opts.length<2||expected.length!==opts.length||[...opts].sort().join('\u0000')!==[...expected].sort().join('\u0000'))return toast(`Question ${i+1} : chaque élément doit apparaître une fois dans la liste et dans le bon ordre attendu.`,'error');
        row.options=opts;row.expected_order=expected;row.correct_option=expected.join(' → ');
      }
      rows.push(row);
    }
    const {data:q,error}=await state.client.from('quizzes').insert({course_id:courseId,title:String(form.get('title')).trim(),pass_percent:Number(form.get('pass_percent'))||50,is_published:$('#quiz-form [name=is_published]').checked}).select().single();
    if(error)return showError(error);const {error:qe}=await state.client.from('quiz_questions').insert(rows.map(row=>({...row,quiz_id:q.id})));
    if(qe)return showError(qe);closeModal();toast(`Évaluation créée — notée sur ${rows.reduce((n,r)=>n+r.points,0)} points.`,'success');await loadCourseQuizzes(courseId);
  });
}
async function runQuiz(quizId) {
  const {data:quiz,error}=await state.client.from('quizzes').select('*').eq('id',quizId).single();if(error)return showError(error);
  const {data:questions,error:qe}=await state.client.rpc('get_quiz_questions',{p_quiz_id:quizId});if(qe)return showError(qe);
  const form=questions.map((q,i)=>{
    let control='';
    if(q.question_type==='choice')control=`<div class="quiz-options">${(q.options||[]).map((o,j)=>`<label class="quiz-option"><input type="radio" name="q_${q.id}" value="${escapeHtml(String(o))}"> ${escapeHtml(String(o))}</label>`).join('')}</div>`;
    else if(q.question_type==='exact')control=`<div class="field"><input type="text" name="q_${q.id}" placeholder="Saisis ta réponse exacte…" autocomplete="off"></div>`;
    else {const shuffled=[...(q.options||[])].sort(()=>Math.random()-0.5);control=`<p class="muted tiny">Fais glisser les éléments pour les remettre dans le bon ordre. Sur mobile, utilise les flèches.</p><div class="sortable-list" data-sortable data-qid="${q.id}">${shuffled.map((o,j)=>`<div class="sortable-item" draggable="true" data-option="${escapeHtml(String(o))}"><span class="drag-handle">⠿</span><span class="sortable-text">${escapeHtml(String(o))}</span><span class="sort-actions"><button type="button" class="small-btn" data-move-up aria-label="Monter">↑</button><button type="button" class="small-btn" data-move-down aria-label="Descendre">↓</button></span></div>`).join('')}</div>`;}
    return `<section class="panel quiz-take-card"><div class="panel-head"><strong>${i+1}. ${escapeHtml(q.prompt)}</strong><span class="pill">${Number(q.points)} pt(s)</span></div>${control}</section>`;
  }).join('');
  openModal(quiz.title,`<form id="take-quiz-form"><p class="muted tiny">La note finale est calculée sur le total réel des points de l’évaluation.</p>${form}<div class="modal-actions"><button class="primary-btn">Soumettre mes réponses</button></div></form>`);
  let dragged=null;
  $$('[data-sortable] .sortable-item').forEach(item=>{
    item.addEventListener('dragstart',()=>{dragged=item;item.classList.add('dragging');});
    item.addEventListener('dragend',()=>{item.classList.remove('dragging');dragged=null;});
    item.addEventListener('dragover',ev=>ev.preventDefault());
    item.addEventListener('drop',ev=>{ev.preventDefault();if(dragged&&dragged!==item)item.parentElement.insertBefore(dragged,item);});
  });
  $$('[data-move-up]').forEach(b=>b.addEventListener('click',()=>{const item=b.closest('.sortable-item');if(item.previousElementSibling)item.parentElement.insertBefore(item,item.previousElementSibling);}));
  $$('[data-move-down]').forEach(b=>b.addEventListener('click',()=>{const item=b.closest('.sortable-item');if(item.nextElementSibling)item.parentElement.insertBefore(item.nextElementSibling,item);}));
  $('#take-quiz-form').addEventListener('submit',async e=>{
    e.preventDefault();const answers={};
    for(const q of questions){
      if(q.question_type==='choice'){const selected=$(`[name="q_${q.id}"]:checked`);if(!selected)return toast('Réponds à toutes les questions.','error');answers[q.id]=selected.value;}
      else if(q.question_type==='exact'){const input=$(`[name="q_${q.id}"]`),answer=input.value.trim();if(!answer)return toast('Réponds à toutes les questions.','error');answers[q.id]=answer;}
      else {const list=$(`[data-sortable][data-qid="${q.id}"]`);answers[q.id]=$$('.sortable-item',list).map(item=>item.dataset.option);}
    }
    const {data:result,error}=await state.client.rpc('submit_quiz',{p_quiz_id:quizId,p_answers:answers});if(error)return showError(error);
    const score=Number(result.score),total=Number(result.total),percent=Number(result.percent);
    openModal('Résultat de ton évaluation',`<div class="empty-state"><strong>${result.passed?'Bravo, évaluation réussie !':'Évaluation non validée'}</strong><div class="result-score">${score} / ${total}</div><p>Note : ${percent}% · Seuil de réussite : ${quiz.pass_percent}%</p><p class="muted tiny">Chaque question a été corrigée côté serveur.</p></div><div class="modal-actions"><button class="primary-btn" data-close-modal>Terminer</button></div>`);
  });
}
async function issueCertificate(courseId) { const {data,error}=await state.client.rpc('issue_course_certificate',{p_course_id:courseId});if(error)return showError(error,'Toutes les leçons et évaluations obligatoires doivent être validées.');openModal('Certificat disponible',`<div class="certificate"><div class="eyebrow">KALYTRON LEARNING · CERTIFICAT</div><h2>Certificat de réussite</h2><p>Décerné à</p><h3>${escapeHtml(state.profile.display_name)}</h3><p>Pour avoir terminé la formation</p><h3>${escapeHtml(state.currentCourse?.title||'Formation')}</h3><p class="muted tiny">Code de vérification : ${escapeHtml(data.certificate_code)}</p><p class="muted tiny">Délivré le ${fmtDate(data.issued_at)}</p></div><div class="modal-actions"><button class="primary-btn" onclick="window.print()">Imprimer</button></div>`); }

async function renderTeacherCourses() {
  const {data,error}=await state.client.from('courses').select('*').order('updated_at',{ascending:false}).limit(100);if(error)throw error;
  const visible=(data||[]).filter(c=>roleForUi()!=='teacher'||c.teacher_id===state.session.user.id);
  $('#page-content').innerHTML=`<div class="welcome-row"><div><div class="eyebrow">ESPACE FORMATEUR</div><h3>Mes formations</h3><p>Construis tes contenus et publie-les pour tes apprenants.</p></div><button id="create-course" class="primary-btn">+ Créer une formation</button></div><div class="panel"><div class="table-wrap"><table class="data-table"><thead><tr><th>Formation</th><th>Matière</th><th>Statut</th><th>Mise à jour</th><th>Actions</th></tr></thead><tbody>${visible.length?visible.map(c=>`<tr><td><strong>${escapeHtml(c.title)}</strong></td><td>${escapeHtml(c.subject)}</td><td><span class="pill ${c.status==='published'?'green':'orange'}">${c.status==='published'?'Publiée':c.status==='draft'?'Brouillon':'Archivée'}</span></td><td>${fmtDate(c.updated_at,{dateStyle:'medium'})}</td><td><div class="actions"><button class="small-btn" data-open-course="${c.id}">Ouvrir</button><button class="small-btn neutral" data-toggle-course="${c.id}" data-status="${c.status}">${c.status==='published'?'Dépublier':'Publier'}</button></div></td></tr>`).join(''):'<tr><td colspan="5">Aucune formation créée.</td></tr>'}</tbody></table></div></div>`;
  $('#create-course').addEventListener('click',showCourseModal);
  $$('[data-toggle-course]').forEach(b=>b.addEventListener('click',()=>toggleCourse(b.dataset.toggleCourse,b.dataset.status)));
}
async function showCourseModal() {
  openModal('Créer une formation',`<form id="course-form"><div class="field"><label>Titre</label><input name="title" required maxlength="180"></div><div class="field"><label>Matière / domaine</label><input name="subject" required placeholder="Mathématiques, informatique…"></div><div class="field"><label>Niveau</label><input name="level" value="Tous niveaux"></div><div class="field"><label>Description</label><textarea name="description"></textarea></div><div class="modal-actions"><button type="button" class="secondary-btn" data-close-modal>Annuler</button><button class="primary-btn">Créer</button></div></form>`);
  $('#course-form').addEventListener('submit',async e=>{e.preventDefault();const f=Object.fromEntries(new FormData(e.currentTarget));const {data,error}=await state.client.from('courses').insert({teacher_id:state.session.user.id,...f,status:'draft'}).select().single();if(error)return showError(error);closeModal();toast('Formation créée en brouillon.','success');state.currentCourse=data.id;await navigate('detail',{courseId:data.id});});
}
async function toggleCourse(id,status) { const next=status==='published'?'draft':'published';const {error}=await state.client.from('courses').update({status:next,updated_at:new Date().toISOString()}).eq('id',id);if(error)return showError(error);toast(next==='published'?'Formation publiée.':'Formation dépubliée.','success');await renderTeacherCourses(); }
async function renderLiveSessions() {
  const {data,error}=await state.client.from('live_sessions').select('id,title,description,starts_at,ends_at,status,teacher_id,course_id,courses(title)').order('starts_at',{ascending:false}).limit(150);
  if(error)throw error;
  const sessions=(data||[]).filter(s=>s.status!=='cancelled');
  const now=Date.now();
  $('#page-content').innerHTML=`<div class="welcome-row"><div><div class="eyebrow">APPRENDRE EN DIRECT</div><h3>Classes virtuelles</h3><p>Retrouve les prochaines séances et l’historique de tes formations.</p></div>${canTeach()?'<button id="schedule-session" class="primary-btn">+ Programmer une classe</button>':''}</div><div class="session-list">${sessions.length?sessions.map(s=>{const start=new Date(s.starts_at).getTime(),end=new Date(s.ends_at).getTime();const ended=s.status==='completed'||now>end+15*60*1000;const canJoin=!ended&&now>=start-15*60*1000&&now<=end+15*60*1000;const label=ended?'Terminée':s.status==='live'?'En direct':canJoin?'Ouverte':'Programmée';const badge=ended?'':s.status==='live'||canJoin?'green':'purple';return `<div class="session-card"><div class="session-date"><strong>${new Date(s.starts_at).getDate()}</strong><small>${new Date(s.starts_at).toLocaleDateString('fr-FR',{month:'short'})}</small></div><div class="session-info"><strong>${escapeHtml(s.title)}</strong><small>${escapeHtml(s.courses?.title||'Formation')} · ${fmtDate(s.starts_at)} – ${new Date(s.ends_at).toLocaleTimeString('fr-FR',{hour:'2-digit',minute:'2-digit'})}</small><small>${escapeHtml(s.description||'')}</small></div><span class="pill ${badge}">${label}</span>${canJoin?`<button class="small-btn" data-join-session="${s.id}">Rejoindre</button>`:''}${canTeach()&&!ended&&(s.teacher_id===state.session.user.id||isManager())?`<button class="small-btn reject" data-cancel-session="${s.id}">Annuler</button>`:''}</div>`;}).join(''):'<div class="empty-state"><strong>Aucune classe virtuelle planifiée.</strong>Les prochaines séances apparaîtront ici.</div>'}</div>`;
  $('#schedule-session')?.addEventListener('click',showScheduleModal);
  $$('[data-join-session]').forEach(b=>b.addEventListener('click',()=>joinLiveSession(b.dataset.joinSession)));
  $$('[data-cancel-session]').forEach(b=>b.addEventListener('click',()=>cancelSession(b.dataset.cancelSession)));
}
async function showScheduleModal() {
  let courseQuery=state.client.from('courses').select('id,title').order('title');if(roleForUi()==='teacher')courseQuery=courseQuery.eq('teacher_id',state.session.user.id);const {data:courses,error}=await courseQuery;if(error)return showError(error);
  const eligible=courses||[];
  if(!eligible.length)return toast('Crée d’abord une formation.','error');
  const options=eligible.map(c=>`<option value="${c.id}">${escapeHtml(c.title)}</option>`).join('');
  openModal('Programmer une classe virtuelle',`<form id="session-form"><div class="field"><label>Formation</label><select name="course_id">${options}</select></div><div class="field"><label>Titre de la séance</label><input name="title" required></div><div class="field"><label>Description / objectifs</label><textarea name="description"></textarea></div><div class="field"><label>Début</label><input name="starts_at" type="datetime-local" required></div><div class="field"><label>Fin</label><input name="ends_at" type="datetime-local" required></div><div class="modal-actions"><button type="button" class="secondary-btn" data-close-modal>Annuler</button><button class="primary-btn">Programmer</button></div></form>`);
  $('#session-form').addEventListener('submit',async e=>{e.preventDefault();const f=Object.fromEntries(new FormData(e.currentTarget));const start=new Date(f.starts_at),end=new Date(f.ends_at);if(!(end>start)||start<new Date(Date.now()-60000))return toast('Vérifie les dates de la séance.','error');const {error}=await state.client.from('live_sessions').insert({course_id:f.course_id,teacher_id:state.session.user.id,title:f.title,description:f.description,starts_at:start.toISOString(),ends_at:end.toISOString(),status:'scheduled'});if(error)return showError(error);closeModal();toast('Classe virtuelle programmée.','success');await renderLiveSessions();});
}
async function cancelSession(id) { if(!confirm('Annuler cette classe virtuelle ?'))return;const {error}=await state.client.from('live_sessions').update({status:'cancelled'}).eq('id',id);if(error)return showError(error);toast('Séance annulée.','success');await renderLiveSessions(); }
async function joinLiveSession(id) {
  if(state.liveRoom) await stopLiveRoom();
  let tokenInfo;
  const {data:auth}=await state.client.auth.getSession();
  if(!auth.session?.access_token)return toast('Ta session a expiré. Reconnecte-toi.','error');
  let response;
  const apiBase=String(cfg.API_BASE_URL||'').replace(/\/$/,'');
  try { response=await fetch(`${apiBase}/api/livekit/token`,{method:'POST',headers:{'accept':'application/json','content-type':'application/json',authorization:`Bearer ${auth.session.access_token}`},body:JSON.stringify({sessionId:id})}); }
  catch(error) { return toast(`Worker inaccessible : ${error?.message||'erreur réseau'}`,'error'); }
  const rawBody=await response.text();let body={};try{body=rawBody?JSON.parse(rawBody):{};}catch{const sample=rawBody.replace(/\s+/g,' ').slice(0,140);return toast(`Le Worker a renvoyé une réponse non JSON (HTTP ${response.status}). Vérifie le déploiement de worker.js. ${sample}`,'error');}
  if(!response.ok)return toast(body.error||`Impossible de rejoindre la salle (HTTP ${response.status}).`,'error');
  if(!body.token||!body.url)return toast('Le Worker a répondu sans jeton LiveKit ni URL WebSocket. Vérifie ses secrets.','error');tokenInfo=body;
  const {data:session,error:se}=await state.client.from('live_sessions').select('id,title,starts_at,ends_at,course_id,teacher_id').eq('id',id).single();if(se)return showError(se);
  state.liveSession=session;
  $('#page-title').textContent=session.title;$('#page-eyebrow').textContent='CLASSE VIRTUELLE EN DIRECT';
  $('#page-content').innerHTML=`<div class="welcome-row"><div><div class="eyebrow">${fmtDate(session.starts_at)}</div><h3>${escapeHtml(session.title)}</h3><p>Connecté en tant que ${roleLabels[tokenInfo.role]||'Participant'}.</p></div><button class="secondary-btn" id="leave-room">Quitter la salle</button></div><div class="live-layout"><section class="panel"><div id="video-stage" class="video-stage"><div id="local-video" class="video-tile"><span>Activation de la caméra…</span><div class="tile-label">Toi</div></div></div><div class="live-controls"><button id="toggle-camera">Caméra</button><button id="toggle-mic">Micro</button>${['teacher','admin','owner'].includes(tokenInfo.role)?'<button id="toggle-screen">Partager écran</button>':''}<button id="leave-room" class="danger">Quitter</button></div></section><aside class="panel chat-panel"><div class="panel-head"><div><h3>Chat de la classe</h3><p>Messages réservés aux participants.</p></div></div><div id="chat-messages" class="chat-messages"></div><form id="chat-form" class="chat-form"><input name="message" maxlength="3000" placeholder="Écrire un message…" required><button class="primary-btn">↗</button></form></aside></div>`;
  const room=new Room({adaptiveStream:true,dynacast:true});state.liveRoom=room;
  room.on(RoomEvent.TrackSubscribed,(track,publication,participant)=>attachTrack(track,participant.identity));
  room.on(RoomEvent.TrackUnsubscribed,(track)=>track.detach().forEach(el=>el.remove()));
  room.on(RoomEvent.Disconnected,()=>{if(!state.leavingRoom)toast('Connexion à la salle interrompue.','error');});
  try {
    await room.connect(tokenInfo.url,tokenInfo.token);
    await room.localParticipant.setCameraEnabled(true); await room.localParticipant.setMicrophoneEnabled(true);
    const localTile=$('#local-video');localTile.innerHTML='<div class="tile-label">Toi</div>';
    const camera=room.localParticipant.getTrackPublication(Track.Source.Camera);if(camera?.track){const el=camera.track.attach();el.autoplay=true;el.playsInline=true;localTile.prepend(el);}
    const {data:attendance,error:attendanceError}=await state.client.from('live_attendance').insert({session_id:id,user_id:state.session.user.id}).select('id').single();if(!attendanceError)state.attendanceId=attendance.id;
    if(tokenInfo.role==='teacher'||isManager())await state.client.from('live_sessions').update({status:'live'}).eq('id',id);
    await loadChat(id);
    $('#chat-form').addEventListener('submit',sendChatMessage);
    $('#toggle-camera').addEventListener('click',async()=>{const pub=room.localParticipant.getTrackPublication(Track.Source.Camera);await room.localParticipant.setCameraEnabled(!pub||pub.isMuted);});
    $('#toggle-mic').addEventListener('click',async()=>{const pub=room.localParticipant.getTrackPublication(Track.Source.Microphone);await room.localParticipant.setMicrophoneEnabled(!pub||pub.isMuted);});
    $('#toggle-screen')?.addEventListener('click',async()=>{const pub=room.localParticipant.getTrackPublication(Track.Source.ScreenShare);await room.localParticipant.setScreenShareEnabled(!pub||pub.isMuted);});
    $$('[id=leave-room]').forEach(b=>b.addEventListener('click',stopLiveRoom));
  } catch(error) { showError(error,'Impossible de se connecter à LiveKit. Vérifie la configuration et les droits.'); await stopLiveRoom(); }
}
function attachTrack(track,identity) {
  const tile=document.createElement('div');tile.className='video-tile';tile.id=`participant-${identity.replace(/[^a-z0-9_-]/gi,'-')}`;
  const el=track.attach();el.autoplay=true;el.playsInline=true;tile.append(el);const label=document.createElement('span');label.className='tile-label';label.textContent=identity;tile.append(label);$('#video-stage')?.append(tile);
}
async function loadChat(sessionId) {
  const {data,error}=await state.client.from('live_chat_messages').select('id,message,created_at,user_id').eq('session_id',sessionId).order('created_at',{ascending:false}).limit(100);if(error)return showError(error);
  const {data:profiles}=await state.client.rpc('get_live_session_profiles',{p_session_id:sessionId});let names=Object.fromEntries((profiles||[]).map(p=>[p.id,p.display_name]));
  const render=rows=>{const el=$('#chat-messages');if(!el)return;el.innerHTML=rows.map(m=>`<div class="chat-item"><strong>${escapeHtml(names[m.user_id]||(m.user_id===state.session.user.id?state.profile.display_name:'Participant'))}</strong>${escapeHtml(m.message)}<div class="muted tiny">${new Date(m.created_at).toLocaleTimeString('fr-FR',{hour:'2-digit',minute:'2-digit'})}</div></div>`).join('');el.scrollTop=el.scrollHeight;};render([...(data||[])].reverse());
  state.chatChannel=state.client.channel(`live-chat-${sessionId}`).on('postgres_changes',{event:'INSERT',schema:'public',table:'live_chat_messages',filter:`session_id=eq.${sessionId}`},async payload=>{if(!names[payload.new.user_id]){const {data:people}=await state.client.rpc('get_live_session_profiles',{p_session_id:sessionId});names=Object.fromEntries((people||[]).map(p=>[p.id,p.display_name]));}const el=$('#chat-messages');if(el){const row=document.createElement('div');row.className='chat-item';row.innerHTML=`<strong>${escapeHtml(names[payload.new.user_id])}</strong>${escapeHtml(payload.new.message)}<div class="muted tiny">${new Date(payload.new.created_at).toLocaleTimeString('fr-FR',{hour:'2-digit',minute:'2-digit'})}</div>`;el.append(row);el.scrollTop=el.scrollHeight;}}).subscribe();
}
async function sendChatMessage(e) { e.preventDefault();const input=$('#chat-form [name=message]');const message=input.value.trim();if(!message)return;const {error}=await state.client.from('live_chat_messages').insert({session_id:state.liveSession.id,user_id:state.session.user.id,message});if(error)return showError(error);input.value=''; }
async function stopLiveRoom() {
  if(state.chatChannel){await state.client.removeChannel(state.chatChannel);state.chatChannel=null;}
  if(state.liveRoom){state.leavingRoom=true;try{await state.liveRoom.disconnect();}catch{}state.liveRoom=null;state.leavingRoom=false;}
  if(state.attendanceId){await state.client.from('live_attendance').update({left_at:new Date().toISOString()}).eq('id',state.attendanceId);state.attendanceId=null;}
  state.liveSession=null;
  if(state.session) await navigate('classes');
}

async function renderLearnerTracking() {
  if(!canTeach()) return toast('Accès réservé aux formateurs.','error');
  const {data:courses,error}=await state.client.from('courses').select('id,title,teacher_id').order('title');if(error)throw error;
  const visible=(courses||[]).filter(c=>roleForUi()!=='teacher'||c.teacher_id===state.session.user.id);
  const ids=visible.map(c=>c.id);const courseIds=ids.length?ids:['00000000-0000-0000-0000-000000000000'];
  const {data:enrolls,error:ee}=await state.client.from('enrollments').select('id,course_id,student_id,status,enrolled_at').in('course_id',courseIds).order('enrolled_at',{ascending:false}).limit(500);if(ee)throw ee;
  const [{data:lessons,error:le},{data:progress,error:pe}]=await Promise.all([
    state.client.from('lessons').select('id,course_id').in('course_id',courseIds).eq('is_published',true).limit(2000),
    state.client.from('lesson_progress').select('lesson_id,student_id,completed').limit(5000)
  ]);if(le)throw le;if(pe)throw pe;
  const lessonCourse=Object.fromEntries((lessons||[]).map(l=>[l.id,l.course_id]));
  const totals=Object.fromEntries(ids.map(id=>[id,0]));for(const l of lessons||[])totals[l.course_id]=(totals[l.course_id]||0)+1;
  const done={};for(const p of progress||[]){const c=lessonCourse[p.lesson_id];if(c&&p.completed){const key=`${p.student_id}:${c}`;done[key]=(done[key]||0)+1;}}
  const userIds=[...new Set((enrolls||[]).map(e=>e.student_id))];let profiles=[];if(userIds.length){const r=await state.client.from('profiles').select('id,display_name,email').in('id',userIds);if(r.error)throw r.error;profiles=r.data;}
  const map=Object.fromEntries(profiles.map(p=>[p.id,p]));
  const rows=(enrolls||[]).map(e=>{const total=totals[e.course_id]||0,completed=Math.min(done[`${e.student_id}:${e.course_id}`]||0,total),percent=total?Math.round(completed/total*100):0;const pending=e.status==='pending';return `<tr><td><strong>${escapeHtml(map[e.student_id]?.display_name||'Apprenant')}</strong><br><small>${escapeHtml(map[e.student_id]?.email||'')}</small></td><td>${escapeHtml(visible.find(c=>c.id===e.course_id)?.title||'Formation')}</td><td><span class="pill ${e.status==='completed'||e.status==='active'?'green':e.status==='pending'?'orange':'purple'}">${e.status==='completed'?'Terminé':e.status==='active'?'Approuvé':e.status==='pending'?'En attente':e.status==='rejected'?'Refusé':'Annulé'}</span></td><td>${pending?'—':`<strong>${completed}/${total}</strong><div class="progress"><span style="width:${percent}%"></span></div><small>${percent}% des leçons</small>`}</td><td>${fmtDate(e.enrolled_at,{dateStyle:'medium'})}</td><td>${pending?`<div class="actions"><button class="small-btn" data-review-enrollment="${e.id}" data-decision="approve">Approuver</button><button class="small-btn reject" data-review-enrollment="${e.id}" data-decision="reject">Refuser</button></div>`:'—'}</td></tr>`;}).join('');
  $('#page-content').innerHTML=`<div class="welcome-row"><div><div class="eyebrow">ESPACE FORMATEUR</div><h3>Suivi des apprenants</h3><p>Les nouvelles demandes restent verrouillées jusqu’à validation.</p></div></div><section class="panel"><div class="table-wrap"><table class="data-table"><thead><tr><th>Apprenant</th><th>Formation</th><th>État</th><th>Progression</th><th>Inscription</th><th>Validation</th></tr></thead><tbody>${rows||'<tr><td colspan="6">Aucune inscription.</td></tr>'}</tbody></table></div></section>`;
  $$('[data-review-enrollment]').forEach(b=>b.addEventListener('click',()=>reviewEnrollment(b.dataset.reviewEnrollment,b.dataset.decision)));
}
async function reviewEnrollment(id,decision){
  const reason=prompt(decision==='approve'?'Motif ou note d’approbation (3 caractères minimum) :':'Motif du refus (3 caractères minimum) :');
  if(!reason||reason.trim().length<3)return;
  const {data,error}=await state.client.rpc('review_course_enrollment',{p_enrollment_id:id,p_decision:decision,p_reason:reason.trim()});
  if(error)return showError(error,'Impossible de traiter cette demande.');
  toast(decision==='approve'?'Inscription approuvée : le contenu est maintenant accessible.':'Inscription refusée.','success');
  await renderLearnerTracking();
}

async function renderForum(){
  if(state.communityChannel){await state.client.removeChannel(state.communityChannel);state.communityChannel=null;}
  const {data:posts,error}=await state.client.from('community_posts').select('id,author_id,title,body,category,created_at').order('created_at',{ascending:false}).limit(60);if(error)throw error;
  const postIds=(posts||[]).map(p=>p.id);let replies=[];if(postIds.length){const r=await state.client.from('community_replies').select('id,post_id,author_id,body,created_at').in('post_id',postIds).order('created_at');if(r.error)throw r.error;replies=r.data||[];}
  const memberIds=[...new Set([...(posts||[]).map(p=>p.author_id),...replies.map(r=>r.author_id)])];let members=[];if(memberIds.length){const r=await state.client.from('community_members').select('id,display_name,role').in('id',memberIds);if(r.error)throw r.error;members=r.data||[];}
  const names=Object.fromEntries(members.map(m=>[m.id,m.display_name]));
  $('#page-content').innerHTML=`<div class="welcome-row"><div><div class="eyebrow">COMMUNAUTÉ KALYTRON</div><h3>Forum d’entraide</h3><p>Pose des questions, partage des ressources et aide les autres apprenants.</p></div><button class="primary-btn" id="new-forum-post">+ Nouveau sujet</button></div><section class="panel">${posts?.length?posts.map(p=>`<article class="community-post"><div class="post-meta"><strong>${escapeHtml(names[p.author_id]||'Membre')}</strong><span class="pill">${escapeHtml(p.category)}</span><small>${fmtDate(p.created_at)}</small></div><h3>${escapeHtml(p.title)}</h3><p>${escapeHtml(p.body).replace(/\n/g,'<br>')}</p><div class="post-footer"><span>${replies.filter(r=>r.post_id===p.id).length} réponse(s)</span><button class="small-btn" data-reply-post="${p.id}" data-post-title="${escapeHtml(p.title)}">Répondre</button></div>${replies.filter(r=>r.post_id===p.id).map(r=>`<div class="community-reply"><strong>${escapeHtml(names[r.author_id]||'Membre')}</strong><p>${escapeHtml(r.body)}</p><small>${fmtDate(r.created_at)}</small></div>`).join('')}</article>`).join(''):'<div class="empty-state"><strong>Le forum commence ici.</strong>Publie le premier sujet de discussion.</div>'}</section>`;
  $('#new-forum-post').addEventListener('click',()=>openModal('Nouveau sujet',`<form id="forum-post-form"><div class="field"><label>Titre</label><input name="title" maxlength="180" required></div><div class="field"><label>Catégorie</label><select name="category"><option>Général</option><option>Questions de cours</option><option>Informatique</option><option>Entraide</option><option>Ressources</option></select></div><div class="field"><label>Message</label><textarea name="body" rows="6" maxlength="12000" required></textarea></div><div class="modal-actions"><button type="button" class="secondary-btn" data-close-modal>Annuler</button><button class="primary-btn">Publier le sujet</button></div></form>`));
  $('#forum-post-form')?.addEventListener('submit',async e=>{e.preventDefault();const f=Object.fromEntries(new FormData(e.currentTarget));const {error}=await state.client.from('community_posts').insert({author_id:state.session.user.id,title:f.title,body:f.body,category:f.category});if(error)return showError(error);closeModal();toast('Sujet publié.','success');await renderForum();});
  $$('[data-reply-post]').forEach(b=>b.addEventListener('click',()=>{const id=b.dataset.replyPost;openModal('Répondre au sujet',`<form id="forum-reply-form"><p class="muted">${escapeHtml(b.dataset.postTitle)}</p><div class="field"><label>Ta réponse</label><textarea name="body" rows="5" maxlength="6000" required></textarea></div><div class="modal-actions"><button type="button" class="secondary-btn" data-close-modal>Annuler</button><button class="primary-btn">Envoyer</button></div></form>`);$('#forum-reply-form').addEventListener('submit',async e=>{e.preventDefault();const body=new FormData(e.currentTarget).get('body');const {error}=await state.client.from('community_replies').insert({post_id:id,author_id:state.session.user.id,body});if(error)return showError(error);closeModal();await renderForum();});}));
  state.communityChannel=state.client.channel('community-forum-refresh').on('postgres_changes',{event:'*',schema:'public',table:'community_posts'},()=>{if(state.page==='forum')renderForum().catch(showError);}).on('postgres_changes',{event:'INSERT',schema:'public',table:'community_replies'},()=>{if(state.page==='forum')renderForum().catch(showError);}).subscribe();
}
async function renderGeneralChat(){
  if(state.communityChannel){await state.client.removeChannel(state.communityChannel);state.communityChannel=null;}
  const {data:messages,error}=await state.client.from('community_messages').select('id,user_id,message,created_at').order('created_at',{ascending:false}).limit(100);if(error)throw error;
  const ids=[...new Set((messages||[]).map(m=>m.user_id))];let members=[];if(ids.length){const r=await state.client.from('community_members').select('id,display_name,role').in('id',ids);if(r.error)throw r.error;members=r.data||[];}
  const names=Object.fromEntries(members.map(m=>[m.id,m.display_name]));
  $('#page-content').innerHTML=`<div class="welcome-row"><div><div class="eyebrow">ESPACE COMMUN</div><h3>Chat général</h3><p>Discussion ouverte entre les membres connectés de KALYTRON Learning.</p></div></div><section class="panel general-chat-panel"><div id="general-chat-messages" class="general-chat-messages">${[...(messages||[])].reverse().map(m=>`<div class="chat-item"><strong>${escapeHtml(names[m.user_id]||(m.user_id===state.session.user.id?state.profile.display_name:'Membre'))}</strong><p>${escapeHtml(m.message)}</p><small>${fmtDate(m.created_at)}</small></div>`).join('')}</div><form id="general-chat-form" class="chat-form"><input name="message" maxlength="2000" placeholder="Écris un message à la communauté…" required><button class="primary-btn">Envoyer</button></form></section>`;
  const box=$('#general-chat-messages');box.scrollTop=box.scrollHeight;
  $('#general-chat-form').addEventListener('submit',async e=>{e.preventDefault();const input=e.currentTarget.elements.message,msg=input.value.trim();if(!msg)return;const {error}=await state.client.from('community_messages').insert({user_id:state.session.user.id,message:msg});if(error)return showError(error);input.value='';});
  state.communityChannel=state.client.channel('community-general-chat').on('postgres_changes',{event:'INSERT',schema:'public',table:'community_messages'},async payload=>{if(state.page!=='chat-general')return;let name='Membre';if(payload.new.user_id===state.session.user.id)name=state.profile.display_name;else{const {data}=await state.client.from('community_members').select('display_name').eq('id',payload.new.user_id).maybeSingle();name=data?.display_name||name;}const el=$('#general-chat-messages');if(!el)return;const row=document.createElement('div');row.className='chat-item';row.innerHTML=`<strong>${escapeHtml(name)}</strong><p>${escapeHtml(payload.new.message)}</p><small>${fmtDate(payload.new.created_at)}</small>`;el.append(row);el.scrollTop=el.scrollHeight;}).subscribe();
}
function base64ToBytes(value){const s=value.replace(/-/g,'+').replace(/_/g,'/');const raw=atob(s+'='.repeat((4-s.length%4)%4));return Uint8Array.from(raw,c=>c.charCodeAt(0));}
async function enablePushNotifications(){
  if(!('serviceWorker' in navigator)||!('PushManager' in window))return toast('Les notifications Push ne sont pas prises en charge par ce navigateur.','error');
  if(!cfg.VAPID_PUBLIC_KEY)return toast('La clé publique Push est absente de public/config.js.','error');
  const permission=await Notification.requestPermission();if(permission!=='granted')return toast('Autorise les notifications dans ton navigateur pour continuer.','error');
  try{const registration=await navigator.serviceWorker.register('/sw.js');const ready=await navigator.serviceWorker.ready;let sub=await ready.pushManager.getSubscription();if(!sub)sub=await ready.pushManager.subscribe({userVisibleOnly:true,applicationServerKey:base64ToBytes(cfg.VAPID_PUBLIC_KEY)});const data=sub.toJSON();const existing=await state.client.from('push_subscriptions').select('id').eq('endpoint',data.endpoint).maybeSingle();if(existing.error)throw existing.error;if(!existing.data){const {error}=await state.client.from('push_subscriptions').insert({user_id:state.session.user.id,endpoint:data.endpoint,p256dh:data.keys.p256dh,auth:data.keys.auth});if(error)throw error;}toast('Notifications Push activées sur cet appareil.','success');}
  catch(error){showError(error,'Impossible d’activer les notifications Push.');}
}

async function renderNotifications() {
  const {data,error}=await state.client.from('notifications').select('*').eq('user_id',state.session.user.id).order('created_at',{ascending:false}).limit(100);if(error)throw error;
  $('#page-content').innerHTML=`<div class="welcome-row"><div><div class="eyebrow">CENTRE DE NOTIFICATIONS</div><h3>Actualités et rappels</h3><p>Toutes les informations importantes de ton espace.</p></div><div class="actions"><button id="enable-push" class="secondary-btn">Activer les notifications push</button><button id="mark-all-read" class="secondary-btn">Tout marquer comme lu</button></div></div><section class="panel">${data?.length?data.map(n=>`<div class="notification-row"><div class="lesson-number">${n.read_at?'✓':'♢'}</div><div class="lesson-info"><strong>${escapeHtml(n.title)}</strong><small>${escapeHtml(n.body)} · ${fmtDate(n.created_at)}</small></div>${!n.read_at?`<button class="small-btn" data-read-notification="${n.id}">Lu</button>`:''}</div>`).join(''):'<div class="empty-state">Tu es à jour. Aucune notification.</div>'}</section>`;
  $('#enable-push')?.addEventListener('click',enablePushNotifications);
  $('#mark-all-read').addEventListener('click',async()=>{const {error}=await state.client.from('notifications').update({read_at:new Date().toISOString()}).eq('user_id',state.session.user.id).is('read_at',null);if(error)return showError(error);await renderNotifications();await refreshNotificationCount();});
  $$('[data-read-notification]').forEach(b=>b.addEventListener('click',async()=>{const {error}=await state.client.from('notifications').update({read_at:new Date().toISOString()}).eq('id',b.dataset.readNotification);if(error)return showError(error);await renderNotifications();await refreshNotificationCount();}));
}
async function refreshNotificationCount() { const {count,error}=await state.client.from('notifications').select('id',{count:'exact',head:true}).eq('user_id',state.session.user.id).is('read_at',null);if(error)return;const n=$('#notification-count');n.textContent=count||0;n.classList.toggle('hidden',!count); }

async function renderUsers() {
  if(!isManager())return toast('Accès refusé.','error');
  const {data,error}=await state.client.from('profiles').select('id,email,display_name,role,account_status,moderation_reason,created_at').order('created_at',{ascending:false}).limit(300);if(error)throw error;
  let teacherRequests=[];
  if(roleForUi()==='admin') { const r=await state.client.from('role_requests').select('id,user_id,requested_role,message,created_at').eq('status','pending').eq('requested_role','teacher').order('created_at').limit(100);if(r.error)throw r.error;teacherRequests=r.data||[]; }
  let requestPeople={};
  if(teacherRequests.length){const ids=[...new Set(teacherRequests.map(r=>r.user_id))];const p=await state.client.from('profiles').select('id,display_name,email').in('id',ids);if(p.error)throw p.error;requestPeople=Object.fromEntries((p.data||[]).map(x=>[x.id,x]));}
  $('#page-content').innerHTML=`<div class="welcome-row"><div><div class="eyebrow">ADMINISTRATION</div><h3>Gestion des utilisateurs</h3><p>Consulte les comptes de la plateforme. Les changements de rôles sont contrôlés côté serveur.</p></div></div>${roleForUi()==='admin'?`<section class="panel"><div class="panel-head"><div><h3>Demandes de rôle formateur</h3><p>Un administrateur peut traiter les demandes formateur. Les rôles administrateur et propriétaire restent réservés au propriétaire.</p></div></div><div class="table-wrap"><table class="data-table"><thead><tr><th>Demandeur</th><th>Message</th><th>Date</th><th>Décision</th></tr></thead><tbody>${teacherRequests.length?teacherRequests.map(r=>`<tr><td>${escapeHtml(requestPeople[r.user_id]?.display_name||'Utilisateur')}<br><small>${escapeHtml(requestPeople[r.user_id]?.email||'')}</small></td><td>${escapeHtml(r.message||'—')}</td><td>${fmtDate(r.created_at)}</td><td class="actions"><button class="small-btn" data-review-request="${r.id}" data-decision="approve">Approuver</button><button class="small-btn reject" data-review-request="${r.id}" data-decision="reject">Refuser</button></td></tr>`).join(''):'<tr><td colspan="4">Aucune demande en attente.</td></tr>'}</tbody></table></div></section>`:''}<div class="toolbar"><input id="user-search" class="search-input" placeholder="Rechercher un nom ou e-mail…"><select id="role-filter" class="search-input"><option value="">Tous les rôles</option><option value="student">Apprenants</option><option value="teacher">Formateurs</option><option value="admin">Administrateurs</option><option value="owner">Propriétaires</option></select></div><section class="panel"><div class="table-wrap"><table class="data-table"><thead><tr><th>Utilisateur</th><th>E-mail</th><th>Rôle</th><th>Inscription</th>${roleForUi()==='owner'?'<th>État</th><th>Actions propriétaire</th>':''}</tr></thead><tbody id="users-table">${(data||[]).map(userRow).join('')}</tbody></table></div></section>`;
  const apply=()=>{$$('#users-table tr').forEach(tr=>tr.classList.toggle('hidden',!(tr.textContent.toLowerCase().includes($('#user-search').value.toLowerCase())&&(!$('#role-filter').value||tr.dataset.role===$('#role-filter').value))));};$('#user-search').addEventListener('input',apply);$('#role-filter').addEventListener('change',apply);
  $$('[data-review-request]').forEach(b=>b.addEventListener('click',()=>reviewRequest(b.dataset.reviewRequest,b.dataset.decision)));
  bindRoleButtons();bindModerationButtons();
}
function userRow(u) { const self=u.id===state.session.user.id,isOwner=u.role==='owner';const status=u.account_status||'active';const action=roleForUi()==='owner'&&!self&&!isOwner?`<div class="actions"><button class="small-btn" data-set-role="${u.id}" data-current-role="${u.role}">Rôle</button><button class="small-btn" data-moderate-user="${u.id}" data-user-name="${escapeHtml(u.display_name)}" data-account-status="${status}">Sanction</button></div>`:'';return `<tr data-role="${u.role}"><td><strong>${escapeHtml(u.display_name)}</strong></td><td>${escapeHtml(u.email||'—')}</td><td><span class="pill">${roleLabels[u.role]}</span></td><td>${fmtDate(u.created_at,{dateStyle:'medium'})}</td>${roleForUi()==='owner'?`<td><span class="pill ${status==='active'?'green':'orange'}">${status==='active'?'Actif':status==='suspended'?'Suspendu':'Banni'}</span></td><td>${action||'—'}</td>`:''}</tr>`; }
async function renderGovernance() {
  if(roleForUi()!=='owner')return toast('Espace réservé au propriétaire.','error');
  const [{data:summary,error:sError},{data:requests,error:rError},{data:users,error:uError},{data:audit,error:aError},{data:moderation,error:mError}]=await Promise.all([
    state.client.rpc('owner_governance_summary'),
    state.client.from('role_requests').select('id,user_id,requested_role,message,status,created_at').eq('status','pending').order('created_at',{ascending:true}).limit(100),
    state.client.from('profiles').select('id,email,display_name,role,account_status,moderation_reason,created_at').order('created_at',{ascending:false}).limit(300),
    state.client.from('owner_audit_log').select('*').order('created_at',{ascending:false}).limit(30),
    state.client.from('moderation_logs').select('*').order('created_at',{ascending:false}).limit(50)
  ]);
  if(sError)throw sError;if(rError)throw rError;if(uError)throw uError;if(aError)throw aError;if(mError)throw mError;
  const ids=[...new Set([...(requests||[]).map(r=>r.user_id),...(audit||[]).flatMap(a=>[a.actor_id,a.target_user_id]).filter(Boolean)])];let people=[];if(ids.length){const {data,error}=await state.client.from('profiles').select('id,display_name,email,role').in('id',ids);if(error)throw error;people=data;}
  const pmap=Object.fromEntries((people||[]).map(p=>[p.id,p]));
  $('#page-content').innerHTML=`<div class="welcome-row"><div><div class="eyebrow">CONTRÔLE TOTAL DE LA PLATEFORME</div><h3>Centre propriétaire</h3><p>Décisions sensibles, rôles et traçabilité des opérations.</p></div><span class="pill green">Propriétaire authentifié</span></div>
    <div class="stats-grid"><div class="stat-card"><div class="stat-top">Utilisateurs</div><div class="stat-value">${summary.users}</div></div><div class="stat-card"><div class="stat-top">Formateurs</div><div class="stat-value">${summary.teachers}</div></div><div class="stat-card"><div class="stat-top">Administrateurs</div><div class="stat-value">${summary.admins}</div></div><div class="stat-card"><div class="stat-top">Demandes en attente</div><div class="stat-value">${summary.pending_role_requests}</div></div></div>
    <section class="panel"><div class="panel-head"><div><h3>Demandes de rôle à examiner</h3><p>Le rôle administrateur est réservé à une validation explicite du propriétaire.</p></div></div><div class="table-wrap"><table class="data-table"><thead><tr><th>Demandeur</th><th>Rôle demandé</th><th>Message</th><th>Reçue le</th><th>Décision</th></tr></thead><tbody>${requests?.length?requests.map(r=>`<tr><td><strong>${escapeHtml(pmap[r.user_id]?.display_name||'Utilisateur')}</strong><br><small>${escapeHtml(pmap[r.user_id]?.email||'')}</small></td><td>${roleLabels[r.requested_role]}</td><td>${escapeHtml(r.message||'—')}</td><td>${fmtDate(r.created_at)}</td><td class="actions"><button class="small-btn" data-review-request="${r.id}" data-decision="approve">Approuver</button><button class="small-btn reject" data-review-request="${r.id}" data-decision="reject">Refuser</button></td></tr>`).join(''):'<tr><td colspan="5">Aucune demande en attente.</td></tr>'}</tbody></table></div></section>
    <section class="panel"><div class="panel-head"><div><h3>Gestion directe des rôles</h3><p>Chaque opération demande un motif et est inscrite dans le journal d’audit.</p></div><button class="small-btn" data-page="utilisateurs">Tous les utilisateurs →</button></div><div class="table-wrap"><table class="data-table"><thead><tr><th>Compte</th><th>E-mail</th><th>Rôle actuel</th><th>Créé</th><th>État</th><th>Action</th></tr></thead><tbody>${users?.slice(0,20).map(userRow).join('')||''}</tbody></table></div></section>
    <section class="panel"><div class="panel-head"><div><h3>Journal des décisions</h3><p>Historique des changements de rôles et décisions propriétaires.</p></div></div><div class="table-wrap"><table class="data-table"><thead><tr><th>Action</th><th>Utilisateur concerné</th><th>Ancien → nouveau rôle</th><th>Motif</th><th>Date</th></tr></thead><tbody>${audit?.length?audit.map(a=>`<tr><td>${escapeHtml(a.action)}</td><td>${escapeHtml(pmap[a.target_user_id]?.display_name||'—')}</td><td>${escapeHtml(a.old_role||'—')} → ${escapeHtml(a.new_role||'—')}</td><td>${escapeHtml(a.reason)}</td><td>${fmtDate(a.created_at)}</td></tr>`).join(''):'<tr><td colspan="5">Aucun événement.</td></tr>'}</tbody></table></div></section>
    <section class="panel"><div class="panel-head"><div><h3>Journal des sanctions</h3><p>Suspensions, bannissements, levées de sanction et suppressions de comptes.</p></div></div><div class="table-wrap"><table class="data-table"><thead><tr><th>Action</th><th>Compte concerné</th><th>E-mail mémorisé</th><th>Durée</th><th>Motif</th><th>Date</th></tr></thead><tbody>${moderation?.length?moderation.map(m=>`<tr><td>${escapeHtml(m.action)}</td><td>${escapeHtml(m.target_label||m.target_user_id||'Compte supprimé')}</td><td>${escapeHtml(m.target_email||'—')}</td><td>${m.duration_hours?`${m.duration_hours} h`:'—'}</td><td>${escapeHtml(m.reason)}</td><td>${fmtDate(m.created_at)}</td></tr>`).join(''):'<tr><td colspan="6">Aucune sanction enregistrée.</td></tr>'}</tbody></table></div></section>`;
  $$('[data-review-request]').forEach(b=>b.addEventListener('click',()=>reviewRequest(b.dataset.reviewRequest,b.dataset.decision)));
  bindRoleButtons();bindModerationButtons();
}
async function reviewRequest(id,decision) { const reason=prompt(decision==='approve'?'Motif de l’approbation (obligatoire) :':'Motif du refus (obligatoire) :');if(!reason||reason.trim().length<3)return;const {data,error}=await state.client.rpc('review_role_request',{p_request_id:id,p_decision:decision,p_reason:reason.trim()});if(error)return showError(error);toast(decision==='approve'?'Demande approuvée.':'Demande refusée.','success');if(roleForUi()==='owner')await renderGovernance();else await renderUsers(); }
function bindRoleButtons() {
  $$('[data-set-role]').forEach(b=>b.addEventListener('click',()=>{
    if(roleForUi()!=='owner')return toast('Seul le propriétaire peut effectuer cette opération.','error');
    const id=b.dataset.setRole, current=b.dataset.currentRole;
    openModal('Modifier les privilèges',`<form id="role-change-form"><p class="muted tiny">Le nouveau rôle sera appliqué immédiatement. L’opération sera ajoutée au journal propriétaire.</p><div class="field"><label>Nouveau rôle</label><select name="role"><option value="student" ${current==='student'?'selected':''}>Apprenant</option><option value="teacher" ${current==='teacher'?'selected':''}>Formateur</option><option value="admin" ${current==='admin'?'selected':''}>Administrateur</option><option value="owner" ${current==='owner'?'selected':''}>Propriétaire</option></select></div><div class="field"><label>Motif obligatoire (5 caractères minimum)</label><textarea name="reason" required minlength="5" placeholder="Explique la raison du changement…"></textarea></div><div class="modal-actions"><button type="button" class="secondary-btn" data-close-modal>Annuler</button><button class="primary-btn">Confirmer le changement</button></div></form>`);
    $('#role-change-form').addEventListener('submit',async e=>{e.preventDefault();const form=new FormData(e.currentTarget);const role=form.get('role'),reason=String(form.get('reason')||'').trim();if(reason.length<5)return toast('Le motif doit contenir au moins 5 caractères.','error');const {error}=await state.client.rpc('owner_set_user_role',{p_user_id:id,p_new_role:role,p_reason:reason});if(error)return showError(error);closeModal();toast('Rôle mis à jour.','success');if(id===state.session.user.id){await loadProfile();await showApp();}else await (state.page==='gouvernance'?renderGovernance():renderUsers());});
  }));
}
function bindModerationButtons(){
  $$('[data-moderate-user]').forEach(b=>b.addEventListener('click',()=>{
    const id=b.dataset.moderateUser,name=b.dataset.userName,status=b.dataset.accountStatus;
    openModal('Sanctionner un compte',`<form id="moderation-form"><p class="muted">Compte concerné : <strong>${escapeHtml(name)}</strong></p><div class="field"><label>Action</label><select name="action"><option value="suspend">Suspendre temporairement</option><option value="ban">Bannir définitivement</option>${status!=='active'?'<option value="unban">Lever la sanction</option>':''}<option value="delete">Supprimer définitivement le compte</option></select></div><div class="field" id="suspension-duration"><label>Durée de suspension (heures)</label><input name="durationHours" type="number" min="1" max="8760" value="24"></div><div class="field"><label>Motif obligatoire</label><textarea name="reason" minlength="5" required placeholder="Explique la raison de cette décision…"></textarea></div><p class="muted tiny">La suppression est irréversible. Les sanctions bloquent aussi l’authentification du compte.</p><div class="modal-actions"><button type="button" class="secondary-btn" data-close-modal>Annuler</button><button class="primary-btn">Confirmer l’action</button></div></form>`);
    const form=$('#moderation-form'),action=form.elements.action,duration=$('#suspension-duration');action.addEventListener('change',()=>duration.classList.toggle('hidden',action.value!=='suspend'));
    form.addEventListener('submit',async e=>{e.preventDefault();const fd=new FormData(form),reason=String(fd.get('reason')||'').trim(),choice=fd.get('action');if(reason.length<5)return toast('Le motif doit contenir au moins cinq caractères.','error');if(choice==='delete'&&!confirm(`Supprimer définitivement le compte de ${name} ? Cette action ne peut pas être annulée.`))return;const {data:{session}}=await state.client.auth.getSession();let response;try{response=await fetch(`${String(cfg.API_BASE_URL||'').replace(/\/$/,'')}/api/admin/users`,{method:'POST',headers:{'content-type':'application/json',authorization:`Bearer ${session.access_token}`},body:JSON.stringify({userId:id,action:choice,reason,durationHours:Number(fd.get('durationHours'))||24})});}catch(err){return toast(`Worker injoignable : ${err.message}`,'error');}const raw=await response.text();let result;try{result=JSON.parse(raw);}catch{return toast(`Réponse invalide du Worker (HTTP ${response.status}).`,'error');}if(!response.ok)return toast(result.error||'Action non exécutée.','error');closeModal();toast(choice==='delete'?'Compte supprimé. Les contenus associés ont été transférés au propriétaire.':choice==='unban'?'Sanction levée.':choice==='suspend'?'Compte suspendu.':'Compte banni.','success');await renderUsers();});
  }));
}

async function askTeacherRole() { const message=prompt('Explique brièvement pourquoi tu souhaites devenir formateur :')||'';if(message.trim().length<5)return toast('Ajoute un message de quelques mots.','error');const {error}=await state.client.rpc('request_role_change',{p_requested_role:'teacher',p_message:message.trim()});if(error)return showError(error);toast('Demande de rôle formateur envoyée.','success'); }

async function loadAnnouncements(courseId) {
  const {data,error}=await state.client.from('announcements').select('*').eq('course_id',courseId).order('created_at',{ascending:false}).limit(30);
  if(error){$('#announcement-list').textContent='Annonces indisponibles.';return;}
  $('#announcement-list').innerHTML=data?.length?data.map(a=>`<div class="notification-row"><div class="lesson-number">!</div><div class="lesson-info"><strong>${escapeHtml(a.title)}</strong><small>${escapeHtml(a.body)} · ${fmtDate(a.created_at)}</small></div></div>`).join(''):'<p class="muted tiny">Aucune annonce pour cette formation.</p>';
}
async function showAnnouncementModal(courseId) {
  openModal('Publier une annonce',`<form id="announcement-form"><div class="field"><label>Titre</label><input name="title" required maxlength="180"></div><div class="field"><label>Message</label><textarea name="body" required maxlength="5000"></textarea></div><div class="modal-actions"><button type="button" class="secondary-btn" data-close-modal>Annuler</button><button class="primary-btn">Publier</button></div></form>`);
  $('#announcement-form').addEventListener('submit',async e=>{e.preventDefault();const f=Object.fromEntries(new FormData(e.currentTarget));const {error}=await state.client.from('announcements').insert({course_id:courseId,author_id:state.session.user.id,title:f.title,body:f.body});if(error)return showError(error);closeModal();toast('Annonce publiée et notifications envoyées aux inscrits.','success');await loadAnnouncements(courseId);});
}

function openModal(title,body) { $('#modal-root').innerHTML=`<div class="modal-backdrop"><section class="modal"><div class="modal-head"><h3>${escapeHtml(title)}</h3><button class="modal-close" data-close-modal>×</button></div>${body}</section></div>`;$$('[data-close-modal]').forEach(b=>b.addEventListener('click',closeModal));$('.modal-backdrop')?.addEventListener('click',e=>{if(e.target.classList.contains('modal-backdrop'))closeModal();}); }
function closeModal() { $('#modal-root').innerHTML=''; }

// Global, delegated navigation for sidebar buttons and contextual actions.
document.addEventListener('click',async e=>{
  const page=e.target.closest('[data-page]')?.dataset.page;if(page){e.preventDefault();return navigate(page);}
  const course=e.target.closest('[data-open-course]')?.dataset.openCourse;if(course){state.currentCourse=course;return navigate('detail',{courseId:course});}
  const lesson=e.target.closest('[data-open-lesson]');if(lesson)return openLesson(lesson.dataset.openLesson,lesson.dataset.courseId);
  if(e.target.closest('#logout-btn'))return logout();
  if(e.target.closest('#mobile-menu'))return $('#sidebar').classList.toggle('open');
});
$$('[data-auth-mode]').forEach(b=>b.addEventListener('click',()=>setAuthMode(b.dataset.authMode)));

async function boot() {
  if(!initClient())return;
  const {data:{session}}=await state.client.auth.getSession();
  state.session=session;
  state.client.auth.onAuthStateChange(async(event,sessionNow)=>{
    if(event==='SIGNED_OUT'){state.session=null;state.profile=null;showAuth();return;}
    if(sessionNow&&(!state.profile||state.profile.id!==sessionNow.user.id)){state.session=sessionNow;try{await loadProfile();await showApp();}catch(error){showError(error);}}
  });
  if(session){try{await loadProfile();await showApp();}catch(error){showError(error);showAuth();}}
  else showAuth();
}
boot();
