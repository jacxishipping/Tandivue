'use client';

import {useEffect,useRef,useState} from 'react';
import type {FormEvent,PointerEvent as ReactPointerEvent} from 'react';
import {randomParticipantName,readParticipantName,sanitizeParticipantName,writeParticipantName} from '../lib/participant.mjs';
import styles from './session-tools.module.css';

type Point=[number,number];
type Message={id:string;name:string;text:string;createdAt:number};
type Annotation={id:string;color:string;points:Point[];createdAt:number};

type Props={
 endpoint:string;
 token:string;
 admissionToken?:string;
 chatOpen:boolean;
 drawing:boolean;
 onChatClose:()=>void;
};

const colors=['#f8c56a','#f3736c','#7ab8ff'];

export function SessionTools({endpoint,token,admissionToken,chatOpen,drawing,onChatClose}:Props){
 const [messages,setMessages]=useState<Message[]>([]);
 const [annotations,setAnnotations]=useState<Annotation[]>([]);
 const [currentPoints,setCurrentPoints]=useState<Point[]|null>(null);
 const [draft,setDraft]=useState('');
 const [participant,setParticipant]=useState('Participant');
 const [color,setColor]=useState(colors[0]);
 const [error,setError]=useState('');
 const [sending,setSending]=useState(false);
 const current=useRef<Point[]|null>(null);
 const mounted=useRef(true);

 useEffect(()=>{
  mounted.current=true;
  return()=>{mounted.current=false;};
 },[]);

 function authHeaders(extra?:Record<string,string>){
  return {
   Authorization:`Bearer ${token}`,
   ...(admissionToken?{'X-Admission-Token':admissionToken}:{}),
   ...extra
  };
 }

 async function refresh(){
  try{
   const response=await fetch(new URL('/activity',endpoint),{headers:authHeaders(),cache:'no-store'});
   const data=await response.json();
   if(!response.ok)throw Error(typeof data?.error==='string'?data.error:'Could not load session activity.');
   if(!Array.isArray(data.messages)||!Array.isArray(data.annotations))throw Error('The gateway returned invalid session activity.');
   if(!mounted.current)return;
   setMessages(data.messages);
   setAnnotations(data.annotations);
   setError('');
  }catch(cause){if(mounted.current)setError((cause as Error).message);}
 }

 useEffect(()=>{
  let disposed=false;
  let pending=false;
  setMessages([]);
  setAnnotations([]);
  setError('');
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
  {error&&!chatOpen&&<div className={styles.notice} role="alert">{error}</div>}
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
 </>;
}
