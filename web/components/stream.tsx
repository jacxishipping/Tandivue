'use client';
import {configuredOrigin} from '../../bridge/origin.mjs';
import {useEffect,useRef,useState} from 'react';
import {parseMessage,encodeAck,encodeInput,HID_KEYS,h264Codec,type InputEvent} from 'screen-relay/protocol';
import {Button} from './ui';
type Props={endpoint:string;token:string;id:string;control?:boolean;onControlEnded?:()=>void};
export function Stream({endpoint,token,id,control=false,onControlEnded}:Props){
 const canvas=useRef<HTMLCanvasElement>(null),socket=useRef<WebSocket|null>(null);
 const generation=useRef(0),sequence=useRef(0),credential=useRef('');
 const [status,setStatus]=useState('Connecting to desktop...'),[retry,setRetry]=useState(0),[clipboardError,setClipboardError]=useState('');
 useEffect(()=>{
  generation.current=0;sequence.current=0;credential.current='';setStatus('Connecting to desktop...');
  if(!('VideoDecoder' in window)){setStatus('H.264 decoding is unavailable. Open this link in current Chrome or Edge.');return;}
  let disposed=false,configured=0,failed=false;
  const pending=new Map<number,{generation:number;sequence:number}>();
  let safeEndpoint;try{safeEndpoint=configuredOrigin(endpoint);}catch(error){setStatus((error as Error).message);return;}
  const url=new URL(`/s/${id}`,safeEndpoint);url.protocol=url.protocol==='https:'?'wss:':'ws:';
  if(control)url.searchParams.set('control','1');
  const ws=new WebSocket(url,['nsl1',`bearer.${token}`]);socket.current=ws;ws.binaryType='arraybuffer';
  const ack=(g:number,s:number)=>{if(ws.readyState===WebSocket.OPEN)ws.send(new Uint8Array(encodeAck(g,s)).buffer);};
  const fail=(message:string)=>{failed=true;setStatus(message);ws.close();};
  const decoder=new VideoDecoder({
   output:frame=>{
    try{if(disposed)return;const c=canvas.current;if(c){if(c.width!==frame.displayWidth)c.width=frame.displayWidth;if(c.height!==frame.displayHeight)c.height=frame.displayHeight;c.getContext('2d')?.drawImage(frame,0,0);}const receipt=pending.get(frame.timestamp);if(receipt){ack(receipt.generation,receipt.sequence);pending.delete(frame.timestamp);}setStatus('');}
    finally{frame.close();}
   },error:()=>fail('Video decoding failed. Reconnect to try again.')
  });
  ws.onmessage=e=>{
   try{
    if(typeof e.data==='string'){credential.current=JSON.parse(e.data).credential;return;}
    const m=parseMessage(e.data);
    if(m.type==='controlReady'){generation.current=m.generation;return;}
    if(m.type!=='frame')return;
    if(configured!==m.generation){
     if(!m.keyframe){ack(m.generation,m.sequence);return;}
     decoder.reset();pending.clear();decoder.configure({codec:h264Codec(m.data),optimizeForLatency:true});configured=m.generation;
    }
    // ACK only decoded frames so engine backpressure includes browser decoding time.
    if(decoder.decodeQueueSize>12){fail('This browser cannot decode the stream fast enough. Lower the host frame rate and reconnect.');return;}
    pending.set(m.timestamp,{generation:m.generation,sequence:m.sequence});
    decoder.decode(new EncodedVideoChunk({type:m.keyframe?'key':'delta',timestamp:m.timestamp,data:new Uint8Array(m.data)}));
   }catch{fail('Invalid stream data. Reconnect to try again.');}
  };
  ws.onclose=()=>{if(!disposed){generation.current=0;if(!failed)setStatus('Connection closed. Sharing may be paused or expired.');if(control)onControlEnded?.();}};
  ws.onerror=()=>{failed=true;setStatus('Cannot reach the host. Check the share link and host connection.');};
  const release=()=>{if(control&&generation.current&&ws.readyState===WebSocket.OPEN)ws.send(new Uint8Array(encodeInput({type:'releaseAll'},generation.current,++sequence.current)).buffer);};
  const hidden=()=>{if(document.hidden)release();};
  window.addEventListener('blur',release);document.addEventListener('visibilitychange',hidden);
  return()=>{disposed=true;release();window.removeEventListener('blur',release);document.removeEventListener('visibilitychange',hidden);ws.close();if(decoder.state!=='closed')decoder.close();credential.current='';generation.current=0;};
 },[endpoint,token,id,control,retry,onControlEnded]);
 function input(event:InputEvent){if(control&&generation.current&&socket.current?.readyState===WebSocket.OPEN)socket.current.send(new Uint8Array(encodeInput(event,generation.current,++sequence.current)).buffer);}
 function point(e:React.MouseEvent){const r=e.currentTarget.getBoundingClientRect();return {x:Math.min(1,Math.max(0,(e.clientX-r.left)/r.width)),y:Math.min(1,Math.max(0,(e.clientY-r.top)/r.height))};}
 async function clipboard(read:boolean){setClipboardError('');try{const r=await fetch(new URL('/clipboard',configuredOrigin(endpoint)),{method:'POST',headers:{Authorization:`Bearer ${token}`,'Content-Type':'application/json','X-Controller':credential.current},body:JSON.stringify(read?{read:true}:{text:await navigator.clipboard.readText()})});if(!r.ok)throw Error('Clipboard permission denied');if(read)await navigator.clipboard.writeText((await r.json()).text);}catch(e){setClipboardError((e as Error).message);}}
 return <div className="stream-wrap"><canvas ref={canvas} tabIndex={0} aria-label="Remote desktop. Focus to send keyboard input when control is enabled." onContextMenu={e=>e.preventDefault()} onPointerMove={e=>input({type:'pointerMove',...point(e)})} onPointerDown={e=>{e.currentTarget.focus();e.currentTarget.setPointerCapture(e.pointerId);input({type:'buttonDown',button:([1,2,3][e.button]||1) as 1|2|3,...point(e)});}} onPointerUp={e=>input({type:'buttonUp',button:([1,2,3][e.button]||1) as 1|2|3,...point(e)})} onPointerCancel={()=>input({type:'releaseAll'})} onWheel={e=>{if(!control)return;e.preventDefault();input({type:'wheel',axis:Math.abs(e.deltaX)>Math.abs(e.deltaY)?'horizontal':'vertical',delta:(Math.abs(e.deltaX)>Math.abs(e.deltaY)?e.deltaX:e.deltaY)>0?-120:120,...point(e)});}} onKeyDown={e=>{if(control&&HID_KEYS[e.code]){e.preventDefault();input({type:'keyDown',key:HID_KEYS[e.code]});}}} onKeyUp={e=>{if(control&&HID_KEYS[e.code]){e.preventDefault();input({type:'keyUp',key:HID_KEYS[e.code]});}}} onBlur={()=>input({type:'releaseAll'})}/>{status&&<div className="stream-message"><p>{status}</p><Button onClick={()=>setRetry(v=>v+1)}>Reconnect</Button></div>}{control&&<div className="clipboard"><Button onClick={()=>clipboard(false)}>Send clipboard</Button><Button onClick={()=>clipboard(true)}>Copy remote clipboard</Button>{clipboardError&&<span role="alert">{clipboardError}</span>}</div>}</div>
}
