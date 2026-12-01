import {test} from 'node:test';
import assert from 'node:assert/strict';
import {EventEmitter} from 'node:events';
import {createGateway} from './server.mjs';
import {classifyClose} from '../web/lib/stream-input.mjs';

class FakeWSS { close(){} }

function createSocketDoubles(){
 const peers=[];
 class Peer extends EventEmitter {
  readyState=1;
  bufferedAmount=0;
  sent=[];
  closedWith=null;
  send(value){ this.sent.push(value); }
  close(code,reason){
   if(this.readyState!==3){
    this.readyState=3;
    this.closedWith={code,reason};
    this.emit('close',code);
   }
  }
 }
 class WSS extends FakeWSS {
  handleUpgrade(req,socket,head,callback){
   const peer=new Peer();
   peers.push(peer);
   callback(peer);
  }
 }
 return {
  ws:{WebSocketServer:WSS,WebSocket:Peer},
  connect(gateway,session,options={}){
   const token=new URLSearchParams(new URL(session.link).hash.slice(1)).get('token');
   const protocols=['nsl1',`bearer.${token}`];
   if(options.admissionToken)protocols.push(`admit.${options.admissionToken}`);
   let denied=false;
   gateway.server.emit(
    'upgrade',
    {
     url:`/s/${session.id}?control=${options.control?'1':'0'}`,
     headers:{origin:'http://localhost:3000','sec-websocket-protocol':protocols.join(', ')}
    },
    {write(){},destroy(){denied=true;}},
    Buffer.alloc(0)
   );
   return denied?null:peers.at(-1);
  }
 };
}

const key='b'.repeat(64);

async function setup(t, doubles=createSocketDoubles()){
 const gateway=await createGateway(
  {HOST_TOKEN:key},
  {ws:doubles.ws,sdk:{createClient:()=>({capabilities:async()=>({})})}}
 );
 await new Promise(resolve=>gateway.server.listen(0,'127.0.0.1',resolve));
 t.after(()=>gateway.close());
 const base=`http://127.0.0.1:${gateway.server.address().port}`;
 const host=async(body)=>{
  const r=await fetch(base+'/host',{
   method:body?'POST':'GET',
   headers:{Authorization:`Bearer ${key}`,'Content-Type':'application/json'},
   ...(body?{body:JSON.stringify(body)}:{})
  });
  return {status:r.status,data:await r.json()};
 };
 return {gateway,base,host,doubles};
}

test('waiting room gates stream upgrades and activity until host admits guest',async t=>{
 const {gateway,base,host,doubles}=await setup(t);
 const started=(await host({action:'start',waitingRoom:true})).data;
 assert.equal(started.waitingRoom,true);
 assert.equal(typeof started.hostAdmissionToken,'string');
 assert.equal(started.hostAdmissionToken.length,64);
 const token=new URLSearchParams(new URL(started.link).hash.slice(1)).get('token');

 // Unapproved guest cannot connect or read /activity
 assert.equal(doubles.connect(gateway,started),null);
 const blockedActivity=await fetch(base+'/activity',{headers:{Authorization:`Bearer ${token}`}});
 assert.equal(blockedActivity.status,403);

 // Host dashboard preview using hostAdmissionToken IS admitted
 const preview=doubles.connect(gateway,started,{admissionToken:started.hostAdmissionToken});
 assert.ok(preview);

 // Guest joins lobby
 const joinRes=await fetch(base+'/lobby/join',{
  method:'POST',
  headers:{Authorization:`Bearer ${token}`,'Content-Type':'application/json'},
  body:JSON.stringify({name:'  Alice\tSmith  '})
 });
 assert.equal(joinRes.status,202);
 const joined=await joinRes.json();
 assert.equal(joined.status,'pending');
 assert.equal(joined.name,'Alice Smith');

 // Host sees Alice in lobby
 const snap=(await host()).data;
 assert.equal(snap.lobby.length,1);
 assert.equal(snap.lobby[0].id,joined.guestId);
 assert.equal(snap.lobby[0].name,'Alice Smith');

 // Polling status before approval returns pending
 const pendingStatus=await (await fetch(`${base}/lobby/status?guestId=${joined.guestId}`,{headers:{Authorization:`Bearer ${token}`}})).json();
 assert.equal(pendingStatus.status,'pending');

 // Host admits Alice
 const admittedSnap=(await host({action:'admit',guestId:joined.guestId})).data;
 assert.equal(admittedSnap.lobby.length,0);

 // Alice polls status and gets admissionToken
 const statusRes=await fetch(`${base}/lobby/status?guestId=${joined.guestId}`,{headers:{Authorization:`Bearer ${token}`}});
 assert.equal(statusRes.status,200);
 const statusData=await statusRes.json();
 assert.equal(statusData.status,'admitted');
 assert.equal(typeof statusData.admissionToken,'string');
 assert.equal(statusData.admissionToken.length,64);

 // Alice can now open stream and read /activity
 const alicePeer=doubles.connect(gateway,started,{admissionToken:statusData.admissionToken});
 assert.ok(alicePeer);
 const okActivity=await fetch(base+'/activity',{headers:{Authorization:`Bearer ${token}`,'X-Admission-Token':statusData.admissionToken}});
 assert.equal(okActivity.status,200);

 // Snapshot lists Alice by name
 const withAlice=(await host()).data;
 const aliceViewer=withAlice.viewers.find(v=>v.guestId===joined.guestId);
 assert.ok(aliceViewer);
 assert.equal(aliceViewer.name,'Alice Smith');

 // Host kicks Alice -> closes socket with 4006 and revokes admission token
 const afterKick=(await host({action:'kick',guestId:joined.guestId})).data;
 assert.equal(alicePeer.closedWith?.code,4006);
 assert.equal(afterKick.viewers.some(v=>v.guestId===joined.guestId),false);
 assert.equal(doubles.connect(gateway,started,{admissionToken:statusData.admissionToken}),null);
 const kickedActivity=await fetch(base+'/activity',{headers:{Authorization:`Bearer ${token}`,'X-Admission-Token':statusData.admissionToken}});
 assert.equal(kickedActivity.status,403);
 const kickedStatus=await fetch(`${base}/lobby/status?guestId=${joined.guestId}`,{headers:{Authorization:`Bearer ${token}`}});
 assert.equal(kickedStatus.status,403);
 assert.equal((await kickedStatus.json()).status,'kicked');
});

test('host can deny pending guest and disabling waiting room auto-admits remaining lobby',async t=>{
 const {base,host}=await setup(t);
 const started=(await host({action:'start',waitingRoom:true})).data;
 const token=new URLSearchParams(new URL(started.link).hash.slice(1)).get('token');

 const bob=await (await fetch(base+'/lobby/join',{
  method:'POST',
  headers:{Authorization:`Bearer ${token}`,'Content-Type':'application/json'},
  body:JSON.stringify({name:'Bob'})
 })).json();
 const carol=await (await fetch(base+'/lobby/join',{
  method:'POST',
  headers:{Authorization:`Bearer ${token}`,'Content-Type':'application/json'},
  body:JSON.stringify({name:'Carol'})
 })).json();

 // Deny Bob
 await host({action:'deny',guestId:bob.guestId});
 const bobStatus=await fetch(`${base}/lobby/status?guestId=${bob.guestId}`,{headers:{Authorization:`Bearer ${token}`}});
 assert.equal(bobStatus.status,403);
 assert.equal((await bobStatus.json()).status,'denied');

 // Turn off waiting room -> Carol is auto-admitted
 const toggled=(await host({action:'waitingRoom',enabled:false})).data;
 assert.equal(toggled.waitingRoom,false);
 assert.equal(toggled.lobby.length,0);
 const carolStatus=await fetch(`${base}/lobby/status?guestId=${carol.guestId}`,{headers:{Authorization:`Bearer ${token}`}});
 assert.equal(carolStatus.status,200);
 const carolData=await carolStatus.json();
 assert.equal(carolData.status,'admitted');
 assert.ok(carolData.admissionToken);
});

test('lobby join admits immediately when waiting room is off and kick works by peer id',async t=>{
 const {gateway,base,host,doubles}=await setup(t);
 const started=(await host({action:'start'})).data;
 assert.equal(started.waitingRoom,false);
 const token=new URLSearchParams(new URL(started.link).hash.slice(1)).get('token');

 const res=await fetch(base+'/lobby/join',{
  method:'POST',
  headers:{Authorization:`Bearer ${token}`,'Content-Type':'application/json'},
  body:JSON.stringify({name:'Dana'})
 });
 assert.equal(res.status,200);
 const joined=await res.json();
 assert.equal(joined.waitingRoom,false);
 assert.equal(joined.status,'admitted');

 const peer=doubles.connect(gateway,started);
 assert.ok(peer);
 const viewers=(await host()).data.viewers;
 assert.equal(viewers.length,1);
 const kickRes=await host({action:'kick',guestId:viewers[0].id});
 assert.equal(kickRes.status,200);
 assert.equal(peer.closedWith?.code,4006);
});

test('classifyClose handles host removal code 4006 without retry',()=>{
 const closed=classifyClose(4006,true,false);
 assert.equal(closed.retry,false);
 assert.equal(closed.reconnectViewOnly,false);
 assert.match(closed.message,/removed/i);
});
