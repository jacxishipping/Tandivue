import {test} from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import {once} from 'node:events';
import {WebSocket,WebSocketServer} from 'ws';
import {encodeAck,encodeInput} from 'screen-relay/protocol';
import {createGateway} from './server.mjs';

const origin='http://localhost:3000';
const hostToken='h'.repeat(64);
const engineToken='e'.repeat(64);
const wait=(emitter,event)=>once(emitter,event,{signal:AbortSignal.timeout(5000)});

async function fixture(t){
 let clipboard='engine clipboard';
 let gateway;
 const sockets=new Set();
 const engine=http.createServer(async(req,res)=>{
  res.setHeader('Content-Type','application/json');
  if(req.headers.authorization!==`Bearer ${engineToken}`){res.writeHead(401).end('{}');return;}
  if(req.url==='/capabilities'){res.end('{}');return;}
  if(req.url==='/clipboard'&&req.method==='GET'){res.end(JSON.stringify({text:clipboard}));return;}
  if(req.url==='/clipboard'&&req.method==='POST'){
   const chunks=[];for await(const chunk of req)chunks.push(chunk);
   const bytes=Buffer.concat(chunks);clipboard=bytes.toString('utf8');
   res.end(JSON.stringify({length:bytes.length}));return;
  }
  res.writeHead(404).end('{}');
 });
 const engineWss=new WebSocketServer({server:engine});
 engineWss.on('connection',socket=>sockets.add(socket));
 t.after(async()=>{
  for(const socket of sockets)socket.terminate();
  if(gateway)await gateway.close();
  await new Promise(resolve=>engineWss.close(resolve));
  engine.closeAllConnections();
  await new Promise(resolve=>engine.close(resolve));
 });
 await new Promise(resolve=>engine.listen(0,'127.0.0.1',resolve));
 gateway=await createGateway({HOST_TOKEN:hostToken,ENGINE_TOKEN:engineToken,ENGINE_URL:`http://127.0.0.1:${engine.address().port}`,WEB_ORIGIN:origin});
 await new Promise(resolve=>gateway.server.listen(0,'127.0.0.1',resolve));
 const base=`http://127.0.0.1:${gateway.server.address().port}`;
 async function command(action){
  const response=await fetch(base+'/host',{method:'POST',headers:{Authorization:`Bearer ${hostToken}`,'Content-Type':'application/json'},body:JSON.stringify(action)});
  assert.equal(response.status,200);return response.json();
 }
 const session=await command({action:'start'});
 const token=new URLSearchParams(new URL(session.link).hash.slice(1)).get('token');
 function connect(control=false,headers={}){
  const socket=new WebSocket(base.replace('http:','ws:')+`/s/${session.id}?control=${control?'1':'0'}`,['nsl1',`bearer.${token}`],{headers:{Origin:origin,...headers}});
  sockets.add(socket);socket.on('error',()=>{});return socket;
 }
 return {engineWss,command,connect,clipboard:async(body,credential)=>fetch(base+'/clipboard',{method:'POST',headers:{Authorization:`Bearer ${token}`,'X-Controller':credential||'','Content-Type':'application/json'},body:JSON.stringify(body)})};
}

test('real SDK and WebSockets preserve authenticated viewing, control, and clipboard', {timeout:15000},async t=>{
 const relay=await fixture(t);
 let connected=wait(relay.engineWss,'connection');
 const watching=relay.connect();await wait(watching,'open');
 let [upstream,request]=await connected;
 assert.equal(request.url,'/stream?view=1');
 assert.ok(request.headers['sec-websocket-protocol'].includes('bearer.'+engineToken));
 const frame=Buffer.from('encoded-screen-frame');
 let received=wait(watching,'message');upstream.send(frame);assert.deepEqual((await received)[0],frame);
 const input=Buffer.from(encodeInput({type:'pointerMove',x:0.25,y:0.5},1,1));
 const ack=Buffer.from(encodeAck(1,1));
 received=wait(upstream,'message');watching.send(input);watching.send(ack);assert.deepEqual((await received)[0],ack);
 const watchingClosed=wait(watching,'close');
 await relay.command({action:'permission',control:true});await watchingClosed;
 connected=wait(relay.engineWss,'connection');
 const controlling=relay.connect(true);const credentials=wait(controlling,'message');
 await wait(controlling,'open');const credential=JSON.parse((await credentials)[0].toString()).credential;
 [upstream,request]=await connected;assert.equal(request.url,'/stream?take=1');
 received=wait(upstream,'message');controlling.send(input);assert.deepEqual((await received)[0],input);
 assert.equal((await relay.clipboard({read:true})).status,403);
 const read=await relay.clipboard({read:true},credential);assert.equal(read.status,200);assert.deepEqual(await read.json(),{text:'engine clipboard'});
 assert.equal((await relay.clipboard({text:'hello 🌍'},credential)).status,200);
 assert.deepEqual(await (await relay.clipboard({read:true},credential)).json(),{text:'hello 🌍'});
 const second=relay.connect(true);const [,rejected]=await wait(second,'unexpected-response');
 assert.equal(rejected.statusCode,403);rejected.resume();second.terminate();
 const controllingClosed=wait(controlling,'close');await relay.command({action:'end'});await controllingClosed;
 assert.equal((await relay.clipboard({read:true},credential)).status,403);
});

test('real WebSocket handshake rejects an untrusted browser origin', {timeout:10000},async t=>{
 const relay=await fixture(t);const socket=relay.connect(false,{Origin:'https://foreign.example'});
 const [,response]=await wait(socket,'unexpected-response');
 assert.equal(response.statusCode,403);response.resume();socket.terminate();
});
