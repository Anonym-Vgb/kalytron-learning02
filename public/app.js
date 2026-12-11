const SUPABASE_URL = "https://apndyvfcdxgnoufvjbie.supabase.co";
const SUPABASE_ANON_KEY = "sb_publishable_Y9XZ_PFxYuMdxKsTEnFkag_rNasUvj-";
const CONFIGURED = !SUPABASE_URL.includes("YOUR_") && !SUPABASE_ANON_KEY.includes("YOUR_");
const supabase = CONFIGURED && window.supabase ? window.supabase.createClient(SUPABASE_URL, SUPABASE_ANON_KEY) : null;
let currentUser = null, currentProfile = null, allCourses = [], enrolledIds = [], liveRoom = null;
let authMode = "login";

const $ = (id) => document.getElementById(id);
const escapeHtml = (s="") => String(s).replace(/[&<>"']/g, c => ({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));
const toast = (message) => { const el=$("toast"); el.textContent=message; el.classList.add("show"); setTimeout(()=>el.classList.remove("show"),2800); };
const isStaff = () => ["admin","teacher"].includes(currentProfile?.role);
const roleLabel = (role) => role==="admin"?"Administrateur":role==="teacher"?"Formateur":"Apprenant";

function showView(view) {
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
  document.querySelectorAll(".admin-only").forEach(el=>el.classList.toggle("hidden",currentProfile?.role!=="admin"));
  document.querySelectorAll(".auth-only").forEach(el=>el.classList.toggle("hidden",!currentUser));
  window.dispatchEvent(new Event("kl:profile"));
}
async function loadProfile() {
  if(!currentUser){currentProfile=null;enrolledIds=[];updateUserUI();return;}
  const {data,error}=await supabase.from("profiles").select("id,full_name,role").eq("id",currentUser.id).maybeSingle();
  if(error) console.warn(error);
  currentProfile=data||{id:currentUser.id,full_name:currentUser.user_metadata?.full_name||"",role:"student"};
  const {data:rows}=await supabase.from("enrollments").select("course_id").eq("user_id",currentUser.id);
  enrolledIds=(rows||[]).map(x=>x.course_id);
  updateUserUI();
}
async function loadCourses() {
  if(!supabase){allCourses=demoCourses;renderAll();return;}
  const {data,error}=await supabase.from("courses").select("id,title,description,category,duration,mode,created_at").eq("published",true).order("created_at",{ascending:false});
  if(error){console.error(error);toast("Impossible de charger le catalogue. Vérifie le schéma Supabase.");allCourses=[];}
  else allCourses=data||[];
  renderAll();
}
const demoCourses=[
 {id:"demo-1",title:"Les bases de l'informatique",description:"Comprendre son ordinateur, les fichiers, les outils numériques et les bonnes pratiques.",category:"Informatique",duration:"3 semaines",mode:"Hybride"},
 {id:"demo-2",title:"Programmer en langage C",description:"Découvrir les variables, conditions, boucles et fonctions à travers la pratique.",category:"Programmation",duration:"6 semaines",mode:"En ligne"},
 {id:"demo-3",title:"Maîtriser la bureautique",description:"Produire des documents, tableaux et présentations de qualité professionnelle.",category:"Bureautique",duration:"4 semaines",mode:"Présentiel"}
];
function courseCard(c,i=0, enrolled=false) {
  const themes=["","orange","blue","violet"], initials=(c.category||"KL").slice(0,2).toUpperCase();
  return `<article class="course-card"><div class="course-art ${themes[i%4]}"><span>${escapeHtml(initials)}</span></div><div class="course-body"><div class="course-meta"><span>${escapeHtml(c.category||"Formation")}</span><span>${escapeHtml(c.mode||"À définir")}</span></div><h3>${escapeHtml(c.title)}</h3><p>${escapeHtml(c.description||"Une formation pratique pour développer tes compétences.")}</p><div class="course-foot"><small>${escapeHtml(c.duration||"Durée à définir")}</small><button data-course-action="${enrolled?"open":"enroll"}" data-course-id="${escapeHtml(c.id)}">${enrolled?"Voir le cours":"Découvrir ↗"}</button></div></div></article>`;
}
function renderAll() {
  $("stat-courses").textContent=allCourses.length;
  $("featured-courses").innerHTML=allCourses.length?allCourses.slice(0,3).map(courseCard).join(""):`<div class="empty-state">Le catalogue est prêt à accueillir ses premières formations.${!supabase?" Configure Supabase pour publier les cours.":""}</div>`;
  renderCatalog();renderEnrolled();
}
function renderCatalog() {
  const q=($("course-search")?.value||"").toLowerCase(), cat=$("category-filter")?.value||"";
  const filtered=allCourses.filter(c=>(!cat||c.category===cat)&&(!q||`${c.title} ${c.description} ${c.category}`.toLowerCase().includes(q)));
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
  $("auth-submit").disabled=true;$("auth-message").textContent="Patiente un instant…";
  let result;
  if(authMode==="login") result=await supabase.auth.signInWithPassword({email,password});
  else result=await supabase.auth.signUp({email,password,options:{data:{full_name,requested_role:fd.get("requested_role")||""}}});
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
  const payload={title:fd.get("title"),category:fd.get("category"),description:fd.get("description"),duration:fd.get("duration"),mode:fd.get("mode"),published:true,created_by:currentUser.id};
  const {error}=await supabase.from("courses").insert(payload);
  if(error){toast("Publication impossible : "+error.message);return;}
  e.currentTarget.reset();await loadCourses();await renderManaged();toast("Formation publiée.");
});
$("mobile-menu").onclick=()=>$("sidebar").classList.toggle("open");

async function init(){
  if(!CONFIGURED){$("stat-courses").textContent="3";await loadCourses();updateUserUI();return;}
  const {data:{session}}=await supabase.auth.getSession();currentUser=session?.user||null;
  supabase.auth.onAuthStateChange(async(_event,session)=>{currentUser=session?.user||null;await loadProfile();await loadCourses();});
  await loadProfile();await loadCourses();
}
window.KL={sb:supabase,$,toast,escapeHtml,showView,isStaff,get user(){return currentUser},get profile(){return currentProfile},get courses(){return allCourses},get enrolled(){return enrolledIds},reload:async()=>{await loadProfile();await loadCourses();}};
init();
