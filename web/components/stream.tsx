'use client';
import {configuredOrigin} from '../../bridge/origin.mjs';
import {useEffect,useRef,useState} from 'react';
import {parseMessage,encodeAck,HID_KEYS,h264Codec,type InputEvent} from 'screen-relay/protocol';
import {classifyClose,createInputState,createWheelAccumulator,encodeStreamInput,mouseButton,normalizePoint,parseCredentialMessage,viewerWaitMs} from '../lib/stream-input.mjs';
import {createStreamMeter,formatStreamStats} from '../lib/stream-stats.mjs';
import {viewerShortcut} from '../lib/viewer-shortcuts.mjs';
import {SessionTools} from './session-tools';
import {CallOverlay,CallToolbarControls,useCallSession} from './call-bar';
import {startCompositeRecording,type ActiveCompositeRecorder,type AnnotationStroke} from '../lib/recorder';
import sessionStyles from './session-tools.module.css';
import {Button} from './ui';import {Progress,ProgressIndicator,ProgressLabel,ProgressTrack} from '@ui-sdk/react/progress';import {Toast,ToastDescription,ToastRegion,ToastTitle,createToaster} from '@ui-sdk/react/toast';import {Toolbar,ToolbarButton} from '@ui-sdk/react/toolbar';
type ViewMode='fit'|'fill'|'actual';
type StreamStats={width:number;height:number;fps:number;bitrate:number;quietMs:number|null};
type Hotkey='fullscreen'|'exit-fullscreen'|'control';
type Props={endpoint:string;token:string;id:string;admissionToken?:string;autoJoinCall?:boolean;cloudRecordingEnabled?:boolean;control?:boolean;hotkeys?:boolean;onControlState?:(active:boolean)=>void;onControlEnded?:(message:string)=>void;onStats?:(stats:StreamStats)=>void;onHotkey?:(action:Hotkey)=>void};
export function Stream({endpoint,token,id,admissionToken,autoJoinCall=false,cloudRecordingEnabled=false,control=false,hotkeys=false,onControlState,onControlEnded,onStats,onHotkey}:Props){
 const canvas=useRef<HTMLCanvasElement>(null),socket=useRef<WebSocket|null>(null);
 const activeRecorder=useRef<ActiveCompositeRecorder|null>(null),recordingUrl=useRef<string|null>(null),annotationsRef=useRef<AnnotationStroke[]>([]);
 const generation=useRef(0),credential=useRef('');
 const inputState=useRef(createInputState()),wheel=useRef(createWheelAccumulator());
 const [status,setStatus]=useState('Connecting to desktop...'),[retry,setRetry]=useState(0),[chatOpen,setChatOpen]=useState(false),[filesOpen,setFilesOpen]=useState(false),[drawing,setDrawing]=useState(false),[recordingMode,setRecordingMode]=useState<'local'|'cloud'|null>(null),[cloudRecordingActive,setCloudRecordingActive]=useState(false),[recordingSupported,setRecordingSupported]=useState(false),[recordingUrlReady,setRecordingUrlReady]=useState(false),[recordingName,setRecordingName]=useState(''),[viewMode,setViewMode]=useState<ViewMode>('fit'),[pipActive,setPipActive]=useState(false),[statsLabel,setStatsLabel]=useState('Waiting for a decoded frame'),[unreadChat,setUnreadChat]=useState(0),[toaster]=useState(()=>createToaster());
 const retries=useRef(0),meter=useRef(createStreamMeter()),lastStatsPaint=useRef(0),onStatsRef=useRef(onStats),pipVideo=useRef<HTMLVideoElement|null>(null),onHotkeyRef=useRef(onHotkey),callAudioStreams=useRef<MediaStream[]>([]);
 onStatsRef.current=onStats;onHotkeyRef.current=onHotkey;
 const call=useCallSession({
  endpoint,token,id,admissionToken,
  onNotice:(msg,isError)=>{if(isError)toaster.error(msg);else toaster.success(msg);},
  onAudioStreamsChange:streams=>{callAudioStreams.current=streams;}
 });
 const autoJoinCallRef=useRef('');
 useEffect(()=>{
  const key=`${endpoint}|${id}|${admissionToken||''}`;
  if(!autoJoinCall||autoJoinCallRef.current===key)return;
  autoJoinCallRef.current=key;
  void call.join();
 },[autoJoinCall,endpoint,id,admissionToken,call.join]);
 useEffect(()=>{setChatOpen(false);setFilesOpen(false);setDrawing(false);},[endpoint,token,id]);
 useEffect(()=>{
  setRecordingSupported(typeof MediaRecorder!=='undefined'&&typeof HTMLCanvasElement!=='undefined'&&typeof HTMLCanvasElement.prototype.captureStream==='function');
  return()=>{
   activeRecorder.current?.stop();
   activeRecorder.current=null;
   if(recordingUrl.current)URL.revokeObjectURL(recordingUrl.current);
  };
 },[]);
 async function toggleRecording(mode:'local'|'cloud'){
  if(activeRecorder.current){
   activeRecorder.current.stop();
   activeRecorder.current=null;
   return;
  }
  const surface=canvas.current;
  if(!surface||!surface.width||!surface.height){toaster.error('Wait for the desktop stream before recording.');return;}
  try{
   const started=await startCompositeRecording({
    sourceCanvas:surface,
    getAnnotations:()=>annotationsRef.current,
    getAudioStreams:()=>callAudioStreams.current,
    mode,
    gatewayOrigin:endpoint,
    onStatus:(message,isError)=>{if(isError)toaster.error(message);else toaster.success(message);},
    onBlobReady:(url,name)=>{
     if(recordingUrl.current)URL.revokeObjectURL(recordingUrl.current);
     recordingUrl.current=url;
     setRecordingName(name);
     setRecordingUrlReady(true);
    },
    onStopped:()=>{
     activeRecorder.current=null;
     setRecordingMode(null);
    }
   });
   activeRecorder.current=started;
   setRecordingMode(mode);
   if(mode==='cloud')toaster.success('Cloud recording started (includes annotations & call audio).');
  }catch(error){
   const msg=(error as Error).message||'The browser could not start recording.';
   if(msg!=='Recording cancelled.')toaster.error(msg);
  }
 }
 function downloadRecording(){
  if(!recordingUrl.current)return;
  const link=document.createElement('a');link.href=recordingUrl.current;link.download=recordingName;link.click();
 }
 async function togglePip(){
  try{
   if(document.pictureInPictureElement){await document.exitPictureInPicture();return;}
   const surface=canvas.current;
   if(!surface?.width||!surface.height){toaster.error('Wait for the desktop stream before opening picture-in-picture.');return;}
   if(!document.pictureInPictureEnabled||typeof surface.captureStream!=='function'){toaster.error('Picture-in-picture is unavailable in this browser.');return;}
   let video=pipVideo.current;
   if(!video){
    video=document.createElement('video');
    video.muted=true;
    video.playsInline=true;
    pipVideo.current=video;
    video.addEventListener('enterpictureinpicture',()=>setPipActive(true));
    video.addEventListener('leavepictureinpicture',()=>setPipActive(false));
   }
   if(!video.srcObject)video.srcObject=surface.captureStream();
   await video.play();
   await video.requestPictureInPicture();
  }catch(error){toaster.error((error as Error).message||'Picture-in-picture could not start.');}
 }
 function inputReady(){return !!(control&&generation.current&&socket.current?.readyState===WebSocket.OPEN);}
 function sendInput(event:InputEvent|null){
  if(!event||!inputReady())return;
  socket.current?.send(new Uint8Array(encodeStreamInput(event,generation.current)).buffer);
 }
 useEffect(()=>{
  generation.current=0;credential.current='';
  inputState.current.releaseAll();wheel.current.reset();onControlState?.(false);
  meter.current=createStreamMeter();lastStatsPaint.current=0;setStatsLabel('Waiting for a decoded frame');
  setStatus('Connecting to desktop...');
  if(!('VideoDecoder' in window)){setStatus('H.264 decoding is unavailable. Open this link in current Chrome or Edge.');return;}
  let disposed=false,configured=0,failed=false,opened=false,reconnectTimer=0;
  const pending=new Map<number,{generation:number;sequence:number;receivedAt:number;bytes:number}>();
  let safeEndpoint;try{safeEndpoint=configuredOrigin(endpoint);}catch(error){setStatus((error as Error).message);return;}
  const url=new URL(`/s/${id}`,safeEndpoint);url.protocol=url.protocol==='https:'?'wss:':'ws:';
  if(control)url.searchParams.set('control','1');
  const protocols=['nsl1',`bearer.${token}`,...(admissionToken?[`admit.${admissionToken}`]:[])];
  const ws=new WebSocket(url,protocols);socket.current=ws;ws.binaryType='arraybuffer';
  const ack=(g:number,s:number,receivedAt=performance.now())=>{if(ws.readyState===WebSocket.OPEN)ws.send(new Uint8Array(encodeAck(g,s,viewerWaitMs(receivedAt,performance.now()))).buffer);};
  const ackPending=()=>{for(const receipt of pending.values())ack(receipt.generation,receipt.sequence,receipt.receivedAt);pending.clear();};
  const fail=(message:string)=>{failed=true;setStatus(message);ws.close();};
  const decoder=new VideoDecoder({
   output:frame=>{
    try{if(disposed)return;const c=canvas.current;if(c){if(c.width!==frame.displayWidth)c.width=frame.displayWidth;if(c.height!==frame.displayHeight)c.height=frame.displayHeight;c.getContext('2d')?.drawImage(frame,0,0);}const receipt=pending.get(frame.timestamp);const decodedAt=performance.now();meter.current.noteFrame({bytes:receipt?.bytes??0,width:frame.displayWidth,height:frame.displayHeight,now:decodedAt});if(decodedAt-lastStatsPaint.current>=500){lastStatsPaint.current=decodedAt;const snap=meter.current.snapshot(decodedAt);setStatsLabel(formatStreamStats(snap));onStatsRef.current?.(snap);}if(receipt){ack(receipt.generation,receipt.sequence,receipt.receivedAt);pending.delete(frame.timestamp);}retries.current=0;setStatus('');}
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
    if(control&&generation.current!==m.generation){generation.current=m.generation;onControlState?.(true);}
    if(configured!==m.generation){
     if(!m.keyframe){ack(m.generation,m.sequence,receivedAt);return;}
     ackPending();decoder.reset();decoder.configure({codec:h264Codec(m.data),optimizeForLatency:true});configured=m.generation;
    }
    if(decoder.decodeQueueSize>12){ack(m.generation,m.sequence,receivedAt);fail('This browser cannot decode the stream fast enough. Lower the host frame rate and reconnect.');return;}
    if(pending.size>64)ackPending();
    const previous=pending.get(m.timestamp);if(previous)ack(previous.generation,previous.sequence,previous.receivedAt);
    pending.set(m.timestamp,{generation:m.generation,sequence:m.sequence,receivedAt,bytes:m.data.byteLength});
    decoder.decode(new EncodedVideoChunk({type:m.keyframe?'key':'delta',timestamp:m.timestamp,data:new Uint8Array(m.data)}));
   }catch{fail('Invalid stream data. Reconnect to try again.');}
  };
  ws.onclose=e=>{
   if(disposed)return;
   generation.current=0;inputState.current.releaseAll();wheel.current.reset();onControlState?.(false);
   const closed=classifyClose(e.code,opened,control);
   activeRecorder.current?.stop();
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
   if(control&&generation.current&&ws.readyState===WebSocket.OPEN)ws.send(new Uint8Array(encodeStreamInput(reset,generation.current)).buffer);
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
 },[endpoint,token,id,admissionToken,control,retry,onControlState,onControlEnded]);
 useEffect(()=>{
  if(!hotkeys)return;
  const onKey=(event:KeyboardEvent)=>{
   if(event.repeat)return;
   const target=event.target as HTMLElement|null;
   const action=viewerShortcut({code:event.code,ctrlKey:event.ctrlKey,metaKey:event.metaKey,altKey:event.altKey,field:!!target&&(target.tagName==='INPUT'||target.tagName==='TEXTAREA'||target.isContentEditable),canvas:target?.tagName==='CANVAS',control});
   if(!action)return;
   event.preventDefault();
   if(action==='fit'||action==='fill'||action==='actual'){setViewMode(action);return;}
   if(action==='pip'){void togglePip();return;}
   onHotkeyRef.current?.(action);
  };
  window.addEventListener('keydown',onKey);
  return()=>window.removeEventListener('keydown',onKey);
 },[hotkeys,control]);
 useEffect(()=>()=>{
  const video=pipVideo.current;
  if(video&&document.pictureInPictureElement===video)void document.exitPictureInPicture().catch(()=>{});
  if(video?.srcObject instanceof MediaStream)video.srcObject.getTracks().forEach(track=>track.stop());
 },[]);
 useEffect(()=>()=>toaster.dismiss(),[toaster]);
 async function blobToBase64(blob:Blob){
  const bytes=new Uint8Array(await blob.arrayBuffer());
  let binary='';
  for(let i=0;i<bytes.length;i+=0x8000)binary+=String.fromCharCode(...bytes.subarray(i,i+0x8000));
  return btoa(binary);
 }
 async function clipboard(read:boolean){
  try{
   let payload:Record<string,unknown>;
   if(read){
    payload={read:true,format:'auto'};
   }else{
    let imagePayload:Record<string,unknown>|null=null;
    if(typeof navigator.clipboard?.read==='function'){
     try{
      const items=await navigator.clipboard.read();
      for(const item of items){
       if(item.types.includes('image/png')){
        const blob=await item.getType('image/png');
        if(blob.size>2*1024*1024)throw Error('Clipboard image exceeds 2 MiB.');
        imagePayload={type:'image/png',dataBase64:await blobToBase64(blob)};
        break;
       }
      }
     }catch(err){
      if(err instanceof Error&&err.message.includes('2 MiB'))throw err;
     }
    }
    payload=imagePayload||{text:await navigator.clipboard.readText()};
   }
   const r=await fetch(new URL('/clipboard',configuredOrigin(endpoint)),{method:'POST',headers:{Authorization:`Bearer ${token}`,'Content-Type':'application/json','X-Controller':credential.current},body:JSON.stringify(payload)});
   if(!r.ok){
    let message='Clipboard permission denied';
    try{const body=await r.json();if(typeof body?.error==='string')message=body.error;}catch{}
    throw Error(message);
   }
   if(read){
    const data=await r.json();
    if(data.type==='image/png'&&typeof data.dataBase64==='string'&&typeof ClipboardItem!=='undefined'&&typeof navigator.clipboard?.write==='function'){
     const raw=atob(data.dataBase64);
     const bytes=new Uint8Array(raw.length);
     for(let i=0;i<raw.length;i++)bytes[i]=raw.charCodeAt(i);
     await navigator.clipboard.write([new ClipboardItem({'image/png':new Blob([bytes],{type:'image/png'})})]);
     toaster.success('Copied image from desktop');
     return;
    }
    await navigator.clipboard.writeText(data.text);
    toaster.success('Copied from the desktop');
    return;
   }
   toaster.success(payload.type==='image/png'?'Image sent to remote clipboard':'Clipboard sent');
  }catch(e){toaster.error((e as Error).message);}
 }
 const scaleTitle=hotkeys?'Fit (1), fill (2), actual pixels (3)':'Scale the shared screen';
 return <div className={`stream-wrap${viewMode==='fill'?' is-fill':''}${viewMode==='actual'?' is-actual':''}`}>
  <div className={sessionStyles.stage}>
   <canvas ref={canvas} tabIndex={0} className={control&&!drawing?sessionStyles.controlTarget:undefined} aria-label="Remote desktop. Focus to send keyboard input when control is enabled." onContextMenu={e=>e.preventDefault()} onPointerMove={e=>{if(!inputReady())return;const pt=normalizePoint(e.clientX,e.clientY,e.currentTarget.getBoundingClientRect());if(pt)sendInput(inputState.current.pointerMove(pt));}} onPointerDown={e=>{if(!mouseButton(e.button))return;e.preventDefault();e.currentTarget.focus();if(!inputReady())return;const pt=normalizePoint(e.clientX,e.clientY,e.currentTarget.getBoundingClientRect());if(!pt)return;e.currentTarget.setPointerCapture(e.pointerId);sendInput(inputState.current.buttonDown(e.button,pt));}} onPointerUp={e=>{if(!mouseButton(e.button))return;e.preventDefault();if(!inputReady())return;const pt=normalizePoint(e.clientX,e.clientY,e.currentTarget.getBoundingClientRect());if(pt)sendInput(inputState.current.buttonUp(e.button,pt));if(!inputState.current.hasButtons()&&e.currentTarget.hasPointerCapture(e.pointerId))e.currentTarget.releasePointerCapture(e.pointerId);}} onPointerCancel={()=>sendInput(inputState.current.releaseAll())} onLostPointerCapture={()=>{if(!inputState.current.hasButtons())return;sendInput(inputState.current.releaseAll());}} onKeyDown={e=>{const code=HID_KEYS[e.code];if(!(control&&code))return;e.preventDefault();if(!inputReady())return;sendInput(inputState.current.keyDown(code,e.repeat));}} onKeyUp={e=>{const code=HID_KEYS[e.code];if(!(control&&code))return;e.preventDefault();if(!inputReady())return;sendInput(inputState.current.keyUp(code));}} onBlur={()=>sendInput(inputState.current.releaseAll())}/>
   <SessionTools endpoint={endpoint} token={token} admissionToken={admissionToken} chatOpen={chatOpen} filesOpen={filesOpen} drawing={drawing} onChatClose={()=>setChatOpen(false)} onFilesClose={()=>setFilesOpen(false)} onAnnotationsChange={list=>{annotationsRef.current=list;}} onCloudRecordingChange={setCloudRecordingActive} onUnreadChange={setUnreadChat} onOpenChat={()=>{setFilesOpen(false);setChatOpen(true);}}/>
   {call.joined&&<CallOverlay localName={call.localName} localStream={call.localPreview} localCamOn={call.camOn} micMuted={call.micMuted} systemAudioOn={call.systemAudioOn} remotes={call.remotes}/>}
  </div>
  {status&&<div className="stream-message">{status.startsWith('Connecting')||status.startsWith('Connection interrupted')?<Progress><ProgressLabel>{status}</ProgressLabel><ProgressTrack className="stream-progress"><ProgressIndicator/></ProgressTrack></Progress>:<p>{status}</p>}<Button onClick={()=>{retries.current=0;setRetry(v=>v+1);}}>Reconnect</Button></div>}
  <Toolbar className={sessionStyles.toolbar} aria-label="Session tools">
   <ToolbarButton aria-pressed={viewMode==='fit'} title={scaleTitle} onClick={()=>setViewMode('fit')}>Fit</ToolbarButton>
   <ToolbarButton aria-pressed={viewMode==='fill'} title={scaleTitle} onClick={()=>setViewMode('fill')}>Fill</ToolbarButton>
   <ToolbarButton aria-pressed={viewMode==='actual'} title={scaleTitle} onClick={()=>setViewMode('actual')}>1:1</ToolbarButton>
   <ToolbarButton aria-pressed={pipActive} title={hotkeys?'Picture-in-picture (P)':'Open picture-in-picture'} onClick={()=>void togglePip()}>{pipActive?'Exit picture-in-picture':'Picture-in-picture'}</ToolbarButton>
   <span className={sessionStyles.stats} title="Measured from frames decoded in this browser">{statsLabel}</span>
   <ToolbarButton aria-pressed={chatOpen} aria-label={unreadChat>0?`Chat, ${unreadChat} unread messages`:'Chat'} onClick={()=>{setFilesOpen(false);setChatOpen(value=>{const next=!value;if(next)setUnreadChat(0);return next;});}}>Chat{unreadChat>0&&<span className={sessionStyles.unreadBadge} aria-hidden="true">{unreadChat>99?'99+':unreadChat}</span>}</ToolbarButton>
   <ToolbarButton aria-pressed={filesOpen} onClick={()=>{setChatOpen(false);setFilesOpen(value=>!value);}}>Files</ToolbarButton>
   <CallToolbarControls call={call}/>
   <ToolbarButton aria-pressed={drawing} onClick={()=>setDrawing(value=>!value)}>Annotate</ToolbarButton>
   <ToolbarButton aria-pressed={recordingMode==='local'} title="Records desktop, annotations, and active call audio directly to disk (or WebM download)." disabled={!recordingSupported||(recordingMode==='cloud')||(!recordingMode&&!!status)} onClick={()=>void toggleRecording('local')}>{recordingMode==='local'?<><span className={sessionStyles.recordingDot} aria-hidden="true"/>Stop local</>:'Record local'}</ToolbarButton>
   {cloudRecordingEnabled&&<ToolbarButton aria-pressed={recordingMode==='cloud'} title="Streams composite WebM chunks to the gateway for playback in Session History." disabled={!recordingSupported||(recordingMode==='local')||(!recordingMode&&!!status)} onClick={()=>void toggleRecording('cloud')}>{recordingMode==='cloud'?<><span className={sessionStyles.recordingDot} aria-hidden="true"/>Stop cloud</>:'Cloud record'}</ToolbarButton>}
   {recordingUrlReady&&<ToolbarButton onClick={downloadRecording}>Download recording</ToolbarButton>}
   {(recordingMode||cloudRecordingActive)&&<span className={sessionStyles.recordingLabel} role="status"><span className={sessionStyles.recordingDot} aria-hidden="true"/>{recordingMode==='cloud'||cloudRecordingActive?'Cloud recording':'Recording'}</span>}
   {control&&<><ToolbarButton onClick={()=>clipboard(false)}>Send clipboard</ToolbarButton><ToolbarButton onClick={()=>clipboard(true)}>Copy remote clipboard</ToolbarButton></>}
  </Toolbar>
  <ToastRegion toaster={toaster} className="toast-region" aria-label="Stream notifications">{()=><Toast className="toast"><ToastTitle/><ToastDescription/></Toast>}</ToastRegion>
 </div>
}
