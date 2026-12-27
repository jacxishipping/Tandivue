'use client';
import {configuredOrigin} from '../../../../bridge/origin.mjs';
import {use,useEffect,useState,useCallback} from 'react';
import {ShieldCheck} from 'lucide-react';
import {Button} from '@ui-sdk/react/button';
import {Field,FieldLabel} from '@ui-sdk/react/field';
import {Input} from '@ui-sdk/react/input';
import {Progress,ProgressIndicator,ProgressLabel,ProgressTrack} from '@ui-sdk/react/progress';
import {Toast,ToastDescription,ToastRegion,ToastTitle,createToaster} from '@ui-sdk/react/toast';
import {Toolbar,ToolbarButton} from '@ui-sdk/react/toolbar';
import {Stream} from '../../../components/stream';
import {randomParticipantName,readParticipantName,sanitizeParticipantName,writeParticipantName} from '../../../lib/participant.mjs';

type LobbyState =
 | {phase:'checking'}
 | {phase:'pending';guestId:string;name:string}
 | {phase:'admitted';admissionToken?:string}
 | {phase:'blocked';message:string};

export default function Viewer({params}:{params:Promise<{id:string}>}){
 const {id}=use(params);
 const [connection,setConnection]=useState<{endpoint:string;token:string;hostAdmissionToken?:string;autoJoinCall?:boolean}|null>(null);
 const [lobby,setLobby]=useState<LobbyState>({phase:'checking'});
 const [guestName,setGuestName]=useState('Guest');
 const [attempt,setAttempt]=useState(0);
 const [control,setControl]=useState(false);
 const [controlActive,setControlActive]=useState(false);
 const [fullscreen,setFullscreen]=useState(false);
 const [toaster]=useState(()=>createToaster());
 const release=useCallback((message:string)=>{setControl(false);setControlActive(false);toaster.error(message);},[toaster]);
 const handleControlState=useCallback((active:boolean)=>{setControlActive(active);},[]);

 useEffect(()=>{
  setGuestName(readParticipantName(window.sessionStorage,randomParticipantName()));
 },[]);

 useEffect(()=>{
  const p=new URLSearchParams(location.hash.slice(1));
  const endpoint=p.get('endpoint'),token=p.get('token'),hostAdmissionToken=p.get('hostAdmission');
  if(endpoint&&token){try{setConnection({endpoint:configuredOrigin(endpoint),token,hostAdmissionToken:hostAdmissionToken||undefined,autoJoinCall:p.get('call')==='1'});}catch(error){toaster.error((error as Error).message);}}
 },[toaster]);

 useEffect(()=>{
  if(!connection)return;
  let cancelled=false;
  if(connection.hostAdmissionToken){
   setLobby({phase:'admitted',admissionToken:connection.hostAdmissionToken});
   return;
  }
  const currentName=sanitizeParticipantName(readParticipantName(window.sessionStorage,guestName))||'Guest';
  setLobby({phase:'checking'});
  (async()=>{
   try{
    const res=await fetch(new URL('/lobby/join',connection.endpoint),{
     method:'POST',
     cache:'no-store',
     headers:{Authorization:`Bearer ${connection.token}`,'Content-Type':'application/json'},
     body:JSON.stringify({name:currentName})
    });
    const data=await res.json().catch(()=>({}));
    if(cancelled)return;
    if(!res.ok){
     setLobby({phase:'blocked',message:typeof data?.error==='string'?data.error:'Could not join this session.'});
     return;
    }
    if(data.status==='admitted'){
     setLobby({phase:'admitted',admissionToken:typeof data.admissionToken==='string'?data.admissionToken:undefined});
     return;
    }
    if(data.status==='pending'&&typeof data.guestId==='string'){
     setLobby({phase:'pending',guestId:data.guestId,name:typeof data.name==='string'?data.name:currentName});
     return;
    }
    setLobby({phase:'blocked',message:'Unexpected waiting room response.'});
   }catch{
    if(!cancelled)setLobby({phase:'blocked',message:'Cannot reach the host. Check the share link and host connection.'});
   }
  })();
  return()=>{cancelled=true;};
 },[connection,attempt]);

 useEffect(()=>{
  if(!connection||lobby.phase!=='pending')return;
  let cancelled=false;
  const poll=async()=>{
   try{
    const url=new URL('/lobby/status',connection.endpoint);
    url.searchParams.set('guestId',lobby.guestId);
    const res=await fetch(url,{cache:'no-store',headers:{Authorization:`Bearer ${connection.token}`}});
    const data=await res.json().catch(()=>({}));
    if(cancelled)return;
    if(res.ok&&data.status==='admitted'){
     setLobby({phase:'admitted',admissionToken:typeof data.admissionToken==='string'?data.admissionToken:undefined});
     return;
    }
    if(!res.ok){
     setLobby({phase:'blocked',message:typeof data?.error==='string'?data.error:'Waiting room access was declined or expired.'});
    }
   }catch{
    // Transient network error while waiting; retry on next tick.
   }
  };
  const timer=window.setInterval(()=>void poll(),2000);
  return()=>{cancelled=true;window.clearInterval(timer);};
 },[connection,lobby]);

 useEffect(()=>()=>toaster.dismiss(),[toaster]);
 useEffect(()=>{
  const sync=()=>setFullscreen(!!document.fullscreenElement);
  document.addEventListener('fullscreenchange',sync);
  return()=>document.removeEventListener('fullscreenchange',sync);
 },[]);

 function toggleFullscreen(){
  const op=document.fullscreenElement?document.exitFullscreen():document.documentElement.requestFullscreen();
  op.catch(()=>toaster.error('Fullscreen is unavailable in this browser.'));
 }

 function rejoinWithName(){
  const saved=writeParticipantName(window.sessionStorage,guestName)||'Guest';
  setGuestName(saved);
  setAttempt(v=>v+1);
 }

 const admitted=lobby.phase==='admitted';

 return <main className="viewer">
  <Toolbar className="viewer-toolbar" aria-label="Viewer">
   <strong>▣ Tandivue</strong>
   <span>{admitted?(control?(controlActive?'Controlling':'Requesting control…'):'View only'):lobby.phase==='pending'?'Waiting room':'Connecting'}</span>
   {admitted&&<ToolbarButton title="C" onClick={()=>setControl(v=>!v)}>{control?'Release control':'Request control'}</ToolbarButton>}
   <ToolbarButton title="F" onClick={toggleFullscreen}>{fullscreen?'Exit fullscreen':'Fullscreen'}</ToolbarButton>
  </Toolbar>
  <ToastRegion toaster={toaster} className="toast-region" aria-label="Viewer notifications">{()=><Toast className="toast"><ToastTitle/><ToastDescription/></Toast>}</ToastRegion>
  {!connection?(
   <div className="empty"><h1>This link is incomplete</h1><p>Ask the host for the full share link, including its private fragment.</p></div>
  ):admitted?(
   <Stream endpoint={connection.endpoint} token={connection.token} id={id} admissionToken={lobby.admissionToken} autoJoinCall={connection.autoJoinCall} control={control} hotkeys onControlState={handleControlState} onControlEnded={release} onHotkey={action=>{if(action==='fullscreen')toggleFullscreen();if(action==='exit-fullscreen'&&document.fullscreenElement)void document.exitFullscreen();if(action==='control')setControl(value=>!value);}}/>
  ):lobby.phase==='checking'?(
   <div className="lobby-card">
    <Progress><ProgressLabel>Checking session access…</ProgressLabel><ProgressTrack className="stream-progress"><ProgressIndicator/></ProgressTrack></Progress>
   </div>
  ):lobby.phase==='pending'?(
   <section className="lobby-card" aria-live="polite">
    <div className="lobby-icon"><ShieldCheck size={24}/></div>
    <h1>Waiting for host approval</h1>
    <p>You requested to join as <strong>{lobby.name}</strong>. Your screen view will open automatically once the host admits you.</p>
    <Progress><ProgressLabel>Waiting in lobby…</ProgressLabel><ProgressTrack className="stream-progress"><ProgressIndicator/></ProgressTrack></Progress>
    <form className="lobby-name-form" onSubmit={e=>{e.preventDefault();rejoinWithName();}}>
     <Field className="lobby-field" name="guest-name">
      <FieldLabel>Display name</FieldLabel>
      <Input maxLength={32} value={guestName} onValueChange={value=>{setGuestName(value);writeParticipantName(window.sessionStorage,value);}}/>
     </Field>
     <Button type="submit" disabled={!guestName.trim()||guestName.trim()===lobby.name}>Update name</Button>
    </form>
   </section>
  ):(
   <section className="lobby-card" role="alert">
    <h1>Unable to join session</h1>
    <p>{lobby.message}</p>
    <Button className="primary" onClick={()=>setAttempt(v=>v+1)}>Try again</Button>
   </section>
  )}
 </main>;
}
