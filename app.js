const SUPABASE_URL = "https://apndyvfcdxgnoufvjbie.supabase.co";
const SUPABASE_ANON_KEY = "sb_publishable_Y9XZ_PFxYuMdxKsTEnFkag_rNasUvj-";
const CONFIGURED = !SUPABASE_URL.includes("YOUR_") && !SUPABASE_ANON_KEY.includes("YOUR_");
const supabase = CONFIGURED && window.supabase ? window.supabase.createClient(SUPABASE_URL, SUPABASE_ANON_KEY) : null;
let currentUser = null, currentProfile = null, allCourses = [], enrolledIds = [], liveRoom = null;
let authMode = "login";

const $ = (id) => document.getElementById(id);
const escapeHtml = (s="") => String(s).replace(/[&<>"']/g, c => ({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));
const toast = (message) => { const el=$("toast"); el.textContent=message; el.classList.add("show"); setTimeout(()=>el.classList.remove("show"),2800); };
const isAdmin = () => ["admin", "owner"].includes(currentProfile?.role);
const isOwner = () => currentProfile?.role === "owner";
const isStaff = () => ["admin", "owner", "teacher"].includes(currentProfile?.role);
const roleLabel = (role) => ({ owner: "Propriétaire", admin: "Administrateur", teacher: "Formateur", student: "Apprenant" }[role] || "Profil non configuré");

function showView(view) {
  if (view === "admin" && !isAdmin()) { toast("Accès réservé à l’administration."); return; }
  if (view === "manage" && !isStaff()) { toast("Accès réservé aux formateurs et au personnel administratif."); return; }
  if (["my-courses", "classroom", "notifications"].includes(view) && !currentUser) { openAuth(); return; }
  document.querySelectorAll("[id^='view-']").forEach(el=>el.classList.add("hidden"));
  $(`view-${view}`)?.classList.remove("hidden");
  document.querySelectorAll(".nav-item").forEach(el=>el.classList.toggle("active",el.dataset.view===view));
  const labels={home:"Vue d'ensemble",catalog:"Formations","my-courses":"Mes apprentissages",classroom:"Classe virtuelle",manage:"Gestion des cours",course:"Cours",admin:"Administration",notifications:"Notifications"};
  $("page-label").textContent=labels[view]||"Espace";
  $("sidebar").classList.remove("open");
  if(view==="catalog") renderCatalog();
  if(view==="my-courses") renderEnrolled();
  if(view==="manage") renderManaged();
  window.KL?.onView?.(view);
}
function openAuth(mode="login") {
  authMode=mode;
  $("auth-title").textContent=mode==="login"?"Bienvenue.":"Créer ton compte.";
  $("auth-subtitle").textContent=mode==="login"?"Connecte-toi pour accéder à ton parcours.":"Rejoins KALYTRON Learning et commence à apprendre.";
  $("auth-submit").textContent=mode==="login"?"Se connecter":"Créer mon compte";
  $("auth-switch-text").textContent=mode==="login"?"Pas encore de compte ?":"Déjà inscrit ?";
  $("auth-switch").textContent=mode==="login"?"Créer un compte":"Se connecter";
  document.querySelectorAll(".name-field").forEach(el=>el.classList.toggle("hidden",mode==="login"));
  $("auth-message").textContent="";
  $("auth-modal").classList.remove("hidden");
}
function updateUserUI() {
  const name=currentProfile?.full_name || currentUser?.user_metadata?.full_name || currentUser?.email || "Visiteur";
  $("profile-mini").innerHTML=`<div class="avatar">${escapeHtml(name.slice(0,1).toUpperCase())}</div><div><strong>${escapeHtml(name)}</strong><small>${currentUser?roleLabel(currentProfile?.role):"Non connecté"}</small></div>`;
  $("auth-open").textContent=currentUser?"Se déconnecter":"Se connecter";
  document.querySelectorAll(".teacher-only").forEach(el=>el.classList.toggle("hidden",!isStaff()));
  $("welcome-title").innerHTML=currentUser?`Heureux de te revoir,<br><em>${escapeHtml(name.split(" ")[0])}.</em>`:"Construis tes compétences.<br><em>À ton rythme.</em>";
  $("stat-enrolled").textContent=currentUser?enrolledIds.length:"—";
  document.querySelectorAll(".admin-only").forEach(el=>el.classList.toggle("hidden",!isAdmin()));
  document.querySelectorAll(".owner-only").forEach(el=>el.classList.toggle("hidden",!isOwner()));
  document.querySelectorAll(".auth-only").forEach(el=>el.classList.toggle("hidden",!currentUser));
  window.dispatchEvent(new Event("kl:profile"));
}
async function loadProfile() {
  if(!currentUser){currentProfile=null;enrolledIds=[];updateUserUI();return;}
  const {data,error}=await supabase.from("profiles").select("id,full_name,role").eq("id",currentUser.id).maybeSingle();
  if(error){
    console.error("Chargement du profil Supabase impossible :", error);
    currentProfile=null; enrolledIds=[]; updateUserUI();
    toast("Ton profil ne peut pas être chargé. Vérifie les politiques Supabase et le schéma.");
    return;
  }
  currentProfile=data||null;
  if(!currentProfile) toast("Profil absent : le déclencheur de création des profils doit être vérifié dans Supabase.");
  const {data:rows,error:enrollmentError}=await supabase.from("enrollments").select("course_id").eq("user_id",currentUser.id);
  if(enrollmentError){
    console.error("Chargement des inscriptions impossible :", enrollmentError);
    enrolledIds=[]; toast("Impossible de charger tes inscriptions.");
  } else enrolledIds=(rows||[]).map(x=>x.course_id);
  updateUserUI();
}
async function loadCourses() {
  if(!supabase){allCourses=demoCourses;renderAll();return;}
  const fields = "id,title,description,category,duration,mode,published,created_at";
  const publishedRequest = supabase.from("courses").select(fields).eq("published",true).order("created_at",{ascending:false});
  const enrolledRequest = enrolledIds.length
    ? supabase.from("courses").select(fields).in("id", enrolledIds)
    : Promise.resolve({ data: [], error: null });
  const [publishedResult, enrolledResult] = await Promise.all([publishedRequest, enrolledRequest]);
  if(publishedResult.error || enrolledResult.error){
    console.error(publishedResult.error || enrolledResult.error);
    toast("Impossible de charger les formations. Vérifie le schéma Supabase.");
    allCourses=[];
  } else {
    const unique = new Map();
    [...(publishedResult.data||[]), ...(enrolledResult.data||[])].forEach(c=>unique.set(c.id,c));
    allCourses = [...unique.values()].sort((a,b)=>new Date(b.created_at)-new Date(a.created_at));
  }
  renderAll();
}
const demoCourses=[
 {id:"demo-1",title:"Les bases de l'informatique",description:"Comprendre son ordinateur, les fichiers, les outils numériques et les bonnes pratiques.",category:"Informatique",duration:"3 semaines",mode:"Hybride"},
 {id:"demo-2",title:"Programmer en langage C",description:"Découvrir les variables, conditions, boucles et fonctions à travers la pratique.",category:"Programmation",duration:"6 semaines",mode:"En ligne"},
 {id:"demo-3",title:"Maîtriser la bureautique",description:"Produire des documents, tableaux et présentations de qualité professionnelle.",category:"Bureautique",duration:"4 semaines",mode:"Présentiel"}
];
function courseCard(c,i=0, enrolled=false) {
  const themes=["","orange","blue","violet"], initials=(c.category||"KL").slice(0,2).toUpperCase();
  const alreadyEnrolled = enrolled || enrolledIds.includes(c.id);
  return `<article class="course-card"><div class="course-art ${themes[i%4]}"><span>${escapeHtml(initials)}</span></div><div class="course-body"><div class="course-meta"><span>${escapeHtml(c.category||"Formation")}</span><span>${escapeHtml(c.mode||"À définir")}</span></div><h3>${escapeHtml(c.title)}</h3><p>${escapeHtml(c.description||"Une formation pratique pour développer tes compétences.")}</p><div class="course-foot"><small>${escapeHtml(c.duration||"Durée à définir")}</small><button data-course-action="${alreadyEnrolled?"open":"enroll"}" data-course-id="${escapeHtml(c.id)}">${alreadyEnrolled?"Voir le cours":"Découvrir ↗"}</button></div></div></article>`;
}
function renderAll() {
  const publicCourses = allCourses.filter(c=>c.published !== false);
  $("stat-courses").textContent=publicCourses.length;
  $("featured-courses").innerHTML=publicCourses.length?publicCourses.slice(0,3).map(courseCard).join(""):`<div class="empty-state">Le catalogue est prêt à accueillir ses premières formations.${!supabase?" Configure Supabase pour publier les cours.":""}</div>`;
  renderCatalog();renderEnrolled();
}
function renderCatalog() {
  const q=($("course-search")?.value||"").toLowerCase(), cat=$("category-filter")?.value||"";
  const filtered=allCourses.filter(c=>c.published !== false&&(!cat||c.category===cat)&&(!q||`${c.title} ${c.description} ${c.category}`.toLowerCase().includes(q)));
  $("catalog-count").textContent=`${filtered.length} formation(s)`;
  $("catalog-courses").innerHTML=filtered.length?filtered.map(courseCard).join(""):`<div class="empty-state">Aucune formation ne correspond à cette recherche.</div>`;
}
function renderEnrolled() {
  const rows=allCourses.filter(c=>enrolledIds.includes(c.id));
  $("enrolled-courses").innerHTML=!currentUser?`<div class="empty-state">Connecte-toi pour retrouver tes formations.</div>`:rows.length?rows.map((c,i)=>courseCard(c,i,true)).join(""):`<div class="empty-state">Tu n'es inscrit à aucune formation pour le moment. Explore le catalogue pour commencer.</div>`;
}
async function renderManaged() {
  if(!isStaff()) return;
  if(window.KL?.renderManage) return window.KL.renderManage();
  const {data,error}=await supabase.from("courses").select("id,title,category,published").order("created_at",{ascending:false});
  if(error){$("managed-courses").innerHTML='<div class="empty-state">Impossible de charger les formations.</div>';return;}
  $("managed-courses").innerHTML=(data||[]).map(c=>`<div class="manage-row"><strong>${escapeHtml(c.title)}</strong><span>${escapeHtml(c.category||"")}</span><small>${c.published?"Publiée":"Brouillon"}</small></div>`).join("")||'<div class="empty-state">Aucune formation publiée.</div>';
}
async function enroll(courseId) {
  if(String(courseId).startsWith("demo-")){toast("Configure Supabase pour activer les inscriptions.");return;}
  if(!currentUser){openAuth();return;}
  const {error}=await supabase.from("enrollments").insert({course_id:courseId,user_id:currentUser.id});
  if(error){toast(error.code==="23505"?"Tu es déjà inscrit.":"Inscription impossible : "+error.message);return;}
  enrolledIds.push(courseId);updateUserUI();renderEnrolled();toast("Inscription confirmée !");
}
document.addEventListener("click",async e=>{
  const nav=e.target.closest("[data-view]");if(nav){showView(nav.dataset.view);return;}
  const go=e.target.closest("[data-go]");if(go){showView(go.dataset.go);return;}
  const action=e.target.closest("[data-course-action]");if(action){if(action.dataset.courseAction==="enroll")await enroll(action.dataset.courseId);else window.KL.openCourse(action.dataset.courseId);}
});
$("auth-open").addEventListener("click",async()=>{
  if(currentUser){await supabase.auth.signOut();toast("Tu es déconnecté.");}else openAuth();
});
$("auth-close").onclick=()=>$("auth-modal").classList.add("hidden");
$("auth-modal").addEventListener("click",e=>{if(e.target.id==="auth-modal")$("auth-modal").classList.add("hidden");});
$("auth-switch").onclick=()=>openAuth(authMode==="login"?"signup":"login");
$("auth-form").addEventListener("submit",async e=>{
  e.preventDefault();if(!supabase){$("auth-message").textContent="Ajoute d'abord l'URL et la clé publique de ton projet Supabase dans public/app.js.";return;}
  const fd=new FormData(e.currentTarget),email=fd.get("email"),password=fd.get("password"),full_name=fd.get("full_name");
  $("auth-submit").disabled=true;$("auth-message").textContent="Connexion en cours…";
  let result;
  try {
    if(authMode==="login") result=await supabase.auth.signInWithPassword({email,password});
    else result=await supabase.auth.signUp({email,password,options:{data:{full_name,requested_role:fd.get("requested_role")||""}}});
  } catch(error) {
    $("auth-message").textContent=error?.message||"Service d'authentification indisponible.";
    $("auth-submit").disabled=false; return;
  }
  $("auth-submit").disabled=false;
  if(result.error){$("auth-message").textContent=result.error.message;return;}
  if(authMode==="signup"&&!result.data.session){$("auth-message").textContent="Compte créé. Vérifie ton e-mail pour confirmer ton inscription.";return;}
  currentUser=result.data.user;await loadProfile();$("auth-modal").classList.add("hidden");await loadCourses();toast("Connexion réussie.");
});
$("course-search").addEventListener("input",renderCatalog);
$("category-filter").addEventListener("change",renderCatalog);
$("course-form").addEventListener("submit",async e=>{
  e.preventDefault();if(!isStaff())return;
  const fd=new FormData(e.currentTarget);
  if(!currentUser || !supabase){toast("Reconnecte-toi avant de publier une formation.");return;}
  const payload={title:fd.get("title"),category:fd.get("category"),description:fd.get("description"),duration:fd.get("duration"),mode:fd.get("mode"),published:true,created_by:currentUser.id};
  const {error}=await supabase.from("courses").insert(payload);
  if(error){toast("Publication impossible : "+error.message);return;}
  e.currentTarget.reset();await loadCourses();await renderManaged();toast("Formation publiée.");
});
$("mobile-menu").onclick=()=>$("sidebar").classList.toggle("open");

async function init(){
  if(!supabase){$("stat-courses").textContent="3";await loadCourses();updateUserUI();return;}
  let session=null;
  try {
    const result=await supabase.auth.getSession();
    if(result.error) throw result.error;
    session=result.data?.session||null;
  } catch(error) {
    console.error("Initialisation Auth impossible :",error);
    toast("Connexion à Supabase impossible. Vérifie ta connexion et la configuration du projet.");
  }
  currentUser=session?.user||null;
  supabase.auth.onAuthStateChange((_event,session)=>{
    currentUser=session?.user||null;
    // Ne pas lancer de requêtes Supabase dans le verrou du callback Auth.
    setTimeout(async()=>{await loadProfile();await loadCourses();},0);
  });
  await loadProfile();await loadCourses();
}
window.KL={sb:supabase,$,toast,escapeHtml,showView,isStaff,isAdmin,isOwner,get user(){return currentUser},get profile(){return currentProfile},get courses(){return allCourses},get enrolled(){return enrolledIds},reload:async()=>{await loadProfile();await loadCourses();}};
init();
