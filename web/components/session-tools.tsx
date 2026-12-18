'use client';

import {useEffect,useRef,useState} from 'react';
import type {DragEvent,FormEvent,PointerEvent as ReactPointerEvent} from 'react';
import {randomParticipantName,readParticipantName,sanitizeParticipantName,writeParticipantName} from '../lib/participant.mjs';
import styles from './session-tools.module.css';

type Point=[number,number];
type Message={id:string;name:string;text:string;createdAt:number};
type Annotation={id:string;color:string;points:Point[];createdAt:number};
type SharedFile={id:string;name:string;size:number;mime:string;sha256:string;uploaderName:string;createdAt:number};

type Props={
 endpoint:string;
 token:string;
 admissionToken?:string;
 chatOpen:boolean;
 filesOpen:boolean;
 drawing:boolean;
 onChatClose:()=>void;
 onFilesClose:()=>void;
 onAnnotationsChange?:(annotations:Annotation[])=>void;
 onCloudRecordingChange?:(active:boolean)=>void;
 onUnreadChange?:(count:number)=>void;
 onOpenChat?:()=>void;
};

const colors=['#f8c56a','#f3736c','#7ab8ff'];
const MAX_UPLOAD_BYTES=50*1024*1024;

function formatBytes(bytes:number){
 if(bytes<1024)return `${bytes} B`;
 if(bytes<1024*1024)return `${(bytes/1024).toFixed(1)} KiB`;
 return `${(bytes/(1024*1024)).toFixed(1)} MiB`;
}

export function SessionTools({endpoint,token,admissionToken,chatOpen,filesOpen,drawing,onChatClose,onFilesClose,onAnnotationsChange,onCloudRecordingChange,onUnreadChange,onOpenChat}:Props){
 const [messages,setMessages]=useState<Message[]>([]);
 const [annotations,setAnnotations]=useState<Annotation[]>([]);
 const [files,setFiles]=useState<SharedFile[]>([]);
 const [allowFiles,setAllowFiles]=useState(true);
 const [currentPoints,setCurrentPoints]=useState<Point[]|null>(null);
 const [draft,setDraft]=useState('');
 const [participant,setParticipant]=useState('Participant');
 const [color,setColor]=useState(colors[0]);
 const [error,setError]=useState('');
 const [sending,setSending]=useState(false);
 const [uploading,setUploading]=useState(false);
 const [downloadingId,setDownloadingId]=useState('');
 const [dragging,setDragging]=useState(false);
 const current=useRef<Point[]|null>(null);
 const mounted=useRef(true);
 const fileInput=useRef<HTMLInputElement>(null);
 const knownMessages=useRef<Set<string>>(new Set());
 const messagesSeeded=useRef(false);
 const unread=useRef(0);
 const baseTitle=useRef('');
 const chatOpenRef=useRef(chatOpen);
 const participantRef=useRef(participant);
 const onOpenChatRef=useRef(onOpenChat);
 chatOpenRef.current=chatOpen;
 participantRef.current=participant;
 onOpenChatRef.current=onOpenChat;

 useEffect(()=>{
  mounted.current=true;
  return()=>{mounted.current=false;};
 },[]);

 useEffect(()=>{
  baseTitle.current=document.title;
  return()=>{document.title=baseTitle.current;};
 },[]);

 function setUnreadCount(next:number){
  unread.current=next;
  onUnreadChange?.(next);
  const base=baseTitle.current||'Tandivue';
  document.title=next>0?`(${next>99?'99+':next}) ${base}`:base;
 }

 useEffect(()=>{
  if(!chatOpen)return;
  setUnreadCount(0);
  if(typeof Notification!=='undefined'&&Notification.permission==='default'){
   void Notification.requestPermission();
  }
 },[chatOpen]);

 function authHeaders(extra?:Record<string,string>){
  return {
   Authorization:`Bearer ${token}`,
   ...(admissionToken?{'X-Admission-Token':admissionToken}:{}),
   ...extra
  };
 }

 async function refresh(){
  try{
   const [activityRes,filesRes]=await Promise.all([
    fetch(new URL('/activity',endpoint),{headers:authHeaders(),cache:'no-store'}),
    fetch(new URL('/files',endpoint),{headers:authHeaders(),cache:'no-store'})
   ]);
   const data=await activityRes.json();
   if(!activityRes.ok)throw Error(typeof data?.error==='string'?data.error:'Could not load session activity.');
   if(!Array.isArray(data.messages)||!Array.isArray(data.annotations))throw Error('The gateway returned invalid session activity.');
   if(!mounted.current)return;
   const incoming=data.messages as Message[];
   setMessages(incoming);
   if(!messagesSeeded.current){
    messagesSeeded.current=true;
    for(const message of incoming)knownMessages.current.add(message.id);
   }else{
    const fresh=incoming.filter(message=>!knownMessages.current.has(message.id));
    for(const message of incoming)knownMessages.current.add(message.id);
    if(knownMessages.current.size>600)knownMessages.current=new Set(incoming.slice(-200).map(message=>message.id));
    const fromOthers=fresh.filter(message=>message.name!==participantRef.current);
    if(fromOthers.length){
     if(!chatOpenRef.current)setUnreadCount(Math.min(99,unread.current+fromOthers.length));
     if(document.hidden&&typeof Notification!=='undefined'&&Notification.permission==='granted'){
      const latest=fromOthers[fromOthers.length-1];
      const notice=new Notification(`New message from ${latest.name}`,{body:latest.text.slice(0,140),tag:'tandivue-chat'});
      notice.onclick=()=>{window.focus();onOpenChatRef.current?.();notice.close();};
     }
    }
   }
   setAnnotations(data.annotations);
   onAnnotationsChange?.(data.annotations);
   onCloudRecordingChange?.(!!data.recording);
   if(filesRes.ok){
    const fileData=await filesRes.json().catch(()=>null);
    if(fileData&&Array.isArray(fileData.files)&&mounted.current){
     setFiles(fileData.files);
     if(typeof fileData.allowFiles==='boolean')setAllowFiles(fileData.allowFiles);
    }
   }
   setError('');
  }catch(cause){if(mounted.current)setError((cause as Error).message);}
 }

 useEffect(()=>{
  let disposed=false;
  let pending=false;
  setMessages([]);
  setAnnotations([]);
  setFiles([]);
  setError('');
  knownMessages.current=new Set();
  messagesSeeded.current=false;
  setUnreadCount(0);
  current.current=null;
  setCurrentPoints(null);
  const load=async()=>{
   if(disposed||pending)return;
   pending=true;
   await refresh();
   pending=false;
  };
  void load();
  const timer=window.setInterval(()=>void load(),2500);
  return()=>{disposed=true;window.clearInterval(timer);};
 },[endpoint,token,admissionToken]);

 useEffect(()=>{
  setParticipant(readParticipantName(window.sessionStorage, randomParticipantName()));
 },[]);

 async function post(data:Record<string,unknown>){
  const response=await fetch(new URL('/activity',endpoint),{
   method:'POST',
   headers:authHeaders({'Content-Type':'application/json'}),
   body:JSON.stringify(data)
  });
  const result=await response.json();
  if(!response.ok)throw Error(typeof result?.error==='string'?result.error:'Could not update session activity.');
  return result;
 }

 async function sendMessage(event:FormEvent<HTMLFormElement>){
  event.preventDefault();
  const text=draft.trim();
  if(!text||sending)return;
  setSending(true);
  try{
   await post({type:'message',name:sanitizeParticipantName(participant)||'Participant',text});
   setDraft('');
   await refresh();
  }catch(cause){if(mounted.current)setError((cause as Error).message);}
  finally{if(mounted.current)setSending(false);}
 }

 async function uploadFile(file:File){
  if(uploading)return;
  if(file.size===0){setError('Cannot upload an empty file.');return;}
  if(file.size>MAX_UPLOAD_BYTES){setError('Files must be 50 MiB or smaller.');return;}
  setUploading(true);
  setError('');
  try{
   const response=await fetch(new URL('/files',endpoint),{
    method:'POST',
    headers:authHeaders({
     'Content-Type':file.type||'application/octet-stream',
     'X-File-Name':encodeURIComponent(file.name),
     'X-Uploader-Name':encodeURIComponent(sanitizeParticipantName(participant)||'Participant')
    }),
    body:file
   });
   const result=await response.json().catch(()=>({}));
   if(!response.ok)throw Error(typeof result?.error==='string'?result.error:'File upload failed.');
   await refresh();
  }catch(cause){
   if(mounted.current)setError((cause as Error).message);
  }finally{
   if(mounted.current)setUploading(false);
   if(fileInput.current)fileInput.current.value='';
  }
 }

 async function downloadFile(file:SharedFile){
  if(downloadingId)return;
  setDownloadingId(file.id);
  setError('');
  try{
   const response=await fetch(new URL(`/files/${encodeURIComponent(file.id)}`,endpoint),{
    headers:authHeaders(),
    cache:'no-store'
   });
   if(!response.ok){
    const data=await response.json().catch(()=>({}));
    throw Error(typeof data?.error==='string'?data.error:'Could not download file.');
   }
   const blob=await response.blob();
   const url=URL.createObjectURL(blob);
   const link=document.createElement('a');
   link.href=url;
   link.download=file.name;
   link.click();
   window.setTimeout(()=>URL.revokeObjectURL(url),60000);
  }catch(cause){
   if(mounted.current)setError((cause as Error).message);
  }finally{
   if(mounted.current)setDownloadingId('');
  }
 }

 function handleDrop(event:DragEvent<HTMLDivElement>){
  event.preventDefault();
  setDragging(false);
  if(!allowFiles||uploading)return;
  const dropped=event.dataTransfer.files?.[0];
  if(dropped)void uploadFile(dropped);
 }

 function pointFromEvent(event:ReactPointerEvent<SVGSVGElement>):Point|null{
  const bounds=event.currentTarget.getBoundingClientRect();
  if(!bounds.width||!bounds.height)return null;
  return [
   Math.max(0,Math.min(1,(event.clientX-bounds.left)/bounds.width)),
   Math.max(0,Math.min(1,(event.clientY-bounds.top)/bounds.height))
  ];
 }

 function startStroke(event:ReactPointerEvent<SVGSVGElement>){
  if(!drawing)return;
  event.preventDefault();
  const point=pointFromEvent(event);
  if(!point)return;
  event.currentTarget.setPointerCapture(event.pointerId);
  current.current=[point];
  setCurrentPoints(current.current);
 }

 function extendStroke(event:ReactPointerEvent<SVGSVGElement>){
  if(!drawing||!current.current)return;
  const point=pointFromEvent(event);
  if(!point||current.current.length>=256)return;
  current.current=[...current.current,point];
  setCurrentPoints(current.current);
 }

 async function finishStroke(){
  const points=current.current;
  current.current=null;
  setCurrentPoints(null);
  if(!points||points.length<2)return;
  try{
   await post({type:'annotation',color,points});
   await refresh();
  }catch(cause){if(mounted.current)setError((cause as Error).message);}
 }

 async function clearAnnotations(){
  try{
   const response=await fetch(new URL('/activity',endpoint),{
    method:'DELETE',
    headers:authHeaders()
   });
   const data=await response.json();
   if(!response.ok)throw Error(typeof data?.error==='string'?data.error:'Could not clear annotations.');
   setAnnotations([]);
   setError('');
  }catch(cause){if(mounted.current)setError((cause as Error).message);}
 }

 const strokes=currentPoints?[...annotations,{id:'current',color,points:currentPoints,createdAt:Date.now()}]:annotations;

 return <>
  <svg
   className={`${styles.layer}${drawing?` ${styles.isDrawing}`:''}`}
   viewBox="0 0 1 1"
   preserveAspectRatio="none"
   aria-label={drawing?'Draw on the shared screen':'Shared screen annotations'}
   onPointerDown={startStroke}
   onPointerMove={extendStroke}
   onPointerUp={()=>void finishStroke()}
   onPointerCancel={()=>void finishStroke()}>
   {strokes.map(stroke=><polyline key={stroke.id} points={stroke.points.map(point=>point.join(',')).join(' ')} fill="none" stroke={stroke.color} strokeWidth=".004" strokeLinecap="round" strokeLinejoin="round"/>)}
  </svg>
  {drawing&&<div className={styles.controls} aria-label="Annotation tools">
   {colors.map(value=><button key={value} type="button" className={`${styles.color}${color===value?` ${styles.selected}`:''}`} style={{backgroundColor:value}} aria-label={`Use ${value} pen`} aria-pressed={color===value} onClick={()=>setColor(value)}/>)}
   <button type="button" onClick={()=>void clearAnnotations()}>Clear marks</button>
  </div>}
  {error&&!chatOpen&&!filesOpen&&<div className={styles.notice} role="alert">{error}</div>}
  {chatOpen&&<aside className={styles.chat} aria-label="In-call chat">
   <div className={styles.chatHead}><div><strong>In-call chat</strong><label className={styles.nameLine}>Name<input aria-label="Your name in this session" maxLength={40} value={participant} onChange={event=>{const next=event.currentTarget.value;setParticipant(next);writeParticipantName(window.sessionStorage,next);}}/></label></div><button type="button" aria-label="Close chat" onClick={onChatClose}>Close</button></div>
   <div className={styles.log} role="log" aria-live="polite">
    {messages.length?messages.map(message=><article className={styles.message} key={message.id}>
     <div><strong>{message.name}</strong><time dateTime={new Date(message.createdAt).toISOString()}>{new Date(message.createdAt).toLocaleTimeString([], {hour:'numeric',minute:'2-digit'})}</time></div>
     <p>{message.text}</p>
    </article>):<p className={styles.empty}>Messages shared in this session appear here.</p>}
   </div>
   {error&&<p className={styles.error} role="alert">{error}</p>}
   <form onSubmit={sendMessage} className={styles.compose}>
    <label className={styles.srOnly} htmlFor="collab-message">Message</label>
    <textarea id="collab-message" maxLength={1000} rows={2} placeholder="Write a message…" value={draft} onChange={event=>setDraft(event.currentTarget.value)}/>
    <button type="submit" disabled={sending||!draft.trim()}>{sending?'Sending…':'Send'}</button>
   </form>
  </aside>}
  {filesOpen&&<aside className={styles.chat} aria-label="Session files">
   <div className={styles.chatHead}><div><strong>Session files</strong><small>Removed when the session ends</small></div><button type="button" aria-label="Close files" onClick={onFilesClose}>Close</button></div>
   {allowFiles?(
    <div
     className={`${styles.dropzone}${dragging?` ${styles.dropzoneActive}`:''}`}
     onDragOver={e=>{e.preventDefault();setDragging(true);}}
     onDragLeave={()=>setDragging(false)}
     onDrop={handleDrop}>
     <input ref={fileInput} type="file" className={styles.srOnly} aria-label="Choose a file to share" onChange={e=>{const picked=e.currentTarget.files?.[0];if(picked)void uploadFile(picked);}}/>
     <span>Drop a file here (up to 50 MiB)</span>
     <button type="button" disabled={uploading} onClick={()=>fileInput.current?.click()}>{uploading?'Uploading…':'Choose file'}</button>
    </div>
   ):(
    <p className={styles.empty} style={{padding:'12px 14px'}}>File sharing is turned off by the host.</p>
   )}
   <div className={styles.log} aria-live="polite">
    {files.length?files.map(file=><div className={styles.fileRow} key={file.id}>
     <div className={styles.fileMeta}>
      <strong title={file.name}>{file.name}</strong>
      <small>{formatBytes(file.size)} · {file.uploaderName} · {file.sha256.slice(0,8)}</small>
     </div>
     <button type="button" disabled={downloadingId===file.id} onClick={()=>void downloadFile(file)}>{downloadingId===file.id?'Saving…':'Download'}</button>
    </div>):<p className={styles.empty}>No files shared in this session yet.</p>}
   </div>
   {error&&<p className={styles.error} role="alert">{error}</p>}
  </aside>}
 </>;
}
