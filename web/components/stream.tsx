'use client';
import {configuredOrigin} from '../../bridge/origin.mjs';
import {useEffect,useRef,useState} from 'react';
import {parseMessage,encodeAck,encodeInput,HID_KEYS,h264Codec,type InputEvent} from 'screen-relay/protocol';
import {classifyClose,createInputState,createWheelAccumulator,mouseButton,normalizePoint,parseCredentialMessage,viewerWaitMs} from '../lib/stream-input.mjs';
import {SessionTools} from './session-tools';
import sessionStyles from './session-tools.module.css';
import {Button} from './ui';import {Progress,ProgressIndicator,ProgressLabel,ProgressTrack} from '@ui-sdk/react/progress';import {Toast,ToastDescription,ToastRegion,ToastTitle,createToaster} from '@ui-sdk/react/toast';import {Toolbar,ToolbarButton} from '@ui-sdk/react/toolbar';
type Props={endpoint:string;token:string;id:string;control?:boolean;onControlState?:(active:boolean)=>void;onControlEnded?:(message:string)=>void};
export function Stream({endpoint,token,id,control=false,onControlState,onControlEnded}:Props){
 const canvas=useRef<HTMLCanvasElement>(null),socket=useRef<WebSocket|null>(null);
 const generation=useRef(0),sequence=useRef(0),credential=useRef('');
 const inputState=useRef(createInputState()),wheel=useRef(createWheelAccumulator());
 const [status,setStatus]=useState('Connecting to desktop...'),[retry,setRetry]=useState(0),[chatOpen,setChatOpen]=useState(false),[drawing,setDrawing]=useState(false),[toaster]=useState(()=>createToaster());
 const retries=useRef(0);
 useEffect(()=>{setChatOpen(false);setDrawing(false);},[endpoint,token,id]);
 function inputReady(){return !!(control&&generation.current&&socket.current?.readyState===WebSocket.OPEN);}
 function sendInput(event:InputEvent|null){
  if(!event||!inputReady())return;
  socket.current?.send(new Uint8Array(encodeInput(event,generation.current,++sequence.current)).buffer);
 }
 useEffect(()=>{
  generation.current=0;sequence.current=0;credential.current='';
  inputState.current.releaseAll();wheel.current.reset();onControlState?.(false);
  setStatus('Connecting to desktop...');
  if(!('VideoDecoder' in window)){setStatus('H.264 decoding is unavailable. Open this link in current Chrome or Edge.');return;}
  let disposed=false,configured=0,failed=false,opened=false,reconnectTimer=0;
  const pending=new Map<number,{generation:number;sequence:number;receivedAt:number}>();
  let safeEndpoint;try{safeEndpoint=configuredOrigin(endpoint);}catch(error){setStatus((error as Error).message);return;}
  const url=new URL(`/s/${id}`,safeEndpoint);url.protocol=url.protocol==='https:'?'wss:':'ws:';
  if(control)url.searchParams.set('control','1');
  const ws=new WebSocket(url,['nsl1',`bearer.${token}`]);socket.current=ws;ws.binaryType='arraybuffer';
  const ack=(g:number,s:number,receivedAt=performance.now())=>{if(ws.readyState===WebSocket.OPEN)ws.send(new Uint8Array(encodeAck(g,s,viewerWaitMs(receivedAt,performance.now()))).buffer);};
  const ackPending=()=>{for(const receipt of pending.values())ack(receipt.generation,receipt.sequence,receipt.receivedAt);pending.clear();};
  const fail=(message:string)=>{failed=true;setStatus(message);ws.close();};
  const decoder=new VideoDecoder({
   output:frame=>{
    try{if(disposed)return;const c=canvas.current;if(c){if(c.width!==frame.displayWidth)c.width=frame.displayWidth;if(c.height!==frame.displayHeight)c.height=frame.displayHeight;c.getContext('2d')?.drawImage(frame,0,0);}const receipt=pending.get(frame.timestamp);if(receipt){ack(receipt.generation,receipt.sequence,receipt.receivedAt);pending.delete(frame.timestamp);}retries.current=0;setStatus('');}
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
    const receivedAt=performance.now();
    const m=parseMessage(e.data);
    if(m.type==='controlReady'){generation.current=m.generation;if(control)onControlState?.(true);return;}
    if(m.type!=='frame')return;
    if(configured!==m.generation){
     if(!m.keyframe){ack(m.generation,m.sequence,receivedAt);return;}
     ackPending();decoder.reset();decoder.configure({codec:h264Codec(m.data),optimizeForLatency:true});configured=m.generation;
    }
    if(decoder.decodeQueueSize>12){ack(m.generation,m.sequence,receivedAt);fail('This browser cannot decode the stream fast enough. Lower the host frame rate and reconnect.');return;}
    if(pending.size>64)ackPending();
    const previous=pending.get(m.timestamp);if(previous)ack(previous.generation,previous.sequence,previous.receivedAt);
    pending.set(m.timestamp,{generation:m.generation,sequence:m.sequence,receivedAt});
    decoder.decode(new EncodedVideoChunk({type:m.keyframe?'key':'delta',timestamp:m.timestamp,data:new Uint8Array(m.data)}));
   }catch{fail('Invalid stream data. Reconnect to try again.');}
  };
  ws.onclose=e=>{
   if(disposed)return;
   generation.current=0;inputState.current.releaseAll();wheel.current.reset();onControlState?.(false);
   const closed=classifyClose(e.code,opened,control);
   if(closed.reconnectViewOnly){onControlEnded?.(closed.message);return;}
   if(!failed&&closed.retry&&retries.current<5){
    const attempt=++retries.current;
    setStatus(`Connection interrupted. Reconnecting (${attempt}/5)…`);
    reconnectTimer=window.setTimeout(()=>setRetry(v=>v+1),Math.min(8000,400*2**(attempt-1)));
    return;
   }
   if(!failed)setStatus(e.code?closed.message:'Cannot reach the host. Check the share link and host connection.');
  };
  ws.onerror=()=>{};
  const release=()=>{
   const reset=inputState.current.releaseAll();wheel.current.reset();
   if(control&&generation.current&&ws.readyState===WebSocket.OPEN)ws.send(new Uint8Array(encodeInput(reset,generation.current,++sequence.current)).buffer);
  };
  const hidden=()=>{if(document.hidden)release();};
  const onWheel=(e:WheelEvent)=>{
   if(!control)return;
   e.preventDefault();
   if(!inputReady())return;
   const pt=normalizePoint(e.clientX,e.clientY,canvas.current?.getBoundingClientRect());
   if(!pt)return;
   for(const step of wheel.current.consume(e))sendInput(inputState.current.wheel(step.axis,step.delta,pt));
  };
  const target=canvas.current;
  target?.addEventListener('wheel',onWheel,{passive:false});
  window.addEventListener('blur',release);document.addEventListener('visibilitychange',hidden);
  return()=>{disposed=true;window.clearTimeout(reconnectTimer);release();onControlState?.(false);target?.removeEventListener('wheel',onWheel);window.removeEventListener('blur',release);document.removeEventListener('visibilitychange',hidden);ws.close();if(decoder.state!=='closed')decoder.close();credential.current='';generation.current=0;};
 },[endpoint,token,id,control,retry,onControlState,onControlEnded]);
 useEffect(()=>()=>toaster.dismiss(),[toaster]);
 async function clipboard(read:boolean){
  try{
   const r=await fetch(new URL('/clipboard',configuredOrigin(endpoint)),{method:'POST',headers:{Authorization:`Bearer ${token}`,'Content-Type':'application/json','X-Controller':credential.current},body:JSON.stringify(read?{read:true}:{text:await navigator.clipboard.readText()})});
   if(!r.ok){
    let message='Clipboard permission denied';
    try{const body=await r.json();if(typeof body?.error==='string')message=body.error;}catch{}
    throw Error(message);
   }
   if(read)await navigator.clipboard.writeText((await r.json()).text);
   toaster.success(read?'Copied from the desktop':'Clipboard sent');
  }catch(e){toaster.error((e as Error).message);}
 }
 return <div className="stream-wrap">
  <div className={sessionStyles.stage}>
   <canvas ref={canvas} tabIndex={0} aria-label="Remote desktop. Focus to send keyboard input when control is enabled." onContextMenu={e=>e.preventDefault()} onPointerMove={e=>{if(!inputReady())return;const pt=normalizePoint(e.clientX,e.clientY,e.currentTarget.getBoundingClientRect());if(pt)sendInput(inputState.current.pointerMove(pt));}} onPointerDown={e=>{if(!mouseButton(e.button))return;e.preventDefault();e.currentTarget.focus();if(!inputReady())return;const pt=normalizePoint(e.clientX,e.clientY,e.currentTarget.getBoundingClientRect());if(!pt)return;e.currentTarget.setPointerCapture(e.pointerId);sendInput(inputState.current.buttonDown(e.button,pt));}} onPointerUp={e=>{if(!mouseButton(e.button))return;e.preventDefault();if(!inputReady())return;const pt=normalizePoint(e.clientX,e.clientY,e.currentTarget.getBoundingClientRect());if(pt)sendInput(inputState.current.buttonUp(e.button,pt));if(!inputState.current.hasButtons()&&e.currentTarget.hasPointerCapture(e.pointerId))e.currentTarget.releasePointerCapture(e.pointerId);}} onPointerCancel={()=>sendInput(inputState.current.releaseAll())} onLostPointerCapture={()=>{if(!inputState.current.hasButtons())return;sendInput(inputState.current.releaseAll());}} onKeyDown={e=>{const code=HID_KEYS[e.code];if(!(control&&code))return;e.preventDefault();if(!inputReady())return;sendInput(inputState.current.keyDown(code,e.repeat));}} onKeyUp={e=>{const code=HID_KEYS[e.code];if(!(control&&code))return;e.preventDefault();if(!inputReady())return;sendInput(inputState.current.keyUp(code));}} onBlur={()=>sendInput(inputState.current.releaseAll())}/>
   <SessionTools endpoint={endpoint} token={token} chatOpen={chatOpen} drawing={drawing} onChatClose={()=>setChatOpen(false)}/>
  </div>
  {status&&<div className="stream-message">{status.startsWith('Connecting')||status.startsWith('Connection interrupted')?<Progress><ProgressLabel>{status}</ProgressLabel><ProgressTrack className="stream-progress"><ProgressIndicator/></ProgressTrack></Progress>:<p>{status}</p>}<Button onClick={()=>{retries.current=0;setRetry(v=>v+1);}}>Reconnect</Button></div>}
  <Toolbar className={sessionStyles.toolbar} aria-label="Session tools">
   <ToolbarButton aria-pressed={chatOpen} onClick={()=>setChatOpen(value=>!value)}>Chat</ToolbarButton>
   <ToolbarButton aria-pressed={drawing} onClick={()=>setDrawing(value=>!value)}>Annotate</ToolbarButton>
   {control&&<><ToolbarButton onClick={()=>clipboard(false)}>Send clipboard</ToolbarButton><ToolbarButton onClick={()=>clipboard(true)}>Copy remote clipboard</ToolbarButton></>}
  </Toolbar>
  <ToastRegion toaster={toaster} className="toast-region" aria-label="Stream notifications">{()=><Toast className="toast"><ToastTitle/><ToastDescription/></Toast>}</ToastRegion>
 </div>
}
