'use client';
import {useEffect,useState} from 'react';
import {Calendar,Copy,Check,Play,Trash2,Download} from 'lucide-react';
import {Button} from '@ui-sdk/react/button';
import {Field,FieldLabel} from '@ui-sdk/react/field';
import {Input} from '@ui-sdk/react/input';
import {Switch,SwitchThumb} from '@ui-sdk/react/switch';
import {generateMeetingIcs} from '../lib/ics.mjs';

export type MeetingRecord = {
 id:string;
 title:string;
 scheduledStart:number;
 scheduledEnd:number|null;
 waitingRoom:boolean;
 allowControl:boolean;
 allowFiles:boolean;
 status:string;
 activeSessionId:string|null;
};

type Props = {
 gatewayOrigin:string;
 connected:boolean;
 busy:boolean;
 onStartMeeting:(meetingId:string)=>Promise<void>;
 onNotify:(message:string)=>void;
};

function defaultStartLocal(){
 const d=new Date(Date.now()+15*60000);
 d.setSeconds(0,0);
 const pad=(n:number)=>String(n).padStart(2,'0');
 return `${d.getFullYear()}-${pad(d.getMonth()+1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

export function MeetingsPanel({gatewayOrigin,connected,busy,onStartMeeting,onNotify}:Props){
 const [meetings,setMeetings]=useState<MeetingRecord[]>([]);
 const [loading,setLoading]=useState(false);
 const [saving,setSaving]=useState(false);
 const [error,setError]=useState('');
 const [title,setTitle]=useState('');
 const [startInput,setStartInput]=useState(defaultStartLocal);
 const [durationMin,setDurationMin]=useState('60');
 const [waitingRoom,setWaitingRoom]=useState(true);
 const [allowControl,setAllowControl]=useState(false);
 const [allowFiles,setAllowFiles]=useState(true);
 const [createdInvite,setCreatedInvite]=useState<{meeting:MeetingRecord;link:string}|null>(null);
 const [copied,setCopied]=useState(false);

 async function loadMeetings(){
  setLoading(true);
  setError('');
  try{
   const res=await fetch('/api/meetings',{
    cache:'no-store',
    headers:{'X-Gateway-Origin':gatewayOrigin}
   });
   const data=await res.json().catch(()=>({}));
   if(!res.ok)throw Error(typeof data?.error==='string'?data.error:'Could not load meetings.');
   setMeetings(Array.isArray(data.meetings)?data.meetings:[]);
  }catch(cause){
   setError((cause as Error).message);
  }finally{
   setLoading(false);
  }
 }

 useEffect(()=>{void loadMeetings();},[gatewayOrigin]);

 async function scheduleMeeting(e:React.FormEvent){
  e.preventDefault();
  if(!title.trim()||saving)return;
  const startMs=new Date(startInput).getTime();
  if(!Number.isFinite(startMs)){setError('Choose a valid start date and time.');return;}
  const mins=Math.max(15,Math.min(480,Number(durationMin)||60));
  setSaving(true);
  setError('');
  try{
   const res=await fetch('/api/meetings',{
    method:'POST',
    headers:{'Content-Type':'application/json','X-Gateway-Origin':gatewayOrigin},
    body:JSON.stringify({
     title:title.trim(),
     scheduledStart:startMs,
     scheduledEnd:startMs+mins*60000,
     waitingRoom,
     allowControl,
     allowFiles
    })
   });
   const data=await res.json().catch(()=>({}));
   if(!res.ok)throw Error(typeof data?.error==='string'?data.error:'Could not schedule meeting.');
   setTitle('');
   setCreatedInvite({meeting:data.meeting,link:data.link});
   onNotify('Meeting scheduled');
   await loadMeetings();
  }catch(cause){
   setError((cause as Error).message);
  }finally{
   setSaving(false);
  }
 }

 async function removeMeeting(id:string){
  setError('');
  try{
   const res=await fetch(`/api/meetings/${encodeURIComponent(id)}`,{
    method:'DELETE',
    headers:{'X-Gateway-Origin':gatewayOrigin}
   });
   if(!res.ok){
    const data=await res.json().catch(()=>({}));
    throw Error(typeof data?.error==='string'?data.error:'Could not delete meeting.');
   }
   if(createdInvite?.meeting.id===id)setCreatedInvite(null);
   await loadMeetings();
  }catch(cause){
   setError((cause as Error).message);
  }
 }

 async function copyInvite(link:string){
  try{
   await navigator.clipboard.writeText(link);
   setCopied(true);
   onNotify('Meeting invite link copied');
   setTimeout(()=>setCopied(false),2000);
  }catch{
   setError('Clipboard unavailable. Copy the invite link manually.');
  }
 }

 function downloadIcs(meeting:MeetingRecord,link?:string){
  const ics=generateMeetingIcs({
   id:meeting.id,
   title:meeting.title,
   scheduledStart:meeting.scheduledStart,
   scheduledEnd:meeting.scheduledEnd,
   link
  });
  const blob=new Blob([ics],{type:'text/calendar;charset=utf-8'});
  const url=URL.createObjectURL(blob);
  const a=document.createElement('a');
  a.href=url;
  a.download=`${meeting.title.replace(/[^a-zA-Z0-9_-]+/g,'-').slice(0,40)||'tandivue-meeting'}.ics`;
  a.click();
  window.setTimeout(()=>URL.revokeObjectURL(url),30000);
 }

 return <section className="records-section">
  <div className="page-heading">
   <div>
    <div className="eyebrow"><Calendar size={13}/> Scheduled meetings</div>
    <h1>Plan sessions ahead.</h1>
    <p>Create reusable invite links with waiting room and permission defaults saved in SQLite.</p>
   </div>
   <Button disabled={loading} onClick={()=>void loadMeetings()}>{loading?'Refreshing…':'Refresh'}</Button>
  </div>
  {error&&<div role="alert" className="error">{error}</div>}
  {createdInvite&&<div className="invite-banner">
   <div>
    <strong>Invite ready for {createdInvite.meeting.title}</strong>
    <small>Save or send this private link now — the join secret is hashed on the server and shown only once.</small>
   </div>
   <div className="share-link">
    <Input aria-label="Meeting invite link" readOnly value={createdInvite.link}/>
    <Button onClick={()=>void copyInvite(createdInvite.link)}>{copied?<Check size={14}/>:<Copy size={14}/>} Copy</Button>
    <Button onClick={()=>downloadIcs(createdInvite.meeting,createdInvite.link)}><Download size={14}/> .ics</Button>
   </div>
  </div>}
  <div className="records-grid">
   <form className="record-card" onSubmit={scheduleMeeting}>
    <h3>Schedule a meeting</h3>
    <Field className="lobby-field" name="meeting-title">
     <FieldLabel>Title</FieldLabel>
     <Input maxLength={120} placeholder="Design review with Alex" value={title} onValueChange={setTitle}/>
    </Field>
    <div className="record-form-row">
     <Field className="lobby-field" name="meeting-start">
      <FieldLabel>Start time</FieldLabel>
      <input className="native-input" type="datetime-local" value={startInput} onChange={e=>setStartInput(e.currentTarget.value)}/>
     </Field>
     <Field className="lobby-field" name="meeting-duration" style={{maxWidth:110}}>
      <FieldLabel>Duration (min)</FieldLabel>
      <Input inputMode="numeric" value={durationMin} onValueChange={setDurationMin}/>
     </Field>
    </div>
    <div className="record-toggles">
     <Field className="permission"><span className="permission-copy"><FieldLabel>Waiting room</FieldLabel></span><Switch className="switch-track" checked={waitingRoom} onCheckedChange={setWaitingRoom}><SwitchThumb className="switch-thumb"/></Switch></Field>
     <Field className="permission"><span className="permission-copy"><FieldLabel>Allow remote control</FieldLabel></span><Switch className="switch-track" checked={allowControl} onCheckedChange={setAllowControl}><SwitchThumb className="switch-thumb"/></Switch></Field>
     <Field className="permission"><span className="permission-copy"><FieldLabel>Allow file sharing</FieldLabel></span><Switch className="switch-track" checked={allowFiles} onCheckedChange={setAllowFiles}><SwitchThumb className="switch-thumb"/></Switch></Field>
    </div>
    <Button className="primary" type="submit" disabled={saving||!title.trim()}>{saving?'Scheduling…':'Create meeting link'}</Button>
   </form>
   <div className="record-card">
    <div className="label-row"><h3>Upcoming & recent meetings</h3><span className="count">{meetings.length}</span></div>
    {meetings.length?(
     <div className="record-list">
      {meetings.map(m=><article className="record-item" key={m.id}>
       <div>
        <strong>{m.title}</strong>
        <small>{new Date(m.scheduledStart).toLocaleString()} · {m.status}{m.waitingRoom?' · Waiting room':''}</small>
       </div>
       <div className="lobby-actions">
        <Button className="btn-compact btn-admit" disabled={busy||!connected||m.status==='cancelled'} title={connected?'Start sharing this meeting':'Connect your Windows host first'} onClick={()=>void onStartMeeting(m.id)}><Play size={12}/> Start</Button>
        <Button className="btn-compact" onClick={()=>downloadIcs(m)} title="Download .ics"><Download size={12}/></Button>
        <Button className="btn-compact danger" aria-label={`Delete ${m.title}`} onClick={()=>void removeMeeting(m.id)}><Trash2 size={12}/></Button>
       </div>
      </article>)}
     </div>
    ):(
     <p className="record-empty">No scheduled meetings yet.</p>
    )}
   </div>
  </div>
 </section>;
}
