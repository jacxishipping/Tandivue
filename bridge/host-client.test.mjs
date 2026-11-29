import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createHostClient} from '../web/lib/host-client.mjs';

const key='k'.repeat(64),endpoint='http://localhost:8090';
const idle={id:null,viewers:[]};
const response=data=>new Response(JSON.stringify(data),{headers:{'Content-Type':'application/json'}});
const deferred=()=>{let resolve;const promise=new Promise(done=>resolve=done);return {promise,resolve};};
test('host client stays disconnected until explicitly connected',async()=>{
 let calls=0;const client=createHostClient({fetch:async()=>{calls++;return response(idle);}});
 assert.equal(calls,0);await assert.rejects(client.request(),/Connect your Windows host/);assert.equal(calls,0);
 await client.connect(endpoint,key);assert.equal(calls,1);
});
test('host client validates origin and key before sending credentials',async()=>{
 let calls=0;const client=createHostClient({fetch:async()=>{calls++;return response(idle);}});
 await assert.rejects(client.connect('http://remote.example',key),/HTTPS/);
 await assert.rejects(client.connect(endpoint,'partial'),/complete host key/);assert.equal(calls,0);
});
test('host client authenticates commands and forbids redirects and caches',async()=>{
 let request;const client=createHostClient({fetch:async(url,options)=>{request={url,options};return response(idle);}});
 await client.connect(endpoint,key);await client.request('permission',true);
 assert.equal(request.url.href,endpoint+'/host');assert.equal(request.options.headers.Authorization,'Bearer '+key);
 assert.equal(request.options.redirect,'error');assert.equal(request.options.cache,'no-store');
 assert.deepEqual(JSON.parse(request.options.body),{action:'permission',control:true});
});
test('canceled responses cannot restore an old connection',async()=>{
 const pending=deferred();const client=createHostClient({fetch:()=>pending.promise});
 const connecting=client.connect(endpoint,key);const rejected=assert.rejects(connecting,{name:'AbortError'});
 client.cancel();pending.resolve(response(idle));await rejected;
 await assert.rejects(client.request(),/Connect your Windows host/);
});
test('a new connection invalidates an earlier response',async()=>{
 const first=deferred();let calls=0;const client=createHostClient({fetch:()=>++calls===1?first.promise:Promise.resolve(response(idle))});
 const old=client.connect(endpoint,key);const rejected=assert.rejects(old,{name:'AbortError'});
 assert.deepEqual(await client.connect(endpoint,'n'.repeat(64)),idle);first.resolve(response(idle));await rejected;
});
test('background polling never overlaps another host request',async()=>{
 const pending=deferred();let calls=0;const client=createHostClient({fetch:()=>++calls===1?Promise.resolve(response(idle)):pending.promise});
 await client.connect(endpoint,key);const foreground=client.request('start');
 assert.equal(await client.request(undefined,undefined,{background:true}),null);
 await assert.rejects(client.request('end'),/still running/);assert.equal(calls,2);
 pending.resolve(response(idle));await foreground;
});
test('foreground commands interrupt a stale background poll',async()=>{
 let calls=0,pollSignal;const client=createHostClient({fetch:async(url,options)=>{calls++;if(calls===2){pollSignal=options.signal;return new Promise((resolve,reject)=>options.signal.addEventListener('abort',()=>reject(options.signal.reason),{once:true}));}return response(idle);}});
 await client.connect(endpoint,key);const polling=client.request(undefined,undefined,{background:true});const rejected=assert.rejects(polling,{name:'AbortError'});
 await client.request('end');await rejected;assert.equal(pollSignal.aborted,true);assert.equal(calls,3);
});
test('host client applies a deadline and aborts the underlying fetch',async()=>{
 let signal;const client=createHostClient({timeout:20,fetch:async(url,options)=>{signal=options.signal;return new Promise((resolve,reject)=>signal.addEventListener('abort',()=>reject(signal.reason),{once:true}));}});
 await assert.rejects(client.connect(endpoint,key),/did not respond/);assert.equal(signal.aborted,true);
});
test('host client explains rejected keys without echoing the key',async()=>{
 const client=createHostClient({fetch:async()=>new Response('{}',{status:403})});
 await assert.rejects(client.connect(endpoint,key),error=>error.message.includes('current key')&&!error.message.includes(key));
});
test('host client explains HTML tunnel responses',async()=>{
 const client=createHostClient({fetch:async()=>new Response('<html>tunnel unavailable</html>')});
 await assert.rejects(client.connect(endpoint,key),/gateway did not return JSON/);
});
test('host client rejects malformed session snapshots',async()=>{
 const client=createHostClient({fetch:async()=>response({unexpected:true})});
 await assert.rejects(client.connect(endpoint,key),/invalid session/);
});
test('host client rejects incomplete and unsafe share links',async()=>{
 for(const link of ['https://tandivue.vercel.app/s/one','javascript:alert(1)','https://tandivue.vercel.app/s/one#endpoint=http%3A%2F%2Fremote.example&token=secret']){
  const client=createHostClient({fetch:async()=>response({id:'one',viewers:[],link})});
  await assert.rejects(client.connect(endpoint,key),/invalid share link/);
 }
});
test('host client accepts a complete authenticated gateway share link',async()=>{
 const session={id:'one',viewers:[],link:'https://tandivue.vercel.app/s/one#'+new URLSearchParams({endpoint,token:'t'.repeat(64)})};
 const client=createHostClient({fetch:async()=>response(session)});
 assert.deepEqual(await client.connect(endpoint,key),session);
});
