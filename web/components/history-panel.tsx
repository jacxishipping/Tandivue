'use client';
import {useEffect,useState} from 'react';
import {Clock,Download,Trash2} from 'lucide-react';
import {Button} from '@ui-sdk/react/button';
import {formatSessionTranscriptMarkdown,formatSessionTranscriptVtt} from '../lib/ics.mjs';

type SessionSummary = {
 id:string;
 meetingId:string|null;
 meetingTitle:string|null;
 startedAt:number;
 endedAt:number|null;
 peakViewers:number;
 endReason:string|null;
 messageCount?:number;
 recordingCount?:number;
};

type RecordingItem = {
 id:string;
 title:string;
 durationMs:number|null;
 sizeBytes:number;
 mime:string;
 status:string;
 createdAt:number;
};

type SessionDetail = {
 session:SessionSummary;
 messages:{id:string;name:string;text:string;createdAt:number}[];
 annotations:{id:string;color:string;points:[number,number][];createdAt:number}[];
 recordings:RecordingItem[];
};

function formatDuration(start:number,end:number|null){
 if(!end)return 'Active';
 const sec=Math.max(0,Math.floor((end-start)/1000));
 const m=Math.floor(sec/60);
 const s=sec%60;
 return m>=60?`${Math.floor(m/60)}h ${m%60}m`:`${m}m ${s}s`;
}

function formatSize(bytes:number){
 if(bytes<1024)return `${bytes} B`;
 if(bytes<1024*1024)return `${(bytes/1024).toFixed(1)} KiB`;
 return `${(bytes/(1024*1024)).toFixed(1)} MiB`;
}

export function HistoryPanel({gatewayOrigin}:{gatewayOrigin:string}){
 const [sessions,setSessions]=useState<SessionSummary[]>([]);
 const [selected,setSelected]=useState<SessionDetail|null>(null);
 const [loading,setLoading]=useState(false);
 const [loadingDetail,setLoadingDetail]=useState(false);
 const [error,setError]=useState('');

 async function loadSessions(){
  setLoading(true);
  setError('');
  try{
   const res=await fetch('/api/history/sessions',{
    cache:'no-store',
    headers:{'X-Gateway-Origin':gatewayOrigin}
   });
   const data=await res.json().catch(()=>({}));
   if(!res.ok)throw Error(typeof data?.error==='string'?data.error:'Could not load session history.');
   setSessions(Array.isArray(data.sessions)?data.sessions:[]);
  }catch(cause){
   setError((cause as Error).message);
  }finally{
   setLoading(false);
  }
 }

 async function inspectSession(id:string){
  setLoadingDetail(true);
  setError('');
  try{
   const res=await fetch(`/api/history/sessions/${encodeURIComponent(id)}`,{
    cache:'no-store',
    headers:{'X-Gateway-Origin':gatewayOrigin}
   });
   const data=await res.json().catch(()=>({}));
   if(!res.ok)throw Error(typeof data?.error==='string'?data.error:'Could not load session details.');
   setSelected(data);
  }catch(cause){
   setError((cause as Error).message);
  }finally{
   setLoadingDetail(false);
  }
 }

 async function deleteRecording(recId:string){
  setError('');
  try{
   const res=await fetch(`/api/recordings/${encodeURIComponent(recId)}`,{
    method:'DELETE',
    headers:{'X-Gateway-Origin':gatewayOrigin}
   });
   if(!res.ok){
    const data=await res.json().catch(()=>({}));
    throw Error(typeof data?.error==='string'?data.error:'Could not delete recording.');
   }
   if(selected)await inspectSession(selected.session.id);
   await loadSessions();
  }catch(cause){
   setError((cause as Error).message);
  }
 }

 useEffect(()=>{void loadSessions();},[gatewayOrigin]);

 function exportFile(content:string,filename:string,type:string){
  const blob=new Blob([content],{type});
  const url=URL.createObjectURL(blob);
  const a=document.createElement('a');
  a.href=url;
  a.download=filename;
  a.click();
  window.setTimeout(()=>URL.revokeObjectURL(url),30000);
 }

 const readyRecordings=(selected?.recordings||[]).filter(r=>r.status==='ready');

 return <section className="records-section">
  <div className="page-heading">
   <div>
    <div className="eyebrow"><Clock size={13}/> Session history</div>
    <h1>Review past sessions.</h1>
    <p>Persisted session summaries, chat transcripts, and cloud recordings stored on the gateway.</p>
   </div>
   <Button disabled={loading} onClick={()=>void loadSessions()}>{loading?'Refreshing…':'Refresh'}</Button>
  </div>
  {error&&<div role="alert" className="error">{error}</div>}
  <div className="records-grid">
   <div className="record-card">
    <div className="label-row"><h3>Recent sessions</h3><span className="count">{sessions.length}</span></div>
    {sessions.length?(
     <div className="record-list">
      {sessions.map(s=><button type="button" className={`record-item record-select${selected?.session.id===s.id?' is-selected':''}`} key={s.id} onClick={()=>void inspectSession(s.id)}>
       <div>
        <strong>{s.meetingTitle||`Session ${s.id.slice(0,8)}`}</strong>
        <small>{new Date(s.startedAt).toLocaleString()} · {formatDuration(s.startedAt,s.endedAt)} · Peak {s.peakViewers} · {s.messageCount??0} messages{s.recordingCount?` · ${s.recordingCount} recording${s.recordingCount>1?'s':''}`:''}</small>
       </div>
      </button>)}
     </div>
    ):(
     <p className="record-empty">No sessions recorded yet.</p>
    )}
   </div>
   <div className="record-card">
    {loadingDetail?(
     <p className="record-empty">Loading transcript…</p>
    ):selected?(
     <>
      <div className="label-row">
       <h3>{selected.session.meetingTitle||`Session ${selected.session.id.slice(0,8)}`}</h3>
       <div className="lobby-actions">
        <Button className="btn-compact" onClick={()=>exportFile(formatSessionTranscriptMarkdown(selected),`tandivue-${selected.session.id.slice(0,8)}.md`,'text/markdown;charset=utf-8')}><Download size={12}/> MD</Button>
        <Button className="btn-compact" onClick={()=>exportFile(formatSessionTranscriptVtt(selected),`tandivue-${selected.session.id.slice(0,8)}.vtt`,'text/vtt;charset=utf-8')}><Download size={12}/> VTT</Button>
        <Button className="btn-compact" onClick={()=>exportFile(JSON.stringify(selected,null,2),`tandivue-${selected.session.id.slice(0,8)}.json`,'application/json')}><Download size={12}/> JSON</Button>
       </div>
      </div>
      <small>Started {new Date(selected.session.startedAt).toLocaleString()} · Peak viewers: {selected.session.peakViewers} · Annotations: {selected.annotations.length}</small>
      {readyRecordings.length>0&&<div className="record-list">
       {readyRecordings.map(rec=>{
        const mediaUrl=`/api/recordings/${encodeURIComponent(rec.id)}/media?gateway=${encodeURIComponent(gatewayOrigin)}`;
        return <div className="recording-card" key={rec.id}>
         <div className="label-row">
          <div>
           <strong>{rec.title}</strong>
           <small>{formatSize(rec.sizeBytes)}{rec.durationMs?` · ${Math.round(rec.durationMs/1000)}s`:''}</small>
          </div>
          <div className="lobby-actions">
           <a className="btn-compact" href={mediaUrl} download={`${rec.id}.webm`}><Download size={12}/> WebM</a>
           <Button className="btn-compact danger" aria-label={`Delete ${rec.title}`} onClick={()=>void deleteRecording(rec.id)}><Trash2 size={12}/></Button>
          </div>
         </div>
         <video className="recording-video" controls preload="metadata" src={mediaUrl}/>
        </div>;
       })}
      </div>}
      <div className="transcript-list">
       {selected.messages.length?selected.messages.map(m=><article className="transcript-row" key={m.id}>
        <div><strong>{m.name}</strong><small>{new Date(m.createdAt).toLocaleTimeString([],{hour:'numeric',minute:'2-digit'})}</small></div>
        <p>{m.text}</p>
       </article>):<p className="record-empty">No chat messages were sent in this session.</p>}
      </div>
     </>
    ):(
     <p className="record-empty">Select a session to view its recordings, chat transcript, and export notes.</p>
    )}
   </div>
  </div>
 </section>;
}
