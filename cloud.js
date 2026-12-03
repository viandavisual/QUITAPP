/* QUIT-A Cloud v1.9: Supabase Auth + REST, sin dependencias externas.
 * Conserva el funcionamiento offline de app.js. No uses service_role. */
(()=>{'use strict';
const config=window.QUITA_SUPABASE||{};
const url=String(config.url||'').trim().replace(/\/$/,'');
const key=String(config.publishableKey||'').trim();
const ready=/^https:\/\/[a-z\d-]+\.supabase\.co$/.test(url)&&key.length>15;
const AUTHKEY='quita-cloud-session-v1', BR=()=>window.QUITA_BRIDGE;
let session=null, syncTimer=null, syncing=false, syncingAgain=false, remoteRev=0;
let status='local', statusMessage='', lastSync=0, activeView='login';
try{session=JSON.parse(localStorage.getItem(AUTHKEY)||'null')}catch{session=null}
const safe=s=>String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
function configured(){return ready}
function connected(){return !!(ready&&session?.access_token&&session?.user?.id)}
function inform(state,msg=''){status=state;statusMessage=msg;updateBadge()}
function storeSession(s){session=s;try{if(s)localStorage.setItem(AUTHKEY,JSON.stringify(s));else localStorage.removeItem(AUTHKEY)}catch{}updateBadge()}
function errText(e){let m=String(e?.message||e||'Error');const map={'Invalid login credentials':'EMAIL O CONTRASEÑA INCORRECTOS','Email not confirmed':'CONFIRMA TU EMAIL ANTES DE ENTRAR','User already registered':'YA EXISTE UNA CUENTA CON ESE EMAIL','Network request failed':'SIN CONEXIÓN'};return map[m]||m}
async function request(path,method='GET',body=null,token=null){
  if(!configured())throw Error('FALTA CONFIGURAR SUPABASE');
  const headers={'apikey':key};
  if(body!==null)headers['Content-Type']='application/json';
  if(token)headers.Authorization='Bearer '+token;
  const r=await fetch(url+path,{method,headers,body:body===null?undefined:JSON.stringify(body),cache:'no-store'});
  let data=null;const raw=await r.text();try{data=raw?JSON.parse(raw):null}catch{data={message:raw}}
  if(!r.ok)throw Error(data?.msg||data?.message||data?.error_description||data?.error||('HTTP '+r.status));
  return data;
}
async function refresh(){
  if(!session?.refresh_token)throw Error('INICIA SESIÓN');
  const result=await request('/auth/v1/token?grant_type=refresh_token','POST',{refresh_token:session.refresh_token});
  storeSession({...result,expires_at:Math.floor(Date.now()/1000)+(result.expires_in||3600)});
  return session.access_token;
}
async function token(){
  if(!session?.access_token)throw Error('INICIA SESIÓN');
  if((session.expires_at||0)<Math.floor(Date.now()/1000)+75)return refresh();
  return session.access_token;
}
async function authorized(path,method='GET',body=null){
  let t=await token();
  try{return await request(path,method,body,t)}catch(e){if(/jwt|token|expired|invalid claim/i.test(e.message)){t=await refresh();return request(path,method,body,t)}throw e}
}
function meta(s){return{s:s.syncMeta||{},f:s.syncMeta?.fields||{},d:s.syncMeta?.days||{},ops:s.syncMeta?.logOps||{}}}
function equal(a,b){return JSON.stringify(a)===JSON.stringify(b)}
function merge(remote,local){
  if(!remote)return structuredClone(local);
  if(!local)return structuredClone(remote);
  const a=meta(remote),b=meta(local),out=structuredClone(remote);
  out.syncMeta={fields:{...a.f},days:{...a.d},logOps:{...a.ops},obsRemoved:[...new Set([...(a.s.obsRemoved||[]),...(b.s.obsRemoved||[])])],eventsRemoved:[...new Set([...(a.s.eventsRemoved||[]),...(b.s.eventsRemoved||[])])]};
  const keys=new Set([...Object.keys(remote),...Object.keys(local)]);
  for(const k of keys){
    if(['syncMeta','logs','schema','exportedAt'].includes(k))continue;
    if(!(k in local))continue;
    const lt=Number(b.f[k]||0),rt=Number(a.f[k]||0);
    if(k==='observationEvents'||k==='activeEvents'){
      const removed=new Set(k==='observationEvents'?out.syncMeta.obsRemoved:out.syncMeta.eventsRemoved);
      out[k]=[...new Set([...(remote[k]||[]),...(local[k]||[])])].filter(x=>!removed.has(x)).sort();
    }else if(lt>rt)out[k]=structuredClone(local[k]);
    else if(lt===rt&&rt===0&&!equal(local[k],remote[k])){
      // Importación inicial de una v1.8 sin marcadores: no sobrescribir
      // el plan remoto con una bienvenida vacía.
      if(k==='phase'||k==='setup'){
        const rank=v=>({welcome:0,observe:1,review:2,loading:3,active:4}[v]??0);
        if(k==='phase'&&rank(local.phase)>rank(remote.phase))out[k]=local[k];
        if(k==='setup'&&local.setup&&!remote.setup)out[k]=true;
      }else if(local.setup&&!remote.setup)out[k]=structuredClone(local[k]);
    }
    out.syncMeta.fields[k]=Math.max(lt,rt);
  }
  out.logs={...remote.logs};
  for(const k of new Set([...Object.keys(remote.logs||{}),...Object.keys(local.logs||{})])){
    const rt=Number(a.d[k]||0),lt=Number(b.d[k]||0);
    const ro=a.ops[k]||{},lo=b.ops[k]||{};
    const ops={...ro,...lo};
    out.syncMeta.logOps[k]=ops;
    const sum=items=>Object.values(items).reduce((n,x)=>n+(Number(x?.n)||0),0);
    const rb=(Number(remote.logs?.[k])||0)-sum(ro);
    const lb=(Number(local.logs?.[k])||0)-sum(lo);
    // La parte previa a la sincronización sirve de base. Los cambios nuevos
    // son operaciones con ID único, combinables sin perder pulsaciones.
    let base;
    if(!(k in(remote.logs||{})))base=lb;
    else if(!(k in(local.logs||{})))base=rb;
    else if(rb===lb)base=rb;
    else base=lt>rt?lb:rb;
    const total=Math.max(0,Math.round(base+sum(ops)));
    if(k in(remote.logs||{})||k in(local.logs||{}))out.logs[k]=total;
    out.syncMeta.days[k]=Math.max(rt,lt);
  }
  // El esquema de datos de QUIT-A siempre se conserva.
  out.schema=1;
  return out;
}
async function pull(){
  const rows=await authorized('/rest/v1/quita_vaults?select=revision,payload&limit=1');
  return Array.isArray(rows)&&rows.length?rows[0]:null;
}
async function push(revision,data){
  return authorized('/rest/v1/rpc/quita_save_vault','POST',{p_expected_revision:revision,p_payload:data});
}
async function sync(){
  if(!connected()||!navigator.onLine)return;
  if(syncing){syncingAgain=true;return}
  syncing=true;inform('pending','SINCRONIZANDO...');const uid=session.user.id;
  try{
    for(let n=0;n<6;n++){
      if(!connected()||session.user.id!==uid)return;
      const remote=await pull(),revision=Number(remote?.revision||0);
      const local=BR()?.get();if(!local)return;
      const combined=merge(remote?.payload,local);
      // Otro clic pudo guardar nuevos datos mientras descargábamos el vault.
      if(!equal(local,BR()?.get())){syncingAgain=true;continue}
      if(!equal(combined,local))BR().put(combined);
      if(remote&&equal(combined,remote.payload)){
        remoteRev=revision;lastSync=Date.now();inform('synced','SINCRONIZADO');return;
      }
      const result=await push(revision,combined);
      if(result?.ok){remoteRev=Number(result.revision||revision+1);lastSync=Date.now();
        if(!equal(combined,BR()?.get())){syncingAgain=true;inform('pending','PENDIENTE DE SINCRONIZACIÓN')}
        else inform('synced','SINCRONIZADO');
        return;}
      if(!result?.conflict)throw Error('No se pudo guardar');
    }
    throw Error('CONFLICTO DE SINCRONIZACIÓN. REINTENTA.');
  }catch(e){inform('pending','GUARDADO EN ESTE DISPOSITIVO · '+errText(e));}
  finally{syncing=false;if(syncingAgain){syncingAgain=false;queueSync(1200)}}
}
function queueSync(delay=850){if(!connected())return;clearTimeout(syncTimer);inform('pending',navigator.onLine?'PENDIENTE DE SINCRONIZACIÓN':'SIN CONEXIÓN · DATOS LOCALES');if(navigator.onLine)syncTimer=setTimeout(sync,delay)}
function updateBadge(){
 const account=document.getElementById('quita-account-area');
 const btn=document.getElementById('accountBtn');if(btn){btn.textContent=connected()?'♟':'♙';btn.title=connected()?'Mi cuenta · '+status:'Mi cuenta'}
 if(!account)return;
 const summary=connected()?`<p class="tiny">${safe(session.user.email||'CUENTA CONECTADA')}</p><p class="tiny">${safe(statusMessage||'GUARDADO LOCALMENTE')}</p>`:!configured()?'<p class="tiny">CONFIGURA SUPABASE PARA ACTIVAR LAS CUENTAS.</p>':'<p class="tiny">SIN CUENTA: TUS REGISTROS SE GUARDAN EN ESTE DISPOSITIVO.</p>';
 account.innerHTML='<h3>MI CUENTA</h3>'+summary+'<button class="btn full" type="button" data-cloud-action="open">'+(connected()?'GESTIONAR MI CUENTA':'CREAR CUENTA / ENTRAR')+'</button>';
}
function modal(html){let root=document.getElementById('quitaCloudModal');if(!root){root=document.createElement('div');root.id='quitaCloudModal';document.body.appendChild(root)}root.innerHTML=`<div class="cloud-shade"><section class="cloud-dialog" role="dialog" aria-modal="true" aria-label="Mi cuenta QUIT-A"><div class="cloud-title"><strong>QUIT-A · MI CUENTA</strong><button class="cloud-close" data-cloud-action="close" aria-label="Cerrar">×</button></div>${html}</section></div>`;root.querySelector('input,button')?.focus()}
function close(){document.getElementById('quitaCloudModal')?.remove()}
function note(message){const el=document.getElementById('cloudNotice');if(el)el.textContent=message}
function actionButton(label,action,cls=''){return `<button type="button" class="btn ${cls}" data-cloud-action="${action}">${label}</button>`}
function open(view=connected()?'account':'login'){
 activeView=view;
 if(!configured()){
  modal('<p>LAS CUENTAS AÚN NO ESTÁN CONFIGURADAS. QUIT-A SIGUE FUNCIONANDO OFFLINE.</p><p class="tiny">Introduce URL y clave publicable en supabase-config.js y ejecuta supabase-setup.sql.</p>'+actionButton('CERRAR','close'));return;
 }
 if(view==='account'&&connected()){
  modal(`<div class="cloud-pet">◈</div><h3>PROGRESO A SALVO</h3><p>${safe(session.user.email||'')}</p><p id="cloudNotice" class="cloud-status">${safe(statusMessage||'GUARDADO EN ESTE DISPOSITIVO')}</p><div class="cloud-stack">${actionButton('SINCRONIZAR AHORA','sync')}${actionButton('CAMBIAR CONTRASEÑA','password','secondary')}${actionButton('CERRAR SESIÓN','logout','secondary')}${actionButton('ELIMINAR MI CUENTA','delete-prompt','danger')}</div><p class="tiny">OFFLINE: SE REGISTRA TODO EN EL DISPOSITIVO Y SE SINCRONIZA CUANDO VUELVE INTERNET.</p>`);return;
 }
 if(view==='delete'){
  modal('<h3>ELIMINAR MI CUENTA</h3><p>SE ELIMINARÁ LA CUENTA Y SU PROGRESO GUARDADO EN SUPABASE. ESTA ACCIÓN NO SE PUEDE DESHACER.</p><p>PARA CONFIRMAR, ESCRIBE <strong>ELIMINAR</strong>.</p><form id="cloudDeleteForm" class="cloud-form"><input name="confirm" aria-label="Escribe ELIMINAR" required autocomplete="off"><button class="btn danger full">ELIMINAR DEFINITIVAMENTE</button></form><p id="cloudNotice" role="status"></p>'+actionButton('CANCELAR','account','secondary'));return;
 }
 if(view==='password'){
  modal('<h3>NUEVA CONTRASEÑA</h3><form id="cloudPasswordForm" class="cloud-form"><label>CONTRASEÑA NUEVA<input name="password" type="password" required minlength="8" autocomplete="new-password"></label><button class="btn full">GUARDAR CONTRASEÑA</button></form><p id="cloudNotice" role="status"></p>'+actionButton('ATRÁS','account','secondary'));return;
 }
 if(view==='recover'){
  modal('<h3>RECUPERAR ACCESO</h3><form id="cloudRecoverForm" class="cloud-form"><label>EMAIL<input name="email" type="email" required autocomplete="email"></label><button class="btn full">ENVIAR ENLACE</button></form><p id="cloudNotice" role="status"></p>'+actionButton('VOLVER AL LOGIN','login','secondary'));return;
 }
 const signup=view==='signup';
 modal(`<h3>${signup?'CREAR CUENTA':'INICIAR SESIÓN'}</h3><p class="tiny">${signup?'TUS DATOS LOCALES SE CONSERVARÁN Y SE FUSIONARÁN CON TU CUENTA.':'RECUPERA TU PROGRESO EN OTRO DISPOSITIVO.'}</p><form id="cloudAuthForm" class="cloud-form"><input type="hidden" name="mode" value="${signup?'signup':'login'}"><label>EMAIL<input name="email" type="email" required autocomplete="email"></label><label>CONTRASEÑA<input name="password" type="password" required minlength="8" autocomplete="${signup?'new-password':'current-password'}"></label><button class="btn full">${signup?'CREAR MI CUENTA':'ENTRAR'}</button></form><p id="cloudNotice" role="status"></p><div class="cloud-stack">${actionButton(signup?'YA TENGO CUENTA':'CREAR CUENTA',signup?'login':'signup','secondary')}${!signup?actionButton('OLVIDÉ MI CONTRASEÑA','recover','secondary'):''}</div>`);
}
async function signin(email,password,signup){
 if(signup){const res=await request('/auth/v1/signup','POST',{email,password});
  if(!res?.access_token){note('REVISA TU EMAIL Y CONFIRMA LA CUENTA. DESPUÉS INICIA SESIÓN.');return}
  storeSession({...res,expires_at:Math.floor(Date.now()/1000)+(res.expires_in||3600)});
 }else{
  const res=await request('/auth/v1/token?grant_type=password','POST',{email,password});
  storeSession({...res,expires_at:Math.floor(Date.now()/1000)+(res.expires_in||3600)});
 }
 remoteRev=0;close();inform('pending','CUENTA CONECTADA · SINCRONIZANDO');await sync();open('account');
}
async function logout(wipeLocal=false){
 clearTimeout(syncTimer);const old=session;storeSession(null);status='local';remoteRev=0;close();
 if(old?.access_token){request('/auth/v1/logout','POST',{},old.access_token).catch(()=>{})}
 if(wipeLocal){localStorage.removeItem('quita-v1-data');location.reload();return}
 inform('local','SESIÓN CERRADA · DATOS LOCALES CONSERVADOS');
}
async function deleteAccount(){
 await authorized('/rest/v1/rpc/quita_delete_my_account','POST',{});
 clearTimeout(syncTimer);storeSession(null);localStorage.removeItem('quita-v1-data');location.reload();
}
document.addEventListener('click',async e=>{
 const btn=e.target.closest('[data-cloud-action]');if(!btn)return;
 e.preventDefault();e.stopPropagation();
 const act=btn.dataset.cloudAction;
 if(['open','account','login','signup','recover','password','delete'].includes(act)){open(act==='open'?undefined:act);return}
 if(act==='close'){close();return}
 if(act==='sync'){note('SINCRONIZANDO...');await sync();note(statusMessage);return}
 if(act==='logout'){if(confirm('¿CERRAR SESIÓN? LOS REGISTROS LOCALES SE CONSERVARÁN EN ESTE DISPOSITIVO.'))await logout();return}
 if(act==='delete-prompt'){open('delete');return}
});
document.addEventListener('submit',async e=>{
 if(!['cloudAuthForm','cloudRecoverForm','cloudPasswordForm','cloudDeleteForm'].includes(e.target.id))return;
 e.preventDefault();e.stopPropagation();const form=e.target,f=new FormData(form),btn=form.querySelector('button[type=submit],button:not([type])');if(btn)btn.disabled=true;
 try{
  if(form.id==='cloudAuthForm')await signin(String(f.get('email')).trim(),String(f.get('password')),f.get('mode')==='signup');
  else if(form.id==='cloudRecoverForm'){
   await request('/auth/v1/recover','POST',{email:String(f.get('email')).trim()});
   note('SI EXISTE ESA CUENTA, RECIBIRÁS UN EMAIL DE RECUPERACIÓN.');
  }else if(form.id==='cloudPasswordForm'){
   await authorized('/auth/v1/user','PUT',{password:String(f.get('password'))});
   note('CONTRASEÑA ACTUALIZADA.');
  }else if(form.id==='cloudDeleteForm'){
   if(String(f.get('confirm')).trim().toUpperCase()!=='ELIMINAR')throw Error('ESCRIBE ELIMINAR PARA CONFIRMAR');
   await deleteAccount();
  }
 }catch(err){note(errText(err))}finally{if(btn)btn.disabled=false}
});
document.getElementById('accountBtn')?.addEventListener('click',()=>open());
window.addEventListener('quita-rendered',updateBadge);
window.addEventListener('quita-local-saved',()=>queueSync());
window.addEventListener('quita-before-reset',()=>{
 // Las pruebas REINICIAR APP no deben borrar la cuenta remota.
 // Se cierra sesión para evitar que vuelva a restaurar la nube automáticamente.
 clearTimeout(syncTimer);storeSession(null);inform('local','REINICIADO EN ESTE DISPOSITIVO');
});
window.addEventListener('online',()=>queueSync(200));
document.addEventListener('visibilitychange',()=>{if(document.visibilityState==='visible'&&connected())queueSync(250)});
// Enlaces de recuperación Supabase: hash con tipo recovery y sesión.
async function recoveryFromUrl(){
 const hash=new URLSearchParams(location.hash.replace(/^#/,''));
 if(hash.get('type')!=='recovery'||!hash.get('access_token'))return;
 const access_token=hash.get('access_token'),refresh_token=hash.get('refresh_token');
 try{
  const user=await request('/auth/v1/user','GET',null,access_token);
  storeSession({access_token,refresh_token,expires_at:Math.floor(Date.now()/1000)+3600,user});
  history.replaceState(null,'',location.pathname+location.search);open('password');
 }catch{history.replaceState(null,'',location.pathname+location.search);open('recover')}
}
async function bootstrap(){
 updateBadge();if(!ready){inform('local','MODO LOCAL · SUPABASE SIN CONFIGURAR');return}
 if(session?.access_token){try{await token();inform('pending','CONECTANDO...');await sync()}catch{inform('pending','SIN CONEXIÓN / SESIÓN NO DISPONIBLE')}}
}
recoveryFromUrl().then(bootstrap);
})();
