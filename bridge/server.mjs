import http from 'node:http';
import {randomUUID} from 'node:crypto';
import {pathToFileURL} from 'node:url';
import {secret,equal,bearer,isExpired,canStream,relayCloseCode} from './policy.mjs';
import {configuredOrigin} from './origin.mjs';
import {AGENT_PATH,parseStreamFrame,rpc,streamFrame} from './agent-wire.mjs';
import {normalizePairingCode,pairingCodesMatch} from './pairing.mjs';
import {securityLog,hashForAudit} from './security-log.mjs';
import {pairingServiceKey,agentRegistrationSecret} from './security-headers.mjs';

export async function createGateway(env=process.env, dependencies={}) {
const {WebSocketServer,WebSocket}=dependencies.ws||await import('ws');
const {createClient}=dependencies.sdk||await import('screen-relay');
const now=dependencies.now||Date.now;
const edge=env.GATEWAY_ROLE==='edge';
const admin=env.HOST_TOKEN;
if(!edge&&(!admin||admin.length<32))throw Error('HOST_TOKEN must contain at least 32 characters');
const client=edge?null:createClient({url:configuredOrigin(env.ENGINE_URL||'http://127.0.0.1:8080','ENGINE_URL'),token:env.ENGINE_TOKEN,timeout:5000});
const origin=configuredOrigin(env.WEB_ORIGIN||'http://localhost:3000','WEB_ORIGIN');
const endpoint=configuredOrigin(env.PUBLIC_BRIDGE_URL||'http://localhost:8090','PUBLIC_BRIDGE_URL');
if(origin===endpoint)throw Error('PUBLIC_BRIDGE_URL must be the tunnel to this PC, not the web application origin');
const agents=new Map();
const pairings=new Map();
const pairAttempts=new Map();
const pairingTtl=Number(env.PAIRING_TTL_MS||900000);
const pairingService=env.PAIRING_SERVICE_KEY||'';
const agentRegistration=env.AGENT_REGISTRATION_SECRET||'';
const gatewayTenant=env.GATEWAY_TENANT_ID||'';
const hostPostAttempts=new Map();
const activityAttempts=new Map();
const lobbyAttempts=new Map();
function clearPairingsFor(token){for(const [code,entry] of pairings)if(entry.token===token)pairings.delete(code);}
function agentReady(token){const a=agents.get(token);return a?.ws?.readyState===1;}
function clientIp(req){return req.headers['x-forwarded-for']?.split(',')[0]?.trim()||req.socket.remoteAddress||'';}
function rateBucket(map,key,limit,windowMs){const slot=map.get(key)||{count:0,reset:now()+windowMs};if(now()>slot.reset){slot.count=0;slot.reset=now()+windowMs;}slot.count++;map.set(key,slot);return slot.count<=limit;}
function pairAllowed(req){return rateBucket(pairAttempts,clientIp(req),24,60000);}
function lobbyJoinAllowed(req){return rateBucket(lobbyAttempts,clientIp(req),24,60000);}
function hostPostAllowed(token){return rateBucket(hostPostAttempts,token,120,60000);}
function activityAllowed(token){return !!session&&!isExpired(session,peers.size>0,now())&&equal(token,session.token);}
function sanitizeGuestName(raw){
 if(typeof raw!=='string')return 'Guest';
 const cleaned=raw.replace(/[\u0000-\u001f\u007f]/g,' ').replace(/\s+/g,' ').trim().slice(0,32);
 return cleaned||'Guest';
}
function resolveAdmission(admissionToken){
 if(!session)return {ok:false};
 if(admissionToken&&session.hostAdmission&&equal(admissionToken,session.hostAdmission)){
  return {ok:true,isHost:true,guestId:null,name:'Host preview'};
 }
 if(admissionToken&&session.lobby){
  for(const entry of session.lobby.values()){
   if(entry.status==='admitted'&&entry.admissionToken&&equal(admissionToken,entry.admissionToken)){
    return {ok:true,isHost:false,guestId:entry.id,name:entry.name};
   }
  }
 }
 if(!session.waitingRoom)return {ok:true,isHost:false,guestId:null,name:null};
 return {ok:false};
}
function pairingAuthorized(req){
 if(pairingService)return equal(pairingService,pairingServiceKey(req.headers));
 return !!req.headers.origin;
}
function hostAuthorized(header){const t=bearer(header);if(!t)return false;if(edge)return agentReady(t)&&equal(t,agents.get(t).token);return equal(t,admin);}
async function engineCapabilities(header){if(!edge)return client.capabilities();const t=bearer(header);if(!agentReady(t))throw Object.assign(new Error('Windows host is not connected. Start sharing on your PC.'),{status:503});await rpc(agents.get(t).ws,'capabilities');}
function routeAgentBinary(token,data){const frame=parseStreamFrame(data);if(!frame)return;for(const p of peers.values()){if(p.hostToken===token&&p.id===frame.peerId&&p.socket.readyState===1){if(p.socket.bufferedAmount>8*1024*1024)p.socket.close(1013,'Slow connection');else p.socket.send(frame.payload,{binary:true});}}}
function attachAgent(token,ws){
 agents.set(token,{token,ws});
 ws.on('message',(data,binary)=>{
  if(binary){routeAgentBinary(token,data);return;}
  const text=Buffer.isBuffer(data)?data.toString('utf8'):String(data);
  try{
   const msg=JSON.parse(text);
   if(msg.op==='register'){
    if(gatewayTenant){const tid=typeof msg.tenantId==='string'?msg.tenantId:'';if(!equal(tid,gatewayTenant)){securityLog('agent_reject',{reason:'tenant_mismatch',token:hashForAudit(token)});ws.close(4003,'Tenant rejected');return;}}
    if(msg.pairingCode){
     const code=normalizePairingCode(msg.pairingCode);
     if(code.length===8){clearPairingsFor(token);pairings.set(code,{token,expires:now()+pairingTtl});securityLog('pairing_registered',{token:hashForAudit(token),code:hashForAudit(code)});}
    }
   }
  }catch{/* ignore */}});
 ws.on('close',()=>{clearPairingsFor(token);agents.delete(token);if(session?.hostToken===token){disconnect(4004,'Host disconnected');activityAttempts.delete(session.token);session=null;}});
}
let session=null;const peers=new Map();let controller=null;let hostCommands=Promise.resolve();
function disconnect(code=4000,reason='Session changed'){for(const p of peers.values()){p.socket.close(code,reason);if(edge&&p.id)p.closeUpstream?.();else p.upstream?.close();}peers.clear();controller=null;}
function prune(){if(session&&isExpired(session,peers.size>0,now())){disconnect(4004,'Session expired');activityAttempts.delete(session.token);session=null;}}
function snapshot(){prune();return session?{id:session.id,paused:session.paused,control:session.control,waitingRoom:session.waitingRoom,hostAdmissionToken:session.hostAdmission,expires:session.expires,viewers:[...peers].map(([id,p])=>({id,guestId:p.guestId||null,name:p.name||('Browser '+id.slice(0,4)),controlling:controller===id,isHost:!!p.isHost})),lobby:[...session.lobby.values()].filter(e=>e.status==='pending').map(e=>({id:e.id,name:e.name,requestedAt:e.requestedAt})),link:`${origin}/s/${session.id}#${new URLSearchParams({endpoint,token:session.token})}`}:{id:null,viewers:[],lobby:[]};}
function hasControllerCredential(header){const peer=controller?peers.get(controller):null;return !!peer&&equal(header,peer.credential);}
async function body(req,maxBytes=4096){
 const chunks=[];let size=0;
 for await(const chunk of req){const bytes=Buffer.from(chunk);size+=bytes.length;if(size>maxBytes)throw Object.assign(new Error('Request too large'),{status:413});chunks.push(bytes);}
 if(!size)return{};
 let value;try{value=JSON.parse(Buffer.concat(chunks).toString('utf8'));}catch{throw Object.assign(new Error('Invalid JSON body'),{status:400});}
 if(!value||typeof value!=='object'||Array.isArray(value))throw Object.assign(new Error('JSON body must be an object'),{status:400});
 return value;
}
function validPoints(points){
 return Array.isArray(points)&&points.length>=2&&points.length<=256&&points.every(point=>
  Array.isArray(point)&&point.length===2&&point.every(value=>typeof value==='number'&&Number.isFinite(value)&&value>=0&&value<=1));
}
async function openEngineStream(peerId,control,hostToken){
 if(!edge){
  const engineUrl=configuredOrigin(env.ENGINE_URL||'http://127.0.0.1:8080','ENGINE_URL');
  const target=new URL(control?'/stream?take=1':'/stream?view=1',engineUrl);target.protocol=target.protocol==='https:'?'wss:':'ws:';
  return new WebSocket(target,['nsl1',...(env.ENGINE_TOKEN?[`bearer.${env.ENGINE_TOKEN}`]:[])]);
 }
 if(!agentReady(hostToken))throw Object.assign(new Error('Host agent disconnected'),{status:503});
 await rpc(agents.get(hostToken).ws,'openStream',{peerId,control});
 return {readyState:1,close(){rpc(agents.get(hostToken).ws,'closeStream',{peerId}).catch(()=>{});}};
}
const startedAt=now();
function operationalMetrics(){
 let agentsConnected=0;
 for(const a of agents.values())if(a?.ws?.readyState===1)agentsConnected++;
 return {
  uptimeSec:Math.floor((now()-startedAt)/1000),
  agentsConnected,
  pairingSlots:pairings.size,
  streamPeers:peers.size,
  sessionActive:!!session,
  sessionPaused:!!session?.paused,
  edge,
 };
}
const server=http.createServer(async(req,res)=>{
 res.setHeader('Cache-Control','no-store');
 const send=(status,data)=>res.writeHead(status,{'Content-Type':'application/json'}).end(JSON.stringify(data));
 let url;try{url=new URL(req.url,'http://localhost');}catch{return send(400,{error:'Invalid request URL'});}
 if(req.method==='GET'&&url.pathname==='/health'){
  return send(200,{service:'tandivue-gateway',status:'ok',role:edge?'edge':'local',uptimeSec:Math.floor(process.uptime()),node:process.version});
 }
 if(req.method==='GET'&&url.pathname==='/ready'){
  prune();
  return send(200,{ready:true,...operationalMetrics()});
 }
 if(req.method==='GET'&&url.pathname==='/metrics'){
  const metricsToken=env.METRICS_TOKEN;
  if(metricsToken){
   const provided=bearer(req.headers.authorization)||(typeof req.headers['x-metrics-token']==='string'?req.headers['x-metrics-token']:'');
   if(!provided||!equal(provided,metricsToken))return send(403,{error:'Forbidden'});
  }
  prune();
  return send(200,{ts:new Date().toISOString(),...operationalMetrics()});
 }
 res.setHeader('Access-Control-Allow-Origin',origin);res.setHeader('Vary','Origin'); res.setHeader('Access-Control-Allow-Headers','Authorization, Content-Type, X-Controller, X-Admission-Token');res.setHeader('Access-Control-Allow-Methods','GET, POST, DELETE, OPTIONS');
 if(req.headers.origin&&req.headers.origin!==origin){res.writeHead(403).end();return;}
 if(req.headers.origin===origin&&req.headers['access-control-request-private-network']==='true'){res.setHeader('Access-Control-Allow-Private-Network','true');}
 if(req.method==='OPTIONS'){res.writeHead(204).end();return;}
 prune();
 const host=hostAuthorized(req.headers.authorization);
 try{
 if(url.pathname==='/host'&&host){
 if(!['GET','POST'].includes(req.method))return send(405,{error:'Method not allowed'});
 if(req.method==='POST'){
  const hostToken=bearer(req.headers.authorization)||'';
  if(!hostPostAllowed(hostToken)){securityLog('host_rate_limit',{token:hashForAudit(hostToken)});return send(429,{error:'Too many host commands. Wait a minute and try again.'});}
  const b=await body(req);
 const command=hostCommands.then(async()=>{
 prune();
 const invalid=message=>Object.assign(new Error(message),{status:400});
 const hostToken=bearer(req.headers.authorization);
 if(b.action==='start'){await engineCapabilities(req.headers.authorization);disconnect(4004,'Session ended');if(session)activityAttempts.delete(session.token);const t=now();session={id:randomUUID(),token:secret(),hostAdmission:secret(),paused:false,control:false,waitingRoom:typeof b.waitingRoom==='boolean'?b.waitingRoom:false,expires:t+3600000,lastActive:t,hostToken,messages:[],annotations:[],lobby:new Map()};}
 else if(b.action==='end'){disconnect(4004,'Session ended');if(session)activityAttempts.delete(session.token);session=null;}
 else if(session&&['pause','permission'].includes(b.action)){if(b.action==='permission'&&typeof b.control!=='boolean')throw invalid('control must be a boolean');if(b.action==='pause'){session.paused=!session.paused;disconnect(session.paused?4002:4000,session.paused?'Session paused':'Session changed');}else{disconnect(4005,'Permissions changed');session.control=b.control;}}
 else if(session&&b.action==='waitingRoom'){if(typeof b.enabled!=='boolean')throw invalid('enabled must be a boolean');session.waitingRoom=b.enabled;if(!b.enabled){for(const entry of session.lobby.values()){if(entry.status==='pending'){entry.status='admitted';entry.admissionToken||=secret();}}}}
 else if(session&&b.action==='admit'){if(typeof b.guestId!=='string'||!b.guestId)throw invalid('guestId is required');const entry=session.lobby.get(b.guestId);if(!entry||entry.status!=='pending')throw Object.assign(new Error('Guest request not found'),{status:404});entry.status='admitted';entry.admissionToken=secret();}
 else if(session&&b.action==='deny'){if(typeof b.guestId!=='string'||!b.guestId)throw invalid('guestId is required');const entry=session.lobby.get(b.guestId);if(!entry)throw Object.assign(new Error('Guest request not found'),{status:404});entry.status='denied';entry.admissionToken=null;}
 else if(session&&b.action==='kick'){
  const target=typeof b.guestId==='string'&&b.guestId?b.guestId:(typeof b.peerId==='string'&&b.peerId?b.peerId:'');
  if(!target)throw invalid('guestId is required');
  let matched=false;
  const revokedGuestIds=new Set([target]);
  for(const [peerId,p] of [...peers]){
   if(peerId===target||p.guestId===target){
    matched=true;
    if(p.guestId)revokedGuestIds.add(p.guestId);
    peers.delete(peerId);
    if(controller===peerId)controller=null;
    p.socket.close(4006,'Removed by host');
    if(edge&&p.id)p.closeUpstream?.();else p.upstream?.close();
   }
  }
  for(const id of revokedGuestIds){
   const entry=session.lobby.get(id);
   if(entry){matched=true;entry.status='kicked';entry.admissionToken=null;}
  }
  if(!matched)throw Object.assign(new Error('Guest not found'),{status:404});
 }
 else throw invalid('Unknown action or no active session');
 return snapshot();});
 hostCommands=command.catch(()=>{});
 return send(200,await command);
 }await hostCommands;return send(200,snapshot());}
 if(url.pathname==='/lobby/join'){
  if(req.method!=='POST')return send(405,{error:'Method not allowed'});
  const token=bearer(req.headers.authorization);
  if(!activityAllowed(token))return send(403,{error:'This session link is invalid or expired.'});
  if(!lobbyJoinAllowed(req))return send(429,{error:'Too many join requests. Wait a minute and try again.'});
  const authorizedSession=session;
  const b=await body(req);
  prune();
  if(session!==authorizedSession||!activityAllowed(token))return send(403,{error:'This session link is invalid or expired.'});
  const name=sanitizeGuestName(b.name);
  if(!session.waitingRoom){
   session.lastActive=now();
   return send(200,{waitingRoom:false,status:'admitted',guestId:null,admissionToken:null,name});
  }
  let pendingCount=0;
  for(const entry of session.lobby.values())if(entry.status==='pending')pendingCount++;
  if(pendingCount>=32)return send(429,{error:'The waiting room is full. Try again in a moment.'});
  if(session.lobby.size>=128){
   for(const [id,entry] of session.lobby){
    if(entry.status==='denied'||entry.status==='kicked'){session.lobby.delete(id);if(session.lobby.size<128)break;}
   }
  }
  const guestId=randomUUID();
  session.lobby.set(guestId,{id:guestId,name,requestedAt:now(),status:'pending',admissionToken:null});
  session.lastActive=now();
  return send(202,{waitingRoom:true,guestId,status:'pending',name});
 }
 if(url.pathname==='/lobby/status'){
  if(req.method!=='GET')return send(405,{error:'Method not allowed'});
  const token=bearer(req.headers.authorization);
  if(!activityAllowed(token))return send(403,{error:'This session link is invalid or expired.'});
  const guestId=url.searchParams.get('guestId')||'';
  if(!guestId){
   if(!session.waitingRoom)return send(200,{waitingRoom:false,status:'admitted',admissionToken:null});
   return send(400,{error:'guestId is required.'});
  }
  const entry=session.lobby.get(guestId);
  if(!entry){
   if(!session.waitingRoom)return send(200,{waitingRoom:false,status:'admitted',admissionToken:null});
   return send(404,{error:'Waiting room request not found.'});
  }
  if(!session.waitingRoom&&entry.status==='pending'){entry.status='admitted';entry.admissionToken||=secret();}
  session.lastActive=now();
  if(entry.status==='pending')return send(200,{waitingRoom:true,status:'pending',name:entry.name});
  if(entry.status==='admitted')return send(200,{waitingRoom:session.waitingRoom,status:'admitted',admissionToken:entry.admissionToken,name:entry.name});
  if(entry.status==='denied')return send(403,{status:'denied',error:'The host declined your request to join.'});
  return send(403,{status:'kicked',error:'You were removed from this session by the host.'});
 }
 if(url.pathname==='/activity'){
  const token=bearer(req.headers.authorization);
  const admissionToken=typeof req.headers['x-admission-token']==='string'?req.headers['x-admission-token']:'';
  if(!activityAllowed(token)||!resolveAdmission(admissionToken).ok)return send(403,{error:'This session link is invalid or expired.'});
  if(req.method==='GET'){
   session.lastActive=now();
   return send(200,{messages:session.messages,annotations:session.annotations});
  }
  if(req.method!=='DELETE'&&req.method!=='POST')return send(405,{error:'Method not allowed'});
  if(!rateBucket(activityAttempts,token,60,60000))return send(429,{error:'Too many chat or annotation updates. Wait a minute and try again.'});
  if(req.method==='DELETE'){
   const authorizedSession=session;
   const request=await body(req);
   if(Object.keys(request).length)return send(400,{error:'Clearing annotations does not accept a request body.'});
   prune();
   if(session!==authorizedSession||!activityAllowed(token)||!resolveAdmission(admissionToken).ok)return send(403,{error:'Session access was revoked.'});
   session.annotations=[];
   session.lastActive=now();
   return send(200,{annotations:[]});
  }
  const authorizedSession=session;
  const b=await body(req,16384);
  prune();
  if(session!==authorizedSession||!activityAllowed(token)||!resolveAdmission(admissionToken).ok)return send(403,{error:'Session access was revoked.'});
  if(b.type==='message'){
   const name=typeof b.name==='string'?b.name.trim():'';
   const text=typeof b.text==='string'?b.text.trim():'';
   if(!name||name.length>32||/[\u0000-\u001f\u007f]/.test(name)||!text||text.length>1000||text.includes('\0'))
    return send(400,{error:'Chat messages need a name (up to 32 characters) and text (up to 1,000 characters).'});
   const message={id:randomUUID(),name,text,createdAt:now()};
   session.messages.push(message);
   if(session.messages.length>100)session.messages.shift();
   session.lastActive=now();
   return send(201,{message});
  }
  if(b.type==='annotation'){
   const colors=['#f8c56a','#f3736c','#7ab8ff'];
   if(!colors.includes(b.color)||!validPoints(b.points))return send(400,{error:'Annotations need a supported color and 2–256 normalized points.'});
   const annotation={id:randomUUID(),color:b.color,points:b.points,createdAt:now()};
   session.annotations.push(annotation);
   if(session.annotations.length>100)session.annotations.shift();
   session.lastActive=now();
   return send(201,{annotation});
  }
  return send(400,{error:'Activity type must be message or annotation.'});
 }
 if(url.pathname==='/clipboard'&&req.method==='POST'){
 const token=bearer(req.headers.authorization);
 if(!canStream(session,token,now(),peers.size>0)||!controller)return send(403,{error:'Control required'});
 if(!hasControllerCredential(req.headers['x-controller']))return send(403,{error:'Controller credential required'});
 const authorizedSession=session,authorizedController=controller;
 const b=await body(req);
 prune();
 if(session!==authorizedSession||controller!==authorizedController||!canStream(session,token,now(),peers.size>0)||!hasControllerCredential(req.headers['x-controller']))return send(403,{error:'Control was revoked'});
 if(b.read===true){
  let text;
  if(edge){const data=await rpc(agents.get(session.hostToken).ws,'clipboard');text=data.text;}
  else{text=await client.clipboard();}
  prune();
  if(session!==authorizedSession||controller!==authorizedController||!canStream(session,token,now(),peers.size>0)||!hasControllerCredential(req.headers['x-controller']))return send(403,{error:'Control was revoked'});
  if(typeof text!=='string')return send(503,{error:'Clipboard returned non-text data'});
  if(Buffer.byteLength(text,'utf8')>4096)return send(413,{error:'Clipboard text exceeds 4 KiB'});
  return send(200,{text});
 }
 if(typeof b.text!=='string'||b.text.includes('\0'))return send(400,{error:'Clipboard text must be a string without NUL characters'});
 if(edge)await rpc(agents.get(session.hostToken).ws,'setClipboard',{text:b.text});
 else await client.setClipboard(b.text);
 return send(200,{ok:true});
 }
 if(url.pathname==='/pair'&&req.method==='POST'&&edge){
  const ip=clientIp(req);
  if(!pairingAuthorized(req)){securityLog('pair_fail',{reason:'unauthorized_caller',ip:hashForAudit(ip)});return send(403,{error:'Forbidden'});}
  if(req.headers.origin&&req.headers.origin!==origin){securityLog('pair_fail',{reason:'origin',ip:hashForAudit(ip)});return send(403,{error:'Forbidden'});}
  if(!pairAllowed(req)){securityLog('pair_fail',{reason:'rate_limit',ip:hashForAudit(ip)});return send(429,{error:'Too many pairing attempts. Wait a minute and try again.'});}
  const b=await body(req);
  const code=normalizePairingCode(b.code||'');
  if(code.length!==8){securityLog('pair_fail',{reason:'invalid_code',ip:hashForAudit(ip)});return send(400,{error:'Enter the 8-character code from the Windows app'});}
  let matched=null,matchedKey=null;
  for(const [stored,entry] of pairings){
   if(pairingCodesMatch(stored,code)&&entry.expires>now()&&agentReady(entry.token)){matched=entry;matchedKey=stored;break;}
  }
  if(!matched){securityLog('pair_fail',{reason:'not_found',ip:hashForAudit(ip),code:hashForAudit(code)});return send(404,{error:'Code invalid or expired. Start sharing on Windows and try again.'});}
  pairings.delete(matchedKey);
  securityLog('pair_success',{ip:hashForAudit(ip),token:hashForAudit(matched.token)});
  return send(200,{endpoint,hostKey:matched.token});
 }
 return send(403,{error:'Unauthorized'});
 }catch(e){send(e.status||503,{error:e.message||'Relay unavailable'});}
});
const wss=new WebSocketServer({noServer:true,maxPayload:1024*1024,handleProtocols:()=> 'nsl1'});
server.on('upgrade',async(req,socket,head)=>{
 let u;try{u=new URL(req.url,'http://localhost');}catch{socket.write('HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n');socket.destroy();return;}
 const protocols=(req.headers['sec-websocket-protocol']||'').split(',').map(v=>v.trim());
 if(edge&&u.pathname===AGENT_PATH){
  const token=protocols.find(p=>p.startsWith('bearer.'))?.slice(7);
  if(!protocols.includes('nsl1')||!token||token.length<32){securityLog('agent_reject',{reason:'protocol',token:hashForAudit(token||'')});socket.write('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n');socket.destroy();return;}
  if(agentRegistration&&!equal(agentRegistration,agentRegistrationSecret(req.headers))){securityLog('agent_reject',{reason:'registration_secret',token:hashForAudit(token)});socket.write('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n');socket.destroy();return;}
  wss.handleUpgrade(req,socket,head,ws=>{securityLog('agent_connect',{token:hashForAudit(token)});attachAgent(token,ws);});
  return;
 }
 prune();
 const token=protocols.find(p=>p.startsWith('bearer.'))?.slice(7);
 const admissionToken=protocols.find(p=>p.startsWith('admit.'))?.slice(6)||'';
 const control=u.searchParams.get('control')==='1';
 if(!protocols.includes('nsl1')||req.headers.origin!==origin||u.pathname!==`/s/${session?.id}`||!canStream(session,token,now(),peers.size>0)||!resolveAdmission(admissionToken).ok||peers.size>=16||(control&&(!session.control||controller))){socket.write('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n');socket.destroy();return;}
 const attachPeer=(ws,upstream,id,admission)=>{
  const credential=secret();
  const peer={id,guestId:admission.guestId,name:admission.name,isHost:admission.isHost,socket:ws,upstream,credential,hostToken:session.hostToken,closeUpstream:()=>upstream.close?.()};
  peers.set(id,peer);session.lastActive=now();
  if(control)ws.send(JSON.stringify({credential}));
  if(!edge)upstream.on('message',(data,binary)=>{if(ws.readyState===1){if(ws.bufferedAmount>8*1024*1024)ws.close(1013,'Slow connection');else ws.send(data,{binary});}});
  ws.on('message',(data,binary)=>{prune();if(!session||upstream.readyState!==1||!binary||data.length<20)return;const type=data[5];if(type===2||(control&&controller===id&&session.control&&type===3)){if(edge)agents.get(session.hostToken).ws.send(streamFrame(id,data));else upstream.send(data,{binary:true});}});
  let closed=false;const finish=code=>{if(closed)return;closed=true;peers.delete(id);if(session)session.lastActive=now();if(controller===id)controller=null;const relayed=ws.readyState===1?relayCloseCode(code):null;if(ws.readyState===1)relayed?ws.close(relayed):ws.close();if(!edge&&upstream.readyState<2)upstream.close();else upstream.close?.();};ws.on('close',code=>finish(code));ws.on('error',()=>finish());if(!edge){upstream.on('close',code=>finish(code));upstream.on('error',()=>finish());}};
 if(!edge){
  wss.handleUpgrade(req,socket,head,ws=>{
  prune();
  const admission=resolveAdmission(admissionToken);
  if(!session||u.pathname!==`/s/${session.id}`||!canStream(session,token,now(),peers.size>0)||!admission.ok||peers.size>=16||(control&&(!session.control||controller))){ws.close(admission.ok?4000:4006,admission.ok?'Session changed':'Removed by host');return;}
  const id=randomUUID();if(control)controller=id;
  const engineUrl=configuredOrigin(env.ENGINE_URL||'http://127.0.0.1:8080','ENGINE_URL');
  const target=new URL(control?'/stream?take=1':'/stream?view=1',engineUrl);target.protocol=target.protocol==='https:'?'wss:':'ws:';
  const upstream=new WebSocket(target,['nsl1',...(env.ENGINE_TOKEN?[`bearer.${env.ENGINE_TOKEN}`]:[])]);
  attachPeer(ws,upstream,id,admission);
  });
  return;
 }
 wss.handleUpgrade(req,socket,head,async ws=>{
 prune();
 const admission=resolveAdmission(admissionToken);
 if(!session||u.pathname!==`/s/${session.id}`||!canStream(session,token,now(),peers.size>0)||!admission.ok||peers.size>=16||(control&&(!session.control||controller))){ws.close(admission.ok?4000:4006,admission.ok?'Session changed':'Removed by host');return;}
 const id=randomUUID();if(control)controller=id;
 let upstream;
 try{upstream=await openEngineStream(id,control,session.hostToken);}catch{if(controller===id)controller=null;ws.close(4000,'Engine unavailable');return;}
 const verified=resolveAdmission(admissionToken);
 if(!session||!verified.ok){if(controller===id)controller=null;upstream.close?.();ws.close(4006,'Removed by host');return;}
 attachPeer(ws,upstream,id,verified);
 });
});
const timer=setInterval(prune,10000);timer.unref();
return {server,close:async()=>{clearInterval(timer);disconnect(4004,'Session ended');wss.close();server.closeAllConnections();await new Promise(resolve=>server.close(resolve));}};
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
 const edge=process.env.GATEWAY_ROLE==='edge';
 const gateway=await createGateway();
 gateway.server.on('error',error=>{console.error(error.message);process.exitCode=1;});
 const bind=process.env.GATEWAY_BIND||(edge?'0.0.0.0':'127.0.0.1');
 const port=Number(process.env.GATEWAY_PORT||8090);
 gateway.server.listen(port,bind,()=>console.log(`Tandivue gateway ready on ${bind}:${port}${edge?' (edge)':''}`));
 for(const signal of ['SIGTERM','SIGINT'])process.once(signal,async()=>{await gateway.close();process.exit();});
}