'use client';
import {configuredOrigin} from '../../../../bridge/origin.mjs';
import {use,useEffect,useState,useCallback} from 'react';
import {Calendar,ShieldCheck} from 'lucide-react';
import {Button} from '@ui-sdk/react/button';
import {Field,FieldLabel} from '@ui-sdk/react/field';
import {Input} from '@ui-sdk/react/input';
import {Progress,ProgressIndicator,ProgressLabel,ProgressTrack} from '@ui-sdk/react/progress';
import {Toast,ToastDescription,ToastRegion,ToastTitle,createToaster} from '@ui-sdk/react/toast';
import {Toolbar,ToolbarButton} from '@ui-sdk/react/toolbar';
import {Stream} from '../../../components/stream';
import {generateMeetingIcs} from '../../../lib/ics.mjs';
import {randomParticipantName,readParticipantName,sanitizeParticipantName,writeParticipantName} from '../../../lib/participant.mjs';

type PublicMeeting = {
 id:string;
 title:string;
 scheduledStart:number;
 scheduledEnd:number|null;
 waitingRoom:boolean;
 status:string;
};

type MeetingPhase =
 | {kind:'loading'}
 | {kind:'scheduled';meeting:PublicMeeting}
 | {kind:'ended';meeting:PublicMeeting}
 | {kind:'lobby';meeting:PublicMeeting;sessionId:string;sessionToken:string;guestId:string;name:string}
 | {kind:'live';meeting:PublicMeeting;sessionId:string;sessionToken:string;admissionToken?:string}
 | {kind:'error';message:string};

export default function MeetingViewer({params}:{params:Promise<{id:string}>}){
 const {id}=use(params);
 const [connection,setConnection]=useState<{endpoint:string;token:string}|null>(null);
 const [phase,setPhase]=useState<MeetingPhase>({kind:'loading'});
 const [guestName,setGuestName]=useState('Guest');
 const [nowMs,setNowMs]=useState(()=>Date.now());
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
  const endpoint=p.get('endpoint'),token=p.get('token');
  if(endpoint&&token){
   try{setConnection({endpoint:configuredOrigin(endpoint),token});}
   catch(error){toaster.error((error as Error).message);}
  }
 },[toaster]);

 useEffect(()=>{
  const timer=window.setInterval(()=>setNowMs(Date.now()),1000);
  return()=>window.clearInterval(timer);
 },[]);

 useEffect(()=>{
  if(!connection)return;
  if(phase.kind==='live'||phase.kind==='lobby')return;
  let cancelled=false;

  const checkMeeting=async()=>{
   try{
    const res=await fetch(new URL(`/meetings/${encodeURIComponent(id)}/join`,connection.endpoint),{
     cache:'no-store',
     headers:{Authorization:`Bearer ${connection.token}`}
    });
    const data=await res.json().catch(()=>({}));
    if(cancelled)return;
    if(!res.ok){
     setPhase({kind:'error',message:typeof data?.error==='string'?data.error:'Could not open this meeting.'});
     return;
    }
    if(data.status==='live'&&typeof data.sessionId==='string'&&typeof data.sessionToken==='string'){
     const currentName=sanitizeParticipantName(readParticipantName(window.sessionStorage,guestName))||'Guest';
     const joinRes=await fetch(new URL('/lobby/join',connection.endpoint),{
      method:'POST',
      cache:'no-store',
      headers:{Authorization:`Bearer ${data.sessionToken}`,'Content-Type':'application/json'},
      body:JSON.stringify({name:currentName})
     });
     const joinData=await joinRes.json().catch(()=>({}));
     if(cancelled)return;
     if(!joinRes.ok){
      setPhase({kind:'error',message:typeof joinData?.error==='string'?joinData.error:'Could not enter the live meeting.'});
      return;
     }
     if(joinData.status==='admitted'){
      setPhase({kind:'live',meeting:data.meeting,sessionId:data.sessionId,sessionToken:data.sessionToken,admissionToken:typeof joinData.admissionToken==='string'?joinData.admissionToken:undefined});
      return;
     }
     if(joinData.status==='pending'&&typeof joinData.guestId==='string'){
      setPhase({kind:'lobby',meeting:data.meeting,sessionId:data.sessionId,sessionToken:data.sessionToken,guestId:joinData.guestId,name:typeof joinData.name==='string'?joinData.name:currentName});
      return;
     }
    }
    if(data.status==='ended'){
     setPhase({kind:'ended',meeting:data.meeting});
     return;
    }
    setPhase({kind:'scheduled',meeting:data.meeting});
   }catch{
    if(!cancelled&&phase.kind==='loading'){
     setPhase({kind:'error',message:'Cannot reach the meeting gateway. Check your connection and try again.'});
    }
   }
  };

  void checkMeeting();
  const timer=window.setInterval(()=>void checkMeeting(),3000);
  return()=>{cancelled=true;window.clearInterval(timer);};
 },[connection,id,phase.kind]);

 useEffect(()=>{
  if(!connection||phase.kind!=='lobby')return;
  let cancelled=false;
  const poll=async()=>{
   try{
    const url=new URL('/lobby/status',connection.endpoint);
    url.searchParams.set('guestId',phase.guestId);
    const res=await fetch(url,{cache:'no-store',headers:{Authorization:`Bearer ${phase.sessionToken}`}});
    const data=await res.json().catch(()=>({}));
    if(cancelled)return;
    if(res.ok&&data.status==='admitted'){
     setPhase({kind:'live',meeting:phase.meeting,sessionId:phase.sessionId,sessionToken:phase.sessionToken,admissionToken:typeof data.admissionToken==='string'?data.admissionToken:undefined});
     return;
    }
    if(!res.ok){
     setPhase({kind:'error',message:typeof data?.error==='string'?data.error:'Waiting room access was declined or expired.'});
    }
   }catch{/* retry on next tick */}
  };
  const timer=window.setInterval(()=>void poll(),2000);
  return()=>{cancelled=true;window.clearInterval(timer);};
 },[connection,phase]);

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

 function downloadCalendar(meeting:PublicMeeting){
  const ics=generateMeetingIcs({
   id:meeting.id,
   title:meeting.title,
   scheduledStart:meeting.scheduledStart,
   scheduledEnd:meeting.scheduledEnd,
   link:window.location.href
  });
  const blob=new Blob([ics],{type:'text/calendar;charset=utf-8'});
  const url=URL.createObjectURL(blob);
  const link=document.createElement('a');
  link.href=url;
  link.download=`${meeting.title.replace(/[^a-zA-Z0-9_-]+/g,'-').slice(0,40)||'tandivue-meeting'}.ics`;
  link.click();
  window.setTimeout(()=>URL.revokeObjectURL(url),30000);
 }

 function formatCountdown(targetMs:number){
  const diff=targetMs-nowMs;
  if(diff<=0)return 'Scheduled start time has arrived — waiting for host to start.';
  const totalSec=Math.floor(diff/1000);
  const days=Math.floor(totalSec/86400);
  const hrs=Math.floor((totalSec%86400)/3600);
  const mins=Math.floor((totalSec%3600)/60);
  const secs=totalSec%60;
  if(days>0)return `Starts in ${days}d ${hrs}h ${mins}m`;
  if(hrs>0)return `Starts in ${hrs}h ${mins}m ${secs}s`;
  return `Starts in ${mins}m ${secs}s`;
 }

 return <main className="viewer">
  <Toolbar className="viewer-toolbar" aria-label="Viewer">
   <strong>▣ Tandivue</strong>
   <span>{phase.kind==='live'?(control?(controlActive?'Controlling':'Requesting control…'):'View only'):phase.kind==='lobby'?'Waiting room':phase.kind==='scheduled'?'Scheduled meeting':'Meeting'}</span>
   {phase.kind==='live'&&<ToolbarButton title="C" onClick={()=>setControl(v=>!v)}>{control?'Release control':'Request control'}</ToolbarButton>}
   <ToolbarButton title="F" onClick={toggleFullscreen}>{fullscreen?'Exit fullscreen':'Fullscreen'}</ToolbarButton>
  </Toolbar>
  <ToastRegion toaster={toaster} className="toast-region" aria-label="Meeting notifications">{()=><Toast className="toast"><ToastTitle/><ToastDescription/></Toast>}</ToastRegion>
  {!connection?(
   <div className="empty"><h1>This meeting link is incomplete</h1><p>Ask the host for the complete invite link, including its private fragment.</p></div>
  ):phase.kind==='live'?(
   <Stream endpoint={connection.endpoint} token={phase.sessionToken} id={phase.sessionId} admissionToken={phase.admissionToken} control={control} hotkeys onControlState={handleControlState} onControlEnded={release} onHotkey={action=>{if(action==='fullscreen')toggleFullscreen();if(action==='exit-fullscreen'&&document.fullscreenElement)void document.exitFullscreen();if(action==='control')setControl(value=>!value);}}/>
  ):phase.kind==='loading'?(
   <div className="lobby-card">
    <Progress><ProgressLabel>Loading meeting details…</ProgressLabel><ProgressTrack className="stream-progress"><ProgressIndicator/></ProgressTrack></Progress>
   </div>
  ):phase.kind==='scheduled'?(
   <section className="lobby-card" aria-live="polite">
    <div className="lobby-icon"><Calendar size={24}/></div>
    <h1>{phase.meeting.title}</h1>
    <p>{new Date(phase.meeting.scheduledStart).toLocaleString()}</p>
    <p><strong>{formatCountdown(phase.meeting.scheduledStart)}</strong></p>
    <Progress><ProgressLabel>Waiting for host to start sharing…</ProgressLabel><ProgressTrack className="stream-progress"><ProgressIndicator/></ProgressTrack></Progress>
    <div className="lobby-actions">
     <Button onClick={()=>downloadCalendar(phase.meeting)}>Add to Calendar (.ics)</Button>
    </div>
   </section>
  ):phase.kind==='lobby'?(
   <section className="lobby-card" aria-live="polite">
    <div className="lobby-icon"><ShieldCheck size={24}/></div>
    <h1>{phase.meeting.title}</h1>
    <p>You requested to join as <strong>{phase.name}</strong>. Your screen view will open automatically once the host admits you.</p>
    <Progress><ProgressLabel>Waiting for host approval…</ProgressLabel><ProgressTrack className="stream-progress"><ProgressIndicator/></ProgressTrack></Progress>
    <Field className="lobby-field" name="meeting-guest-name" style={{width:'100%',textAlign:'left'}}>
     <FieldLabel>Display name for next session</FieldLabel>
     <Input maxLength={32} value={guestName} onValueChange={value=>{setGuestName(value);writeParticipantName(window.sessionStorage,value);}}/>
    </Field>
   </section>
  ):phase.kind==='ended'?(
   <section className="lobby-card">
    <h1>{phase.meeting.title}</h1>
    <p>This meeting has ended. Ask the host if another session is starting.</p>
   </section>
  ):(
   <section className="lobby-card" role="alert">
    <h1>Unable to open meeting</h1>
    <p>{phase.message}</p>
    <Button className="primary" onClick={()=>setPhase({kind:'loading'})}>Try again</Button>
   </section>
  )}
 </main>;
}
