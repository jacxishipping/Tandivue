'use client';
import {configuredOrigin} from '../../bridge/origin.mjs';
import {useEffect,useRef,useState} from 'react';
import {parseMessage,encodeAck,encodeInput,HID_KEYS,h264Codec,type InputEvent} from 'screen-relay/protocol';
import {classifyClose,createInputState,createWheelAccumulator,mouseButton,normalizePoint,parseCredentialMessage} from '../lib/stream-input.mjs';
import {Button} from './ui';
type Props={endpoint:string;token:string;id:string;control?:boolean;onControlState?:(active:boolean)=>void;onControlEnded?:(message:string)=>void};
export function Stream({endpoint,token,id,control=false,onControlState,onControlEnded}:Props){
 const canvas=useRef<HTMLCanvasElement>(null),socket=useRef<WebSocket|null>(null);
 const generation=useRef(0),sequence=useRef(0),credential=useRef('');
 const inputState=useRef(createInputState()),wheel=useRef(createWheelAccumulator());
 const [status,setStatus]=useState('Connecting to desktop...'),[retry,setRetry]=useState(0),[clipboardError,setClipboardError]=useState('');
 function sendInput(event:InputEvent|null){
  if(event&&control&&generation.current&&socket.current?.readyState===WebSocket.OPEN){
   socket.current.send(new Uint8Array(encodeInput(event,generation.current,++sequence.current)).buffer);
  }
 }
 useEffect(()=>{
  generation.current=0;sequence.current=0;credential.current='';
  inputState.current.releaseAll();wheel.current.reset();onControlState?.(false);
  setStatus('Connecting to desktop...');
  if(!('VideoDecoder' in window)){setStatus('H.264 decoding is unavailable. Open this link in current Chrome or Edge.');return;}
  let disposed=false,configured=0,failed=false,opened=false;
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
  ws.onopen=()=>{opened=true;};
  ws.onmessage=e=>{
   try{
    if(typeof e.data==='string'){
     const parsed=parseCredentialMessage(e.data);
     if(parsed)credential.current=parsed;
     return;
    }
    const m=parseMessage(e.data);
    if(m.type==='controlReady'){generation.current=m.generation;if(control)onControlState?.(true);return;}
    if(m.type!=='frame')return;
    if(configured!==m.generation){
     if(!m.keyframe){ack(m.generation,m.sequence);return;}
     decoder.reset();pending.clear();decoder.configure({codec:h264Codec(m.data),optimizeForLatency:true});configured=m.generation;
    }
    // ACK only decoded frames so engine backpressure includes browser decoding time.
    if(decoder.decodeQueueSize>12){fail('This browser cannot decode the stream fast enough. Lower the host frame rate and reconnect.');return;}
    if(pending.size>64)pending.clear();
    pending.set(m.timestamp,{generation:m.generation,sequence:m.sequence});
    decoder.decode(new EncodedVideoChunk({type:m.keyframe?'key':'delta',timestamp:m.timestamp,data:new Uint8Array(m.data)}));
   }catch{fail('Invalid stream data. Reconnect to try again.');}
  };
  ws.onclose=e=>{
   if(disposed)return;
   generation.current=0;inputState.current.releaseAll();wheel.current.reset();onControlState?.(false);
   const closed=classifyClose(e.code,opened,control);
   if(closed.reconnectViewOnly){onControlEnded?.(closed.message);return;}
   if(!failed)setStatus(closed.message);
  };
  ws.onerror=()=>{failed=true;setStatus('Cannot reach the host. Check the share link and host connection.');};
  const release=()=>{
   const reset=inputState.current.releaseAll();wheel.current.reset();
   if(control&&generation.current&&ws.readyState===WebSocket.OPEN)ws.send(new Uint8Array(encodeInput(reset,generation.current,++sequence.current)).buffer);
  };
  const hidden=()=>{if(document.hidden)release();};
  const onWheel=(e:WheelEvent)=>{
   if(!control)return;
   e.preventDefault();
   const pt=normalizePoint(e.clientX,e.clientY,canvas.current?.getBoundingClientRect());
   if(!pt)return;
   for(const step of wheel.current.consume(e))sendInput(inputState.current.wheel(step.axis,step.delta,pt));
  };
  const target=canvas.current;
  target?.addEventListener('wheel',onWheel,{passive:false});
  window.addEventListener('blur',release);document.addEventListener('visibilitychange',hidden);
  return()=>{disposed=true;release();onControlState?.(false);target?.removeEventListener('wheel',onWheel);window.removeEventListener('blur',release);document.removeEventListener('visibilitychange',hidden);ws.close();if(decoder.state!=='closed')decoder.close();credential.current='';generation.current=0;};
 },[endpoint,token,id,control,retry,onControlState,onControlEnded]);
 async function clipboard(read:boolean){
  setClipboardError('');
  try{
   const r=await fetch(new URL('/clipboard',configuredOrigin(endpoint)),{method:'POST',headers:{Authorization:`Bearer ${token}`,'Content-Type':'application/json','X-Controller':credential.current},body:JSON.stringify(read?{read:true}:{text:await navigator.clipboard.readText()})});
   if(!r.ok){
    let message='Clipboard permission denied';
    try{const body=await r.json();if(typeof body?.error==='string')message=body.error;}catch{}
    throw Error(message);
   }
   if(read)await navigator.clipboard.writeText((await r.json()).text);
  }catch(e){setClipboardError((e as Error).message);}
 }
 return <div className="stream-wrap"><canvas ref={canvas} tabIndex={0} aria-label="Remote desktop. Focus to send keyboard input when control is enabled." onContextMenu={e=>e.preventDefault()} onPointerMove={e=>{const pt=normalizePoint(e.clientX,e.clientY,e.currentTarget.getBoundingClientRect());if(pt)sendInput(inputState.current.pointerMove(pt));}} onPointerDown={e=>{if(!mouseButton(e.button))return;e.preventDefault();e.currentTarget.focus();const pt=normalizePoint(e.clientX,e.clientY,e.currentTarget.getBoundingClientRect());if(!pt)return;e.currentTarget.setPointerCapture(e.pointerId);sendInput(inputState.current.buttonDown(e.button,pt));}} onPointerUp={e=>{if(!mouseButton(e.button))return;e.preventDefault();const pt=normalizePoint(e.clientX,e.clientY,e.currentTarget.getBoundingClientRect());if(pt)sendInput(inputState.current.buttonUp(e.button,pt));if(!inputState.current.hasButtons()&&e.currentTarget.hasPointerCapture(e.pointerId))e.currentTarget.releasePointerCapture(e.pointerId);}} onPointerCancel={()=>sendInput(inputState.current.releaseAll())} onLostPointerCapture={()=>{if(inputState.current.hasButtons())sendInput(inputState.current.releaseAll());}} onKeyDown={e=>{const code=HID_KEYS[e.code];if(control&&code){e.preventDefault();sendInput(inputState.current.keyDown(code,e.repeat));}}} onKeyUp={e=>{const code=HID_KEYS[e.code];if(control&&code){e.preventDefault();sendInput(inputState.current.keyUp(code));}}} onBlur={()=>sendInput(inputState.current.releaseAll())}/>{status&&<div className="stream-message"><p>{status}</p><Button onClick={()=>setRetry(v=>v+1)}>Reconnect</Button></div>}{control&&<div className="clipboard"><Button onClick={()=>clipboard(false)}>Send clipboard</Button><Button onClick={()=>clipboard(true)}>Copy remote clipboard</Button>{clipboardError&&<span role="alert">{clipboardError}</span>}</div>}</div>
}
