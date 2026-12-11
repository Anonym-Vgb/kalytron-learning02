const JSON_HEADERS = { "content-type": "application/json; charset=utf-8", "cache-control": "no-store", "x-content-type-options": "nosniff" };
const enc = new TextEncoder();
function b64url(bytes) { let bin=""; for (const b of bytes) bin += String.fromCharCode(b); return btoa(bin).replace(/=/g,"").replace(/\+/g,"-").replace(/\//g,"_"); }
function fromB64url(value) { const s=String(value).replace(/-/g,"+").replace(/_/g,"/"); const bin=atob(s+"=".repeat((4-s.length%4)%4)); return Uint8Array.from(bin,c=>c.charCodeAt(0)); }
function encodeJson(value) { return b64url(enc.encode(JSON.stringify(value))); }
async function signJwt(payload, apiKey, apiSecret) {
  const data = `${encodeJson({ alg: "HS256", typ: "JWT" })}.${encodeJson(payload)}`;
  const key = await crypto.subtle.importKey("raw", enc.encode(apiSecret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const signature = await crypto.subtle.sign("HMAC", key, enc.encode(data));
  return `${data}.${b64url(new Uint8Array(signature))}`;
}
function corsHeaders(request, env) {
  const requestOrigin=request.headers.get("Origin")||""; const allowed=(env.APP_ORIGIN||"").trim().replace(/\/$/,"");
  const origin=allowed&&requestOrigin.replace(/\/$/,"")===allowed?allowed:"null";
  return {"access-control-allow-origin":origin,"access-control-allow-methods":"POST, OPTIONS","access-control-allow-headers":"authorization, content-type, x-kalytron-webhook-secret","vary":"Origin"};
}
function json(data,status=200,cors={}) { return new Response(JSON.stringify(data),{status,headers:{...JSON_HEADERS,...cors}}); }
function validUuid(value) { return typeof value==="string"&&/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value); }
function supaBase(env) { return String(env.SUPABASE_URL||"").replace(/\/+$/,""); }
async function readJson(response) { const text=await response.text(); try{return text?JSON.parse(text):{};}catch{return {message:text.slice(0,700)||"Réponse vide"};} }

async function issueLiveKitToken(request,env) {
  const cors=corsHeaders(request,env);
  if(request.method==="OPTIONS")return new Response(null,{status:204,headers:cors});
  if(request.method!=="POST")return json({error:"Méthode non autorisée."},405,cors);
  if(!env.SUPABASE_URL||!env.SUPABASE_ANON_KEY||!env.LIVEKIT_API_KEY||!env.LIVEKIT_API_SECRET||!env.LIVEKIT_WS_URL)
    return json({error:"Configuration incomplète : vérifie les variables Supabase et LiveKit du Worker."},503,cors);
  const origin=(request.headers.get("Origin")||"").replace(/\/$/,"");
  if(env.APP_ORIGIN&&origin!==env.APP_ORIGIN.replace(/\/$/,""))return json({error:"Origine non autorisée."},403,cors);
  const auth=(request.headers.get("Authorization")||"").match(/^Bearer\s+(.+)$/i);
  if(!auth)return json({error:"Connexion requise."},401,cors);
  let input;try{input=await request.json();}catch{return json({error:"Corps JSON invalide."},400,cors);}
  if(!validUuid(input?.sessionId))return json({error:"Identifiant de séance invalide."},400,cors);
  const base=supaBase(env), headers={apikey:env.SUPABASE_ANON_KEY,authorization:`Bearer ${auth[1]}`,"content-type":"application/json"};
  let userResponse;try{userResponse=await fetch(`${base}/auth/v1/user`,{headers});}catch{return json({error:"Supabase Auth ne répond pas. Réessaie dans un instant."},502,cors);}
  if(!userResponse.ok)return json({error:"Session Supabase invalide ou expirée."},401,cors);
  const user=await readJson(userResponse);
  let accessResponse;try{accessResponse=await fetch(`${base}/rest/v1/rpc/get_live_session_access`,{method:"POST",headers,body:JSON.stringify({p_session_id:input.sessionId})});}catch{return json({error:"Impossible de joindre Supabase pour vérifier l'inscription à la classe."},502,cors);}
  const accessBody=await readJson(accessResponse);
  if(!accessResponse.ok)return json({error:accessBody.message?.includes("SESSION_NOT_AVAILABLE")?"Cette classe n'est pas ouverte à cet horaire.":accessBody.message?.includes("SESSION_ACCESS_DENIED")?"Accès refusé : ton inscription à la formation doit être approuvée par le formateur.":"Supabase a refusé l'accès à la classe virtuelle.",detail:accessBody.message||undefined},403,cors);
  const access=accessBody;
  if(!access||access.user_id!==user.id||!access.room_name||!access.role)return json({error:"Les informations d'accès à la salle sont incomplètes."},502,cors);
  try {
    const now=Math.floor(Date.now()/1000),staff=["teacher","admin","owner"].includes(access.role);
    const claims={iss:env.LIVEKIT_API_KEY,sub:user.id,name:access.display_name||user.email||"Participant",nbf:now-5,exp:now+600,video:{roomJoin:true,room:access.room_name,canPublish:true,canSubscribe:true,canPublishData:true,canPublishSources:staff?["camera","microphone","screen_share","screen_share_audio"]:["camera","microphone"],...(staff?{roomAdmin:true}:{})},metadata:JSON.stringify({role:access.role,sessionId:input.sessionId})};
    const token=await signJwt(claims,env.LIVEKIT_API_KEY,env.LIVEKIT_API_SECRET);
    return json({token,url:env.LIVEKIT_WS_URL,role:access.role,roomName:access.room_name,expiresAt:now+600},200,cors);
  } catch(error) { return json({error:"Le Worker n'a pas pu signer le jeton LiveKit.",detail:String(error?.message||error)},500,cors); }
}

async function authenticateOwner(request,env,cors) {
  if(!env.SUPABASE_URL||!env.SUPABASE_ANON_KEY||!env.SUPABASE_SERVICE_ROLE_KEY)return {error:json({error:"Configuration Supabase incomplète : ajoute SUPABASE_URL, SUPABASE_ANON_KEY et le secret SUPABASE_SERVICE_ROLE_KEY dans Cloudflare."},503,cors)};
  const auth=(request.headers.get("Authorization")||"").match(/^Bearer\s+(.+)$/i);
  if(!auth)return {error:json({error:"Connexion requise."},401,cors)};
  const base=supaBase(env);
  let who;try{const r=await fetch(`${base}/auth/v1/user`,{headers:{apikey:env.SUPABASE_ANON_KEY,authorization:`Bearer ${auth[1]}`}});if(!r.ok)return {error:json({error:"Session invalide ou expirée."},401,cors)};who=await readJson(r);}catch{return {error:json({error:"Supabase Auth injoignable."},502,cors)};}
  let profile;try{const r=await fetch(`${base}/rest/v1/profiles?id=eq.${encodeURIComponent(who.id)}&select=role`,{headers:{apikey:env.SUPABASE_SERVICE_ROLE_KEY,authorization:`Bearer ${env.SUPABASE_SERVICE_ROLE_KEY}`}});const rows=await readJson(r);if(!r.ok||!rows?.[0])return {error:json({error:"Profil propriétaire introuvable."},403,cors)};profile=rows[0];}catch{return {error:json({error:"Impossible de vérifier le rôle du compte."},502,cors)};}
  if(profile.role!=="owner")return {error:json({error:"Cette action est réservée au propriétaire."},403,cors)};
  return {user:who,base,serviceKey:env.SUPABASE_SERVICE_ROLE_KEY};
}
async function adminUserAction(request,env) {
  const cors=corsHeaders(request,env);if(request.method==="OPTIONS")return new Response(null,{status:204,headers:cors});
  if(request.method!=="POST")return json({error:"Méthode non autorisée."},405,cors);
  const origin=(request.headers.get("Origin")||"").replace(/\/$/,"");if(env.APP_ORIGIN&&origin!==env.APP_ORIGIN.replace(/\/$/,""))return json({error:"Origine non autorisée."},403,cors);
  const owner=await authenticateOwner(request,env,cors);if(owner.error)return owner.error;
  let body;try{body=await request.json();}catch{return json({error:"Corps JSON invalide."},400,cors);}
  const {userId,action}=body||{},reason=String(body?.reason||"").trim();
  if(!validUuid(userId)||!(["suspend","ban","unban","delete"].includes(action))||reason.length<5)return json({error:"Action, identifiant ou motif invalide (5 caractères minimum)."},400,cors);
  if(userId===owner.user.id)return json({error:"Le propriétaire connecté ne peut pas se bannir ni supprimer son propre compte."},409,cors);
  const base=owner.base,key=owner.serviceKey,headers={apikey:key,authorization:`Bearer ${key}`,"content-type":"application/json"};
  const targetResponse=await fetch(`${base}/rest/v1/profiles?id=eq.${encodeURIComponent(userId)}&select=id,role,display_name,email`,{headers});const targets=await readJson(targetResponse);
  if(!targetResponse.ok||!targets?.[0])return json({error:"Utilisateur introuvable."},404,cors);
  if(targets[0].role==="owner")return json({error:"Pour protéger la plateforme, un compte propriétaire ne peut pas être sanctionné ou supprimé ici. Transfère d'abord la propriété."},409,cors);
  const duration=action==="suspend"?Math.max(1,Math.min(8760,Number(body?.durationHours)||24)):action==="ban"?876000:0;
  if(action==="delete"){
    // Preserve authored learning content: transfer references that use restrictive foreign keys to the owner.
    const transfers=[
      [`${base}/rest/v1/courses?teacher_id=eq.${encodeURIComponent(userId)}`,{teacher_id:owner.user.id,updated_at:new Date().toISOString()}],
      [`${base}/rest/v1/live_sessions?teacher_id=eq.${encodeURIComponent(userId)}`,{teacher_id:owner.user.id}],
      [`${base}/rest/v1/resources?uploaded_by=eq.${encodeURIComponent(userId)}`,{uploaded_by:owner.user.id}],
      [`${base}/rest/v1/announcements?author_id=eq.${encodeURIComponent(userId)}`,{author_id:owner.user.id}]
    ];
    for(const [endpoint,patchBody] of transfers){
      const moved=await fetch(endpoint,{method:"PATCH",headers:{...headers,prefer:"return=minimal"},body:JSON.stringify(patchBody)});
      if(!moved.ok){const detail=await readJson(moved);return json({error:"Suppression interrompue : impossible de transférer les contenus liés à ce compte.",detail:detail.message||detail.msg||"Erreur Supabase"},502,cors);}
    }
    const del=await fetch(`${base}/auth/v1/admin/users/${userId}`,{method:"DELETE",headers});if(!del.ok){const detail=await readJson(del);return json({error:"La suppression Auth a échoué. Les contenus liés ont été transférés au propriétaire et le compte existe toujours.",detail:detail.message||detail.msg||"Erreur Supabase Auth"},502,cors);}
    await fetch(`${base}/rest/v1/moderation_logs`,{method:"POST",headers,body:JSON.stringify({actor_id:owner.user.id,target_user_id:null,target_label:targets[0].display_name||userId,target_email:targets[0].email||null,action,reason})});
    return json({ok:true,action,userId,contentTransferredToOwner:true},200,cors);
  }
  const authUpdate=await fetch(`${base}/auth/v1/admin/users/${userId}`,{method:"PUT",headers,body:JSON.stringify({ban_duration:action==="unban"?"0s":`${duration}h`})});
  if(!authUpdate.ok){const detail=await readJson(authUpdate);return json({error:"La sanction Auth n'a pas pu être appliquée.",detail:detail.message||detail.msg||"Erreur Supabase Auth"},502,cors);}
  const status=action==="unban"?"active":action==="suspend"?"suspended":"banned";
  const expiry=action==="suspend"?new Date(Date.now()+duration*3600*1000).toISOString():null;
  const patch=await fetch(`${base}/rest/v1/profiles?id=eq.${encodeURIComponent(userId)}`,{method:"PATCH",headers:{...headers,prefer:"return=minimal"},body:JSON.stringify({account_status:status,moderation_reason:reason,moderated_at:new Date().toISOString(),moderation_expires_at:expiry})});
  if(!patch.ok)return json({error:"Le blocage Auth est actif, mais le statut du profil n'a pas été synchronisé."},502,cors);
  await fetch(`${base}/rest/v1/moderation_logs`,{method:"POST",headers,body:JSON.stringify({actor_id:owner.user.id,target_user_id:userId,target_label:targets[0].display_name||userId,target_email:targets[0].email||null,action,reason,duration_hours:duration||null})});
  return json({ok:true,action,userId,status,durationHours:duration||null},200,cors);
}

// Minimal HKDF helpers for RFC 8291 Web Push encryption.
async function hmac(keyBytes,data) { const key=await crypto.subtle.importKey("raw",keyBytes,{name:"HMAC",hash:"SHA-256"},false,["sign"]);return new Uint8Array(await crypto.subtle.sign("HMAC",key,data)); }
async function hkdfExpand(prk,info,length) { let prev=new Uint8Array(0),out=new Uint8Array(0),counter=1;while(out.length<length){prev=await hmac(prk,new Uint8Array([...prev,...info,counter++]));out=new Uint8Array([...out,...prev]);}return out.slice(0,length); }
async function encryptPush(subscription,payload) {
  const receiverPub=fromB64url(subscription.p256dh),authSecret=fromB64url(subscription.auth);
  const receiverKey=await crypto.subtle.importKey("raw",receiverPub,{name:"ECDH",namedCurve:"P-256"},false,[]);
  const ephemeral=await crypto.subtle.generateKey({name:"ECDH",namedCurve:"P-256"},true,["deriveBits"]);
  const senderPub=new Uint8Array(await crypto.subtle.exportKey("raw",ephemeral.publicKey));
  const shared=new Uint8Array(await crypto.subtle.deriveBits({name:"ECDH",public:receiverKey},ephemeral.privateKey,256));
  const authPrk=await hmac(authSecret,shared);
  const info=enc.encode("WebPush: info\0");const keyInfo=new Uint8Array([...info,...receiverPub,...senderPub]);
  const ikm=await hkdfExpand(authPrk,keyInfo,32),salt=crypto.getRandomValues(new Uint8Array(16)),prk=await hmac(salt,ikm);
  const cek=await hkdfExpand(prk,enc.encode("Content-Encoding: aes128gcm\0"),16);
  const nonce=await hkdfExpand(prk,enc.encode("Content-Encoding: nonce\0"),12);
  const aes=await crypto.subtle.importKey("raw",cek,{name:"AES-GCM"},false,["encrypt"]);
  const plain=new Uint8Array([...enc.encode(JSON.stringify(payload)),2]);
  const cipher=new Uint8Array(await crypto.subtle.encrypt({name:"AES-GCM",iv:nonce,tagLength:128},aes,plain));
  const rs=new Uint8Array([0,0,16,0]);
  return new Uint8Array([...salt,...rs,senderPub.length,...senderPub,...cipher]);
}
async function vapidToken(endpoint,env) {
  const jwk=JSON.parse(env.VAPID_PRIVATE_JWK);const key=await crypto.subtle.importKey("jwk",jwk,{name:"ECDSA",namedCurve:"P-256"},false,["sign"]);
  const aud=new URL(endpoint).origin,now=Math.floor(Date.now()/1000);
  if(!env.VAPID_SUBJECT||! /^(mailto:.+|https:\/\/.+)$/.test(env.VAPID_SUBJECT))throw new Error("VAPID_SUBJECT doit être un contact mailto: ou une URL HTTPS valide.");
  const data=`${encodeJson({typ:"JWT",alg:"ES256"})}.${encodeJson({aud,exp:now+12*60*60,sub:env.VAPID_SUBJECT})}`;
  const sig=await crypto.subtle.sign({name:"ECDSA",hash:"SHA-256"},key,enc.encode(data));return `${data}.${b64url(new Uint8Array(sig))}`;
}
async function sendWebPush(sub,payload,env) {
  const body=await encryptPush(sub,payload),jwt=await vapidToken(sub.endpoint,env);
  return fetch(sub.endpoint,{method:"POST",headers:{authorization:`vapid t=${jwt}, k=${env.VAPID_PUBLIC_KEY}`,"content-encoding":"aes128gcm","content-type":"application/octet-stream","ttl":"60","urgency":"normal"},body});
}
async function pushWebhook(request,env) {
  if(!env.PUSH_WEBHOOK_SECRET||request.headers.get("x-kalytron-webhook-secret")!==env.PUSH_WEBHOOK_SECRET)return json({error:"Webhook non autorisé."},401);
  if(!env.SUPABASE_URL||!env.SUPABASE_SERVICE_ROLE_KEY||!env.VAPID_PRIVATE_JWK||!env.VAPID_PUBLIC_KEY||!env.VAPID_SUBJECT)return json({error:"Configuration Push incomplète : ajoute l’URL Supabase, la clé service_role, VAPID_PUBLIC_KEY, VAPID_PRIVATE_JWK et VAPID_SUBJECT dans Cloudflare."},503);
  if(request.method!=="POST")return json({error:"Méthode non autorisée."},405);
  let data;try{data=await request.json();}catch{return json({error:"Charge utile JSON invalide."},400);}
  if(data?.type&&data.type!=="INSERT")return json({ok:true,ignored:true,reason:"event_not_insert"});
  if(data?.table&&data.table!=="notifications")return json({error:"Webhook réservé à public.notifications."},400);
  const row=data?.record||data?.data?.record||data;if(!validUuid(row?.user_id))return json({error:"Notification sans user_id valide."},400);
  const base=supaBase(env),key=env.SUPABASE_SERVICE_ROLE_KEY,headers={apikey:key,authorization:`Bearer ${key}`};
  const res=await fetch(`${base}/rest/v1/push_subscriptions?user_id=eq.${encodeURIComponent(row.user_id)}&select=id,endpoint,p256dh,auth`,{headers});const subs=await readJson(res);
  if(!res.ok)return json({error:"Impossible de charger les abonnements Push."},502);
  const payload={title:String(row.title||"KALYTRON Learning").slice(0,100),body:String(row.body||"Une nouvelle notification t'attend.").slice(0,240),url:String(row.link||"/").startsWith("/")?String(row.link||"/"):"/"};
  const results=await Promise.all((subs||[]).map(async sub=>{try{const r=await sendWebPush(sub,payload,env);if(r.status===404||r.status===410){await fetch(`${base}/rest/v1/push_subscriptions?id=eq.${encodeURIComponent(sub.id)}`,{method:"DELETE",headers});}return r.ok||r.status===201||r.status===202;}catch{return false;}}));
  return json({ok:true,subscriptions:(subs||[]).length,delivered:results.filter(Boolean).length});
}

export default {
  async fetch(request,env) {
    const url=new URL(request.url);
    try {
      if(url.pathname==="/api/livekit/token")return await issueLiveKitToken(request,env);
      if(url.pathname==="/api/admin/users")return await adminUserAction(request,env);
      if(url.pathname==="/api/push/webhook")return await pushWebhook(request,env);
      if(url.pathname.startsWith("/api/"))return json({error:"Route API inconnue."},404,corsHeaders(request,env));
      return env.ASSETS.fetch(request);
    } catch(error) { return json({error:"Erreur interne du Worker.",detail:String(error?.message||error)},500,corsHeaders(request,env)); }
  }
};
