import {test} from 'node:test';
import assert from 'node:assert/strict';
import {EventEmitter} from 'node:events';
import {request as httpRequest} from 'node:http';
import {createGateway} from './server.mjs';
class FakeWSS {close(){}}
const key='a'.repeat(64);
async function setup(t,capabilities=async()=>({}),ws={WebSocketServer:FakeWSS,WebSocket:EventEmitter},env={},sdkMethods={}){const gateway=await createGateway({...env,HOST_TOKEN:key},{ws,sdk:{createClient:()=>({capabilities,...sdkMethods})}});await new Promise(resolve=>gateway.server.listen(0,'127.0.0.1',resolve));t.after(()=>gateway.close());const base=`http://127.0.0.1:${gateway.server.address().port}`;return {gateway,base,call:async(action,overrides={})=>{const r=await fetch(base+'/host',{method:action?'POST':'GET',headers:{Authorization:`Bearer ${key}`,'Content-Type':'application/json',...overrides},...(action?{body:JSON.stringify(action)}:{})});return {status:r.status,data:await r.json()};}};}
test('host lifecycle preserves token across pause, rotates on restart, and ends',async t=>{const {call}=await setup(t);assert.equal((await call()).data.id,null);const start=(await call({action:'start'})).data;assert.equal(start.control,false);const hash=new URLSearchParams(new URL(start.link).hash.slice(1));assert.equal(hash.get('token').length,64);assert.equal((await call({action:'pause'})).data.paused,true);assert.equal((await call({action:'pause'})).data.link,start.link);assert.equal((await call({action:'permission',control:true})).data.control,true);const restart=(await call({action:'start'})).data;assert.notEqual(restart.id,start.id);assert.notEqual(restart.link,start.link);assert.equal((await call({action:'end'})).data.id,null);});
test('session activity authorizes chat and annotations with the private session token',async t=>{
 const {call,base}=await setup(t);
 const session=(await call({action:'start'})).data;
 const token=new URLSearchParams(new URL(session.link).hash.slice(1)).get('token');
 const request=(method,body,authorization=`Bearer ${token}`)=>fetch(base+'/activity',{method,headers:{Authorization:authorization,'Content-Type':'application/json'},...(body?{body:JSON.stringify(body)}:{})});
 assert.equal((await request('GET')).status,200);
 assert.equal((await request('GET',null,'Bearer wrong')).status,403);
 const message=await request('POST',{type:'message',name:'Participant 1',text:'Hello'});
 assert.equal(message.status,201);
 assert.equal((await message.json()).message.text,'Hello');
 const annotation=await request('POST',{type:'annotation',color:'#f8c56a',points:[[0.1,0.2],[0.8,0.9]]});
 assert.equal(annotation.status,201);
 let activity=await (await request('GET')).json();
 assert.equal(activity.messages.length,1);
 assert.equal(activity.annotations.length,1);
 assert.equal((await request('DELETE',{type:'annotations'})).status,400);
 for(const body of [
  {type:'message',name:'',text:'Hello'},
  {type:'message',name:'Participant',text:' '},
  {type:'message',name:'x'.repeat(33),text:'Hello'},
  {type:'message',name:'Participant',text:'x'.repeat(1001)},
  {type:'annotation',color:'#ffffff',points:[[0,0],[1,1]]},
  {type:'annotation',color:'#f8c56a',points:[[0,0],[1,1.1]]},
  {type:'annotation',color:'#f8c56a',points:[[0,0]]},
 ])
  assert.equal((await request('POST',body)).status,400);
 assert.equal((await request('DELETE')).status,200);
 activity=await (await request('GET')).json();
 assert.equal(activity.messages.length,1);
 assert.equal(activity.annotations.length,0);
 await call({action:'start'});
 assert.equal((await request('GET')).status,403);
});
test('host rejects wrong tokens, foreign origins, and invalid permission types',async t=>{const {call,base}=await setup(t);assert.equal((await call(null,{Authorization:'Bearer wrong'})).status,403);const foreign=await fetch(base+'/host',{headers:{Origin:'https://foreign.example',Authorization:'Bearer '+key}});assert.equal(foreign.status,403);await call({action:'start'});assert.equal((await call({action:'permission',control:'false'})).status,400);});
test('failed engine probe does not create a session',async t=>{const {call}=await setup(t,async()=>{throw Error('Engine offline');});const response=await call({action:'start'});assert.equal(response.status,503);assert.match(response.data.error,/offline/);assert.equal((await call()).data.id,null);});
test('upgrade denies untrusted origin and paused sessions before handshake',async t=>{const {call,gateway}=await setup(t);const s=(await call({action:'start'})).data;const token=new URLSearchParams(new URL(s.link).hash.slice(1)).get('token');function denied(origin){let destroyed=false;const socket={write(){},destroy(){destroyed=true;}};gateway.server.emit('upgrade',{url:`/s/${s.id}`,headers:{origin,'sec-websocket-protocol':`nsl1, bearer.${token}`}},socket,Buffer.alloc(0));assert.equal(destroyed,true);}denied('https://foreign.example');await call({action:'pause'});denied('http://localhost:3000');await call({action:'end'});denied('http://localhost:3000');});

test('gateway filters watching input and reserves only one controller',async t=>{
 const upstreams=[];let accepted;
 class Peer extends EventEmitter {readyState=1;bufferedAmount=0;sent=[];send(data){this.sent.push(data);}close(){if(this.readyState!==3){this.readyState=3;this.emit('close');}}}
 class Upstream extends Peer {constructor(){super();upstreams.push(this);}}
 class WSS extends FakeWSS {handleUpgrade(req,socket,head,callback){accepted=new Peer();callback(accepted);}}
 const {call,gateway}=await setup(t,async()=>({}),{WebSocketServer:WSS,WebSocket:Upstream});
 const session=(await call({action:'start'})).data;
 const token=new URLSearchParams(new URL(session.link).hash.slice(1)).get('token');
 function connect(control){let denied=false;gateway.server.emit('upgrade',{url:`/s/${session.id}?control=${control?'1':'0'}`,headers:{origin:'http://localhost:3000','sec-websocket-protocol':`nsl1, bearer.${token}`}}, {write(){},destroy(){denied=true;}},Buffer.alloc(0));return {denied,peer:accepted};}
 assert.equal(connect(true).denied,true);
 const watching=connect(false).peer;const input=Buffer.alloc(36);input[5]=3;
 watching.emit('message',input,true);assert.equal(upstreams[0].sent.length,0);
 const ack=Buffer.alloc(20);ack[5]=2;watching.emit('message',ack,true);assert.equal(upstreams[0].sent.length,1);
 await call({action:'permission',control:true});assert.equal(watching.readyState,3);
 const controlling=connect(true).peer;const owner=upstreams.at(-1);
 assert.equal(connect(true).denied,true);
 controlling.emit('message',input,true);assert.equal(owner.sent.length,1);
 await call({action:'permission',control:false});assert.equal(controlling.readyState,3);
 assert.equal(connect(true).denied,true);
});

test('ending during an engine probe cannot resurrect a session',async t=>{
 let release,entered;
 const probing=new Promise(resolve=>{entered=resolve;});
 const engineReady=new Promise(resolve=>{release=resolve;});
 const {call,gateway}=await setup(t,async()=>{entered();await engineReady;return {};});
 const starting=call({action:'start'});
 await probing;
 let received;
 const endingReceived=new Promise(resolve=>{received=resolve;});
 gateway.server.once('request',()=>received());
 const ending=call({action:'end'});
 await endingReceived;
 await new Promise(resolve=>setImmediate(resolve));
 await new Promise(resolve=>setImmediate(resolve));
 release();
 assert.equal((await starting).status,200);
 assert.equal((await ending).data.id,null);
 assert.equal((await call()).data.id,null);
});



test('normalizes local origins and rejects insecure remote endpoints',async t=>{
 const {call,base}=await setup(t,async()=>({}),undefined,{WEB_ORIGIN:'http://localhost:3000/',PUBLIC_BRIDGE_URL:'http://localhost:8090/'});
 const response=await fetch(base+'/host',{headers:{Authorization:`Bearer ${key}`,Origin:'http://localhost:3000'}});
 assert.equal(response.status,200);
 assert.equal(response.headers.get('access-control-allow-origin'),'http://localhost:3000');
 const session=(await call({action:'start'})).data;
 assert.match(session.link,/^http:\/\/localhost:3000\/s\//);
 assert.equal(new URLSearchParams(new URL(session.link).hash.slice(1)).get('endpoint'),'http://localhost:8090');
 const make=env=>createGateway({...env,HOST_TOKEN:key},{ws:{WebSocketServer:FakeWSS,WebSocket:EventEmitter},sdk:{createClient:()=>({capabilities:async()=>({})})}});
 await assert.rejects(make({PUBLIC_BRIDGE_URL:'http://remote.example'}),/PUBLIC_BRIDGE_URL must use HTTPS/);
 await assert.rejects(make({WEB_ORIGIN:'http://remote.example'}),/WEB_ORIGIN must use HTTPS/);
});

test('reports malformed JSON as a client error',async t=>{
 const {base}=await setup(t);
 const response=await fetch(base+'/host',{method:'POST',headers:{Authorization:`Bearer ${key}`,'Content-Type':'application/json'},body:'{'});
 assert.equal(response.status,400);
 assert.deepEqual(await response.json(),{error:'Invalid JSON body'});
});

function socketDoubles(){
 const peers=[];
 class Peer extends EventEmitter {readyState=1;bufferedAmount=0;sent=[];send(value){this.sent.push(value);}close(){if(this.readyState!==3){this.readyState=3;this.emit('close');}}}
 class WSS extends FakeWSS {handleUpgrade(req,socket,head,callback){const peer=new Peer();peers.push(peer);callback(peer);}}
 return {dependencies:{WebSocketServer:WSS,WebSocket:Peer},connect(gateway,session,control=false){
  const token=new URLSearchParams(new URL(session.link).hash.slice(1)).get('token');let denied=false;
  gateway.server.emit('upgrade',{url:`/s/${session.id}?control=${control?'1':'0'}`,headers:{origin:'http://localhost:3000','sec-websocket-protocol':`nsl1, bearer.${token}`}},{write(){},destroy(){denied=true;}},Buffer.alloc(0));
  return denied?null:peers.at(-1);
 }};
}

async function clipboardSetup(t,methods={}){
 const sockets=socketDoubles();const state=await setup(t,async()=>({}),sockets.dependencies,{},methods);
 await state.call({action:'start'});
 const session=(await state.call({action:'permission',control:true})).data;
 const peer=sockets.connect(state.gateway,session,true);
 const credential=JSON.parse(peer.sent[0]).credential;
 const token=new URLSearchParams(new URL(session.link).hash.slice(1)).get('token');
 const headers={Authorization:`Bearer ${token}`,'Content-Type':'application/json','X-Controller':credential};
 return {...state,session,peer,headers,clipboard:(body,override={})=>fetch(state.base+'/clipboard',{method:'POST',headers:{...headers,...override},body:JSON.stringify(body)})};
}

test('rejects non-object JSON and oversized UTF-8 request bodies',async t=>{
 const {base}=await setup(t);
 for(const body of ['null','[]','true','42','\"text\"']){
  const response=await fetch(base+'/host',{method:'POST',headers:{Authorization:`Bearer ${key}`,'Content-Type':'application/json'},body});
  assert.equal(response.status,400);
 }
 const response=await fetch(base+'/host',{method:'POST',headers:{Authorization:`Bearer ${key}`,'Content-Type':'application/json'},body:JSON.stringify({action:'start',padding:'\u00e9'.repeat(2500)})});
 assert.equal(response.status,413);
});

test('clipboard requires the current controller credential',async t=>{
 let reads=0;const writes=[];
 const state=await clipboardSetup(t,{clipboard:async()=>{reads++;return 'remote';},setClipboard:async text=>writes.push(text)});
 assert.equal((await state.clipboard({read:true},{'X-Controller':''})).status,403);
 assert.equal((await state.clipboard({text:'blocked'},{'X-Controller':'wrong'})).status,403);
 assert.equal(reads,0);assert.deepEqual(writes,[]);
 const response=await state.clipboard({read:true});assert.equal(response.status,200);assert.deepEqual(await response.json(),{text:'remote'});
 assert.equal((await state.clipboard({text:'local'})).status,200);assert.deepEqual(writes,['local']);
 await state.call({action:'permission',control:false});
 assert.equal((await state.clipboard({read:true})).status,403);assert.equal(reads,1);
});

test('revocation during an engine clipboard read does not disclose text',async t=>{
 let entered,release;const reading=new Promise(resolve=>{entered=resolve;});const remote=new Promise(resolve=>{release=resolve;});
 const state=await clipboardSetup(t,{clipboard:async()=>{entered();return remote;}});
 const pending=state.clipboard({read:true});await reading;
 await state.call({action:'permission',control:false});release('private remote text');
 const response=await pending;assert.equal(response.status,403);assert.deepEqual(await response.json(),{error:'Control was revoked'});
});

test('clipboard rejects over-limit reads and invalid text',async t=>{
 let writes=0;const state=await clipboardSetup(t,{clipboard:async()=> 'x'.repeat(65537),setClipboard:async()=>{writes++;}});
 const response=await state.clipboard({read:true});assert.equal(response.status,413);
 assert.deepEqual(await response.json(),{error:'Clipboard text exceeds 64 KiB'});
 for(const value of [null,17,'\0'])assert.equal((await state.clipboard({text:value})).status,400);
 assert.equal(writes,0);
});

test('clipboard preserves UTF-8 split between HTTP chunks',async t=>{
 let received;const state=await clipboardSetup(t,{setClipboard:async text=>{received=text;}});
 const payload=Buffer.from(JSON.stringify({text:'\u00e9'}));const position=payload.indexOf(0xc3)+1;
 const response=await new Promise((resolve,reject)=>{
  const request=httpRequest(state.base+'/clipboard',{method:'POST',headers:state.headers},res=>{res.resume();res.on('end',()=>resolve(res.statusCode));});
  request.on('error',reject);request.write(payload.subarray(0,position));setImmediate(()=>request.end(payload.subarray(position)));
 });
 assert.equal(response,200);assert.equal(received,'\u00e9');
});


test('malformed HTTP and upgrade targets return 400 without crashing the gateway',async t=>{
 const {base,call}=await setup(t);
 async function invalidTarget(headers){
  return new Promise((resolve,reject)=>{
   const request=httpRequest(base,{path:'http://[',headers},response=>{response.resume();response.on('end',()=>resolve(response.statusCode));});
   request.on('error',reject);request.end();
  });
 }
 assert.equal(await invalidTarget({}),400);
 assert.equal(await invalidTarget({Connection:'Upgrade',Upgrade:'websocket'}),400);
 assert.equal((await call()).status,200);
});

test('gateway rejects raw tokens without Bearer prefix and answers PNA preflight for exact origin',async t=>{
 const {base}=await setup(t,async()=>({}),undefined,{WEB_ORIGIN:'https://tandivue.vercel.app'});
 const raw=await fetch(base+'/host',{headers:{Authorization:key}});
 assert.equal(raw.status,403);
 const pna=await fetch(base+'/host',{method:'OPTIONS',headers:{Origin:'https://tandivue.vercel.app','Access-Control-Request-Private-Network':'true'}});
 assert.equal(pna.status,204);
 assert.equal(pna.headers.get('access-control-allow-origin'),'https://tandivue.vercel.app');
 assert.equal(pna.headers.get('access-control-allow-private-network'),'true');
 const foreignPna=await fetch(base+'/host',{method:'OPTIONS',headers:{Origin:'https://evil.example','Access-Control-Request-Private-Network':'true'}});
 assert.equal(foreignPna.status,403);
 assert.equal(foreignPna.headers.get('access-control-allow-private-network'),null);
});

test('gateway immediately enforces hard expiry, idle timeout, and distinct close codes',async t=>{
 let clock=1_000_000;
 const closedCodes=[];
 class Peer extends EventEmitter {readyState=1;bufferedAmount=0;sent=[];send(v){this.sent.push(v);}close(code){if(this.readyState!==3){this.readyState=3;if(code)closedCodes.push(code);this.emit('close');}}}
 const peers=[];
 class WSS extends FakeWSS {handleUpgrade(req,socket,head,cb){const p=new Peer();peers.push(p);cb(p);}}
 const gateway=await createGateway({HOST_TOKEN:key},{ws:{WebSocketServer:WSS,WebSocket:Peer},sdk:{createClient:()=>({capabilities:async()=>({})})},now:()=>clock});
 await new Promise(resolve=>gateway.server.listen(0,'127.0.0.1',resolve));
 t.after(()=>gateway.close());
 const base=`http://127.0.0.1:${gateway.server.address().port}`;
 const call=async(action)=>fetch(base+'/host',{method:action?'POST':'GET',headers:{Authorization:`Bearer ${key}`,'Content-Type':'application/json'},...(action?{body:JSON.stringify(action)}:{})}).then(async r=>({status:r.status,data:await r.json()}));
 const connect=session=>{
  const token=new URLSearchParams(new URL(session.link).hash.slice(1)).get('token');let denied=false;
  gateway.server.emit('upgrade',{url:`/s/${session.id}`,headers:{origin:'http://localhost:3000','sec-websocket-protocol':`nsl1, bearer.${token}`}},{write(){},destroy(){denied=true;}},Buffer.alloc(0));
  return denied?null:peers.at(-1);
 };
 const s1=(await call({action:'start'})).data;
 assert.ok(connect(s1));
 await call({action:'pause'});
 assert.equal(closedCodes.at(-1),4002);
 await call({action:'pause'});
 assert.ok(connect(s1));
 await call({action:'permission',control:true});
 assert.equal(closedCodes.at(-1),4005);
 clock+=15*60000+1;
 assert.equal((await call()).data.id,null);
 assert.equal(connect(s1),null);
 const s2=(await call({action:'start'})).data;
 const active=connect(s2);
 assert.ok(active);
 clock+=3600000+1;
 const ack=Buffer.alloc(20);ack[5]=2;
 active.emit('message',ack,true);
 assert.equal(active.readyState,3);
 assert.equal(closedCodes.at(-1),4004);
 assert.equal((await call()).data.id,null);
});

test('gateway rejects a public URL that matches the web origin',async()=>{
 await assert.rejects(()=>createGateway({HOST_TOKEN:key,WEB_ORIGIN:'https://tandivue.vercel.app',PUBLIC_BRIDGE_URL:'https://tandivue.vercel.app'}),/tunnel to this PC/);
});

test('engine close code is forwarded to the viewer',async t=>{
 const upstreams=[];let accepted;const codes=[];
 class Peer extends EventEmitter {readyState=1;bufferedAmount=0;sent=[];send(v){this.sent.push(v);}close(code){if(this.readyState!==3){this.readyState=3;if(code)codes.push(code);this.emit('close',code);}}}
 class Upstream extends Peer {constructor(){super();upstreams.push(this);}}
 class WSS extends FakeWSS {handleUpgrade(req,socket,head,cb){accepted=new Peer();cb(accepted);}}
 const {call,gateway}=await setup(t,async()=>({}),{WebSocketServer:WSS,WebSocket:Upstream});
 const session=(await call({action:'start'})).data;
 const token=new URLSearchParams(new URL(session.link).hash.slice(1)).get('token');
 gateway.server.emit('upgrade',{url:`/s/${session.id}`,headers:{origin:'http://localhost:3000','sec-websocket-protocol':`nsl1, bearer.${token}`}},{write(){},destroy(){}},Buffer.alloc(0));
 upstreams[0].emit('close',4001);
 assert.deepEqual(codes,[4001]);
 assert.equal(accepted.readyState,3);
});
