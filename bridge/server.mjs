import http from 'node:http';
import {randomUUID} from 'node:crypto';
import {pathToFileURL} from 'node:url';
import {secret,equal,bearer,isExpired,canStream} from './policy.mjs';

import {configuredOrigin} from './origin.mjs';

export async function createGateway(env=process.env, dependencies={}) {
const {WebSocketServer,WebSocket}=dependencies.ws||await import('ws');
const {createClient}=dependencies.sdk||await import('screen-relay');
const now=dependencies.now||Date.now;
const admin=env.HOST_TOKEN;
if(!admin||admin.length<32)throw Error('HOST_TOKEN must contain at least 32 characters');
const engine=configuredOrigin(env.ENGINE_URL||'http://127.0.0.1:8080','ENGINE_URL');
const client=createClient({url:engine,token:env.ENGINE_TOKEN,timeout:5000});
const origin=configuredOrigin(env.WEB_ORIGIN||'http://localhost:3000','WEB_ORIGIN');
const endpoint=configuredOrigin(env.PUBLIC_BRIDGE_URL||'http://localhost:8090','PUBLIC_BRIDGE_URL');
let session=null;const peers=new Map();let controller=null;let hostCommands=Promise.resolve();
function disconnect(code=4000,reason='Session changed'){for(const p of peers.values()){p.socket.close(code,reason);p.upstream.close();}peers.clear();controller=null;}
function prune(){if(session&&isExpired(session,peers.size>0,now())){disconnect(4004,'Session expired');session=null;}}
function snapshot(){prune();return session?{id:session.id,paused:session.paused,control:session.control,expires:session.expires,viewers:[...peers].map(([id])=>({id,name:'Browser '+id.slice(0,4),controlling:controller===id})),link:`${origin}/s/${session.id}#${new URLSearchParams({endpoint,token:session.token})}`}:{id:null,viewers:[]};}
function hasControllerCredential(header){const peer=controller?peers.get(controller):null;return !!peer&&equal(header,peer.credential);}
async function body(req){
 const chunks=[];let size=0;
 for await(const chunk of req){const bytes=Buffer.from(chunk);size+=bytes.length;if(size>4096)throw Object.assign(new Error('Request too large'),{status:413});chunks.push(bytes);}
 if(!size)return{};
 let value;try{value=JSON.parse(Buffer.concat(chunks).toString('utf8'));}catch{throw Object.assign(new Error('Invalid JSON body'),{status:400});}
 if(!value||typeof value!=='object'||Array.isArray(value))throw Object.assign(new Error('JSON body must be an object'),{status:400});
 return value;
}
const server=http.createServer(async(req,res)=>{
 res.setHeader('Cache-Control','no-store');res.setHeader('Access-Control-Allow-Origin',origin);res.setHeader('Vary','Origin');res.setHeader('Access-Control-Allow-Headers','Authorization, Content-Type, X-Controller');res.setHeader('Access-Control-Allow-Methods','GET, POST, OPTIONS');
 if(req.headers.origin&&req.headers.origin!==origin){res.writeHead(403).end();return;}
 if(req.headers.origin===origin&&req.headers['access-control-request-private-network']==='true'){res.setHeader('Access-Control-Allow-Private-Network','true');}
 if(req.method==='OPTIONS'){res.writeHead(204).end();return;}
 prune();
 const host=equal(bearer(req.headers.authorization),admin);
 const send=(status,data)=>res.writeHead(status,{'Content-Type':'application/json'}).end(JSON.stringify(data));
 let url;try{url=new URL(req.url,'http://localhost');}catch{return send(400,{error:'Invalid request URL'});}
 try{
 if(url.pathname==='/host'&&host){
 if(!['GET','POST'].includes(req.method))return send(405,{error:'Method not allowed'});
 if(req.method==='POST'){const b=await body(req);
 const command=hostCommands.then(async()=>{
 prune();
 const invalid=message=>Object.assign(new Error(message),{status:400});
 if(b.action==='start'){await client.capabilities();disconnect(4004,'Session ended');const t=now();session={id:randomUUID(),token:secret(),paused:false,control:false,expires:t+3600000,lastActive:t};}
 else if(b.action==='end'){disconnect(4004,'Session ended');session=null;}
 else if(session&&['pause','permission'].includes(b.action)){if(b.action==='permission'&&typeof b.control!=='boolean')throw invalid('control must be a boolean');if(b.action==='pause'){session.paused=!session.paused;disconnect(session.paused?4002:4000,session.paused?'Session paused':'Session changed');}else{disconnect(4005,'Permissions changed');session.control=b.control;}}
 else throw invalid('Unknown action or no active session');
 return snapshot();});
 hostCommands=command.catch(()=>{});
 return send(200,await command);
 }await hostCommands;return send(200,snapshot());}
 if(url.pathname==='/clipboard'&&req.method==='POST'){
 const token=bearer(req.headers.authorization);
 if(!canStream(session,token,now(),peers.size>0)||!controller)return send(403,{error:'Control required'});
 // Bind clipboard access to the controller-specific credential returned over its socket.
 if(!hasControllerCredential(req.headers['x-controller']))return send(403,{error:'Controller credential required'});
 const authorizedSession=session,authorizedController=controller;
 const b=await body(req);
 prune();
 if(session!==authorizedSession||controller!==authorizedController||!canStream(session,token,now(),peers.size>0)||!hasControllerCredential(req.headers['x-controller']))return send(403,{error:'Control was revoked'});
 if(b.read===true){const text=await client.clipboard();prune();if(session!==authorizedSession||controller!==authorizedController||!canStream(session,token,now(),peers.size>0)||!hasControllerCredential(req.headers['x-controller']))return send(403,{error:'Control was revoked'});if(typeof text!=='string')return send(503,{error:'Clipboard returned non-text data'});if(Buffer.byteLength(text,'utf8')>4096)return send(413,{error:'Clipboard text exceeds 4 KiB'});return send(200,{text});}
 if(typeof b.text!=='string'||b.text.includes('\0'))return send(400,{error:'Clipboard text must be a string without NUL characters'});await client.setClipboard(b.text);return send(200,{ok:true});}
 return send(403,{error:'Unauthorized'});
 }catch(e){send(e.status||503,{error:e.message||'Relay unavailable'});}
});
const wss=new WebSocketServer({noServer:true,maxPayload:1024*1024,handleProtocols:()=> 'nsl1'});
server.on('upgrade',(req,socket,head)=>{
 let u;try{u=new URL(req.url,'http://localhost');}catch{socket.write('HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n');socket.destroy();return;}
 prune();
 const protocols=(req.headers['sec-websocket-protocol']||'').split(',').map(v=>v.trim());
 const token=protocols.find(p=>p.startsWith('bearer.'))?.slice(7);const control=u.searchParams.get('control')==='1';
 if(!protocols.includes('nsl1')||req.headers.origin!==origin||u.pathname!==`/s/${session?.id}`||!canStream(session,token,now(),peers.size>0)||peers.size>=16||(control&&(!session.control||controller))){socket.write('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n');socket.destroy();return;}
 wss.handleUpgrade(req,socket,head,ws=>{
 prune();
 if(!session||u.pathname!==`/s/${session.id}`||!canStream(session,token,now(),peers.size>0)||peers.size>=16||(control&&(!session.control||controller))){ws.close(4000,'Session changed');return;}
 const id=randomUUID();if(control)controller=id;
 const target=new URL(control?'/stream?take=1':'/stream?view=1',engine);target.protocol=target.protocol==='https:'?'wss:':'ws:';
 const upstream=new WebSocket(target,['nsl1',...(env.ENGINE_TOKEN?[`bearer.${env.ENGINE_TOKEN}`]:[])]);
 const credential=secret();peers.set(id,{socket:ws,upstream,credential});session.lastActive=now();
 if(control)ws.send(JSON.stringify({credential}));
 upstream.on('message',(data,binary)=>{if(ws.readyState===1){if(ws.bufferedAmount>8*1024*1024)ws.close(1013,'Slow connection');else ws.send(data,{binary});}});
 ws.on('message',(data,binary)=>{prune();if(!session||upstream.readyState!==1||!binary||data.length<20)return;const type=data[5];if(type===2||(control&&controller===id&&session.control&&type===3))upstream.send(data,{binary:true});});
 let closed=false;const close=()=>{if(closed)return;closed=true;peers.delete(id);if(session)session.lastActive=now();if(controller===id)controller=null;ws.close();upstream.close();};ws.on('close',close);ws.on('error',close);upstream.on('close',close);upstream.on('error',close);
 });
});
const timer=setInterval(prune,10000);timer.unref();
return {server,close:async()=>{clearInterval(timer);disconnect(4004,'Session ended');wss.close();server.closeAllConnections();await new Promise(resolve=>server.close(resolve));}};
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
 const gateway=await createGateway();
 gateway.server.on('error',error=>{console.error(error.message);process.exitCode=1;});
 gateway.server.listen(8090,'127.0.0.1',()=>console.log('Tandivue gateway ready on 8090'));
 for(const signal of ['SIGTERM','SIGINT'])process.once(signal,async()=>{await gateway.close();process.exit();});
}
