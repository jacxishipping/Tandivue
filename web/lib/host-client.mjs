import {configuredOrigin} from '../../bridge/origin.mjs';
import {normalizePairingCode} from './pairing.mjs';

export function createHostClient({fetch:send=globalThis.fetch,timeout=10000,pairUrl}={}){
 const pairOrigin=typeof globalThis.location!=='undefined'?globalThis.location.origin:'http://localhost:3000';
 let credentials=null,generation=0,active=null;
 const aborted=()=>new DOMException('The host connection changed.','AbortError');
 function cancel(){generation++;credentials=null;active?.controller.abort();active=null;}
 async function request(action,controlOrPayload,{background=false}={}){
  if(!credentials)throw Error('Connect your Windows host first.');
  if(active){
   if(background)return null;
   if(!active.background)throw Error('Another host command is still running.');
   active.controller.abort();
  }
  const current=credentials,revision=generation,controller=new AbortController();
  const pending={controller,background};active=pending;
  const timer=setTimeout(()=>controller.abort(new DOMException('Gateway request timed out.','TimeoutError')),timeout);
  try{
   const bodyPayload=action?(controlOrPayload&&typeof controlOrPayload==='object'?{action,...controlOrPayload}:{action,control:controlOrPayload}):undefined;
   const response=await send(new URL('/host',current.endpoint),{
    method:action?'POST':'GET',cache:'no-store',redirect:'error',signal:controller.signal,
    headers:{Authorization:'Bearer '+current.secret,'Content-Type':'application/json'},
    ...(bodyPayload?{body:JSON.stringify(bodyPayload)}:{})
   });
   let data;
   try{data=await response.json();}catch{throw Error('The gateway did not return JSON. Check the gateway URL and HTTPS tunnel.');}
   if(revision!==generation||controller.signal.aborted)throw controller.signal.reason||aborted();
   if(!response.ok)throw Object.assign(Error(response.status===401||response.status===403?'The host key was rejected. Copy the current key from the Windows app.':typeof data?.error==='string'?data.error:'The gateway could not complete this request.'),{status:response.status});
   if(!data||!Array.isArray(data.viewers)||(data.id!==null&&typeof data.id!=='string'))throw Error('The gateway returned an invalid session.');
   if(data.id){
    let link;
    try{link=new URL(data.link);configuredOrigin(link.origin);const fragment=new URLSearchParams(link.hash.slice(1));configuredOrigin(fragment.get('endpoint'));if(!fragment.get('token'))throw Error();}
    catch{throw Error('The gateway returned an invalid share link. Reconnect the Windows host.');}
   }
   return data;
  }catch(error){
   if(revision!==generation)throw aborted();
   if(controller.signal.aborted){if(controller.signal.reason?.name==='TimeoutError')throw Error('The gateway did not respond within '+Math.ceil(timeout/1000)+' seconds. Check the Windows host and retry.');throw aborted();}
   throw error;
  }finally{clearTimeout(timer);if(active===pending)active=null;}
 }
 async function connect(endpoint,secret){
  cancel();
  endpoint=configuredOrigin(endpoint.trim());secret=secret.trim();
  if(secret.length<32)throw Error('Copy the complete host key from the Windows app.');
  credentials={endpoint,secret};
  return request();
 }
 async function pair(bridgeEndpoint,code){
  cancel();
  const endpoint=configuredOrigin(bridgeEndpoint.trim());
  const normalized=normalizePairingCode(code);
  if(normalized.length!==8)throw Error('Enter the 8-character pairing code from the Windows app.');
  const target=pairUrl?new URL(pairUrl,pairOrigin):new URL('/pair',endpoint);
  const response=await send(target,{
   method:'POST',cache:'no-store',redirect:'error',credentials:pairUrl?'same-origin':undefined,
   headers:{'Content-Type':'application/json'},
   body:JSON.stringify(pairUrl?{bridge:endpoint,code:normalized}:{code:normalized})
  });
  let data;
  try{data=await response.json();}catch{throw Error('The gateway did not return JSON. Check the gateway URL.');}
  if(!response.ok)throw Object.assign(Error(typeof data?.error==='string'?data.error:'Pairing failed.'),{status:response.status});
  if(typeof data?.hostKey!=='string'||data.hostKey.length<32)throw Error('The gateway returned an invalid pairing response.');
  const bridge=configuredOrigin(typeof data.endpoint==='string'?data.endpoint:endpoint,'Gateway URL');
  credentials={endpoint:bridge,secret:data.hostKey.trim()};
  return request();
 }
 return {connect,pair,request,cancel};
}
